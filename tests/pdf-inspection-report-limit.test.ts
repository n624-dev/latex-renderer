import { execFileSync } from "node:child_process";
import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fitSavedReport,
  processPdfInspection,
} from "../apps/renderer-worker/src/pdf-inspection.js";
import { pdfCheckUnavailable } from "../packages/contracts/src/render-production.js";
import * as stage from "../apps/renderer-worker/src/renderer-stage.js";
import { defined } from "./helpers/assert-defined.js";
import {
  pipelineDocument,
  sourcePipelineFixture,
} from "./helpers/source-pipeline.js";

it("recognizes qpdf opening errors only at a line start, even after many blank lines", () => {
  expect(pdfCheckUnavailable("\n".repeat(100_000) + "damaged file")).toBe(
    false,
  );
  expect(pdfCheckUnavailable("warning\r\n \tQPDF:\topening result.pdf")).toBe(
    true,
  );
  expect(pdfCheckUnavailable("warning: cannot open object")).toBe(false);
  expect(pdfCheckUnavailable("qpdf:\funknown option")).toBe(false);
  expect(pdfCheckUnavailable("result.pdf: Permission denied")).toBe(true);
});

const identity = {
  userId: "pipeline_user",
  scopes: ["mcp:render", "mcp:read"] as const,
};
const limit = 64 * 1024;
type Part = {
  status: string;
  text: string | null;
  truncated: boolean;
  items?: unknown[];
  reasons?: string[];
};
type Report = {
  checks: Record<string, Part>;
  nextCursors: Record<string, string>;
  coverage: { totalPages: number };
};

afterEach(() => vi.restoreAllMocks());

/** Runs one quality report over synthetic extraction output. */
async function inspect(
  files: Record<string, string>,
  tool?: { exit: number; message: string; missing?: boolean },
) {
  const f = await sourcePipelineFixture({}, { listenForHttp: false });
  try {
    const job = await f.renders.createRender(identity, {
      inlineSource: pipelineDocument(),
    });
    await f.runNext();
    const pdf = defined(
      f.database.artifacts.getDownloadable(job.id, "result.pdf"),
    );
    vi.spyOn(stage, "runRendererStage").mockImplementationOnce(
      async (_db, _config, _job, _input, output, options) => {
        if (tool) {
          // Run the actual inspection shell with simulated PDF tools. The
          // shell can open the input even when qpdf's profile denies it.
          const script = defined(options.inspectionScript);
          expect(script).toContain("pdf=/mnt/pdf/result.pdf");
          if (!tool.missing)
            await writeFile(join(output, "result.pdf"), "%PDF-1.7");
          const tools = String.raw`
            rm() { return 126; }
            pdftoppm() { :; }
            pdfinfo() { :; }
            timeout() {
              shift 3
              case "$1 $2" in
                "head -c") "$@" ;;
                "qpdf --version") [ "$EXIT_CODE" != 127 ] ;;
                "qpdf --check") printf '%s\n' "$MESSAGE" >&2; return "$EXIT_CODE" ;;
                "pdfinfo -f") echo "Pages: 1" ;;
                *) printf 'partial output'; return 1 ;;
              esac
            }
          `;
          execFileSync(
            "/bin/sh",
            [
              "-ec",
              tools +
                script
                  .replace("/mnt/pdf/result.pdf", "./result.pdf")
                  .replace("cd /work/output", "cd .")
                  .replaceAll("/tmp/", "./"),
              "inspect",
              ...(options.inspectionArguments ?? []),
            ],
            {
              cwd: output,
              env: {
                ...process.env,
                EXIT_CODE: String(tool.exit),
                MESSAGE: tool.message,
              },
              timeout: 5000,
            },
          );
          const remaining = await readdir(output);
          for (const name of [
            "font-info",
            "extracted-text",
            "navigation",
            "navigation-data",
          ])
            expect(remaining).not.toContain(name);
        }
        for (const [name, text] of Object.entries(files))
          await writeFile(join(output, name), text);
        return { exitCode: 0, timedOut: false, stderr: "" };
      },
    );
    const read = (cursor?: string) =>
      f.renders.pdfInspection(
        identity,
        job.id,
        pdf.sha256,
        false,
        undefined,
        cursor,
      );
    f.renders.pdfInspection(identity, job.id, pdf.sha256, true);
    const inspections = f.database.pdfInspections;
    const claim = defined(
      f.database.transaction(() =>
        inspections.claim(f.config.workerId, new Date().toISOString()),
      ),
    );
    await processPdfInspection(f.database, f.config, claim);
    const { state, errorCode, report } = read();
    expect({ state, errorCode }).toEqual({ state: "ready", errorCode: null });
    const first = report as Report;
    const readAll = (name: string) => {
      let part = defined(first.checks[name]);
      let cursor = first.nextCursors[name];
      const parts = [part];
      while (cursor) {
        const next = read(cursor).report as Report;
        part = defined(next.checks[name]);
        parts.push(part);
        cursor = next.nextCursors[name];
      }
      return {
        text: parts.map(({ text }) => text ?? "").join(""),
        items: parts.flatMap(({ items }) => items ?? []),
        truncated: part.truncated,
      };
    };
    const observations = Object.fromEntries(
      Object.keys(first.checks).map((name) => [name, readAll(name)]),
    );
    const target = { jobId: job.id, pdfSha256: pdf.sha256 };
    return {
      report: first,
      collect: (name: string) => defined(observations[name]),
      comparison: f.renders.comparePdfInspections(identity, target, target),
      storedBytes: Buffer.byteLength(
        defined(inspections.get(claim.id)?.result_json),
      ),
    };
  } finally {
    await f.close();
  }
}

describe("qpdf termination", () => {
  it.skipIf(process.platform === "win32").each([
    {
      exit: 0,
      message: "checking /mnt/pdf/result.pdf",
      text: "passed\n",
      reason: undefined,
    },
    {
      exit: 2,
      message: "qpdf: /mnt/pdf/result.pdf: unable to find trailer dictionary",
      text: "failed\n",
      reason: "unable to find trailer dictionary",
    },
    {
      exit: 3,
      message: "WARNING: /mnt/pdf/result.pdf: damaged xref",
      text: "requires_review\n",
      reason: "damaged xref",
    },
    {
      exit: 2,
      message: "qpdf: open /mnt/pdf/result.pdf: Permission denied",
      text: null,
      reason: "Permission denied",
    },
    {
      exit: 2,
      message: "qpdf: open /mnt/pdf/result.pdf: Input/output error",
      text: null,
      reason: "Input/output error",
    },
    {
      exit: 2,
      message: "qpdf: /mnt/pdf/result.pdf: invalid password",
      text: null,
      reason: "invalid password",
    },
    {
      exit: 2,
      message: "qpdf: could not initialize",
      text: null,
      reason: "could not initialize",
    },
    { exit: 2, message: "", text: null, reason: "exit 2" },
    { exit: 124, message: "", text: null, reason: "exit 124" },
    { exit: 127, message: "", text: null, reason: "exit 127" },
    { exit: 137, message: "", text: null, reason: "exit 137" },
    { exit: 0, message: "", missing: true, text: null, reason: "test -r" },
  ])("reports $text for exit $exit with $message", async (tool) => {
    const { report } = await inspect({}, tool);
    const check = defined(report.checks.structure);
    expect(check).toMatchObject({
      status: tool.text === null ? "not_checked" : "observed",
      text: tool.text,
      truncated: false,
    });
    if (tool.reason) expect(check.reasons?.join("\n")).toContain(tool.reason);
    else expect(check.reasons).toBeUndefined();
    expect(JSON.stringify(check)).not.toContain("/mnt/");
    expect(report.coverage.totalPages).toBe(1);
  });
});

describe("saved PDF quality report limit", () => {
  it.each(["failed", "requires_review"])(
    "retains bounded reasons for %s without paths or controls",
    async (status) => {
      const { report, storedBytes } = await inspect({
        structure: status + "\n",
        "qpdf-check":
          "checking /work/pdf/result.pdf\nPDF Version: 1.7\nWARNING: /work/pdf/result.pdf: bad\u0000 stream\u202e\n" +
          "qpdf: /tmp/internal: invalid offset\n".repeat(9),
        "extracted-text": "z".repeat(100_000),
      });
      const check = defined(report.checks.structure);
      expect(check).toMatchObject({ text: status + "\n", truncated: true });
      expect(check.reasons).toHaveLength(6);
      expect(check.reasons?.[0]).toBe("WARNING: [path]: bad stream");
      expect(check.reasons?.join("")).not.toContain("/");
      expect(storedBytes).toBeLessThanOrEqual(limit);
    },
  );
  it("clips qpdf output at UTF-8 boundaries even if the first line is too large", async () => {
    const { report } = await inspect({
      structure: "failed\n",
      "qpdf-check": "x" + "語".repeat(4000),
    });
    const check = defined(report.checks.structure);
    const text = defined(check.reasons).join("\n");
    expect(check.truncated).toBe(true);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(1024);
    expect(text).toMatch(/^x語+$/);
  });
  it("does not copy qpdf output from a passing check", async () => {
    const { report } = await inspect({
      structure: "passed\n",
      "qpdf-check": "checking /work/pdf/result.pdf\n",
    });
    expect(report.checks.structure).toEqual({
      status: "observed",
      text: "passed\n",
      truncated: false,
    });
    expect(report.checks).not.toHaveProperty("qpdf-check");
  });
  it.each([
    ["ASCII", "Extracted words. ".repeat(6_000)],
    ["multibyte", "日本語の本文😀".repeat(4_000)],
  ])(
    "keeps the start of long %s text and marks it as truncated",
    async (_name, text) => {
      const pageInfo = "Pages: 40\n";
      const { report, collect, comparison, storedBytes } = await inspect({
        "page-info": pageInfo,
        "font-info": "name type\n",
        "extracted-text": text,
        "pdf-info-metadata": "Title: Example\n",
      });
      expect(storedBytes).toBeLessThanOrEqual(limit);
      expect(report.coverage.totalPages).toBe(40);
      const extracted = collect("extracted-text");
      expect(extracted.truncated).toBe(true);
      expect(Buffer.byteLength(extracted.text)).toBeGreaterThan(limit / 2);
      expect(text.startsWith(extracted.text)).toBe(true);
      expect(extracted.text).not.toContain("�");
      // Short observations stay complete.
      expect(collect("page-info")).toMatchObject({
        text: pageInfo,
        truncated: false,
      });
      expect(report.checks["pdf-info-metadata"]).toMatchObject({
        truncated: false,
      });
      expect(comparison).toMatchObject({
        extractedText: "not_checked",
        fontInventory: "same_observation",
      });
    },
  );

  it("shortens long destination lists together with long text", async () => {
    const annotations = Array.from({ length: 900 }, () => ({
      "/Subtype": "/Link",
      "/Dest": ["3 0 R", "/Fit"],
    }));
    const { collect, storedBytes } = await inspect({
      "page-info": "Pages: 1\n",
      "extracted-text": "x".repeat(50_000),
      "navigation-data": JSON.stringify({
        version: 2,
        pages: [{ object: "3 0 R", pageposfrom1: 1 }],
        outlines: [],
        qpdf: [
          { jsonversion: 2 },
          {
            trailer: { value: { "/Root": "1 0 R" } },
            "obj:1 0 R": { value: {} },
            "obj:3 0 R": { value: { "/Annots": annotations } },
          },
        ],
      }),
    });
    expect(storedBytes).toBeLessThanOrEqual(limit);
    for (const name of ["extracted-text", "internal-destinations"])
      expect(collect(name).truncated).toBe(true);
    expect(collect("internal-destinations").items.length).toBeGreaterThan(100);
    expect(collect("outlines")).toMatchObject({ items: [], truncated: false });
  });

  it("reports an oversized tag structure as not checked and keeps the text", () => {
    const text = {
      status: "observed" as const,
      text: "a".repeat(8_000),
      truncated: false,
    };
    const roles = Object.fromEntries(
      Array.from({ length: 8_000 }, (_, level) => [`H${level + 1}`, 1]),
    );
    const report = fitSavedReport({
      tagStructure: { roles },
      checks: { "extracted-text": text },
      continuations: undefined,
    });
    expect(report.tagStructure).toBeUndefined();
    expect(report.checks["extracted-text"]).toEqual(text);
  });

  it("shortens first parts when escaping alone exceeds the limit", () => {
    const part = (text: string) => ({
      status: "observed" as const,
      text,
      truncated: false,
    });
    const { checks } = fitSavedReport({
      checks: {
        structure: part("passed\n"),
        "extracted-text": part("a" + "😀".repeat(20_000)),
        "font-info": part("\n".repeat(8_000)),
      },
      continuations: undefined,
    });
    expect(Buffer.byteLength(JSON.stringify({ checks }))).toBeLessThanOrEqual(
      limit,
    );
    expect(checks.structure).toEqual(part("passed\n"));
    expect(checks["font-info"].truncated).toBe(false);
    expect(checks["extracted-text"].truncated).toBe(true);
    expect(checks["extracted-text"].text).toMatch(/^a(?:😀)+$/u);
  });
});
