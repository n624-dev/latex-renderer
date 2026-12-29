import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import {
  decideDailyNotice,
  noticeFingerprint,
} from "../deploy/ci/daily-notice.mjs";
import { reviewDailyPriorities } from "../deploy/ci/daily-priority-review.mjs";
import {
  formatSummary,
  scanOutputs,
  summarizeReport,
} from "../deploy/ci/scan-base-vulnerabilities.mjs";

const now = Date.parse("2026-03-01");
const day = 86400000;
const unsafe = "::warning::external\n# untrusted";
const item = {
  VulnerabilityID: "CVE-2026-1111",
  PkgName: unsafe,
  InstalledVersion: "1",
  Severity: "HIGH",
};
const fixed = { ...item, VulnerabilityID: "CVE-2026-2222", FixedVersion: "2" };
const native = {
  architecture: "amd64",
  digest: "parent",
  manifestDigest: "sha256:" + "a".repeat(64),
  tags: [unsafe],
};
function scan(vulnerabilities: unknown[]) {
  return {
    groups: [
      {
        packages: "b".repeat(64),
        images: [unsafe],
        platforms: [native],
        ...summarizeReport({
          Metadata: { OS: { Family: "debian" } },
          Results: [{ Class: "os-pkgs", Vulnerabilities: vulnerabilities }],
        }),
      },
    ],
    notScanned: [],
  };
}
function checkpoint(state: unknown): unknown {
  return JSON.parse(JSON.stringify(state)) as unknown;
}

it("emits a stable v1 identity across aliases and clocks, including clean intervals", () => {
  const produce = (input: ReturnType<typeof scan>, at = now) => {
    const { state, ...notice } = decideDailyNotice(input, { now: at });
    const output = scanOutputs(
      { ...input, noticeState: state, notice },
      { dailyReview: true },
    );
    expect(output).toMatch(
      /^findings=(true|false)\nnotice_sha256=[0-9a-f]{64}\nreview=(true|false)\n$/,
    );
    return output;
  };
  const first = produce(scan([item, fixed]));
  const alias = scan([fixed, item]);
  alias.groups[0]?.platforms.push({
    ...native,
    digest: "alias",
    tags: ["other"],
  });
  expect(produce(alias, now + day)).toBe(first);
  expect(produce(scan([fixed]))).not.toBe(first);
  const clean = scan([]);
  const { state } = decideDailyNotice(clean, { now });
  const gaps = Object.keys(state.gaps)
    .sort()
    .map((key) => [key, 0]);
  const digest = createHash("sha256")
    .update(JSON.stringify([1, gaps, [], [], [], [], []]))
    .digest("hex");
  expect(produce(clean)).toBe(
    `findings=false\nnotice_sha256=${digest}\nreview=false\n`,
  );
  expect(
    noticeFingerprint({
      ...state,
      gaps: Object.fromEntries(Object.entries(state.gaps).reverse()),
    }),
  ).toBe(digest);
  expect(produce(scan([item, fixed]), now + 2 * day)).toBe(first);
  const gap = { ...clean, texReview: { status: "unavailable" as const } };
  expect(produce(gap)).toMatch(
    /^findings=false\nnotice_sha256=[0-9a-f]{64}\nreview=true\n$/,
  );
  expect(produce(gap)).not.toContain(digest);
});

it("requests review without publishing an identity when comparison evidence is unusable", () => {
  const input = scan([item]);
  const { state, ...notice } = decideDailyNotice(input, { now });
  const result = {
    ...input,
    notice: { ...notice, notify: false },
    noticeState: state,
  };
  const daily = { dailyReview: true };
  for (const invalid of [
    input,
    { ...input, notice },
    { ...result, noticeState: { ...state, coverage: [unsafe] } },
    { ...result, noticeState: { ...state, architectures: [] } },
    { ...result, noticeState: { ...state, extra: unsafe } },
    { ...result, notScanned: [{ tags: [unsafe], reason: unsafe }] },
    { ...result, notice: { notify: true, status: "unavailable" } as const },
  ])
    expect(scanOutputs(invalid, daily)).toBe("findings=true\nreview=true\n");
  expect(scanOutputs(scan([]), daily)).toBe("findings=false\nreview=true\n");
  expect(scanOutputs(input)).toBe("findings=true\n");
});

it("ignores clocks, aliases and order, detects changed fixes and allows recurrence", () => {
  const current = scan([item, fixed]);
  const first = decideDailyNotice(current, { now });
  expect(first).toMatchObject({
    notify: true,
    changes: { findings: 2, coverage: 0 },
  });
  expect(JSON.stringify(first)).not.toContain("external");
  const previous = checkpoint(first.state);
  const reordered = scan([fixed, item]);
  for (const group of reordered.groups)
    group.platforms.push({ ...native, digest: "other", tags: ["monthly"] });
  expect(decideDailyNotice(reordered, { now: now + day, previous })).toEqual({
    ...first,
    notify: false,
    changes: { ...first.changes, findings: 0 },
  });
  for (const changed of [
    { ...item, Severity: "CRITICAL" },
    { ...item, FixedVersion: "3" },
    { ...item, Status: "affected" },
  ])
    expect(
      decideDailyNotice(scan([changed, fixed]), { now, previous }).changes
        .findings,
    ).toBe(1);
  const resolved = decideDailyNotice(scan([fixed]), { now, previous });
  expect(resolved.notify).toBe(false);
  expect(
    decideDailyNotice(current, { now, previous: resolved.state }).changes
      .findings,
  ).toBe(1);
  expect(
    decideDailyNotice(current, {
      now,
      previous: { ...first.state, findings: [unsafe] },
    }).notify,
  ).toBe(true);
});

it("alerts on coverage regression, suppresses repeats and keeps untrusted values out of summaries", () => {
  const clean = scan([]);
  const prior = decideDailyNotice(clean, { now });
  expect(prior.notify).toBe(false);
  const partial = {
    ...clean,
    notScanned: [{ tags: [unsafe], reason: unsafe }],
    texReview: { status: "unavailable" as const },
  };
  const gap = decideDailyNotice(partial, { now, previous: prior.state });
  expect(gap.notify).toBe(true);
  expect(gap.changes.coverage).toBeGreaterThan(0);
  expect(decideDailyNotice(partial, { now, previous: gap.state }).notify).toBe(
    false,
  );
  expect(decideDailyNotice(clean, { now, previous: gap.state }).notify).toBe(
    false,
  );
  const summary = formatSummary({
    ...partial,
    groups: scan([item, fixed]).groups,
    scannedAt: unsafe,
    databaseUpdatedAt: unsafe,
  });
  expect(summary).toContain("Images not scanned 1");
  expect(summary).toContain("Fixable 1. Unresolved 1");
  expect(summary).toContain("Coverage gaps present");
  expect(summary).not.toContain("::");
  expect(summary.length).toBeLessThan(1500);
});

it("warns once on entering the review window and again on expiry", async () => {
  const base = scan([]);
  const policy = {
    id: item.VulnerabilityID,
    statement: unsafe,
    reviewed_at: "2026-02-01",
    expired_at: "2026-03-09",
  };
  async function review(at: number, previous?: unknown) {
    const priorityReview = await reviewDailyPriorities(base, {
      now: at,
      exceptions: { vulnerabilities: [policy] },
      collect: () => Promise.reject(new Error(unsafe)),
    });
    return decideDailyNotice(
      { ...base, priorityReview },
      { now: at, previous },
    );
  }
  const early = await review(now);
  expect(early.changes.exceptions).toBe(0);
  const due = await review(now + day, early.state);
  expect(due).toMatchObject({
    notify: true,
    dueSoon: 1,
    changes: { exceptions: 1, coverage: 0 },
  });
  expect((await review(now + 2 * day, due.state)).notify).toBe(false);
  const expired = await review(now + 8 * day, due.state);
  expect(expired).toMatchObject({
    notify: true,
    dueSoon: 0,
    changes: { exceptions: 1 },
  });
  expect(JSON.stringify(expired)).not.toContain("external");
});

it("tracks architecture additions and recurrence independently of manifest and package set turnover", () => {
  const replacement = { ...native, manifestDigest: "sha256:" + "c".repeat(64) };
  const arm = {
    ...native,
    architecture: "arm64",
    manifestDigest: "sha256:" + "e".repeat(64),
  };
  function daily(
    platforms: (typeof native)[],
    previous?: unknown,
    installed = "1",
  ) {
    const result = scan([{ ...item, InstalledVersion: installed }]);
    for (const group of result.groups) {
      group.platforms = platforms;
      if (platforms.includes(replacement)) group.packages = "d".repeat(64);
    }
    return decideDailyNotice(result, { now, previous });
  }
  const first = daily([native]);
  const split = scan([item]);
  split.groups.push(
    ...scan([item]).groups.map((group) => ({
      ...group,
      packages: "d".repeat(64),
      platforms: [replacement],
    })),
  );
  expect(
    decideDailyNotice(split, { now, previous: first.state }),
  ).toMatchObject({ notify: false, state: first.state });
  const added = daily([native, replacement], checkpoint(first.state));
  expect(added.notify).toBe(false);
  const retired = daily([replacement], added.state);
  expect(retired.notify).toBe(false);
  expect(daily([native], retired.state).notify).toBe(false);
  expect(daily([replacement], retired.state, "2").changes.findings).toBe(1);
  const both = daily([replacement, arm], retired.state);
  expect(both.changes.findings).toBe(1);
  const onlyArm = daily([arm], both.state);
  expect(onlyArm.notify).toBe(false);
  expect(daily([arm, native], onlyArm.state).changes.findings).toBe(1);
});

it("keeps rolling CTAN postings out of v1 fingerprints and reports recurring collection gaps", () => {
  const clean = scan([]);
  const baseline = decideDailyNotice(clean, { now });
  const review = (
    status: "ok" | "stale" | "invalid" | "unavailable",
    offset: number,
  ) => ({
    ...clean,
    ctanReview: {
      status,
      coverage: "incomplete" as const,
      leads:
        status === "ok" || status === "stale"
          ? Array.from({ length: offset }, (_, index) => ({
              id: `post${offset}-${index}@prptp`,
              reference: `https://ctan.org/ctan-ann/id/post${offset}-${index}%40prptp`,
              updated: new Date(now - offset * day).toISOString(),
            }))
          : [],
    },
  });
  const healthy = decideDailyNotice(review("ok", 1), { now });
  expect(healthy).toEqual(baseline);
  const next = decideDailyNotice(review("ok", 2), {
    now: now + day,
    previous: healthy.state,
  });
  expect(next).toEqual(healthy);
  const fingerprints = new Set();
  for (const status of ["stale", "invalid", "unavailable"] as const) {
    const gap = decideDailyNotice(review(status, 8), {
      now,
      previous: next.state,
    });
    expect(gap).toMatchObject({
      notify: true,
      changes: { coverage: 1, findings: 0, investigations: 0, exceptions: 0 },
    });
    const fingerprint = noticeFingerprint(gap.state);
    expect(fingerprint).toMatch(/^[a-f0-9]{64}$/);
    fingerprints.add(fingerprint);
    const repeat = decideDailyNotice(review(status, 9), {
      now: now + day,
      previous: checkpoint(gap.state),
    });
    expect(repeat.notify).toBe(false);
    expect(noticeFingerprint(repeat.state)).toBe(fingerprint);
    const recovered = decideDailyNotice(review("ok", 1), {
      now,
      previous: repeat.state,
    });
    expect(recovered).toEqual(baseline);
    expect(
      decideDailyNotice(review(status, 10), { now, previous: recovered.state }),
    ).toEqual(gap);
    const summary = formatSummary({
      ...review(status, 8),
      scannedAt: unsafe,
      databaseUpdatedAt: unsafe,
    });
    expect(summary).toContain(`CTAN announcements ${status}.`);
    expect(summary).toContain("Coverage gaps present");
    expect(summary).not.toContain("prptp");
  }
  expect(fingerprints.size).toBe(3);
});
