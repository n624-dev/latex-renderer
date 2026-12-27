import { spawnSync } from "node:child_process";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  normalizePreviewResolution,
  plannedPreviewSize,
  parsePreviewVariantPath,
  previewRelativePath,
  previewResolutionFromQuery,
  previewResolutionLimits,
  type PreviewResolution,
} from "../packages/contracts/src/index.js";
import {
  RendererDatabase,
  artifactStoragePath,
  waitForPreview,
} from "@latex-renderer/database";
import { latestDatabaseMigration } from "../packages/database/src/migrations.js";
import { applyMigrationsThrough } from "./fixtures/database-migrations.js";
import {
  pipelineDocument,
  sourcePipelineFixture,
} from "./helpers/source-pipeline.js";
import {
  processPreview,
  recoverPreviewRequests,
} from "../apps/renderer-worker/src/preview-processor.js";
import {
  previewVariantArguments,
  previewVariantProgram,
} from "../apps/renderer-worker/src/preview-variant.js";
import * as docker from "../apps/renderer-worker/src/docker.js";
import * as stage from "../apps/renderer-worker/src/renderer-stage.js";

afterEach(() => vi.restoreAllMocks());

const dpi300: PreviewResolution = { mode: "dpi", value: 300 };
const width500: PreviewResolution = { mode: "widthPx", value: 500 };

function png(width: number, height: number) {
  const bytes = Buffer.alloc(33);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(bytes);
  bytes.writeUInt32BE(13, 8);
  bytes.write("IHDR", 12, "latin1");
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

async function fixture() {
  const f = await sourcePipelineFixture();
  try {
    const job = await f.renders.createRender(
      { userId: "pipeline_user", scopes: ["mcp:render", "mcp:read"] },
      { inlineSource: pipelineDocument(3) },
    );
    await f.runNext();
    const pdf = f.database.artifacts.getDownloadable(job.id, "result.pdf");
    if (!pdf) throw new Error("Missing fixture PDF");
    f.database.previews.register({
      job_id: job.id,
      pdf_artifact_id: pdf.id,
      pdf_sha256: pdf.sha256,
      page_count: 3,
      runtime_image: f.config.image,
      created_at: new Date().toISOString(),
    });
    f.config.minFreeStorageBytes = 0;
    const output = { image: png(500, 707), geometry: "500 707\n", exitCode: 0 };
    const run = vi
      .spyOn(stage, "runRendererStage")
      .mockImplementation(
        async (_db, _config, _job, _input, directory, options) => {
          const path = options.variant?.arguments[3];
          if (path === undefined) throw new Error("Expected a sized page");
          if (output.exitCode === 0) {
            await fs.mkdir(join(directory, path, ".."), { recursive: true });
            await fs.writeFile(join(directory, path), output.image);
            await fs.writeFile(join(directory, "geometry"), output.geometry);
          }
          return { exitCode: output.exitCode, timedOut: false, stderr: "" };
        },
      );
    const request = (
      resolution?: PreviewResolution,
      page = 1,
      at = new Date(),
    ) =>
      f.database.transaction(() =>
        f.database.previews.request(
          job.id,
          page,
          at.toISOString(),
          {},
          resolution,
        ),
      );
    const claim = () => {
      const row = f.database.transaction(() =>
        f.database.previews.claim(f.config.workerId, new Date().toISOString()),
      );
      if (!row) throw new Error("Missing preview claim");
      return row;
    };
    return { ...f, job, pdf, run, output, request, claim };
  } catch (error) {
    await f.close();
    throw error;
  }
}

describe("PNG size input", () => {
  it("treats 150 DPI as the default and accepts one valid mode", () => {
    expect(normalizePreviewResolution({})).toBeUndefined();
    expect(normalizePreviewResolution({ dpi: 150 })).toBeUndefined();
    expect(normalizePreviewResolution({ dpi: 1200 })).toEqual({
      mode: "dpi",
      value: 1200,
    });
    expect(normalizePreviewResolution({ longEdgePx: 8192 })).toEqual({
      mode: "longEdgePx",
      value: 8192,
    });
    for (const input of [
      { dpi: 1201 },
      { dpi: 0 },
      { dpi: -1 },
      { widthPx: 1.5 },
      { heightPx: Number.NaN },
      { longEdgePx: Number.POSITIVE_INFINITY },
      { longEdgePx: 8193 },
      { dpi: 150, widthPx: 100 },
    ])
      expect(normalizePreviewResolution(input)).toBeNull();
  });

  it.each([
    ["", undefined],
    ["disposition=inline", undefined],
    ["dpi=150", undefined],
    ["dpi=300", dpi300],
    ["dpi=300&dpi=300", null],
    ["dpi=300&widthPx=500", null],
    ["dpi=", null],
    ["dpi=0300", null],
    ["dpi=%2B300", null],
    ["dpi=3e2", null],
    ["dpi=300.0", null],
    ["widthPx=99999999999999999999", null],
  ])("reads the query %j strictly", (query, expected) => {
    expect(previewResolutionFromQuery(new URLSearchParams(query))).toEqual(
      expected,
    );
  });

  it("maps every size to one path and reads only that path", () => {
    for (const mode of ["dpi", "longEdgePx", "widthPx", "heightPx"] as const) {
      const resolution = { mode, value: 1080 };
      expect(
        parsePreviewVariantPath(previewRelativePath(12, resolution)),
      ).toEqual({
        page: 12,
        resolution,
      });
    }
    for (const path of [
      "previews/page-1.png",
      "previews/dpi-150/page-1.png",
      "previews/dpi-0300/page-1.png",
      "previews/dpi-300/page-01.png",
      "previews/dpi-300/page-101.png",
      "previews/dpi-300/../page-1.png",
    ])
      expect(parsePreviewVariantPath(path)).toBeUndefined();
  });
});

describe("requests for other PNG sizes", () => {
  it("enforces page and Job counts separately, without counting default pages", async () => {
    const f = await fixture();
    try {
      const now = new Date().toISOString();
      f.database.settings.upsert(
        "preview_max_variants_per_page",
        1,
        "admin",
        now,
      );
      f.database.settings.upsert(
        "preview_max_variants_per_job",
        2,
        "admin",
        now,
      );
      f.request(width500);
      f.request(width500);
      expect(() => f.request(dpi300)).toThrow(
        expect.objectContaining({ code: "PREVIEW_VARIANT_LIMIT" }),
      );
      f.request(width500, 2);
      expect(() => f.request(dpi300, 3)).toThrow(
        expect.objectContaining({ code: "PREVIEW_VARIANT_LIMIT" }),
      );
      f.request(undefined, 3);
    } finally {
      await f.close();
    }
  });

  it("passes current limits to the sandbox and rejects oversized output even if the converter succeeds", async () => {
    const f = await fixture();
    try {
      f.request(width500);
      const now = new Date().toISOString();
      f.database.settings.upsert("preview_max_edge_pixels", 700, "admin", now);
      f.database.settings.upsert("preview_max_pixels", 350000, "admin", now);
      await processPreview(f.database, f.config, f.claim());
      const args = f.run.mock.calls[0]?.[5].variant?.arguments;
      expect(args?.slice(4, 6)).toEqual(["700", "350000"]);
      expect(Number(args?.[6])).toBeLessThanOrEqual(f.config.maxOutputBytes);
      expect(f.database.previews.get(f.job.id, 1, width500)).toMatchObject({
        status: "failed",
        error_code: "PREVIEW_CONFIG_PIXEL_LIMIT",
        reserved_bytes: 0,
      });
      expect(f.database.previews.variants(f.job.id)).toEqual([]);
      await expect(
        waitForPreview(f.database, f.job.id, 1, {}, { resolution: width500 }),
      ).rejects.toMatchObject({
        details: { previewErrorCode: "PREVIEW_PIXEL_LIMIT", retryable: true },
      });
      f.database.settings.upsert("preview_max_pixels", 400000, "admin", now);
      f.database.settings.upsert("preview_max_edge_pixels", 800, "admin", now);
      f.request(width500, 1, new Date(Date.now() + 61000));
      expect(f.database.previews.get(f.job.id, 1, width500)?.status).toBe(
        "queued",
      );
    } finally {
      await f.close();
    }
  });

  it("rejects publication when the pixel limit drops during conversion", async () => {
    const f = await fixture();
    try {
      f.request(width500);
      const convert = f.run.getMockImplementation();
      if (!convert) throw new Error("Missing fixture converter");
      f.run.mockImplementationOnce(async (...args) => {
        const result = await convert(...args);
        f.database.settings.upsert(
          "preview_max_pixels",
          350000,
          "admin",
          new Date().toISOString(),
        );
        return result;
      });
      await processPreview(f.database, f.config, f.claim());
      expect(f.run).toHaveBeenCalledTimes(1);
      expect(f.database.previews.get(f.job.id, 1, width500)).toMatchObject({
        status: "failed",
        error_code: "PREVIEW_CONFIG_PIXEL_LIMIT",
        reserved_bytes: 0,
      });
      expect(f.database.previews.variants(f.job.id)).toEqual([]);
    } finally {
      await f.close();
    }
  });

  it("rechecks a queued DPI before conversion and on retry", async () => {
    const f = await fixture();
    try {
      f.request(dpi300);
      f.database.settings.upsert(
        "preview_max_dpi",
        250,
        "admin",
        new Date().toISOString(),
      );
      expect(() => f.request(dpi300, 2)).toThrow(
        expect.objectContaining({ code: "PREVIEW_RESOLUTION_INVALID" }),
      );
      expect(f.database.previews.get(f.job.id, 2, dpi300)).toBeUndefined();
      await processPreview(f.database, f.config, f.claim());
      expect(f.run).not.toHaveBeenCalled();
      expect(f.database.previews.get(f.job.id, 1, dpi300)).toMatchObject({
        status: "failed",
        error_code: "PREVIEW_RESOLUTION_INVALID",
      });
      const later = new Date(Date.now() + 61000);
      expect(() => f.request(dpi300, 1, later)).toThrow(
        expect.objectContaining({ code: "PREVIEW_RESOLUTION_INVALID" }),
      );
      expect(f.database.previews.get(f.job.id, 1, dpi300)).toMatchObject({
        status: "failed",
        attempt: 1,
      });
      f.database.settings.upsert(
        "preview_max_dpi",
        300,
        "admin",
        later.toISOString(),
      );
      f.request(dpi300, 1, later);
      expect(f.database.previews.get(f.job.id, 1, dpi300)?.status).toBe(
        "queued",
      );
    } finally {
      await f.close();
    }
  });

  it("keeps sizes apart and leaves the default page and lists unchanged", async () => {
    const f = await fixture();
    try {
      const before = f.database.artifacts.listDownloadable(f.job.id);
      const size = f.database.jobs.get(f.job.id)?.output_size ?? 0;
      f.request(width500);
      f.request(width500);
      f.request(dpi300);
      const row = f.claim();
      expect(row).toMatchObject({
        resolution_mode: "widthPx",
        resolution_value: 500,
      });
      await processPreview(f.database, f.config, row);
      expect(f.database.previews.get(f.job.id, 1, width500)).toMatchObject({
        status: "succeeded",
        reserved_bytes: 0,
      });
      expect(f.database.previews.get(f.job.id, 1, dpi300)?.status).toBe(
        "queued",
      );
      const [variant, ...rest] = f.database.previews.variants(f.job.id);
      expect(rest).toEqual([]);
      expect(variant).toMatchObject({
        page: 1,
        resolution: width500,
        pixelWidth: 500,
        pixelHeight: 707,
        artifact: { relative_path: "previews/width-500/page-1.png", size: 33 },
      });
      if (!variant) throw new Error("Missing variant");
      await expect(
        fs.readFile(artifactStoragePath(f.storage, variant.artifact)),
      ).resolves.toEqual(f.output.image);
      expect(f.database.jobs.get(f.job.id)?.output_size).toBe(size + 33);
      expect(f.database.artifacts.listDownloadable(f.job.id)).toEqual(before);
      expect(
        (
          await waitForPreview(
            f.database,
            f.job.id,
            1,
            {},
            { resolution: width500 },
          )
        ).id,
      ).toBe(variant.artifact.id);
      expect(
        (await waitForPreview(f.database, f.job.id, 1)).relative_path,
      ).toMatch(/^previews\/page-0*1\.png$/);
      expect(
        f.database.artifacts.getDownloadable(f.job.id, "result.pdf"),
      ).toEqual(f.pdf);
    } finally {
      await f.close();
    }
  });

  it.each([
    [75, "PREVIEW_PIXEL_LIMIT", false],
    [74, "OUTPUT_LIMIT", false],
    [77, "PREVIEW_MEMORY_LIMIT", false],
    [78, "PREVIEW_RESOLUTION_UNSUPPORTED", false],
    [76, "PREVIEW_CONVERSION_TIMEOUT", true],
    [71, "PREVIEW_CONVERSION_FAILED", true],
  ])("reports exit status %i as %s", async (exitCode, code, retryable) => {
    const f = await fixture();
    try {
      f.output.exitCode = exitCode;
      f.request(dpi300);
      await processPreview(f.database, f.config, f.claim());
      await expect(
        waitForPreview(f.database, f.job.id, 1, {}, { resolution: dpi300 }),
      ).rejects.toMatchObject({
        code: "PREVIEW_FAILED",
        status: 409,
        details: { previewErrorCode: code, retryable },
      });
      expect(f.database.previews.variants(f.job.id)).toEqual([]);
      expect(f.database.jobs.get(f.job.id)?.status).toBe("succeeded");
      expect((await waitForPreview(f.database, f.job.id, 1)).type).toBe(
        "preview",
      );
    } finally {
      await f.close();
    }
  });

  it("does not publish a PNG with another size than requested", async () => {
    const f = await fixture();
    try {
      f.output.image = png(1241, 1754);
      f.request(width500);
      await processPreview(f.database, f.config, f.claim());
      expect(f.database.previews.get(f.job.id, 1, width500)).toMatchObject({
        status: "failed",
        error_code: "PREVIEW_RESOLUTION_MISMATCH",
      });
      expect(f.database.previews.variants(f.job.id)).toEqual([]);
    } finally {
      await f.close();
    }
  });

  it("bounds the sizes per page and reuses the place of old failures", async () => {
    const f = await fixture();
    try {
      const { maxVariantsPerPage } = previewResolutionLimits;
      const fail = f.database.raw.prepare(
        "UPDATE job_preview_variants SET status='failed',error_code='PREVIEW_PIXEL_LIMIT',updated_at=? WHERE status='queued'",
      );
      for (let n = 1; n <= maxVariantsPerPage; n++) {
        f.request({ mode: "widthPx", value: n });
        fail.run(new Date().toISOString());
      }
      expect(() => f.request(width500)).toThrow(
        expect.objectContaining({ code: "PREVIEW_VARIANT_LIMIT" }),
      );
      f.request(width500, 2);
      f.request(undefined, 1);
      f.request(width500, 1, new Date(Date.now() + 2 * 60 * 60 * 1000));
      expect(
        f.database.previews.get(f.job.id, 1, { mode: "widthPx", value: 1 }),
      ).toBeUndefined();
      expect(f.database.previews.get(f.job.id, 1, width500)?.status).toBe(
        "queued",
      );
    } finally {
      await f.close();
    }
  });

  it("leaves places in the shared queue for default pages", async () => {
    const f = await fixture();
    try {
      f.database.raw
        .prepare("DELETE FROM artifacts WHERE type='preview' AND job_id=?")
        .run(f.job.id);
      for (let value = 1; value <= 6; value++)
        f.request({ mode: "heightPx", value });
      expect(() => f.request({ mode: "heightPx", value: 7 })).toThrow(
        expect.objectContaining({ code: "PREVIEW_QUEUE_FULL" }),
      );
      f.request(undefined, 1);
      f.request(undefined, 2);
      expect(() => f.request(undefined, 3)).toThrow(
        expect.objectContaining({ code: "PREVIEW_QUEUE_FULL" }),
      );
    } finally {
      await f.close();
    }
  });

  it("fences an interrupted conversion by its own container name", async () => {
    const f = await fixture();
    try {
      f.request(dpi300);
      const row = f.claim();
      f.database.previews.reserve(row, f.config.workerId, 1000, 2 ** 40);
      expect(f.database.previews.busy()).toBe(true);
      expect(
        f.database.jobs.storageUsageForUser(
          f.database.jobs.get(f.job.id)?.user_id ?? "",
        ),
      ).toBeGreaterThanOrEqual(1000);
      f.database.raw.exec(
        "UPDATE job_preview_variants SET lease_expires_at='2000-01-01T00:00:00.000Z'",
      );
      const stop = vi.spyOn(docker, "dockerStopVerified").mockResolvedValue();
      await recoverPreviewRequests(f.database, f.config);
      expect(stop).toHaveBeenCalledWith(
        `latex-render-${f.job.id}-p1v${row.sequence}-g1`,
      );
      expect(f.database.previews.get(f.job.id, 1, dpi300)).toMatchObject({
        status: "failed",
        error_code: "PREVIEW_INTERRUPTED",
        reserved_bytes: 0,
      });
    } finally {
      await f.close();
    }
  });
});

describe.skipIf(process.platform !== "linux")("conversion program", () => {
  async function convert(
    page: { box: string; rotation?: number },
    resolution: PreviewResolution,
    planned?: { width: number; height: number },
  ) {
    const root = await fs.mkdtemp(join(tmpdir(), "preview-variant-"));
    try {
      for (const name of ["bin", "pdf", "output", "tmp"])
        await fs.mkdir(join(root, name));
      await fs.writeFile(join(root, "pdf/result.pdf"), "%PDF-");
      await fs.writeFile(
        join(root, "bin/pdfinfo"),
        `#!/bin/sh\nprintf 'Page    1 rot: ${page.rotation ?? 0}\\nPage    1 MediaBox: ${page.box}\\nPage    1 CropBox: 0 0 1 1\\n'\n`,
        { mode: 0o755 },
      );
      await fs.writeFile(
        join(root, "bin/pdftoppm"),
        `#!/bin/sh\nprintf '%s ' "$@" > '${root}/arguments'\nfor last do :; done\nprintf png > "$last.png"\n`,
        { mode: 0o755 },
      );
      const result = spawnSync(
        "/bin/sh",
        [
          "-ec",
          // One pass, because the root can itself be under /tmp.
          previewVariantProgram.replace(/\/(work|tmp)\//g, (_, name) =>
            name === "work" ? `${root}/` : `${root}/tmp/`,
          ),
          "convert",
          ...previewVariantArguments(
            1,
            resolution,
            10 * 1024 * 1024,
            previewResolutionLimits,
            planned,
          ),
        ],
        {
          stdio: ["ignore", "pipe", "pipe"],
          encoding: "utf8",
          timeout: 20_000,
          env: { PATH: `${join(root, "bin")}:/usr/bin:/bin` },
        },
      );
      const read = (name: string) =>
        fs.readFile(join(root, name), "utf8").catch(() => null);
      return {
        status: result.status,
        geometry: (await read("output/geometry"))?.trim(),
        options: / -png (.*?) \//.exec((await read("arguments")) ?? "")?.[1],
      };
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }
  const a4 = "0.00 0.00 595.28 841.89";
  it("pins both planned sides for a measured, rotated page at a chosen DPI", async () => {
    const size = plannedPreviewSize({ width: 841.89, height: 595.28 }, dpi300);
    expect(await convert({ box: a4, rotation: 90 }, dpi300, size)).toEqual({
      status: 0,
      geometry: "3508 2481",
      options: "-scale-to-x 2481 -scale-to-y 3508 -W 3508 -H 2481",
    });
  });

  it.each([
    [{ box: a4 }, dpi300, "2481 3508", "-r 300"],
    [
      { box: a4 },
      { mode: "longEdgePx", value: 2048 },
      "1449 2048",
      "-scale-to-x 1449 -scale-to-y 2048",
    ],
    [
      { box: a4, rotation: 90 },
      { mode: "widthPx", value: 1920 },
      "1920 1358",
      "-scale-to-x 1358 -scale-to-y 1920",
    ],
    [
      { box: a4, rotation: 270 },
      { mode: "heightPx", value: 1080 },
      "1528 1080",
      "-scale-to-x 1080 -scale-to-y 1528",
    ],
    [
      { box: a4, rotation: 180 },
      { mode: "heightPx", value: 1080 },
      "764 1080",
      "-scale-to-x 764 -scale-to-y 1080",
    ],
    [
      { box: "0.00 0.00 500.00 500.00" },
      { mode: "longEdgePx", value: 576 },
      "576 576",
      "-scale-to-x 576 -scale-to-y 576",
    ],
    [
      { box: "10.00 20.00 1210.00 40.00" },
      { mode: "widthPx", value: 1 },
      "1 1",
      "-scale-to-x 1 -scale-to-y 1",
    ],
  ] as const)(
    "computes the size of %j for %j",
    async (page, resolution, geometry, options) => {
      const [x = 0, y = 0, x2 = 0, y2 = 0] = page.box.split(" ").map(Number);
      const rotated =
        "rotation" in page && (page.rotation === 90 || page.rotation === 270);
      const points = rotated
        ? { width: y2 - y, height: x2 - x }
        : { width: x2 - x, height: y2 - y };
      const size = plannedPreviewSize(points, resolution);
      expect(`${size.width} ${size.height}`).toBe(geometry);
      expect(await convert(page, resolution)).toEqual({
        status: 0,
        geometry,
        options,
      });
    },
  );

  it.each([
    [{ box: a4 }, { mode: "dpi", value: 600 }],
    [{ box: "0.00 0.00 1200.00 20.00" }, { mode: "heightPx", value: 200 }],
    [{ box: "0.00 0.00 14400.00 14400.00" }, { mode: "dpi", value: 1200 }],
  ] as const)(
    "refuses %j at %j before converting",
    async (page, resolution) => {
      expect(await convert(page, resolution)).toEqual({
        status: 75,
        geometry: undefined,
        options: undefined,
      });
    },
  );
});

it("adds the table without changing existing page requests", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "preview-variant-migration-"));
  try {
    const path = join(root, "renderer.sqlite3");
    const old = new RendererDatabase(path);
    try {
      applyMigrationsThrough(old, 49);
      old.raw.exec(
        "PRAGMA foreign_keys=OFF;" +
          "INSERT INTO job_preview_requests(job_id,page,status,created_at,updated_at) VALUES ('job',2,'succeeded','a','b')",
      );
    } finally {
      old.close();
    }
    const upgraded = new RendererDatabase(path);
    try {
      upgraded.migrate();
      expect(
        upgraded.raw
          .prepare("SELECT page,status FROM job_preview_requests")
          .all(),
      ).toEqual([{ page: 2, status: "succeeded" }]);
      expect(upgraded.previews.get("job", 2, dpi300)).toBeUndefined();
      expect(
        upgraded.raw
          .prepare("SELECT version FROM schema_migrations ORDER BY version")
          .all(),
      ).toEqual(
        Array.from({ length: latestDatabaseMigration }, (_, index) => ({
          version: index + 1,
        })),
      );
    } finally {
      upgraded.close();
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
