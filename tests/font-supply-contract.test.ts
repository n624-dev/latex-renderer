import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import {
  fontEngines,
  fontPackManifestSchema,
} from "../packages/contracts/src/index.js";
import {
  fontAvailabilitySchema,
  fontGuidanceSchema,
  fontInspectionSchema,
  fontCatalogueEntrySchema,
  fontSourceSchema,
} from "../packages/contracts/src/font-supply.js";
import type { FontFace } from "@latex-renderer/database";
import { sha256Hex } from "@latex-renderer/shared";
import { inspectFont } from "../packages/renderer-core/src/font-parser.js";
import { matchesStoredFaces } from "../packages/database/src/font-inspection-result.js";
import { defined } from "./helpers/assert-defined.js";

import { file as sample } from "./fixtures/font-source.js";
const file = {
  ...sample,
  source: {
    ...sample.source,
    source: "google-fonts",
    version: "c".repeat(40),
    artifact: sample.original,
  },
  engines: ["lualatex"],
};
const runtimeDigest = "sha256:" + "a".repeat(64);
it("retains the unsigned transfer format", () => {
  const legacy = fontPackManifestSchema.parse({
    format: "font-pack-v1",
    files: [
      {
        filename: "A.ttf",
        version: "1",
        licenseName: "Example",
        licenseText: "Test",
        ...file.original,
      },
    ],
  });
  expect(legacy.files[0]?.filename).toBe("A.ttf");
});

it("rejects unpinned sources, unsafe file identities", () => {
  for (const source of [
    "google-fonts",
    "debian-main",
    "github-releases",
    "fontsource",
  ])
    expect(fontSourceSchema.safeParse({ ...file.source, source }).success).toBe(
      true,
    );
  for (const changes of [
    { source: { ...file.source, source: "ctan" } },
    { source: { ...file.source, version: "main" } },
    { source: { ...file.source, url: "https://example.invalid" } },
    {
      source: { ...file.source, source: "debian-main", itemId: "fonts/A.ttf" },
    },
    { source: { ...file.source, source: "github-releases", member: "A.ttf" } },
    { filename: "../A.ttf" },
    { original: { ...file.original, size: 32 * 1024 ** 2 + 1 } },
    { original: { ...file.original, sha256: "A".repeat(64) } },
    { faces: [{ ...file.faces[0], index: 1 }] },
  ])
    expect(
      fontCatalogueEntrySchema.safeParse({ ...file, ...changes }).success,
    ).toBe(false);
  expect(
    fontCatalogueEntrySchema.safeParse({ ...file, license: null }).success,
  ).toBe(true);
});

function inspectFixture(filename: string) {
  const bytes = readFileSync("tests/fixtures/managed-fonts/" + filename);
  const original = { sha256: sha256Hex(bytes), size: bytes.length };
  return {
    filename,
    original,
    output: original,
    faces: inspectFont(filename, bytes),
    unpack: null,
  };
}

for (const [filename, engines] of [
  ["Features.otf", ["lualatex", "xelatex"]],
  ["Pair.ttc", ["lualatex", "xelatex"]],
  ["Axis.ttf", ["lualatex"]],
  ["Colour.ttf", []],
] as const) {
  it(`preserves every inspected face and engine restriction for ${filename}`, () => {
    const inspection = inspectFixture(filename);
    const stored: FontFace[] = fontInspectionSchema.parse(inspection).faces;
    expect(stored).toStrictEqual(inspection.faces);
    expect(fontEngines(stored)).toEqual(engines);
    expect(
      fontAvailabilitySchema.safeParse({ stage: "inspected", inspection })
        .success,
    ).toBe(true);
  });
}

it("requires complete, contiguous faces with unsigned embedding flags throughout a collection", () => {
  const pair = inspectFixture("Pair.ttc");
  const first = defined(pair.faces[0]);
  const second = defined(pair.faces[1]);
  const withSecond = (changes: object) => ({
    ...pair,
    faces: [first, { ...second, ...changes }],
  });
  const mixed = withSecond({
    fsType: 2,
    legacyFamily: "A".repeat(512),
    colorTables: ["sbix", "SVG "],
  });
  const stored = fontInspectionSchema.parse(mixed).faces;
  expect(stored).toStrictEqual(mixed.faces);
  expect(fontEngines(stored)).toEqual([]);
  const faces = Array.from({ length: 33 }, (_, index) => ({ ...first, index }));
  expect(fontInspectionSchema.safeParse({ ...pair, faces }).success).toBe(
    false,
  );
  for (const changes of [
    { index: 0 },
    { index: 2 },
    { fsType: 65536 },
    { fsType: undefined },
    { width: 10 },
    { family: "A".repeat(513) },
    { variable: undefined },
    { variable: true },
    { colorTables: undefined },
    { colorTables: ["SVG"] },
    { colorTables: ["COLR", "COLR"] },
  ])
    expect(fontInspectionSchema.safeParse(withSecond(changes)).success).toBe(
      false,
    );
});

it("accepts legacy inspection metadata without weakening the pinned face comparison", () => {
  const pair = inspectFixture("Pair.ttc");
  const old = fontInspectionSchema.shape.faces.parse(
    pair.faces.map((face) => ({ ...face, version: undefined })),
  );
  expect(old[0]?.version).toBe("");
  const current = fontInspectionSchema.shape.faces.parse(
    pair.faces.map((face) => ({
      ...face,
      licenseName: "Example License",
      licenseText: "Example License\nTerms",
    })),
  );
  expect(matchesStoredFaces(current, old)).toBe(true);
  expect(matchesStoredFaces(old, current)).toBe(false);
  for (const change of [
    { weight: 500 },
    { fsType: 2 },
    { family: "Renamed" },
  ]) {
    const changed = structuredClone(current);
    Object.assign(defined(changed[1]), change);
    expect(matchesStoredFaces(changed, old)).toBe(false);
  }
  const edited = structuredClone(current);
  defined(edited[0]).licenseText = "Other";
  expect(matchesStoredFaces(edited, current)).toBe(false);
});

it("rejects invalid or inconsistent variation metadata", () => {
  const inspection = inspectFixture("Axis.ttf");
  const face = defined(inspection.faces[0]);
  const axis = defined(face.axes?.[0]);
  for (const changes of [
    { variable: false },
    { axes: undefined },
    { axes: [] },
    { axes: [axis, axis] },
    { axes: [{ ...axis, tag: "bad" }] },
    { axes: [{ ...axis, default: axis.max + 1 }] },
    { axes: [{ ...axis, max: 32768 }] },
    { axes: [{ ...axis, min: 0.1 }] },
    {
      axes: Array.from({ length: 65 }, (_, i) => ({
        ...axis,
        tag: String(i).padStart(4, "0"),
      })),
    },
  ])
    expect(
      fontInspectionSchema.safeParse({
        ...inspection,
        faces: [{ ...face, ...changes }],
      }).success,
    ).toBe(false);
});

it("keeps catalogue and inspection evidence separate from registration and Runtime readiness", () => {
  const entry = { ...file, engines: ["lualatex"] };
  expect(
    fontAvailabilitySchema.safeParse({ stage: "catalogue", entry }).success,
  ).toBe(true);
  expect(
    fontGuidanceSchema.safeParse({ action: "acquire", entry, faceIndex: 1 })
      .success,
  ).toBe(false);
  const inspection = inspectFixture("Axis.ttf");
  expect(
    fontInspectionSchema.safeParse({ ...inspection, faces: entry.faces })
      .success,
  ).toBe(false);
  expect(
    fontCatalogueEntrySchema.safeParse({ ...file, faces: inspection.faces })
      .success,
  ).toBe(false);
  const registered = {
    stage: "registered",
    id: "font_" + "f".repeat(32),
    output: file.original,
    faceIndex: 0,
    state: "ready",
    scope: "private",
  };
  expect(fontAvailabilitySchema.safeParse(registered).success).toBe(true);
  const usable = { ...registered, stage: "usable" };
  expect(fontAvailabilitySchema.safeParse(usable).success).toBe(false);
  expect(
    fontAvailabilitySchema.safeParse({
      ...usable,
      runtimeDigest,
      engine: "lualatex",
    }).success,
  ).toBe(true);
});
