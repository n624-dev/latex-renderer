import { decideDailyNotice } from "../deploy/ci/daily-notice.mjs";
import { expect, it, vi } from "vitest";
import { reviewDailyPriorities } from "../deploy/ci/daily-priority-review.mjs";
import { summarizeReport } from "../deploy/ci/scan-base-vulnerabilities.mjs";
import type { KevResult } from "../deploy/ci/cisa-kev.mjs";
import type { DebianReview } from "../deploy/ci/daily-debian-review.mjs";

const id = "CVE-2026-1234";
const other = "CVE-2026-1235";
const checkedAt = "2026-04-01T00:00:00.000Z";
const now = Date.parse(checkedAt);
const statement = "The flagged feature is absent from this build.";
const policy = {
  id,
  statement,
  reviewed_at: "2026-01-01",
  expired_at: "2026-04-01",
};
const options = { now, exceptions: { vulnerabilities: [] } };
const catalog: KevResult = {
  source: "cisa-kev",
  status: "ok",
  checkedAt,
  etag: null,
  revalidated: false,
  dateReleased: checkedAt,
  count: 1,
  vulnerabilities: [
    { cveID: id, dateAdded: "2026-03-01", dueDate: "2026-04-02" },
  ],
};
const platform = {
  architecture: "amd64" as const,
  manifestDigest: "sha256:" + "a".repeat(64),
};
const packages = "b".repeat(64);
const finding = {
  VulnerabilityID: id,
  PkgName: "example",
  InstalledVersion: "1.0",
  Severity: "HIGH",
};
const group = {
  packages,
  images: ["latest"],
  platforms: [{ ...platform, digest: "index", tags: ["latest"] }],
  ...summarizeReport({
    Metadata: { OS: { Family: "debian" } },
    Results: [
      {
        Class: "os-pkgs",
        Vulnerabilities: [
          finding,
          { ...finding, VulnerabilityID: id + "0", FixedVersion: "2.0" },
        ],
      },
    ],
  }),
};
const pair = { sourcePackage: "example", release: "bookworm" };
const debianReview: DebianReview = {
  status: "ok",
  bundledTexLibraries: "unassessed",
  tracker: {
    source: "debian-tracker",
    status: "ok",
    checkedAt,
    fetchedAt: checkedAt,
    revalidated: false,
    etag: null,
    lastModified: null,
    groups: [
      {
        ...pair,
        count: 2,
        coverage: "ok",
        issues: [id, other].map((issue) => ({
          id: issue,
          status: "resolved",
          fixed_version: "2.0",
        })),
      },
    ],
  },
  packageSets: [
    {
      packages,
      inventoryStatus: "ok",
      platforms: [{ ...platform, status: "identified" }],
      libraries: [],
      installed: [
        {
          ...pair,
          binary: "example",
          binaryVersion: "1.0",
          sourceVersion: "1.0",
          coverage: "ok",
          trackerGroup: 0,
        },
      ],
    },
  ],
};

it("ranks exact matches once across tags and keeps tracker fixes as investigation evidence", async () => {
  const collect = vi.fn(() => Promise.resolve(catalog));
  const alias = {
    ...group,
    platforms: [
      { ...platform, digest: "another", tags: ["monthly"] },
      {
        architecture: "arm64",
        manifestDigest: "sha256:" + "c".repeat(64),
        digest: "another",
        tags: ["monthly"],
      },
    ],
  };
  const result = await reviewDailyPriorities(
    { groups: [group, alias], notScanned: [], debianReview },
    { ...options, collect, previous: catalog },
  );
  expect(collect).toHaveBeenCalledExactlyOnceWith(catalog);
  expect(result).toMatchObject({
    status: "ok",
    totals: {
      knownExploited: 1,
      fixable: 1,
      unresolved: 1,
      "investigation-only": 1,
    },
    packageSets: [
      {
        packages,
        platforms: [
          platform,
          { architecture: "arm64", manifestDigest: "sha256:" + "c".repeat(64) },
        ],
      },
    ],
    priorities: [
      {
        id,
        category: "unresolved",
        kev: { dueDate: "2026-04-02" },
        trivy: { fixed: null },
        debian: { fixed_version: "2.0" },
      },
      { id: id + "0", category: "fixable", kev: false },
      { id: other, category: "investigation-only", trivy: null },
    ],
  });
});

it("keeps actual exclusions separate even at the 90-day boundary", async () => {
  const excluded = { id, package: "example", statement };
  const active = {
    ...policy,
    id: other,
    reviewed_at: "2026-03-01",
    expired_at: "2026-04-02",
  };
  const result = await reviewDailyPriorities(
    {
      groups: [
        {
          ...group,
          findings: [],
          excluded: [excluded, excluded, { ...excluded, id: other }],
        },
      ],
      notScanned: [],
      debianReview,
    },
    {
      now,
      collect: () => Promise.resolve(catalog),
      exceptions: {
        vulnerabilities: [
          policy,
          active,
          { ...policy, expired_at: "2026-04-02" },
        ],
      },
    },
  );
  expect(result).toMatchObject({
    status: "partial",
    coverage: { invalidExceptions: 1 },
    policy: [
      { ...policy, status: "expired" },
      { ...active, status: "active" },
    ],
    exclusions: [
      { id, reviews: [0] },
      { id: other, reviews: [1] },
    ],
    priorities: [
      { id, category: "investigation-only", kev: { dateAdded: "2026-03-01" } },
      { id: other, category: "investigation-only" },
    ],
  });
});

it("reports incomplete scans and unavailable KEV without using the previous catalog", async () => {
  const scan = {
    groups: [group],
    notScanned: [{ tags: ["old"], reason: "::warning::private" }],
  };
  for (const status of ["invalid", "missing", "throw"] as const) {
    const collect = vi.fn<() => Promise<KevResult>>(() => {
      if (status === "throw")
        return Promise.reject(new Error("::error::private"));
      if (status === "invalid")
        return Promise.resolve<KevResult>({
          source: "cisa-kev",
          checkedAt,
          status,
        });
      return Promise.resolve<KevResult>({
        source: "cisa-kev",
        checkedAt,
        status,
        reason: "network",
      });
    });
    const result = await reviewDailyPriorities(scan, {
      ...options,
      collect,
      previous: catalog,
    });
    expect(collect).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      status: "partial",
      coverage: { notScanned: 1, debian: "unavailable" },
      kev: { status: status === "throw" ? "missing" : status },
      totals: { knownExploited: null, unresolved: 1, fixable: 1 },
      priorities: [{ kev: null }, { kev: null }],
    });
    expect(JSON.stringify(result)).not.toContain("private");
  }
});

it("counts all findings and selects KEV before truncating", async () => {
  const findings = Array.from({ length: 510 }, (_, i) => ({
    id: "CVE-2025-" + String(1000 + i),
    package: "example",
    installed: "1",
    fixed: "2",
    status: "fixed",
    severity: "LOW" as const,
  }));
  const result = await reviewDailyPriorities(
    {
      groups: [{ ...group, findings: [...findings, ...group.findings] }],
      notScanned: [],
    },
    { ...options, collect: () => Promise.resolve(catalog) },
  );
  if (result.status === "limit") throw new Error("Unexpected limit");
  expect(result.omitted).toBe(12);
  expect(result.priorities).toHaveLength(500);
  expect(result.priorities[0]?.id).toBe(id);
});

it("keeps unresolved Critical and High findings ahead of 500 fixable Low findings within each KEV group", async () => {
  const low = {
    package: "example",
    installed: "1",
    fixed: "2",
    status: "fixed",
    severity: "LOW" as const,
  };
  const findings = Array.from({ length: 500 }, (_, i) => ({
    ...low,
    id: "CVE-2025-" + String(1000 + i),
  }));
  const urgent = [
    {
      ...low,
      id: other,
      severity: "HIGH" as const,
      fixed: null,
      status: "affected",
    },
    {
      ...low,
      id: "CVE-2026-1236",
      severity: "CRITICAL" as const,
      fixed: null,
      status: "affected",
    },
  ];
  for (const allMatched of [false, true]) {
    const rows = [...findings, ...urgent, { ...low, id }];
    const vulnerabilities = rows.map((row) => ({
      cveID: row.id,
      dateAdded: "2026-03-01",
      dueDate: "2026-04-02",
    }));
    const result = await reviewDailyPriorities(
      { groups: [{ ...group, findings: rows }], notScanned: [] },
      {
        ...options,
        collect: () =>
          Promise.resolve(
            allMatched
              ? { ...catalog, count: rows.length, vulnerabilities }
              : catalog,
          ),
      },
    );
    if (result.status === "limit") throw new Error("Unexpected limit");
    expect(result.omitted).toBe(3);
    expect(result.priorities.slice(0, 3).map((row) => row.id)).toEqual(
      allMatched
        ? ["CVE-2026-1236", other, "CVE-2025-1000"]
        : [id, "CVE-2026-1236", other],
    );
  }
});

it("retains the highest duplicate severity and requires unanimous fixes in either order", async () => {
  const critical = {
    id,
    package: "example",
    installed: "1",
    fixed: "2",
    status: "fixed",
    severity: "CRITICAL" as const,
  };
  for (const fixed of [null, "3", "2"]) {
    const low = { ...critical, severity: "LOW" as const, fixed };
    for (const findings of [
      [critical, low, critical],
      [low, critical, low],
    ]) {
      const result = await reviewDailyPriorities(
        {
          groups: findings.map((finding) => ({
            ...group,
            findings: [finding],
          })),
          notScanned: [],
        },
        { ...options, collect: () => Promise.resolve(catalog) },
      );
      expect(result).toMatchObject({
        priorities: [
          {
            id,
            category: fixed === "2" ? "fixable" : "unresolved",
            trivy: { severity: "CRITICAL", fixed: fixed === "2" ? "2" : null },
          },
        ],
      });
    }
  }
});

it("detects a changed tracker-only issue outside the 500 priority samples", async () => {
  async function review(last: string) {
    const evidence = structuredClone(debianReview);
    if (
      !("tracker" in evidence) ||
      !evidence.tracker ||
      !("groups" in evidence.tracker)
    )
      throw new Error("Missing tracker");
    const source = evidence.tracker.groups[0];
    if (!source) throw new Error("Missing source");
    source.issues = Array.from({ length: 501 }, (_, i) => ({
      id: "CVE-2025-" + String(1000 + i),
      status: i === 500 ? last : "open",
      fixed_version: null,
    }));
    source.count = source.issues.length;
    const scan = { groups: [group], notScanned: [], debianReview: evidence };
    const priorityReview = await reviewDailyPriorities(scan, {
      ...options,
      collect: () => Promise.resolve(catalog),
    });
    return { ...scan, priorityReview };
  }
  const first = await review("open");
  const later = await review("resolved");
  expect(later.priorityReview).toEqual(first.priorityReview);
  expect(first.priorityReview).toMatchObject({ omitted: 3 });
  const previous = decideDailyNotice(first, { now }).state;
  expect(decideDailyNotice(later, { now, previous })).toMatchObject({
    notify: true,
    changes: { investigations: 1, findings: 0 },
  });
});

it("keeps KEV and Debian evidence stable across retained manifests and unrelated package changes", async () => {
  const next = { ...platform, manifestDigest: "sha256:" + "d".repeat(64) };
  const arm = {
    architecture: "arm64" as const,
    manifestDigest: "sha256:" + "e".repeat(64),
  };
  async function day(
    natives: (typeof platform | typeof arm)[],
    previous?: unknown,
    sourceVersion = "1.0",
  ) {
    const evidence = structuredClone(debianReview);
    if (!("packageSets" in evidence)) throw new Error("Missing package sets");
    const hash = natives.includes(platform) ? packages : "f".repeat(64);
    for (const set of evidence.packageSets) {
      set.packages = hash;
      set.platforms = natives.map((row) => ({
        ...row,
        status: "identified" as const,
      }));
      for (const pkg of set.installed) pkg.sourceVersion = sourceVersion;
    }
    const scan = {
      groups: [
        {
          ...group,
          packages: hash,
          platforms: natives.map((row) => ({
            ...row,
            digest: "index",
            tags: [],
          })),
        },
      ],
      notScanned: [],
      debianReview: evidence,
    };
    const priorityReview = await reviewDailyPriorities(scan, {
      ...options,
      collect: () => Promise.resolve(catalog),
    });
    if (priorityReview.status === "limit") throw new Error("Unexpected limit");
    expect(priorityReview.packageSets[0]?.platforms).toEqual(natives);
    return decideDailyNotice({ ...scan, priorityReview }, { now, previous });
  }
  const first = await day([platform]);
  const added = await day([platform, next], first.state);
  expect(added.notify).toBe(false);
  const retired = await day([next], added.state);
  expect(retired.notify).toBe(false);
  expect((await day([platform], retired.state)).notify).toBe(false);
  expect((await day([next], retired.state, "1.1")).changes.investigations).toBe(
    2,
  );
  expect((await day([next, arm], retired.state)).changes.investigations).toBe(
    3,
  );
});
