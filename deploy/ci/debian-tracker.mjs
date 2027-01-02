import { collectPublicJson } from "./public-feed.mjs";

const source = "debian-tracker";
const packageName = /^[a-z0-9][a-z0-9+.-]{1,254}$/;
const codename = /^[a-z][a-z0-9-]{0,63}$/;
const version = /^(?:[0-9]+:)?[0-9][a-zA-Z0-9.+:~-]{0,255}$/;
const known = new Set(["open", "resolved"]);
const record = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const matches = (pattern, value) =>
  typeof value === "string" && pattern.test(value);

// Inputs are usr/lib/os-release and var/lib/dpkg/status from the same root.
// Never source shell text from an image.
export function debianInventory(osRelease, status) {
  const invalid = { status: "invalid" };
  if (typeof osRelease !== "string" || typeof status !== "string")
    return invalid;
  const os = new Map();
  for (const line of osRelease.split(/\r?\n/)) {
    if (!/^(ID|VERSION_CODENAME)=/.test(line)) continue;
    const match = /^(ID|VERSION_CODENAME)=(["']?)([a-z0-9-]+)\2$/.exec(line);
    if (!match || os.has(match[1])) return invalid;
    os.set(match[1], match[3]);
  }
  const release = os.get("VERSION_CODENAME");
  if (os.get("ID") !== "debian" || !release) return { status: "missing" };
  if (!codename.test(release)) return invalid;

  const installed = [];
  for (const paragraph of status.replaceAll("\r\n", "\n").split(/\n\n+/)) {
    if (!paragraph.trim()) continue;
    const fields = new Map();
    let key;
    for (const line of paragraph.split("\n")) {
      if (!line) continue;
      if (/^[ \t]/.test(line)) {
        if (!key || ["package", "status", "source", "version"].includes(key))
          return invalid;
        continue;
      }
      const colon = line.indexOf(":");
      key = line.slice(0, colon).toLowerCase();
      if (colon < 1 || fields.has(key)) return invalid;
      fields.set(key, line.slice(colon + 1).trim());
    }
    const binary = fields.get("package");
    const state = fields.get("status");
    if (!matches(packageName, binary) || !state) return invalid;
    if (/^\S+ ok (?:config-files|not-installed)$/.test(state)) continue;
    if (!/^(?:install|hold|deinstall|purge|unknown) ok installed$/.test(state))
      return invalid;
    const binaryVersion = fields.get("version");
    const parsed = /^(\S+)(?:[ \t]+\(([^()]+)\))?$/.exec(
      fields.get("source") ?? binary,
    );
    const sourcePackage = parsed?.[1];
    const sourceVersion = parsed?.[2] ?? binaryVersion;
    if (
      !matches(packageName, sourcePackage) ||
      !matches(version, binaryVersion) ||
      !matches(version, sourceVersion)
    )
      return invalid;
    installed.push({
      binary,
      binaryVersion,
      sourcePackage,
      sourceVersion,
      release,
    });
  }
  return installed.length ? { status: "ok", installed } : { status: "missing" };
}

function selection(requested) {
  if (
    !Array.isArray(requested) ||
    !requested.length ||
    requested.length > 100_000
  )
    return null;
  const pairs = new Map();
  for (const item of requested) {
    const { sourcePackage, release } = item ?? {};
    if (!matches(packageName, sourcePackage) || !matches(codename, release))
      return null;
    pairs.set(sourcePackage + "/" + release, { sourcePackage, release });
  }
  return [...pairs.keys()].sort().map((key) => pairs.get(key));
}

// Keep the tracker field names so a stored projection can be checked again.
// A missing suite is different from an open issue or a fix with version "0".
function project(data, pairs) {
  if (
    !record(data) ||
    !Object.keys(data).length ||
    !Object.values(data).every(record)
  )
    return null;
  const groups = [];
  let remaining = 100_000;
  for (const { sourcePackage, release } of pairs) {
    const entries = Object.hasOwn(data, sourcePackage)
      ? data[sourcePackage]
      : {};
    if (!record(entries)) return null;
    const issues = [];
    for (const id of Object.keys(entries).sort()) {
      if (
        --remaining < 0 ||
        !/^(?:CVE-\d{4}-\d{4,19}|TEMP-[A-Za-z0-9-]{1,64})$/.test(id)
      )
        return null;
      const releases = entries[id]?.releases;
      if (!record(releases)) return null;
      if (!Object.hasOwn(releases, release)) {
        issues.push({ id, status: null, fixed_version: null });
        continue;
      }
      const evidence = releases[release];
      if (
        !record(evidence) ||
        !matches(/^[a-z][a-z0-9_-]{0,63}$/, evidence.status) ||
        (Object.hasOwn(evidence, "fixed_version") &&
          !matches(version, evidence.fixed_version))
      )
        return null;
      issues.push({
        id,
        status: evidence.status,
        fixed_version: evidence.fixed_version ?? null,
      });
    }
    const coverage =
      !issues.length || issues.some((issue) => issue.status === null)
        ? "missing"
        : issues.some((issue) => !known.has(issue.status))
          ? "unknown"
          : "ok";
    groups.push({
      sourcePackage,
      release,
      coverage,
      count: issues.length,
      issues,
    });
  }
  return groups;
}

// A validator refers to the full document. Only reuse it when the saved
// subset covers this exact request, including pairs with no records.
function cachedGroups(previous, pairs) {
  if (
    previous?.source !== source ||
    !["ok", "partial"].includes(previous.status) ||
    !Array.isArray(previous.groups) ||
    previous.groups.length !== pairs.length ||
    typeof previous.fetchedAt !== "string" ||
    !Number.isFinite(Date.parse(previous.fetchedAt)) ||
    new Date(previous.fetchedAt).toISOString() !== previous.fetchedAt ||
    Date.parse(previous.fetchedAt) > Date.now()
  )
    return null;
  const groups = [];
  let remaining = 100_000;
  for (const [index, pair] of pairs.entries()) {
    const cached = previous.groups[index];
    if (
      cached?.sourcePackage !== pair.sourcePackage ||
      cached.release !== pair.release ||
      !Array.isArray(cached.issues) ||
      cached.count !== cached.issues.length ||
      (remaining -= cached.issues.length) < 0
    )
      return null;
    const entries = Object.create(null);
    for (const issue of cached.issues) {
      if (
        typeof issue?.id !== "string" ||
        Object.hasOwn(entries, issue.id) ||
        (issue.status === null && issue.fixed_version !== null)
      )
        return null;
      const evidence = { status: issue.status };
      if (issue.fixed_version !== null)
        evidence.fixed_version = issue.fixed_version;
      entries[issue.id] = {
        releases: issue.status === null ? {} : { [pair.release]: evidence },
      };
    }
    const group = project({ [pair.sourcePackage]: entries }, [pair])?.[0];
    if (!group || group.coverage !== cached.coverage) return null;
    groups.push(group);
  }
  return groups;
}

export async function collectDebianTracker(requested, previous) {
  const pairs = selection(requested);
  if (!pairs)
    return { source, checkedAt: new Date().toISOString(), status: "invalid" };
  const cached = cachedGroups(previous, pairs);
  const result = await collectPublicJson(
    source,
    cached ? previous.etag : null,
    cached ? previous.lastModified : null,
  );
  const metadata = { source, checkedAt: new Date().toISOString() };
  const revalidated = result.status === "unchanged";
  if (!revalidated && result.status !== "ok") return { ...metadata, ...result };
  const groups = revalidated ? cached : project(result.data, pairs);
  if (!groups) return { ...metadata, status: "invalid" };
  const { etag, lastModified } = result;
  return {
    ...metadata,
    status: groups.every((group) => group.coverage === "ok") ? "ok" : "partial",
    revalidated,
    fetchedAt: revalidated ? previous.fetchedAt : metadata.checkedAt,
    etag,
    lastModified,
    groups,
  };
}
