import { mkdtemp, mkdir, rm, stat, writeFile } from "node:fs/promises";
import * as fs from "node:fs/promises";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import * as docker from "../apps/renderer-worker/src/docker.js";
import * as rendererStage from "../apps/renderer-worker/src/renderer-stage.js";
import { processPdfInspection } from "../apps/renderer-worker/src/pdf-inspection.js";
import { defined } from "./helpers/assert-defined.js";
import yazl from "yazl";
import { pipeline } from "node:stream/promises";
import {
  createWriteStream,
  mkdirSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ProjectDraftOperations,
  ProjectOperations,
  RendererDatabase,
  artifactStoragePath,
} from "@latex-renderer/database";
import { ApiKeyService } from "@latex-renderer/auth";
import { AdminApiKeysService } from "../apps/admin-api/src/services/api-keys.js";
import { recordFailure } from "../apps/renderer-worker/src/failure.js";
import { processJob } from "../apps/renderer-worker/src/job-processor.js";
import type { WorkerConfig } from "../apps/renderer-worker/src/config.js";
import { rendererOutputSettings } from "../deploy/scripts/renderer-output-settings.mjs";
import { rendererStageOutputEntries } from "../apps/renderer-worker/src/renderer-output.js";
import { directorySize } from "../apps/renderer-worker/src/artifact-validator.js";
import type { PdfSyncQuery } from "../packages/contracts/src/index.js";
import { RemoteRenderService } from "../packages/remote-mcp-core/src/index.js";

const databases: RendererDatabase[] = [];
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    mkdir: vi.fn(actual.mkdir),
    rename: vi.fn(actual.rename),
  };
});
const temporaryRoots: string[] = [];
const fixturePng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=",
  "base64",
);

// Cleanup/fencing tests still pass a real validated ZIP boundary. Synthetic
// placeholder sizes/hashes must not bypass the Worker's archive verification.
async function verifiedWorkerJob(
  database: RendererDatabase,
  root: string,
  jobId: string,
) {
  const bytes = await fs.readFile(
      join(root, "jobs", jobId, "input", "source.zip"),
    ),
    source_size = bytes.length,
    source_sha256 = createHash("sha256").update(bytes).digest("hex");
  database.raw
    .prepare("UPDATE jobs SET source_size=?,source_sha256=? WHERE id=?")
    .run(source_size, source_sha256, jobId);
  return { ...workerJob(jobId), source_size, source_sha256 };
}

afterEach(async () => {
  vi.restoreAllMocks();
  for (const database of databases.splice(0)) database.close();
  for (const root of temporaryRoots.splice(0))
    await rm(root, { recursive: true, force: true });
});

describe("renderer transient workspace cleanup", () => {
  it.each([
    "paths retained",
    "quota exhausted",
    "quota released at publication",
    "legacy oversized paths",
  ])(
    "keeps SyncTeX lookups tied to Draft PDF publication (%s)",
    async (mode) => {
      const { database, config, root } = await fixture("canceled", {
        persistent: true,
      });
      config.minFreeStorageBytes = 1;
      const actor = { userId: "user", type: "user", id: "user" };
      const owner = {
        userId: actor.userId,
        scopes: ["mcp:render", "mcp:read"],
      } as const;
      const outsider = { userId: "other", scopes: owner.scopes };
      const renders = new RemoteRenderService(
        database,
        root,
        "test",
        "https://renderer.example.test",
      );
      database.users.insertInvitation({
        id: outsider.userId,
        displayName: "Other",
        role: "user",
        createdBy: "test",
        timestamp: new Date().toISOString(),
      });
      const chapter = "chapter/body.tex";
      const editedChapter = "chapter/edited.tex";
      const source = await renders.createSource(owner, [
        { path: "body.tex", text: "Original chapter" },
      ]);
      const sourcePath = join(
        root,
        defined(database.sources.get(source.id)).storage_key,
      );
      const projects = new ProjectOperations(database);
      const project = projects.create(actor, "Draft source map");
      const drafts = new ProjectDraftOperations(database);
      const initial = await renders.startSharedDraft(owner, project.id);
      const draft = drafts.update(actor, project.id, {
        version: initial.version,
        files: [{ path: chapter, sourceId: source.id, sourcePath: "body.tex" }],
      });
      const outputReservation = 1024;
      const { jobId } = drafts.queuePreview(actor, project.id, draft.version, {
        serviceAccountId: "service",
        apiKeyId: "key",
        rendererVersion: "test",
        runtime: config.image,
        maxOutputBytes: outputReservation,
        maxQueueLength: 100,
        maxUserStorageBytes: 1024 ** 3,
      });
      const job = defined(
        database.worker.claimNext(
          config.workerId,
          new Date().toISOString(),
          new Date(Date.now() + 60_000).toISOString(),
        ),
      );
      expect(job.id).toBe(jobId);
      const compile = vi
        .spyOn(docker, "spawnRenderer")
        .mockImplementation((_config, _id, _generation, _input, staging) => {
          if (
            mode === "quota exhausted" ||
            mode === "quota released at publication"
          ) {
            const usage = database.jobs.storageBreakdownForUser(actor.userId);
            const quota = mode === "quota exhausted" ? 1 : usage.totalBytes;
            database.settings.upsert(
              "max_user_storage_bytes",
              quota,
              actor.userId,
              new Date().toISOString(),
            );
            if (mode === "quota released at publication") {
              expect(usage.reservedOutputBytes).toBe(outputReservation);
              expect(
                database.jobs.storageHeadroomForUser(actor.userId, 1024 ** 3),
              ).toBe(0);
            }
          }
          writeFileSync(join(staging, "result.pdf"), "%PDF-1.7\n%%EOF\n");
          writeFileSync(join(staging, "main.synctex.gz"), "fixture source map");
          writeFileSync(
            join(staging, "compile.log"),
            "Output written on result.pdf\n",
          );
          return {
            containerName: "fixture",
            process: spawn(process.execPath, ["-e", ""], {
              stdio: ["ignore", "pipe", "pipe"],
            }),
          };
        });
      await processJob(database, config, job);
      expect(database.jobs.get(jobId)).toMatchObject({
        status: "succeeded",
        source_id: null,
      });
      expect(database.drafts.renderInput(jobId)?.files).toEqual([]);
      const pdf = defined(
        database.artifacts.getDownloadable(jobId, "result.pdf"),
      );
      const pathList =
        mode === "quota exhausted" ? undefined : [chapter, "main.tex"];
      const sourceMap = defined(database.artifacts.sourceMap(pdf));
      expect(sourceMap.paths).toEqual(pathList);
      const inputHashes = defined(database.jobs.inputFileHashes(jobId));
      const metadataBytes = () => {
        const usage = database.jobs.storageBreakdownForUser(actor.userId);
        return (
          usage.jobAndReservationBytes -
          usage.outputBytes -
          usage.reservedOutputBytes -
          usage.legacyJobSourceBytes
        );
      };
      expect(metadataBytes()).toBe(
        Buffer.byteLength(JSON.stringify(inputHashes)) +
          (pathList === undefined
            ? 0
            : Buffer.byteLength(JSON.stringify(pathList))),
      );
      if (mode === "quota released at publication") {
        expect(
          database.jobs.storageBreakdownForUser(actor.userId)
            .reservedOutputBytes,
        ).toBe(0);
        return;
      }
      const cleanup = () =>
        execFileSync(process.execPath, ["deploy/scripts/cleanup.mjs"], {
          env: {
            ...process.env,
            DATABASE_PATH: config.databasePath,
            STORAGE_ROOT: root,
            ARTIFACT_RETENTION_HOURS: "24",
            DRAFT_PREVIEW_RETENTION_HOURS: "24",
          },
        });
      if (mode !== "paths retained") {
        const queries: PdfSyncQuery[] = [
          { direction: "source_to_pdf", path: chapter, line: 1 },
          { direction: "pdf_to_source", page: 1, x: 12.5, y: 30 },
        ];
        const expectSyncTeXUnavailable = () => {
          for (const query of queries) {
            expect(() =>
              renders.pdfInspection(owner, jobId, pdf.sha256, true, query),
            ).toThrow(
              expect.objectContaining({
                code: "SYNCTEX_UNAVAILABLE",
                status: 410,
              }),
            );
          }
        };
        if (mode === "quota exhausted") {
          expectSyncTeXUnavailable();
          return;
        }

        const originalBytes = Buffer.byteLength(JSON.stringify(pathList));
        const legacyPaths = JSON.stringify([
          chapter,
          "main.tex",
          ...Array.from(
            { length: 100 },
            (_, index) => `${index}/${"章".repeat(60)}/${"表".repeat(60)}.tex`,
          ),
        ]);
        const legacyBytes = Buffer.byteLength(legacyPaths);
        expect(legacyBytes).toBeGreaterThan(32 * 1024);
        const quota =
          database.jobs.storageUsageForUser(actor.userId) - originalBytes + 128;
        const headroom = () =>
          database.jobs.storageHeadroomForUser(actor.userId, quota);
        database.raw
          .prepare(
            "UPDATE pdf_source_maps SET paths_json=? WHERE artifact_id=?",
          )
          .run(legacyPaths, pdf.id);
        const { sha256, size } = sourceMap;
        expect(database.artifacts.sourceMap(pdf)).toEqual({ sha256, size });
        expectSyncTeXUnavailable();
        expect(headroom()).toBe(128 - legacyBytes);

        cleanup();
        expectSyncTeXUnavailable();
        expect(headroom()).toBe(128);
        expect(database.artifacts.getDownloadable(jobId, "result.pdf")).toEqual(
          pdf,
        );
        expect(await fs.readFile(artifactStoragePath(root, pdf), "utf8")).toBe(
          "%PDF-1.7\n%%EOF\n",
        );
        return;
      }
      const pdfDirectory = dirname(artifactStoragePath(root, pdf));
      const editedSource = await renders.createSource(owner, [
        { path: editedChapter, text: "Edited chapter" },
      ]);
      drafts.update(actor, project.id, {
        version: draft.version,
        files: [
          { path: chapter, remove: true },
          {
            path: editedChapter,
            sourceId: editedSource.id,
            sourcePath: editedChapter,
          },
        ],
      });

      const runStage = vi.spyOn(rendererStage, "runRendererStage");
      const lookup = (query: PdfSyncQuery, request: boolean) =>
        renders.pdfInspection(owner, jobId, pdf.sha256, request, query);
      const inspect = async (query: PdfSyncQuery) => {
        expect(lookup(query, false).state).toBe("not_requested");
        expect(lookup(query, true).state).toBe("queued");
        const request = defined(
          database.pdfInspections.claim(
            config.workerId,
            new Date().toISOString(),
          ),
        );
        expect(request).toMatchObject({ job_id: jobId, artifact_id: pdf.id });
        await processPdfInspection(database, config, request);
        return lookup(query, false);
      };
      const fakeSyncResult = (args: string[], rows: string[]) => {
        runStage.mockImplementationOnce(
          async (_db, _config, _job, _input, output, options) => {
            expect(options).toMatchObject({
              mode: "inspection",
              pdfDirectory,
              inspectionArguments: args,
            });
            await writeFile(
              join(output, "source-map-result"),
              ["SyncTeX result begin", ...rows, "SyncTeX result end", ""].join(
                "\n",
              ),
            );
            return { exitCode: 0, timedOut: false, stderr: "" };
          },
        );
      };
      const expectMapping = async (line: number, y: number) => {
        const forward = {
          direction: "source_to_pdf",
          path: chapter,
          line,
        } as const;
        const reverse = {
          direction: "pdf_to_source",
          page: 1,
          x: 12.5,
          y,
        } as const;
        const result = {
          state: "ready",
          errorCode: null,
          pdfSha256: pdf.sha256,
          generation: pdf.storage_generation,
          report: { state: "candidate", evidence: "canonical_synctex" },
        };
        const output = "Output:/work/pdf/result.pdf";
        fakeSyncResult(
          ["source_to_pdf", String(line), chapter],
          [output, "Page:1", "x:12.5", `y:${y}`],
        );
        expect(await inspect(forward)).toMatchObject({
          ...result,
          report: { ...result.report, locations: [{ page: 1, x: 12.5, y }] },
        });
        fakeSyncResult(
          ["pdf_to_source", `1:12.50000:${y.toFixed(5)}`],
          [
            output,
            `Input:/work/input/${editedChapter}`,
            "Line:1",
            output,
            "Input:/usr/share/texmf/format.tex",
            "Line:1",
            output,
            `Input:/work/input/${chapter}`,
            `Line:${line}`,
            "Column:-1",
          ],
        );
        expect(await inspect(reverse)).toMatchObject({
          ...result,
          report: {
            ...result.report,
            sources: [{ path: chapter, line, column: null }],
          },
        });
        return [forward, reverse];
      };
      await expectMapping(4, 30);
      expect((await stat(sourcePath)).size).toBeGreaterThan(0);

      const past = new Date(Date.now() - 25 * 3_600_000).toISOString();
      database.raw
        .prepare("UPDATE sources SET expires_at=? WHERE id=?")
        .run(past, source.id);
      cleanup();
      expect(database.sources.get(source.id)?.status).toBe("deleted");
      await expect(stat(sourcePath)).rejects.toMatchObject({ code: "ENOENT" });

      // Distinct query keys force the Worker to use the retained map again.
      const queries = await expectMapping(7, 45);
      expect(
        await inspect({
          direction: "source_to_pdf",
          path: editedChapter,
          line: 1,
        }),
      ).toMatchObject({ state: "failed", errorCode: "SOURCE_FILE_NOT_FOUND" });
      for (const query of queries) {
        for (const request of [false, true]) {
          expect(() =>
            renders.pdfInspection(outsider, jobId, pdf.sha256, request, query),
          ).toThrow(
            expect.objectContaining({ code: "JOB_NOT_FOUND", status: 404 }),
          );
        }
        expect(() =>
          renders.pdfInspection(owner, jobId, "f".repeat(64), true, query),
        ).toThrow(
          expect.objectContaining({
            code: "PDF_CHECKSUM_MISMATCH",
            status: 409,
          }),
        );
      }

      database.raw
        .prepare("UPDATE jobs SET completed_at=? WHERE id=?")
        .run(past, jobId);
      for (const query of queries) {
        for (const request of [false, true]) {
          expect(() => lookup(query, request)).toThrow(
            expect.objectContaining({ code: "PDF_UNAVAILABLE", status: 410 }),
          );
        }
      }
      cleanup();
      expect(database.artifacts.sourceMap(pdf)).toBeUndefined();
      expect(metadataBytes()).toBe(0);
      await expect(
        stat(join(pdfDirectory, "result.synctex.gz")),
      ).rejects.toMatchObject({
        code: "ENOENT",
      });
      expect(runStage).toHaveBeenCalledTimes(4);
      expect(compile).toHaveBeenCalledOnce();
    },
  );

  it.each(["rotate", "revoke"] as const)(
    "checks queued Job ownership at the Worker after %s",
    async (action) => {
      const { database, config, root, jobId } = await fixture("queued");
      const apiKeys = new ApiKeyService(
        database,
        new Map([["v1", Buffer.alloc(32, 7)]]),
        "v1",
      );
      const keys = new AdminApiKeysService({ database, apiKeys });
      const actor = {
        type: "user",
        id: "user",
        userId: "user",
        role: "owner",
      } as const;
      const input = join(root, "jobs", jobId, "input");
      await mkdir(input, { recursive: true });
      const archive = new yazl.ZipFile();
      const writing = pipeline(
        archive.outputStream,
        createWriteStream(join(input, "source.zip")),
      );
      archive.addBuffer(Buffer.from("rotation fixture"), "main.tex");
      archive.end();
      await writing;
      await verifiedWorkerJob(database, root, jobId);

      if (action === "rotate") keys.rotate(actor, "key");
      else keys.revoke(actor, "key");
      const claimed = database.worker.claimNext(
        config.workerId,
        new Date().toISOString(),
        new Date(Date.now() + 30_000).toISOString(),
      );
      if (!claimed) throw new Error("Queued fixture could not be claimed");
      const compileBoundary = new Error("Reached renderer launch");
      const launch = vi
        .spyOn(docker, "spawnRenderer")
        .mockImplementation(() => {
          throw compileBoundary;
        });

      if (action === "rotate") {
        await expect(processJob(database, config, claimed)).rejects.toBe(
          compileBoundary,
        );
        expect(launch).toHaveBeenCalledOnce();
        expect(database.jobs.get(jobId)?.status).toBe("running");
      } else {
        await processJob(database, config, claimed);
        expect(launch).not.toHaveBeenCalled();
        expect(database.jobs.get(jobId)).toMatchObject({
          status: "rejected",
          error_code: "ACCOUNT_INACTIVE",
        });
      }
    },
  );

  it.each(['["pdf"]', '["pdf","svg"]'])(
    "keeps outer Job timeout without container-published diagnostics (%s)",
    async (outputs) => {
      const { database, config, root, jobId } = await fixture("validating");
      database.raw
        .prepare("UPDATE jobs SET outputs_json=? WHERE id=?")
        .run(outputs, jobId);
      const input = join(root, "jobs", jobId, "input");
      await mkdir(input, { recursive: true });
      const archive = new yazl.ZipFile();
      const writing = pipeline(
        archive.outputStream,
        createWriteStream(join(input, "source.zip")),
      );
      archive.addBuffer(Buffer.from("timeout fixture"), "main.tex");
      archive.end();
      await writing;
      let child: ReturnType<typeof spawn> | undefined;
      vi.spyOn(docker, "spawnRenderer").mockImplementation(() => {
        child = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], {
          stdio: ["ignore", "pipe", "pipe"],
        });
        return {
          containerName: "fixture",
          process: child as ReturnType<typeof docker.spawnRenderer>["process"],
        };
      });
      vi.spyOn(docker, "dockerStop").mockImplementation(() => {
        child?.kill("SIGTERM");
        return Promise.resolve();
      });
      try {
        await processJob(
          database,
          { ...config, jobTimeoutMs: 100 },
          {
            ...(await verifiedWorkerJob(database, root, jobId)),
            outputs_json: outputs,
          },
        );
        expect(database.jobs.get(jobId)).toMatchObject({
          status: "timeout",
          error_code: "JOB_TIMEOUT",
        });
        const log = database.artifacts.getDownloadable(jobId, "compile.log");
        expect(log).toBeDefined();
        if (!log) throw new Error("Timeout diagnostics were not published");
        expect(
          await fs.readFile(artifactStoragePath(root, log), "utf8"),
        ).toContain("overall job timeout");
      } finally {
        child?.kill("SIGKILL");
      }
    },
  );
  it("stops the owned one-pass container and preserves its Job when output enforcement disappears", async () => {
    const { database, config, root, jobId } = await fixture("validating");
    const archive = new yazl.ZipFile();
    const input = join(root, "jobs", jobId, "input");
    await mkdir(input, { recursive: true });
    const writing = pipeline(
      archive.outputStream,
      createWriteStream(join(input, "source.zip")),
    );
    archive.addBuffer(Buffer.from("test"), "main.tex");
    archive.end();
    await writing;
    const name = docker.rendererContainerName(jobId, 1);
    const child = spawn(
      process.execPath,
      ["-e", "setTimeout(() => process.exit(1), 2500)"],
      {
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    const lost = new docker.RendererCleanupDeferred(
      "Project enforcement disabled",
    );
    const verifyOutput = vi.fn(() => {
      throw lost;
    });
    vi.spyOn(docker, "spawnRenderer").mockReturnValue({
      process: child,
      containerName: name,
      verifyOutput,
    });
    const stop = vi.spyOn(docker, "dockerStop").mockResolvedValue();
    vi.spyOn(docker, "dockerStopVerified").mockResolvedValue();
    config.jobTimeoutMs = 3_000;
    try {
      await expect(
        processJob(
          database,
          config,
          await verifiedWorkerJob(database, root, jobId),
        ),
      ).rejects.toBe(lost);
      expect(stop).toHaveBeenCalledExactlyOnceWith(name);
      expect(database.jobs.get(jobId)).toMatchObject({
        status: "running",
        lease_owner: config.workerId,
      });
    } finally {
      child.kill("SIGKILL");
    }
  });

  it("preserves the lease and attempt when an orphaned daemon container cannot be verified stopped", async () => {
    const { database, config, root, jobId } = await fixture("validating");
    const input = join(root, "jobs", jobId, "input");
    await mkdir(input, { recursive: true });
    const archive = new yazl.ZipFile(),
      writing = pipeline(
        archive.outputStream,
        createWriteStream(join(input, "source.zip")),
      );
    archive.addBuffer(Buffer.from("test"), "main.tex");
    archive.end();
    await writing;
    vi.spyOn(docker, "spawnRenderer").mockImplementation(() => ({
      containerName: docker.rendererContainerName(jobId, 1),
      process: spawn(
        process.execPath,
        ["-e", "process.kill(process.pid,'SIGKILL')"],
        { stdio: ["ignore", "pipe", "pipe"] },
      ),
    }));
    const stopped = vi
      .spyOn(docker, "dockerStopVerified")
      .mockRejectedValue(new Error("daemon unavailable"));
    await expect(
      processJob(
        database,
        config,
        await verifiedWorkerJob(database, root, jobId),
      ),
    ).rejects.toBeInstanceOf(docker.RendererCleanupDeferred);
    expect(stopped).toHaveBeenCalledOnce();
    expect(database.jobs.get(jobId)).toMatchObject({
      status: "running",
      lease_owner: "worker_test",
      lease_generation: 1,
    });
    expect(
      (
        await stat(join(root, "jobs", jobId, "attempts", "1", "staging"))
      ).isDirectory(),
    ).toBe(true);
  });
  it("accounts for output published just before cancellation and fences stale writers", async () => {
    const { database, config, root, jobId } = await fixture("validating");
    const input = join(root, "jobs", jobId, "input");
    await mkdir(input, { recursive: true });
    const archive = new yazl.ZipFile();
    const writing = pipeline(
      archive.outputStream,
      createWriteStream(join(input, "source.zip")),
    );
    archive.addBuffer(Buffer.from("test"), "main.tex");
    archive.end();
    await writing;
    vi.spyOn(docker, "spawnRenderer").mockImplementation(
      (_config, _id, _generation, _extracted, staging) => {
        writeFileSync(
          join(staging, "compile.log"),
          "fixture renderer failed\n",
        );
        return {
          containerName: "fixture",
          process: spawn(process.execPath, ["-e", "process.exit(1)"], {
            stdio: ["ignore", "pipe", "pipe"],
          }),
        };
      },
    );
    const { rename } =
      await vi.importActual<typeof import("node:fs/promises")>(
        "node:fs/promises",
      );
    vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      await rename(from, to);
      if (to === join(root, "jobs", jobId, "outputs", "1"))
        database.raw
          .prepare("UPDATE jobs SET cancel_requested_at=? WHERE id=?")
          .run(new Date().toISOString(), jobId);
    });
    await processJob(
      database,
      config,
      await verifiedWorkerJob(database, root, jobId),
    );
    const bytes = await directorySize(
      join(root, "jobs", jobId, "outputs", "1"),
    );
    expect(bytes).toBeGreaterThan(0);
    expect(database.jobs.get(jobId)).toMatchObject({
      status: "canceled",
      output_size: bytes,
    });
    expect(
      database.worker.markCanceled(
        jobId,
        "stale-worker",
        0,
        new Date().toISOString(),
        0,
      ),
    ).toBe(0);
    expect(database.jobs.get(jobId)?.output_size).toBe(bytes);
  });
  it.each([
    ['["pdf"]', "pdf", 125, "No such image"],
    ['["pdf","svg"]', "pdf", 125, "Renderer output limits unavailable"],
    ['["pdf"]', "pdf", 126, "Permission denied"],
    ['["pdf","svg"]', "svg", 127, "Container command not found"],
  ] as const)(
    "logs one safe launch reason for %s at %s exit %i",
    async (outputs, stage, exitCode, reason) => {
      const { database, config, root, jobId } = await fixture("validating");
      database.raw
        .prepare("UPDATE jobs SET outputs_json=? WHERE id=?")
        .run(outputs, jobId);
      await writeSourceArchive(root, jobId, ["main.tex"]);
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      const stages = vi.spyOn(rendererStage, "runRendererStage");
      const renderer = mirroringRenderer();
      if (stage === "svg")
        renderer.mockImplementationOnce(
          defined(renderer.getMockImplementation()),
        );
      const diagnostic = [
        "x".repeat(20_000),
        "RENDERER_RESOURCE\tsource\tRenderer output limits unavailable",
        exitCode === 127 ? "" : "docker: " + reason + ": private-image",
        "Authorization: Bearer private-token",
        "RENDERER_METRIC stage=setup elapsed_seconds=2",
        "",
      ].join("\n");
      renderer.mockImplementationOnce(() => {
        const child = spawn(
          process.execPath,
          [
            "-e",
            `process.stderr.write(${JSON.stringify(diagnostic)}); process.exitCode = ${exitCode}`,
          ],
          { stdio: ["ignore", "pipe", "pipe"] },
        );
        return {
          containerName: "fixture",
          process: child,
          telemetry: child.stderr,
          output: Promise.resolve(false),
        };
      });
      await processJob(database, config, {
        ...(await verifiedWorkerJob(database, root, jobId)),
        outputs_json: outputs,
      });
      expect(log).toHaveBeenCalledOnce();
      expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toEqual({
        event: "renderer_worker.container_start_failed",
        jobId,
        stage,
        exitCode,
        reason,
      });
      if (outputs === '["pdf","svg"]')
        await expect(stages.mock.results.at(-1)?.value).resolves.toMatchObject({
          stderr: diagnostic.slice(-16_384),
        });
      const message = `${stage === "svg" ? "SVG generation" : "Rendering"} failed with exit code ${exitCode}.`;
      expect(database.jobs.get(jobId)).toMatchObject({
        status: "failed",
        exit_code: exitCode,
        error_message: message,
      });
      const prefix = stage === "svg" ? "svg/" : "";
      for (const name of ["compile.log", "errors.json"]) {
        const row = defined(
          database.artifacts.getDownloadable(jobId, prefix + name),
        );
        const text = await fs.readFile(artifactStoragePath(root, row), "utf8");
        expect(text).toContain(message);
        expect(text).not.toMatch(/private-|RENDERER_/);
        expect(text).not.toContain(reason);
      }
    },
  );

  it("keeps the renderer failure classification when an abnormal exit left no compile log", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { database, config, root, jobId } = await fixture("validating");
    await writeSourceArchive(root, jobId, ["main.tex"]);
    vi.spyOn(docker, "spawnRenderer").mockImplementation(() => ({
      containerName: "fixture",
      process: spawn(
        process.execPath,
        [
          "-e",
          "process.stderr.write('renderer: stopped before publishing its log'); process.exit(70)",
        ],
        { stdio: ["ignore", "pipe", "pipe"] },
      ),
    }));
    await processJob(
      database,
      config,
      await verifiedWorkerJob(database, root, jobId),
    );
    expect(log).not.toHaveBeenCalledWith(
      expect.stringContaining("container_start_failed"),
    );
    const message = "Rendering failed with exit code 70.";
    expect(database.jobs.get(jobId)).toMatchObject({
      status: "failed",
      exit_code: 70,
      error_code: "LATEX_COMPILE_FAILED",
      error_message: message,
    });
    const published = join(root, "jobs", jobId, "outputs", "1");
    expect(await fs.readFile(join(published, "compile.log"), "utf8")).toBe(
      `${message}\n`,
    );
    expect(
      JSON.parse(await fs.readFile(join(published, "errors.json"), "utf8")),
    ).toMatchObject({
      success: false,
      exitCode: 70,
      errors: [{ file: "main.tex", line: null, message }],
    });
    for (const path of ["compile.log", "errors.json"])
      expect(database.artifacts.getDownloadable(jobId, path)).toBeDefined();
  });
  it.each([
    [
      "No structured error\n",
      null,
      "Compilation failed with exit code 12",
      "Rendering failed with exit code 12.",
    ],
    [
      "/work/input/main.tex:7: Undefined control sequence.\nl.7 \\typo\n",
      7,
      "Undefined control sequence. \\typo",
      "main.tex:7: Undefined control sequence. \\typo",
    ],
  ] as const)(
    "keeps the compile log and stores a safe message for %s",
    async (log, line, message, summary) => {
      const { database, config, root, jobId } = await fixture("validating");
      await writeSourceArchive(root, jobId, ["main.tex"]);
      vi.spyOn(docker, "spawnRenderer").mockImplementation(
        (_config, _id, _generation, _extracted, staging) => {
          writeFileSync(join(staging, "compile.log"), log);
          return {
            containerName: "fixture",
            process: spawn(
              process.execPath,
              [
                "-e",
                "process.stderr.write('RENDERER_METRIC stage=setup elapsed_seconds=0'); process.exit(12)",
              ],
              { stdio: ["ignore", "pipe", "pipe"] },
            ),
          };
        },
      );
      await processJob(
        database,
        config,
        await verifiedWorkerJob(database, root, jobId),
      );
      expect(database.jobs.get(jobId)).toMatchObject({
        status: "failed",
        error_code: "LATEX_COMPILE_FAILED",
        error_message: summary,
      });
      const published = join(root, "jobs", jobId, "outputs", "1");
      expect(await fs.readFile(join(published, "compile.log"), "utf8")).toBe(
        log,
      );
      expect(
        JSON.parse(await fs.readFile(join(published, "errors.json"), "utf8")),
      ).toMatchObject({
        errors: [
          {
            file: "main.tex",
            line,
            message,
          },
        ],
      });
    },
  );
  it("still requires a successful render to provide its own compile log", async () => {
    const { database, config, root, jobId } = await fixture("validating");
    await writeSourceArchive(root, jobId, ["main.tex"]);
    vi.spyOn(docker, "spawnRenderer").mockImplementation(
      (_config, _id, _generation, _extracted, staging) => {
        writeFileSync(join(staging, "result.pdf"), "%PDF-1.7\n%%EOF\n");
        return {
          containerName: "fixture",
          process: spawn(process.execPath, ["-e", ""], {
            stdio: ["ignore", "pipe", "pipe"],
          }),
        };
      },
    );
    await expect(
      processJob(
        database,
        config,
        await verifiedWorkerJob(database, root, jobId),
      ),
    ).rejects.toMatchObject({ code: "DIAGNOSTICS_MISSING" });
  });
  it.each([
    ["at", 0, "succeeded"],
    ["above", 1, "rejected"],
  ] as const)(
    "does not count mirrored Source directories for a build %s the output directory limit",
    async (_name, excess, outcome) => {
      const { database, config, root, jobId } = await fixture("validating");
      config.maxOutputDirectoryCount = 2;
      const sourceDirectories = [
        "chapters",
        "chapters/one",
        "figures",
        "styles",
      ];
      await writeSourceArchive(root, jobId, [
        "main.tex",
        ...sourceDirectories.map((directory) => `${directory}/file.tex`),
      ]);
      const renderer = vi
        .spyOn(docker, "spawnRenderer")
        .mockImplementation((_config, _id, _generation, extracted, staging) => {
          // Like the renderer, mirror the Source directories before the build.
          for (const entry of readdirSync(extracted, {
            recursive: true,
            withFileTypes: true,
          }))
            if (entry.isDirectory())
              mkdirSync(
                join(
                  staging,
                  entry.parentPath.slice(extracted.length),
                  entry.name,
                ),
                { recursive: true },
              );
          for (const created of ["previews", "svg", "extra"].slice(
            0,
            2 + excess,
          ))
            mkdirSync(join(staging, created));
          writeFileSync(join(staging, "result.pdf"), "%PDF-1.7\n%%EOF\n");
          writeFileSync(
            join(staging, "compile.log"),
            "Output written on result.pdf\n",
          );
          return {
            containerName: "fixture",
            process: spawn(process.execPath, ["-e", ""], {
              stdio: ["ignore", "pipe", "pipe"],
            }),
          };
        });
      const processing = processJob(
        database,
        config,
        await verifiedWorkerJob(database, root, jobId),
      );
      if (outcome === "rejected") {
        await expect(processing).rejects.toMatchObject({
          code: "OUTPUT_DIRECTORY_LIMIT",
        });
      } else {
        await processing;
        expect(database.jobs.get(jobId)).toMatchObject({ status: "succeeded" });
      }
      expect(
        [...(renderer.mock.calls[0]?.[0].outputSourceDirectories ?? [])].sort(),
      ).toEqual(sourceDirectories);
    },
  );
  it.each([
    ["at", 0, "succeeded"],
    ["above", 1, "rejected"],
  ] as const)(
    "does not count mirrored Source directories in a staged render %s the output directory limit",
    async (_name, excess, outcome) => {
      const { database, config, root, jobId } = await fixture("validating");
      config.maxOutputDirectoryCount = 2;
      const outputs = '["pdf","svg"]';
      database.raw
        .prepare("UPDATE jobs SET outputs_json=? WHERE id=?")
        .run(outputs, jobId);
      const sourceDirectories = [
        "chapters",
        "chapters/one",
        "figures",
        "styles",
      ];
      await writeSourceArchive(root, jobId, [
        "main.tex",
        ...sourceDirectories.map((directory) => `${directory}/file.tex`),
      ]);
      const renderer = vi
        .spyOn(docker, "spawnRenderer")
        .mockImplementation(
          (
            _config,
            _id,
            _generation,
            extracted,
            staging,
            _entrypoint,
            _outputs,
            stage,
          ) => {
            // Like the renderer, mirror the Source directories before each stage.
            for (const entry of readdirSync(extracted, {
              recursive: true,
              withFileTypes: true,
            }))
              if (entry.isDirectory())
                mkdirSync(
                  join(
                    staging,
                    entry.parentPath.slice(extracted.length),
                    entry.name,
                  ),
                  { recursive: true },
                );
            if (stage?.mode === "svg") {
              // The stage itself creates exactly the permitted two directories.
              mkdirSync(join(staging, "svg/objects"), { recursive: true });
              writeFileSync(
                join(staging, "svg/manifest.json"),
                JSON.stringify({
                  schemaVersion: 2,
                  coordinateSystem: {
                    unit: "pdf-point",
                    origin: "top-left",
                    xAxis: "right",
                    yAxis: "down",
                  },
                  objects: [
                    {
                      id: 1,
                      kind: "math",
                      sourceFile: "main.tex",
                      sourceLine: 1,
                      artifact: "svg/objects/math-000001.svg",
                      placementStatus: "unknown",
                      width: 10,
                      height: 10,
                    },
                  ],
                }),
              );
              writeFileSync(
                join(staging, "svg/objects/math-000001.svg"),
                '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><path d="M0 0L1 1"/></svg>',
              );
              writeFileSync(
                join(staging, "compile.log"),
                "SVG stage fixture\n",
              );
            } else {
              for (const created of ["previews", "auxiliary", "extra"].slice(
                0,
                2 + excess,
              ))
                mkdirSync(join(staging, created));
              writeFileSync(join(staging, "previews/page-1.png"), fixturePng);
              writeFileSync(join(staging, "result.pdf"), "%PDF-1.7\n%%EOF\n");
              writeFileSync(
                join(staging, "result.synctex.gz"),
                "fixture source map",
              );
              writeFileSync(
                join(staging, "compile.log"),
                "Output written on result.pdf\n",
              );
            }
            return {
              containerName: "fixture",
              process: spawn(process.execPath, ["-e", ""], {
                stdio: ["ignore", "pipe", "pipe"],
              }),
            };
          },
        );
      const processing = processJob(database, config, {
        ...(await verifiedWorkerJob(database, root, jobId)),
        outputs_json: outputs,
      });
      if (outcome === "rejected") {
        await expect(processing).rejects.toMatchObject({
          code: "OUTPUT_DIRECTORY_LIMIT",
        });
        expect(renderer).toHaveBeenCalledOnce();
      } else {
        await processing;
        expect(database.jobs.get(jobId)).toMatchObject({
          status: "succeeded",
          error_code: null,
        });
        expect(database.outputStages.checkpoint(jobId)).toMatchObject({
          pdf_status: "succeeded",
          svg_status: "succeeded",
          svg_error_code: null,
        });
        for (const path of ["result.pdf", "svg/manifest.json"])
          expect(database.artifacts.getDownloadable(jobId, path)).toBeDefined();
        expect(renderer.mock.calls.map((call) => call[7]?.mode)).toEqual([
          "pdf",
          "svg",
        ]);
      }
      for (const call of renderer.mock.calls)
        expect([...(call[0].outputSourceDirectories ?? [])].sort()).toEqual(
          sourceDirectories,
        );
    },
  );
  describe.each([
    ["an unstaged", '["pdf"]'],
    ["a staged", '["pdf","svg"]'],
  ] as const)(
    "Source directories mirrored into the output of %s render",
    (_path, outputs) => {
      // Twelve files and two directories leave fourteen entries for one stage.
      // A PDF stage always creates ten of its own, so four remain.
      const files = 12,
        directories = 2,
        entries = files + directories,
        remaining =
          entries - rendererStageOutputEntries("main.tex", "lualatex").length;
      async function render(
        sourceDirectoryCount: number,
        backend: "tmpfs" | "project-quota",
      ) {
        const { database, config, root, jobId } = await fixture("validating");
        config.maxOutputFileCount = files;
        config.maxOutputDirectoryCount = directories;
        if (backend === "project-quota") {
          const { outputDisk } = rendererOutputSettings({
            RENDERER_OUTPUT_MODE: backend,
            MAX_OUTPUT_BYTES: String(config.maxOutputBytes),
            MAX_OUTPUT_FILE_COUNT: String(files),
            MAX_OUTPUT_DIRECTORY_COUNT: String(directories),
          });
          config.outputDisk = {
            ...defined(outputDisk),
            filesystem: "ext4",
            pool: join(root, "pool"),
            project: 1,
          };
        }
        database.raw
          .prepare("UPDATE jobs SET outputs_json=? WHERE id=?")
          .run(outputs, jobId);
        await writeSourceArchive(root, jobId, [
          "main.tex",
          ...Array.from(
            { length: sourceDirectoryCount },
            (_, index) => `chapter-${index + 1}/file.tex`,
          ),
        ]);
        const renderer = mirroringRenderer();
        const processing = processJob(database, config, {
          ...(await verifiedWorkerJob(database, root, jobId)),
          outputs_json: outputs,
        });
        return { database, jobId, renderer, processing };
      }
      const stageModes = outputs === '["pdf"]' ? [undefined] : ["pdf", "svg"];

      it.each([
        ["just below", remaining - 1],
        ["at", remaining],
        ["above", remaining + 1],
        ["above all", entries + 1],
      ] as const)(
        "raises the tmpfs inode limit by the mirrored directories for a Source with a directory count %s the entries left to the build (%i)",
        async (_name, sourceDirectoryCount) => {
          const { database, jobId, renderer, processing } = await render(
            sourceDirectoryCount,
            "tmpfs",
          );
          // The simulated stage fits, so the build kept its whole allowance.
          await processing;
          expect(database.jobs.get(jobId)).toMatchObject({
            status: "succeeded",
            error_code: null,
          });
          expect(renderer.mock.calls.map((call) => call[7]?.mode)).toEqual(
            stageModes,
          );
          // The root, the entries the build may create, and the mirrored directories.
          const inodes = 1 + entries + sourceDirectoryCount;
          for (const [
            stageConfig,
            id,
            generation,
            input,
            staging,
            entrypoint,
            stageOutputs,
            stage,
            engine,
          ] of renderer.mock.calls) {
            const args = docker.rendererRunArguments(
              stageConfig,
              id,
              input,
              entrypoint,
              stageOutputs,
              generation,
              stage,
              engine,
              staging,
            );
            expect(
              args.filter((arg) => arg.startsWith("/work/output:")),
            ).toEqual([
              expect.stringMatching(new RegExp(`,nr_inodes=${inodes}$`)),
            ]);
            // The mount check inside the container expects the same limit.
            expect(args[args.lastIndexOf("renderer") + 2]).toBe(String(inodes));
          }
        },
      );
      it.each([
        ["just below", remaining - 1, "succeeded"],
        ["at", remaining, "succeeded"],
        ["above", remaining + 1, "rejected"],
        ["above all", entries + 1, "rejected"],
      ] as const)(
        "on a project quota, a Source with a directory count %s the entries left to the build (%i) is %s",
        async (_name, sourceDirectoryCount, outcome) => {
          const { database, jobId, renderer, processing } = await render(
            sourceDirectoryCount,
            "project-quota",
          );
          if (outcome === "rejected") {
            await expect(processing).rejects.toMatchObject({
              code: "SOURCE_DIRECTORY_LIMIT",
              status: 422,
            });
            // The Job is refused before any stage starts.
            expect(renderer).not.toHaveBeenCalled();
            expect(database.jobs.get(jobId)).toMatchObject({
              status: "validating",
            });
          } else {
            // The simulated stage held every entry a PDF stage creates within
            // the quota, which is not changed for the Job.
            await processing;
            expect(database.jobs.get(jobId)).toMatchObject({
              status: "succeeded",
              error_code: null,
            });
            expect(renderer.mock.calls.map((call) => call[7]?.mode)).toEqual(
              stageModes,
            );
            for (const call of renderer.mock.calls)
              expect(call[0].outputDisk?.inodes).toBe(entries + 2);
          }
        },
      );
    },
  );
  it("removes extracted work and staging when ZIP validation fails", async () => {
    const { database, config, root, jobId } = await fixture("validating");
    const input = join(root, "jobs", jobId, "input");
    await mkdir(input, { recursive: true });
    await writeFile(join(input, "source.zip"), "not a zip");

    await expect(
      processJob(
        database,
        config,
        await verifiedWorkerJob(database, root, jobId),
      ),
    ).rejects.toThrow(/zip|central directory/i);

    expect(await pathExists(join(root, "jobs", jobId, "attempts", "1"))).toBe(
      false,
    );

    await expect(pathExists(join(root, "jobs", jobId, "work"))).resolves.toBe(
      false,
    );
    await expect(
      pathExists(join(root, "jobs", jobId, "staging")),
    ).resolves.toBe(false);
  });

  it("does not retain failure artifacts after a concurrent cancellation", async () => {
    const { database, config, root, jobId } = await fixture("canceled");

    await recordFailure(
      database,
      config,
      workerJob(jobId),
      "validation stopped after cancellation",
      "RENDERER_FAILED",
      "failed",
    );

    expect(database.jobs.get(jobId)?.status).toBe("canceled");
    expect(database.artifacts.listDownloadable(jobId)).toEqual([]);
    await expect(pathExists(join(root, "jobs", jobId, "output"))).resolves.toBe(
      false,
    );
  });

  it("records failure output_size as the exact published artifact total", async () => {
    const { database, config, root, jobId } = await fixture("validating");
    await recordFailure(
      database,
      config,
      workerJob(jobId),
      "source validation failed",
      "ZIP_INVALID",
      "rejected",
    );
    const output = join(root, "jobs", jobId, "outputs", "1"),
      artifacts = database.artifacts.listDownloadable(jobId),
      total = artifacts.reduce((sum, artifact) => sum + artifact.size, 0);
    expect(database.jobs.get(jobId)?.output_size).toBe(total);
    await expect(directorySize(output)).resolves.toBe(total);
  });

  it.each(["ENOSPC", "EDQUOT"])(
    "commits a fenced failure when %s prevents writing diagnostic files",
    async (code) => {
      const { database, config, root, jobId } = await fixture("validating");
      vi.mocked(fs.mkdir).mockRejectedValueOnce(
        Object.assign(new Error("No storage"), { code }),
      );
      await recordFailure(
        database,
        config,
        workerJob(jobId),
        "No storage",
        "INSUFFICIENT_STORAGE",
        "failed",
      );
      expect(database.jobs.get(jobId)).toMatchObject({
        status: "failed",
        error_code: "INSUFFICIENT_STORAGE",
        output_size: 0,
        lease_owner: null,
      });
      expect(database.artifacts.listDownloadable(jobId)).toEqual([]);
      expect(await pathExists(join(root, "jobs", jobId, "outputs", "1"))).toBe(
        false,
      );
    },
  );

  it("removes its uncommitted output if the final DB transaction rolls back", async () => {
    const { database, config, root, jobId } = await fixture("validating");
    const legacy = join(root, "jobs", jobId, "output");
    await mkdir(legacy, { recursive: true });
    await writeFile(join(legacy, "compile.log"), "legacy stays intact");
    vi.spyOn(database, "audit").mockImplementation(() => {
      throw new Error("fixture DB rollback");
    });
    await expect(
      recordFailure(
        database,
        config,
        workerJob(jobId),
        "failure",
        "FAILED",
        "failed",
      ),
    ).rejects.toThrow("fixture DB rollback");
    expect(database.artifacts.listDownloadable(jobId)).toEqual([]);
    expect(database.jobs.get(jobId)?.status).toBe("validating");
    expect(await pathExists(join(root, "jobs", jobId, "outputs", "1"))).toBe(
      false,
    );
    expect(await fs.readFile(join(legacy, "compile.log"), "utf8")).toBe(
      "legacy stays intact",
    );
  });

  it.each([false, true])(
    "a stale writer cannot replace a newer published generation (failure=%s)",
    async (failure) => {
      const { database, config, root, jobId } = await fixture("validating");
      const input = join(root, "jobs", jobId, "input");
      await mkdir(input, { recursive: true });
      const zip = new yazl.ZipFile();
      const writing = pipeline(
        zip.outputStream,
        createWriteStream(join(input, "source.zip")),
      );
      zip.addBuffer(Buffer.from("test"), "main.tex");
      zip.end();
      await writing;
      const inputJob = await verifiedWorkerJob(database, root, jobId);
      vi.spyOn(docker, "spawnRenderer").mockImplementation(
        (_config, _id, generation, _extracted, staging) => {
          writeFileSync(
            join(staging, "compile.log"),
            `generation ${generation}\n`,
          );
          return {
            containerName: "fixture",
            process: spawn(process.execPath, ["-e", "process.exit(1)"], {
              stdio: ["ignore", "pipe", "pipe"],
            }),
          };
        },
      );
      const { rename } =
        await vi.importActual<typeof import("node:fs/promises")>(
          "node:fs/promises",
        );
      let resume!: () => void, paused!: () => void;
      const gate = new Promise<void>((resolve) => {
        resume = resolve;
      });
      const reached = new Promise<void>((resolve) => {
        paused = resolve;
      });
      vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
        if (
          from ===
          join(
            root,
            "jobs",
            jobId,
            "attempts",
            failure ? "1-failure" : "1",
            "output",
          )
        ) {
          paused();
          await gate;
        }
        await rename(from, to);
      });
      const old = failure
        ? recordFailure(
            database,
            config,
            workerJob(jobId),
            "old failure",
            "FAILED",
            "failed",
          )
        : processJob(database, config, inputJob);
      try {
        await reached;
        database.raw
          .prepare(
            "UPDATE jobs SET lease_generation=2,lease_owner='worker_new',status='validating' WHERE id=?",
          )
          .run(jobId);
        await processJob(
          database,
          { ...config, workerId: "worker_new" },
          { ...inputJob, lease_generation: 2 },
        );
        const row = database.artifacts.getDownloadable(jobId, "compile.log");
        if (row === undefined)
          throw new Error("New generation artifact is missing");
        expect(row.storage_generation).toBe(2);
        expect(await fs.readFile(artifactStoragePath(root, row), "utf8")).toBe(
          "generation 2\n",
        );
        resume();
        await old;
        expect(
          database.artifacts.getDownloadable(jobId, "compile.log"),
        ).toEqual(row);
        expect(await fs.readFile(artifactStoragePath(root, row), "utf8")).toBe(
          "generation 2\n",
        );
        expect(
          await pathExists(join(root, "jobs", jobId, "outputs", "1")),
        ).toBe(false);
      } finally {
        resume();
        await old;
      }
    },
  );
});

// Like the renderer, mirror the Source directories and create what the
// requested stage always creates. Like the output filesystem, refuse a stage
// that holds more entries than its inode limit allows.
function mirroringRenderer() {
  return vi
    .spyOn(docker, "spawnRenderer")
    .mockImplementation(
      (
        config,
        id,
        generation,
        extracted,
        staging,
        entrypoint = "main.tex",
        outputs,
        stage,
        engine,
      ) => {
        for (const entry of readdirSync(extracted, {
          recursive: true,
          withFileTypes: true,
        }))
          if (entry.isDirectory())
            mkdirSync(
              join(
                staging,
                entry.parentPath.slice(extracted.length),
                entry.name,
              ),
              { recursive: true },
            );
        if (stage?.mode === "svg") {
          mkdirSync(join(staging, "svg/objects"), { recursive: true });
          writeFileSync(
            join(staging, "svg/manifest.json"),
            JSON.stringify({
              schemaVersion: 2,
              coordinateSystem: {
                unit: "pdf-point",
                origin: "top-left",
                xAxis: "right",
                yAxis: "down",
              },
              objects: [
                {
                  id: 1,
                  kind: "math",
                  sourceFile: "main.tex",
                  sourceLine: 1,
                  artifact: "svg/objects/math-000001.svg",
                  placementStatus: "unknown",
                  width: 10,
                  height: 10,
                },
              ],
            }),
          );
          writeFileSync(
            join(staging, "svg/objects/math-000001.svg"),
            '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><path d="M0 0L1 1"/></svg>',
          );
          writeFileSync(join(staging, "compile.log"), "SVG stage fixture\n");
        } else {
          const contents: Record<string, string | Buffer> = {
            "previews/page-1.png": fixturePng,
            ".preview-info.json": '{"schemaVersion":1,"pages":1,"dpi":150}\n',
            "compile.log": "Output written on result.pdf\n",
            "result.pdf": "%PDF-1.7\n%%EOF\n",
            "result.synctex.gz": "fixture source map",
          };
          for (const entry of rendererStageOutputEntries(
            entrypoint,
            engine ?? "lualatex",
          ))
            if (entry === "previews") mkdirSync(join(staging, entry));
            else writeFileSync(join(staging, entry), contents[entry] ?? "");
        }
        const mount = docker
          .rendererRunArguments(
            config,
            id,
            extracted,
            entrypoint,
            outputs,
            generation,
            stage,
            engine,
            staging,
          )
          .find((argument) => argument.startsWith("/work/output:"));
        // A quota also holds the pool root and the stage directory; a tmpfs
        // holds its own root.
        const limit = config.outputDisk
          ? config.outputDisk.inodes - 2
          : Number(defined(/,nr_inodes=(\d+)$/.exec(defined(mount)))[1]) - 1;
        if (readdirSync(staging, { recursive: true }).length > limit)
          throw new Error("Output inode limit reached");
        return {
          containerName: "fixture",
          process: spawn(process.execPath, ["-e", ""], {
            stdio: ["ignore", "pipe", "pipe"],
          }),
        };
      },
    );
}

async function writeSourceArchive(
  root: string,
  jobId: string,
  files: readonly string[],
) {
  const input = join(root, "jobs", jobId, "input");
  await mkdir(input, { recursive: true });
  const archive = new yazl.ZipFile();
  const writing = pipeline(
    archive.outputStream,
    createWriteStream(join(input, "source.zip")),
  );
  for (const file of files) archive.addBuffer(Buffer.from("test"), file);
  archive.end();
  await writing;
}

async function fixture(
  status: "validating" | "canceled" | "queued",
  { persistent = false } = {},
): Promise<{
  database: RendererDatabase;
  config: WorkerConfig;
  root: string;
  jobId: string;
}> {
  vi.spyOn(docker, "dockerStopVerified").mockResolvedValue();
  const root = await mkdtemp(join(tmpdir(), "latex-worker-cleanup-"));
  temporaryRoots.push(root);
  const databasePath = persistent ? join(root, "test.sqlite3") : ":memory:";
  const database = new RendererDatabase(databasePath);
  databases.push(database);
  database.migrate();
  const timestamp = "2026-08-11T00:00:00.000Z";
  const jobId = `job_${"a".repeat(32)}`;
  database.raw
    .prepare(
      `INSERT INTO users
      (id,access_subject,email,display_name,role,status,security_version,created_by,created_at,updated_at)
      VALUES ('user','subject','user@example.test','User','user','active',1,'test',?,?)`,
    )
    .run(timestamp, timestamp);
  database.raw
    .prepare(
      `INSERT INTO service_accounts
      (id,owner_user_id,name,client_type,status,security_version,created_at,updated_at)
      VALUES ('service','user','Service','generic','active',1,?,?)`,
    )
    .run(timestamp, timestamp);
  database.raw
    .prepare(
      `INSERT INTO api_keys
      (id,service_account_id,name,prefix,secret_hash,pepper_id,scopes_json,created_at,created_by)
      VALUES ('key','service','Key','prefix','hash','v1','["render:create"]',?,'test')`,
    )
    .run(timestamp);
  database.raw
    .prepare(
      `INSERT INTO jobs
      (id,user_id,service_account_id,api_key_id,status,renderer_version,source_size,source_sha256,created_at,updated_at,lease_owner,lease_generation)
      VALUES (?,'user','service','key',?,'renderer',9,?,?,?,'worker_test',1)`,
    )
    .run(jobId, status, "0".repeat(64), timestamp, timestamp);
  return {
    database,
    root,
    jobId,
    config: {
      databasePath,
      storageRoot: root,
      image: `sha256:${"0".repeat(64)}`,
      workerId: "worker_test",
      seccompProfile: "/nonexistent/seccomp.json",
      apparmorProfile: undefined,
      maxUploadBytes: 20 * 1024 * 1024,
      maxExtractedBytes: 100 * 1024 * 1024,
      maxFileCount: 500,
      maxZipEntries: 1_000,
      maxOutputBytes: 200 * 1024 * 1024,
      maxOutputFileCount: 2_000,
      maxOutputDirectoryCount: 200,
      maxLogBytes: 10 * 1024 * 1024,
      maxSvgObjects: 200,
      maxSvgBytes: 10 * 1024 * 1024,
      maxSvgTotalBytes: 100 * 1024 * 1024,
      svgConversionTimeoutSeconds: 120,
      containerUid: 10_000,
      containerGid: 10_000,
      jobTimeoutMs: 420_000,
    },
  };
}

function workerJob(jobId: string) {
  return {
    id: jobId,
    source_size: 9,
    source_sha256: "0".repeat(64),
    status: "validating",
    source_id: null,
    source_storage_key: null,
    entrypoint: "main.tex",
    engine: "lualatex" as const,
    outputs_json: '["pdf"]',
    lease_generation: 1,
  };
}

async function pathExists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}
