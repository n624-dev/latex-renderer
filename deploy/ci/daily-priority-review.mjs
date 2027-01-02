import { activeExceptions } from "./scan-exceptions.mjs";
import { collectCisaKev } from "./cisa-kev.mjs";
import { maxDeltaEvents } from "./cve-delta-log.mjs";
import { isCandidateId } from "./public-feed.mjs";
import { noticeArchitectures, noticeKey } from "./daily-notice.mjs";

function reviewPolicy(input, now) {
  const entries = new Map();
  let invalid = 0;
  if (!Number.isFinite(now) || !Array.isArray(input?.vulnerabilities))
    return { policy: [], invalid: 1 };
  for (const entry of input.vulnerabilities) {
    try {
      const active = activeExceptions({ vulnerabilities: [entry] }, now);
      const { id, statement, reviewed_at, expired_at } = entry;
      const review = {
        id,
        statement,
        reviewed_at,
        expired_at,
        status: active.length ? "active" : "expired",
      };
      entries.set(JSON.stringify(review), review);
    } catch {
      invalid++;
    }
  }
  return { policy: [...entries.values()], invalid };
}

async function catalog(collect, previous) {
  try {
    const data = await collect(previous);
    if (data.status !== "ok") return { kev: data, matches: null };
    const { vulnerabilities, ...kev } = data;
    const matches = new Map(
      vulnerabilities.map(({ cveID, dateAdded, dueDate }) => [
        cveID,
        { dateAdded, dueDate },
      ]),
    );
    return { kev, matches };
  } catch {
    return { kev: { status: "missing" }, matches: null };
  }
}

const rank = { fixable: 0, unresolved: 1, "investigation-only": 2 };
const severities = ["CRITICAL", "HIGH", "MEDIUM", "LOW", "UNKNOWN"];
function severityRank(observation) {
  const index = severities.indexOf(observation?.severity);
  return index < 0 ? severities.length : index;
}

function priorityOrder(a, b) {
  return (
    Number(Boolean(b.kev)) - Number(Boolean(a.kev)) ||
    severityRank(a.trivy) - severityRank(b.trivy) ||
    rank[a.category] - rank[b.category]
  );
}

// Select distinct public leads independently of the display and join limits.
// Stable ties keep discovery order ahead of the historical tracker backlog.
function selectCandidates({ groups, debianReview }, ids, matches, queued) {
  const leads = new Map();
  function add(id, trivy = null) {
    if (!isCandidateId(id)) return;
    const lead = {
      id,
      kev: matches?.has(id),
      trivy,
      category: trivy
        ? trivy.fixed
          ? "fixable"
          : "unresolved"
        : "investigation-only",
    };
    const prior = leads.get(id);
    if (!prior || priorityOrder(lead, prior) < 0) leads.set(id, lead);
  }
  for (const group of groups)
    for (const finding of group.findings) add(finding.id, finding);
  let invalid = Array.isArray(ids) ? 0 : 1;
  for (const id of Array.isArray(ids) ? ids : []) {
    if (isCandidateId(id)) add(id);
    else invalid++;
  }
  const visited = new Set();
  for (const set of debianReview?.packageSets ?? []) {
    for (const pkg of set.installed) {
      const group = installedGroup(debianReview.tracker, pkg);
      if (!group || visited.has(group)) continue;
      visited.add(group);
      for (const issue of group.issues) add(issue.id);
    }
  }
  const ordered = [...leads.values()].sort(priorityOrder);
  const selected = (queued ? ordered : ordered.slice(0, 1000)).map(
    (row) => row.id,
  );
  // Include KEV IDs that appear only in prior work or an incoming delta.
  const urgent = queued
    ? [
        ...ordered.filter((row) => row.kev).map((row) => row.id),
        ...(matches?.keys() ?? []),
        ...ordered
          .filter((row) => !row.kev && severityRank(row.trivy) < 2)
          .map((row) => row.id),
      ]
    : undefined;
  return {
    ids: selected,
    ...(urgent ? { urgent } : {}),
    selection: {
      invalid,
      selected: selected.length,
      deferred: leads.size - selected.length,
    },
  };
}

function installedGroup(tracker, pkg) {
  const group =
    pkg.trackerGroup === null ? null : tracker?.groups?.[pkg.trackerGroup];
  if (
    !group ||
    pkg.coverage === "ambiguous" ||
    group.sourcePackage !== pkg.sourcePackage ||
    group.release !== pkg.release
  )
    return null;
  return group;
}

// KEV and CVEProject use the same anonymous raw host. Stop on a throttle
// even without Retry-After. Only project local status names and counts.
async function recentLeads(collect, now, kev) {
  let log;
  try {
    log =
      kev.reason === "rate-limit"
        ? kev
        : await collect({ now, forSelection: true });
  } catch {
    return { status: "missing" };
  }
  if (log?.status === "deferred" || log?.reason === "rate-limit") {
    const delay = log.retryAfterMs;
    return {
      status: "rate-limited",
      retryAfterMs: Number.isSafeInteger(delay) && delay >= 0 ? delay : null,
    };
  }
  if (log?.status === "limit") return { status: "overflow" };
  if (["missing", "stale"].includes(log?.status)) return { status: log.status };
  if (
    log?.status !== "partial" ||
    log.discovery !== "partial" ||
    !Array.isArray(log.leads) ||
    !Number.isSafeInteger(log.deferred) ||
    log.deferred < 0
  )
    return { status: "invalid" };
  if (log.leads.length + log.deferred > maxDeltaEvents)
    return { status: "overflow" };
  const ids = log.leads.map((lead) => lead?.id);
  if (!ids.every(isCandidateId)) return { status: "invalid" };
  return {
    status: "partial",
    ids,
    observed: ids.length,
    deferred: log.deferred,
  };
}

export async function prepareDailyReview(scan, options, cves) {
  const feed = await catalog(
    options.collect ?? collectCisaKev,
    options.previous,
  );
  let priorityReview;
  try {
    priorityReview = buildPriorities(scan, options, feed);
  } catch {
    priorityReview = { status: "unavailable" };
  }
  if (!cves) return { priorityReview };
  const recent =
    !cves.queue && options.delta
      ? await recentLeads(options.delta, options.now, feed.kev)
      : null;
  const { ids = [], ...delta } = recent ?? {};
  try {
    const candidates = selectCandidates(
      scan,
      recent && Array.isArray(cves.ids) ? [...cves.ids, ...ids] : cves.ids,
      feed.matches,
      cves.queue,
    );
    if (recent) candidates.selection.delta = delta;
    return {
      priorityReview,
      ...candidates,
    };
  } catch {
    return {
      priorityReview,
      selection: { status: "unavailable", ...(recent && { delta }) },
    };
  }
}

export async function reviewDailyPriorities(scan, options) {
  return buildPriorities(
    scan,
    options,
    await catalog(options.collect, options.previous),
  );
}

function buildPriorities(
  { groups, notScanned, debianReview },
  { exceptions, now = Date.now() },
  { kev, matches },
) {
  const match = (id) => (matches ? (matches.get(id) ?? false) : null);
  const { policy, invalid } = reviewPolicy(exceptions, now);
  const tracker = debianReview?.tracker;
  const coverage = {
    scannedGroups: groups.length,
    notScanned: notScanned.length,
    debian: debianReview?.status ?? "unavailable",
    tracker: tracker?.status ?? "unavailable",
    unavailablePlatforms: 0,
    incompletePackages: 0,
    invalidExceptions: invalid,
  };
  const sets = new Map();
  const items = new Map();
  const excluded = new Map();
  const limit = { status: "limit", kev: { status: kev.status }, coverage };
  if (policy.length > 1024) return limit;

  // Keep native identity independent of mutable tags and parent indexes.
  function provenance(packages, platforms) {
    if (!sets.has(packages)) sets.set(packages, new Map());
    const native = sets.get(packages);
    if (!platforms?.length) coverage.unavailablePlatforms++;
    for (const { architecture, manifestDigest } of platforms ?? []) {
      if (
        !["amd64", "arm64"].includes(architecture) ||
        typeof manifestDigest !== "string" ||
        !/^sha256:[a-f0-9]{64}$/.test(manifestDigest)
      ) {
        coverage.unavailablePlatforms++;
        continue;
      }
      native.set(architecture + "/" + manifestDigest, {
        architecture,
        manifestDigest,
      });
    }
  }

  function item(packages, id, binary, installed) {
    const key = JSON.stringify([packages, id, binary, installed]);
    if (!items.has(key))
      items.set(key, {
        packages,
        id,
        binary,
        installed,
        kev: match(id),
        category: "investigation-only",
        trivy: null,
        debian: null,
      });
    return items.get(key);
  }

  for (const [index, group] of groups.entries()) {
    const packages = group.packages ?? "group-" + index;
    provenance(packages, group.platforms);
    for (const finding of group.findings) {
      const row = item(
        packages,
        finding.id,
        finding.package,
        finding.installed,
      );
      // Severity and fix agreement are independent. Once observations
      // disagree, a later duplicate cannot restore a fixed version.
      const prior = row.trivy;
      const severity =
        prior && severityRank(prior) < severityRank(finding)
          ? prior.severity
          : finding.severity;
      const fixed =
        prior && prior.fixed !== finding.fixed ? null : finding.fixed;
      row.trivy = { fixed, severity };
      row.category = fixed ? "fixable" : "unresolved";
      if (items.size > 250000) return limit;
    }
    for (const { id, package: binary, statement } of group.excluded) {
      const key = JSON.stringify([packages, id, binary, statement]);
      if (excluded.has(key)) continue;
      const reviews = policy.flatMap((review, i) =>
        review.id === id && review.statement === statement ? [i] : [],
      );
      excluded.set(key, { packages, id, binary, reviews, kev: match(id) });
      if (excluded.size > 4096) return limit;
    }
  }

  let remaining = 500000;
  for (const set of debianReview?.packageSets ?? []) {
    provenance(set.packages, set.platforms);
    for (const pkg of set.installed) {
      const { sourcePackage, sourceVersion, release } = pkg;
      const group = installedGroup(tracker, pkg);
      if (!group) {
        coverage.incompletePackages++;
        continue;
      }
      if (pkg.coverage !== "ok" || group.coverage !== "ok")
        coverage.incompletePackages++;
      for (const issue of group.issues) {
        if (--remaining < 0) return limit;
        const row = item(set.packages, issue.id, pkg.binary, pkg.binaryVersion);
        row.debian = {
          sourcePackage,
          sourceVersion,
          release,
          status: issue.status,
          fixed_version: issue.fixed_version,
        };
        if (items.size > 250000) return limit;
      }
    }
  }

  const ordered = [...items.values()].sort(
    (a, b) => priorityOrder(a, b) || a.id.localeCompare(b.id),
  );
  const totals = {
    fixable: 0,
    unresolved: 0,
    "investigation-only": 0,
    knownExploited: matches ? 0 : null,
  };
  const noticeKeys = [];
  const scopes = new Map(
    [...sets].map(([packages, native]) => [
      packages,
      noticeArchitectures(native.values()),
    ]),
  );
  for (const row of ordered) {
    totals[row.category]++;
    if (row.kev) totals.knownExploited++;
    for (const arch of scopes.get(row.packages)) {
      const identity = [arch, row.id, row.binary, row.installed];
      if (row.kev) noticeKeys.push(noticeKey("kev", ...identity));
      if (row.debian)
        noticeKeys.push(noticeKey("tracker", ...identity, row.debian));
    }
  }
  const exclusions = [...excluded.values()];
  for (const row of exclusions)
    if (row.kev)
      for (const arch of scopes.get(row.packages))
        noticeKeys.push(noticeKey("excluded-kev", arch, row.id, row.binary));
  const complete =
    groups.length &&
    !notScanned.length &&
    matches &&
    coverage.debian === "ok" &&
    coverage.tracker === "ok" &&
    !coverage.unavailablePlatforms &&
    !coverage.incompletePackages &&
    !invalid &&
    exclusions.every(
      (row) =>
        row.reviews.length === 1 && policy[row.reviews[0]].status === "active",
    );
  const result = {
    status: complete ? "ok" : "partial",
    kev,
    coverage,
    totals,
    omitted: Math.max(0, ordered.length - 500),
    packageSets: [...sets].map(([packages, native]) => ({
      packages,
      platforms: [...native.values()],
    })),
    priorities: ordered.slice(0, 500),
    policy,
    exclusions,
  };
  const report =
    Buffer.byteLength(JSON.stringify(result)) > 2 * 1024 ** 2 ? limit : result;
  Object.defineProperty(report, "noticeKeys", { value: noticeKeys });
  return report;
}
