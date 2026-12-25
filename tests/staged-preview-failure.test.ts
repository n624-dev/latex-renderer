import { createHash, randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  parseJobStatus,
} from "../apps/admin-web/src/browser/render/job-status.js";
import * as stage from "../apps/renderer-worker/src/renderer-stage.js";
import { rendererMcpToolDefinitions } from "../packages/contracts/src/renderer-mcp-definitions.js";
import { createLatexRendererMcpServer } from "../apps/mcp-server/src/server.js";
import { createMcpOperations } from "../packages/mcp-core/src/index.js";
import { defined } from "./helpers/assert-defined.js";
import { connectLocalMcp } from "./helpers/local-mcp.js";
import {
  pipelineDocument,
  realPipelineImage,
  sourcePipelineFixture,
} from "./helpers/source-pipeline.js";

const identity = {
  userId: "pipeline_user",
  scopes: ["mcp:render", "mcp:read"] as const,
};
const diagnostic =
  "renderer: initial PNG preview unavailable; this page can be requested again";

async function createStagedJob(
  f: Awaited<ReturnType<typeof sourcePipelineFixture>>,
) {
  const source = await f.renders.createSource(identity, [
    { path: "main.tex", text: pipelineDocument() },
  ]);
  return f.client.createSourceJob(source.id, "main.tex", randomUUID(), [
    "pdf",
    "svg",
  ]);
}

it(
  "serves the staged PDF and its diagnostic after eager PNG failure, then retries page 1 without replacing the PDF",
  async () => {
    const f = await sourcePipelineFixture();
    const render = stage.runRendererStage;
    const real = realPipelineImage !== undefined;
    const failureCode = real
      ? "INSUFFICIENT_STORAGE"
      : "PREVIEW_CONVERSION_FAILED";
    let failPreview = true;
    const boundary = vi
      .spyOn(stage, "runRendererStage")
      .mockImplementation(async (...args) => {
        const [, , , , output, options] = args;
        // A monitored container writes straight into the staging directory, so
        // the real Runtime and Poppler can run with a blocked PNG destination.
        // Other modes write to the container's own output and publish it here
        // afterwards; those reproduce the eager PNG failure after the compile.
        if (real && f.config.outputMonitored) {
          if (options.mode === "pdf") {
            await mkdir(join(output, "previews/page-1.png"), {
              recursive: true,
            });
          }
          return render(...args);
        }
        if (!real && options.mode === "preview" && failPreview) {
          failPreview = false;
          return { exitCode: 82, timedOut: true, stderr: "" };
        }
        const result = await render(...args);
        if (options.mode === "pdf") {
          // The shell timeout fixture checks this output contract independently.
          await rm(join(output, "previews/page-1.png"), { force: true });
          await appendFile(join(output, "compile.log"), `${diagnostic}\n`);
          await writeFile(
            join(output, ".preview-info.json"),
            JSON.stringify({
              schemaVersion: 2,
              pages: 1,
              dpi: 150,
              firstPage: "on-demand",
            }),
          );
        }
        return result;
      });
    try {
      const { id: jobId } = await f.renders.createRender(identity, {
        inlineSource: pipelineDocument(1, String.raw`Equation: \(a^2+b^2=c^2\).`),
        outputs: ["pdf", "svg"],
      });
      const row = defined(f.database.jobs.get(jobId));
      const jobTicket = await f.tickets.issueJob(
        {
          jobId,
          userId: row.user_id,
          serviceAccountId: row.service_account_id,
          apiKeyId: row.api_key_id,
          userSecurityVersion: 1,
          serviceAccountSecurityVersion: 1,
        },
        "oauth:mcp",
      );
      await f.runNext();
      const status = await f.client.job(jobId, jobTicket);
      const retryUrl = `/api/v1/jobs/${jobId}/previews/page-1.png`;
      expect(status).toMatchObject({
        status: "succeeded",
        previewPageCount: 1,
        previews: [],
        previewRecovery: {
          page: 1,
          state: "missing",
          errorCode: null,
          retryable: true,
          retryUrl,
        },
        stages: { pdf: { status: "succeeded" }, svg: { status: "succeeded" } },
      });
      expect(parseJobStatus(status, jobId).previewRecovery).toEqual(
        status.previewRecovery,
      );
      const pdf = defined(
        status.artifacts.find(
          ({ relativePath }) => relativePath === "result.pdf",
        ),
      );
      const compileLog = defined(
        status.artifacts.find(
          ({ relativePath }) => relativePath === "compile.log",
        ),
      );
      const pdfPath = join(f.root, "download.pdf"),
        logPath = join(f.root, "download.log");
      await f.client.download(
        f.client.artifactUrl(jobId, pdf.relativePath),
        jobTicket,
        pdfPath,
        pdf,
      );
      await f.client.download(
        f.client.artifactUrl(jobId, compileLog.relativePath),
        jobTicket,
        logPath,
        compileLog,
      );
      expect(
        createHash("sha256")
          .update(await readFile(pdfPath))
          .digest("hex"),
      ).toBe(pdf.sha256);
      expect(await readFile(logPath, "utf8")).toContain(diagnostic);
      const generation = defined(
        f.database.artifacts.getDownloadable(jobId, "result.pdf"),
      );

      const url = new URL(
        defined(status.previewRecovery?.retryUrl),
        f.client.previewUrl(jobId, "page-1.png"),
      );
      await expect(f.outsider.renewJobTicket(jobId)).rejects.toMatchObject({
        code: "JOB_NOT_FOUND",
      });
      expect(f.database.previews.get(jobId, 1)).toBeUndefined();
      const minFreeStorage = defined(f.config.minFreeStorageBytes);
      if (real) f.config.minFreeStorageBytes = Number.MAX_SAFE_INTEGER;
      const first = await f
        .withPreviewWorker(() =>
          fetch(url, { headers: { Authorization: `Bearer ${jobTicket}` } }),
        )
        .finally(() => {
          f.config.minFreeStorageBytes = minFreeStorage;
        });
      expect(first.status).toBe(409);
      expect(await first.json()).toMatchObject({
        error: {
          code: "PREVIEW_FAILED",
          previewErrorCode: failureCode,
          retryable: true,
        },
      });
      expect(f.database.previews.get(jobId, 1)).toMatchObject({
        status: "failed",
        attempt: 1,
      });
      expect(Number(first.headers.get("Retry-After"))).toBeGreaterThan(0);
      const localServer = createLatexRendererMcpServer(
        createMcpOperations({
          allowedRoots: [f.root],
          clientFactory: () => Promise.resolve(f.client),
        }),
        "test",
      );
      const local = await connectLocalMcp(localServer);
      // The API key of this fixture does not own the Remote MCP Job.
      const renewal = vi.spyOn(f.client, "renewJobTicket").mockResolvedValue({
        jobTicket,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      });
      try {
        const reply = (await local("tools/call", {
          name: "download_render_artifacts",
          arguments: {
            jobId,
            outputDirectory: join(f.root, "local-output"),
            previewPages: [1],
          },
        })) as {
          content: { text: string }[];
          structuredContent: { error: { retryAfterSeconds: number } };
        };
        expect(reply.structuredContent).toMatchObject({
          success: false,
          error: {
            code: "PREVIEW_FAILED",
            previewErrorCode: failureCode,
            retryable: true,
          },
        });
        const { retryAfterSeconds } = reply.structuredContent.error;
        expect(retryAfterSeconds).toBeGreaterThan(0);
        expect(retryAfterSeconds).toBeLessThanOrEqual(60);
        expect(reply.content[0]?.text).toContain(
          `Preview failure: ${failureCode}. The PDF is not affected. Retryable: true. Retry after seconds: ${retryAfterSeconds}.`,
        );
      } finally {
        renewal.mockRestore();
        await localServer.close();
      }
      const failedPreview = await f.client.job(jobId, jobTicket);
      expect(failedPreview).toMatchObject({
        status: "succeeded",
        errorCode: null,
        previewRecovery: {
          page: 1,
          state: "failed",
          errorCode: failureCode,
          retryable: true,
          retryUrl,
        },
      });
      const mcp = rendererMcpToolDefinitions(
        1_000_000,
      ).get_render_status.outputSchema.parse({
        operation: "get_render_status",
        success: true,
        result: { job: f.renders.job(identity, jobId) },
      });
      expect(mcp).toMatchObject({
        result: {
          job: {
            status: "succeeded",
            previewRecovery: {
              page: 1,
              state: "failed",
              errorCode: failureCode,
              retryable: true,
              retryTool: "get_render_preview",
            },
          },
        },
      });
      f.database.raw
        .prepare(
          "UPDATE job_preview_requests SET updated_at=? WHERE job_id=? AND page=1",
        )
        .run(new Date(Date.now() - 60_000).toISOString(), jobId);
      await f.withPreviewWorker(() =>
        f.client.preparePreview(jobId, 1, jobTicket),
      );
      const recovered = await f.client.job(jobId, jobTicket);
      expect(recovered.previewRecovery).toBeUndefined();
      expect(
        recovered.previews.map(({ relativePath }) => relativePath),
      ).toEqual(["previews/page-1.png"]);
      const png = defined(recovered.previews[0]);
      const pngPath = join(f.root, "download.png");
      await f.client.download(
        f.client.previewUrl(jobId, "page-1.png"),
        jobTicket,
        pngPath,
        png,
      );
      expect((await readFile(pngPath)).subarray(0, 8).toString("hex")).toBe(
        "89504e470d0a1a0a",
      );
      expect(f.database.previews.get(jobId, 1)).toMatchObject({
        status: "succeeded",
        attempt: 2,
      });
      expect(recovered.stages?.pdf).toEqual(status.stages?.pdf);
      expect(recovered.retentionExpiresAt).toBe(status.retentionExpiresAt);
      expect(f.database.artifacts.getDownloadable(jobId, "result.pdf")).toEqual(
        generation,
      );

      f.database.raw
        .prepare(
          "UPDATE job_output_stages SET pdf_completed_at=? WHERE job_id=?",
        )
        .run("2000-01-01T00:00:00.000Z", jobId);
      const expired = await fetch(url, {
        headers: { Authorization: `Bearer ${jobTicket}` },
      });
      expect(expired.status).toBe(410);
      expect(expired.headers.get("Retry-After")).toBeNull();
      await expect(expired.json()).resolves.toMatchObject({
        error: { code: "PREVIEW_EXPIRED", retryable: false },
      });
    } finally {
      boundary.mockRestore();
      await f.close();
    }
  },
);

it.skipIf(realPipelineImage !== undefined)(
  "rejects an invalid staged PDF and never makes it downloadable",
  async () => {
    const f = await sourcePipelineFixture();
    const render = stage.runRendererStage;
    const boundary = vi
      .spyOn(stage, "runRendererStage")
      .mockImplementation(async (...args) => {
        const result = await render(...args);
        const [, , , , output, options] = args;
        if (options.mode === "pdf")
          await writeFile(join(output, "result.pdf"), "invalid PDF header");
        return result;
      });
    try {
      const { jobId, jobTicket } = await createStagedJob(f);
      await f.runNext();
      const status = await f.client.job(jobId, jobTicket);
      expect(status.status).toBe("failed");
      expect(status.previewRecovery).toBeUndefined();
      expect(status.stages?.pdf.status).not.toBe("succeeded");
      expect(
        status.artifacts.some(
          ({ relativePath }) => relativePath === "result.pdf",
        ),
      ).toBe(false);
      expect(status.previews).toEqual([]);
      const response = await fetch(f.client.artifactUrl(jobId, "result.pdf"), {
        headers: { Authorization: `Bearer ${jobTicket}` },
      });
      expect(response.status).toBe(404);
      await response.arrayBuffer();
    } finally {
      boundary.mockRestore();
      await f.close();
    }
  },
);
