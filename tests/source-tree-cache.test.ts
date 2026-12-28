import { defined } from "./helpers/assert-defined.js";
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  sourcePipelineFixture,
  pipelineDocument,
} from "./helpers/source-pipeline.js";
import {
  prepareSourceInput,
  collectSourceTrees,
  recoverSourceTreeReaders,
} from "../apps/renderer-worker/src/source-tree-cache.js";
import * as docker from "../apps/renderer-worker/src/docker.js";
import { recoverStaleLeases } from "../apps/renderer-worker/src/recovery.js";
import {
  identifyDraftWorkCache,
  loadDraftWorkCache,
  storeDraftWorkCache,
} from "../apps/renderer-worker/src/draft-work-cache.js";
import {
  defaultRenderEngine,
  renderManifestInputFileBytesLimit,
  renderManifestInputFileLimit,
  type RenderEngine,
} from "../packages/contracts/src/index.js";
import { zipFiles } from "../packages/renderer-core/src/index.js";
import { sha256Hex } from "../packages/shared/src/index.js";
import {
  ProjectDraftOperations,
  ProjectOperations,
  RendererDatabase,
  type SourceTreeRow,
} from "@latex-renderer/database";
afterEach(() => vi.restoreAllMocks());
const identity = {
  userId: "pipeline_user",
  scopes: ["mcp:render", "mcp:read"] as const,
};
async function fixture() {
  const f = await sourcePipelineFixture();
  try {
    Object.assign(f.config, {
      sourceTreeMaxBytes: 2 * 1024 ** 2,
      sourceTreeUserMaxBytes: 1024 ** 2,
      maxUserStorageBytes: 20 * 1024 ** 2,
      sourceTreeTtlMs: 60000,
    });
    const source = await f.renders.createSource(identity, [
      { path: "main.tex", text: pipelineDocument() },
      { path: "other.tex", text: pipelineDocument(1, "Other") },
    ]);
    const next = async (entrypoint = "main.tex", selectedSource = source) => {
      const job = await f.renders.createRender(identity, {
        sourceId: selectedSource.id,
        entrypoint,
      });
      const claimed = f.database.worker.claimNext(
        f.config.workerId,
        new Date().toISOString(),
        new Date(Date.now() + 30000).toISOString(),
      );
      if (!claimed || claimed.id !== job.id)
        throw new Error("Missing fixture claim");
      const destination = join(f.root, `input-${job.id}`);
      return {
        job: claimed,
        destination,
        prepare: () =>
          prepareSourceInput(
            f.database,
            f.config,
            claimed,
            join(f.storage, "sources", selectedSource.id, "source.zip"),
            destination,
          ),
      };
    };
    const rows = () =>
      f.database.raw
        .prepare("SELECT * FROM source_trees ORDER BY id")
        .all() as unknown as SourceTreeRow[];
    return { ...f, source, next, rows };
  } catch (error) {
    await f.close();
    throw error;
  }
}
describe("bounded owner-bound Source input reuse (fixture renderer, no Docker)", () => {
  it.skipIf(process.platform !== "linux")(
    "recovers an unpublished receipt and keeps only the newest waiting Draft after restart",
    async () => {
      const f = await fixture();
      const inspect = vi
        .spyOn(docker, "runDocker")
        .mockRejectedValueOnce(new Error("daemon unavailable"))
        .mockResolvedValue("");
      try {
        const actor = {
          userId: identity.userId,
          type: "user",
          id: identity.userId,
        };
        const project = new ProjectOperations(f.database).create(
          actor,
          "Recovery",
        );
        const draft = await f.renders.startSharedDraft(identity, project.id);
        const { jobId } = f.renders.queueSharedDraftPreview(
          identity,
          project.id,
          draft.version,
        );
        const time = "2000-01-01T00:00:00.000Z";
        const job = defined(f.database.worker.claimNext("old", time, time));
        expect(job.id).toBe(jobId);
        f.database.worker.transitionOwned(
          jobId,
          "old",
          job.lease_generation,
          ["validating"],
          "running",
          time,
        );
        const output = join(
          f.storage,
          "jobs",
          jobId,
          "outputs",
          String(job.lease_generation),
        );
        const staging = join(
          f.storage,
          "jobs",
          jobId,
          "attempts",
          String(job.lease_generation),
          "staging",
        );
        await mkdir(output, { recursive: true });
        await mkdir(staging, { recursive: true });
        await writeFile(join(staging, ".input-checks"), "1");
        await writeFile(join(output, "result.pdf"), "uncommitted");
        const key = {
          userId: identity.userId,
          projectId: project.id,
          version: draft.version,
          key: "a".repeat(64),
        };
        f.config.draftWorkCacheBytes = 1024;
        expect(
          await storeDraftWorkCache(
            f.database,
            f.config,
            key,
            job,
            staging,
            output,
          ),
        ).toBe(true);
        const edit = await f.renders.draftFiles.saveDraftText(
          actor,
          project.id,
          draft.version,
          "main.tex",
          pipelineDocument(),
        );
        const latest = f.renders.queueSharedDraftPreview(
          identity,
          project.id,
          edit.version,
        );
        const restarted = new RendererDatabase(f.config.databasePath);
        try {
          const usage = () =>
            restarted.jobs.storageBreakdownForUser(identity.userId);
          await recoverStaleLeases(restarted, f.config);
          expect(usage().draftCacheBytes).toBe(1);
          expect(await readFile(join(output, "result.pdf"), "utf8")).toBe(
            "uncommitted",
          );
          expect(restarted.drafts.renderInput(jobId)?.files).toHaveLength(1);
          expect(restarted.worker.claimNext("new", time, time)).toBeUndefined();
          expect(
            await loadDraftWorkCache(restarted, f.config, {
              ...key,
              version: edit.version,
            }),
          ).toBe("seed_unavailable");
          restarted.raw
            .prepare("UPDATE jobs SET lease_expires_at=? WHERE id=?")
            .run(time, jobId);
          await recoverStaleLeases(restarted, f.config);
          expect(inspect).toHaveBeenCalledTimes(2);
          expect(restarted.jobs.get(jobId)).toMatchObject({
            status: "canceled",
            error_code: "DRAFT_SUPERSEDED",
            lease_owner: null,
          });
          expect(restarted.drafts.renderInput(jobId)?.files).toEqual([]);
          expect(
            restarted.artifacts.getDownloadable(jobId, "result.pdf"),
          ).toBeUndefined();
          for (const path of [output, staging])
            await expect(lstat(path)).rejects.toMatchObject({ code: "ENOENT" });
          expect(usage()).toMatchObject({
            draftCacheBytes: 0,
            reservedOutputBytes: defined(restarted.jobs.get(latest.jobId))
              .reserved_output_bytes,
          });
          expect(restarted.worker.claimNext("new", time, time)?.id).toBe(
            latest.jobId,
          );
          expect(restarted.projects.revisionCount(project.id)).toBe(0);
        } finally {
          restarted.close();
        }
      } finally {
        inspect.mockRestore();
        await f.close();
      }
    },
  );

  it("seeds only committed owner-bound Draft builds and falls back after a preamble, Runtime or file change", async () => {
    const f = await fixture();
    try {
      const runtime = "sha256:" + "1".repeat(64);
      f.config.image = runtime;
      f.config.draftWorkCacheBytes = 1024 ** 2;
      const actor = {
        userId: identity.userId,
        type: "user",
        id: identity.userId,
      };
      const projects = new ProjectOperations(f.database);
      const drafts = new ProjectDraftOperations(f.database);
      const project = projects.create(actor, "Warm preview");
      projects.attachRevision(actor, {
        projectId: project.id,
        sourceId: f.source.id,
        entrypoint: "main.tex",
        displayName: "Initial",
        originalFilename: "preview.zip",
        outputs: ["pdf"],
      });
      let draft = drafts.open(actor, project.id);
      const original = await f.renders.createRender(identity, {
        sourceId: f.source.id,
        entrypoint: "main.tex",
      });
      const principal = defined(f.database.jobs.get(original.id));
      f.database.raw
        .prepare("UPDATE jobs SET status='canceled' WHERE id=?")
        .run(original.id);
      const claim = async () => {
        const created = drafts.queuePreview(actor, project.id, draft.version, {
          serviceAccountId: principal.service_account_id,
          apiKeyId: principal.api_key_id,
          rendererVersion: "fixture",
          runtime,
          maxOutputBytes: 1024,
          maxQueueLength: 100,
          maxUserStorageBytes: 1024 ** 3,
        });
        const time = new Date().toISOString();
        const job = defined(
          f.database.worker.claimNext(
            f.config.workerId,
            time,
            new Date(Date.now() + 30000).toISOString(),
          ),
        );
        expect(job.id).toBe(created.jobId);
        const path = join(f.root, `preview-${job.id}`);
        await prepareSourceInput(
          f.database,
          f.config,
          job,
          "/unused.zip",
          path,
        );
        f.database.raw
          .prepare(
            "UPDATE jobs SET status='running',runtime_digest=? WHERE id=?",
          )
          .run(runtime, job.id);
        return {
          job,
          time,
          path,
          key: defined(
            await identifyDraftWorkCache(f.database, f.config, job, path),
          ),
        };
      };
      const first = await claim();
      const staging = join(f.root, "work-cache-staging");
      const output = join(
        f.storage,
        "jobs",
        first.job.id,
        "outputs",
        String(first.job.lease_generation),
      );
      await mkdir(staging);
      await mkdir(output, { recursive: true });
      await writeFile(join(staging, ".input-checks"), "1");
      for (const extension of [
        "fdb_latexmk",
        "fls",
        "aux",
        "toc",
        "lof",
        "lot",
        "out",
        "bbl",
        "pdf",
      ])
        await writeFile(
          join(staging, "main." + extension),
          "old generated content",
        );
      const store = () =>
        storeDraftWorkCache(
          f.database,
          { ...f.config, maxUserStorageBytes: 1 },
          first.key,
          first.job,
          staging,
          output,
        );
      expect(await store()).toBe(false);
      f.database.settings.setUserLimit(
        actor.userId,
        "max_user_storage_bytes",
        100 * 1024 ** 2,
        true,
      );
      expect(await store()).toBe(true);
      f.database.settings.setUserLimit(
        actor.userId,
        "max_user_storage_bytes",
        undefined,
        false,
      );
      const reader = { ...first.key, version: first.key.version + 1 };
      const load = (key = reader) =>
        loadDraftWorkCache(f.database, f.config, key);
      expect(await load()).toBe("seed_unavailable");
      f.database.artifacts.insert({
        id: "draft-pdf",
        job_id: first.job.id,
        type: "pdf",
        relative_path: "result.pdf",
        storage_generation: first.job.lease_generation,
        size: 5,
        sha256: "1".repeat(64),
        created_at: first.time,
      });
      f.database.raw
        .prepare(
          "UPDATE jobs SET status='succeeded',lease_owner=NULL,completed_at=? WHERE id=?",
        )
        .run(first.time, first.job.id);
      expect(await load({ ...reader, userId: "pipeline_other" })).toBe(
        "seed_unavailable",
      );
      expect(
        await load({ ...reader, projectId: "not-the-owner-project" }),
      ).toBe("seed_unavailable");
      draft = await f.renders.draftFiles.saveDraftText(
        actor,
        project.id,
        draft.version,
        "main.tex",
        pipelineDocument(1, "Edited"),
      );
      const second = await claim();
      expect(second.key.key).toBe(first.key.key);
      expect(await load(second.key)).toBe("loaded");
      const stored = join(output, ".draft-work");
      expect(await readdir(stored)).toEqual([".input-checks"]);
      expect(await readFile(join(stored, ".input-checks"), "utf8")).toBe("1");
      await writeFile(join(stored, ".input-checks"), "corrupted");
      expect(await load(second.key)).toBe("seed_invalid");
      const newRuntime = await identifyDraftWorkCache(
        f.database,
        { ...f.config, image: "sha256:" + "2".repeat(64) },
        second.job,
        second.path,
      );
      expect(newRuntime?.key).not.toBe(first.key.key);
      expect(
        await storeDraftWorkCache(
          f.database,
          { ...f.config, draftWorkCacheBytes: 7 },
          second.key,
          second.job,
          staging,
          output,
        ),
      ).toBe(false);
      f.database.raw
        .prepare(
          "DELETE FROM job_draft_input_files WHERE job_id=? AND path='other.tex'",
        )
        .run(second.job.id);
      const withoutAttachment = await identifyDraftWorkCache(
        f.database,
        f.config,
        second.job,
        second.path,
      );
      expect(withoutAttachment?.key).not.toBe(first.key.key);
      await writeFile(
        join(second.path, "main.tex"),
        "% preamble changed\n" + pipelineDocument(1, "Edited"),
      );
      expect(
        (
          await identifyDraftWorkCache(
            f.database,
            f.config,
            second.job,
            second.path,
          )
        )?.key,
      ).not.toBe(withoutAttachment?.key);
      f.database.raw
        .prepare(
          "UPDATE jobs SET status='deleting',deletion_status='pending' WHERE id=?",
        )
        .run(first.job.id);
      expect(await load(second.key)).toBe("seed_unavailable");
      expect(
        f.database.artifacts.hasActiveTransfers(first.job.id, second.time),
      ).toBe(false);
    } finally {
      await f.close();
    }
  });

  it("keeps completed PDFs and working seeds separate when the same Draft switches engines", async () => {
    const f = await sourcePipelineFixture({}, { listenForHttp: false });
    try {
      f.config.draftWorkCacheBytes = 1024 ** 2;
      const actor = {
        userId: identity.userId,
        type: "user",
        id: identity.userId,
      };
      const source = await f.renders.createSource(identity, [
        { path: "main.tex", text: pipelineDocument(1, "Original") },
      ]);
      const original = await f.renders.createRender(identity, {
        sourceId: source.id,
        entrypoint: "main.tex",
      });
      const principal = defined(f.database.jobs.get(original.id));
      f.database.raw
        .prepare("UPDATE jobs SET status='canceled' WHERE id=?")
        .run(principal.id);
      const projects = new ProjectOperations(f.database);
      const drafts = new ProjectDraftOperations(f.database);
      const project = projects.create(actor, "Engine switch");
      projects.attachRevision(actor, {
        projectId: project.id,
        sourceId: source.id,
        entrypoint: "main.tex",
        displayName: "Original",
        originalFilename: "main.tex",
        outputs: ["pdf"],
      });
      let draft = drafts.open(actor, project.id);
      const queue = () =>
        drafts.queuePreview(actor, project.id, draft.version, {
          serviceAccountId: principal.service_account_id,
          apiKeyId: principal.api_key_id,
          rendererVersion: "fixture",
          runtime: f.config.image,
          maxOutputBytes: f.config.maxOutputBytes,
          maxQueueLength: 100,
          maxUserStorageBytes: 1024 ** 3,
        });
      const render = async (engine: RenderEngine, warm: boolean) => {
        const request = queue();
        expect(request.reused).toBe(false);
        await f.runNext();
        const job = defined(f.database.jobs.get(request.jobId));
        expect(job).toMatchObject({ status: "succeeded", engine });
        const call = defined(vi.mocked(docker.spawnRenderer).mock.lastCall);
        expect(call[1]).toBe(job.id);
        expect(call[8]).toBe(engine);
        expect(call[7]?.reuseInputChecks === true).toBe(warm);
        return job;
      };

      const lua = await render(defaultRenderEngine, false);
      draft = drafts.update(actor, project.id, {
        version: draft.version,
        engine: "xelatex",
        files: [],
      });
      const xe = await render("xelatex", false);
      expect(xe.source_sha256).toBe(lua.source_sha256);
      expect(queue()).toMatchObject({ jobId: xe.id, reused: true });

      draft = drafts.update(actor, project.id, {
        version: draft.version,
        engine: defaultRenderEngine,
        files: [],
      });
      expect(queue()).toMatchObject({ jobId: lua.id, reused: true });
      draft = await f.renders.draftFiles.saveDraftText(
        actor,
        project.id,
        draft.version,
        "main.tex",
        pipelineDocument(1, "Edited"),
      );
      await render(defaultRenderEngine, true);
    } finally {
      await f.close();
    }
  });

  it("materializes the frozen preview instead of reusing edited files or the original Source tree", async () => {
    const f = await fixture();
    try {
      const actor = {
        userId: identity.userId,
        type: "user",
        id: identity.userId,
      };
      const projects = new ProjectOperations(f.database),
        drafts = new ProjectDraftOperations(f.database);
      const project = projects.create(actor, "Preview");
      projects.attachRevision(actor, {
        projectId: project.id,
        sourceId: f.source.id,
        entrypoint: "main.tex",
        displayName: "Initial",
        originalFilename: "source.zip",
        outputs: ["pdf"],
      });
      let draft = drafts.open(actor, project.id);
      draft = await f.renders.draftFiles.saveDraftText(
        actor,
        project.id,
        draft.version,
        "notes.bib",
        "frozen",
      );
      const principalJob = await f.renders.createRender(identity, {
        sourceId: f.source.id,
        entrypoint: "main.tex",
      });
      const principal = defined(f.database.jobs.get(principalJob.id));
      f.database.raw
        .prepare("UPDATE jobs SET status='canceled' WHERE id=?")
        .run(principalJob.id);
      const preview = drafts.queuePreview(actor, project.id, draft.version, {
        serviceAccountId: principal.service_account_id,
        apiKeyId: principal.api_key_id,
        rendererVersion: "fixture",
        runtime: f.config.image,
        maxOutputBytes: 1024,
        maxQueueLength: 100,
        maxUserStorageBytes: 1024 ** 3,
      });
      await f.renders.draftFiles.saveDraftText(
        actor,
        project.id,
        draft.version,
        "notes.bib",
        "new text",
      );
      const job = defined(
        f.database.worker.claimNext(
          f.config.workerId,
          new Date().toISOString(),
          new Date(Date.now() + 60000).toISOString(),
        ),
      );
      expect(job.id).toBe(preview.jobId);
      const destination = join(f.root, "preview-input");
      const prepared = await prepareSourceInput(
        f.database,
        f.config,
        job,
        "/unused.zip",
        destination,
      );
      expect(prepared).toMatchObject({ input: destination, hit: false });
      expect(await readFile(join(destination, "main.tex"), "utf8")).toBe(
        pipelineDocument(),
      );
      expect(await readFile(join(destination, "notes.bib"), "utf8")).toBe(
        "frozen",
      );
      expect(await f.renders.renderManifest(identity, job.id)).toMatchObject({
        inputKind: "draft_manifest",
        inputFiles: {
          files: [
            { path: "main.tex", sha256: sha256Hex(pipelineDocument()) },
            { path: "notes.bib", sha256: sha256Hex("frozen") },
            {
              path: "other.tex",
              sha256: sha256Hex(pipelineDocument(1, "Other")),
            },
          ],
          truncated: false,
        },
      });
      expect(f.rows()).toEqual([]);

      const file = defined(
        f.database.drafts
          .renderInput(job.id)
          ?.files.find(({ path }) => path === "notes.bib"),
      );
      await writeFile(
        join(f.storage, file.storage_key),
        Buffer.alloc(file.size),
      );
      await expect(
        prepareSourceInput(
          f.database,
          f.config,
          job,
          "/unused.zip",
          join(f.root, "second-input"),
        ),
      ).rejects.toMatchObject({
        code: "SOURCE_CHECKSUM_INVALID",
      });
    } finally {
      await f.close();
    }
  });
  it("collects unpinned inputs after lowering the configured budget without starting another Job", async () => {
    const f = await fixture();
    try {
      const a = await f.next(),
        first = await a.prepare();
      await collectSourceTrees(f.database.raw, f.storage, false, 32, 0);
      expect(f.rows()).toHaveLength(1);
      first.release();
      await collectSourceTrees(f.database.raw, f.storage, false, 32, 0);
      expect(f.rows()).toHaveLength(0);
    } finally {
      await f.close();
    }
  });
  it("collects an unpinned owner's excess after lowering only the user cache limit", async () => {
    const f = await fixture();
    try {
      const a = await f.next(),
        first = await a.prepare(),
        row = defined(f.rows()[0]);
      const collect = () =>
        collectSourceTrees(
          f.database.raw,
          f.storage,
          false,
          32,
          f.config.sourceTreeMaxBytes,
          row.reserved_bytes - 1,
        );
      await collect();
      expect(f.rows()).toHaveLength(1);
      first.release();
      await collect();
      expect(f.rows()).toHaveLength(0);
      await expect(lstat(first.input)).rejects.toMatchObject({
        code: "ENOENT",
      });
    } finally {
      await f.close();
    }
  });
  it("enforces the lowered aggregate owner budget when individual inputs still fit", async () => {
    const f = await fixture();
    try {
      const a = await f.next(),
        first = await a.prepare();
      const other = await f.renders.createSource(identity, [
        { path: "main.tex", text: pipelineDocument(1, "Another Source") },
      ]);
      const b = await f.next("main.tex", other),
        second = await b.prepare(),
        rows = f.rows();
      expect(rows).toHaveLength(2);
      const cap = Math.max(...rows.map((row) => row.reserved_bytes));
      expect(
        rows.reduce((sum, row) => sum + row.reserved_bytes, 0),
      ).toBeGreaterThan(cap);
      first.release();
      second.release();
      await collectSourceTrees(
        f.database.raw,
        f.storage,
        false,
        32,
        f.config.sourceTreeMaxBytes,
        cap,
      );
      expect(f.rows()).toHaveLength(1);
      expect(defined(f.rows()[0]).reserved_bytes).toBeLessThanOrEqual(cap);
    } finally {
      await f.close();
    }
  });
  it("promotes without duplicating per-Job input and reuses bytes/names/modes for another entrypoint", async () => {
    const f = await fixture();
    try {
      const a = await f.next(),
        first = await a.prepare(),
        before = await lstat(join(first.input, "main.tex")),
        row = defined(f.rows()[0]);
      expect(first.hit).toBe(false);
      expect(first.input).not.toBe(a.destination);
      await expect(lstat(a.destination)).rejects.toMatchObject({
        code: "ENOENT",
      });
      expect(
        f.database.jobs.storageUsageForUser(identity.userId),
      ).toBeGreaterThanOrEqual(row.reserved_bytes);
      const b = await f.next("other.tex"),
        second = await b.prepare();
      expect(second.hit).toBe(true);
      expect(second.input).toBe(first.input);
      expect(await lstat(join(second.input, "main.tex"))).toMatchObject({
        ino: before.ino,
        mode: before.mode,
        mtimeMs: before.mtimeMs,
        nlink: 1,
      });
      const args = docker.rendererRunArguments(
        f.config,
        b.job.id,
        second.input,
        b.job.entrypoint,
        ["pdf"],
        b.job.lease_generation,
      );
      expect(args).toContain(
        `type=bind,src=${first.input},dst=/work/input,readonly`,
      );
      expect(f.database.sourceTrees.readers()).toHaveLength(2);
      await collectSourceTrees(f.database.raw, f.storage, true);
      expect(f.rows()).toHaveLength(1);
      first.release();
      second.release();
      second.release();
      expect(defined(f.rows()[0]).expires_at).toBe(row.expires_at);
      await collectSourceTrees(f.database.raw, f.storage, true);
      expect(f.rows()).toHaveLength(0);
      await expect(lstat(first.input)).rejects.toMatchObject({
        code: "ENOENT",
      });
      const inputFiles = {
        files: [
          { path: "main.tex", sha256: sha256Hex(pipelineDocument()) },
          {
            path: "other.tex",
            sha256: sha256Hex(pipelineDocument(1, "Other")),
          },
        ],
        truncated: false,
      };
      expect(
        (await f.renders.renderManifest(identity, a.job.id)).inputFiles,
      ).toEqual(inputFiles);
      expect(
        (await f.renders.renderManifest(identity, b.job.id)).inputFiles,
      ).toEqual(inputFiles);
      const usage = f.database.jobs.storageBreakdownForUser(identity.userId);
      expect(usage.jobAndReservationBytes - usage.reservedOutputBytes).toBe(
        2 * Buffer.byteLength(JSON.stringify(inputFiles)),
      );
    } finally {
      await f.close();
    }
  });
  it.each([false, true])(
    "bounds archived inputs with truncation set to %s",
    async (truncated) => {
      const f = await fixture();
      try {
        f.config.sourceTreeMaxBytes = 0;
        const files = [
          { path: "main.tex", text: pipelineDocument() },
          ...Array.from(
            { length: renderManifestInputFileLimit - 1 },
            (_, index) => ({
              path: `parts/${String(index).padStart(3, "0")}.tex`,
              text: `Chapter ${index}`,
            }),
          ),
        ];
        const archiveFiles = [
          ...(truncated ? [{ path: "z-last.tex", text: "Omitted" }] : []),
          ...files.toReversed(),
        ];
        const archive = await zipFiles(
          archiveFiles.map(({ path, text }) => ({
            path,
            bytes: Buffer.from(text),
          })),
          {
            maxArchiveBytes: f.config.maxUploadBytes,
            maxExtractedBytes: f.config.maxExtractedBytes,
            maxFileBytes: f.config.maxUploadBytes,
            maxFiles: f.config.maxFileCount,
            maxEntries: f.config.maxZipEntries,
            maxDepth: 10,
            maxNameLength: 200,
          },
        );
        const upload = await f.renders.beginSourceUpload(
          identity,
          archive.length,
          sha256Hex(archive),
        );
        await f.renders.uploadSourceChunk(
          identity,
          upload.uploadId,
          0,
          archive.toString("base64"),
        );
        const source = await f.renders.finalizeSourceUpload(
          identity,
          upload.uploadId,
        );
        const next = await f.next("main.tex", source);
        expect(
          (await f.renders.renderManifest(identity, next.job.id)).inputFiles,
        ).toBeNull();
        await next.prepare();
        expect(
          (await f.renders.renderManifest(identity, next.job.id)).inputFiles,
        ).toEqual({
          files: files.map(({ path, text }) => ({
            path,
            sha256: sha256Hex(text),
          })),
          truncated,
        });
      } finally {
        await f.close();
      }
    },
  );
  it("keeps a prefix within the serialized input metadata limit", async () => {
    const f = await fixture();
    try {
      const { job } = await f.next();
      const files = Array.from(
        { length: renderManifestInputFileLimit },
        (_, index) => ({
          path: `${String(index).padStart(3, "0")}/${"章".repeat(70)}/${"é".repeat(90)}.tex`,
          sha256: "a".repeat(64),
        }),
      );
      const usage = () => f.database.jobs.storageUsageForUser(identity.userId);
      const before = usage();
      const record = (generation: number) =>
        f.database.transaction(() =>
          f.database.jobs.recordInputFileHashes(
            job.id,
            f.config.workerId,
            generation,
            { files, truncated: false },
            1024 ** 3,
          ),
        );
      record(job.lease_generation + 1);
      expect(f.database.jobs.inputFileHashes(job.id)).toBeNull();
      expect(usage()).toBe(before);

      record(job.lease_generation);
      const saved = defined(f.database.jobs.inputFileHashes(job.id));
      const bytes = Buffer.byteLength(JSON.stringify(saved));
      expect(saved).toEqual({
        files: files.slice(0, saved.files.length),
        truncated: true,
      });
      expect(saved.files.length).toBeGreaterThan(0);
      expect(bytes).toBeLessThanOrEqual(renderManifestInputFileBytesLimit);
      expect(
        Buffer.byteLength(
          JSON.stringify({
            files: files.slice(0, saved.files.length + 1),
            truncated: true,
          }),
        ),
      ).toBeGreaterThan(renderManifestInputFileBytesLimit);
      expect(usage() - before).toBe(bytes);
      record(job.lease_generation);
      expect(usage() - before).toBe(bytes);
    } finally {
      await f.close();
    }
  });
  it("stores the bounded legacy manifest when a Job is retried", async () => {
    const f = await fixture();
    try {
      const { job } = await f.next();
      const files = Array.from(
        { length: renderManifestInputFileLimit },
        (_, index) => ({
          path: `${String(index).padStart(3, "0")}/${"章".repeat(70)}/${"表".repeat(70)}.tex`,
          sha256: "a".repeat(64),
        }),
      );
      const usage = () => f.database.jobs.storageUsageForUser(identity.userId);
      const before = usage();
      const legacy = JSON.stringify({ files, truncated: false });
      f.database.raw
        .prepare("UPDATE jobs SET input_file_hashes_json=? WHERE id=?")
        .run(legacy, job.id);
      expect(usage() - before).toBe(Buffer.byteLength(legacy));
      const bounded = defined(f.database.jobs.inputFileHashes(job.id));
      const serialized = JSON.stringify(bounded);
      expect(bounded).toEqual({
        files: files.slice(0, bounded.files.length),
        truncated: true,
      });
      expect(Buffer.byteLength(serialized)).toBeLessThanOrEqual(
        renderManifestInputFileBytesLimit,
      );
      expect(
        Buffer.byteLength(
          JSON.stringify({
            files: files.slice(0, bounded.files.length + 1),
            truncated: true,
          }),
        ),
      ).toBeGreaterThan(renderManifestInputFileBytesLimit);

      const now = new Date(Date.now() + 60_000).toISOString();
      const expires = new Date(Date.parse(now) + 60_000).toISOString();
      const stale = defined(f.database.worker.staleLeases(now)[0]);
      const recoveryOwner = "recovery";
      const generation = defined(
        f.database.worker.claimExpiredLease(stale, recoveryOwner, now, expires),
      );
      expect(
        f.database.worker.recoverQueued(job.id, recoveryOwner, generation, now),
      ).toBe(1);
      const claimed = defined(
        f.database.worker.claimNext(f.config.workerId, now, expires),
      );
      expect(claimed.id).toBe(job.id);
      f.config.sourceTreeMaxBytes = 0;
      const prepared = await prepareSourceInput(
        f.database,
        f.config,
        claimed,
        join(f.storage, "sources", f.source.id, "source.zip"),
        join(f.root, "retry-input"),
      );
      expect(await readFile(join(prepared.input, "main.tex"), "utf8")).toBe(
        pipelineDocument(),
      );
      expect(
        f.database.raw
          .prepare("SELECT input_file_hashes_json AS json FROM jobs WHERE id=?")
          .get(job.id),
      ).toEqual({ json: serialized });
      expect(f.database.jobs.inputFileHashes(job.id)).toEqual(bounded);
      expect(usage() - before).toBe(Buffer.byteLength(serialized));
    } finally {
      await f.close();
    }
  });
  it.each(["account quota", "free storage"])(
    "keeps validating input when %s leaves no room for metadata",
    async (limit) => {
      const f = await fixture();
      try {
        f.config.sourceTreeMaxBytes = 0;
        const { job, prepare } = await f.next();
        const used = f.database.jobs.storageUsageForUser(identity.userId);
        if (limit === "account quota")
          f.database.settings.upsert(
            "max_user_storage_bytes",
            used,
            identity.userId,
            new Date().toISOString(),
          );
        else f.config.minFreeStorageBytes = Number.MAX_SAFE_INTEGER;
        const prepared = await prepare();
        expect(await readFile(join(prepared.input, "main.tex"), "utf8")).toBe(
          pipelineDocument(),
        );
        expect(f.database.jobs.inputFileHashes(job.id)).toBeNull();
        expect(f.database.jobs.storageUsageForUser(identity.userId)).toBe(used);
      } finally {
        await f.close();
      }
    },
  );
  it("records a shorter manifest when the account can store only part of it", async () => {
    const f = await fixture();
    try {
      f.config.sourceTreeMaxBytes = 0;
      const { job, prepare } = await f.next();
      const files = [
        { path: "main.tex", sha256: sha256Hex(pipelineDocument()) },
        { path: "other.tex", sha256: sha256Hex(pipelineDocument(1, "Other")) },
      ];
      const usage = () => f.database.jobs.storageUsageForUser(identity.userId);
      const before = usage();
      f.database.settings.upsert(
        "max_user_storage_bytes",
        before +
          Buffer.byteLength(JSON.stringify({ files, truncated: false })) -
          1,
        identity.userId,
        new Date().toISOString(),
      );
      await prepare();
      const expected = { files: files.slice(0, 1), truncated: true };
      expect(f.database.jobs.inputFileHashes(job.id)).toEqual(expected);
      expect(usage() - before).toBe(
        Buffer.byteLength(JSON.stringify(expected)),
      );
    } finally {
      await f.close();
    }
  });
  it.each(["content", "missing", "manifest", "limits"])(
    "falls back to complete ZIP validation after %s changes",
    async (mode) => {
      const f = await fixture();
      try {
        const a = await f.next(),
          first = await a.prepare(),
          row = defined(f.rows()[0]);
        first.release();
        if (mode === "content")
          await writeFile(join(first.input, "main.tex"), "corrupted");
        if (mode === "missing") await rm(first.input, { recursive: true });
        if (mode === "manifest")
          f.database.raw
            .prepare("UPDATE source_trees SET manifest_json='{}' WHERE id=?")
            .run(row.id);
        if (mode === "limits") f.config.maxZipEntries--;
        const b = await f.next(),
          second = await b.prepare();
        expect(second.hit).toBe(false);
        expect(await readFile(join(second.input, "main.tex"), "utf8")).toBe(
          pipelineDocument(),
        );
        second.release();
      } finally {
        await f.close();
      }
    },
  );
  it.each(["global", "user", "quota"])(
    "keeps ordinary extraction when %s capacity is exhausted",
    async (kind) => {
      const f = await fixture();
      try {
        if (kind === "global") f.config.sourceTreeMaxBytes = 1;
        if (kind === "user") f.config.sourceTreeUserMaxBytes = 1;
        if (kind === "quota") f.config.maxUserStorageBytes = 1;
        const a = await f.next(),
          first = await a.prepare();
        expect(first.input).toBe(a.destination);
        expect(f.rows()).toHaveLength(0);
        expect(await readFile(join(first.input, "main.tex"), "utf8")).toBe(
          pipelineDocument(),
        );
      } finally {
        await f.close();
      }
    },
  );
  it.each(["lowered", "raised", "invalid"])(
    "uses the effective %s storage quota at cache reservation time",
    async (mode) => {
      const f = await fixture();
      try {
        const a = await f.next();
        if (mode === "raised") f.config.maxUserStorageBytes = 1;
        f.database.settings.upsert(
          "max_user_storage_bytes",
          mode === "lowered"
            ? 1
            : mode === "raised"
              ? 20 * 1024 ** 2
              : "invalid",
          "fixture",
          new Date().toISOString(),
        );
        const input = await a.prepare();
        expect(input.input === a.destination).toBe(mode !== "raised");
        expect(f.rows()).toHaveLength(mode === "raised" ? 1 : 0);
        expect(await readFile(join(input.input, "main.tex"), "utf8")).toBe(
          pipelineDocument(),
        );
        input.release();
      } finally {
        await f.close();
      }
    },
  );
  it("isolates an owned tree from foreign users and rejects a mismatched Job/Source binding", async () => {
    const f = await fixture();
    try {
      const a = await f.next(),
        first = await a.prepare(),
        row = defined(f.rows()[0]);
      expect(
        f.database.sourceTrees.acquire(
          row.identity,
          "pipeline_other",
          a.job.id,
          a.job.lease_generation,
          new Date().toISOString(),
        ),
      ).toBeUndefined();
      await expect(
        prepareSourceInput(
          f.database,
          f.config,
          { ...a.job, source_sha256: "0".repeat(64) },
          join(f.storage, "sources", f.source.id, "source.zip"),
          join(f.root, "foreign"),
        ),
      ).rejects.toMatchObject({ code: "SOURCE_NOT_READY" });
      first.release();
    } finally {
      await f.close();
    }
  });
  it("rejects changed ZIP bytes rather than caching or rendering unverified data", async () => {
    const f = await fixture();
    try {
      const a = await f.next();
      await writeFile(
        join(f.storage, "sources", f.source.id, "source.zip"),
        "invalid",
      );
      await expect(a.prepare()).rejects.toMatchObject({
        code: "SOURCE_CHECKSUM_INVALID",
      });
      expect(f.rows()).toHaveLength(0);
    } finally {
      await f.close();
    }
  });
  it("preserves pins after a killed Worker until exact daemon-stop proof, then collects abandoned building data", async () => {
    const f = await fixture();
    try {
      const a = await f.next(),
        first = await a.prepare();
      f.database.raw.exec(
        "UPDATE source_trees SET status='building',expires_at='2000-01-01'; UPDATE jobs SET lease_expires_at='2000-01-01'",
      );
      await collectSourceTrees(f.database.raw, f.storage, true);
      expect(f.rows()).toHaveLength(1);
      const stop = vi
        .spyOn(docker, "dockerStopVerified")
        .mockRejectedValue(new Error("daemon unknown"));
      await recoverSourceTreeReaders(f.database);
      expect(stop).not.toHaveBeenCalled();
      f.database.raw.exec("UPDATE jobs SET status='queued',lease_owner=NULL");
      await recoverSourceTreeReaders(f.database);
      expect(f.database.sourceTrees.readers()).toHaveLength(1);
      stop.mockResolvedValue(undefined);
      await recoverSourceTreeReaders(f.database);
      expect(stop).toHaveBeenLastCalledWith(
        docker.rendererContainerName(a.job.id, a.job.lease_generation),
      );
      await collectSourceTrees(f.database.raw, f.storage);
      expect(f.rows()).toHaveLength(0);
      await expect(lstat(first.input)).rejects.toMatchObject({
        code: "ENOENT",
      });
    } finally {
      await f.close();
    }
  });
  it("restores ordinary input after an ENOSPC publication boundary without publishing a partial tree", async () => {
    const f = await fixture();
    try {
      vi.spyOn(f.database.sourceTrees, "publish").mockImplementation(() => {
        throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
      });
      const a = await f.next(),
        first = await a.prepare();
      expect(first.input).toBe(a.destination);
      expect(f.rows()[0]?.status).toBe("invalid");
      expect(f.database.sourceTrees.readers()).toEqual([]);
      expect(await readFile(join(first.input, "main.tex"), "utf8")).toBe(
        pipelineDocument(),
      );
      await collectSourceTrees(f.database.raw, f.storage);
      expect(f.rows()).toHaveLength(0);
    } finally {
      await f.close();
    }
  });
  it.skipIf(process.platform === "win32")(
    "never traverses an external root symlink during cache GC",
    async () => {
      const f = await fixture();
      try {
        const a = await f.next(),
          first = await a.prepare(),
          root = join(first.input, "..");
        first.release();
        const outside = join(f.root, "protected");
        await mkdir(outside);
        await writeFile(join(outside, "keep"), "keep");
        await rename(root, root + "-saved");
        await symlink(outside, root, "dir");
        await expect(
          collectSourceTrees(f.database.raw, f.storage, true),
        ).rejects.toThrow("Unsafe");
        expect(await readFile(join(outside, "keep"), "utf8")).toBe("keep");
        expect(f.rows()[0]?.status).toBe("deleting");
      } finally {
        await f.close();
      }
    },
  );
});
