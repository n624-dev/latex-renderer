import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

const project = "n624-dev/latex-renderer";
const sourceRef = "refs/heads/main";
const workflow = ".github/workflows/renderer-security-advisories.yml";
const feedUrl = `https://raw.githubusercontent.com/${project}/renderer-security-advisories/advisories.json`;
export const maxAdvisoryBytes = 512 * 1024;
const digestPattern = /^sha256:[a-f0-9]{64}$/;
const idPattern = /^[A-Z0-9][A-Z0-9-]{0,63}$/;
const cvePattern = /^CVE-\d{4}-\d{4,}$/;
const maxLifetime = 90 * 86_400_000;

function requireValid(condition, message) {
  if (!condition) throw new Error(message);
}

function matches(pattern, value) {
  return typeof value === "string" && pattern.test(value);
}

function timestamp(value) {
  if (!matches(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/, value))
    return NaN;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value ? ms : NaN;
}

function date(value) {
  return typeof value === "string" && Number.isFinite(timestamp(`${value}T00:00:00.000Z`));
}

function uniqueStrings(values, pattern, max, min = 1) {
  return Array.isArray(values) && values.length >= min && values.length <= max &&
    values.every((value) => matches(pattern, value)) &&
    new Set(values).size === values.length;
}

export function parseAdvisoryCatalog(contents, now = Date.now()) {
  const catalog = JSON.parse(contents);
  const published = timestamp(catalog?.publishedAt);
  requireValid(
    catalog?.version === 1 && published <= now &&
    Array.isArray(catalog.advisories) && catalog.advisories.length <= 256,
    "Invalid advisory catalog or publication time",
  );
  const seen = new Map();
  for (const entry of catalog.advisories) {
    const issued = timestamp(entry?.publishedAt);
    const expires = timestamp(entry?.expiresAt);
    requireValid(
      matches(idPattern, entry?.id) && !seen.has(entry.id) &&
      uniqueStrings(entry.cves, cvePattern, 100) &&
      matches(digestPattern, entry.fixedDigest) &&
      issued <= published && expires > issued && expires - issued <= maxLifetime,
      "Invalid advisory identity, fixed digest, CVEs or lifetime",
    );
    const { digests, snapshotRange } = entry.affected ?? {};
    requireValid(
      snapshotRange === undefined
        ? uniqueStrings(digests, digestPattern, 512) && !digests.includes(entry.fixedDigest)
        : digests === undefined && date(snapshotRange?.from) && date(snapshotRange?.through) &&
          snapshotRange.from <= snapshotRange.through,
      "Invalid advisory affected Base digests or snapshot range",
    );
    if (Object.hasOwn(entry, "supersedes")) {
      requireValid(
        uniqueStrings(entry.supersedes, idPattern, 256) &&
        entry.supersedes.every((id) => {
          const prior = seen.get(id);
          return prior && timestamp(prior.publishedAt) < issued &&
            prior.cves.every((cve) => entry.cves.includes(cve));
        }),
        "An advisory can only supersede earlier entries covering the same CVEs",
      );
    }
    seen.set(entry.id, entry);
  }
  return catalog;
}

export function validateAdvisoryProgress(previous, next) {
  if (!previous || isDeepStrictEqual(previous, next)) return;
  const entries = new Map(next.advisories.map((entry) => [entry.id, entry]));
  requireValid(
    timestamp(previous.publishedAt) < timestamp(next.publishedAt) &&
    previous.advisories.every((entry) => isDeepStrictEqual(entry, entries.get(entry.id))),
    "Advisory catalog was replayed or rewrote previously published advisories",
  );
}

export function effectiveAdvisories(catalog) {
  const entries = catalog?.advisories ?? [];
  const superseded = new Set(entries.flatMap((entry) => entry.supersedes ?? []));
  return entries.filter((entry) => !superseded.has(entry.id));
}

export function advisoryAffects(entry, base) {
  if (base.digest === entry.fixedDigest) return false;
  if (entry.affected.digests) return entry.affected.digests.includes(base.digest);
  const { from, through } = entry.affected.snapshotRange;
  return date(base.snapshotDate) && base.snapshotDate >= from && base.snapshotDate <= through;
}

export function advisoryIsFresh(entry, now = Date.now()) {
  return timestamp(entry.publishedAt) <= now && now < timestamp(entry.expiresAt);
}

export async function verifyAdvisoryEnvelope(contents, directory, verify) {
  requireValid(Buffer.byteLength(contents) <= maxAdvisoryBytes, "Advisory catalog exceeds the size limit");
  const { payload, bundle } = JSON.parse(contents);
  requireValid(
    typeof payload === "string" && payload.length > 0 &&
    bundle && typeof bundle === "object" && !Array.isArray(bundle),
    "Invalid signed advisory envelope",
  );
  const stage = await mkdtemp(join(directory, "advisories-"));
  try {
    const artifact = join(stage, "catalog.json");
    const proof = join(stage, "attestation.json");
    await writeFile(artifact, payload, { mode: 0o600 });
    await writeFile(proof, JSON.stringify(bundle), { mode: 0o600 });
    await verify([
      "attestation", "verify", artifact, "--bundle", proof,
      "--repo", project, "--source-ref", sourceRef,
      "--cert-identity", `https://github.com/${project}/${workflow}@${sourceRef}`,
      "--predicate-type", "https://slsa.dev/provenance/v1",
      "--deny-self-hosted-runners",
    ], stage);
    return {
      catalog: parseAdvisoryCatalog(payload),
      digest: `sha256:${createHash("sha256").update(payload).digest("hex")}`,
    };
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

export async function fetchAdvisoryCatalog({ fetchImpl, verify, directory, previous }) {
  const response = await fetchImpl(feedUrl, { redirect: "error", cache: "no-store" });
  if (response.status === 404 && !previous) {
    await response.body?.cancel();
    return null;
  }
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(`Advisory catalog unavailable (HTTP ${response.status})`);
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    requireValid(bytes <= maxAdvisoryBytes, "Advisory catalog exceeds the size limit");
    chunks.push(chunk);
  }
  const verified = await verifyAdvisoryEnvelope(Buffer.concat(chunks), directory, verify);
  validateAdvisoryProgress(previous?.catalog, verified.catalog);
  requireValid(
    !previous || previous.catalog.publishedAt !== verified.catalog.publishedAt ||
      previous.digest === verified.digest,
    "The advisory catalog changed without a new publication time",
  );
  return verified;
}
