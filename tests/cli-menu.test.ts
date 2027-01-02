import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it, onTestFinished, vi } from "vitest";
import { uploadProjectSource } from "../packages/client-core/src/index.js";
import { clientConnections } from "@latex-renderer/setup-core";
import { AppError } from "@latex-renderer/shared";
import {
  comparisonLines,
  manifestLines,
  pinnedFontLines,
  receiptLines,
  structureCheckLines,
} from "../apps/cli/src/menu-results.js";
import { clientMenu } from "../apps/cli/src/menu.js";
import {
  pipelineDocument,
  sourcePipelineFixture,
} from "./helpers/source-pipeline.js";

it.each([
  ["passed", "Passed", undefined],
  [
    "failed",
    "Failed",
    "The PDF may still open even if the structure check fails.",
  ],
  [
    "requires_review",
    "Needs review",
    "Open the PDF and review each page before submitting it.",
  ],
  ["not_checked", "Could not check the PDF structure.", undefined],
])("translates the saved structure check %s", (status, label, advice) => {
  const lines = structureCheckLines({
    production: {
      qualityReport: { structure: { status, reasons: [], truncated: false } },
    },
  });
  expect(lines.slice(0, 2)).toEqual(["PDF structure check", label]);
  expect(lines[2]).toBe(advice);
  expect(lines.length).toBe(
    status === "passed" || status === "not_checked" ? 2 : 3,
  );
  expect(lines.join("\n")).not.toContain("\u00b7");
});

it("warns about read errors in older failed checks", () => {
  const lines = structureCheckLines({
    production: {
      qualityReport: {
        inspectorVersion: 6,
        structure: { status: "failed", reasons: [], truncated: false },
      },
    },
  });
  expect(lines.join("\n")).toContain("a read error");
  expect(lines).toEqual([
    "PDF structure check",
    "Failed",
    "The PDF may still open even if the structure check fails.",
    "Before version 8, a read error could appear as a failed check. Request a new report.",
  ]);
});

it("labels manifest evidence even when the PDF hash is unavailable", () => {
  const lines = manifestLines({
    jobId: "first",
    status: "failed",
    entrypoint: "main.tex",
    engine: "xelatex",
    outputs: ["pdf"],
    inputSha256: "input",
    pdfSha256: null,
    runtimeDigest: "runtime",
    settingsFingerprint: "settings",
    fontEvidence: {
      pdf: {
        status: "partial",
        items: [{ name: "Body", embedded: true, subset: true }],
      },
      pinned: {
        status: "recorded",
        items: [{ name: "Title.ttf", version: "v1", id: "font_1" }],
      },
    },
  });
  expect(lines.slice(5)).toEqual([
    "Source SHA-256: input",
    "PDF SHA-256: Unavailable",
    "Renderer: runtime",
    "Fonts PDF",
    "Partial record",
    "Body Embedded Subset",
    "Pinned fonts",
    "Title.ttf v1 font_1",
    "Settings fingerprint: settings",
  ]);
  expect(lines.join("\n")).not.toContain("\u00b7");
});

it("requires complete pins from the requested Job, independent of PDF observations", () => {
  const pin = { name: "Body.ttf", id: "font_old", version: "v1" };
  const record = (status: string, items: unknown[]) => ({
    jobId: "new",
    fontEvidence: {
      pinned: { status, items },
      pdf: { status: "recorded", items: [{ name: "Body v2" }] },
    },
  });
  const empty = record("recorded", []);
  expect(pinnedFontLines(empty, "new")).toEqual([
    "Pinned fonts",
    "No additional fonts selected",
  ]);
  expect(pinnedFontLines(record("not_recorded", []), "new")).toEqual([
    "Pinned fonts",
    "Not recorded",
  ]);
  expect(pinnedFontLines(record("recorded", [pin]), "new")).toEqual([
    "Pinned fonts",
    "Body.ttf v1 font_old",
  ]);
  for (const value of [
    null,
    { jobId: "new" },
    { ...empty, jobId: "old" },
    record("partial", [pin]),
    record("recorded", [pin, pin]),
    record("recorded", [{ id: "x" }]),
    record("not_recorded", [pin]),
    { ...empty, page: { offset: 25, limit: 25, nextOffset: null } },
    {
      ...record("recorded", [pin]),
      page: { offset: 0, limit: 1, nextOffset: 1 },
    },
  ])
    expect(pinnedFontLines(value, "new")).toEqual([
      "Pinned fonts",
      "Cannot verify",
    ]);
});

it("separates the preview observation, page count and differing page numbers", () => {
  expect(
    comparisonLines({
      before: { jobId: "first", pdfSha256: "a" },
      after: { jobId: "second", pdfSha256: "b" },
      samePdfBytes: false,
      extractedText: "same_observation",
      fontInventory: "not_checked",
      sourceComparison: "changed_observation",
      visual: "changed_observation",
      visualCoverage: { comparedPages: 5, changedPreviewPages: [2, 4] },
    }),
  ).toEqual([
    "first",
    "a",
    "second",
    "b",
    "PDF: Different",
    "Text: Same",
    "PDF font report: Not checked",
    "Source: Different",
    "Preview: Different",
    "Pages compared: 5",
    "Differing preview pages: 2, 4",
  ]);
});

it("keeps the full font report separate from the recorded PDF and pinned font details", () => {
  const comparison = {
    before: { jobId: "first", pdfSha256: "a" },
    after: { jobId: "second", pdfSha256: "b" },
    samePdfBytes: false,
    fontInventory: "changed_observation",
    visualCoverage: { comparedPages: 0, changedPreviewPages: [] },
  };
  const recorded = {
    before: "recorded",
    after: "recorded",
    added: [],
    removed: [],
    changed: [],
  };
  const lines = comparisonLines({
    ...comparison,
    fontDiff: { pdf: recorded, pinned: recorded },
  });
  const details = "Font names, embedding and subset status match.";
  const start = lines.indexOf("PDF font report: Different");
  expect(start).toBeGreaterThanOrEqual(0);
  expect(lines.slice(start, start + 5)).toEqual([
    "PDF font report: Different",
    "Fonts PDF",
    details,
    "Pinned fonts",
    "Same",
  ]);
  const incomplete = comparisonLines({
    ...comparison,
    fontInventory: "not_checked",
    fontDiff: {
      pdf: { ...recorded, before: "partial", after: "not_recorded" },
      pinned: recorded,
    },
  });
  expect(incomplete).toContain("PDF font report: Not checked");
  expect(incomplete).toContain("first Partial record");
  expect(incomplete).toContain("second Not recorded");
  expect(incomplete).not.toContain(details);
  const older = comparisonLines(comparison);
  expect(older).toContain("PDF font report: Different");
  expect(older).not.toContain(details);
  expect(older.slice(-2)).toEqual([
    "Preview: Not checked",
    "Pages compared: 0",
  ]);
});

const createdAt = "2026-12-26T10:30:00Z";
const project = { id: "p", displayName: "Notes", updatedAt: createdAt };
const revision = {
  id: "r",
  revisionNumber: 2,
  displayName: "Chapter",
  createdAt,
};
const job = {
  id: "j",
  status: "succeeded",
  createdAt,
  artifacts: [{ type: "pdf", relativePath: "result.pdf" }],
  previews: [],
};
const source = {
  id: "s",
  size: 123,
  createdAt,
  availability: "ready",
  paths: ["main.tex"],
};
const page = (items: unknown[], nextCursor: string | null = null) => ({
  items,
  nextCursor,
});
const detail = {
  ...project,
  revisions: [revision],
  revisionCount: 1,
  revisionsNextCursor: null,
};
const replies: Record<string, unknown> = {
  "projects list": page([project]),
  "projects get": detail,
  "projects jobs": page([job]),
  "projects create": { id: "new" },
  "projects render": { jobId: "j" },
  "source list": page([source]),
  "source get": source,
  "source upload": { sourceId: "upload", size: 456, files: 2 },
  "jobs get": { job },
  "jobs list": page([job]),
  "jobs download": { job },
  "requirements show": { conditions: null },
  "requirements check": { engine: "lualatex", items: [] },
  "renderer fonts check": {
    fonts: [{ name: "Latin Modern", available: true }],
  },
};

async function drive(
  answers: (string | undefined | null)[],
  respond: (command: string, args: string[], options: string[]) => unknown = (
    name,
  ) => replies[name],
  manager?: Parameters<typeof clientMenu>[5],
) {
  const write = vi.fn<(line: string) => void>();
  const run = vi.fn<Parameters<typeof clientMenu>[1]>(
    (command, args = [], options = []) =>
      Promise.resolve(respond(command, args, options)),
  );
  const profile = vi.fn();
  const ask = vi.fn(() =>
    Promise.resolve(answers.length ? answers.shift() : null),
  );
  const count = answers.length;
  await clientMenu({ write, ask }, run, undefined, profile, undefined, manager);
  expect(ask).toHaveBeenCalledTimes(count);
  expect(answers).toEqual([]);
  const output = write.mock.calls.flat().join("\n");
  expect(output).not.toMatch(
    /TypeError|undefined|Cannot read|is not a function/,
  );
  return { run, output, profile };
}

it.each([
  { command: "projects render", answers: ["4", "2", "1", "1", ""] },
  { command: "jobs retry", answers: ["6", "5", "2", "original"] },
])(
  "only reads the accepted Job on explicit request after $command",
  async ({ command, answers }) => {
    const respond = (name: string) => {
      if (name === command) return { jobId: "accepted" };
      if (name === "jobs get") return { job: { ...job, id: "accepted" } };
      if (name === "jobs manifest")
        return {
          jobId: "accepted",
          fontEvidence: {
            pinned: {
              status: "recorded",
              items: [{ name: "Title.ttf", version: "v1", id: "font_old" }],
            },
            pdf: { status: "recorded", items: [{ name: "ObservedOnly" }] },
          },
        };
      return replies[name];
    };
    const skipped = await drive([...answers, "0", "0", "0"], respond);
    const requests =
      command === "jobs retry"
        ? [[command, ["original"]]]
        : [
            ["projects list", [], []],
            ["projects get", ["p"], []],
            [command, ["p", "r"], []],
          ];
    expect(skipped.run.mock.calls).toEqual([
      ...requests,
      ["jobs get", ["accepted"]],
    ]);
    expect(skipped.output).toContain("Pinned fonts: Cannot verify");
    const id = "font_" + "a".repeat(32);
    const automatic = await drive([...answers, "0", "0", "0"], (name) =>
      name === command
        ? {
            jobId: "accepted",
            fontReceipt: { status: "recorded", items: [{ id, version: "v1" }] },
          }
        : respond(name),
    );
    expect(automatic.run.mock.calls).toEqual(skipped.run.mock.calls);
    expect(automatic.output).toContain("v1 " + id);
    expect(automatic.output).not.toContain("Cannot verify");
    const { run, output } = await drive(
      [...answers, "2", "0", "0", "0"],
      respond,
    );
    expect(run.mock.calls).toEqual([
      ...skipped.run.mock.calls,
      ["jobs manifest", ["accepted"]],
    ]);
    expect(output).toContain("Title.ttf v1 font_old");
    expect(output).toContain("A selection does not prove use in the PDF.");
    expect(output).not.toContain("ObservedOnly");
    const denied = await drive([...answers, "2", "0", "0", "0"], (name) => {
      if (name === "jobs manifest")
        throw new AppError("FORBIDDEN", "Denied", 403);
      return respond(name);
    });
    expect(denied.run.mock.calls).toEqual(run.mock.calls);
    expect(denied.output).toContain("Cannot verify");
  },
);

it("names the installed spelling of a package", async () => {
  const { output } = await drive(["9", "3", "TikZ", "0", "0"], () => ({
    packages: [
      { name: "TikZ", available: false, suggestedName: "tikz" },
      {
        name: "minted",
        available: true,
        externalProcessing: {
          state: "depends_on_use",
          requires: "shell_escape",
        },
      },
    ],
  }));
  expect(output).toContain("TikZ Unavailable → tikz Available");
  expect(output).toContain("shell escape");
});

it.each([
  ["bundle.sty", {}, "", false],
  ["bundle.cls", { suggestedName: "Bundle" }, " → Bundle Available", true],
  [
    "bundle",
    { suggestedNames: ["Bundle", "BUNDLE"], suggestionsTruncated: true },
    " → Bundle, BUNDLE … Available",
    false,
  ],
] as const)(
  "separates TeX Live ownership from spelling suggestions for %s",
  async (name, spelling, correction, providesTruncated) => {
    const { output } = await drive(["9", "3", name, "0", "0"], () => ({
      packages: [
        {
          name,
          available: false,
          reason: "distribution_only",
          provides: ["article", "tikz"],
          providesTruncated,
          ...spelling,
        },
      ],
    }));
    const lines = output.split("\n");
    const result = name + " Unavailable TeX Live" + correction;
    expect(lines).toContain(result);
    expect(lines[lines.indexOf(result) + 1]).toBe(
      "Package and class names in this TeX Live distribution — article, tikz" +
        (providesTruncated ? " …" : ""),
    );
  },
);

it.each([
  ["dual.sty", "\\usepackage"],
  ["dual.cls", "\\documentclass"],
  ["dual", "\\usepackage / \\documentclass"],
])(
  "shows the matching commands for %s when both kinds are installed",
  async (name, usage) => {
    const { output } = await drive(["9", "3", name, "0", "0"], () => ({
      packages: [{ name, available: true, kind: "both" }],
    }));
    expect(output.split("\n")).toContain(name + " Available " + usage);
  },
);

it("distinguishes an unchecked package from an unavailable name and shows class usage", async () => {
  const { output } = await drive(["9", "3", "article", "0", "0"], () => ({
    packages: [
      { name: "article", available: true, kind: "class" },
      {
        name: "article.sty",
        available: false,
        reason: "wrong_kind",
        kind: "class",
      },
      {
        name: "tikz.cls",
        available: false,
        reason: "wrong_kind",
        kind: "package",
      },
      { name: "PATH", available: false, suggestedNames: ["path", "Path"] },
      { name: "missing", available: false, state: "not_checked" },
    ],
  }));
  expect(output).toContain("article Available \\documentclass");
  expect(output).toContain("\\documentclass{article}");
  expect(output).toContain("\\usepackage{tikz}");
  expect(output.split("\n")).toContain(
    "article.sty Unavailable \\documentclass{article}",
  );
  expect(output.split("\n")).toContain(
    "tikz.cls Unavailable \\usepackage{tikz}",
  );
  expect(output).toContain("path, Path");
  expect(output).toContain("missing Not checked");
});

it("backs out of root, submenus, pickers, manual input and confirmation", async () => {
  for (const answers of [
    [undefined],
    ["3", undefined, undefined],
    ["3", "5", undefined, undefined, undefined],
    ["3", "5", "2", undefined, undefined, undefined],
    ["3", "5", "1", undefined, undefined, undefined],
    ["3", "5", "1", null],
  ]) {
    const { run } = await drive(answers);
    expect(run.mock.calls.every(([name]) => name === "projects list")).toBe(
      true,
    );
  }
});

it("opens the download list directly and backs out before downloading", async () => {
  const { run } = await drive([
    "6",
    "4",
    "2",
    "job",
    undefined,
    undefined,
    undefined,
  ]);
  expect(run.mock.calls).toEqual([["jobs list", [], []]]);
});
it("skips jobs without downloadable results in the menu", async () => {
  const { run, output } = await drive(
    ["6", "4", "1", "1", "n", "out", "y", "0", "0"],
    (name) =>
      name === "jobs list"
        ? page([
            { ...job, id: "old", documentName: "empty.tex", artifacts: [] },
            job,
          ])
        : replies[name],
  );
  expect(output).not.toContain("empty.tex");
  expect(run.mock.calls).toContainEqual([
    "jobs download",
    ["j"],
    ["--output=out"],
  ]);
});
it("downloads the first recent job without the project or filter menus", async () => {
  const { run } = await drive(["6", "4", "1", "1", "n", "out", "y", "0", "0"]);
  expect(run.mock.calls).toEqual([
    ["jobs list", [], []],
    ["jobs download", ["j"], ["--output=out"]],
  ]);
});

it("reuses a Project key after an uncertain menu submission", async () => {
  const key = "project-menu-request-1";
  const { run } = await drive(
    ["3", "3", "Example", "y", "0", "0"],
    (name, _args, options) => {
      if (!options.length)
        throw new AppError(
          "RENDERER_CONNECTION_FAILED",
          "Connection lost",
          503,
          {
            projectCreation: true,
            admissionUncertain: true,
            idempotencyKey: key,
          },
        );
      return replies[name];
    },
  );
  expect(run.mock.calls.at(-1)).toEqual([
    "projects create",
    ["Example"],
    ["--idempotency-key=" + key],
  ]);
});

it("requires an explicit yes and keeps names literal", async () => {
  vi.stubEnv("LC_ALL", "C");
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const { run, output } = await drive([
    "3",
    "5",
    "1",
    "",
    "5",
    "2",
    "delete",
    "y",
    "3",
    "--help",
    "0",
    "0",
  ]);
  expect(
    output.split(
      "Save any revision source ZIPs first. Deletion ends download access.",
    ),
  ).toHaveLength(3);
  expect(run.mock.calls).toEqual([
    ["projects list", [], []],
    ["projects list", [], []],
    ["projects delete", ["delete"], ["--yes"]],
    ["projects create", ["--help"]],
  ]);
});

it("asks before replacing outputs, conditions or managed settings", async () => {
  const { run, output } = await drive(
    [
      ["1", "2", "folder", "", "", "", "", "0"],
      ["6", "4", "2", "job", "3", "2 5", "y", "out", "", "0"],
      ["8", "2", "1", "entries.json", "", "0"],
      ["10", "3", "", "0", "0"],
    ].flat(),
  );
  expect(run.mock.calls.map(([name]) => name)).toEqual([
    "jobs list",
    "projects list",
    "requirements show",
  ]);
  expect(output).toContain("Version 0");
});

it("collects options and downloads the new render without entering a Job ID", async () => {
  const { run, output } = await drive(
    [
      ["1", "3", "1", "input.tex", "y", "out", "y", "0", "0"],
      ["2", "1", "folder", "0"],
      ["4", "2", "1", "1", "", "1", "3", "2 5", "y", "out", "y", "0"],
      ["8", "3", "check.json", "0"],
      ["9", "5", "Latin Modern", "0", "0"],
    ].flat(),
    (name) =>
      name === "render" ? { job, source: { sourceId: "s" } } : replies[name],
  );
  expect(run.mock.calls).toContainEqual([
    "render",
    [],
    ["--entrypoint=input.tex", "--svg", "--output=out", "--source=s"],
  ]);
  expect(run.mock.calls).toContainEqual(["source upload", ["folder"]]);
  expect(run.mock.calls).toContainEqual(["projects render", ["p", "r"], []]);
  expect(run.mock.calls).toContainEqual([
    "jobs download",
    ["j"],
    ["--preview-page", "2", "5", "--include-source", "--output=out"],
  ]);
  expect(run.mock.calls).toContainEqual(["requirements check", ["check.json"]]);
  expect(run.mock.calls).toContainEqual([
    "renderer fonts check",
    ["Latin Modern"],
  ]);
  expect(output).toContain("main.tex");
  expect(output).toContain("succeeded");
});

it("uses the displayed selection revision for final version changes", async () => {
  const { run, output } = await drive(
    [
      ["3", "7", "1", "1", "1", ""],
      ["7", "1", "1", "1", "y"],
      ["8", "1", "y", "0", "0"],
    ].flat(),
    (name) =>
      replies[name] ?? {
        projectId: "p",
        selectionRevision: "token",
        finalVersion: {
          revisionId: "before",
          jobId: "old",
          markedAt: createdAt,
        },
      },
  );
  expect(output).toContain("before\nold\ntoken");
  expect(run.mock.calls.filter(([name]) => name.includes("final"))).toEqual([
    ["projects final", ["p"]],
    ["projects final", ["p"]],
    [
      "projects mark-final",
      ["p", "r", "j"],
      ["--expected-selection-revision=token"],
    ],
    ["projects final", ["p"]],
    ["projects unmark-final", ["p", "token"]],
  ]);
});

it("picks a Job from account history and keeps its filter on later pages", async () => {
  const { run } = await drive(
    ["6", "1", "3", "4", "2", "1", "0", "0"],
    (name, _args, options) =>
      name === "jobs list"
        ? page([job], options.length === 1 ? "token" : null)
        : replies[name],
  );
  expect(run.mock.calls).toEqual([
    ["jobs list", [], ["--status=queued"]],
    ["jobs list", [], ["--status=queued", "--cursor=token"]],
    ["jobs get", ["j"]],
  ]);
});

it("fetches one page at a time with opaque cursors, including revision and Source pages", async () => {
  const { run, output } = await drive(
    [
      ["6", "1", "1", "2", "1", "2", "1", "2", "1", "0"],
      ["2", "3", "2", "1", "0", "0"],
    ].flat(),
    (name, _args, options) => {
      if (options.length) return replies[name];
      switch (name) {
        case "projects list":
          return page(
            [{ ...project, displayName: "A\u001b[31mB\u202eC" }],
            "--project",
          );
        case "projects get":
          return { ...detail, revisionsNextCursor: "revision-token" };
        case "projects jobs":
          return page([job], "job-token");
        case "source list":
          return page([source], "source-token");
        default:
          return replies[name];
      }
    },
  );
  expect(run.mock.calls).toEqual([
    ["projects list", [], []],
    ["projects list", [], ["--cursor=--project"]],
    ["projects get", ["p"], []],
    ["projects get", ["p"], ["--cursor=revision-token"]],
    ["projects jobs", ["p", "r"], []],
    ["projects jobs", ["p", "r"], ["--cursor=job-token"]],
    ["jobs get", ["j"]],
    ["source list", [], []],
    ["source list", [], ["--cursor=source-token"]],
    ["source get", ["s"]],
  ]);
  for (const label of [
    "AB C",
    "2026-12-26",
    "Notes",
    "#2",
    "Chapter",
    "succeeded",
    "123 B",
    "Files × 1",
    "main.tex",
    "More",
    "Enter an ID",
  ])
    expect(output).toContain(label);
  for (const text of ["nextCursor", "\u001b", "\u202e"])
    expect(output).not.toContain(text);
});

it("offers created objects first and clears all shortcuts on switching connections", async () => {
  const { run, profile, output } = await drive(
    [
      ["3", "3", "Notebook", "0"],
      ["4", "1", "1", "folder", "Saved", "", "", "2", "1", "1", "", "0", "0"],
      ["6", "1", "1", "0"],
      ["2", "1", "file", "3", "1", "0"],
      ["11", "2"],
      ["6", "1", "1", "1", "1", "1", "0"],
      ["2", "3", "1", "0", "0"],
    ].flat(),
    (name) => {
      if (name === "projects save")
        return {
          source: { sourceId: "src" },
          revision: { id: "new-r", projectId: "new", revisionNumber: 8 },
        };
      if (name === "projects render") return { jobId: "new-j" };
      if (name === "connection list")
        return {
          connections: [{ name: "work", origin: "https://example.org" }],
        };
      return replies[name];
    },
  );
  expect(run.mock.calls).toContainEqual([
    "projects render",
    ["new", "new-r"],
    [],
  ]);
  expect(
    run.mock.calls
      .filter(([name]) => name === "jobs get")
      .map(([, args]) => args),
  ).toEqual([["new-j"], ["new-j"], ["j"]]);
  expect(
    run.mock.calls
      .filter(([name]) => name === "source get")
      .map(([, args]) => args),
  ).toEqual([["upload"], ["s"]]);
  expect(output).toContain("Last: #8 Saved");
  expect(output.split("--profile work").slice(1).join("")).not.toContain(
    "Last:",
  );
  expect(profile).toHaveBeenCalledWith("work");
});

it("can enter an ID without a Project or read access to a list", async () => {
  const { run } = await drive(
    ["6", "1", "2", "other", "0", "3", "5", "1", "p", "y", "0", "0"],
    (name) => {
      if (name === "projects list")
        throw new AppError("FORBIDDEN", "denied", 403);
      return replies[name];
    },
  );
  expect(run.mock.calls).toEqual([
    ["jobs get", ["other"]],
    ["projects list", [], []],
    ["projects delete", ["p"], ["--yes"]],
  ]);
});

it("refreshes a trial render, shows the error and remembers its Job", async () => {
  let reads = 0;
  const { run, output } = await drive(
    ["5", "6", "1", "y", "1", "1", "0", "6", "1", "1", "0", "0"],
    (name) => {
      if (name === "draft show") return { draft: { version: 7 } };
      if (name === "draft render") return { jobId: "trial" };
      if (name === "jobs get")
        return {
          job: {
            ...job,
            id: "trial",
            status: reads++ ? "failed" : "queued",
            errorCode: reads > 1 ? "SVG_GENERATION_FAILED" : null,
            errorMessage: "Bad\u001b[31m input",
          },
        };
      return replies[name];
    },
  );
  expect(run.mock.calls).toContainEqual(["draft render", ["p", "7"]]);
  expect(run.mock.calls.filter(([name]) => name === "jobs get")).toEqual(
    Array(3).fill(["jobs get", ["trial"]]),
  );
  expect(output).toContain("Version 7");
  expect(output).toContain("queued");
  expect(output).toContain("Show error");
  expect(output).toContain("SVG_GENERATION_FAILED");
  expect(output).toContain("Bad input");
});

it("reads the exact conditions version once, including when unset", async () => {
  for (const version of [0, 5]) {
    const conditions = { version, entries: [] };
    const { run, output } = await drive(
      ["8", "2", "1", "entries.json", "y", "0", "0"],
      (name) => {
        if (name === "requirements show")
          return { conditions: version ? conditions : null };
        if (name === "requirements edit") throw Error("compare both copies");
        return replies[name];
      },
    );
    expect(run.mock.calls).toEqual([
      ["projects list", [], []],
      ["requirements show", ["p"]],
      ["requirements edit", ["p", String(version), "entries.json"], ["--yes"]],
    ]);
    expect(output).toContain(`Version ${version}`);
    expect(output).toContain("compare both copies");
  }
});

it("explains a mixed cleanup selection and does not apply a partial plan", async () => {
  const { run, output } = await drive(
    ["7", "4", "1", "1", "y", "1", "", "0", "0"],
    (name) => {
      if (name === "projects get")
        return {
          ...detail,
          revisions: [revision, { ...revision, id: "old", revisionNumber: 1 }],
        };
      if (name === "projects plan-cleanup")
        return {
          entries: [
            { revisionId: "r", reasons: ["latest", "protected"] },
            { revisionId: "old", reasons: [] },
          ],
          projectId: "p",
          planHash: "a".repeat(64),
        };
      return replies[name];
    },
  );
  expect(run.mock.calls.at(-1)).toEqual([
    "projects plan-cleanup",
    ["p", "r", "old"],
  ]);
  expect(output).toContain("Keep: Latest, Protected");
  expect(output).toContain("Can be removed");
  expect(output).toContain("Nothing removed");
});

it("fits a 40-column terminal and keeps the full confirmation target", async () => {
  const answers = ["3", "5", "1", "", "0", "0"];
  const lines: string[] = [];
  const id = "project_" + "a".repeat(32);
  await clientMenu(
    {
      columns: 40,
      write: (line) => lines.push(line),
      ask: () => Promise.resolve(answers.shift() ?? null),
    },
    () =>
      Promise.resolve(
        page([
          { ...project, id, displayName: "文".repeat(44) + "\u001b[31mend" },
        ]),
      ),
    undefined,
    () => {},
  );
  for (const line of lines)
    expect(line.replaceAll("文", "xx").length).toBeLessThanOrEqual(40);
  expect(lines.join("")).toContain("文".repeat(44) + "end");
  expect(lines).not.toContain(id);
  expect(lines.join("\n")).not.toMatch(/[ \t]+$/m);
  expect(lines.join("\n")).toContain(
    "Delete\n" +
      "文".repeat(20) +
      "\n" +
      "文".repeat(20) +
      "\n" +
      "文".repeat(4) +
      "end",
  );
});

it("shows readable storage, Draft and list results and stops paging on Back", async () => {
  const { run, output } = await drive(
    [
      ["7", "1", "1", "0"],
      ["5", "1", "1", "5", "1", "Notes", "0"],
      ["4", "3", "1", "1", "0", "0"],
      ["9", "2", "ams", "1", "0", "0"],
    ].flat(),
    (name, _args, options) => {
      switch (name) {
        case "projects storage":
          return {
            activeJobs: { used: 4, limit: 3 },
            measuredAt: createdAt,
            project: {
              sourceBytes: 6,
              outputBytes: 8,
              reservedOutputBytes: 9,
              sourceAttribution: [
                {
                  sourceId: "src",
                  archiveBytes: 6,
                  revisions: [],
                  draftProjectIds: ["p"],
                  jobs: [{ jobId: "linked-job" }],
                },
              ],
            },
            user: {
              quotaBytes: 100,
              quotaUsedBytes: 25,
              totalBytes: 23,
              draftCacheBytes: 1,
            },
          };
        case "draft show":
          return {
            draft: {
              version: 4,
              entrypoint: "main.tex",
              engine: "lualatex",
              files: [{ path: "chapter.tex" }],
            },
          };
        case "draft save":
          return {
            revision: {
              id: "draft-rev",
              revisionNumber: 3,
              projectId: "p",
              sourceId: "src",
            },
          };
        case "projects jobs":
          return page([job], "no-fetch");
        case "renderer packages search":
          return {
            search: options.length
              ? { matches: ["amsmath"], nextCursor: null }
              : {
                  matches: ["amsfonts"],
                  nextCursor: "5",
                  state: "not_checked",
                },
          };
        default:
          return replies[name];
      }
    },
  );
  expect(run.mock.calls).toContainEqual(["draft save", ["p", "4", "Notes"]]);
  expect(run.mock.calls.filter(([name]) => name === "projects jobs")).toEqual([
    ["projects jobs", ["p", "draft-rev"], []],
  ]);
  expect(run.mock.calls.at(-1)).toEqual([
    "renderer packages search",
    ["ams"],
    ["--cursor=5"],
  ]);
  for (const text of [
    "Account: 25 / 100 B",
    "Jobs: 4 / 3",
    "Reserved: 9 B",
    "linked-job",
    "chapter.tex",
    "Not checked",
    "amsfonts",
    "amsmath",
  ])
    expect(output).toContain(text);
  expect(output).not.toMatch(/[{}]|no-fetch/);
});

it("does not write a missing Draft or infer a newer version", async () => {
  const { run, output } = await drive(["5", "4", "1", "0", "0"], (name) =>
    name === "draft show" ? { draft: null } : replies[name],
  );
  expect(output).toContain("draft open");
  expect(run.mock.calls.at(-1)).toEqual(["draft show", ["p"]]);
});

// Inject answers in the source entry point, including the real Commander actions.
// A prompt when no answer is expected is a failure, even if stdin is closed.
function start(
  args: string[],
  tty: [boolean, boolean],
  answers: string[] = [],
  env: NodeJS.ProcessEnv = {},
  offline?: { path: string; response: unknown; key?: string },
) {
  const script = [
    'import { menuTerminal } from "./apps/cli/src/menu-terminal.ts";',
    "const [args, tty, answers] = JSON.parse(process.env.MENU_SCRIPT);",
    'process.argv = [process.execPath, "latex-render", ...args];',
    "if (process.env.MENU_DIRECTORY) process.chdir(process.env.MENU_DIRECTORY);",
    "process.stdin.isTTY = tty[0]; process.stdout.isTTY = tty[1];",
    "if (process.env.MENU_OFFLINE) {",
    "  process.stderr.isTTY = true;",
    "  const {path, response, key} = JSON.parse(process.env.MENU_OFFLINE);",
    "  let calls = 0;",
    "  globalThis.fetch = async (url, init) => {",
    '    if (++calls !== 1 || String(url) !== "https://example.test/api/v1" + path) process.exit(79);',
    '    if (init.method !== (key ? "POST" : "GET")) process.exit(80);',
    '    if (key && (new Headers(init.headers).get("Idempotency-Key") ?? JSON.parse(init.body).idempotencyKey) !== key) process.exit(81);',
    // configuredClient requests storage diagnostics unless the receipt overrides it.
    '    const expected = tty.every(Boolean) && !args.includes("--json") ? "render-font-receipt-v1" : "storage-diagnostics-v2";',
    '    const prefer = new Headers(init.headers).get("Prefer");',
    '    if (key && prefer !== expected) { console.error("Expected Prefer " + expected + ", got " + prefer); process.exit(83); }',
    "    return Response.json(response);",
    "  };",
    '  process.on("beforeExit", () => { if (calls !== 1) process.exitCode = 82; });',
    "}",
    "menuTerminal.ask = async () => {",
    "  if (!answers.length) process.exit(77);",
    "  const answer = answers.shift();",
    "  if (answer === process.env.MENU_CONFLICT_FILE) {",
    '    const { RendererClient } = await import("./packages/api-client/src/index.ts");',
    "    const client = new RendererClient(process.env.LATEX_RENDER_BASE_URL, process.env.LATEX_RENDER_API_KEY);",
    '    await client.runAuthoringOperation("apply_project_changes", {',
    '      projectId: process.env.MENU_PROJECT, version: 1, idempotencyKey: "concurrent-change-001",',
    '      files: [{path:"main.tex",base64:Buffer.from("Remote").toString("base64")}]',
    "    });",
    "  }",
    "  return answer;",
    "};",
    'process.on("beforeExit", () => { if (answers.length) process.exitCode = 78; });',
    'await import("./apps/cli/src/index.ts");',
  ].join("\n");
  const child = promisify(execFile)(
    process.execPath,
    ["--import", "tsx", "--input-type=module", "--eval", script],
    {
      cwd: new URL("..", import.meta.url),
      timeout: 30000,
      env: {
        ...process.env,
        LC_ALL: "C",
        NO_COLOR: "1",
        TERM: "dumb",
        MENU_SCRIPT: JSON.stringify([args, tty, answers]),
        MENU_OFFLINE: JSON.stringify(offline),
        ...env,
      },
    },
  );
  if (!offline) return child;
  return child.catch((error: unknown) => {
    if (!(error instanceof Error)) throw error;
    const mode = args.includes("--json")
      ? "JSON"
      : tty.every(Boolean)
        ? "TTY"
        : "non-TTY";
    const receipt =
      offline.response &&
      typeof offline.response === "object" &&
      "fontReceipt" in offline.response
        ? "with receipt"
        : "without receipt";
    const checks: Record<string, string> = {
      77: "unexpected prompt",
      78: "unused answers",
      79: "extra request or wrong URL",
      80: "wrong method",
      81: "wrong idempotency key",
      82: "missing request",
      83: "wrong Prefer header",
    };
    const code =
      "code" in error && typeof error.code === "number"
        ? String(error.code)
        : "signal" in error && typeof error.signal === "string"
          ? error.signal
          : "unknown";
    const stderr =
      "stderr" in error && typeof error.stderr === "string" ? error.stderr : "";
    throw new Error(
      `${args.slice(0, 2).join(" ")} (${mode}, ${receipt}) exit ${code} — ${checks[code] ?? "CLI failure"}\n${stderr}`,
      { cause: error },
    );
  });
}

it("distinguishes empty, absent historical evidence and unavailable pins", () => {
  expect(receiptLines({ status: "recorded", items: [] })).toContain(
    "No additional fonts selected",
  );
  expect(receiptLines({ status: "not_recorded", items: [] })).toContain(
    "Not recorded",
  );
  expect(receiptLines({ status: "unavailable", items: [] })).toEqual([
    "Pinned fonts: Cannot verify",
  ]);
});

it("keeps rerender admissions to a single POST with or without a receipt", async () => {
  const projectId = "project_" + "a".repeat(32),
    revisionId = "revision_" + "b".repeat(32);
  const jobId = "job_" + "c".repeat(32),
    original = "job_" + "d".repeat(32);
  const key = "cli-rerender-offline-01";
  const env = {
    LATEX_RENDER_PROFILE: undefined,
    LATEX_RENDER_API_KEY: "offline",
    LATEX_RENDER_BASE_URL: "https://example.test",
    LATEX_RENDER_RENDERER_URL: undefined,
    LATEX_RENDER_GATEWAY_URL: undefined,
  };
  for (const [args, offline, stdout] of [
    [
      ["projects", "render", projectId, revisionId],
      {
        path: `/projects/${projectId}/revisions/${revisionId}/render`,
        key,
        response: {
          projectId,
          revisionId,
          jobId,
          jobTicket: "ticket".repeat(4),
          expiresAt: "2027-01-01T00:00:00Z",
        },
      },
      jobId + "\n",
    ],
    [
      ["jobs", "retry", original],
      {
        path: `/job-tickets/${original}/retry`,
        key,
        response: { job: { id: jobId, retryOf: original, status: "queued" } },
      },
      jobId + ": queued\n",
    ],
  ] as const) {
    const command = [...args, "--idempotency-key", key];
    const result = await start(command, [true, true], [], env, offline);
    expect(result.stdout).toBe(stdout);
    // Older servers and create-only credentials both omit the receipt.
    expect(result.stderr).toContain(
      "Pinned fonts: Cannot verify (render:read:own)",
    );
    expect(result.stderr).toContain("n624-latex jobs manifest " + jobId);
    expect(result.stderr).not.toContain(original);
    const id = "font_" + "e".repeat(32);
    const extended = {
      ...offline,
      response: {
        ...offline.response,
        fontReceipt: { status: "recorded", items: [{ id, version: "v1" }] },
      },
    };
    const automatic = await start(command, [true, true], [], env, extended);
    expect(automatic.stdout).toBe(stdout);
    expect(automatic.stderr).toContain("v1 " + id);
    expect(automatic.stderr).toContain(
      "A selection does not prove use in the PDF.",
    );
    expect(automatic.stderr).not.toContain("jobs manifest");
    expect(await start(command, [true, false], [], env, offline)).toMatchObject(
      { stdout, stderr: "" },
    );
    const json = await start(
      [...command, "--json"],
      [true, true],
      [],
      env,
      offline,
    );
    expect(
      await start([...command, "--json"], [true, true], [], env, extended),
    ).toEqual(json);
    expect(json.stderr).toBe("");
    expect(JSON.parse(json.stdout) as unknown).toEqual({
      success: true,
      command: args.slice(0, 2).join("."),
      result:
        args[0] === "jobs"
          ? { jobId, retryOfJobId: original, status: "queued" }
          : { jobId, projectId, revisionId },
    });
  }
  const response = {
    jobId,
    production: {},
    fontEvidence: {
      pinned: {
        status: "recorded",
        items: [{ name: "Body\n.ttf", version: "old", id: "font_old" }],
      },
      pdf: { status: "recorded", items: [{ name: "ObservedOnly" }] },
    },
  };
  const result = await start(
    ["jobs", "manifest", jobId],
    [true, true],
    [],
    env,
    { path: `/job-tickets/${jobId}/manifest`, response },
  );
  expect(result.stdout).toBe(JSON.stringify(response, null, 2) + "\n");
  expect(result.stderr).toContain("Body .ttf old font_old");
  expect(result.stderr).not.toContain("ObservedOnly");
}, 110000);

it("uses the terminal language for document menu headings and the Job picker", async () => {
  const { stdout } = await start(
    ["menu"],
    [true, true],
    ["6", "1", "0", "0", "0"],
    {
      LC_ALL: "de_DE.UTF-8",
      LANGUAGE: "de",
    },
  );
  expect(stdout).toContain("2. Quelle");
  expect(stdout).toContain("3. Projekte");
  expect(stdout).toContain("6. Aufträge");
  expect(stdout).toContain("Projekt → Gespeicherte Revision");
  expect(stdout).not.toMatch(/\b(?:Projects?|Source|Jobs?)\b/);
}, 35000);

it("lists account Jobs as JSON under both CLI names", async () => {
  const f = await sourcePipelineFixture({}, { sameOriginUploads: true });
  onTestFinished(f.close);
  for (const publicName of ["0", "1"]) {
    const { stdout } = await start(
      ["jobs", "list", "--status", "queued", "--page-size", "1", "--json"],
      [false, false],
      [],
      {
        N624_LATEX_COMMAND: publicName,
        LATEX_RENDER_PROFILE: undefined,
        LATEX_RENDER_BASE_URL: f.origin,
        LATEX_RENDER_API_KEY: f.token,
      },
    );
    expect(JSON.parse(stdout)).toEqual({
      success: true,
      command: "jobs.list",
      result: { items: [], hasMore: false, nextCursor: null },
    });
  }
}, 65000);

it("uses the real list action for an omitted ID and never deletes after a negative answer", async () => {
  const f = await sourcePipelineFixture({}, { sameOriginUploads: true });
  onTestFinished(f.close);
  const env = {
    LATEX_RENDER_PROFILE: undefined,
    LATEX_RENDER_BASE_URL: f.origin,
    LATEX_RENDER_API_KEY: f.token,
  };
  await expect(
    start(
      ["jobs", "delete", "--yes"],
      [true, true],
      ["1", "job_" + "a".repeat(32), "n"],
      env,
    ),
  ).rejects.toMatchObject({
    code: 130,
    stdout: expect.stringContaining("This cannot be undone. [y/N]") as unknown,
  });
}, 35000);

it("does not ask for a missing job with either stream redirected or with JSON", async () => {
  for (const tty of [
    [true, false],
    [false, true],
    [true, true],
  ] as const) {
    const json = tty.every(Boolean);
    await expect(
      start(["jobs", "download", ...(json ? ["--json"] : [])], [...tty]),
    ).rejects.toMatchObject({
      code: 1,
      ...(json
        ? { stdout: expect.stringContaining("CLI_USAGE_ERROR") as unknown }
        : {
            stderr: expect.stringContaining(
              "missing required argument",
            ) as unknown,
          }),
    });
  }
}, 95000);

it("does not prompt with redirected input, redirected output or JSON", async () => {
  for (const tty of [
    [true, false],
    [false, true],
  ] as const)
    await expect(start([], [...tty])).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining("Usage:") as unknown,
    });
  await expect(start(["--json"], [true, true])).rejects.toMatchObject({
    code: 1,
    stdout: expect.stringContaining("CLI_USAGE_ERROR") as unknown,
  });
  await expect(start(["menu", "--json"], [true, true])).rejects.toMatchObject({
    code: 1,
    stdout: expect.stringContaining("TERMINAL_REQUIRED") as unknown,
  });
  await expect(start(["menu"], [true, true], ["0"])).resolves.toMatchObject({
    stdout: expect.stringContaining("1. Render") as unknown,
  });
}, 110000);

it.skipIf(process.platform === "win32")(
  "changes the effective profile for this session only",
  async () => {
    const home = await mkdtemp(join(tmpdir(), "menu-profile-"));
    onTestFinished(() => rm(home, { recursive: true, force: true }));
    const env = {
      HOME: home,
      XDG_CONFIG_HOME: home,
      LATEX_RENDER_API_KEY: undefined,
      LATEX_RENDER_PROFILE: undefined,
      LATEX_RENDER_INSTALL_DIRECTORY: join(home, "missing"),
      LATEX_RENDER_BIN_DIRECTORY: join(home, "bin"),
    };
    const store = clientConnections({ home, env });
    const key = "lrk_" + "a".repeat(32) + "_" + "B".repeat(43);
    await store.save("standard", "https://standard.example", key);
    await store.save("work", "https://work.example", key);
    const before = await store.list();
    const { stdout } = await start(
      ["--profile", "standard", "menu"],
      [true, true],
      ["11", "3", "10", "1", "0", "11", "1", "10", "1", "0", "0"],
      env,
    );
    expect(stdout).toContain("Renderer connection: work https://work.example");
    expect(stdout).toContain(
      "Renderer connection: standard https://standard.example",
    );
    expect(stdout).not.toContain(key);
    expect(await store.list()).toEqual(before);
  },
  40000,
);

it("renders a selected TeX file only after confirmation", async () => {
  const f = await sourcePipelineFixture({}, { sameOriginUploads: true });
  onTestFinished(f.close);
  const directory = join(f.root, "document");
  await mkdir(directory, { mode: 0o700 });
  const external = join(f.root, "part.tex");
  await writeFile(external, "Included text");
  await writeFile(
    join(directory, "report.tex"),
    pipelineDocument(1, "\\input{part}"),
  );
  const env = {
    MENU_DIRECTORY: directory,
    LATEX_RENDER_PROFILE: undefined,
    LATEX_RENDER_BASE_URL: f.origin,
    LATEX_RENDER_API_KEY: f.token,
  };
  const pdf = join(directory, "report.pdf");
  await writeFile(pdf, "original", { mode: 0o600 });
  const rendering = start(
    ["menu"],
    [true, true],
    [
      "1",
      "1",
      "2",
      "2",
      "",
      "",
      "1",
      "2",
      "2",
      "",
      "y",
      external,
      "0",
      "0",
      "0",
    ],
    env,
  );
  const queued = f.database.raw.prepare(
    "SELECT id FROM jobs WHERE status='queued'",
  );
  await Promise.race([
    vi.waitFor(() => expect(queued.get()).toBeDefined(), { timeout: 15000 }),
    rendering.then(({ stdout, stderr }) => {
      throw new Error(stdout + stderr);
    }),
  ]);
  expect(await readFile(pdf, "utf8")).toBe("original");
  await f.runNext();
  const { stdout, stderr } = await rendering;
  expect(stderr).toBe("");
  expect(stdout).toContain("part.tex (report.tex:4)");
  expect(stdout).toContain(pdf);
  expect((await readFile(pdf)).subarray(0, 4).toString()).toBe("%PDF");
  expect(queued.get()).toBeUndefined();
}, 40000);

it("uses the displayed cleanup plan, preserves both Draft versions and returns after failure", async () => {
  const f = await sourcePipelineFixture(
    {},
    {
      authoringScopes: [
        "render:project:read",
        "render:project:delete",
        "render:draft:read",
        "render:draft:write",
      ],
      sameOriginUploads: true,
    },
  );
  onTestFinished(f.close);
  const id = (await f.client.createProject("Notes")).id;
  const keep = (await f.client.createProject("keep")).id;
  const remove = (await f.client.createProject("remove")).id;
  const folder = join(f.root, "notes");
  await mkdir(folder);
  async function add(text: string) {
    await writeFile(join(folder, "main.tex"), pipelineDocument(1, text));
    const { sourceId } = await uploadProjectSource(f.client, folder);
    return (
      await f.client.attachProjectRevision({
        projectId: id,
        sourceId,
        entrypoint: "main.tex",
        displayName: text,
        originalFilename: "main.zip",
      })
    ).id;
  }
  await add("old");
  const latest = await add("latest");
  const local = join(f.root, "local.tex");
  const fresh = join(f.root, "fresh.tex");
  await writeFile(local, "Local");
  const { stdout, stderr } = await start(
    [],
    [true, true],
    [
      ["3", "4", "4", id, "a\u001b[31mb\u001b[0m\u0007c\u202ed", "y"],
      ["5", "4", keep, "", "5", "4", remove, "y"],
      ["3", "--help", "0"],
      ["7", "4", "4", id, "2", "", "", "4", "1", "1", "", "y", "0"],
      ["5", "2", "1"],
      ["4", "1", "main.tex", local, "", "y"],
      ["3", "1", "main.tex", fresh, "0", "0"],
    ].flat(),
    {
      MENU_CONFLICT_FILE: local,
      MENU_PROJECT: id,
      LATEX_RENDER_PROFILE: undefined,
      LATEX_RENDER_BASE_URL: f.origin,
      LATEX_RENDER_API_KEY: f.token,
    },
  );
  expect(stderr).toBe("");
  for (const char of ["\u001b", "\u0007", "\u202e"])
    expect(stdout).not.toContain(char);
  expect(stdout).toContain("ab c d");
  expect(stdout).toContain("planHash");
  expect(stdout).toContain("May free later");
  expect(stdout).toContain("Shared Sources kept");
  expect(stdout).not.toContain('"revisionsNextCursor"');
  expect(stdout).toContain("Version 2");
  expect(stdout).toContain("draft show");
  expect(await readFile(local, "utf8")).toBe("Local");
  expect(await readFile(fresh, "utf8")).toBe("Remote");
  expect((await f.client.getProject(id)).revisions.map((r) => r.id)).toEqual([
    latest,
  ]);
  const cli = await start(["projects", "get", id], [false, false], [], {
    LATEX_RENDER_PROFILE: undefined,
    LATEX_RENDER_BASE_URL: f.origin,
    LATEX_RENDER_API_KEY: f.token,
  });
  expect(cli.stdout).toBe(
    JSON.stringify(await f.client.getProject(id), null, 2) + "\n",
  );
  const { items } = await f.client.listProjects();
  expect(items.some((item) => item.id === keep)).toBe(true);
  expect(items.some((item) => item.id === remove)).toBe(false);
  expect(items.some((item) => item.displayName === "--help")).toBe(true);
}, 40000);

it("keeps the recovery steps of a failed action", async () => {
  const answers = ["3", "1", "0", "0"];
  const lines: string[] = [];
  const failure = new Error("fetch failed");
  await clientMenu(
    {
      write: (line) => lines.push(line),
      ask: () => Promise.resolve(answers.shift() ?? null),
    },
    () => Promise.reject(failure),
    undefined,
    () => {},
    (error) => [
      error === failure ? "The result is unknown" : "unexpected",
      "Repeat with --idempotency-key k1",
    ],
  );
  const shown = lines.indexOf("The result is unknown");
  expect(shown).toBeGreaterThan(-1);
  expect(lines[shown + 1]).toBe("Repeat with --idempotency-key k1");
});

it("uses the Job selected in history for production details and comparison", async () => {
  const { run, output } = await drive(
    [
      "6",
      "7",
      "7",
      "2",
      "1", // Jobs, history, succeeded, next page, first Job
      "8",
      "1", // Production details for the recent Job
      "9",
      "1",
      "3",
      "second",
      "",
      "next-hash", // Automatic and explicit SHA-256
      "0",
      "0",
    ],
    (command, args, options) => {
      if (command === "jobs list")
        return options.length === 1
          ? page(
              [{ ...job, id: "other", detailAccess: "different_connection" }],
              "more",
            )
          : page([{ ...job, documentName: "report.tex" }]);
      if (command === "jobs manifest")
        return {
          ...job,
          jobId: args[0],
          entrypoint: "report.tex",
          engine: "xelatex",
          outputs: ["pdf"],
          inputSha256: "input",
          pdfSha256: "pdf-hash",
          production: {
            qualityReport: {
              structure: {
                status: "failed",
                reasons: ["invalid object"],
                truncated: true,
              },
            },
          },
        };
      if (command === "jobs compare")
        return {
          before: { jobId: args[0], pdfSha256: args[1] },
          after: { jobId: args[2], pdfSha256: args[3] },
          samePdfBytes: false,
          fontDiff: {
            pdf: {
              before: "not_recorded",
              after: "recorded",
              added: [],
              removed: [],
              changed: [],
            },
            pinned: {
              before: "recorded",
              after: "recorded",
              added: [],
              removed: [],
              changed: [
                {
                  before: { name: "Title.ttf", version: "v1", id: "font_1" },
                  after: { name: "Title.ttf", version: "v2", id: "font_2" },
                },
              ],
            },
          },
          visual: "not_checked",
          visualCoverage: { comparedPages: 0, changedPreviewPages: [] },
        };
      return replies[command];
    },
  );
  expect(run.mock.calls).toContainEqual([
    "jobs list",
    [],
    ["--status=succeeded", "--cursor=more"],
  ]);
  expect(run.mock.calls.slice(2)).toEqual([
    ["jobs manifest", ["j"]],
    ["jobs manifest", ["j"]],
    ["jobs compare", ["j", "pdf-hash", "second", "next-hash"]],
  ]);
  expect(output).toContain("Other connection");
  expect(output).toContain("report.tex");
  expect(output).toContain("PDF SHA-256: pdf-hash");
  expect(output).toContain("invalid object");
  expect(output).toContain("The PDF may still open");
  expect(output).toContain("Partial record");
  expect(output).toContain("j Not recorded");
  expect(output).toContain("Changed Title.ttf v1 font_1 → Title.ttf v2 font_2");
  expect(output).toContain("Preview: Not checked");
});

it("previews integration choices and client removal and preserves keys and skills by default", async () => {
  const respond = (command: string) =>
    command === "setup status"
      ? {
          paths: {
            installDirectory: "/client",
            binDirectory: "/bin",
            credentialPath: "/config/keys",
          },
          state: { binDirectory: "/bin", managedMcpClients: [] },
        }
      : { removed: true };
  const canceled = await drive(
    ["10", "4", "4", "1", "", "5", "y", "y", "", "0", "0"],
    respond,
  );
  expect(canceled.run.mock.calls.map(([name]) => name)).toEqual([
    "setup status",
    "setup status",
  ]);
  expect(canceled.output).toContain("/client");
  expect(canceled.output).toContain("Delete: All saved connections and keys");
  const removed = await drive(["10", "5", "", "", "y"], respond);
  expect(removed.run.mock.calls.at(-1)).toEqual([
    "setup remove",
    [],
    ["--keep-credential", "--keep-skills", "--yes"],
  ]);
  for (const manager of ["winget", "homebrew", undefined] as const) {
    const result = await drive(
      ["10", "4", "4", "1", "y", "0", "0"],
      respond,
      manager,
    );
    expect(result.run.mock.calls.at(-1)).toEqual([
      manager ? "setup integrations" : "setup repair",
      [],
      ["--mcp-target=both", "--skill-target=none"],
    ]);
  }
  const blocked = await drive(["10", "4", "5", "0", "0"], respond, "apt");
  expect(
    blocked.run.mock.calls.every(([name]) => name === "setup status"),
  ).toBe(true);
});

it("looks up the submitted cleanup even after an uncertain apply and a later cancellation", async () => {
  const hash = "b".repeat(64);
  let plans = 0;
  const { run } = await drive(
    [
      "7",
      "4",
      "1",
      "1",
      "n",
      "y",
      "4",
      "1",
      "1",
      "n",
      "n",
      "5",
      "1",
      "1",
      "0",
      "0",
    ],
    (name) => {
      if (name === "projects plan-cleanup")
        return {
          projectId: "p",
          planHash: plans++ ? "c".repeat(64) : hash,
          entries: [{ revisionId: "r", reasons: [] }],
          estimatedSourceBytes: 0,
          sharedSourceBytes: 0,
        };
      if (name === "projects cleanup") throw Error("Connection lost");
      if (name === "projects cleanup-status") return { cleanup: null };
      return replies[name];
    },
  );
  expect(run.mock.calls.filter(([cmd]) => cmd === "projects cleanup")).toEqual([
    ["projects cleanup", ["p", "r"], ["--plan-hash=" + hash, "--yes"]],
  ]);
  expect(run.mock.calls.at(-1)).toEqual([
    "projects cleanup-status",
    ["p", hash],
  ]);
});

it("plans explicit revision IDs in a terminal and requires new consent even with --yes", async () => {
  const f = await sourcePipelineFixture(
    {},
    {
      authoringScopes: ["render:project:read", "render:project:delete"],
      sameOriginUploads: true,
    },
  );
  onTestFinished(f.close);
  const projectId = (await f.client.createProject("Cleanup")).id;
  const folder = join(f.root, "cleanup");
  await mkdir(folder);
  const save = async (name: string) => {
    await writeFile(join(folder, "main.tex"), pipelineDocument(1, name));
    const { sourceId } = await uploadProjectSource(f.client, folder);
    return (
      await f.client.attachProjectRevision({
        projectId,
        sourceId,
        entrypoint: "main.tex",
        displayName: name,
        originalFilename: "main.zip",
      })
    ).id;
  };
  const old = await save("old");
  const current = await save("current");
  const args = ["projects", "cleanup", projectId, old, "--yes"];
  const env = {
    LATEX_RENDER_PROFILE: undefined,
    LATEX_RENDER_BASE_URL: f.origin,
    LATEX_RENDER_API_KEY: f.token,
  };
  await expect(start(args, [true, true], ["n"], env)).rejects.toMatchObject({
    code: 130,
    stdout: expect.stringContaining(old) as unknown,
  });
  expect((await f.client.getProject(projectId)).revisions).toHaveLength(2);
  const { stdout } = await start(args, [true, true], ["y"], env);
  expect(stdout).toContain("planHash");
  expect(
    (await f.client.getProject(projectId)).revisions.map((r) => r.id),
  ).toEqual([current]);
}, 40000);
