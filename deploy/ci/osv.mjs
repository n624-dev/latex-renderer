import {
  collectOsvPage,
  osvPageToken,
  osvQuery,
  timestamp,
} from "./public-feed.mjs";

const identifier = (value) =>
  typeof value === "string" &&
  value.length <= 128 &&
  /^[A-Za-z0-9][A-Za-z0-9._:]+-[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value);
const version = (value) =>
  typeof value === "string" &&
  /^[A-Za-z0-9][A-Za-z0-9.+_!~-]{0,127}$/.test(value);
const object = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function projectRange(range) {
  if (
    !["SEMVER", "ECOSYSTEM", "GIT"].includes(range?.type) ||
    !Array.isArray(range.events) ||
    !range.events.length ||
    range.events.length > 256
  )
    return null;
  const events = [];
  for (const event of range.events) {
    if (!object(event) || Object.keys(event).length !== 1) return null;
    const [key] = Object.keys(event);
    if (
      !["introduced", "fixed", "last_affected", "limit"].includes(key) ||
      (!(key === "limit" && event[key] === "*") && !version(event[key]))
    )
      return null;
    events.push({ [key]: event[key] });
  }
  if (!events.some((event) => event.introduced !== undefined)) return null;
  return { type: range.type, events };
}

function project(row, query) {
  const modified = timestamp(row?.modified);
  const published = timestamp(row?.published);
  const withdrawn = timestamp(row?.withdrawn);
  if (
    !identifier(row?.id) ||
    !modified ||
    (row.published !== undefined && (!published || published > modified)) ||
    (row.withdrawn !== undefined &&
      (!withdrawn ||
        withdrawn > modified ||
        (published && withdrawn < published))) ||
    !Array.isArray(row.affected) ||
    row.affected.length > 256
  )
    return null;
  const aliases = row.aliases === undefined ? [] : row.aliases;
  if (
    !Array.isArray(aliases) ||
    aliases.length > 128 ||
    !aliases.every(identifier)
  )
    return null;
  const affected = new Map();
  for (const item of row.affected) {
    if (
      item?.package?.ecosystem !== query.package.ecosystem ||
      item.package.name !== query.package.name
    )
      continue;
    const { ranges = [], versions = [] } = item;
    if (
      !Array.isArray(ranges) ||
      ranges.length > 128 ||
      !Array.isArray(versions) ||
      versions.length > 10000 ||
      !versions.every(version)
    )
      return null;
    const evidence = ranges.map(projectRange);
    if (evidence.includes(null)) return null;
    const listed = versions.includes(query.version);
    if (!listed && !ranges.length) continue;
    // Preserve source assertions without interpreting version ordering.
    const entry = {
      package: query.package,
      ranges: evidence,
      versions: listed ? [query.version] : [],
    };
    affected.set(JSON.stringify(entry), entry);
  }
  if (!affected.size) return null;
  return {
    id: row.id,
    aliases: [...new Set(aliases)].sort(),
    modified,
    published,
    withdrawn,
    affected: [...affected.keys()].sort().map((key) => affected.get(key)),
  };
}

async function readVersion(input, query, budget) {
  const rows = new Map();
  const tokens = new Set();
  let token = null;
  let pages = 0;
  function finish(status, details = {}) {
    return {
      source: "osv",
      query,
      status,
      pages,
      checkedAt: pages ? new Date().toISOString() : null,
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
    const result = await collectOsvPage(input, token);
    if (result.reason === "rate-limit") {
      budget.retryAfterMs = result.retryAfterMs;
      return finish("rate-limited", { retryAfterMs: budget.retryAfterMs });
    }
    if (result.status === "missing")
      return finish(pages === 1 ? "unavailable" : "incomplete", {
        reason: result.reason,
      });
    const data = result.data;
    // An empty OSV query result can be encoded as {}.
    if (
      !object(data) ||
      Object.keys(data).some(
        (key) => !["vulns", "next_page_token"].includes(key),
      ) ||
      (data.vulns !== undefined &&
        (!Array.isArray(data.vulns) || data.vulns.length > 500))
    )
      return finish("incomplete", { reason: "invalid" });
    for (const item of data.vulns ?? []) {
      const row = project(item, query);
      if (!row) return finish("incomplete", { reason: "invalid" });
      const old = rows.get(row.id);
      if (old && JSON.stringify(row) !== JSON.stringify(old))
        return finish("incomplete", { reason: "conflict" });
      rows.set(row.id, row);
    }
    if (data.next_page_token === undefined) return finish("ok");
    token = data.next_page_token;
    if (!osvPageToken(token) || tokens.has(token))
      return finish("incomplete", { reason: "pagination" });
    tokens.add(token);
  }
}

export async function collectOsv(requested) {
  if (!Array.isArray(requested) || !requested.length || requested.length > 100)
    return { status: "incomplete", reason: "selection", results: [] };
  const selected = new Map();
  let unsupported = 0;
  for (const item of requested) {
    const input = { ...item };
    const query = osvQuery(input);
    if (!query) {
      unsupported++;
      continue;
    }
    selected.set(JSON.stringify(query), { input, query });
  }
  const budget = { left: 8 };
  const results = [];
  for (const { input, query } of selected.values())
    results.push(await readVersion(input, query, budget));
  return {
    status:
      unsupported || results.some((row) => row.status !== "ok")
        ? "incomplete"
        : "ok",
    unsupported,
    results,
  };
}
