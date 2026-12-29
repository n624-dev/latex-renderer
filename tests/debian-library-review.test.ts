import { expect, it } from "vitest";
import { reply } from "./fixtures/public-feed.js";
import {
  collectDebianTracker,
  debianInventory,
} from "../deploy/ci/debian-tracker.mjs";
import { reviewDebianLibraries } from "../deploy/ci/debian-library-review.mjs";

const os = "ID=debian\nVERSION_CODENAME=bookworm";
const id = "CVE-2025-1234";
const amd64 = {
  architecture: "amd64",
  manifestDigest: "sha256:" + "a".repeat(64),
};
const arm64 = {
  architecture: "arm64",
  manifestDigest: "sha256:" + "b".repeat(64),
};

function pkg(binary: string, source?: string, version = "1.2-3") {
  return [
    "Package: " + binary,
    "Status: install ok installed",
    "Version: " + version,
    ...(source ? ["Source: " + source] : []),
  ].join("\n");
}

const rows = [
  ["poppler", "poppler-utils", "Poppler"],
  ["poppler", "libpoppler126", "Poppler"],
  ["poppler-data", "poppler-data", "Poppler data"],
  ["qpdf", "qpdf", "qpdf"],
  ["qpdf", "libqpdf29", "qpdf"],
  ["imagemagick", "imagemagick", "ImageMagick"],
  ["imagemagick", "imagemagick-6-common", "ImageMagick"],
  ["imagemagick", "imagemagick-6.q16", "ImageMagick"],
  ["imagemagick", "libmagickcore-6.q16-6", "ImageMagick"],
  ["imagemagick", "libmagickwand-6.q16-6", "ImageMagick"],
  ["fontconfig", "fontconfig", "Fontconfig"],
  ["fontconfig", "fontconfig-config", "Fontconfig"],
  ["fontconfig", "libfontconfig1", "Fontconfig"],
  ["freetype", "libfreetype6", "FreeType"],
  ["harfbuzz", "libharfbuzz0b", "HarfBuzz"],
  ["libjpeg-turbo", "libjpeg62-turbo", "libjpeg-turbo"],
  ["libpng1.6", "libpng16-16", "libpng"],
  ["openjpeg2", "libopenjp2-7", "OpenJPEG"],
  ["tiff", "libtiff6", "LibTIFF"],
  ["libwebp", "libwebp7", "libwebp"],
] as const;

for (const platform of [amd64, arm64]) {
  it(`joins Debian evidence once per exact source and release on ${platform.architecture}`, async () => {
    const version = platform === amd64 ? "2:1.0~rc-1+b2" : "2:1.0~rc-1+b3";
    const status = rows
      .map(([source, binary]) =>
        binary === "libpoppler126"
          ? pkg(binary, "poppler (2:1.0~rc-1)", version)
          : pkg(binary, binary === source ? undefined : source),
      )
      .join("\n\n");
    const inventory = debianInventory(os, status);
    if (inventory.status !== "ok") throw new Error("Invalid fixture");
    const resolved = { status: "resolved", fixed_version: "0" };
    reply(200, {
      poppler: {
        [id]: { releases: { bookworm: resolved, trixie: { status: "open" } } },
      },
      qpdf: { [id]: { releases: { bookworm: { status: "undetermined" } } } },
      imagemagick: { [id]: { releases: { trixie: resolved } } },
      fontconfig: { [id]: { releases: { bookworm: { status: "open" } } } },
    });
    const tracker = await collectDebianTracker(inventory.installed);
    const report = reviewDebianLibraries(platform, inventory, tracker);
    expect(report).toMatchObject({
      ...platform,
      inventoryStatus: "ok",
      bundledTexLibraries: "unassessed",
      unmapped: [],
      tracker: {
        source: "debian-tracker",
        status: "partial",
        checkedAt: tracker.checkedAt,
      },
    });
    expect(
      report.libraries.flatMap((library) =>
        library.binaries.map(({ binary }) => [
          library.sourcePackage,
          binary,
          library.product,
        ]),
      ),
    ).toEqual(rows);
    expect(report.libraries[0]).toEqual({
      product: "Poppler",
      sourcePackage: "poppler",
      release: "bookworm",
      coverage: "ok",
      binaries: [
        {
          binary: "poppler-utils",
          binaryVersion: "1.2-3",
          sourceVersion: "1.2-3",
        },
        {
          binary: "libpoppler126",
          binaryVersion: version,
          sourceVersion: "2:1.0~rc-1",
        },
      ],
      issues: [{ id, ...resolved }],
    });
    expect(report.libraries.slice(1, 5)).toMatchObject([
      { product: "Poppler data", coverage: "missing", issues: [] },
      {
        product: "qpdf",
        coverage: "unknown",
        issues: [{ id, status: "undetermined", fixed_version: null }],
      },
      {
        product: "ImageMagick",
        coverage: "missing",
        issues: [{ id, status: null, fixed_version: null }],
      },
      {
        product: "Fontconfig",
        coverage: "ok",
        issues: [{ id, status: "open", fixed_version: null }],
      },
    ]);
  });
}

it("leaves lookalikes, unreviewed binaries and mismatched sources unmapped", () => {
  const inventory = debianInventory(
    os,
    [
      pkg("libpoppler999", "poppler"),
      pkg("qpdf", "other"),
      pkg("libfontconfig1"),
      pkg("imagemagick-extra", "imagemagick"),
      pkg("libpng16-16", "texlive-bin"),
    ].join("\n\n"),
  );
  if (inventory.status !== "ok") throw new Error("Invalid fixture");
  expect(reviewDebianLibraries(amd64, inventory, null)).toMatchObject({
    libraries: [],
    unmapped: inventory.installed,
    bundledTexLibraries: "unassessed",
    tracker: null,
  });
});

it("does not borrow tracker groups across suites or sources, or choose duplicate groups", async () => {
  const inventory = debianInventory(os, pkg("poppler-utils", "poppler"));
  const issue = {
    [id]: {
      releases: { bookworm: { status: "open" }, trixie: { status: "open" } },
    },
  };
  reply(200, { poppler: issue, "poppler-utils": issue });
  const tracker = await collectDebianTracker([
    { sourcePackage: "poppler", release: "trixie" },
    { sourcePackage: "poppler-utils", release: "bookworm" },
  ]);
  if (tracker.status !== "ok") throw new Error("Invalid fixture");
  expect(
    reviewDebianLibraries(arm64, inventory, tracker).libraries,
  ).toMatchObject([{ coverage: "missing", issues: null }]);
  const groups = tracker.groups.map((group) => ({
    ...group,
    sourcePackage: "poppler",
    release: "bookworm",
  }));
  expect(
    reviewDebianLibraries(arm64, inventory, { ...tracker, groups }).libraries,
  ).toMatchObject([{ coverage: "ambiguous", issues: null }]);
});

it("keeps missing and invalid inputs distinct and requires a native manifest", () => {
  const missing = debianInventory(os, "");
  const invalid = debianInventory(os, "bad");
  expect(reviewDebianLibraries(amd64, missing, null).inventoryStatus).toBe(
    "missing",
  );
  expect(reviewDebianLibraries(amd64, invalid, null).inventoryStatus).toBe(
    "invalid",
  );
  const tracker = {
    source: "debian-tracker",
    status: "missing",
    reason: "timeout",
    checkedAt: "2026-01-01T00:00:00.000Z",
  } as const;
  expect(
    reviewDebianLibraries(arm64, debianInventory(os, pkg("qpdf")), tracker),
  ).toMatchObject({
    tracker,
    libraries: [{ coverage: "missing", issues: null }],
  });
  const indexOnly = { architecture: "amd64", digest: amd64.manifestDigest };
  for (const platform of [
    indexOnly,
    { ...amd64, architecture: "unknown" },
    { ...amd64, manifestDigest: "latest" },
  ])
    expect(() => reviewDebianLibraries(platform, missing, null)).toThrow(
      "native Base",
    );
});
