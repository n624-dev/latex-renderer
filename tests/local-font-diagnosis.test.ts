import { expect, it } from "vitest";
import { fontReportSchema } from "../packages/contracts/src/index.js";
import {
  fontCatalogueEntrySchema,
  fontGuidanceSchema,
  type FontAvailability,
  type FontCatalogueEntry,
} from "../packages/contracts/src/font-supply.js";
import { fontRequests } from "../packages/renderer-core/src/font-requests.js";
import {
  localFontDiagnosis,
  logFontDiagnosis,
  type RequestEvidence,
} from "../packages/renderer-core/src/local-font-diagnosis.js";
import { defined } from "./helpers/assert-defined.js";

const runtimeDigest = "sha256:" + "a".repeat(64);
const output = { sha256: "b".repeat(64), size: 100 };
const regular = {
  family: "明朝",
  style: "Regular",
  postScriptName: "Mincho-Regular",
  index: 0,
  weight: 400,
};
const bold = {
  ...regular,
  index: 1,
  style: "Bold",
  weight: 700,
  postScriptName: "Mincho-Bold",
};
const entry = fontCatalogueEntrySchema.parse({
  filename: "Mincho.ttc",
  version: "1",
  original: output,
  faces: [regular, bold],
  engines: ["lualatex"],
  license: null,
  source: {
    source: "debian-main",
    itemId: "mincho",
    version: "1",
    artifact: output,
  },
});
const catalogue = { entries: [entry], complete: true };
type Report = ReturnType<typeof fontReportSchema.parse>;
type Item = Report["items"][number];
const item: Item = {
  command: "\\setmainjfont",
  name: "明朝",
  path: "secret.tex",
  line: 1,
  status: "missing",
  runtime: "not_found",
  candidates: [],
};
const candidate: Report["candidates"][number] = {
  id: "font_" + "1".repeat(32),
  state: "ready",
  selected: false,
  scope: "private",
  sha256: output.sha256,
  filename: entry.filename,
  origin: "private-origin",
  licenseName: "private-license",
  version: "1",
  face: {
    ...regular,
    version: "1",
    fsType: 0,
    outlines: "truetype",
    legacyFamily: "Old Mincho",
  },
};
const usable: Extract<FontAvailability, { stage: "usable" }> = {
  stage: "usable",
  id: candidate.id,
  output,
  faceIndex: 0,
  scope: "private",
  state: "ready",
  runtimeDigest,
  engine: "lualatex",
};
function report(
  changes: Partial<Item> = {},
  base: Partial<Report> = {},
): Report {
  return fontReportSchema.parse({
    engine: "lualatex",
    truncated: false,
    items: [{ ...item, ...changes }],
    candidates: [],
    selectionIssues: [],
    unavailable: [],
    ...base,
  });
}
function first(
  input: Report,
  evidence: RequestEvidence = { catalogue },
  ready: FontAvailability = usable,
) {
  const result = defined(
    localFontDiagnosis(input, {
      runtimeDigest,
      requests: new Map([[0, evidence]]),
      readiness: new Map([[0, ready]]),
    }).items[0],
  );
  if (result.guidance) fontGuidanceSchema.parse(result.guidance);
  return result;
}

it("withholds acquisition on a document page containing Fontsource, even with another visible match", () => {
  const web = structuredClone(entry);
  web.source.source = "fontsource";
  for (const entries of [[web], [entry, web]]) {
    expect(
      first(report({ name: "Mincho-Regular" }), {
        catalogue: { entries, complete: true },
      }),
    ).toEqual({
      state: "not_checked",
      guidance: { action: "not_checked" },
    });
  }
});

it("matches exact family, style, weight, PostScript name and collection face without choosing between versions", () => {
  const exact = {
    state: "missing",
    guidance: { action: "acquire", entry, faceIndex: 1 },
  };
  expect(
    first(report(), { catalogue, face: { weight: 700, style: "bold" } }),
  ).toEqual(exact);
  expect(first(report({ name: "Mincho.ttc", faceIndex: 1 }))).toEqual(exact);
  expect(
    first(report({ name: "Mincho.ttc", faceIndex: 1, status: "not_checked" }))
      .state,
  ).toBe("not_checked");
  expect(first(report({ name: "mincho-bold" }))).toEqual(exact);
  expect(first(report({ name: "Mincho-Bold", faceIndex: 0 }))).toEqual({
    state: "missing",
  });
  expect(first(report({ name: "Mincho" }))).toEqual({ state: "missing" });
  expect(
    first(report({ name: "Mincho-Bold" }, { truncated: true })).state,
  ).toBe("not_checked");
  expect(
    first(report({ name: "Mincho-Bold" }, { unavailable: [candidate.id] }))
      .state,
  ).toBe("not_checked");
  expect(first(report(), { catalogue, face: { weight: 500 } })).toEqual({
    state: "missing",
  });
  expect(first(report())).toEqual({
    state: "ambiguous",
    guidance: { action: "choose" },
  });
  const other: FontCatalogueEntry = {
    ...entry,
    source: { ...entry.source, version: "2" },
  };
  for (const entries of [
    [entry, other],
    [other, entry],
  ]) {
    expect(
      first(report({ name: "Mincho-Regular" }), {
        catalogue: { entries, complete: true },
      }),
    ).toEqual({ state: "ambiguous", guidance: { action: "choose" } });
  }
});

it("keeps dynamic, unsupported, incomplete and log-only requests out of acquisition", async () => {
  const scan = await fontRequests("secret.tex", new Set(), () =>
    Promise.resolve(
      String.raw`\setmainjfont{\secret}\setmathfont[FontIndex=\secret]{Mincho-Regular}`,
    ),
  );
  const input = report(
    {},
    {
      items: scan.requests.map((request) => ({
        ...item,
        ...request,
        status: "not_checked",
      })),
    },
  );
  const requests = new Map(input.items.map((_, i) => [i, { catalogue }]));
  const result = localFontDiagnosis(input, { runtimeDigest, requests });
  expect(result.items.map((x) => x.state)).toEqual([
    "not_checked",
    "not_checked",
  ]);
  expect(JSON.stringify(result)).not.toContain("secret");
  expect(
    first(report({ command: "\\setCJKmainfont", name: "Mincho-Regular" }))
      .state,
  ).toBe("unsupported_engine");
  expect(
    first(
      report(
        { command: "\\setmainfont", name: "Mincho-Regular" },
        { engine: "xelatex" },
      ),
    ).state,
  ).toBe("unsupported_engine");
  for (const page of [
    { entries: [entry], complete: false },
    { entries: Array<FontCatalogueEntry>(65).fill(entry), complete: true },
  ]) {
    expect(
      first(report({ name: "Mincho-Regular" }), { catalogue: page }).guidance,
    ).toEqual({ action: "not_checked" });
  }
  const overflow = localFontDiagnosis(
    report({}, { items: Array<Item>(65).fill(item) }),
    { runtimeDigest },
  );
  expect(overflow.truncated).toBe(true);
  expect(overflow.items).toHaveLength(64);
  expect(overflow.items.every((x) => x.state === "not_checked")).toBe(true);
  const log = logFontDiagnosis({
    missingFonts: ["Mincho-Regular", ...Array<string>(16).fill("secret")],
  });
  expect(log.truncated).toBe(true);
  expect(log.items).toHaveLength(16);
  expect(log.items[0]).toEqual({
    index: 0,
    state: "not_checked",
    guidance: { action: "not_checked" },
  });
  expect(JSON.stringify(log)).not.toMatch(/Mincho|secret/);
});

it("selects only the visible, usable face and preserves pins and report indexes", () => {
  const request: Partial<Item> = {
    command: "\\setmainfont",
    name: "Old Mincho",
    status: "available",
    candidates: [0],
  };
  const input = report(request, { candidates: [candidate] });
  const before = structuredClone(input);
  expect(first(input)).toEqual({
    state: "unselected",
    guidance: { action: "select", candidate: 0 },
  });
  expect(input).toEqual(before);
  const second = report(
    { ...request, candidates: [1] },
    { candidates: [{ ...candidate, id: "font_" + "2".repeat(32) }, candidate] },
  );
  expect(
    localFontDiagnosis(second, {
      runtimeDigest,
      readiness: new Map([[1, usable]]),
    }).items[0],
  ).toEqual({
    state: "unselected",
    guidance: { action: "select", candidate: 1 },
  });
  expect(
    first(
      input,
      {},
      {
        stage: "registered",
        id: candidate.id,
        output,
        faceIndex: 0,
        scope: "private",
        state: "ready",
      },
    ).state,
  ).toBe("not_checked");
  expect(
    first(report(request, { candidates: [{ ...candidate, selected: true }] })),
  ).toEqual({ state: "available" });
  expect(
    first(
      report({ ...request, status: "ambiguous" }, { candidates: [candidate] }),
    ).state,
  ).toBe("ambiguous");
  expect(
    first(
      report(
        { ...request, status: "no_permission" },
        { candidates: [candidate] },
      ),
    ),
  ).toEqual({ state: "no_permission" });
  expect(
    first(
      report(request, { candidates: [candidate], unavailable: [candidate.id] }),
    ).state,
  ).toBe("not_checked");
  expect(
    first(
      report(
        { ...request, runtime: "not_checked" },
        { candidates: [candidate] },
      ),
    ).state,
  ).toBe("not_checked");
  expect(first(input, { face: { weight: 700 } }).state).toBe("not_checked");
  expect(localFontDiagnosis(input, { runtimeDigest }).items[0]?.state).toBe(
    "not_checked",
  );
  for (const change of [
    { runtimeDigest: "sha256:" + "0".repeat(64) },
    { engine: "xelatex" as const },
    { faceIndex: 1 },
    { scope: "shared" as const },
    { id: "font_" + "2".repeat(32) },
    { output: { ...output, sha256: "d".repeat(64) } },
  ]) {
    expect(first(input, {}, { ...usable, ...change })).toEqual({
      state: "not_checked",
      guidance: { action: "not_checked" },
    });
  }
  const outsider = report({ name: "Mincho-Regular" });
  expect(first(outsider)).toEqual(
    first(outsider, { catalogue }, { stage: "catalogue", entry }),
  );
  expect(JSON.stringify(first(outsider))).not.toMatch(/private|secret|font_1/);
});

it("keeps Runtime MATH support unchecked while retaining glyph evidence", () => {
  const input = report({
    command: "\\setmathfont",
    name: "Example Math",
    status: "available",
    runtime: "installed",
  });
  const unchecked = {
    state: "not_checked",
    guidance: { action: "not_checked" },
  };
  expect(first(input, {})).toEqual(unchecked);
  const coverage = {
    kind: "font" as const,
    name: "Example Math",
    canonicalName: "Example Math",
    state: "installed",
    evidence: "fontconfig_face_and_charset",
    loadable: "not_checked",
    math: true,
    mathSupport: "not_checked",
    characters: "∑",
    missingCodePoints: [],
  };
  expect(first(input, { coverage })).toEqual({
    ...unchecked,
    coverage: { checked: 1, missingCodePoints: [], uncheckedCodePoints: [] },
  });
  expect(
    first(input, {
      coverage: {
        ...coverage,
        state: "missing_glyphs",
        missingCodePoints: ["U+2211"],
      },
    }),
  ).toEqual({
    state: "missing_glyphs",
    guidance: { action: "not_checked" },
    coverage: {
      checked: 1,
      missingCodePoints: ["U+2211"],
      uncheckedCodePoints: [],
    },
  });
});

it("withholds a unique catalogue match only for the primary math request", () => {
  const name = regular.postScriptName;
  expect(first(report({ command: "\\setmathfont", name }))).toEqual({
    state: "missing",
    guidance: { action: "not_checked" },
  });
  for (const command of [
    "\\setmainfont",
    "\\setmathfontface",
    "\\setmathfont.BoldFont",
  ]) {
    expect(first(report({ command, name })).guidance).toEqual({
      action: "acquire",
      entry,
      faceIndex: 0,
    });
    expect(
      first(
        report({ command, name, runtime: "installed", status: "available" }),
      ),
    ).toEqual({ state: "available" });
  }
});

it("does not infer MATH support from a registered Latin face", () => {
  const math = {
    ...candidate,
    face: { ...candidate.face, family: "Example Math" },
  };
  const request: Partial<Item> = {
    command: "\\setmathfont",
    name: "Example Math",
    status: "available",
    candidates: [0],
  };
  expect(first(report(request, { candidates: [math] })).state).toBe(
    "not_checked",
  );
  const verified = { ...math, face: { ...math.face, math: true } };
  expect(first(report(request, { candidates: [verified] }))).toEqual({
    state: "unselected",
    guidance: { action: "select", candidate: 0 },
  });
  expect(
    first(report(request, { candidates: [{ ...verified, selected: true }] })),
  ).toEqual({
    state: "available",
  });
});

it("keeps TeX file evidence separate and names only a corroborated missing package", () => {
  for (const command of ["\\jfont", "\\usefont", "\\DeclareMathAlphabet"]) {
    expect(first(report({ command }))).toEqual({ state: "tex_environment" });
    expect(
      first(report({ command, status: "not_checked", runtime: "not_checked" }))
        .state,
    ).toBe("not_checked");
  }
  const requirement = {
    kind: "package",
    name: "luatexja-fontspec",
    state: "not_found",
    evidence: "runtime_inventory",
    canonicalName: null,
    loadable: "not_checked",
  } as const;
  expect(
    first(report(), { catalogue, packageRequirement: requirement }),
  ).toEqual({
    state: "tex_environment",
    guidance: { action: "tex_environment", packageId: requirement.name },
  });
  expect(
    first(report(), {
      catalogue,
      packageRequirement: { ...requirement, name: "../secret" },
    }).state,
  ).toBe("not_checked");
  expect(
    first(report(), {
      catalogue,
      packageRequirement: {
        ...requirement,
        state: "not_checked",
        evidence: "no_matching_runtime_inventory",
      },
    }).state,
  ).toBe("not_checked");
});

it("reports only checked scope, missing and unchecked points for a matching Runtime family", () => {
  const input = report({ status: "available", runtime: "installed" });
  const coverage = {
    kind: "font" as const,
    name: "明朝",
    canonicalName: "明朝",
    state: "missing_glyphs",
    evidence: "fontconfig_face_and_charset",
    loadable: "not_checked",
    mathSupport: null,
    characters: "A字か\u3099",
    missingCodePoints: ["U+5B57"],
    uncheckedCodePoints: ["U+304B", "U+3099"],
  };
  expect(first(input, { coverage })).toEqual({
    state: "missing_glyphs",
    coverage: {
      checked: 2,
      missingCodePoints: coverage.missingCodePoints,
      uncheckedCodePoints: coverage.uncheckedCodePoints,
    },
  });
  expect(
    first(input, {
      coverage: { ...coverage, missingCodePoints: [], state: "not_checked" },
    }).state,
  ).toBe("not_checked");
  expect(first(input, { coverage: { ...coverage, name: "Other" } }).state).toBe(
    "not_checked",
  );
  expect(
    first(input, {
      face: { style: "Italic" },
      coverage: {
        kind: "font",
        name: "明朝",
        style: "Italic",
        state: "missing_style",
        canonicalName: "明朝",
        styles: ["Regular"],
        evidence: "runtime_font_inventory",
        loadable: "not_checked",
      },
    }),
  ).toEqual({ state: "missing_style" });
});
