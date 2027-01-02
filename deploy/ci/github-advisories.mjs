import {
  advisoryPageSize,
  advisoryPair,
  collectAdvisoryPage,
  isCandidateId,
  nextAdvisoryCursor,
  timestamp,
} from "./public-feed.mjs";

const source = "github-advisories";
const ghsa =
  /^GHSA-[23456789cfghjmpqrvwx]{4}-[23456789cfghjmpqrvwx]{4}-[23456789cfghjmpqrvwx]{4}$/;
const text = (value) =>
  typeof value === "string" &&
  value.trim() &&
  value.length <= 512 &&
  !/\p{Cc}/u.test(value);
const same = (a, b) => a?.ecosystem === b.ecosystem && a.name === b.name;

// Retain only this coordinate's ranges. Keep the wire shape for cache validation.
function project(row, pair) {
  const id = row?.ghsa_id;
  const published = timestamp(row?.published_at);
  const updated = timestamp(row?.updated_at);
  const withdrawn = timestamp(row?.withdrawn_at);
  if (
    typeof id !== "string" ||
    !ghsa.test(id) ||
    !published ||
    !updated ||
    published > updated ||
    (row.withdrawn_at != null &&
      (!withdrawn || withdrawn < published || withdrawn > updated)) ||
    !Array.isArray(row.vulnerabilities) ||
    row.vulnerabilities.length > 256
  )
    return null;
  const aliases = new Set();
  if (row.cve_id != null) {
    if (!isCandidateId(row.cve_id)) return null;
    aliases.add(row.cve_id);
  }
  const identifiers = row.identifiers ?? [];
  if (!Array.isArray(identifiers) || identifiers.length > 64) return null;
  for (const item of identifiers) {
    if (item?.type === "GHSA" && item.value === id) continue;
    if (item?.type !== "CVE" || !isCandidateId(item.value)) return null;
    aliases.add(item.value);
  }
  const ranges = new Map();
  for (const item of row.vulnerabilities) {
    if (!same(item?.package, pair)) continue;
    const { vulnerable_version_range: range, first_patched_version: patched } =
      item;
    if (!text(range) || (patched != null && !text(patched))) return null;
    ranges.set(JSON.stringify([range, patched]), {
      package: pair,
      vulnerable_version_range: range,
      first_patched_version: patched ?? null,
    });
  }
  if (!ranges.size) return null;
  return {
    ghsa_id: id,
    published_at: published,
    updated_at: updated,
    withdrawn_at: withdrawn,
    identifiers: [...aliases].sort().map((value) => ({ type: "CVE", value })),
    vulnerabilities: [...ranges.keys()].sort().map((key) => ranges.get(key)),
  };
}

function cacheFor(previous, pair) {
  if (
    previous?.source !== source ||
    previous.status !== "ok" ||
    !same(previous.pair, pair) ||
    previous.pages !== 1 ||
    !timestamp(previous.fetchedAt) ||
    !Array.isArray(previous.advisories) ||
    previous.count !== previous.advisories.length ||
    previous.count >= advisoryPageSize
  )
    return null;
  const rows = previous.advisories.map((row) => project(row, pair));
  if (
    rows.includes(null) ||
    new Set(rows.map((row) => row.ghsa_id)).size !== rows.length
  )
    return null;
  return {
    etag: previous.etag,
    lastModified: previous.lastModified,
    fetchedAt: previous.fetchedAt,
    rows,
  };
}

async function readPair(pair, previous, budget) {
  const cache = cacheFor(previous, pair);
  const rows = new Map();
  const cursors = new Set();
  let after = null;
  let pages = 0;
  function finish(status, details) {
    return {
      source,
      pair,
      status,
      pages,
      checkedAt: pages ? new Date().toISOString() : null,
      count: rows.size,
      advisories: [...rows.keys()].sort().map((id) => rows.get(id)),
      ...details,
    };
  }
  for (;;) {
    if (budget.retryAfterMs !== undefined)
      return finish("rate-limited", { retryAfterMs: budget.retryAfterMs });
    if (!budget.left || pages === 3)
      return finish("incomplete", { reason: "budget" });
    budget.left--;
    pages++;
    const page = await collectAdvisoryPage(pair, after, after ? null : cache);
    if (page.retryAfterMs !== undefined)
      budget.retryAfterMs = page.retryAfterMs;
    if (page.reason === "rate-limit")
      return finish("rate-limited", { retryAfterMs: page.retryAfterMs });
    if (page.status === "missing")
      return finish(pages === 1 ? "unavailable" : "incomplete", {
        reason: page.reason,
      });
    const revalidated = page.status === "unchanged";
    const data = revalidated ? cache?.rows : page.data;
    if (!Array.isArray(data) || data.length > advisoryPageSize)
      return finish("incomplete", { reason: "invalid" });
    for (const item of data) {
      const row = project(item, pair);
      if (!row) return finish("incomplete", { reason: "invalid" });
      const old = rows.get(row.ghsa_id);
      if (old && JSON.stringify(old) !== JSON.stringify(row))
        return finish("incomplete", { reason: "conflict" });
      rows.set(row.ghsa_id, row);
    }
    const next = nextAdvisoryCursor(pair, page.link);
    if (next === null) {
      if (data.length === advisoryPageSize)
        return finish("incomplete", { reason: "pagination" });
      return finish("ok", {
        revalidated,
        fetchedAt: revalidated ? cache.fetchedAt : new Date().toISOString(),
        etag: pages === 1 ? page.etag : null,
        lastModified: pages === 1 ? page.lastModified : null,
      });
    }
    if (!next || cursors.has(next) || revalidated)
      return finish("incomplete", { reason: "pagination" });
    cursors.add(next);
    after = next;
  }
}

export async function collectGithubAdvisories(requested, previous) {
  if (!Array.isArray(requested) || !requested.length || requested.length > 100)
    return { status: "incomplete", reason: "selection", results: [] };
  const pairs = new Map();
  let unsupported = 0;
  for (const item of requested) {
    if (!advisoryPair(item)) {
      unsupported++;
      continue;
    }
    const { ecosystem, name } = item;
    pairs.set(ecosystem + "/" + name, { ecosystem, name });
  }
  const budget = { left: 8 };
  const results = [];
  for (const pair of pairs.values()) {
    const prior =
      Array.isArray(previous?.results) && previous.results.length <= 100
        ? previous.results.find((row) => same(row?.pair, pair))
        : null;
    results.push(await readPair(pair, prior, budget));
  }
  return {
    status:
      unsupported || results.some((row) => row.status !== "ok")
        ? "incomplete"
        : "ok",
    unsupported,
    results,
  };
}
