import { expect, it, vi } from "vitest";
import {
  readInventory,
  reviewPackageSets,
} from "../deploy/ci/daily-debian-review.mjs";
import type { collectDebianTracker } from "../deploy/ci/debian-tracker.mjs";

const digest = (hex: string) => "sha256:" + hex.repeat(64);
const index = { digest: digest("a"), tags: ["latest"] };
const amd64 = { ...index, architecture: "amd64", manifestDigest: digest("b") };
const arm64 = { ...index, architecture: "arm64", manifestDigest: digest("c") };
const bookworm = { sourcePackage: "poppler", release: "bookworm" };
const trixie = { ...bookworm, release: "trixie" };
const checkedAt = "2026-10-01T00:00:00.000Z";
function inventory(release: string, version = "1.0") {
  return readInventory({
    osRelease: Buffer.from("ID=debian\nVERSION_CODENAME=" + release),
    status: Buffer.from(
      ["poppler-utils", "libpoppler126"]
        .map((binary) =>
          [
            "Package: " + binary,
            "Status: install ok installed",
            "Version: " + version + "+b1",
            "Source: poppler (" + version + ")",
          ].join("\n"),
        )
        .join("\n\n"),
    ),
  });
}

it("shares one release-specific batch across roots and keeps installed versions and both native identities", async () => {
  const collect = vi.fn<typeof collectDebianTracker>().mockResolvedValue({
    source: "debian-tracker",
    checkedAt,
    fetchedAt: checkedAt,
    status: "partial",
    revalidated: false,
    etag: null,
    lastModified: null,
    groups: [
      { ...trixie, coverage: "missing", count: 0, issues: [] },
      {
        ...bookworm,
        coverage: "ok",
        count: 1,
        issues: [
          { id: "CVE-2026-1234", status: "resolved", fixed_version: "0" },
        ],
      },
    ],
  });
  const previous = { etag: "old" };
  const result = await reviewPackageSets(
    new Map([
      [
        "first",
        { inventory: inventory("bookworm"), platforms: [amd64, arm64] },
      ],
      [
        "second",
        {
          inventory: inventory("trixie", "2.0"),
          platforms: [{ ...amd64, manifestDigest: digest("d") }],
        },
      ],
      [
        "third",
        {
          inventory: inventory("bookworm", "bad"),
          platforms: [{ ...amd64, manifestDigest: digest("e") }],
        },
      ],
    ]),
    { collect, previous },
  );
  expect(collect).toHaveBeenCalledTimes(1);
  expect(collect).toHaveBeenCalledWith([bookworm, trixie], previous);
  expect(result).toMatchObject({
    status: "partial",
    bundledTexLibraries: "unassessed",
    packageSets: [
      {
        packages: "first",
        platforms: [
          { architecture: "amd64", manifestDigest: digest("b") },
          { architecture: "arm64", manifestDigest: digest("c") },
        ],
        installed: [
          {
            binary: "poppler-utils",
            binaryVersion: "1.0+b1",
            sourceVersion: "1.0",
            trackerGroup: 1,
            coverage: "ok",
          },
          { binary: "libpoppler126", trackerGroup: 1 },
        ],
        libraries: [
          {
            ...bookworm,
            product: "Poppler",
            binaries: ["poppler-utils", "libpoppler126"],
          },
        ],
      },
      {
        installed: [
          { sourceVersion: "2.0", trackerGroup: 0, coverage: "missing" },
          { trackerGroup: 0 },
        ],
      },
      { inventoryStatus: "invalid", installed: [] },
    ],
  });
  expect(JSON.stringify(result).match(/"fixed_version":"0"/g)).toHaveLength(1);
});

it("never substitutes the index or package hash for a missing native manifest", async () => {
  const collect = vi.fn<typeof collectDebianTracker>().mockResolvedValue({
    source: "debian-tracker",
    checkedAt,
    status: "invalid",
  });
  const result = await reviewPackageSets(
    new Map([
      [
        digest("f"),
        {
          inventory: inventory("bookworm"),
          platforms: [{ ...index, architecture: "amd64" }, arm64],
        },
      ],
    ]),
    { collect },
  );
  if (!("packageSets" in result)) throw new Error("Missing Debian review");
  expect(result.packageSets[0]?.platforms).toEqual([
    { architecture: "amd64", status: "unavailable" },
    {
      architecture: "arm64",
      manifestDigest: digest("c"),
      status: "identified",
    },
  ]);
  expect(result.packageSets[0]?.installed[0]).toMatchObject({
    coverage: "missing",
    trackerGroup: null,
  });
});

it("skips collection without usable inventories and bounds oversized reviews", async () => {
  const collect = vi.fn<typeof collectDebianTracker>();
  const missing = readInventory({
    osRelease: Buffer.from("ID=debian"),
    status: Buffer.alloc(0),
  });
  expect(
    await reviewPackageSets(
      new Map([["root", { inventory: missing, platforms: [amd64] }]]),
      { collect },
    ),
  ).toMatchObject({
    status: "partial",
    tracker: null,
    packageSets: [{ inventoryStatus: "missing" }],
  });
  expect(
    await reviewPackageSets(
      new Map([
        [
          "root",
          {
            inventory: inventory("bookworm"),
            platforms: Array.from({ length: 4097 }, () => amd64),
          },
        ],
      ]),
      { collect },
    ),
  ).toEqual({ status: "limit" });
  expect(collect).not.toHaveBeenCalled();
});
