import { reviewedPublicReleases } from "./debian-library-review.mjs";
import { collectGithubAdvisories } from "./github-advisories.mjs";
import { collectOsv } from "./osv.mjs";
import { osvQuery } from "./public-feed.mjs";

const binaryKey = ({ release, sourcePackage, binary }) =>
  JSON.stringify([release, sourcePackage, binary]);
const releaseKey = (platform, pkg) =>
  JSON.stringify([
    platform.architecture,
    platform.manifestDigest,
    binaryKey(pkg),
    pkg.binaryVersion,
    pkg.sourceVersion,
  ]);

function reviewedIndex() {
  const index = new Map();
  for (const row of reviewedPublicReleases()) {
    const key = releaseKey(row, row);
    // Duplicate approvals are ambiguous. Only literals from the reviewed
    // table may leave the runner, even when inventory has extra fields.
    const { ecosystem, name, version } = row;
    const input = { verifiedPublic: true, ecosystem, name, version };
    index.set(
      key,
      !index.has(key) && version === row.binaryVersion && osvQuery(input)
        ? input
        : null,
    );
  }
  return index;
}

async function batch(inputs, collect) {
  if (!inputs.length) return { status: "not-requested", results: [] };
  try {
    return await collect(inputs);
  } catch {
    return { status: "unavailable", results: [] };
  }
}

export async function reviewLibraries(
  debian,
  { github = collectGithubAdvisories, osv = collectOsv } = {},
) {
  if (!debian?.packageSets?.length)
    return { status: debian?.status === "limit" ? "limit" : "unavailable" };
  const approvals = reviewedIndex();
  const targets = new Map();
  const platforms = [];
  const seen = new Map();
  let unmapped = 0;
  let mapped = 0;
  let unavailable = 0;
  for (const [packageSet, set] of debian.packageSets.entries()) {
    const related = new Set();
    for (const library of set.libraries ?? [])
      for (const binary of library.binaries)
        related.add(binaryKey({ ...library, binary }));
    const candidates = new Map();
    for (const [installed, pkg] of set.installed.entries()) {
      const key = binaryKey(pkg);
      if (related.has(key))
        candidates.set(key, candidates.has(key) ? null : installed);
    }
    for (const platform of set.platforms) {
      if (
        platform.status !== "identified" ||
        set.inventoryStatus !== "ok" ||
        !set.libraries
      ) {
        unavailable++;
        continue;
      }
      const { architecture, manifestDigest } = platform;
      const native = JSON.stringify([architecture, manifestDigest]);
      if (seen.has(native)) {
        if (seen.get(native) !== packageSet) return { status: "unavailable" };
        continue;
      }
      seen.set(native, packageSet);
      const row = {
        packageSet,
        architecture,
        manifestDigest,
        matches: [],
        unmapped: 0,
      };
      platforms.push(row);
      if (mapped + unmapped + candidates.size > 100_000)
        return { status: "limit" };
      for (const installed of candidates.values()) {
        const input =
          installed === null
            ? null
            : approvals.get(releaseKey(platform, set.installed[installed]));
        if (!input) {
          row.unmapped++;
          unmapped++;
          continue;
        }
        mapped++;
        const key = JSON.stringify([
          input.ecosystem,
          input.name,
          input.version,
        ]);
        targets.set(key, input);
        row.matches.push({ installed, key });
      }
    }
  }
  // Deterministic selection across tag order, equivalent images and CPUs.
  const keys = [...targets.keys()].sort().slice(0, 100);
  const selected = new Map(keys.map((key, i) => [key, i]));
  for (const platform of platforms)
    platform.matches = platform.matches.map(({ installed, key }) => ({
      installed,
      target: selected.get(key) ?? null,
    }));
  const inputs = keys.map((key) => targets.get(key));
  const pairs = new Map();
  const queries = inputs.map((input) => {
    const { ecosystem, name, version } = input;
    const key = JSON.stringify([ecosystem, name]);
    if (!pairs.has(key)) pairs.set(key, { ecosystem, name });
    return { ecosystem, name, version, query: osvQuery(input) };
  });
  const ghsa = await batch([...pairs.values()], github);
  const versions = await batch(inputs, osv);
  const deferred = targets.size - keys.length;
  const partial =
    unavailable ||
    unmapped ||
    deferred ||
    !mapped ||
    ghsa.status !== "ok" ||
    versions.status !== "ok";
  return {
    status: partial ? "partial" : "ok",
    bundledTexLibraries: "unassessed",
    platforms,
    mapped,
    unmapped,
    unavailable,
    deferred,
    queries,
    ghsa,
    osv: versions,
  };
}
