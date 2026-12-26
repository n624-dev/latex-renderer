import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fitSavedReport,
  processPdfInspection,
} from "../apps/renderer-worker/src/pdf-inspection.js";
import * as stage from "../apps/renderer-worker/src/renderer-stage.js";
import { defined } from "./helpers/assert-defined.js";
import {
  pipelineDocument,
  sourcePipelineFixture,
} from "./helpers/source-pipeline.js";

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
};
type Report = {
  checks: Record<string, Part>;
  nextCursors: Record<string, string>;
  coverage: { totalPages: number };
};

afterEach(() => vi.restoreAllMocks());

/** Runs one quality report over synthetic extraction output. */
async function inspect(files: Record<string, string>) {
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
      async (_db, _config, _job, _input, output) => {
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

describe("saved PDF quality report limit", () => {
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
