import { collectCveJson, isCandidateId, timestamp } from "./public-feed.mjs";

const source = "cvelistV5";
export const cveRequestLimit = 12;
const statuses = new Set(["affected", "unaffected", "unknown"]);
const text = (value) =>
  typeof value === "string" &&
  value.length <= 512 &&
  value.trim().length > 0 &&
  !/\p{Cc}/u.test(value);

function versionEvidence(row) {
  if (!text(row?.version) || !statuses.has(row.status)) return null;
  const { version, status, versionType, lessThan, lessThanOrEqual, changes } =
    row;
  if (
    (lessThan !== undefined && lessThanOrEqual !== undefined) ||
    ((lessThan !== undefined || lessThanOrEqual !== undefined) &&
      !text(versionType)) ||
    ![versionType, lessThan, lessThanOrEqual].every(
      (value) => value === undefined || text(value),
    )
  )
    return null;
  const evidence = { version, status, versionType, lessThan, lessThanOrEqual };
  if (changes !== undefined) {
    if (
      !Array.isArray(changes) ||
      changes.length > 128 ||
      !changes.every(
        (change) => text(change?.at) && statuses.has(change.status),
      )
    )
      return null;
    evidence.changes = changes.map(({ at, status }) => ({ at, status }));
  }
  return evidence;
}

function productEvidence(row) {
  if (!text(row?.vendor) || !text(row.product)) return null;
  const { vendor, product, packageName, defaultStatus, platforms, versions } =
    row;
  if (
    (packageName !== undefined && !text(packageName)) ||
    (platforms !== undefined &&
      (!Array.isArray(platforms) ||
        platforms.length > 128 ||
        !platforms.every(text))) ||
    (defaultStatus !== undefined && !statuses.has(defaultStatus))
  )
    return null;
  const evidence = { vendor, product, packageName, defaultStatus, platforms };
  if (versions === undefined) return defaultStatus ? evidence : null;
  if (!Array.isArray(versions) || !versions.length || versions.length > 512)
    return null;
  evidence.versions = versions.map(versionEvidence);
  return evidence.versions.includes(null) ? null : evidence;
}

// Same projection for wire and cache. Only keep CNA evidence, never URLs,
// descriptions, suggested actions or a derived verdict about a Base.
export function projectCveRecord(id, data, through = Date.now()) {
  const meta = data?.cveMetadata;
  if (
    data?.dataType !== "CVE_RECORD" ||
    !["5.0", "5.1", "5.2"].includes(data.dataVersion) ||
    meta?.cveId !== id
  )
    return null;
  const dateUpdated = timestamp(meta.dateUpdated, through);
  const datePublished = timestamp(meta.datePublished, through);
  if (
    !dateUpdated ||
    (meta.datePublished !== undefined &&
      (!datePublished || datePublished > dateUpdated))
  )
    return null;
  const cveMetadata = { cveId: id, state: meta.state, dateUpdated };
  if (datePublished) cveMetadata.datePublished = datePublished;
  const record = {
    dataType: "CVE_RECORD",
    dataVersion: data.dataVersion,
    cveMetadata,
  };
  const affected = data.containers?.cna?.affected;
  if (meta.state === "REJECTED") {
    const rejected = timestamp(meta.dateRejected, through);
    if (
      !rejected ||
      rejected > dateUpdated ||
      (datePublished && rejected < datePublished) ||
      affected !== undefined
    )
      return null;
    cveMetadata.dateRejected = rejected;
    return record;
  }
  if (
    meta.state !== "PUBLISHED" ||
    !datePublished ||
    meta.dateRejected !== undefined ||
    !Array.isArray(affected) ||
    !affected.length ||
    affected.length > 256
  )
    return null;
  const products = affected.map(productEvidence);
  if (products.includes(null)) return null;
  return { ...record, containers: { cna: { affected: products } } };
}

async function readCandidate(id, previous) {
  const cached =
    previous?.source === source &&
    ["ok", "rejected"].includes(previous.status) &&
    timestamp(previous.fetchedAt)
      ? projectCveRecord(id, previous.record)
      : null;
  const result = await collectCveJson(
    id,
    cached ? previous.etag : null,
    cached ? previous.lastModified : null,
  );
  const checkedAt = new Date().toISOString();
  const base = { source, id, checkedAt };
  if (result.reason === "rate-limit")
    return { ...base, ...result, status: "deferred" };
  if (result.status !== "ok" && result.status !== "unchanged")
    return { ...base, ...result };
  const revalidated = result.status === "unchanged";
  const record = revalidated ? cached : projectCveRecord(id, result.data);
  if (!record) return { ...base, status: "invalid", reason: "record" };
  if (cached && !revalidated) {
    const before = cached.cveMetadata.dateUpdated;
    const after = record.cveMetadata.dateUpdated;
    if (after < before) return { ...base, status: "invalid", reason: "stale" };
    if (after === before && JSON.stringify(cached) !== JSON.stringify(record))
      return { ...base, status: "invalid", reason: "conflict" };
  }
  return {
    ...base,
    status: record.cveMetadata.state === "REJECTED" ? "rejected" : "ok",
    fetchedAt: revalidated ? previous.fetchedAt : checkedAt,
    revalidated,
    etag: result.etag,
    lastModified: result.lastModified,
    record,
  };
}

// Caller supplies priority order and a trusted per-ID cache of prior successes.
export async function collectCveRecords(candidates, previous = {}) {
  if (
    !Array.isArray(candidates) ||
    !candidates.length ||
    candidates.length > 1000
  )
    return { status: "invalid", reason: "selection", records: {} };
  const records = {};
  let invalidCount = 0;
  let remaining = cveRequestLimit;
  let retryAfterMs;
  for (const id of candidates) {
    if (!isCandidateId(id)) {
      invalidCount++;
      continue;
    }
    if (Object.hasOwn(records, id)) continue;
    if (retryAfterMs !== undefined) {
      records[id] = {
        source,
        id,
        status: "deferred",
        reason: "rate-limit",
        retryAfterMs,
      };
    } else if (remaining === 0) {
      records[id] = { source, id, status: "deferred", reason: "budget" };
    } else {
      remaining--;
      const result = await readCandidate(id, previous?.[id]);
      records[id] = result;
      if (result.reason === "rate-limit") retryAfterMs = result.retryAfterMs;
    }
  }
  const complete =
    !invalidCount &&
    Object.values(records).every((row) =>
      ["ok", "rejected"].includes(row.status),
    );
  return { status: complete ? "ok" : "partial", invalidCount, records };
}
