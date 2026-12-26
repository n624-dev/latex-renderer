import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  baseDigestIdentities,
  isBaseRevisionTag,
} from "./ghcr-base-publication.mjs";

const project = "n624-dev/latex-renderer";
const sourceRef = "refs/heads/main";
const workflow = ".github/workflows/renderer-security-advisories.yml";
export const advisoryPublicationBranch = "renderer-security-advisories";
export const advisoryHoldBranch = "renderer-security-advisory-holds";
export const advisoryFilename = "advisories.json";
export const maxAdvisoryBytes = 512 * 1024;
const commitPattern = /^[a-f0-9]{40}$/;
const digestPattern = /^sha256:[a-f0-9]{64}$/;
const idPattern = /^[A-Z0-9][A-Z0-9-]{0,63}$/;
const cvePattern = /^CVE-\d{4}-\d{4,}$/;
const maxLifetime = 90 * 86_400_000;
const admittedAdvisories = Symbol("admittedAdvisories");

function requireValid(condition, message) {
  if (!condition) throw new Error(message);
}

function matches(pattern, value) {
  return typeof value === "string" && pattern.test(value);
}

function timestamp(value) {
  if (!matches(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/, value)) return NaN;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value ? ms : NaN;
}

function date(value) {
  return (
    typeof value === "string" &&
    Number.isFinite(timestamp(`${value}T00:00:00.000Z`))
  );
}

function uniqueStrings(values, pattern, max, min = 1) {
  return (
    Array.isArray(values) &&
    values.length >= min &&
    values.length <= max &&
    values.every((value) => matches(pattern, value)) &&
    new Set(values).size === values.length
  );
}

export function parseAdvisoryCatalog(contents, now = Date.now()) {
  const catalog = JSON.parse(contents);
  const published = timestamp(catalog?.publishedAt);
  requireValid(
    (catalog?.version === 1 ||
      (catalog?.version === 2 &&
        matches(commitPattern, catalog.sourceCommit))) &&
      published <= now &&
      Array.isArray(catalog.advisories) &&
      catalog.advisories.length <= 256,
    "Invalid advisory catalog or publication time",
  );
  const seen = new Map();
  if (Object.hasOwn(catalog, "platformDigests")) {
    requireValid(
      catalog.platformDigests &&
        typeof catalog.platformDigests === "object" &&
        !Array.isArray(catalog.platformDigests),
      "Invalid advisory Base platform bindings",
    );
    for (const [digest, identities] of Object.entries(
      catalog.platformDigests,
    )) {
      requireValid(
        matches(digestPattern, digest) &&
          uniqueStrings(identities, digestPattern, 4) &&
          !identities.includes(digest),
        "Invalid advisory Base platform binding",
      );
    }
  }
  for (const entry of catalog.advisories) {
    const issued = timestamp(entry?.publishedAt);
    const expires = timestamp(entry?.expiresAt);
    requireValid(
      matches(idPattern, entry?.id) &&
        !seen.has(entry.id) &&
        uniqueStrings(entry.cves, cvePattern, 100) &&
        (!Object.hasOwn(entry, "severity") ||
          ["CRITICAL", "HIGH", "MEDIUM", "LOW", "UNKNOWN"].includes(
            entry.severity,
          )) &&
        (!Object.hasOwn(entry, "fixedDigest") ||
          matches(digestPattern, entry.fixedDigest)) &&
        issued <= published &&
        expires > issued &&
        expires - issued <= maxLifetime,
      "Invalid advisory identity, fixed digest, CVEs, severity or lifetime",
    );
    const { digests, snapshotRange } = entry.affected ?? {};
    requireValid(
      snapshotRange === undefined
        ? uniqueStrings(digests, digestPattern, 512) &&
            !digests.includes(entry.fixedDigest)
        : digests === undefined &&
            date(snapshotRange?.from) &&
            date(snapshotRange?.through) &&
            snapshotRange.from <= snapshotRange.through,
      "Invalid advisory affected Base digests or snapshot range",
    );
    if (Object.hasOwn(entry, "supersedes")) {
      requireValid(
        uniqueStrings(entry.supersedes, idPattern, 256) &&
          entry.supersedes.every((id) => {
            const prior = seen.get(id);
            return (
              prior &&
              timestamp(prior.publishedAt) < issued &&
              prior.cves.every((cve) => entry.cves.includes(cve))
            );
          }),
        "An advisory can only supersede earlier entries covering the same CVEs",
      );
    }
    const withdrawals = entry.withdrawsAffectedScope;
    requireValid(
      !Object.hasOwn(entry, "withdrawsAffectedScope") ||
        (uniqueStrings(withdrawals, idPattern, 256) &&
          withdrawals.every((id) => entry.supersedes?.includes(id))),
      "Affected scope withdrawals must name superseded advisories",
    );
    for (const id of entry.supersedes ?? []) {
      if (withdrawals?.includes(id)) continue;
      const prior = seen.get(id).affected;
      requireValid(
        prior.digests
          ? prior.digests.every((digest) => digests?.includes(digest))
          : snapshotRange &&
              snapshotRange.from <= prior.snapshotRange.from &&
              snapshotRange.through >= prior.snapshotRange.through,
        "Supersession must preserve affected Base scope or explicitly withdraw it",
      );
    }
    seen.set(entry.id, entry);
  }
  if (catalog.platformDigests) {
    for (const entry of effectiveAdvisories(catalog, now)) {
      if (!entry.fixedDigest) continue;
      const fixed = {
        digest: entry.fixedDigest,
        digests: catalog.platformDigests[entry.fixedDigest],
      };
      requireValid(
        !entry.affected.digests?.some((digest) =>
          matchesAdvisoryBase(digest, fixed, catalog.platformDigests),
        ),
        "A fixed Base shares a platform identity with its affected Base",
      );
    }
  }
  return catalog;
}

export function validateAdvisoryProgress(previous, next) {
  if (!previous || isDeepStrictEqual(previous, next)) return;
  const entries = new Map(next.advisories.map((entry) => [entry.id, entry]));
  requireValid(
    timestamp(previous.publishedAt) < timestamp(next.publishedAt) &&
      previous.advisories.every((entry) =>
        isDeepStrictEqual(entry, entries.get(entry.id)),
      ) &&
      Object.entries(previous.platformDigests ?? {}).every(
        ([digest, identities]) =>
          isDeepStrictEqual(identities, next.platformDigests?.[digest]),
      ),
    "Advisory catalog was replayed or rewrote previously published advisories",
  );
}

export function effectiveAdvisories(catalog, now = Date.now()) {
  const entries = (catalog?.advisories ?? []).filter(
    (entry) =>
      catalog[admittedAdvisories]?.includes(entry.id) ||
      advisoryIsFresh(entry, now),
  );
  const superseded = new Set(
    entries.flatMap((entry) => entry.supersedes ?? []),
  );
  return entries.filter((entry) => !superseded.has(entry.id));
}

export function advisoryPolicy(checkpoint) {
  if (!checkpoint) return undefined;
  return {
    ...checkpoint.catalog,
    [admittedAdvisories]: checkpoint.admittedAdvisoryIds,
    platformDigests: {
      ...checkpoint.platformDigests,
      ...checkpoint.catalog.platformDigests,
    },
  };
}

export function admitAdvisoryEntries(catalog, previousIds, now = Date.now()) {
  // Keep evidence accepted while valid, including supersession and withdrawal.
  // An expired entry still cannot authorize installation of its fixed digest.
  const previous = new Set(previousIds);
  return catalog.advisories
    .filter((entry) => previous.has(entry.id) || advisoryIsFresh(entry, now))
    .map((entry) => entry.id);
}

export function matchesAdvisoryBase(digest, base, platformDigests) {
  if (!digest) return false;
  const digests = [
    base.digest,
    ...(base.digests ?? []),
    ...(base.nativeDigests ?? []),
  ];
  return (
    base.imageId === digest ||
    digests.includes(digest) ||
    (platformDigests?.[digest] ?? []).some(
      (identity) => identity === base.imageId || digests.includes(identity),
    )
  );
}

export function advisoryAffects(entry, base, platformDigests) {
  if (matchesAdvisoryBase(entry.fixedDigest, base, platformDigests))
    return false;
  if (entry.affected.digests)
    return entry.affected.digests.some((digest) =>
      matchesAdvisoryBase(digest, base, platformDigests),
    );
  const { from, through } = entry.affected.snapshotRange;
  requireValid(
    date(base.snapshotDate),
    "Cannot evaluate a signed advisory without a valid Base snapshot date",
  );
  return base.snapshotDate >= from && base.snapshotDate <= through;
}

export function applicableAdvisories(
  catalog,
  base,
  knownOnly = false,
  now = Date.now(),
) {
  if (!base) return [];
  return effectiveAdvisories(catalog, now).filter(
    (entry) =>
      (!knownOnly || entry.affected.digests || date(base.snapshotDate)) &&
      advisoryAffects(entry, base, catalog.platformDigests),
  );
}

export function needsNativeBaseIdentity(base) {
  if (
    !matches(digestPattern, base.imageId) ||
    uniqueStrings(base.nativeDigests, digestPattern, 2, 2)
  )
    return false;
  // A registry image ID may be an index, a native manifest, or a config.
  // Locally built Bases have a config ID and no registry manifest.
  return !(
    base.localBuild === true &&
    base.ref === base.imageId &&
    base.nativeDigests?.[0] === base.imageId
  );
}

export function evaluateAdvisories(catalog, base, now = Date.now()) {
  const affected = [];
  const unresolved = [];
  const bindings = catalog?.platformDigests;
  for (const entry of effectiveAdvisories(catalog, now)) {
    if (matchesAdvisoryBase(entry.fixedDigest, base, bindings)) continue;
    if (entry.affected.digests) {
      if (
        entry.affected.digests.some((digest) =>
          matchesAdvisoryBase(digest, base, bindings),
        )
      ) {
        affected.push(entry);
      } else if (
        !matches(digestPattern, base.imageId) ||
        needsNativeBaseIdentity(base) ||
        entry.affected.digests.some((digest) => !bindings?.[digest]?.length)
      ) {
        unresolved.push(entry);
      }
    } else if (!date(base.snapshotDate)) {
      unresolved.push(entry);
    } else if (advisoryAffects(entry, base, bindings)) {
      affected.push(entry);
    }
  }
  return { affected, unresolved };
}

export async function selectAndPrepareCandidate(
  digests,
  prepare,
  onFailure,
  preferred,
  snapshot,
) {
  const ordered = [...new Set(digests)].sort();
  // Registry metadata is a ranking hint only. It cannot add a digest
  // or bypass the signed coverage and native checks in prepare().
  if (ordered.length > 1 && date(snapshot?.date)) {
    try {
      const registry = snapshot.registry();
      const matches = (await registry.tags()).filter(
        (tag) =>
          tag === snapshot.date ||
          (tag.startsWith(snapshot.date + "-r") && isBaseRevisionTag(tag)),
      );
      const same = new Set();
      for (const tag of matches) {
        const found = await registry.manifest(tag);
        if (found) same.add(found.digest);
      }
      ordered.sort((a, b) => Number(same.has(b)) - Number(same.has(a)));
    } catch {
      // Retention or an unavailable tag listing must not block a signed fix.
    }
  }
  const preferredIndex = ordered.indexOf(preferred);
  if (preferredIndex >= 0) {
    ordered.splice(preferredIndex, 1);
    ordered.unshift(preferred);
  }
  let failure;
  for (const digest of ordered) {
    try {
      return await prepare(digest);
    } catch (error) {
      await onFailure(digest, error);
      failure ??= error;
    }
  }
  if (failure) throw failure;
  return null;
}

// Only the manager's verified native pair (or an inspected local build with
// no registry manifest) closes a negative platform match. Docker IDs and
// signed bindings alone can establish positive matches but may miss aliases.
export function decideReplacement(
  source,
  candidate,
  checkpoint,
  mode = {},
  now = Date.now(),
) {
  const catalog = advisoryPolicy(checkpoint);
  const fresh = hasFreshAdvisoryCheckpoint(checkpoint, now);
  const bindings = catalog?.platformDigests;
  const observe = (base) => {
    const { affected, unresolved } = base
      ? evaluateAdvisories(catalog, base, now)
      : { affected: [], unresolved: [] };
    const identified =
      matches(digestPattern, base?.imageId) &&
      matches(digestPattern, base?.digest);
    const binding =
      identified &&
      catalog?.version === 2 &&
      catalog.advisories.some((entry) => entry.fixedDigest === base.digest)
        ? catalog.platformDigests?.[base.digest]
        : undefined;
    const [manifest, config] = base?.nativeDigests ?? [];
    const nativeIdentityComplete =
      identified &&
      !needsNativeBaseIdentity(base) &&
      (!binding ||
        (binding.includes(config) &&
          (manifest === base.digest || binding.includes(manifest))));
    const fixes = [];
    const possibleFixes = [];
    if (base) {
      for (const entry of catalog?.advisories ?? []) {
        if (!entry.fixedDigest) continue;
        if (matchesAdvisoryBase(entry.fixedDigest, base, bindings))
          fixes.push(entry);
        if (!nativeIdentityComplete && !affected.includes(entry))
          possibleFixes.push(entry);
      }
    }
    // A positive affected match already accounts for that record's CVEs.
    const unknown = [...new Set([...unresolved, ...possibleFixes])];
    return {
      affected,
      unresolved: unknown,
      fixes,
      identified,
      nativeIdentityComplete,
    };
  };
  const from = observe(source);
  const to = candidate === source ? from : observe(candidate);
  const sameBase = Boolean(
    from.identified &&
    to.identified &&
    source.imageId === candidate.imageId &&
    source.digest === candidate.digest,
  );
  const establishedCoverage = [
    ...new Set([
      ...(source?.securityUpdate?.cves ?? []),
      ...[...from.fixes, ...from.affected].flatMap((entry) => entry.cves),
    ]),
  ];
  const requiredCoverage = [
    ...new Set([
      ...establishedCoverage,
      ...from.unresolved.flatMap((entry) => entry.cves),
    ]),
  ];
  const coverage = fresh
    ? effectiveAdvisories(catalog, now).filter(
        (entry) => to.fixes.includes(entry) && advisoryIsFresh(entry, now),
      )
    : [];
  const covered = new Set(coverage.flatMap((entry) => entry.cves));
  const missingCoverage = requiredCoverage.filter((cve) => !covered.has(cve));
  const affectedOnly = [...from.affected, ...from.unresolved].filter(
    (entry) => !entry.fixedDigest,
  );
  const reasons = [];
  if (candidate) {
    if (to.affected.length)
      reasons.push(
        `Target Base is affected by signed advisories (${to.affected.map((entry) => entry.id).join(", ")})`,
      );
    if (to.unresolved.length)
      reasons.push(
        `Cannot evaluate signed advisories for the target Base (${to.unresolved.map((entry) => entry.id).join(", ")})`,
      );
    if (
      !to.nativeIdentityComplete &&
      (to.fixes.length || (sameBase && requiredCoverage.length))
    )
      reasons.push(
        "Local Base image does not match signed fix evidence because its native manifest and config could not be verified",
      );
    if (from.unresolved.length && !(mode.reconcileLegacy && source.legacy))
      reasons.push(
        `Cannot verify advisory applicability and signed CVE requirements for the source Base (${from.unresolved.map((entry) => entry.id).join(", ")})`,
      );
    if (affectedOnly.length)
      reasons.push(
        `A signed advisory for the configured Runtime has no verified fixed Base yet (${affectedOnly.map((entry) => entry.id).join(", ")})`,
      );
    if (mode.requireCheckpoint && !fresh)
      reasons.push("No current verified signed advisory checkpoint");
    // Rebuilding the identical immutable Base preserves its stored evidence.
    // The caller still verifies the derived Runtime's build provenance.
    if (missingCoverage.length && !(sameBase && mode.rebuildActiveBase)) {
      reasons.push("Candidate lacks signed evidence for the required CVEs");
      if (
        to.fixes.some(
          (entry) =>
            now >= timestamp(entry.expiresAt) &&
            entry.cves.some((cve) => missingCoverage.includes(cve)),
        )
      )
        reasons.push("Applicable signed advisory has expired");
    }
    if (
      mode.candidateCanProveFix === false &&
      (requiredCoverage.length || to.fixes.length)
    )
      reasons.push(
        "Candidate Runtime has no verified build provenance for its signed fix",
      );
    if (mode.preview && !from.affected.length)
      reasons.push("No applicable advisory requires preview substitution");
  }
  return {
    allowed: reasons.length === 0 || mode.override === true,
    establishedCoverage,
    requiredCoverage,
    coverage,
    missingCoverage,
    sameBase,
    unresolved: [...new Set([...from.unresolved, ...to.unresolved])],
    warnings: {
      source: from,
      candidate: to,
      affectedOnly,
      checkpointUnavailable: !fresh,
    },
    reason: reasons.join(". ") || null,
  };
}

export function affectedImageWarning(entries) {
  if (!entries.length) return null;
  const advisoryIds = entries.map((entry) => entry.id);
  const cves = [...new Set(entries.flatMap((entry) => entry.cves))];
  return { message: "Running an affected image", advisoryIds, cves };
}

export async function bindAdvisoryPlatforms(
  catalog,
  previous,
  registry,
  includeFixes = true,
  archive,
  now = Date.now(),
) {
  const bindings = { ...previous, ...catalog.platformDigests };
  for (const entry of effectiveAdvisories(catalog, now)) {
    const digests = [
      ...(entry.affected.digests ?? []),
      ...(includeFixes && entry.fixedDigest && advisoryIsFresh(entry, now)
        ? [entry.fixedDigest]
        : []),
    ];
    for (const digest of digests) {
      if (Object.hasOwn(bindings, digest)) continue;
      try {
        bindings[digest] =
          (await archive?.read(digest)) ??
          (await baseDigestIdentities(digest, registry));
      } catch (error) {
        throw new Error(
          `Cannot bind Base ${digest} for advisory ${entry.id}: ${error.message}`,
          { cause: error },
        );
      }
    }
  }
  return bindings;
}

export function hasFreshAdvisoryCheckpoint(checkpoint, now = Date.now()) {
  const validUntil = checkpoint?.confirmedUntil;
  return (
    typeof validUntil === "number" &&
    now < validUntil &&
    timestamp(checkpoint.catalog?.publishedAt) <= now
  );
}

export function advisoryIsFresh(entry, now = Date.now()) {
  return (
    timestamp(entry.publishedAt) <= now && now < timestamp(entry.expiresAt)
  );
}

export async function verifyAdvisoryEnvelope(
  contents,
  directory,
  verify,
  { allowLegacy = false } = {},
) {
  requireValid(
    Buffer.byteLength(contents) <= maxAdvisoryBytes,
    "Advisory catalog exceeds the size limit",
  );
  const { payload, bundle } = JSON.parse(contents);
  requireValid(
    typeof payload === "string" &&
      payload.length > 0 &&
      bundle &&
      typeof bundle === "object" &&
      !Array.isArray(bundle),
    "Invalid signed advisory envelope",
  );
  const catalog = parseAdvisoryCatalog(payload);
  requireValid(
    catalog.version === 2 || allowLegacy,
    "Advisory catalog is missing its reviewed source commit",
  );
  requireValid(
    typeof directory === "string" &&
      directory.startsWith("/") &&
      resolve(directory) === directory,
    "Advisory verification requires an absolute staging root",
  );
  const stage = await mkdtemp(join(directory, "advisories-"));
  try {
    const artifact = join(stage, "catalog.json");
    const proof = join(stage, "attestation.json");
    await writeFile(artifact, payload, { mode: 0o600 });
    await writeFile(proof, JSON.stringify(bundle), { mode: 0o600 });
    await verify(
      [
        "attestation",
        "verify",
        artifact,
        "--bundle",
        proof,
        "--repo",
        project,
        "--source-ref",
        sourceRef,
        ...(catalog.version === 2
          ? ["--source-digest", catalog.sourceCommit]
          : []),
        "--cert-identity",
        `https://github.com/${project}/${workflow}@${sourceRef}`,
        "--predicate-type",
        "https://slsa.dev/provenance/v1",
        "--deny-self-hosted-runners",
      ],
      stage,
    );
    return {
      catalog,
      digest: `sha256:${createHash("sha256").update(payload).digest("hex")}`,
    };
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

async function readResponse(response) {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(`Advisory catalog unavailable (HTTP ${response.status})`);
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    requireValid(
      bytes <= maxAdvisoryBytes,
      "Advisory catalog exceeds the size limit",
    );
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function resolveHead(fetchImpl, branch, allowMissing) {
  const response = await fetchImpl(
    `https://api.github.com/repos/${project}/branches/${branch}`,
    {
      redirect: "error",
      cache: "no-store",
      headers: {
        Accept: "application/vnd.github+json",
        "Cache-Control": "no-cache",
      },
    },
  );
  if (response.status === 404 && allowMissing) {
    // Only GitHub's answer for a missing branch means "not published yet".
    // A repository-level or proxy 404 cannot confirm that.
    const chunks = [];
    let bytes = 0;
    try {
      for await (const chunk of response.body ?? []) {
        bytes += chunk.byteLength;
        if (bytes > 4096) break;
        chunks.push(chunk);
      }
    } finally {
      await response.body?.cancel().catch(() => {});
    }
    let message;
    try {
      message = JSON.parse(Buffer.concat(chunks).toString("utf8"))?.message;
    } catch {
      message = undefined;
    }
    if (message !== "Branch not found")
      throw new Error(
        "Advisory publication branch lookup returned an unexpected 404",
      );
    return null;
  }
  const head = JSON.parse(await readResponse(response));
  const commit = head?.commit?.sha;
  const tree = head?.commit?.commit?.tree?.sha;
  requireValid(
    head?.name === branch &&
      matches(commitPattern, commit) &&
      matches(commitPattern, tree),
    "Invalid advisory publication head",
  );
  return { commit, tree };
}

function gitObjectHash(type, bytes) {
  return createHash("sha1")
    .update(`${type} ${bytes.length}\0`)
    .update(bytes)
    .digest();
}

async function readHeadCatalog({
  fetchImpl,
  verify,
  directory,
  branch,
  allowMissing,
  allowLegacy,
  onHead,
}) {
  const head = await resolveHead(fetchImpl, branch, allowMissing);
  await onHead?.(head);
  if (!head) return null;
  const contents = await readResponse(
    await fetchImpl(
      `https://raw.githubusercontent.com/${project}/${head.commit}/${advisoryFilename}`,
      { redirect: "error", cache: "no-store" },
    ),
  );
  // The publisher creates a single-file Git tree. Verify the downloaded bytes
  // against that tree even on the first refresh, before trusting the checkpoint.
  const tree = Buffer.concat([
    Buffer.from(`100644 ${advisoryFilename}\0`),
    gitObjectHash("blob", contents),
  ]);
  requireValid(
    gitObjectHash("tree", tree).toString("hex") === head.tree,
    "Advisory catalog bytes do not match the publication commit",
  );
  return {
    ...(await verifyAdvisoryEnvelope(contents, directory, verify, {
      allowLegacy,
    })),
    ...head,
  };
}

function requireFreshCheckpoint(catalog, maxAgeMs, now) {
  const published = timestamp(catalog.publishedAt);
  requireValid(
    published <= now && now - published <= maxAgeMs,
    "Signed advisory checkpoint is stale",
  );
}

export async function fetchAdvisoryCatalog({
  fetchImpl,
  verify,
  directory,
  previous,
  maxAgeMs,
  onHead,
}) {
  const verified = await readHeadCatalog({
    fetchImpl,
    verify,
    directory,
    branch: advisoryPublicationBranch,
    onHead,
    allowMissing: true,
  });
  // GitHub answers 404 for the publication branch until the first catalog is
  // published. Callers decide whether that confirmed absence is acceptable.
  if (!verified)
    throw Object.assign(new Error("Advisory publication head is unavailable"), {
      code: "ADVISORY_UNPUBLISHED",
    });
  validateAdvisoryProgress(previous?.catalog, verified.catalog);
  requireValid(
    !previous ||
      previous.catalog.publishedAt !== verified.catalog.publishedAt ||
      previous.digest === verified.digest,
    "The advisory catalog changed without a new publication time",
  );
  requireFreshCheckpoint(verified.catalog, maxAgeMs, Date.now());
  return verified;
}

export async function confirmAdvisoryHead(verified, fetchImpl, maxAgeMs) {
  const current = await resolveHead(fetchImpl, advisoryPublicationBranch);
  requireValid(
    current.commit === verified.commit && current.tree === verified.tree,
    "Advisory publication head changed during refresh",
  );
  requireFreshCheckpoint(verified.catalog, maxAgeMs, Date.now());
}

export function advisoryHoldDigests(catalog, now = Date.now()) {
  return [
    ...new Set(
      effectiveAdvisories(catalog, now)
        .filter((entry) => entry.fixedDigest && advisoryIsFresh(entry, now))
        .map((entry) => entry.fixedDigest),
    ),
  ];
}

export async function readAdvisoryHolds({ fetchImpl, verify, directory, now }) {
  const read = (branch) =>
    readHeadCatalog({
      fetchImpl,
      verify,
      directory,
      branch,
      allowMissing: true,
      allowLegacy: true,
    });
  const published = await read(advisoryPublicationBranch);
  const staged = await read(advisoryHoldBranch);
  // Keep published holds until supersession is public, including when a
  // publish failed after staging its replacement.
  return new Set([
    ...advisoryHoldDigests(published?.catalog, now),
    ...advisoryHoldDigests(staged?.catalog, now),
  ]);
}
