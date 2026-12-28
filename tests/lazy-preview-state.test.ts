import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  artifactStoragePath,
  previewAdmissionPublisher,
  waitForPreview,
} from "@latex-renderer/database";
import type { AppError } from "@latex-renderer/shared";
import {
  sourcePipelineFixture,
  pipelineDocument,
} from "./helpers/source-pipeline.js";
import { previewMetadata } from "../apps/renderer-worker/src/preview-metadata.js";

async function fixture(lazy = true) {
  const f = await sourcePipelineFixture();
  try {
    const job = await f.renders.createRender(
      { userId: "pipeline_user", scopes: ["mcp:render", "mcp:read"] },
      { inlineSource: pipelineDocument(3) },
    );
    await f.runNext();
    const artifacts = f.database.artifacts.listDownloadable(job.id),
      pdf = artifacts.find((a) => a.type === "pdf");
    if (!pdf) throw new Error("Missing fixture PDF");
    if (lazy) {
      for (const artifact of artifacts.filter(
        (a) =>
          a.type === "preview" && a.relative_path !== "previews/page-1.png",
      )) {
        f.database.raw
          .prepare("DELETE FROM artifacts WHERE id=?")
          .run(artifact.id);
        await rm(artifactStoragePath(f.storage, artifact));
      }
      f.database.previews.register({
        job_id: job.id,
        pdf_artifact_id: pdf.id,
        pdf_sha256: pdf.sha256,
        page_count: 3,
        runtime_image: f.config.image,
        created_at: new Date().toISOString(),
      });
    }
    return { ...f, job, pdf };
  } catch (error) {
    await f.close();
    throw error;
  }
}
describe("lazy preview durable state (conversion boundary is deterministic, not TeX)", () => {
  it("deduplicates a page request and fences another Worker", async () => {
    const f = await fixture();
    try {
      const now = new Date().toISOString();
      for (let n = 0; n < 2; n++)
        f.database.transaction(() =>
          f.database.previews.request(f.job.id, 2, now),
        );
      const claimed = f.database.transaction(() =>
        f.database.previews.claim("worker", now),
      );
      if (!claimed) throw new Error("Missing preview claim");
      expect(claimed.attempt).toBe(1);
      expect(f.database.previews.claim("other", now)).toBeUndefined();
      expect(f.database.previews.finish(claimed, "other", now, "FAILED")).toBe(
        false,
      );
      expect(f.database.previews.finish(claimed, "worker", now, "FAILED")).toBe(
        true,
      );
      expect(f.database.jobs.get(f.job.id)?.status).toBe("succeeded");
      expect(
        f.database.artifacts.getDownloadable(f.job.id, "result.pdf")?.sha256,
      ).toBe(f.pdf.sha256);
    } finally {
      await f.close();
    }
  });
  it.each(["INSUFFICIENT_STORAGE", "USER_STORAGE_QUOTA_EXCEEDED"])(
    "reports %s during the wait and on a later request",
    async (previewErrorCode) => {
      const f = await fixture();
      try {
        const pending = waitForPreview(
          f.database,
          f.job.id,
          2,
          {},
          { timeoutMs: 500 },
        );
        const now = new Date().toISOString();
        const claim = f.database.previews.claim("worker", now);
        if (!claim) throw new Error("Missing preview claim");
        expect(
          f.database.previews.finish(claim, "worker", now, previewErrorCode),
        ).toBe(true);
        const failure = {
          code: "PREVIEW_FAILED",
          message:
            "Preview could not be generated because storage is insufficient. The original PDF is still available.",
          status: 409,
          details: { previewErrorCode, retryable: true },
        };
        await expect(pending).rejects.toMatchObject(failure);
        const { details } = (await pending.catch(
          (error: unknown) => error,
        )) as AppError;
        // The page can be requested again only after its delay has passed.
        const { retryAfterSeconds, ...publicDetails } = details ?? {};
        expect(publicDetails).toEqual(failure.details);
        expect(retryAfterSeconds).toBeGreaterThan(0);
        expect(retryAfterSeconds).toBeLessThanOrEqual(60);
        for (const [attempt, elapsed, expected] of [
          [1, 45_000, { retryable: true, retryAfterSeconds: 15 }],
          [3, 45_000, { retryable: false }],
        ] as const) {
          f.database.raw
            .prepare(
              "UPDATE job_preview_requests SET attempt=?, updated_at=? WHERE job_id=?",
            )
            .run(attempt, now, f.job.id);
          const at = new Date(Date.parse(now) + elapsed).toISOString();
          expect(() => f.database.previews.request(f.job.id, 2, at)).toThrow(
            expect.objectContaining({
              details: { previewErrorCode, ...expected },
            }),
          );
        }
        f.database.raw
          .prepare("UPDATE job_preview_requests SET attempt=1 WHERE job_id=?")
          .run(f.job.id);
        await expect(
          waitForPreview(f.database, f.job.id, 2),
        ).rejects.toMatchObject(failure);
        expect(
          f.database.artifacts.getDownloadable(f.job.id, "result.pdf")?.sha256,
        ).toBe(f.pdf.sha256);
      } finally {
        await f.close();
      }
    },
  );

  it.each([0, 4, 101, 1.5, NaN])(
    "rejects an invalid page %s before queueing",
    async (page) => {
      const f = await fixture();
      try {
        await expect(
          waitForPreview(f.database, f.job.id, page, {}, { timeoutMs: 1 }),
        ).rejects.toMatchObject({ status: 404 });
        expect(
          f.database.previews.claim("worker", new Date().toISOString()),
        ).toBeUndefined();
      } finally {
        await f.close();
      }
    },
  );
  it("only attributes a queued preview to a current preview admission hold", async () => {
    const f = await fixture();
    try {
      const db = f.database;
      const publish = previewAdmissionPublisher(db);
      const pending = "Preview is not ready; retry shortly";
      const busy = "The rendering service is busy. New work is waiting.";
      db.settings.upsert(
        "worker_admission",
        { state: "memory_low", availableMiB: 1234 },
        "system",
        new Date().toISOString(),
      );
      db.previews.request(f.job.id, 2, new Date().toISOString());
      const check = async (message: string) => {
        await expect(
          waitForPreview(db, f.job.id, 2, {}, { timeoutMs: 1 }),
        ).rejects.toMatchObject({
          code: "PREVIEW_PENDING",
          message,
          status: 503,
          details: { retryAfterSeconds: 2 },
        });
      };
      await check(pending);
      for (const state of [
        "memory_low",
        "io_pressure",
        "memory_pressure",
        "storage_low",
        "metrics_unavailable",
        "storage_unavailable",
        "ready",
        "unknown",
      ]) {
        publish({ state, checkedAt: new Date().toISOString() });
        await check(
          [
            "memory_low",
            "io_pressure",
            "memory_pressure",
            "storage_low",
          ].includes(state)
            ? busy
            : pending,
        );
      }
      for (const delta of [-60000, 60000]) {
        publish({
          state: "memory_low",
          checkedAt: new Date(Date.now() + delta).toISOString(),
        });
        await check(pending);
      }
      publish({ state: "io_pressure", checkedAt: new Date().toISOString() });
      expect(db.previews.claim("worker", new Date().toISOString())?.page).toBe(
        2,
      );
      await check(pending);
    } finally {
      await f.close();
    }
  });

  it("bounds waiting and does not extend retention or duplicate queue work", async () => {
    const f = await fixture();
    try {
      const original = f.database.jobs.get(f.job.id)?.completed_at;
      const results = await Promise.allSettled(
        [0, 1].map(() =>
          waitForPreview(f.database, f.job.id, 2, {}, { timeoutMs: 10 }),
        ),
      );
      for (const result of results) {
        expect(result.status).toBe("rejected");
        if (result.status === "rejected")
          expect(result.reason as unknown).toMatchObject({
            code: "PREVIEW_PENDING",
            status: 503,
            details: { retryAfterSeconds: 2 },
          });
      }
      expect(f.database.jobs.get(f.job.id)?.completed_at).toBe(original);
      const now = new Date().toISOString();
      expect(f.database.previews.claim("worker", now)?.page).toBe(2);
      expect(f.database.previews.claim("worker", now)).toBeUndefined();
    } finally {
      await f.close();
    }
  });
  it("reports a full queue with a short delay and queues nothing", async () => {
    const f = await fixture();
    try {
      const now = new Date().toISOString();
      const insert = f.database.raw.prepare(
        "INSERT INTO job_preview_requests(job_id,page,status,created_at,updated_at) VALUES (?,?,'queued',?,?)",
      );
      for (let page = 11; page < 19; page++)
        insert.run(f.job.id, page, now, now);
      await expect(
        waitForPreview(f.database, f.job.id, 2),
      ).rejects.toMatchObject({
        code: "PREVIEW_QUEUE_FULL",
        status: 503,
        details: { retryAfterSeconds: 2 },
      });
      expect(f.database.previews.get(f.job.id, 2)).toBeUndefined();
    } finally {
      await f.close();
    }
  });
  it("reports busy when the wait limit is reached", async () => {
    const f = await fixture();
    const controller = new AbortController();
    const waiters = Promise.allSettled(
      Array.from({ length: 32 }, () =>
        waitForPreview(
          f.database,
          f.job.id,
          2,
          {},
          {
            signal: controller.signal,
          },
        ),
      ),
    );
    try {
      await expect(
        waitForPreview(f.database, f.job.id, 3),
      ).rejects.toMatchObject({
        code: "PREVIEW_BUSY",
        status: 503,
        details: { retryAfterSeconds: 2 },
      });
      expect(f.database.previews.get(f.job.id, 3)).toBeUndefined();
    } finally {
      controller.abort();
      await waiters;
      await f.close();
    }
  });
  it("keeps legacy eagerly generated pages available without new document metadata", async () => {
    const f = await fixture(false);
    try {
      expect(
        (await waitForPreview(f.database, f.job.id, 2)).relative_path,
      ).toBe("previews/page-2.png");
    } finally {
      await f.close();
    }
  });
  it.each(["changed-pdf", "deleting", "missing-pdf"])(
    "does not queue from a %s document",
    async (state) => {
      const f = await fixture();
      try {
        if (state === "changed-pdf")
          f.database.raw
            .prepare("UPDATE artifacts SET sha256=? WHERE id=?")
            .run("0".repeat(64), f.pdf.id);
        if (state === "deleting")
          f.database.jobs.markDeleting(f.job.id, new Date().toISOString());
        if (state === "missing-pdf") {
          f.database.raw
            .prepare("UPDATE jobs SET completed_at=? WHERE id=?")
            .run("2000-01-01T00:00:00.000Z", f.job.id);
          f.database.raw
            .prepare("DELETE FROM artifacts WHERE id=?")
            .run(f.pdf.id);
        }
        await expect(
          waitForPreview(f.database, f.job.id, 2),
        ).rejects.toMatchObject({ code: "ARTIFACT_NOT_FOUND", status: 404 });
        expect(f.database.previews.get(f.job.id, 2)).toBeUndefined();
      } finally {
        await f.close();
      }
    },
  );
  it("reports expiry at the retention cutoff for generated and ungenerated pages", async () => {
    const f = await fixture();
    try {
      const completedAt = f.database.jobs.get(f.job.id)?.completed_at;
      if (!completedAt) throw new Error("Missing fixture completion time");
      const policy = {
        now: Date.parse(completedAt) + 168 * 3_600_000,
      };
      for (const page of [1, 2]) {
        const request = waitForPreview(f.database, f.job.id, page, policy);
        await expect(request).rejects.toMatchObject({
          code: "PREVIEW_EXPIRED",
          status: 410,
        });
        await expect(request).rejects.toHaveProperty("details", {
          retryable: false,
        });
        expect(f.database.previews.get(f.job.id, page)).toBeUndefined();
      }
      f.database.raw
        .prepare("UPDATE jobs SET completed_at=? WHERE id=?")
        .run("2000-01-01T00:00:00.000Z", f.job.id);
      expect(() =>
        f.renders.previewPages(
          { userId: "pipeline_other", scopes: ["mcp:read"] },
          f.job.id,
          f.pdf.sha256,
          [2],
        ),
      ).toThrow(
        expect.objectContaining({ code: "JOB_NOT_FOUND", status: 404 }),
      );
    } finally {
      await f.close();
    }
  });
  it("reports expiry when retention ends during a wait", async () => {
    const f = await fixture();
    try {
      const pending = waitForPreview(
        f.database,
        f.job.id,
        2,
        {},
        { timeoutMs: 100 },
      );
      expect(f.database.previews.get(f.job.id, 2)?.status).toBe("queued");
      f.database.raw
        .prepare("UPDATE jobs SET completed_at=? WHERE id=?")
        .run("2000-01-01T00:00:00.000Z", f.job.id);
      await expect(pending).rejects.toMatchObject({
        code: "PREVIEW_EXPIRED",
        status: 410,
      });
    } finally {
      await f.close();
    }
  });
  it("accepts only bounded sandbox PDF page metadata and the first verified PNG", async () => {
    const f = await fixture(false);
    try {
      const path = f.root,
        artifacts = [
          {
            path: "previews/page-1.png",
            type: "preview",
            size: 8,
            sha256: "0".repeat(64),
          },
        ];
      expect(await previewMetadata(path, artifacts)).toBeUndefined();
      await writeFile(
        join(path, ".preview-info.json"),
        '{"schemaVersion":1,"pages":3,"dpi":150}',
      );
      expect(await previewMetadata(path, artifacts)).toEqual({ page_count: 3 });
      const pageSizes = [
        { width: 595.28, height: 841.89 },
        { width: 720, height: 360 },
        null,
      ];
      for (const sizes of [
        pageSizes,
        [pageSizes[0]],
        [null, { width: -1, height: 12 }, null],
      ]) {
        await writeFile(
          join(path, ".preview-info.json"),
          JSON.stringify({
            schemaVersion: 1,
            pages: 3,
            dpi: 150,
            pageSizes: sizes,
          }),
        );
        expect(await previewMetadata(path, artifacts)).toEqual({
          page_count: 3,
          ...(sizes === pageSizes && {
            page_sizes_json: JSON.stringify(pageSizes),
          }),
        });
      }
      await expect(previewMetadata(path, [])).rejects.toMatchObject({
        code: "PREVIEW_METADATA_INVALID",
      });
      await writeFile(
        join(path, ".preview-info.json"),
        '{"schemaVersion":2,"pages":3,"dpi":150,"firstPage":"on-demand"}',
      );
      const pdf = [
        { path: "result.pdf", type: "pdf", size: 8, sha256: "0".repeat(64) },
      ];
      expect(await previewMetadata(path, pdf, true)).toEqual({ page_count: 3 });
      await expect(previewMetadata(path, pdf)).rejects.toMatchObject({
        code: "PREVIEW_METADATA_INVALID",
      });
      await expect(previewMetadata(path, [], true)).rejects.toMatchObject({
        code: "PREVIEW_METADATA_INVALID",
      });
      await writeFile(
        join(path, ".preview-info.json"),
        '{"schemaVersion":1,"pages":101,"dpi":150}',
      );
      await expect(previewMetadata(path, artifacts)).rejects.toMatchObject({
        code: "PREVIEW_METADATA_INVALID",
      });
    } finally {
      await f.close();
    }
  });
});
