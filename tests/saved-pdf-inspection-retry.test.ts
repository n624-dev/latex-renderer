import {
  maxInspectionImageBytes,
  previewResolutionLimits,
  type PdfSheetQuery,
} from "../packages/contracts/src/index.js";
import { sheetArguments } from "../apps/renderer-worker/src/pdf-sheet.js";
import {
  pdfInspectionToolResult,
  rendererMcpToolDefinitions,
} from "../packages/contracts/src/renderer-mcp-definitions.js";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  processPdfInspection,
  recoverPdfInspections,
} from "../apps/renderer-worker/src/pdf-inspection.js";
import * as docker from "../apps/renderer-worker/src/docker.js";
import * as stage from "../apps/renderer-worker/src/renderer-stage.js";
import {
  operationRequest,
  recordOperationRequest,
} from "@latex-renderer/database";
import { defined } from "./helpers/assert-defined.js";
import {
  pipelineDocument,
  realPipelineImage,
  sourcePipelineFixture,
} from "./helpers/source-pipeline.js";

const identity = {
  userId: "pipeline_user",
  scopes: ["mcp:render", "mcp:read"] as const,
};
const outsider = { userId: "pipeline_other", scopes: ["mcp:read"] as const };

async function savedPdfFixture(pages = 1) {
  const f = await sourcePipelineFixture({}, { listenForHttp: false });
  try {
    const job = await f.renders.createRender(identity, {
      inlineSource: pipelineDocument(pages),
    });
    await f.runNext();
    const pdf = defined(
      f.database.artifacts.getDownloadable(job.id, "result.pdf"),
    );
    return { ...f, job, pdf, inspections: f.database.pdfInspections };
  } catch (error) {
    await f.close();
    throw error;
  }
}

it("reads a saved access denial without rewriting it and queues one new quality check", async () => {
  const f = await savedPdfFixture();
  try {
    const request = () =>
      f.renders.pdfInspection(identity, f.job.id, f.pdf.sha256, true);
    const now = new Date().toISOString();
    request();
    const old = defined(f.inspections.claim("old", now));
    const reasons = ["qpdf: open [path]: Permission denied"];
    const json = JSON.stringify({
      version: 7,
      checks: {
        structure: {
          status: "observed",
          text: "failed\n",
          reasons,
          truncated: false,
        },
      },
    });
    f.database.raw
      .prepare("UPDATE pdf_inspections SET inspector_version=7 WHERE id=?")
      .run(old.id);
    expect(f.inspections.finish(old.id, "old", { json })).toBe(true);
    expect(
      f.renders.pdfInspection(identity, f.job.id, f.pdf.sha256),
    ).toMatchObject({
      inspectorVersion: 7,
      state: "ready",
      report: {
        checks: { structure: { status: "not_checked", text: null, reasons } },
      },
    });
    expect(request()).toMatchObject({
      inspectorVersion: 8,
      state: "queued",
      report: null,
    });
    const fresh = defined(f.inspections.forArtifact(f.pdf));
    expect(fresh.id).not.toBe(old.id);
    request();
    expect(f.inspections.forArtifact(f.pdf)?.id).toBe(fresh.id);
    expect(f.inspections.get(old.id)?.result_json).toBe(json);
  } finally {
    await f.close();
  }
});

describe("PDF contact sheets", () => {
  it("preserves the default and checks the padded grid against both pixel limits", () => {
    expect(sheetArguments({ pages: [2, 1] }, previewResolutionLimits)).toEqual([
      "252",
      "2",
      "1",
    ]);
    const query = { pages: [1, 2, 3], longEdgePx: 512 } as const;
    for (const limits of [
      { maxPixels: 1040 * 1040 - 1 },
      { maxEdgePixels: 1039 },
    ])
      expect(() =>
        sheetArguments(
          { ...query, pages: [...query.pages] },
          { ...previewResolutionLimits, ...limits },
        ),
      ).toThrow(/pixel limit/);
  });

  it("returns the measured two-page JPEG through the sheet schema and reuses the exact request", async () => {
    const f = await savedPdfFixture(2);
    const run = vi.spyOn(stage, "runRendererStage");
    if (realPipelineImage === undefined)
      run.mockImplementationOnce(
        async (_db, _config, _job, _input, output, options) => {
          expect(options.inspectionArguments).toEqual(["512", "2", "1"]);
          await writeFile(
            join(output, "sheet.jpg"),
            Buffer.from([255, 216, 255, 217]),
          );
          await writeFile(join(output, "pixels"), "1040 520");
          return { exitCode: 0, timedOut: false, stderr: "" };
        },
      );
    try {
      const query: PdfSheetQuery = { pages: [2, 1], longEdgePx: 512 };
      const request = () =>
        f.renders.pdfInspection(identity, f.job.id, f.pdf.sha256, true, query);
      expect(request().state).toBe("queued");
      const row = defined(
        f.inspections.claim(f.config.workerId, new Date().toISOString()),
      );
      await processPdfInspection(f.database, f.config, row);
      const { result, image } = pdfInspectionToolResult(request(), "sheet");
      const operation = "get_render_preview_sheet";
      const parsed = rendererMcpToolDefinitions(1)[
        operation
      ].outputSchema.parse({ success: true, operation, result });
      expect(parsed.result).toMatchObject({
        state: "ready",
        sheet: { pages: [2, 1], pixelWidth: 1040, pixelHeight: 520 },
      });
      expect(image).toMatchObject({ type: "image", mimeType: "image/jpeg" });
      expect(f.inspections.forArtifact(f.pdf, query)?.id).toBe(row.id);
      expect(
        f.inspections.forArtifact(f.pdf, { pages: [2, 1] }),
      ).toBeUndefined();
      expect(run).toHaveBeenCalledOnce();
    } finally {
      run.mockRestore();
      await f.close();
    }
  });

  it("reports actual reduced dimensions only for automatic sizing and rejects over-limit requests", async () => {
    const f = await savedPdfFixture();
    const run = vi
      .spyOn(stage, "runRendererStage")
      .mockImplementation(
        async (_db, _config, _job, _input, output, options, timeout) => {
          expect(timeout).toBe(50_000);
          const edge = options.inspectionArguments?.[0];
          if (edge === "768")
            return { exitCode: 124, timedOut: true, stderr: "" };
          const image = Buffer.alloc(
            edge === "512" ? maxInspectionImageBytes + 1 : 4,
          );
          image.writeUInt16BE(0xffd8);
          await writeFile(join(output, "sheet.jpg"), image);
          await writeFile(join(output, "pixels"), "210 210");
          return { exitCode: 0, timedOut: false, stderr: "" };
        },
      );
    try {
      for (const [edge, errorCode] of [
        [undefined, null],
        [384, "PDF_SHEET_OUTPUT_LIMIT"],
        [512, "PDF_SHEET_OUTPUT_LIMIT"],
        [768, "PDF_SHEET_TIMEOUT"],
      ] as const) {
        const request = () =>
          f.renders.pdfInspection(identity, f.job.id, f.pdf.sha256, true, {
            pages: [1],
            longEdgePx: edge,
          });
        expect(request().state).toBe("queued");
        await processPdfInspection(
          f.database,
          f.config,
          defined(
            f.inspections.claim(f.config.workerId, new Date().toISOString()),
          ),
        );
        expect(request()).toMatchObject(
          errorCode
            ? { state: "failed", errorCode, report: null }
            : { state: "ready", report: { pixelWidth: 210, pixelHeight: 210 } },
        );
      }
    } finally {
      run.mockRestore();
      await f.close();
    }
  });
});

describe("saved Job PDF inspection recovery", () => {
  it.each([
    { version: 2, timeout: 12001 },
    { version: 4, timeout: 12002 },
    { version: 8, timeout: 12003 },
  ])(
    "uses the selected stage timeout for inspector $version",
    async ({ version, timeout }) => {
      vi.stubEnv("PDF_INSPECTION_TIMEOUT_MS", "12001");
      vi.stubEnv("PDF_INSPECTION_NAVIGATION_TIMEOUT_MS", "12002");
      vi.stubEnv("PDF_INSPECTION_METADATA_TIMEOUT_MS", "12003");
      const f = await savedPdfFixture().finally(() => vi.unstubAllEnvs());
      try {
        f.renders.pdfInspection(identity, f.job.id, f.pdf.sha256, true);
        const row = defined(
          f.inspections.claim(f.config.workerId, new Date().toISOString()),
        );
        using run = vi
          .spyOn(stage, "runRendererStage")
          .mockResolvedValueOnce({ exitCode: 124, timedOut: true, stderr: "" });
        await processPdfInspection(f.database, f.config, {
          ...row,
          inspector_version: version,
        });
        expect(run.mock.calls[0]?.[6]).toBe(timeout);
        expect(f.inspections.hasRunning()).toBe(false);
      } finally {
        await f.close();
      }
    },
  );

  it.each(["storage shortage", "Worker interruption"])(
    "automatically retries the same saved PDF after %s",
    async (fault) => {
      const f = await savedPdfFixture();
      const { job, pdf, inspections, config, renders } = f;
      const convert = vi.spyOn(stage, "runRendererStage");
      if (realPipelineImage === undefined)
        convert.mockImplementation(
          async (_db, _config, _job, _input, output, options) => {
            expect(options.mode).toBe("inspection");
            await writeFile(join(output, "page-info"), "Pages: 1\n");
            return { exitCode: 0, timedOut: false, stderr: "" };
          },
        );
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        const request = () =>
          renders.pdfInspection(identity, job.id, pdf.sha256, true);
        const claim = (owner: string) =>
          f.database.transaction(() =>
            inspections.claim(owner, new Date().toISOString()),
          );
        expect(request().state).toBe("queued");
        const initial = defined(claim(config.workerId));
        expect(initial).toMatchObject({
          job_id: job.id,
          artifact_id: pdf.id,
          pdf_sha256: pdf.sha256,
        });
        expect(claim("competing-worker")).toBeUndefined();
        if (fault === "storage shortage") {
          config.minFreeStorageBytes = Number.MAX_SAFE_INTEGER;
          await processPdfInspection(f.database, config, initial);
          config.minFreeStorageBytes = 0;
        } else {
          vi.setSystemTime(new Date(defined(initial.lease_until)));
          expect(claim("competing-worker")).toBeUndefined();
          const stopRenderer = docker.dockerStopVerified;
          const stop = vi
            .spyOn(docker, "dockerStopVerified")
            .mockImplementationOnce(async (name) => {
              expect(
                inspections.owns(
                  initial.id,
                  config.workerId,
                  new Date().toISOString(),
                ),
              ).toBe(false);
              expect(
                inspections.finish(initial.id, config.workerId, {
                  json: "{}",
                }),
              ).toBe(false);
              if (realPipelineImage !== undefined) await stopRenderer(name);
            });
          try {
            await recoverPdfInspections(f.database, config);
            expect(stop).toHaveBeenCalledWith(
              docker.rendererContainerName(initial.id, 0, "inspection"),
            );
          } finally {
            if (realPipelineImage !== undefined) stop.mockRestore();
          }
        }
        expect(convert).not.toHaveBeenCalled();
        const queued = defined(inspections.forArtifact(pdf));
        expect(queued).toMatchObject({
          id: initial.id,
          status: "queued",
          retry_count: 1,
          lease_owner: null,
        });
        const retryAt = Date.parse(defined(queued.retry_at));
        vi.setSystemTime(retryAt - 1);
        expect(claim("competing-worker")).toBeUndefined();
        const attempts = await Promise.all([
          Promise.resolve().then(request),
          Promise.resolve().then(request),
        ]);
        expect(attempts).toEqual([attempts[0], attempts[0]]);
        expect(inspections.forArtifact(pdf)?.id).toBe(initial.id);

        vi.setSystemTime(retryAt);
        const next = defined(claim("replacement-worker"));
        expect(next.id).toBe(initial.id);
        expect(claim("competing-worker")).toBeUndefined();
        expect(
          inspections.finish(initial.id, config.workerId, {
            error: "INSUFFICIENT_STORAGE",
          }),
        ).toBe(false);
        await processPdfInspection(
          f.database,
          { ...config, workerId: "replacement-worker" },
          next,
        );
        const ready = renders.pdfInspection(identity, job.id, pdf.sha256);
        expect(ready).toMatchObject({
          state: "ready",
          generation: pdf.storage_generation,
          pdfSha256: pdf.sha256,
          report: { coverage: { totalPages: 1 } },
        });
        expect(request()).toEqual(ready);
        expect(inspections.forArtifact(pdf)?.id).toBe(initial.id);
        expect(
          f.database.artifacts.getDownloadable(job.id, "result.pdf"),
        ).toEqual(pdf);
        expect(claim("competing-worker")).toBeUndefined();
        expect(convert).toHaveBeenCalledOnce();
      } finally {
        vi.useRealTimers();
        convert.mockRestore();
        await f.close();
      }
    },
  );

  it.skipIf(realPipelineImage !== undefined).each([
    {
      name: "exhausted transient retries",
      error: "INSUFFICIENT_STORAGE",
      attempts: 4,
    },
    {
      name: "permanent failure",
      error: "PDF_INSPECTION_FAILED",
      attempts: 1,
    },
    {
      name: "retention before the next retry",
      error: "INSUFFICIENT_STORAGE",
      attempts: 1,
    },
  ])("does not requeue after $name", async ({ name, error, attempts }) => {
    const f = await savedPdfFixture();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const request = () =>
        f.renders.pdfInspection(identity, f.job.id, f.pdf.sha256, true);
      const { expiresAt } = request();
      const id = defined(f.inspections.forArtifact(f.pdf)).id;
      if (name === "retention before the next retry")
        vi.setSystemTime(Date.parse(expiresAt) - 29_999);
      for (let attempt = 0; attempt < attempts; attempt++) {
        const now = new Date().toISOString();
        expect(f.inspections.claim(f.config.workerId, now)).toMatchObject({
          id,
          retry_count: attempt,
        });
        expect(
          f.inspections.finish(id, f.config.workerId, { error }, now),
        ).toBe(true);
        if (attempt + 1 < attempts) {
          const retry = Date.now() + 30_000 * 2 ** attempt;
          expect(f.inspections.get(id)).toMatchObject({
            status: "queued",
            retry_at: new Date(retry).toISOString(),
          });
          vi.setSystemTime(retry);
        }
      }
      expect(request()).toMatchObject({ state: "failed", errorCode: error });
      expect(f.inspections.get(id)).toMatchObject({
        retry_count: attempts - 1,
        retry_at: null,
      });
      expect(
        f.inspections.claim("other", new Date().toISOString()),
      ).toBeUndefined();
      vi.setSystemTime(new Date(expiresAt));
      f.inspections.prune(new Date().toISOString());
      expect(f.inspections.get(id)).toBeUndefined();
      expect(request).toThrow(
        expect.objectContaining({ code: "PDF_UNAVAILABLE" }),
      );
    } finally {
      vi.useRealTimers();
      await f.close();
    }
  });

  it.skipIf(realPipelineImage !== undefined)(
    "returns JOB_NOT_FOUND on a first inspection request by another user",
    async () => {
      const f = await savedPdfFixture();
      try {
        expect(f.database.remoteMcp.principal(outsider.userId)).toBeUndefined();
        expect(() =>
          f.renders.pdfInspection(outsider, f.job.id, f.pdf.sha256, true),
        ).toThrow(expect.objectContaining({ code: "JOB_NOT_FOUND" }));
      } finally {
        await f.close();
      }
    },
  );

  it.skipIf(realPipelineImage !== undefined).each([true, false])(
    "returns JOB_NOT_FOUND without writes on first inspection by another user (request=%s)",
    async (request) => {
      const f = await savedPdfFixture();
      try {
        expect(f.database.remoteMcp.principal(outsider.userId)).toBeUndefined();
        const writes = f.database.raw.prepare("SELECT total_changes()");
        const before = writes.get();
        expect(() =>
          f.renders.pdfInspection(outsider, f.job.id, f.pdf.sha256, request),
        ).toThrow(expect.objectContaining({ code: "JOB_NOT_FOUND" }));
        expect(writes.get()).toEqual(before);
      } finally {
        await f.close();
      }
    },
  );

  it
    .skipIf(realPipelineImage !== undefined)
    .each([undefined, "foreign-render-retry-replay"])(
    "returns JOB_NOT_FOUND without writes on a first render retry by another user (replay key=%s)",
    async (key) => {
      const f = await savedPdfFixture();
      try {
        const actor = { ...outsider, scopes: ["mcp:render"] as const };
        recordOperationRequest(
          f.database,
          { type: "oauth", id: actor.userId },
          operationRequest("remote_mcp.retry_render", key, {
            jobId: f.job.id,
          }),
          f.job.id,
          new Date().toISOString(),
        );
        const writes = f.database.raw.prepare("SELECT total_changes()");
        const before = writes.get();
        expect(f.database.remoteMcp.principal(actor.userId)).toBeUndefined();
        expect(() => f.renders.retryRender(actor, f.job.id, key)).toThrow(
          expect.objectContaining({ code: "JOB_NOT_FOUND" }),
        );
        expect(writes.get()).toEqual(before);
      } finally {
        await f.close();
      }
    },
  );

  it.skipIf(realPipelineImage !== undefined)(
    "enforces ownership and queue quota while allowing an identical queued retry",
    async () => {
      vi.stubEnv("PDF_MAX_PENDING_INSPECTIONS", "32");
      vi.stubEnv("PDF_MAX_PENDING_INSPECTIONS_PER_USER", "8");
      const f = await savedPdfFixture().finally(() => vi.unstubAllEnvs());
      try {
        const request = () =>
          f.renders.pdfInspection(identity, f.job.id, f.pdf.sha256, true);
        expect(() => f.renders.job(outsider, f.job.id)).toThrow(
          expect.objectContaining({ code: "JOB_NOT_FOUND" }),
        );
        expect(f.database.remoteMcp.principal(outsider.userId)).toBeDefined();
        expect(() =>
          f.renders.pdfInspection(outsider, f.job.id, f.pdf.sha256, true),
        ).toThrow(expect.objectContaining({ code: "JOB_NOT_FOUND" }));
        expect(f.inspections.forArtifact(f.pdf)).toBeUndefined();
        const first = request();
        const claimed = defined(
          f.inspections.claim(f.config.workerId, new Date().toISOString()),
        );
        expect(
          f.inspections.finish(claimed.id, f.config.workerId, {
            error: "INSUFFICIENT_STORAGE",
          }),
        ).toBe(true);
        const crop = (index: number) => ({
          page: 1,
          x: index / 20,
          y: 0,
          width: 0.2,
          height: 0.2,
        });
        for (let index = 0; index < 7; index++)
          expect(
            f.renders.pdfInspection(
              identity,
              f.job.id,
              f.pdf.sha256,
              true,
              crop(index),
            ).state,
          ).toBe("queued");
        expect(() =>
          f.renders.pdfInspection(
            identity,
            f.job.id,
            f.pdf.sha256,
            true,
            crop(7),
          ),
        ).toThrow(expect.objectContaining({ code: "PDF_INSPECTION_BUSY" }));
        expect(request()).toEqual(first);
        expect(f.inspections.forArtifact(f.pdf)?.id).toBe(claimed.id);
      } finally {
        await f.close();
      }
    },
  );
});
