import { collectTexUpstream } from "./collect-tex-upstream.mjs";
import { runCveQueue } from "./cve-queue.mjs";
import { collectCveRecords } from "./cvelist-v5.mjs";
import { isCandidateId } from "./public-feed.mjs";
import { verifyPublishedInventory } from "./scan-base-vulnerabilities.mjs";
import { matchTexEngineCves } from "./tex-engine-cves.mjs";
import { compareTexUpstream, validTexFix } from "./tex-upstream.mjs";
import { noticeKey } from "./daily-notice.mjs";

const isDigest = (value) =>
  typeof value === "string" && /^sha256:[a-f0-9]{64}$/.test(value);

async function collectCandidates({
  ids,
  previous,
  queue,
  delta,
  urgent,
  now,
  collect = collectCveRecords,
}) {
  try {
    if (queue) {
      const { state, summary } = await runCveQueue(queue, {
        ids,
        urgent,
        now,
        collect,
      });
      if (!state) return { status: "invalid", queue: summary, state: null };
      const batch = {
        status: summary.status === "ok" ? "ok" : "partial",
        records: state.records,
      };
      return {
        ...summarizeCandidates(Object.keys(state.records), batch),
        queue: summary,
        state,
      };
    }
    if (!Array.isArray(ids) || ids.length > 1000) return { status: "invalid" };
    if (!ids.length) return { status: "empty" };
    if (delta?.status === "rate-limited")
      return summarizeCandidates(
        ids,
        { status: "partial", records: {} },
        delta,
      );
    return summarizeCandidates(ids, await collect(ids, previous));
  } catch {
    return { status: "unavailable" };
  }
}

function summarizeCandidates(ids, batch, throttle) {
  if (batch.status === "invalid") return { status: "invalid" };
  const counts = { ok: 0, rejected: 0, missing: 0, invalid: 0, deferred: 0 };
  const samples = [];
  const records = {};
  let retryAfterMs = null;
  let rateLimited = 0;
  for (const id of new Set(ids.filter(isCandidateId))) {
    const candidate = throttle
      ? {
          id,
          status: "deferred",
          reason: "rate-limit",
          retryAfterMs: throttle.retryAfterMs,
        }
      : batch.records[id];
    const status = !candidate
      ? "missing"
      : candidate.id === id && Object.hasOwn(counts, candidate.status)
        ? candidate.status
        : "invalid";
    counts[status]++;
    if (samples.length < 12) samples.push({ id, status });
    if (status === "ok") records[id] = candidate;
    if (status === "deferred") {
      if (candidate.reason === "rate-limit") rateLimited++;
      if (Number.isFinite(candidate.retryAfterMs))
        retryAfterMs = Math.max(retryAfterMs ?? 0, candidate.retryAfterMs);
    }
  }
  const invalidCount = batch.invalidCount ?? 0;
  const status =
    batch.status === "ok" &&
    !invalidCount &&
    !counts.invalid &&
    !counts.missing &&
    !counts.deferred
      ? "ok"
      : "partial";
  return {
    status,
    counts,
    samples,
    invalidCount,
    retryAfterMs,
    ...(rateLimited && { rateLimited }),
    batch: { ...batch, status, records },
  };
}

function engineEvidence(comparison, batch, keys, coverageKeys) {
  try {
    const { binaries, unresolved, unmatched } = matchTexEngineCves(
      comparison,
      batch,
    );
    const counts = {
      explicit: 0,
      ambiguous: 0,
      "unknown-version": 0,
      "product-only": 0,
    };
    let unknownStatuses = 0;
    const samples = [];
    for (const { id, productIndex } of unmatched) {
      const product =
        batch.records[id].record.containers.cna.affected[productIndex];
      coverageKeys.push(
        noticeKey(
          "unmatched",
          comparison.architecture,
          id,
          product.vendor,
          product.product,
          product.packageName,
        ),
      );
    }
    for (const { binary, aliases, findings } of binaries) {
      const installed = [
        ...new Set(
          aliases.map((alias) => noticeKey(alias.versionStatus, alias.version)),
        ),
      ].sort();
      for (const { id, productIndex, evidence, exactRows } of findings) {
        counts[evidence]++;
        const product =
          batch.records[id].record.containers.cna.affected[productIndex];
        const versions = product.versions;
        // CNA array positions and alias order are not evidence identities.
        keys.push(
          noticeKey(
            "engine",
            comparison.architecture,
            installed,
            binary,
            id,
            evidence,
            product.vendor,
            product.product,
            product.packageName,
            product.defaultStatus,
            [...(product.platforms ?? [])].sort(),
            (versions ?? [])
              .map((v) =>
                noticeKey(
                  v.version,
                  v.status,
                  v.versionType,
                  v.lessThan,
                  v.lessThanOrEqual,
                  (v.changes ?? [])
                    .map((c) => noticeKey(c.at, c.status))
                    .sort(),
                ),
              )
              .sort(),
          ),
        );
        if (exactRows.some((index) => versions[index].status === "unknown"))
          unknownStatuses++;
        if (samples.length < 4)
          samples.push({
            id,
            binary,
            productIndex,
            evidence,
            exactRows: exactRows.slice(0, 4),
          });
      }
    }
    const partial =
      batch.status !== "ok" ||
      unknownStatuses ||
      unresolved.length ||
      unmatched.length ||
      counts.ambiguous ||
      counts["unknown-version"] ||
      counts["product-only"];
    return {
      status: partial ? "partial" : "ok",
      counts,
      samples,
      unknownStatuses,
      unresolved: unresolved.length,
      unmatched: unmatched.length,
      unmatchedSamples: unmatched.slice(0, 4),
    };
  } catch {
    return { status: "unavailable" };
  }
}

function compare({ receipt, inventory }, snapshot) {
  const upstream =
    snapshot.status === "ok" ? snapshot.upstream[receipt.architecture] : null;
  if (snapshot.status === "ok" && !upstream)
    throw new Error("Missing TeX platform");
  return compareTexUpstream(receipt, inventory, upstream);
}

function recordFixEvidence(pkg, architecture, summary, keys) {
  if (pkg.fixEvidence !== "explicit") {
    summary.counts[pkg.fixEvidence]++;
    return;
  }
  const unique = new Map();
  for (const fix of pkg.fixes)
    if (validTexFix(fix))
      unique.set(JSON.stringify([fix.issue, fix.reference]), fix);
  if (!unique.size) {
    summary.counts.unconfirmed++;
    return;
  }

  // Compare the full set even when the package or statement is off screen.
  const { name, revision, upstreamRevision } = pkg;
  const identities = [...unique.keys()].sort();
  keys.push(
    noticeKey(
      "tex-fix",
      architecture,
      name,
      revision,
      upstreamRevision,
      identities,
    ),
  );
  summary.counts.explicit++;
  summary.statements += unique.size;
  for (const id of identities) {
    if (summary.samples.length >= 4) break;
    const { issue, reference } = unique.get(id);
    summary.samples.push({
      name,
      revision,
      upstreamRevision,
      issue,
      reference,
    });
  }
}

function summarize(result, digest, keys, coverageKeys) {
  const engines = result.engines.map(({ command, mapping, versionStatus }) => ({
    command,
    mapping,
    versionStatus,
  }));
  const incomplete =
    !result.packages ||
    result.packages.some((pkg) => !pkg.revision) ||
    engines.some(
      (engine) =>
        engine.mapping !== "mapped" || engine.versionStatus !== "known",
    );
  const counts = {
    same: 0,
    newer: 0,
    older: 0,
    unknown: 0,
    missing: 0,
    ambiguous: 0,
  };
  const changes = [];
  const fixEvidence = {
    counts: { explicit: 0, unconfirmed: 0, missing: 0 },
    statements: 0,
    samples: [],
  };
  if (result.upstreamAvailable && result.packages) {
    for (const pkg of result.packages) {
      const { name, revision, upstreamRevision, comparison } = pkg;
      counts[comparison]++;
      recordFixEvidence(pkg, result.architecture, fixEvidence, keys);
      if (["unknown", "missing", "ambiguous"].includes(comparison))
        coverageKeys.push(
          noticeKey(
            "revision",
            result.architecture,
            name,
            revision,
            comparison,
          ),
        );
      if (comparison === "newer" || comparison === "older")
        keys.push(
          noticeKey(
            "revision",
            result.architecture,
            name,
            revision,
            upstreamRevision,
          ),
        );
      if (
        (comparison === "newer" || comparison === "older") &&
        changes.length < 8
      )
        changes.push({ name, revision, upstreamRevision });
    }
  }
  return {
    inventoryStatus: incomplete ? "incomplete" : "ok",
    inventoryDigest: digest,
    engines,
    packages: result.packages?.length ?? null,
    comparison:
      result.upstreamAvailable && result.packages
        ? { counts, changes, fixEvidence }
        : null,
  };
}

export class InvalidPublicationEvidence extends Error {}

export function indexTexPlatforms(platforms) {
  const unique = new Map();
  let invalidIdentities = 0;
  for (const { architecture, manifestDigest, configDigest } of platforms) {
    if (
      !["amd64", "arm64"].includes(architecture) ||
      !isDigest(manifestDigest)
    ) {
      invalidIdentities++;
      continue;
    }
    const key = architecture + "/" + manifestDigest;
    const previous = unique.get(key);
    if (previous && previous.configDigest !== configDigest)
      previous.configDigest = null;
    else if (!previous)
      unique.set(key, { architecture, manifestDigest, configDigest });
    if (unique.size > 256) return null;
  }
  return { unique, invalidIdentities };
}

export async function reviewPublishedTex(
  platforms,
  { read, collect = collectTexUpstream, cves },
) {
  const index = indexTexPlatforms(platforms);
  if (!index) return { status: "limit" };
  const { unique, invalidIdentities } = index;

  let snapshot;
  let candidates;
  const reviews = [];
  for (const platform of unique.values()) {
    const { architecture, manifestDigest, configDigest } = platform;
    const row = { architecture, manifestDigest, inventoryStatus: "invalid" };
    reviews.push(row);
    if (!isDigest(configDigest) || configDigest === manifestDigest) continue;
    row.imageId = configDigest;
    let evidence;
    try {
      evidence = await read({ architecture, manifestDigest });
    } catch (error) {
      if (!(error instanceof InvalidPublicationEvidence))
        row.inventoryStatus = "unavailable";
      continue;
    }
    let verified;
    try {
      verified = verifyPublishedInventory(platform, evidence);
    } catch {
      continue;
    }
    if (!verified) {
      row.inventoryStatus = "missing";
      continue;
    }
    if (!snapshot) {
      try {
        snapshot = (await collect()) ?? { status: "invalid" };
      } catch {
        snapshot = { status: "unavailable" };
      }
    }
    let comparison;
    try {
      comparison = compare(verified, snapshot);
    } catch {
      // A malformed upstream platform must not invalidate a verified inventory.
      comparison = compare(verified, { status: "invalid" });
    }
    const keys = [];
    const coverageKeys = [];
    if (cves) {
      candidates ??= await collectCandidates(cves);
      if (candidates.batch)
        row.cves = engineEvidence(
          comparison,
          candidates.batch,
          keys,
          coverageKeys,
        );
    }
    Object.assign(
      row,
      summarize(comparison, verified.digest, keys, coverageKeys),
    );
    Object.defineProperty(row, "noticeKeys", { value: keys });
    Object.defineProperty(row, "coverageKeys", { value: coverageKeys });
  }

  const upstream = snapshot ? { ...snapshot } : null;
  if (upstream) delete upstream.upstream;
  const complete =
    !invalidIdentities &&
    upstream?.status === "ok" &&
    reviews.every(
      ({ inventoryStatus, comparison }) =>
        inventoryStatus === "ok" &&
        comparison &&
        !comparison.counts.missing &&
        !comparison.counts.ambiguous &&
        !comparison.counts.unknown,
    );
  const result = {
    status: complete ? "ok" : "partial",
    upstream,
    invalidIdentities,
    platforms: reviews,
  };
  if (cves) {
    const discovery = cves.queue
      ? (candidates?.queue?.discovery ?? "missing")
      : ["complete", "partial"].includes(cves.discovery)
        ? cves.discovery
        : "missing";
    if (cves.queue)
      Object.defineProperty(result, "queueState", {
        value: candidates?.state ?? null,
      });
    result.cves = { discovery, ...(candidates ?? { status: "not-requested" }) };
    delete result.cves.batch;
    delete result.cves.state;
    if (
      discovery !== "complete" ||
      result.cves.status !== "ok" ||
      reviews.some((row) => row.cves?.status !== "ok")
    )
      result.status = "partial";
    if (Buffer.byteLength(JSON.stringify(result)) > 1024 ** 2) {
      for (const row of reviews) delete row.cves;
      result.cves = { discovery, status: "limit" };
      result.status = "partial";
    }
  }
  return Buffer.byteLength(JSON.stringify(result)) > 1024 ** 2
    ? { status: "limit" }
    : result;
}
