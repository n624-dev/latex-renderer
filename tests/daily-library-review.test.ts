import { request, reply } from "./fixtures/public-feed.js";
import { afterEach, expect, it, vi } from "vitest";
import * as policy from "../deploy/ci/debian-library-review.mjs";
import { summarizeReport } from "../deploy/ci/scan-base-vulnerabilities.mjs";
import { reviewPackageSets } from "../deploy/ci/daily-debian-review.mjs";
import {
  reviewLibraries,
  type LibraryReview,
} from "../deploy/ci/daily-library-review.mjs";
import {
  decideDailyNotice,
  noticeFingerprint,
} from "../deploy/ci/daily-notice.mjs";
import type { collectGithubAdvisories } from "../deploy/ci/github-advisories.mjs";
import type { collectOsv } from "../deploy/ci/osv.mjs";

const pair = { ecosystem: "npm" as const, name: "@example/lib" };
function release(i: number) {
  const version = "1.2." + String(i);
  return {
    architecture: "amd64" as const,
    manifestDigest: "sha256:" + i.toString(16).padStart(64, "0"),
    release: "bookworm",
    binary: "qpdf",
    sourcePackage: "qpdf",
    binaryVersion: version,
    sourceVersion: version,
    ...pair,
    version,
  };
}
type Release = ReturnType<typeof release>;
function inventory(rows: Release[]) {
  return reviewPackageSets(
    new Map(
      rows.map((row, i) => [
        String(i),
        {
          inventory: {
            status: "ok" as const,
            installed: [
              {
                ...row,
                verifiedPublic: true,
                name: "private",
                version: "9.8.7-private",
              },
            ],
          },
          platforms: [
            {
              architecture: row.architecture,
              manifestDigest: row.manifestDigest,
              digest: "index",
              tags: ["latest"],
            },
          ],
        },
      ]),
    ),
    { collect: () => Promise.reject(new Error("offline")) },
  );
}
afterEach(() => {
  vi.restoreAllMocks();
});

it("makes zero requests for unverified, ambiguous, stale and private versions", async () => {
  const row = release(1);
  const policyRows = vi.spyOn(policy, "reviewedPublicReleases");
  const github = vi.fn<typeof collectGithubAdvisories>();
  const osv = vi.fn<typeof collectOsv>();
  const data = await inventory([
    row,
    { ...release(3), binaryVersion: "1.2.3-private" },
  ]);
  for (const entries of [
    [],
    [row, row],
    [{ ...row, version: "2.0.0" }],
    [{ ...row, manifestDigest: release(2).manifestDigest }],
    [{ ...row, sourceVersion: "2.0.0" }],
    [{ ...row, release: "trixie" }],
    [{ ...row, name: "invalid name" }],
  ]) {
    policyRows.mockReturnValue(entries);
    expect(await reviewLibraries(data, { github, osv })).toMatchObject({
      status: "partial",
      mapped: 0,
      unmapped: 2,
      queries: [],
    });
  }
  policyRows.mockReturnValue([row]);
  await reviewLibraries(
    await inventory([{ ...row, binaryVersion: "1.2.3-private" }]),
  );
  expect(github).not.toHaveBeenCalled();
  expect(osv).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
});

it("selects deterministic bounded batches and isolates collector failures", async () => {
  const rows = Array.from({ length: 101 }, (_, i) => release(i));
  vi.spyOn(policy, "reviewedPublicReleases").mockReturnValue(rows);
  const github = vi
    .fn<typeof collectGithubAdvisories>()
    .mockRejectedValue(new Error("private"));
  const osv = vi.fn<typeof collectOsv>().mockResolvedValue({
    status: "incomplete",
    reason: "selection",
    results: [],
  });
  for (const order of [rows, rows.toReversed()]) {
    const result = await reviewLibraries(await inventory(order), {
      github,
      osv,
    });
    expect(result).toMatchObject({
      status: "partial",
      mapped: 101,
      deferred: 1,
      ghsa: { status: "unavailable" },
      osv: { status: "incomplete" },
    });
    expect(JSON.stringify(result)).not.toContain("private");
  }
  expect(github.mock.calls).toEqual([[[pair]], [[pair]]]);
  expect(osv.mock.calls[0]).toEqual(osv.mock.calls[1]);
  expect(osv.mock.calls[0]?.[0]).toEqual(
    rows
      .map((row) => row.version)
      .sort()
      .slice(0, 100)
      .map((version) => ({ ...pair, version, verifiedPublic: true })),
  );
  expect(request).not.toHaveBeenCalled();
});

function decide(libraryReview: LibraryReview, previous?: unknown) {
  return decideDailyNotice(
    {
      groups: [
        {
          images: [],
          ...summarizeReport({
            Metadata: { OS: { Family: "debian" } },
            Results: [{ Class: "os-pkgs" }],
          }),
        },
      ],
      notScanned: [],
      libraryReview,
    },
    { previous, now: 0 },
  );
}

it("keeps partial evidence and compares native scopes without clock, order or image churn", async () => {
  const row = release(1);
  const replacement = { ...row, manifestDigest: release(2).manifestDigest };
  const approved = vi
    .spyOn(policy, "reviewedPublicReleases")
    .mockReturnValue([row, replacement]);
  const run = async (rows: Release[], patched: string, delay: string) => {
    reply(200, [
      {
        ghsa_id: "GHSA-2345-cfgh-jmpq",
        published_at: "2024-01-01T00:00:00Z",
        updated_at: "2024-01-02T00:00:00Z",
        vulnerabilities: [
          {
            package: pair,
            vulnerable_version_range: "< 2",
            first_patched_version: patched,
          },
        ],
      },
    ]);
    reply(429, {}, { "retry-after": delay });
    return reviewLibraries(await inventory(rows));
  };
  const first = await run([row], "2", "10");
  expect(first).toMatchObject({
    status: "partial",
    osv: { results: [{ status: "rate-limited" }] },
  });
  const { state } = decide(first);
  expect(state.investigations).toHaveLength(1);
  expect(state.coverage).toHaveLength(1);
  const repeat = decide(await run([replacement, row], "2", "20"), state);
  expect(repeat).toMatchObject({ notify: false, state });
  expect(noticeFingerprint(state)).not.toBeNull();
  expect(noticeFingerprint(repeat.state)).toBe(noticeFingerprint(state));
  expect(
    decide(await run([replacement], "3", "20"), state).changes.investigations,
  ).toBe(1);
  approved.mockReturnValue([]);
  const gap = decide(
    await reviewLibraries(await inventory([replacement])),
    state,
  );
  expect(gap.changes.coverage).toBe(1);
  expect(
    decide(
      await reviewLibraries(await inventory([row, replacement])),
      gap.state,
    ).notify,
  ).toBe(false);
  expect(decide(first, gap.state).changes.investigations).toBe(1);
});

it("keeps empty successful lookups quiet and counts a new native coverage gap once", async () => {
  const row = release(1);
  vi.spyOn(policy, "reviewedPublicReleases").mockReturnValue([row]);
  reply(200, []);
  reply(200, {});
  const clean = decide(await reviewLibraries(await inventory([row])));
  expect(clean.notify).toBe(false);
  expect(clean.state.coverage).toEqual([]);
  const missing = await inventory([release(2)]);
  const gap = decide(await reviewLibraries(missing), clean.state);
  expect(gap.changes).toMatchObject({
    coverage: 1,
    investigations: 0,
    findings: 0,
  });
  expect(decide(await reviewLibraries(missing), gap.state).notify).toBe(false);
  expect(request).toHaveBeenCalledTimes(2);
});
