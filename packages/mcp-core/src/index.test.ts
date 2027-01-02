import { previewResolutionLimits } from "@latex-renderer/contracts";
import {
  AppError,
  normalizeConnectionFailure,
  RENDERER_CONNECTION_FAILED_MESSAGE,
} from "@latex-renderer/shared";
import {
  mkdtemp,
  mkdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MCP_TOOL_NAMES,
  assertValidMcpOutput,
  mcpFailure,
  renderProjectOutputSchema,
  resolveAllowedMcpPath,
  validateRenderTimeout,
  renderProjectInputSchema,
  createRenderJobInputSchema,
  downloadArtifactsInputSchema,
  createMcpOperations,
} from "./index.js";
import { RendererClient } from "@latex-renderer/api-client";
import type { JobResponse } from "@latex-renderer/contracts";

const temporaryRoots: string[] = [];

async function pathFixture(aliased: boolean): Promise<string> {
  const base = await mkdtemp(join(tmpdir(), "mcp-path-test-"));
  temporaryRoots.push(base);
  if (!aliased) return base;
  const actual = join(base, "real"),
    alias = join(base, "alias");
  await mkdir(actual);
  // Exercise canonicalization on Linux too, not only macOS /var aliases or
  // Windows 8.3 temporary-directory names. Junctions need no Windows privilege.
  await symlink(actual, alias, "junction");
  return alias;
}

afterEach(async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("MCP core", () => {
  it.each(["cancellation", "timeout"])(
    "stops a project list request on %s",
    async (cause) => {
      const controller = new AbortController();
      const cancelled = new Error("Cancelled");
      const operations = createMcpOperations({
        clientFactory: () =>
          Promise.resolve(
            new RendererClient("https://renderer.invalid", "fixture-key"),
          ),
      });
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        vi.stubGlobal("fetch", (_url: URL, init?: RequestInit) => {
          if (cause === "cancellation") controller.abort(cancelled);
          else vi.advanceTimersByTime(30 * 60_000);
          init?.signal?.throwIfAborted();
          return Promise.resolve(
            Response.json({ items: [], hasMore: false, nextCursor: null }),
          );
        });
        const request = operations.listProjects({}, controller.signal);
        if (cause === "cancellation")
          await expect(request).rejects.toBe(cancelled);
        else
          await expect(request).rejects.toMatchObject({
            code: "CLIENT_OPERATION_TIMEOUT",
          });
      } finally {
        vi.unstubAllGlobals();
        vi.useRealTimers();
      }
    },
  );

  it.each([
    { count: undefined, generated: 0 },
    { count: 0, generated: 0 },
    { count: 1, generated: 0 },
    { count: 12, generated: 1 },
    { count: 12, generated: 12 },
  ])(
    "keeps total preview pages distinct from generated artifacts ($count/$generated)",
    async ({ count, generated }) => {
      const id = `job_${"a".repeat(32)}`;
      const job: JobResponse = {
        id,
        status: "succeeded",
        observedAt: "2026-10-22T00:00:06Z",
        sourceSize: 1,
        sourceSha256: "b".repeat(64),
        createdAt: "2026-10-22T00:00:00Z",
        updatedAt: "2026-10-22T00:00:00Z",
        errorCode: null,
        errorMessage: null,
        retentionExpiresAt: null,
        retention: {
          state: "none",
          deadline: null,
          origin: "project",
          reasons: ["final", "hold"],
        },
        artifacts: [],
        previews: Array.from({ length: generated }, (_, i) => ({
          type: "preview",
          relativePath: `previews/page-${i + 1}.png`,
          size: 1,
          sha256: "c".repeat(64),
          createdAt: "2026-10-22T00:00:00Z",
          downloadUrl: `/api/v1/jobs/${id}/previews/page-${i + 1}.png`,
        })),
        previewLimits: { ...previewResolutionLimits, maxVariantsPerJob: 15 },
        ...(count === undefined ? {} : { previewPageCount: count }),
        ...(count === 1 && {
          previewRecovery: {
            page: 1,
            state: "missing",
            errorCode: null,
            retryable: true,
            retryUrl: `/api/v1/jobs/${id}/previews/page-1.png`,
          },
        }),
      };
      class FixtureClient extends RendererClient {
        override renewJobTicket() {
          return Promise.resolve({
            jobTicket: "fixture-ticket",
            expiresAt: "2099-01-01T00:00:00Z",
          });
        }
        override job() {
          return Promise.resolve(job);
        }
      }
      const operations = createMcpOperations({
        clientFactory: () =>
          Promise.resolve(
            new FixtureClient("https://renderer.invalid", "fixture-key"),
          ),
      });
      const output = await operations.getRenderStatus(id);
      const fullJob = output.result?.job;
      if (!fullJob || "compact" in fullJob)
        throw new Error("Expected full status");
      expect(fullJob.observedAt).toBe(job.observedAt);
      expect(fullJob.previewPageCount).toBe(count);
      expect(fullJob.retention).toEqual(job.retention);
      expect(fullJob.previewLimits).toEqual(job.previewLimits);
      expect(fullJob.previews).toHaveLength(generated);
      expect(fullJob.previewRecovery).toEqual(
        count === 1
          ? {
              page: 1,
              state: "missing",
              errorCode: null,
              retryable: true,
              retryTool: "download_render_artifacts",
            }
          : undefined,
      );
      expect(assertValidMcpOutput(output)).toEqual(output);
      const short = await operations.getRenderStatus(id, undefined, {
        compact: true,
        waitSeconds: 10,
      });
      expect(assertValidMcpOutput(short)).toMatchObject({
        result: {
          job: {
            compact: true,
            observedAt: job.observedAt,
            pageCount: count ?? null,
            artifactsOmitted: generated > 0,
            artifactCounts: generated ? { preview: generated } : {},
          },
        },
      });
      expect(short.result?.job).not.toHaveProperty("previews");
      expect(short.result).not.toHaveProperty("nextCheckSeconds");
    },
  );
  it.each([true, false])(
    "reads the status before the deadline of a synchronous call during a resource wait (finished=%s)",
    async (finished) => {
      const id = `job_${"a".repeat(32)}`,
        root = await pathFixture(false);
      const waiting: JobResponse = {
        id,
        status: "queued",
        sourceSize: 1,
        sourceSha256: "b".repeat(64),
        createdAt: "2026-12-24T00:00:00Z",
        updatedAt: "2026-12-24T00:00:00Z",
        errorCode: "HOST_RESOURCE_WAIT",
        errorMessage: "Waiting for host resources",
        retentionExpiresAt: null,
        artifacts: [],
        previews: [],
      };
      const reads: number[] = [];
      let observed!: () => void;
      const firstRead = new Promise<void>((resolve) => {
        observed = resolve;
      });
      class FixtureClient extends RendererClient {
        override renewJobTicket() {
          return Promise.resolve({
            jobTicket: "fixture-ticket",
            expiresAt: "2099-01-01T00:00:00Z",
          });
        }
        override job() {
          reads.push(performance.now());
          observed();
          return Promise.resolve(
            finished && reads.length > 1
              ? {
                  ...waiting,
                  status: "failed" as const,
                  errorCode: "LATEX_FAILED",
                }
              : waiting,
          );
        }
      }
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "performance"],
      });
      try {
        const started = performance.now();
        // The shortest resource interval is 3 seconds.
        const result = createMcpOperations({
          allowedRoots: [root],
          renderTimeoutMs: 2_500,
          clientFactory: () =>
            Promise.resolve(
              new FixtureClient("https://renderer.invalid", "fixture-key"),
            ),
        })
          .downloadRenderArtifacts(id, join(root, "out"))
          .catch((error: unknown) => error);
        await firstRead;
        await vi.advanceTimersByTimeAsync(1_500);
        expect(reads.map((time) => time - started)).toEqual([0, 1_500]);
        if (finished)
          expect(await result).toMatchObject({
            result: { job: { id, status: "failed" } },
          });
        else {
          await vi.advanceTimersByTimeAsync(1_000);
          expect(await result).toMatchObject({
            code: "CLIENT_OPERATION_TIMEOUT",
          });
          expect(reads).toHaveLength(2);
        }
      } finally {
        vi.useRealTimers();
      }
    },
  );
  it("accepts explicit PDF/SVG and bounded preview pages without weakening strict tool arguments", () => {
    const source = {
      sourceId: `source_${"a".repeat(32)}`,
      outputs: ["pdf", "svg"],
    };
    expect(createRenderJobInputSchema.parse(source).outputs).toEqual([
      "pdf",
      "svg",
    ]);
    expect(
      renderProjectInputSchema.parse({
        directory: ".",
        outputs: ["pdf", "svg"],
      }).outputs,
    ).toEqual(["pdf", "svg"]);
    expect(renderProjectInputSchema.parse({ directory: "." }).outputs).toEqual([
      "pdf",
    ]);
    expect(
      renderProjectInputSchema.safeParse({ directory: ".", outputs: ["png"] })
        .success,
    ).toBe(false);
    expect(
      renderProjectInputSchema.safeParse({ directory: ".", unexpected: true })
        .success,
    ).toBe(false);
    expect(
      downloadArtifactsInputSchema.parse({
        jobId: `job_${"a".repeat(32)}`,
        previewPages: [2, 5],
      }).previewPages,
    ).toEqual([2, 5]);
    expect(
      downloadArtifactsInputSchema.safeParse({
        jobId: `job_${"a".repeat(32)}`,
        previewPages: [101],
      }).success,
    ).toBe(false);
  });
  it("keeps bundle downloads separate from page and PNG size requests", () => {
    const jobId = `job_${"a".repeat(32)}`;
    const bundle = { jobId, bundle: true };
    expect(downloadArtifactsInputSchema.parse(bundle)).toEqual({
      ...bundle,
      outputDirectory: ".render",
    });
    for (const preview of [
      { previewPages: [] },
      { previewPages: [2] },
      { dpi: 150 },
      { longEdgePx: 720 },
      { widthPx: 640 },
      { heightPx: 480 },
    ]) {
      expect(
        downloadArtifactsInputSchema.safeParse({ ...bundle, ...preview })
          .success,
      ).toBe(false);
      const individual = { jobId, previewPages: [2], ...preview };
      expect(downloadArtifactsInputSchema.parse(individual)).toMatchObject(
        individual,
      );
    }
  });
  it("exposes Source and entrypoint tools alongside stable job tools", () => {
    expect(MCP_TOOL_NAMES).toEqual([
      "upload_source",
      "create_render_job",
      "render_project",
      "get_render_status",
      "download_render_artifacts",
      "download_source",
      "get_project_revision_downloads",
      "cancel_render",
      "delete_render",
      "list_projects",
      "get_project",
      "get_project_revision_jobs",
      "create_project",
      "rename_project",
      "delete_project",
      "attach_project_revision",
      "render_project_revision",
    ]);
  });

  it("uses an object-root structured output schema", () => {
    expect(
      renderProjectOutputSchema.safeParse({
        success: false,
        operation: "render_project",
        error: { code: "TEST", message: "failed", status: 500 },
      }).success,
    ).toBe(true);
  });

  it("does not infer a preview hold from an older server's message or details", () => {
    const failure = mcpFailure(
      "download_render_artifacts",
      new AppError(
        "PREVIEW_PENDING",
        "private-host is busy, availableMiB=456",
        503,
        { host: "private-host" },
      ),
    );
    expect(assertValidMcpOutput(failure)).toEqual({
      success: false,
      operation: "download_render_artifacts",
      error: {
        code: "PREVIEW_PENDING",
        message: "Preview is not ready; retry shortly",
        status: 503,
      },
    });
  });

  it("keeps preview recovery when unrelated permission fields are present", () => {
    const error = new AppError("PREVIEW_FAILED", "Preview failed", 500, {
      previewErrorCode: "PREVIEW_TIMEOUT",
      retryable: true,
      missingScopes: ["render:create"],
      alternative: { surface: "api_key" },
      purpose: "preview",
      extra: "private-host",
    });
    expect(mcpFailure("download_render_artifacts", error).error).toEqual({
      code: "PREVIEW_FAILED",
      status: 500,
      message: "Preview failed",
      previewErrorCode: "PREVIEW_TIMEOUT",
      retryable: true,
    });
  });

  it("redacts credentials from structured failures", () => {
    const secret = `lrk_${"a".repeat(32)}_${"B".repeat(43)}`;
    const result = mcpFailure(
      "get_render_status",
      new AppError("FAILED", `upstream included ${secret}`, 502),
    );
    expect(result.error.message).toBe("upstream included [redacted]");
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(assertValidMcpOutput(result)).toEqual(result);
  });

  it("reports a renderer connection failure with its stable code", () => {
    const failure = normalizeConnectionFailure(
      new TypeError("fetch failed", {
        cause: Object.assign(new Error("connect failed"), {
          code: "ECONNREFUSED",
        }),
      }),
    );
    const result = mcpFailure("get_render_status", failure);
    expect(result.error).toMatchObject({
      code: "RENDERER_CONNECTION_FAILED",
      status: 503,
    });
    expect(result.error.message).toBe(
      `${RENDERER_CONNECTION_FAILED_MESSAGE} Cause: ECONNREFUSED.`,
    );
    expect(assertValidMcpOutput(result)).toEqual(result);
  });

  it("does not append private connection details as a cause code", () => {
    const result = mcpFailure(
      "get_render_status",
      new AppError("RENDERER_CONNECTION_FAILED", "Connection failed", 503, {
        cause: "ECONNREFUSED at private-host",
      }),
    );
    expect(result.error.message).toBe("Connection failed");
  });

  it("requires a bounded positive render timeout", () => {
    expect(validateRenderTimeout(1_000)).toBe(1_000);
    expect(() => validateRenderTimeout(0)).toThrow(
      "MCP render timeout must be a positive integer",
    );
    expect(validateRenderTimeout(2_147_483_647)).toBe(2_147_483_647);
    for (const value of [2_147_483_648, Number.MAX_SAFE_INTEGER, 1.5, -1])
      expect(() => validateRenderTimeout(value)).toThrow(
        expect.objectContaining({ code: "INVALID_MCP_TIMEOUT" }),
      );
    expect(() =>
      createMcpOperations({ renderTimeoutMs: 2_147_483_648 }),
    ).toThrow(expect.objectContaining({ code: "INVALID_MCP_TIMEOUT" }));
  });

  it.each([false, true])(
    "keeps MCP read and write paths inside real allowed roots (alias: %s)",
    async (aliased) => {
      const base = await pathFixture(aliased);
      const allowed = join(base, "allowed"),
        outside = join(base, "outside");
      await mkdir(allowed);
      await mkdir(outside);
      await writeFile(join(allowed, "main.tex"), "test");
      await symlink(outside, join(allowed, "escape"), "junction");
      const canonicalAllowed = await realpath(allowed);
      const roots = [canonicalAllowed];

      await expect(
        resolveAllowedMcpPath(join(allowed, "main.tex"), roots, true),
      ).resolves.toBe(join(canonicalAllowed, "main.tex"));
      await expect(
        resolveAllowedMcpPath(
          join(allowed, ".render", "result.pdf"),
          roots,
          false,
        ),
      ).resolves.toBe(join(canonicalAllowed, ".render", "result.pdf"));
      await expect(
        resolveAllowedMcpPath(join(outside, "secret.tex"), roots, false),
      ).rejects.toMatchObject({ code: "OUTSIDE_ALLOWED_ROOT" });
      await expect(
        resolveAllowedMcpPath(
          join(allowed, "escape", "secret.tex"),
          roots,
          false,
        ),
      ).rejects.toMatchObject({ code: "OUTSIDE_ALLOWED_ROOT" });
    },
  );

  it.each([false, true])(
    "blocks only the missing allowed folder until it appears (alias: %s)",
    async (aliased) => {
      const base = await pathFixture(aliased);
      const present = join(base, "present"),
        later = join(base, "later"),
        outside = join(base, "outside");
      await mkdir(present);
      await mkdir(outside);
      const reached = new Error("Renderer request reached");
      const operations = createMcpOperations({
        allowedRoots: [present, later],
        clientFactory: () => Promise.reject(reached),
      });
      const settle = (call: Promise<unknown>) =>
        call.catch((error: unknown) => error);
      const calls = (root: string) =>
        Promise.all(
          [
            operations.uploadSource(root),
            operations.downloadRenderArtifacts(
              `job_${"a".repeat(32)}`,
              join(root, "out"),
            ),
            operations.downloadSource({
              sourceId: `source_${"a".repeat(32)}`,
              outputDirectory: join(root, "source"),
            }),
          ].map(settle),
        );
      const missing = expect.objectContaining({
        code: "ALLOWED_ROOT_UNAVAILABLE",
        details: { allowedRoot: later },
      }) as unknown;
      const denied = expect.objectContaining({
        code: "OUTSIDE_ALLOWED_ROOT",
      }) as unknown;

      expect(await calls(later)).toEqual([missing, missing, missing]);
      expect(await calls(present)).toEqual([reached, reached, reached]);
      expect(await calls(outside)).toEqual([denied, denied, denied]);

      await mkdir(later);
      await symlink(outside, join(later, "escape"), "junction");
      expect(await calls(later)).toEqual([reached, reached, reached]);
      expect((await calls(join(later, "escape"))).slice(0, 2)).toEqual([
        denied,
        denied,
      ]);
      expect(await calls(outside)).toEqual([denied, denied, denied]);
    },
  );

  it.each([false, true])(
    "accepts dot-heavy path components but rejects real parent traversal (alias: %s)",
    async (aliased) => {
      const base = await pathFixture(aliased);
      const allowed = join(base, "allowed"),
        root = join(allowed, "..draft");
      await mkdir(root, { recursive: true });
      const input = join(root, "chapter..v2.tex");
      await writeFile(input, "test");
      const canonicalAllowed = await realpath(allowed);
      const roots = [canonicalAllowed];
      await expect(resolveAllowedMcpPath(input, roots, true)).resolves.toBe(
        await realpath(input),
      );
      const output = join(allowed, "..output", "result.pdf");
      await expect(resolveAllowedMcpPath(output, roots, false)).resolves.toBe(
        join(canonicalAllowed, "..output", "result.pdf"),
      );
      await expect(
        resolveAllowedMcpPath(join(allowed, "..", "escape.tex"), roots, false),
      ).rejects.toMatchObject({ code: "OUTSIDE_ALLOWED_ROOT" });
    },
  );
});
