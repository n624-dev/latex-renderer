#!/usr/bin/env node
import {
  baseBindingArchive,
  baseRepository,
  isBaseRevisionTag,
  periodPinStore,
  registryClient,
  releasedAdvisoryDigest,
  verifyPeriodTag,
} from "./ghcr-base-publication.mjs";
import {
  currentPeriodTags,
  periodTagExpiry,
  weeklyTag,
} from "./ghcr-period-tags.mjs";
import { isMainModule } from "./is-main-module.mjs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { setTimeout } from "node:timers/promises";
import { readAdvisoryHolds } from "./security-advisories.mjs";

const transientCodes = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "EPIPE",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET",
]);
function transportFailure(error) {
  for (let depth = 0; error && depth < 4; depth++, error = error.cause) {
    if (error.name === "TimeoutError") return "TimeoutError";
    if (transientCodes.has(error.code)) return error.code;
  }
  return null;
}

export async function runGhcrRetention({
  env = process.env,
  fetchImpl = globalThis.fetch,
  spawnImpl = spawnSync,
  sleep = setTimeout,
  now = new Date(),
  log = (record) => console.log(JSON.stringify(record)),
  readManifestImpl,
  readPeriodPin,
  readSecurityHolds = readAdvisoryHolds,
  backfillBaseArchive,
  verifyPeriodPin,
} = {}) {
  const token = env.GITHUB_TOKEN;
  const owner = env.GHCR_OWNER ?? "n624-dev";
  const packageName = env.GHCR_PACKAGE ?? "latex-renderer-texlive";
  const repository = env.GHCR_REPOSITORY ?? `ghcr.io/${owner}/${packageName}`;
  if (
    !/^[a-zA-Z0-9][a-zA-Z0-9-]*$/.test(owner) ||
    !/^[a-z0-9][a-z0-9._-]*$/.test(packageName) ||
    repository !== `ghcr.io/${owner}/${packageName}`
  )
    throw new Error("Invalid or mismatched GHCR package/repository");
  if (env.GHCR_OWNER_TYPE && !["users", "orgs"].includes(env.GHCR_OWNER_TYPE))
    throw new Error("GHCR_OWNER_TYPE must be users or orgs");
  const ownerType = env.GHCR_OWNER_TYPE ?? "users";
  const purgeLegacyRuntimes = booleanEnvironment(
    env.GHCR_PURGE_LEGACY_RUNTIMES ?? "true",
    "GHCR_PURGE_LEGACY_RUNTIMES",
  );
  const dryRun = booleanEnvironment(
    env.GHCR_DRY_RUN ?? "false",
    "GHCR_DRY_RUN",
  );
  const projectBase = repository.toLowerCase() === baseRepository;
  const deletionToken = projectBase ? env.GHCR_MAINTENANCE_TOKEN : token;
  if (!dryRun && projectBase && (!deletionToken || deletionToken === token))
    throw new Error(
      "Project Base deletion requires the dedicated registry maintenance credential",
    );
  const onDemandRetentionDays = positiveInteger(
    env.GHCR_ON_DEMAND_RETENTION_DAYS ?? "7",
    "GHCR_ON_DEMAND_RETENTION_DAYS",
  );
  const untaggedRetentionDays = positiveInteger(
    env.GHCR_UNTAGGED_RETENTION_DAYS ?? "14",
    "GHCR_UNTAGGED_RETENTION_DAYS",
  );
  const requestTimeoutMs =
    positiveInteger(
      env.GHCR_REQUEST_TIMEOUT_SECONDS ?? "30",
      "GHCR_REQUEST_TIMEOUT_SECONDS",
    ) * 1000;
  if (!token) throw new Error("GITHUB_TOKEN is required");
  const publicationDigest = env.GHCR_PUBLICATION_DIGEST;
  if (publicationDigest && !/^sha256:[a-f0-9]{64}$/.test(publicationDigest))
    throw new Error("Invalid GHCR_PUBLICATION_DIGEST");

  const headers = {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "latex-renderer-ghcr-retention",
  };
  const deletionHeaders = {
    ...headers,
    Authorization: `Bearer ${deletionToken}`,
  };
  const packagePath = encodeURIComponent(packageName);
  const baseUrl = `https://api.github.com/${ownerType}/${encodeURIComponent(owner)}/packages/container/${packagePath}/versions`;
  const today = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  const dayMs = 86_400_000;

  function positiveInteger(value, name) {
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 365)
      throw new Error(`${name} must be an integer between 1 and 365`);
    return parsed;
  }
  function booleanEnvironment(value, name) {
    if (value === "true") return true;
    if (value === "false") return false;
    throw new Error(`${name} must be true or false`);
  }
  function parseDateTag(tag) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(tag)) return null;
    const date = new Date(`${tag}T00:00:00Z`);
    if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== tag)
      return null;
    return date;
  }
  function parseLegacyRuntimeDateTag(tag) {
    const match = /^runtime-v1-(\d{4}-\d{2}-\d{2})-[a-f0-9]{32}$/.exec(tag);
    return match ? parseDateTag(match[1]) : null;
  }
  function ageDays(date) {
    return Math.floor((today.getTime() - date.getTime()) / dayMs);
  }
  function versionAgeDays(version) {
    const raw = version?.updated_at ?? version?.created_at;
    const value = typeof raw === "string" ? new Date(raw) : null;
    return value && !Number.isNaN(value.getTime())
      ? Math.max(0, ageDays(value))
      : null;
  }
  function apiFetch(url, init = {}) {
    return fetchImpl(url, {
      ...init,
      redirect: "error",
      signal: globalThis.AbortSignal.timeout(requestTimeoutMs),
    });
  }
  async function readApi(url, json = true, requestHeaders = headers) {
    const deadline =
      globalThis.performance.now() +
      Math.min(95_000, 3 * requestTimeoutMs + 3000);
    for (let attempt = 1; attempt <= 3; attempt++) {
      const remaining = deadline - globalThis.performance.now();
      if (remaining <= 0)
        throw new Error("GHCR metadata read time budget exhausted");
      const signal = globalThis.AbortSignal.timeout(
        Math.max(1, Math.ceil(Math.min(requestTimeoutMs, remaining))),
      );
      let response,
        reason,
        failure,
        delay = 1000 * 2 ** (attempt - 1);
      try {
        response = await fetchImpl(url, {
          method: "GET",
          headers: requestHeaders,
          redirect: "error",
          signal,
        });
        if (response.ok) {
          let body;
          if (json) {
            if (Number(response.headers.get("content-length")) > 8 * 1024 ** 2)
              throw new Error("GHCR metadata exceeds the 8 MiB limit");
            if (!response.body)
              throw new Error("GHCR metadata body is missing");
            const chunks = [];
            let bytes = 0;
            for await (const chunk of response.body) {
              bytes += chunk.length;
              if (bytes > 8 * 1024 ** 2)
                throw new Error("GHCR metadata exceeds the 8 MiB limit");
              chunks.push(chunk);
            }
            body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          }
          return { response, body };
        }
        const rateLimited =
          response.status === 429 ||
          (response.status === 403 &&
            (response.headers.has("retry-after") ||
              response.headers.get("x-ratelimit-remaining") === "0"));
        if (
          ![408, 500, 502, 503, 504].includes(response.status) &&
          !rateLimited
        )
          return { response };
        reason = `HTTP ${response.status}`;
        const hint = response.headers.get("retry-after");
        if (hint !== null) {
          const value = /^\d+$/.test(hint)
            ? Number(hint) * 1000
            : /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(
                  hint,
                )
              ? Date.parse(hint) - Date.now()
              : Infinity;
          delay = Math.max(delay, value);
        }
        if (response.headers.get("x-ratelimit-remaining") === "0") {
          const reset = response.headers.get("x-ratelimit-reset");
          delay = Math.max(
            delay,
            /^\d+$/.test(reset ?? "")
              ? Number(reset) * 1000 - Date.now() + 1000
              : Infinity,
          );
        } else if (response.status === 429 && hint === null) delay = Infinity;
      } catch (error) {
        reason = transportFailure(error);
        if (!reason && signal.aborted && signal.reason?.name === "TimeoutError")
          reason = "TimeoutError";
        if (!reason) throw error;
        failure = error;
      } finally {
        await response?.body?.cancel().catch(() => {});
      }
      if (attempt === 3)
        throw new Error(`GHCR metadata read failed: ${reason} (attempt 3/3)`, {
          cause: failure,
        });
      if (
        !Number.isFinite(delay) ||
        delay > 5000 ||
        delay >= deadline - globalThis.performance.now()
      )
        throw new Error(`GHCR metadata read deferred: ${reason}; retry later`, {
          cause: failure,
        });
      log({
        event: "retention_api_retry",
        method: "GET",
        attempt,
        nextAttempt: attempt + 1,
        reason,
        delayMs: delay,
      });
      await sleep(delay);
    }
  }
  async function versions() {
    const all = [];
    for (let page = 1; page <= 100; page += 1) {
      const { response, body: batch } = await readApi(
        `${baseUrl}?state=active&per_page=100&page=${page}`,
      );
      if (!response.ok)
        throw new Error(`GHCR version list failed: HTTP ${response.status}`);
      if (!Array.isArray(batch))
        throw new Error("Unexpected GHCR version response");
      for (const version of batch) {
        if (
          !Number.isSafeInteger(version?.id) ||
          version.id < 1 ||
          !/^sha256:[a-f0-9]{64}$/.test(version?.name ?? "") ||
          !Array.isArray(version?.metadata?.container?.tags) ||
          version.metadata.container.tags.some((tag) => typeof tag !== "string")
        )
          throw new Error("Invalid GHCR version identity or tags");
        if (all.some((item) => item.id === version.id))
          throw new Error(
            "Duplicate GHCR version ID; retry a stable inventory",
          );
        all.push(version);
      }
      if (batch.length < 100) return all;
    }
    throw new Error("GHCR inventory exceeds 100 pages");
  }
  function tagsOf(version) {
    const tags = version?.metadata?.container?.tags;
    return Array.isArray(tags)
      ? tags.filter((tag) => typeof tag === "string")
      : [];
  }
  const fingerprint = (version) =>
    JSON.stringify([
      version.name,
      [...tagsOf(version)].sort(),
      version.updated_at,
    ]);
  let inventoryBaseline;
  const accountedAbsent = new Set();
  async function deleteVersion(version) {
    // The maintenance job holds the advisory publication lock. Recheck the
    // registry as well, since the package API can lag behind tag writes.
    const current = await versions();
    const live = current.find((item) => item.id === version.id);
    if (!live) {
      accountedAbsent.add(version.id);
      return "already-absent";
    }
    if (
      live.name !== version.name ||
      JSON.stringify([...tagsOf(live)].sort()) !==
        JSON.stringify([...tagsOf(version)].sort()) ||
      live.updated_at !== version.updated_at
    )
      throw new Error(
        `GHCR version ${version.id} changed since planning; retry`,
      );
    // A newly tagged index could now reference an otherwise unchanged old
    // manifest. Checking only the candidate's tags would miss that race.
    if (
      current.some(
        (item) => inventoryBaseline.get(item.id) !== fingerprint(item),
      ) ||
      [...inventoryBaseline.keys()].some(
        (id) =>
          !accountedAbsent.has(id) && !current.some((item) => item.id === id),
      )
    )
      throw new Error(
        "GHCR inventory changed since reference checks; replan before deleting",
      );
    let status;
    try {
      const response = await apiFetch(`${baseUrl}/${version.id}`, {
        method: "DELETE",
        headers: deletionHeaders,
      });
      status = response.status;
      await response.body?.cancel().catch(() => {});
      log({ event: "delete_response", versionId: version.id, status });
    } catch (error) {
      const reason = transportFailure(error);
      if (!reason) throw error;
      // The server may have committed DELETE before its reply was lost. Do not
      // resend it. Only a readable fresh inventory can establish absence.
      log({
        event: "delete_response_unconfirmed",
        versionId: version.id,
        reason,
      });
    }
    if (status !== undefined && status !== 204 && status !== 404)
      throw new Error(
        `Failed to delete GHCR version ${version.id}: HTTP ${status}; check package Admin access and download limits`,
      );
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const active = await versions();
      if (!active.some((item) => item.id === version.id)) {
        const result = status === 204 ? "deleted" : "already-absent";
        accountedAbsent.add(version.id);
        log({
          event: "delete_verified",
          versionId: version.id,
          result,
          attempt,
          responseConfirmed: status !== undefined,
        });
        return result;
      }
      if (attempt < 3) await sleep(1000);
    }
    throw new Error(
      `GHCR version ${version.id} remains active after DELETE ${status === undefined ? "response loss" : `HTTP ${status}`}; deletion NOT confirmed`,
    );
  }

  const list = await versions();
  // Registry reads can confirm a publication before the package inventory
  // shows its new tags. Protect that index and its children during this run.
  if (publicationDigest && !list.some(({ name }) => name === publicationDigest))
    throw new Error(
      "Published Base missing from GHCR inventory; retry retention",
    );
  const periodTags = currentPeriodTags(today);
  const heldDigests = new Set([publicationDigest]);
  if (projectBase) {
    const securityHolds = await readSecurityHolds({
      now: now.getTime(),
      directory: tmpdir(),
      fetchImpl: (url, init) =>
        fetchImpl(url, {
          ...init,
          headers: {
            ...init.headers,
            ...(url.startsWith("https://api.github.com/")
              ? { Authorization: `Bearer ${token}` }
              : {}),
          },
          signal: globalThis.AbortSignal.timeout(requestTimeoutMs),
        }),
      verify(args) {
        const result = spawnImpl("/usr/bin/gh", args, {
          env: { ...env, GH_TOKEN: token },
          encoding: "utf8",
          timeout: requestTimeoutMs,
        });
        if (result.status !== 0)
          throw new Error("Cannot verify signed advisory retention holds");
      },
    });
    for (const digest of securityHolds) {
      if (!list.some(({ name }) => name === digest))
        throw new Error(
          "Held security Base missing from GHCR inventory; retry retention",
        );
      heldDigests.add(digest);
    }
  }
  if (projectBase && !dryRun && verifyPeriodPin) {
    for (const version of list) {
      for (const tag of tagsOf(version)) {
        const expiry = periodTagExpiry(tag);
        if (expiry && expiry > today) await verifyPeriodPin(tag, version.name);
      }
    }
  }
  if (projectBase && readPeriodPin) {
    for (const tag of periodTags) {
      const digest = await readPeriodPin(tag);
      if (!digest) continue;
      if (!list.some(({ name }) => name === digest))
        throw new Error(
          `Recorded Base for ${tag} missing from GHCR inventory; retry retention`,
        );
      heldDigests.add(digest);
    }
  }
  if (!dryRun) {
    // Write/push permission is not package Admin/delete permission. This is a
    // non-mutating permission preflight; actual DELETE still needs verification.
    const { response: permission } = await readApi(
      `${baseUrl}?state=deleted&per_page=1`,
      false,
      deletionHeaders,
    );
    if (!permission.ok)
      throw new Error(
        `GHCR deletion preflight HTTP ${permission.status}; check the maintenance account's package Admin access and token scopes (read:packages and delete:packages)`,
      );
  }
  // Weeks from before the cutover can age out of Daily retention without
  // having received a Weekly tag. Keep the latest dated source for a verified
  // migration or until that week's retention window ends.
  const existingTags = new Set(list.flatMap(tagsOf));
  const weeklyRecovery = new Map();
  for (const version of list) {
    for (const source of tagsOf(version)) {
      const date = parseDateTag(source);
      if (!date) continue;
      const tag = weeklyTag(date);
      if (
        tag >= periodTags[0] ||
        existingTags.has(tag) ||
        today >= periodTagExpiry(tag)
      )
        continue;
      const selected = weeklyRecovery.get(tag);
      if (
        !selected ||
        source > selected.source ||
        (source === selected.source && version.id < selected.versionId)
      )
        weeklyRecovery.set(tag, {
          tag,
          source,
          versionId: version.id,
          digest: version.name,
        });
    }
  }
  for (const { digest } of weeklyRecovery.values()) heldDigests.add(digest);

  const candidates = [];
  for (const version of list) {
    if (heldDigests.has(version.name)) continue;
    const tags = tagsOf(version);
    const versionAge = versionAgeDays(version);
    if (tags.length === 0) {
      if (versionAge === null || versionAge <= untaggedRetentionDays) continue;
      candidates.push({ version, kind: "untagged" });
      continue;
    }

    const legacyRuntimeTags = tags.filter(parseLegacyRuntimeDateTag);
    if (legacyRuntimeTags.length > 0) {
      // Registry Runtime support has ended. Hosts build their Runtime locally.
      if (!purgeLegacyRuntimes) continue;
      if (legacyRuntimeTags.length !== tags.length) continue;
      candidates.push({ version, kind: "legacy-runtime" });
      continue;
    }

    const protectedVersion = tags.some((tag) => {
      const date = parseDateTag(tag);
      if (date)
        return (
          ageDays(date) <= 14 ||
          versionAge === null ||
          versionAge <= onDemandRetentionDays
        );
      // A revision can be published long after its snapshot date. Keep it for
      // the Daily window, counted from its publication.
      if (isBaseRevisionTag(tag))
        return versionAge === null || versionAge <= 14;
      // Latest and unknown tags protect the version as well.
      const expiry = periodTagExpiry(tag);
      return !expiry || today < expiry;
    });
    if (protectedVersion) continue;
    candidates.push({ version, kind: "base" });
  }

  // An untagged manifest can be a child of a retained multi-platform index or
  // an attestation subject. Read manifests, never layers, and preserve reachable
  // descendants transitively. Corrupt/unknown manifests stop cleanup.
  const candidateIds = new Set(candidates.map(({ version }) => version.id));
  const protectedDigests = new Set(
    list
      .filter((version) => !candidateIds.has(version.id))
      .map((version) => version.name),
  );
  if (candidates.length > 0) {
    const references = new Map();
    for (const version of list) {
      let manifest;
      if (readManifestImpl) manifest = await readManifestImpl(version.name);
      else {
        const result = spawnImpl(
          "/usr/bin/docker",
          [
            "buildx",
            "imagetools",
            "inspect",
            `${repository}@${version.name}`,
            "--raw",
          ],
          {
            encoding: "utf8",
            maxBuffer: 2 * 1024 * 1024,
            timeout: requestTimeoutMs,
          },
        );
        if (result.status !== 0)
          throw new Error(`Cannot inspect GHCR manifest ${version.id}`);
        manifest = JSON.parse(result.stdout);
      }
      const imageTypes = [
        "application/vnd.oci.image.manifest.v1+json",
        "application/vnd.docker.distribution.manifest.v2+json",
      ];
      const indexTypes = [
        "application/vnd.oci.image.index.v1+json",
        "application/vnd.docker.distribution.manifest.list.v2+json",
      ];
      if (
        !manifest ||
        manifest.schemaVersion !== 2 ||
        ![...imageTypes, ...indexTypes].includes(manifest.mediaType) ||
        (indexTypes.includes(manifest.mediaType) &&
          !Array.isArray(manifest.manifests))
      )
        throw new Error(`Invalid/unsupported GHCR manifest ${version.id}`);
      const descriptors = [
        ...(manifest.manifests ?? []),
        ...(manifest.subject ? [manifest.subject] : []),
      ];
      if (
        descriptors.some(
          (descriptor) =>
            !/^sha256:[a-f0-9]{64}$/.test(descriptor?.digest ?? ""),
        )
      )
        throw new Error(`Invalid GHCR manifest reference ${version.id}`);
      references.set(
        version.name,
        descriptors.map((descriptor) => descriptor.digest),
      );
    }
    const pending = [...protectedDigests];
    for (let index = 0; index < pending.length; index += 1) {
      for (const digest of references.get(pending[index]) ?? []) {
        if (!protectedDigests.has(digest)) {
          protectedDigests.add(digest);
          pending.push(digest);
        }
        // A referenced index missing from the package inventory cannot be safely
        // traversed here; stop rather than guess its descendants are unused.
        if (!references.has(digest))
          throw new Error(
            "Referenced manifest missing from inventory; cannot prove untagged safety",
          );
      }
    }
  }
  const planned = candidates
    .filter(({ version }) => !protectedDigests.has(version.name))
    .sort(
      (left, right) =>
        Number(left.kind !== "legacy-runtime") -
        Number(right.kind !== "legacy-runtime"),
    );
  inventoryBaseline = new Map(
    list.map((version) => [version.id, fingerprint(version)]),
  );
  log({
    event: "retention_plan",
    dryRun,
    weeklyRecovery: [...weeklyRecovery.values()],
    candidates: planned.map(({ version, kind }) => ({
      versionId: version.id,
      tags: tagsOf(version),
      kind,
    })),
  });
  let deleted = 0,
    deletedUntagged = 0,
    deletedLegacyRuntimes = 0,
    alreadyAbsent = 0;
  if (!dryRun && projectBase && backfillBaseArchive)
    for (const { version, kind } of planned) {
      if (kind !== "legacy-runtime" && version.name !== releasedAdvisoryDigest)
        await backfillBaseArchive(version.name);
    }
  if (!dryRun)
    for (const { version, kind } of planned) {
      if ((await deleteVersion(version)) !== "deleted") {
        alreadyAbsent += 1;
        continue;
      }
      deleted += 1;
      if (kind === "untagged") deletedUntagged += 1;
      if (kind === "legacy-runtime") deletedLegacyRuntimes += 1;
    }
  const summary = {
    event: "retention_complete",
    dryRun,
    plannedVersions: planned.length,
    alreadyAbsentVersions: alreadyAbsent,
    deletedVersions: deleted,
    deletedUntaggedVersions: deletedUntagged,
    deletedLegacyRuntimeVersions: deletedLegacyRuntimes,
    purgeLegacyRuntimes,
    onDemandRetentionDays,
    untaggedRetentionDays,
  };
  log(summary);
  return summary;
}

if (isMainModule(import.meta.url)) {
  const pins = periodPinStore({
    token: process.env.GITHUB_TOKEN,
    commit: process.env.GITHUB_SHA,
  });
  const archive = baseBindingArchive({
    token: process.env.GITHUB_TOKEN,
    commit: process.env.GITHUB_SHA,
  });
  const registry = registryClient();
  runGhcrRetention({
    readPeriodPin: pins.read,
    verifyPeriodPin: (tag, digest) =>
      verifyPeriodTag(tag, registry, pins, digest),
    async backfillBaseArchive(digest) {
      const manifest = await registry.manifest(digest);
      if (!manifest)
        throw new Error(`Cannot archive Base before retention: ${digest}`);
      await archive.save(manifest.bytes, registry);
    },
  }).catch((error) => {
    console.error(
      JSON.stringify({
        event: "retention_failed",
        error: error.message,
        transport: transportFailure(error),
      }),
    );
    process.exitCode = 1;
  });
}
