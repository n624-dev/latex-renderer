import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import {
  renderEngineSchema,
  type RenderEngine,
} from "../../packages/contracts/src/index.js";
import { adminArtifactResponse } from "../../apps/admin-api/src/services/artifacts.js";
import type { AdminDependencies } from "../../apps/admin-api/src/types.js";
import type { DraftCacheFixture } from "../source-pipeline-e2e.test.js";
import { defined } from "./assert-defined.js";

function benchmarkDocument(engine: RenderEngine, pages: number, body: string) {
  const japanese = engine === "platex" || engine === "uplatex";
  return [
    japanese
      ? `\\documentclass[${engine === "uplatex" ? "uplatex," : ""}dvipdfmx]{jsarticle}`
      : "\\documentclass{article}",
    "\\usepackage{graphicx,tikz}",
    "\\begin{document}",
    "\\section{Introduction}\\label{intro}",
    japanese ? "日本語の組版" : "Typesetting",
    "\\par $x^2=1$.",
    "\\par " + body,
    "Section~\\ref{intro}. Reference~\\cite{sample}.",
    "\\par\\includegraphics[width=8mm]{figure.png}",
    "\\begin{tikzpicture}\\draw (0,0) -- (1,1);\\end{tikzpicture}",
    `\\bibliographystyle{${japanese ? "jplain" : "plain"}}`,
    "\\bibliography{refs}",
    ...Array.from(
      { length: pages - 1 },
      (_, i) => `\\newpage Benchmark page ${i + 2}. $x^2=1$`,
    ),
    "\\end{document}",
    "",
  ].join("\n");
}

export function registerDraftComparison(
  realPipelineImage: string,
  userId: string,
  fixture: () => Promise<DraftCacheFixture>,
) {
  const lengths = (process.env.RENDERER_BENCHMARK_PAGES ?? "1 10 50 100")
    .trim()
    .split(/\s+/)
    .map(Number);
  if (!lengths.every((n) => [1, 10, 50, 100].includes(n)))
    throw new Error("Invalid benchmark page count");
  for (const engine of renderEngineSchema.options) {
    it.each(lengths)(
      `Draft engine comparison ${engine} %i pages`,
      async (pages) => {
        const cache = await fixture();
        try {
          cache.update({ engine, files: [] });
          await cache.saveText(
            "main.tex",
            benchmarkDocument(engine, pages, "Original."),
          );
          await cache.preview(false);
          await cache.saveText(
            "main.tex",
            benchmarkDocument(engine, pages, "Edited."),
          );
          const storedBefore =
            cache.database.jobs.storageBreakdownForUser(userId);
          const measure = async (warm: boolean) => {
            const result = await cache.preview(warm, { clean: !warm });
            expect(cache.database.jobs.get(result.jobId)?.engine).toBe(engine);
            const { jobId, pages: extract } = result;
            const metrics = await draftMeasurements(cache, userId, jobId);
            const text = extract();
            expect(text).toHaveLength(pages);
            if (engine === "platex" || engine === "uplatex")
              expect(text[0]?.replaceAll(/\s/g, "")).toContain("日本語の組版");
            expect(text[0]).toMatch(
              /Edited\.\s+Section\s+1\.\s+Reference\s+\[1\]/,
            );
            expect(text[0]).toMatch(/First\s+Reference/i);
            const raster = result.rasterHashes();
            expect(raster).toHaveLength(pages);
            return { text, raster, metrics };
          };
          const warm = await measure(true);
          const cold = await measure(false);
          expect(warm.text).toEqual(cold.text);
          expect(warm.raster).toEqual(cold.raster);
          console.log(
            "DRAFT_ENGINE_COMPARISON",
            JSON.stringify({
              engine,
              pages,
              runtime: realPipelineImage,
              storedBefore,
              cold: cold.metrics,
              warm: warm.metrics,
              textAndRasterMatch: true,
            }),
          );
        } finally {
          await cache.close();
        }
      },
      360000,
    );
  }
}

export async function draftMeasurements(
  cache: DraftCacheFixture,
  userId: string,
  jobId: string,
) {
  const stage = defined(cache.database.jobs.stageObservations(jobId)[0]);
  expect(stage.queueWaitMs).toEqual(expect.any(Number));
  const pdf = defined(
    cache.database.artifacts.getDownloadable(jobId, "result.pdf"),
  );

  const url = await cache.http(() =>
    adminArtifactResponse(
      {
        database: cache.database,
        storageRoot: cache.storage,
      } as AdminDependencies,
      { type: "user", role: "user", id: userId, userId },
      jobId,
      "result.pdf",
      false,
      true,
      { expectedSha256: pdf.sha256 },
    ),
  );
  const start = performance.now();
  const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
  const bytes = await response.arrayBuffer();
  const transferMs = performance.now() - start;
  expect(response.status).toBe(200);
  expect(createHash("sha256").update(Buffer.from(bytes)).digest("hex")).toBe(
    pdf.sha256,
  );
  const samples = stage.telemetry?.runtimeBoundarySamples;
  const peak = (
    key:
      | "memoryPeakBytes"
      | "cpuUsageUs"
      | "ioReadBytes"
      | "ioWriteBytes"
      | "temporaryAllocatedBytes",
  ) => {
    if (!samples) return null;
    const values = Object.values(samples)
      .map((s) => s[key])
      .filter((v): v is number => v != null);
    return values.length ? Math.max(...values) : null;
  };
  return {
    queueWaitMs: stage.queueWaitMs,
    sourcePrepareMs: stage.sourcePrepareMs,
    compileMs: stage.rendererMs,
    inspectionMs: stage.validationMs,
    publicationMs: stage.publicationMs,
    phaseSeconds: stage.telemetry?.runtimePhaseSeconds,
    transferMs,
    transferBytes: bytes.byteLength,
    cpuUsageUs: peak("cpuUsageUs"),
    memoryPeakBytes: peak("memoryPeakBytes"),
    ioReadBytes: peak("ioReadBytes"),
    ioWriteBytes: peak("ioWriteBytes"),
    sampledTemporaryBytes: peak("temporaryAllocatedBytes"),
    limits: stage.telemetry?.containerLimits,
    workCacheUsed: stage.workCacheUsed,
    stored: cache.database.jobs.storageBreakdownForUser(userId),
  };
}
