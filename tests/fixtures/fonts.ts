import { fontCheckResponseSchema } from "../../packages/contracts/src/index.js";

export const own = {
  id: "font_" + "a".repeat(32),
  filename: "Sample.ttf",
  family: "Sample",
  version: "v2",
  scope: "private",
  licenseName: "Example",
  size: 1200,
  state: "ready",
  engines: ["lualatex"],
  faces: [{ family: "Sample", style: "Bold", index: 0 }],
};
export const shared = {
  ...own,
  id: "font_" + "b".repeat(32),
  scope: "shared",
  engines: ["xelatex", "lualatex"],
  filename: "Shared.otf",
  family: "Shared",
  faces: [{ family: "Shared", style: "Regular", index: 0 }],
};

export const fontPage = {
  items: [own, shared],
  hasMore: false,
  nextCursor: null,
};

export function fontCheckFixture() {
  const item = {
    path: "main.tex",
    command: "\\setmainfont",
    line: 2,
    name: "Example",
    candidates: [],
    status: "available",
    runtime: "installed",
  };
  return fontCheckResponseSchema.parse({
    engine: "lualatex",
    truncated: false,
    unavailable: [],
    selectionIssues: [],
    items: [
      item,
      {
        ...item,
        line: 3,
        name: "Sample",
        status: "ambiguous",
        candidates: [0],
      },
      {
        ...item,
        line: 4,
        command: "\\setmathfont",
        name: "Math",
        runtime: "not_found",
        status: "missing",
      },
    ],
    candidates: [
      {
        ...own,
        selected: true,
        origin: "private-origin",
        sha256: "a".repeat(64),
        face: {
          ...own.faces[0],
          postScriptName: "Sample-Bold",
          weight: 700,
          version: "2",
          fsType: 0,
          outlines: "truetype",
        },
      },
    ],
    diagnosis: {
      truncated: false,
      items: [
        {
          state: "missing_glyphs",
          coverage: {
            checked: 2,
            missingCodePoints: ["U+5B57"],
            uncheckedCodePoints: ["U+0065", "U+0301"],
          },
        },
        { state: "ambiguous", guidance: { action: "choose" } },
        {
          state: "tex_environment",
          guidance: { action: "tex_environment", packageId: "unicode-math" },
        },
      ],
    },
  });
}

export function familyFixture(scope: "private" | "shared" = "private") {
  const font = scope === "shared" ? shared : own;
  const item = {
    ...font,
    scope,
    automaticActive: false,
    source: "google-fonts",
    createdAt: "2026-01-01T01:00:00Z",
    names: [font.family],
    fileCount: 2,
    faceCount: 2,
    families: [
      {
        name: font.family,
        count: 2,
        variants: [
          { weight: 400, style: "Regular", slant: "upright" },
          { weight: 700, style: "Bold", slant: "upright" },
        ],
      },
    ],
    last: { status: "failed", at: "2026-01-02T00:00:00Z", error: "validation" },
  };
  return {
    local: true,
    providers: ["google-fonts", "debian-main", "github-releases", "fontsource"],
    items: [item],
    hasMore: false,
    nextCursor: null,
  };
}
