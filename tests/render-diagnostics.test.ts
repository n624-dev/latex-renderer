import { it, expect, vi } from "vitest";
import { parseCompileLog } from "../packages/log-parser/src/index.js";
import { structuredErrorsSchema } from "../packages/contracts/src/index.js";
import {
  compactDiagnostics,
  renderDiagnosticsSchema,
  renderDiagnosticsText,
} from "../packages/contracts/src/renderer-mcp-definitions.js";
import { renderDiagnostics } from "../packages/renderer-core/src/render-diagnostics.js";

const options = {
  row: { id: `job_${"a".repeat(32)}`, engine: "lualatex", status: "failed" },
  selectedStage: "pdf",
  stageWasRequested: false,
  stages: undefined,
  offset: undefined,
  limit: undefined,
  errorsJson: undefined,
} as const;

it.each([
  "xdvipdfmx:fatal: Embedding of this font is not allowed due to license restrictions.",
  "dvipdfmx:warning: Font embedding not permitted.\ndvipdfmx:fatal: Cannot embed font Example.",
  "! LuaTeX error: font Example may not be embedded.",
  "main.tex:21: Font Example license prohibits embedding.",
])(
  "keeps an explicit embedding refusal in the stored and remote diagnostics for %s",
  async (log) => {
    const stored = structuredErrorsSchema.parse(parseCompileLog(log, 1));
    const report = await renderDiagnostics({
      ...options,
      errorsJson: JSON.stringify(stored),
    });
    expect(report.diagnostics[0]).toMatchObject({
      severity: "error",
      type: "font-embedding-restricted",
      logLine: log.split("\n").length,
      message: stored.errors[0]?.message,
    });
    expect(report.missingFonts).toBeUndefined();
    expect(report.retryable).toBe(false);
  },
);

it("never infers an embedding refusal from generic errors, warnings alone or successful output", () => {
  for (const [log, status] of [
    ["! Cannot embed font: file missing.", 1],
    ["! Embedding an image is not permitted.", 1],
    [
      "xdvipdfmx:warning: Font embedding not permitted.\nxdvipdfmx:fatal: Font file not found.",
      1,
    ],
    [
      "xdvipdfmx:warning: Embedding not permitted.\n! Undefined control sequence.",
      1,
    ],
    ["xdvipdfmx:warning: Embedding not permitted.", 1],
    ["! Font embedding restricted", 0],
    ["! Font embedding restricted", null],
  ] as const)
    expect(parseCompileLog(log, status).errors[0]).not.toHaveProperty("type");
});

it.each([
  ["LATEX_COMPILE_FAILED", "! Undefined control sequence.\nl.3 \\tyop", false],
  [
    "LATEX_COMPILE_FAILED",
    "! LaTeX Error: File `part.tex' not found.\nl.9 \\input{part}",
    false,
  ],
  [
    "LATEX_COMPILE_FAILED",
    "! Package minted Error: You must invoke LaTeX with the -shell-escape flag.",
    false,
  ],
  ["LATEX_COMPILE_TIMEOUT", "renderer: LaTeX compile timed out", false],
  ["RENDERER_MEMORY_LIMIT", "", false],
  ["SVG_MEMORY_LIMIT", "", false],
  ["JOB_TIMEOUT", "", true],
  ["WORKER_CRASHED", "", true],
  ["INSUFFICIENT_STORAGE", "", true],
  ["RENDERER_FAILED", "", false],
] as const)(
  "explains whether the same input can pass after %s",
  async (code, log, retryable) => {
    const report = await renderDiagnostics({
      ...options,
      row: {
        ...options.row,
        status: code.endsWith("TIMEOUT") ? "timeout" : "failed",
        error_code: code,
      },
      errorsJson: JSON.stringify(parseCompileLog(log, 12)),
    });
    expect(report.retryable).toBe(retryable);
    expect(report.retryReason).toBeTruthy();
    if (code === "LATEX_COMPILE_TIMEOUT")
      expect(report.retryReason).toContain("TeX");
    expect(compactDiagnostics(report)).toMatchObject({
      retryable,
      retryReason: report.retryReason,
    });
  },
);

it("reads a small physical window around the first error even on a later page", async () => {
  const lines = [
    "font-list".repeat(2000),
    "",
    "/work/input/main.tex:25: Undefined control sequence.",
    "l.25 \\badmacro",
    "",
    "! Emergency stop.",
    "",
    "more".repeat(5000),
  ];
  const readLog = vi.fn(() =>
    Promise.resolve({
      text: lines.slice(1, 7).join("\n"),
      startByte: 18001,
      startLine: 2,
    }),
  );
  const report = await renderDiagnostics({
    ...options,
    offset: 1,
    limit: 1,
    readLog,
    errorsJson: JSON.stringify(parseCompileLog(lines.join("\n"), 12)),
  });
  expect(readLog).toHaveBeenCalledWith({ startLine: 2, endLine: 7 });
  expect(report.logExcerpt).toContain("l.25 \\badmacro");
  expect(report.logExcerpt).not.toMatch(/font-list|more/);
  expect(
    renderDiagnosticsText(renderDiagnosticsSchema.parse(report)),
  ).toContain("read_render_log");
});

it("keeps context for failed jobs with no recognizable error and omits it in compact replies", async () => {
  const text = "Starting compilation\nWorker stopped before writing output";
  const readLog = vi.fn(() => Promise.resolve({ text, startByte: 0 }));
  const report = await renderDiagnostics({ ...options, readLog });
  expect(readLog).toHaveBeenCalledWith({});
  expect(report).toMatchObject({
    logExcerpt: text,
    coverage: { logStatus: "available", logExcerptTruncated: false },
  });
  readLog.mockClear();
  const compact = await renderDiagnostics({
    ...options,
    readLog,
    compact: true,
  });
  expect(compact.logExcerpt).toBe("");
  expect(readLog).not.toHaveBeenCalled();
});

it("bounds the unmatched failure tail and skips internal markers", async () => {
  const text = [
    "earlier",
    "one",
    "two",
    "three",
    "four",
    "five",
    "x".repeat(1001),
    "RENDERER_INTERNAL",
  ].join("\n");
  const report = await renderDiagnostics({
    ...options,
    errorsJson: JSON.stringify({ errors: [{ message: "Not in this window" }] }),
    readLog: () => Promise.resolve({ text, startByte: 0 }),
  });
  expect(report.logExcerpt).toBe(
    "one\ntwo\nthree\nfour\nfive\n" + "x".repeat(1000),
  );
  expect(report.coverage.logExcerptTruncated).toBe(true);
});

it("uses the selected stage and recognizes an SVG export error", async () => {
  const log = "renderer: SVG object limit exceeded\n";
  const stages = {
    pdf: {
      status: "succeeded",
      errorCode: null,
      errorMessage: null,
      completedAt: null,
      sha256: null,
    },
    svg: {
      status: "failed",
      errorCode: "SVG_GENERATION_FAILED",
      errorMessage: "SVG object limit exceeded",
      completedAt: null,
      attempt: 1,
    },
  } as const;
  const readLog = vi.fn(() =>
    Promise.resolve({ text: log, startByte: 0, startLine: 1 }),
  );
  const svg = await renderDiagnostics({
    ...options,
    stages,
    selectedStage: "svg",
    readLog,
    errorsJson: JSON.stringify(parseCompileLog(log, 79)),
  });
  expect(svg).toMatchObject({
    retryable: false,
    stage: "svg",
    diagnostics: [{ tool: "svg", message: "SVG object limit exceeded" }],
  });
  expect(svg.logExcerpt).toContain("SVG object limit exceeded");
  readLog.mockClear();
  const pdf = await renderDiagnostics({
    ...options,
    stageWasRequested: true,
    stages,
    readLog,
  });
  expect(pdf.logExcerpt).toBe("");
  expect(readLog).not.toHaveBeenCalled();
});

it("filters before paging, keeps warnings of unknown origin and skips log reads on success", async () => {
  const log = [
    "Run number 1 of rule 'pdflatex'",
    "LaTeX Warning: Reference `later' undefined on input line 3.",
    "LaTeX Warning: Label(s) may have changed. Rerun to get cross-references right.",
    "LaTeX Warning: Citation `missing' on page 1 undefined on input line 7.",
    "Run number 2 of rule 'pdflatex'",
    "LaTeX Warning: Citation `missing' on page 1 undefined on input line 7.",
    "Run number 1 of rule 'bibtex main'",
    "Warning--empty year in source",
  ].join("\n");
  const readLog = vi.fn(() => Promise.resolve({ text: log, startByte: 0 }));
  const input = {
    ...options,
    row: { ...options.row, status: "succeeded" as const },
    readLog,
    errorsJson: JSON.stringify(parseCompileLog(log, 0)),
  };
  const report = await renderDiagnostics({ ...input, compact: true, limit: 1 });
  expect(compactDiagnostics(report)).toMatchObject({
    earlierWarningsOmitted: 3,
    totals: { warnings: 2 },
    coverage: { nextOffset: 1 },
    diagnostics: [{ logLine: 6 }],
  });
  expect(
    (await renderDiagnostics({ ...input, offset: 1, limit: 1 })).diagnostics,
  ).toMatchObject([{ logLine: 8 }]);
  expect(
    (await renderDiagnostics({ ...input, includeEarlierPasses: true }))
      .diagnostics,
  ).toHaveLength(5);
  expect(readLog).not.toHaveBeenCalled();
});
