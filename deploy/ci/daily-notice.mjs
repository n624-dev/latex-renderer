import { createHash } from "node:crypto";

export const dailyCoverage =
  "Required Trivy scan of Debian packages. Optional evidence supports investigation only. Application dependencies are outside the scan.";

// Hash explicit tuples, never whole reports (tags, clocks, validators and
// sample order are deliberately absent). Keep the checkpoint out of JSON.
export function noticeKey(...fields) {
  return createHash("sha256")
    .update(JSON.stringify(fields))
    .digest("base64url");
}

export function noticeArchitectures(platforms) {
  const names = new Set();
  for (const row of platforms ?? [])
    names.add(
      ["amd64", "arm64"].includes(row.architecture)
        ? row.architecture
        : "unknown",
    );
  if (!names.size) names.add("unknown");
  return [...names].sort();
}

const count = (value) =>
  Number.isSafeInteger(value) && value >= 0 ? value : 0;
const sum = (rows, value) =>
  rows.reduce((total, row) => total + count(value(row)), 0);
const dueWindow = 7 * 86400000;

function ctanStatus(review) {
  if (review === undefined) return null;
  return ["ok", "stale", "invalid", "unavailable"].includes(review?.status)
    ? review.status
    : "invalid";
}

function observations(scan, now) {
  const {
    groups,
    notScanned = [],
    priorityReview: p,
    debianReview: d,
    texReview: t,
    cveSelection: selection,
  } = scan;
  const platforms = t?.platforms ?? [];
  const cves = t?.cves;
  const queue = cves?.queue;
  const policy = p?.policy ?? [];
  const due = policy.filter(
    (entry) =>
      entry.status === "expired" ||
      Date.parse(entry.expired_at) <= now + dueWindow,
  );
  const gaps = {
    scan: Number(!groups.length),
    unscanned: notScanned.length,
    priority: Number(!!p && !p.totals),
    invalidReviews: count(p?.coverage?.invalidExceptions),
    exclusions: (p?.exclusions ?? []).filter(
      (row) =>
        row.reviews.length !== 1 || policy[row.reviews[0]]?.status !== "active",
    ).length,
    kev: Number(!!p && p.kev?.status !== "ok"),
    debian: Number(!!d && d.status !== "ok"),
    unavailableDebian: Number(!!d && !d.packageSets),
    tracker: Number(!!d && !["ok", "partial"].includes(d.tracker?.status)),
    packages: sum(
      d?.packageSets ?? [],
      (set) => set.installed.filter((pkg) => pkg.coverage !== "ok").length,
    ),
    debianInventories: (d?.packageSets ?? []).filter(
      (set) => set.inventoryStatus !== "ok",
    ).length,
    identities:
      count(p?.coverage?.unavailablePlatforms) + count(t?.invalidIdentities),
    tex: Number(!!t && t.status !== "ok"),
    unavailableTex: Number(!!t && !t.platforms),
    missingInventory: platforms.filter((row) => !row.engines).length,
    upstream: Number(!!t && t.upstream?.status !== "ok"),
    inventory: platforms.filter((row) => row.inventoryStatus !== "ok").length,
    revisions: sum(platforms, (row) =>
      ["unknown", "missing", "ambiguous"].reduce(
        (n, k) => n + count(row.comparison?.counts[k]),
        0,
      ),
    ),
    discovery:
      !cves || cves.discovery === "complete"
        ? 0
        : cves.discovery === "partial"
          ? 1
          : 2,
    unavailableRecords: Number(!!cves && !cves.counts),
    unavailableMatches: platforms.filter(
      (row) => row.cves?.status === "unavailable",
    ).length,
    candidates: Number(!!cves && cves.status !== "ok"),
    missing:
      count(cves?.counts?.missing) +
      count(cves?.counts?.invalid) +
      count(cves?.invalidCount) +
      count(selection?.invalid),
    deferred:
      count(selection?.deferred) +
      count(cves?.counts?.deferred) +
      count(queue?.pending),
    queue: count(queue?.gaps) + count(queue?.invalid) + count(queue?.overflow),
    selection: Number(selection?.status === "unavailable"),
    engines: sum(
      platforms,
      (row) =>
        count(row.cves?.unknownStatuses) +
        count(row.cves?.counts?.["product-only"]) +
        count(row.cves?.unresolved) +
        count(row.cves?.unmatched) +
        count(row.cves?.counts?.ambiguous) +
        count(row.cves?.counts?.["unknown-version"]),
    ),
  };
  return { due, gaps, platforms };
}

export function formatDailySummary(scan) {
  const { groups, priorityReview: p, texReview: t, debianReview: d } = scan;
  const { due, gaps, platforms } = observations(
    scan,
    Date.parse(scan.scannedAt),
  );
  const expired = due.filter((row) => row.status === "expired").length;
  const soon = scan.notice?.dueSoon ?? due.length - expired;
  const findings = sum(groups, (g) => g.findings.length);
  const fixable = sum(groups, (g) => g.findings.filter((f) => f.fixed).length);
  const lines = [
    "## Daily Base review",
    "",
    dailyCoverage,
    "",
    "### Required Debian scan",
    `- Package sets scanned ${groups.length}. Images not scanned ${gaps.unscanned}.`,
    `- Trivy findings ${findings}. Fixable ${fixable}. Unresolved ${findings - fixable}.`,
    `- Critical ${sum(groups, (g) => g.counts.CRITICAL.total)}. High ${sum(groups, (g) => g.counts.HIGH.total)}. Excluded ${sum(groups, (g) => g.excluded.length)}.`,
    "",
    "### Optional evidence",
  ];
  if (p?.totals)
    lines.push(
      `- KEV matches ${gaps.kev ? "unavailable" : count(p.totals.knownExploited)}. KEV matches among exclusions ${gaps.kev ? "unavailable" : p.exclusions.filter((row) => row.kev).length}. Debian investigation-only leads ${count(p.totals["investigation-only"])}.`,
      `- Exception reviews due within seven days ${count(soon)}. Expired ${expired}. Unverified exclusions ${gaps.exclusions}. Invalid reviews ${gaps.invalidReviews}.`,
    );
  else
    lines.push(
      p
        ? "- Priority and exception review unavailable."
        : "- Priority and exception review not requested.",
    );
  if (d)
    lines.push(
      `- Debian tracker coverage ${gaps.debian ? "incomplete" : "complete"}. Packages with incomplete evidence ${gaps.packages}.`,
    );
  if (t)
    lines.push(
      `- TeX Live inventories ${platforms.length}. Incomplete or unavailable ${gaps.inventory}. Upstream ${gaps.upstream ? "unavailable" : "available"}.`,
      `- Revision differences ${sum(platforms, (row) => count(row.comparison?.counts.newer) + count(row.comparison?.counts.older))}. Engine investigation-only leads ${sum(platforms, (row) => sum(Object.values(row.cves?.counts ?? {}), count))}.`,
      `- TeX upstream fix evidence by package. Explicit ${sum(platforms, (row) => row.comparison?.fixEvidence?.counts.explicit)}. Unconfirmed ${sum(platforms, (row) => row.comparison?.fixEvidence?.counts.unconfirmed)}. Missing ${sum(platforms, (row) => row.comparison?.fixEvidence?.counts.missing)}.`,
      `- CVE discovery ${gaps.unavailableTex ? "unavailable" : !t.cves ? "not requested" : gaps.discovery === 2 ? "missing" : gaps.discovery ? "partial" : "complete"}. Deferred ${gaps.deferred}. Missing or invalid ${gaps.missing}.`,
    );
  if (t?.cves)
    lines.push(
      `- CVE records ${t.cves.status === "empty" ? "empty selection" : gaps.unavailableRecords ? "unavailable" : gaps.candidates ? "partial" : "available"}. Unmatched products ${sum(platforms, (row) => row.cves?.unmatched)}. Unresolved engines ${sum(platforms, (row) => row.cves?.unresolved)}.`,
    );
  const libraries = scan.libraryReview;
  if (libraries?.platforms) {
    lines.push(
      `- Related library coverage ${libraries.status === "ok" ? "complete for selected binaries" : "incomplete"}. Mapped ${count(libraries.mapped)}. Unmapped ${count(libraries.unmapped)}. Platforms unavailable ${count(libraries.unavailable)}. Versions deferred ${count(libraries.deferred)}. Bundled TeX libraries unassessed.`,
    );
    for (const [label, batch] of [
      ["GHSA", libraries.ghsa],
      ["OSV", libraries.osv],
    ]) {
      const status = ["ok", "incomplete", "not-requested"].includes(
        batch.status,
      )
        ? batch.status
        : "unavailable";
      lines.push(
        `- ${label} ${status}. Investigation leads ${sum(batch.results, (row) => row.advisories.length)}. Incomplete queries ${batch.results.filter((row) => row.status !== "ok").length}. Rate-limited ${batch.results.filter((row) => row.status === "rate-limited").length}.`,
      );
    }
  } else if (libraries) lines.push("- Related library review unavailable.");
  const ctan = ctanStatus(scan.ctanReview);
  if (ctan)
    lines.push(
      `- CTAN announcements ${ctan}. Investigation leads ${count(scan.ctanReview?.leads?.length)}. Rolling coverage incomplete.`,
    );
  const delta = scan.cveSelection?.delta;
  if (delta) {
    const status = [
      "partial",
      "missing",
      "stale",
      "invalid",
      "overflow",
      "rate-limited",
    ].includes(delta.status)
      ? delta.status
      : "invalid";
    lines.push(
      `- CVE delta log ${status}. Leads ${count(delta.observed)}. Deferred by the log reader ${count(delta.deferred)}. Deferred during selection ${count(scan.cveSelection.deferred)}. Record lookups rate-limited ${count(t?.cves?.rateLimited)}.`,
    );
  }
  if (scan.notice)
    lines.push(
      scan.notice.status === "unavailable"
        ? "- Notice comparison unavailable."
        : scan.notice.notify
          ? "- Changes require review."
          : "- No new review items.",
    );
  lines.push(
    `- Coverage gaps ${(libraries && libraries.status !== "ok") || (ctan && ctan !== "ok") || Object.values(gaps).some(Boolean) ? "present" : "none reported for requested sources"}. See the JSON report for details.`,
    "",
  );
  return lines.join("\n");
}

const maxKeys = 65536;
function validKeys(keys) {
  return (
    Array.isArray(keys) &&
    keys.length <= maxKeys &&
    keys.every((key) => typeof key === "string" && /^[\w-]{43}$/.test(key))
  );
}

const categories = ["investigations", "exceptions", "coverage"];
function validState(previous, gaps) {
  return (
    previous?.schema === 1 &&
    validKeys(previous.findings) &&
    Array.isArray(previous.architectures) &&
    previous.architectures.length === previous.findings.length &&
    previous.architectures.length <= maxKeys &&
    previous.architectures.every(
      (list) =>
        Array.isArray(list) &&
        list.length > 0 &&
        list.length <= 3 &&
        list.every((arch) => ["amd64", "arm64", "unknown"].includes(arch)),
    ) &&
    categories.every((name) => validKeys(previous[name])) &&
    Object.keys(gaps).every(
      (name) =>
        Number.isSafeInteger(previous.gaps?.[name]) && previous.gaps[name] >= 0,
    )
  );
}

// Files accept only the sorted, unique identities produced by this scanner.
const gapFields = observations({ groups: [] }, 0).gaps;
const counters = new Set(["invalidReviews", "missing", "deferred", "queue"]);
const sortedUnique = (values) =>
  values.every((value, i) => !i || values[i - 1] < value);

export function validNoticeCheckpoint(state) {
  return (
    validState(state, gapFields) &&
    Object.keys(state).length === 4 + categories.length &&
    Object.keys(state.gaps).length === Object.keys(gapFields).length &&
    state.gaps.scan === 0 &&
    state.gaps.unscanned === 0 &&
    Object.entries(state.gaps).every(
      ([key, value]) =>
        counters.has(key) || value <= (key === "discovery" ? 2 : 1),
    ) &&
    state.architectures.every(sortedUnique) &&
    ["findings", ...categories].every(
      (name) =>
        sortedUnique(state[name]) &&
        state[name].every(
          (key) => Buffer.from(key, "base64url").toString("base64url") === key,
        ),
    )
  );
}

// v1 uses a fixed tuple. The validator requires sorted, unique sets and
// preserves the correspondence between findings and their architectures.
export function noticeFingerprint(state) {
  if (!validNoticeCheckpoint(state)) return null;
  const canonical = JSON.stringify([
    state.schema,
    Object.keys(state.gaps)
      .sort()
      .map((key) => [key, state.gaps[key]]),
    state.findings,
    state.architectures,
    state.investigations,
    state.exceptions,
    state.coverage,
  ]);
  return createHash("sha256").update(canonical).digest("hex");
}

// Ignore validators, retry delays and timestamps. Preserve event order within
// an OSV range, but compare independent ranges and aliases as sets.
function advisoryKey(row) {
  if (row.ghsa_id)
    return noticeKey(
      row.ghsa_id,
      !!row.withdrawn_at,
      row.identifiers.map((item) => item.value).sort(),
      row.vulnerabilities
        .map((item) =>
          noticeKey(item.vulnerable_version_range, item.first_patched_version),
        )
        .sort(),
    );
  return noticeKey(
    row.id,
    !!row.withdrawn,
    [...row.aliases].sort(),
    row.affected
      .map((item) =>
        noticeKey(
          [...item.versions].sort(),
          item.ranges
            .map((range) => noticeKey(range.type, range.events))
            .sort(),
        ),
      )
      .sort(),
  );
}

function libraryNotices(review, coverage, investigations) {
  if (!review) return;
  if (!review.platforms) {
    coverage.add(noticeKey("libraries", review.status));
    return;
  }
  const scopes = review.queries.map(() => new Set());
  for (const platform of review.platforms) {
    const arch = platform.architecture;
    if (platform.unmapped)
      coverage.add(noticeKey("libraries", arch, "unmapped"));
    for (const { target } of platform.matches) {
      if (target === null)
        coverage.add(noticeKey("libraries", arch, "deferred"));
      else scopes[target].add(arch);
    }
  }
  // Missing native identities and inventories already have Debian gap keys.
  const evidence = new Map();
  for (const [
    index,
    { ecosystem, name, version, query },
  ] of review.queries.entries()) {
    const ghsa = review.ghsa.results.find(
      (row) => row.pair.ecosystem === ecosystem && row.pair.name === name,
    );
    const osv = review.osv.results.find(
      (row) =>
        row.query.package.ecosystem === query.package.ecosystem &&
        row.query.package.name === name &&
        row.query.version === version,
    );
    for (const [source, result] of [
      ["ghsa", ghsa],
      ["osv", osv],
    ]) {
      if (result && !evidence.has(result))
        evidence.set(result, result.advisories.map(advisoryKey));
      for (const arch of scopes[index]) {
        const scope = [source, arch, ecosystem, name, version];
        if (result?.status !== "ok")
          coverage.add(noticeKey(...scope, result?.status ?? "unavailable"));
        for (const key of evidence.get(result) ?? [])
          investigations.add(noticeKey(...scope, key));
      }
    }
  }
}

export function decideDailyNotice(scan, { previous, now }) {
  const { groups, priorityReview: p } = scan;
  const { due, gaps, platforms } = observations(scan, now);
  // Count a shared finding once. Compare its affected architectures separately
  // so retiring one platform cannot create a new finding on another.
  const affected = new Map();
  for (const group of groups) {
    const architectures = noticeArchitectures(group.platforms);
    for (const f of group.findings) {
      const key = noticeKey(
        f.id,
        f.package,
        f.installed,
        f.fixed,
        f.severity,
        f.status,
      );
      if (!affected.has(key)) affected.set(key, new Set());
      for (const arch of architectures) affected.get(key).add(arch);
    }
  }
  const findings = [...affected.keys()].sort();
  const architectures = findings.map((key) => [...affected.get(key)].sort());
  const investigations = new Set(p?.noticeKeys);
  for (const platform of platforms) {
    for (const key of platform.noticeKeys ?? []) investigations.add(key);
  }
  const exceptions = new Set(
    due.map((row) =>
      noticeKey(
        row.id,
        row.statement,
        row.reviewed_at,
        row.expired_at,
        row.status,
      ),
    ),
  );
  // Keep raw image counts for display. Compare missing evidence by scope.
  const coverage = new Set();
  libraryNotices(scan.libraryReview, coverage, investigations);
  // A rolling window is expected. Only a collection failure changes coverage.
  const ctan = ctanStatus(scan.ctanReview);
  if (ctan && ctan !== "ok") coverage.add(noticeKey("ctan", ctan));
  for (const row of scan.notScanned ?? [])
    coverage.add(noticeKey("scan", row.architecture));
  for (const set of scan.debianReview?.packageSets ?? []) {
    for (const arch of noticeArchitectures(set.platforms)) {
      if (set.inventoryStatus !== "ok")
        coverage.add(noticeKey("inventory", arch, set.inventoryStatus));
      for (const pkg of set.installed)
        if (pkg.coverage !== "ok")
          coverage.add(
            noticeKey(
              "package",
              arch,
              pkg.binary,
              pkg.binaryVersion,
              pkg.sourcePackage,
              pkg.sourceVersion,
              pkg.release,
              pkg.coverage,
            ),
          );
    }
  }
  for (const row of p?.exclusions ?? [])
    if (
      row.reviews.length !== 1 ||
      p.policy[row.reviews[0]]?.status !== "active"
    )
      coverage.add(noticeKey("exclusion", row.id, row.binary));
  for (const row of platforms) {
    const arch = row.architecture;
    if (row.inventoryStatus !== "ok")
      coverage.add(noticeKey("tex", arch, row.inventoryStatus));
    for (const engine of row.engines ?? [])
      if (engine.mapping !== "mapped" || engine.versionStatus !== "known")
        coverage.add(
          noticeKey(
            "engine",
            arch,
            engine.command,
            engine.mapping,
            engine.versionStatus,
          ),
        );
    if (row.cves && row.cves.status !== "ok")
      coverage.add(noticeKey("matches", arch, row.cves.status));
    for (const key of row.coverageKeys ?? []) coverage.add(key);
  }
  for (const key of [
    "unscanned",
    "exclusions",
    "packages",
    "debianInventories",
    "identities",
    "missingInventory",
    "inventory",
    "revisions",
    "unavailableMatches",
    "engines",
  ])
    gaps[key] = Number(gaps[key] > 0);
  const current = { investigations, exceptions, coverage };
  const valid = validState(previous, gaps);
  const state = { schema: 1, gaps, findings, architectures };
  if (findings.length > maxKeys) {
    state.findings = [noticeKey(findings, architectures)];
    state.architectures = [["unknown"]];
  }
  const prior = new Map(
    valid
      ? previous.findings.map((key, i) => [key, previous.architectures[i]])
      : [],
  );
  const changes = {
    findings: state.findings.filter((key, i) =>
      state.architectures[i].some((arch) => !prior.get(key)?.includes(arch)),
    ).length,
  };
  for (const [name, keys] of Object.entries(current)) {
    const before = new Set(valid ? previous[name] : []);
    const sorted = [...keys].sort();
    state[name] = sorted.length > maxKeys ? [noticeKey(sorted)] : sorted;
    changes[name] = state[name].filter((key) => !before.has(key)).length;
  }
  changes.coverage += Object.keys(gaps).filter(
    (name) => gaps[name] > (valid ? previous.gaps[name] : 0),
  ).length;
  return {
    notify: Object.values(changes).some(Boolean),
    changes,
    dueSoon: due.filter((row) => row.status === "active").length,
    state,
  };
}
