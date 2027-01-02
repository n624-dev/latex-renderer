import { afterEach, describe, it, expect, vi } from "vitest";
import { lstat, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RendererDatabase, type WorkerJobRow } from "@latex-renderer/database";
import { AppError, DEFAULT_RESOURCE_LIMITS } from "@latex-renderer/shared";
import type { WorkerConfig } from "../apps/renderer-worker/src/config.js";
import * as docker from "../apps/renderer-worker/src/docker.js";
import * as recovery from "../apps/renderer-worker/src/recovery.js";
import * as heartbeat from "../apps/renderer-worker/src/heartbeat.js";
import * as processor from "../apps/renderer-worker/src/job-processor.js";
import * as failure from "../apps/renderer-worker/src/failure.js";
import * as queue from "../apps/renderer-worker/src/queue.js";
import * as admission from "../apps/renderer-worker/src/admission.js";
import * as sourceTrees from "../apps/renderer-worker/src/source-tree-cache.js";
import * as inspections from "../apps/renderer-worker/src/pdf-inspection.js";
import * as fonts from "../apps/renderer-worker/src/font-intake.js";
import * as fontRecovery from "../apps/renderer-worker/src/font-recovery.js";
import * as previews from "../apps/renderer-worker/src/preview-processor.js";
import { documentProbeSchema } from "../packages/contracts/src/index.js";
import { parseHostResourceWait } from "../packages/contracts/src/host-resource-wait.js";
import { runWorker } from "../apps/renderer-worker/src/worker.js";
import type { createWorkerMetrics } from "../apps/renderer-worker/src/metrics.js";
import { AdminSystemService } from "../apps/admin-api/src/services/system.js";
import { replaceHostRuntimeLink } from "../deploy/scripts/host-runtime-generation.mjs";
import * as outputSettings from "../deploy/scripts/renderer-output-settings.mjs";
import * as output from "../apps/renderer-worker/src/renderer-output.js";
import * as locks from "../deploy/scripts/inherited-mutation-lock.mjs";
import { acquireInheritedMutationLockForPath } from "../deploy/scripts/inherited-mutation-lock.mjs";
import { tryAcquireHostRuntimeActivation } from "../deploy/scripts/refresh-host-runtime.mjs";
import { workerHasDemand } from "../deploy/scripts/worker-demand.mjs";
import {
  MIB,
  memoryProfileKey,
  planRenderMemory,
  rememberRenderMemory,
} from "../apps/renderer-worker/src/memory-plan.js";
import { hostResources } from "./helpers/host-resources.js";

const databases: RendererDatabase[] = [];
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const db of databases.splice(0)) db.close();
});
const job: WorkerJobRow = {
  id: `job_${"a".repeat(32)}`,
  source_size: 1,
  source_sha256: "a".repeat(64),
  status: "validating",
  source_id: null,
  source_storage_key: null,
  entrypoint: "main.tex",
  engine: "lualatex",
  outputs_json: '["pdf"]',
  lease_generation: 1,
};
function fixture(databasePath = ":memory:") {
  const database = new RendererDatabase(databasePath);
  databases.push(database);
  database.migrate();
  const config: WorkerConfig = {
    ...DEFAULT_RESOURCE_LIMITS,
    databasePath,
    storageRoot: "/unused",
    image: `sha256:${"a".repeat(64)}`,
    workerId: "worker-fixture",
    seccompProfile: "/unused/seccomp.json",
    apparmorProfile: undefined,
    maxOutputBytes: 1024,
    maxOutputFileCount: 10,
    maxOutputDirectoryCount: 10,
    maxLogBytes: 1024,
    maxSvgObjects: 10,
    maxSvgBytes: 1024,
    maxSvgTotalBytes: 1024,
    svgConversionTimeoutSeconds: 1,
    containerUid: 10000,
    containerGid: 10000,
    jobTimeoutMs: 1000,
  };
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(docker, "assertDockerIsolation").mockResolvedValue();
  vi.spyOn(docker, "assertRendererAdmission").mockResolvedValue();
  const recover = vi.spyOn(recovery, "recoverStaleLeases").mockResolvedValue(),
    stopped = vi.fn();
  vi.spyOn(heartbeat, "startWorkerHeartbeat").mockReturnValue(stopped);
  const claimed = vi.spyOn(queue, "claimNextJob").mockReturnValue(job),
    processed = vi.spyOn(processor, "processJob").mockResolvedValue(),
    failed = vi.spyOn(failure, "recordFailure").mockResolvedValue();
  return {
    database,
    config,
    recover,
    stopped,
    claimed,
    processed,
    failed,
    abort: new AbortController(),
  };
}

function schedulingFixture(databasePath?: string) {
  vi.useFakeTimers({ toFake: ["Date"] });
  const start = Date.now();
  const at = (offsetMs = Date.now() - start) =>
    new Date(start + offsetMs).toISOString();
  const f = fixture(databasePath);
  const { database, config } = f;
  f.claimed.mockRestore();
  vi.spyOn(sourceTrees, "collectSourceTrees").mockResolvedValue();

  const userId = "owner";
  database.users.insertInvitation({
    id: userId,
    displayName: "Owner",
    role: "user",
    createdBy: "test",
    timestamp: at(),
  });
  const web = database.webPrincipals.ensure(userId);
  const insert = database.raw.prepare(`INSERT INTO jobs
    (id,user_id,service_account_id,api_key_id,status,renderer_version,
     source_size,source_sha256,created_at,updated_at,queued_at,completed_at)
    VALUES (?,?,?,?,?,'test',1,?,?,?,?,?)`);
  const insertJob = (
    id: string,
    status: "queued" | "succeeded",
    timestamp: string,
  ) =>
    insert.run(
      id,
      userId,
      web.service_account_id,
      web.api_key_id,
      status,
      job.source_sha256,
      timestamp,
      timestamp,
      timestamp,
      status === "succeeded" ? timestamp : null,
    );
  const publishedId = "job_published";
  insertJob(publishedId, "succeeded", at(-60_000));
  const pdf = {
    id: "artifact_pdf",
    job_id: publishedId,
    type: "pdf",
    relative_path: "result.pdf",
    storage_generation: 1,
    size: 1,
    sha256: "b".repeat(64),
    created_at: at(-60_000),
  };
  database.artifacts.insert(pdf);
  database.previews.register({
    job_id: publishedId,
    pdf_artifact_id: pdf.id,
    pdf_sha256: pdf.sha256,
    page_count: 2,
    runtime_image: config.image,
    created_at: at(-60_000),
  });

  let renderSequence = 0;
  let inspectionLine = 0;
  const enqueue = {
    render: () => insertJob(`job_queued_${++renderSequence}`, "queued", at()),
    inspection: (timestamp = at()) =>
      database.pdfInspections.request(pdf, at(120_000), timestamp, {
        direction: "source_to_pdf",
        path: "main.tex",
        line: ++inspectionLine,
      }),
    preview: (timestamp = at()) =>
      database.previews.request(publishedId, 2, timestamp),
    probe: (timestamp = at()) =>
      database.documentProbes.request(
        userId,
        config.image,
        documentProbeSchema.parse({ engine: "lualatex" }),
        timestamp,
      ),
  };
  const advance = (durationMs: number) =>
    vi.setSystemTime(Date.now() + durationMs);
  const dispatched: [keyof typeof enqueue, number][] = [];
  const record = (kind: keyof typeof enqueue) => {
    dispatched.push([kind, Date.now() - start]);
  };
  const finishRender = (request: WorkerJobRow) => {
    expect(
      database.worker.transitionOwned(
        request.id,
        config.workerId,
        request.lease_generation,
        ["validating"],
        "succeeded",
        at(),
        { completed_at: at(), lease_owner: null, lease_expires_at: null },
      ),
    ).toBe(1);
  };
  f.processed.mockImplementation((_db, _config, request) => {
    record("render");
    finishRender(request);
    return Promise.resolve();
  });
  const inspection = vi.spyOn(inspections, "processPdfInspection");
  inspection.mockImplementation((_db, _config, request) => {
    record("inspection");
    expect(
      database.pdfInspections.finish(request.id, config.workerId, {
        json: "{}",
      }),
    ).toBe(true);
    return Promise.resolve();
  });
  vi.spyOn(previews, "processPreview").mockImplementation(
    (_db, _config, request) => {
      record("preview");
      expect(database.previews.finish(request, config.workerId, at())).toBe(
        true,
      );
      return Promise.resolve();
    },
  );
  vi.spyOn(inspections, "processDocumentProbe").mockImplementation(
    (_db, _config, request) => {
      record("probe");
      database.documentProbes.finish(
        request.id,
        config.workerId,
        "DOCUMENT_PROBE_COMPILED",
        "ready",
      );
      return Promise.resolve();
    },
  );
  return {
    ...f,
    enqueue,
    advance,
    at,
    dispatched,
    record,
    finishRender,
    inspection,
  };
}

describe("worker stop and orphan-recovery lifecycle", () => {
  it.each([false, true])(
    "requires the committed Runtime while activation is pending (inherited candidate: %s)",
    async (inheritsCandidate) => {
      const f = fixture();
      const root = await mkdtemp(join(tmpdir(), "worker-runtime-recovery-"));
      try {
        const originalImage = f.config.image;
        const pendingImage = `sha256:${"b".repeat(64)}`;
        const journal = join(root, "activation-journal.json");
        await writeFile(journal, JSON.stringify({ newImageId: pendingImage }));
        const config = Object.assign(f.config, {
          image: inheritsCandidate ? pendingImage : originalImage,
          imageManagerStatePath: join(root, "state.json"),
          runtimeActivationJournal: journal,
          rendererEnvironmentFile: join(root, "renderer.env"),
        });
        await writeFile(
          config.imageManagerStatePath,
          JSON.stringify({
            current: { runtimeImageId: originalImage },
          }),
        );
        await writeFile(
          config.rendererEnvironmentFile,
          `RENDERER_IMAGE=${pendingImage}\n`,
        );
        const renderedImages: string[] = [];
        f.processed.mockImplementation((_db, running) => {
          renderedImages.push(running.image);
          f.abort.abort();
          return Promise.resolve();
        });
        let restored = false;
        await runWorker(f.database, config, f.abort.signal, {
          idleDelay: async () => {
            if (inheritsCandidate && !restored) {
              expect(f.claimed).not.toHaveBeenCalled();
              expect(docker.assertRendererAdmission).not.toHaveBeenCalled();
              await writeFile(
                config.rendererEnvironmentFile,
                `RENDERER_IMAGE=${originalImage}\n`,
              );
              await rm(journal);
              restored = true;
            } else f.abort.abort();
          },
        });
        expect(renderedImages).toEqual([originalImage]);
        expect(restored).toBe(inheritsCandidate);
        expect(docker.assertRendererAdmission).toHaveBeenCalledWith(
          expect.objectContaining({ image: originalImage }),
        );
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  );

  it("defers activation while a Worker claim holds the admission lock", async () => {
    const root = await mkdtemp(join(tmpdir(), "worker-toolchain-"));
    const path = join(root, "renderer.sqlite3");
    try {
      fixture(path);
      const claim = await acquireInheritedMutationLockForPath(root, {
        directory: true,
        shared: true,
      });
      try {
        await expect(
          tryAcquireHostRuntimeActivation(root, path),
        ).rejects.toMatchObject({ code: "MUTATION_LOCK_BUSY" });
      } finally {
        await claim.release();
      }

      const activation = await tryAcquireHostRuntimeActivation(root, path);
      if (!activation) throw new Error("Toolchain activation was deferred");
      await activation.release();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each(["confirmed", "interrupted"])(
    "keeps a Job arriving at the toolchain switch queued until the runtime is %s or restored",
    async (outcome) => {
      const root = await mkdtemp(join(tmpdir(), "worker-toolchain-"));
      const path = join(root, "renderer.sqlite3");
      const f = fixture(path);
      f.config.hostRuntimeRoot = root;
      f.claimed.mockRestore();
      const active = join(root, "active");
      const confirmed = join(root, "confirmed");
      const candidate = "node-24.20.1-corepack-0.34.6";
      const candidateNode = join(root, candidate, "bin", "node");
      const runUntilIdle = async () => {
        const stop = new AbortController();
        await runWorker(f.database, f.config, stop.signal, {
          idleDelay: () => {
            stop.abort();
            return Promise.resolve();
          },
        });
        expect(f.database.worker.runtimeState(job.id)).toMatchObject({
          status: "queued",
          lease_owner: null,
        });
        expect(f.processed).not.toHaveBeenCalled();
      };
      try {
        await mkdir(join(root, "bin"));
        await replaceHostRuntimeLink(
          join(root, "bin", "node"),
          process.execPath,
        );
        await mkdir(join(root, candidate, "bin"), { recursive: true });
        await replaceHostRuntimeLink(candidateNode, "/usr/bin/true");
        await replaceHostRuntimeLink(active, ".");
        await replaceHostRuntimeLink(confirmed, ".");
        const timestamp = new Date().toISOString();
        const owner = "owner";
        f.database.users.insertInvitation({
          id: owner,
          displayName: "Owner",
          role: "user",
          createdBy: "test",
          timestamp,
        });
        const web = f.database.webPrincipals.ensure(owner);

        const activation = await tryAcquireHostRuntimeActivation(root, path);
        if (!activation) throw new Error("Toolchain activation was deferred");
        try {
          f.database.raw
            .prepare(
              `INSERT INTO jobs
            (id,user_id,service_account_id,api_key_id,status,renderer_version,
             source_size,source_sha256,created_at,updated_at,queued_at)
            VALUES (?,?,?,?,'queued','test',1,?,?,?,?)`,
            )
            .run(
              job.id,
              owner,
              web.service_account_id,
              web.api_key_id,
              job.source_sha256,
              timestamp,
              timestamp,
              timestamp,
            );
          // Run a real claim attempt after the last busy check, just before
          // the active link changes.
          await runUntilIdle();
          await replaceHostRuntimeLink(active, candidate);
          if (outcome === "confirmed") {
            await replaceHostRuntimeLink(confirmed, candidate);
            await runUntilIdle();
          }
        } finally {
          await activation.release();
        }
        if (outcome === "interrupted") {
          await runUntilIdle();
          const recovery = await tryAcquireHostRuntimeActivation(root, path);
          if (!recovery) throw new Error("Toolchain recovery was deferred");
          try {
            await replaceHostRuntimeLink(active, ".");
          } finally {
            await recovery.release();
          }
        } else {
          await expect(
            runWorker(f.database, f.config, f.abort.signal),
          ).rejects.toThrow("Worker requires a restart");
          expect(f.processed).not.toHaveBeenCalled();
          await replaceHostRuntimeLink(candidateNode, process.execPath);
        }

        f.processed.mockImplementation(() => {
          f.abort.abort();
          return Promise.resolve();
        });
        await runWorker(f.database, f.config, f.abort.signal, {
          idleDelay: () => {
            throw new Error("Job was not claimed");
          },
        });
        expect(f.processed).toHaveBeenCalledOnce();
        expect(f.database.worker.runtimeState(job.id)).toMatchObject({
          status: "validating",
          lease_owner: f.config.workerId,
        });
        await expect(
          tryAcquireHostRuntimeActivation(root, path),
        ).resolves.toBeUndefined();
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  );

  it.each([
    ["pause", "paused", "worker.paused"],
    ["drain", "draining", "worker.drained"],
  ] as const)(
    "lets the claimed job finish and blocks new claims after %s until resume",
    (action, mode, audit) => {
      const { database, config, enqueue, finishRender } = schedulingFixture();
      const admin = new AdminSystemService({ database } as never);
      const actor = {
        type: "user",
        id: "operator",
        userId: "operator",
        role: "owner",
      } as const;
      enqueue.render();
      const current = queue.claimNextJob(database, config.workerId);
      if (!current) throw new Error("Expected a claimed job");
      enqueue.render();
      expect(admin.worker(actor, action)).toBe(mode);
      expect(queue.renderInterrupted(database, current.id)).toBe(false);
      finishRender(current);
      expect(database.settings.value("worker_mode", null)).toBe(mode);
      expect(queue.claimNextJob(database, config.workerId)).toBeUndefined();
      expect(
        database.raw
          .prepare(
            "SELECT action FROM audit_logs WHERE target_type='system' AND target_id='worker'",
          )
          .all(),
      ).toEqual([{ action: audit }]);
      expect(admin.worker(actor, "resume")).toBe("running");
      expect(queue.claimNextJob(database, config.workerId)?.id).toBe(
        "job_queued_2",
      );
    },
  );

  it.each([
    { action: "pause", mode: "paused", next: "render" },
    { action: "pause", mode: "paused", next: "probe" },
    { action: "drain", mode: "draining", next: "render" },
    { action: "drain", mode: "draining", next: "probe" },
  ] as const)(
    "leaves both queues intact when $action commits before the $next claim transaction",
    async ({ action, mode, next }) => {
      const root = await mkdtemp(join(tmpdir(), "worker-mode-"));
      try {
        const databasePath = join(root, "renderer.sqlite3");
        const { database, config, enqueue, at, abort, dispatched } =
          schedulingFixture(databasePath);
        config.hostRuntimeRoot = root;
        const adminDatabase = new RendererDatabase(databasePath);
        databases.push(adminDatabase);
        const admin = new AdminSystemService({
          database: adminDatabase,
        } as never);
        enqueue.render();
        const probe = enqueue.probe(next === "probe" ? at(-30_000) : at());

        const oldestAuxiliary = database.worker.oldestAuxiliary.bind(
          database.worker,
        );
        const exec = database.raw.exec.bind(database.raw);
        let committedMode: string | undefined;
        vi.spyOn(database.worker, "oldestAuxiliary").mockImplementationOnce(
          (...args) => {
            const candidates = oldestAuxiliary(...args);
            // Commit on a second connection after selection, just before the
            // worker takes the writer lock for the first eligible claim.
            vi.spyOn(database.raw, "exec").mockImplementationOnce((sql) => {
              expect(sql).toBe("BEGIN IMMEDIATE");
              committedMode = admin.worker(
                {
                  type: "user",
                  id: "operator",
                  role: "owner",
                  userId: "operator",
                },
                action,
              );
              exec(sql);
            });
            return candidates;
          },
        );

        await runWorker(database, config, abort.signal, {
          idleDelay: () => {
            abort.abort();
            return Promise.resolve();
          },
        });

        expect(committedMode).toBe(mode);
        expect(dispatched).toEqual([]);
        expect(database.worker.runtimeState("job_queued_1")).toMatchObject({
          status: "queued",
          lease_owner: null,
          lease_generation: 0,
        });
        expect(
          database.raw
            .prepare(
              "SELECT status,lease_owner,lease_until FROM document_probes WHERE id=?",
            )
            .get(probe.id),
        ).toEqual({ status: "queued", lease_owner: null, lease_until: null });
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  );

  it.each(["succeeds", "fails"])(
    "promotes the oldest auxiliary work at 30 seconds while renders and inspections keep arriving and each render %s",
    async (outcome) => {
      const f = schedulingFixture();
      const { database, config, enqueue, advance, at, dispatched } = f;
      enqueue.render();
      enqueue.render();
      const firstInspection = enqueue.inspection();
      enqueue.preview(at(-1));
      enqueue.probe(at(-2));
      let renders = 0;
      f.processed.mockImplementation((_db, _config, request) => {
        f.record("render");
        renders++;
        advance([29_997, 1][renders - 1] ?? 1_000);
        enqueue.render();
        enqueue.inspection();
        if (renders === 5) f.abort.abort();
        if (outcome === "fails")
          return Promise.reject(new Error("fixture render failure"));
        f.finishRender(request);
        return Promise.resolve();
      });
      f.failed.mockImplementation(
        (_db, _config, request, message, code, status) => {
          expect(
            database.worker.finishFailure(
              request.id,
              status,
              code,
              message,
              at(),
              0,
              config.workerId,
              request.lease_generation,
            ),
          ).toBe(1);
          return Promise.resolve();
        },
      );
      f.inspection.mockImplementation((_db, _config, request) => {
        f.record("inspection");
        expect(request.id).toBe(firstInspection.id);
        expect(
          database.pdfInspections.finish(request.id, config.workerId, {
            json: "{}",
          }),
        ).toBe(true);
        f.abort.abort();
        return Promise.resolve();
      });

      await runWorker(database, config, f.abort.signal, {
        idleDelay: () =>
          Promise.reject(new Error("Worker went idle with claimable work")),
      });

      expect(dispatched).toEqual([
        ["render", 0],
        ["render", 29_997],
        ["probe", 29_998],
        ["render", 29_998],
        ["preview", 30_998],
        ["render", 30_998],
        ["inspection", 31_998],
      ]);
      expect(f.failed).toHaveBeenCalledTimes(outcome === "fails" ? 4 : 0);
      expect(database.worker.queueStatus(at())).toEqual({
        render: { depth: 2, oldestWaitMs: 1_000 },
        pdfInspection: { depth: 4, oldestWaitMs: 2_001 },
        preview: { depth: 0, oldestWaitMs: null },
        documentProbe: { depth: 0, oldestWaitMs: null },
      });
    },
  );

  it("promotes already-aged work on startup and then prefers a render over younger work", async () => {
    const { database, config, enqueue, at, dispatched, abort } =
      schedulingFixture();
    enqueue.render();
    enqueue.preview(at(-30_000));
    enqueue.probe(at(-29_999));

    await runWorker(database, config, abort.signal, {
      idleDelay: () => {
        abort.abort();
        return Promise.resolve();
      },
    });

    expect(dispatched).toEqual([
      ["preview", 0],
      ["render", 0],
      ["probe", 0],
    ]);
  });

  it("a long inspection occupies a single turn before two waiting renders", async () => {
    const f = schedulingFixture();
    f.enqueue.render();
    f.enqueue.render();
    f.enqueue.inspection(f.at(-30_000));
    const inspect = f.inspection.getMockImplementation();
    if (!inspect) throw new Error("Missing inspection fixture");
    f.inspection.mockImplementationOnce(async (...args) => {
      await inspect(...args);
      f.advance(49_000);
      expect(f.database.worker.queueStatus(f.at()).render).toEqual({
        depth: 2,
        oldestWaitMs: 49_000,
      });
    });
    await runWorker(f.database, f.config, f.abort.signal, {
      idleDelay: () => {
        f.abort.abort();
        return Promise.resolve();
      },
    });
    expect(f.dispatched).toEqual([
      ["inspection", 0],
      ["render", 49_000],
      ["render", 49_000],
    ]);
    expect(f.processed.mock.calls.map((call) => call[2].queueWaitMs)).toEqual([
      49_000, 49_000,
    ]);
  });

  it("gives both queues turns while aged auxiliary work is still waiting", async () => {
    const f = schedulingFixture();
    const { database, config, enqueue, at, dispatched, abort } = f;
    for (let i = 0; i < 3; i++) enqueue.inspection(at(-31_000));
    enqueue.render();
    enqueue.render();

    let renders = 0;
    f.processed.mockImplementation((_db, _config, request) => {
      f.record("render");
      f.finishRender(request);
      renders++;
      if (renders === 2) abort.abort();
      return Promise.resolve();
    });

    await runWorker(database, config, abort.signal, {
      idleDelay: () =>
        Promise.reject(new Error("Worker went idle with claimable work")),
    });

    expect(dispatched).toEqual([
      ["inspection", 0],
      ["render", 0],
      ["inspection", 0],
      ["render", 0],
    ]);
    expect(database.worker.queueStatus(at())).toMatchObject({
      render: { depth: 0 },
      pdfInspection: { depth: 1, oldestWaitMs: 31_000 },
    });
  });

  it("keeps the 30-second promotion threshold when another worker takes the preferred render", async () => {
    const f = schedulingFixture();
    const { database, config, enqueue, advance, at, dispatched, abort } = f;
    enqueue.inspection(at(-30_000));
    enqueue.inspection(at(-29_999));
    enqueue.render();
    enqueue.render();
    const claimNextJob = queue.claimNextJob;
    const claim = vi
      .spyOn(queue, "claimNextJob")
      .mockImplementationOnce((db, workerId, queuedBefore, expectedJobId) => {
        const other = claimNextJob(db, "other-worker");
        expect(other?.id).toBe("job_queued_1");
        if (!other)
          throw new Error("Competing worker could not claim the render");
        expect(
          db.worker.transitionOwned(
            other.id,
            "other-worker",
            other.lease_generation,
            ["validating"],
            "succeeded",
            at(),
            { completed_at: at(), lease_owner: null, lease_expires_at: null },
          ),
        ).toBe(1);
        return claimNextJob(
          db,
          workerId,
          queuedBefore,
          expectedJobId ?? "job_queued_1",
        );
      });
    await runWorker(database, config, abort.signal, {
      idleDelay: () => {
        if (claim.mock.calls.length > 1) {
          abort.abort();
        } else {
          expect(dispatched).toEqual([["inspection", 0]]);
          expect(database.worker.queueStatus(at()).render.depth).toBe(1);
          advance(1);
        }
        return Promise.resolve();
      },
    });
    expect(dispatched).toEqual([
      ["inspection", 0],
      ["render", 1],
      ["inspection", 1],
    ]);
  });

  it.each(["render", "inspection", "preview", "probe"] as const)(
    "exits with empty queues and handles a fresh %s on demand",
    async (kind) => {
      const f = schedulingFixture();
      const { database, config, enqueue, advance, dispatched } = f;
      const isolation = vi.mocked(docker.assertDockerIsolation);
      const idle = {
        timeoutMs: 30_000,
        now: Date.now,
        initialMaintenance: true,
      };
      const idleDelay = vi.fn(() => {
        if (idleDelay.mock.calls.length > 1)
          throw new Error("Worker missed its idle deadline");
        advance(idle.timeoutMs);
        return Promise.resolve();
      });

      expect(workerHasDemand(database.raw)).toBe(false);
      await runWorker(database, config, f.abort.signal, { idle, idleDelay });
      expect(idleDelay).not.toHaveBeenCalled();
      expect(isolation).not.toHaveBeenCalled();

      enqueue[kind]();
      expect(workerHasDemand(database.raw)).toBe(true);
      await runWorker(database, config, f.abort.signal, { idle, idleDelay });

      expect(dispatched).toEqual([[kind, 0]]);
      expect(workerHasDemand(database.raw)).toBe(false);
      expect(isolation).toHaveBeenCalledOnce();
      expect(idleDelay).toHaveBeenCalledOnce();
      expect(f.stopped).toHaveBeenCalledTimes(2);
    },
  );

  it("admits live font demand only after recovery, a fresh resource reading and Runtime admission", async () => {
    const f = fixture();
    f.config.fontInspection = { apiUid: 123 };
    f.config.minimumAvailableMemoryBytes = 128 * MIB;
    f.claimed.mockReturnValue(undefined);
    vi.spyOn(sourceTrees, "collectSourceTrees").mockResolvedValue();
    vi.spyOn(sourceTrees, "recoverSourceTreeReaders").mockResolvedValue();
    vi.spyOn(fontRecovery, "recoverFontLease")
      .mockRejectedValueOnce(new Error("pending"))
      .mockResolvedValue();
    vi.spyOn(fonts, "nextFontRequest").mockResolvedValue({
      slot: "0",
      expires: Date.now() + 60000,
      digest: "1".repeat(64),
    });
    const resources = vi
      .spyOn(admission, "readHostResources")
      .mockReturnValue(hostResources(512 * MIB));
    const dispatch = vi
      .spyOn(fonts, "processFontRequest")
      .mockImplementation(() => {
        f.abort.abort();
        return Promise.resolve(true);
      });
    let turns = 0;
    await runWorker(f.database, f.config, f.abort.signal, {
      idle: { initialMaintenance: true, timeoutMs: 30000 },
      idleDelay: () => {
        turns++;
        if (turns === 1)
          expect(docker.assertDockerIsolation).not.toHaveBeenCalled();
        if (turns === 2) resources.mockReturnValue(hostResources(2048 * MIB));
        if (turns > 6) throw new Error("Missed font demand");
        return Promise.resolve();
      },
    });
    expect(turns).toBeGreaterThanOrEqual(2);
    expect(docker.assertRendererAdmission).toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledOnce();
    expect(f.processed).not.toHaveBeenCalled();
  });

  it("keeps the renderer engine asleep during a maintenance-only activation", async () => {
    const f = schedulingFixture();
    f.config.outputTmpfs = true;
    const admissionProbe = vi.mocked(docker.assertRendererAdmission);
    const idleDelay = vi.fn(() => Promise.resolve());
    expect(workerHasDemand(f.database.raw)).toBe(false);
    await runWorker(f.database, f.config, f.abort.signal, {
      idle: { timeoutMs: 30_000, now: Date.now, initialMaintenance: true },
      idleDelay,
    });
    // An output admission probe starts a container, which would wake Docker.
    expect(admissionProbe).not.toHaveBeenCalled();
    expect(docker.assertDockerIsolation).not.toHaveBeenCalled();
    expect(idleDelay).not.toHaveBeenCalled();
  });

  it("exits only after the full empty-queue deadline and successful maintenance", async () => {
    const f = fixture();
    f.claimed.mockReturnValue(undefined);
    vi.spyOn(sourceTrees, "collectSourceTrees").mockResolvedValue();
    vi.spyOn(sourceTrees, "recoverSourceTreeReaders").mockResolvedValue();
    let elapsed = 0;
    await runWorker(f.database, f.config, f.abort.signal, {
      idle: { timeoutMs: 30000, now: () => elapsed },
      idleDelay: () => {
        elapsed += 10000;
        if (elapsed > 50000) throw new Error("Worker did not idle");
        return Promise.resolve();
      },
    });
    expect(elapsed).toBe(30000);
    expect(f.stopped).toHaveBeenCalledOnce();
    expect(f.processed).not.toHaveBeenCalled();
  });
  it("keeps the Worker alive when maintenance could not finish safely", async () => {
    const f = fixture();
    f.claimed.mockReturnValue(undefined);
    vi.spyOn(sourceTrees, "collectSourceTrees").mockRejectedValue(
      new Error("I/O unavailable"),
    );
    vi.spyOn(sourceTrees, "recoverSourceTreeReaders").mockResolvedValue();
    let elapsed = 0;
    await runWorker(f.database, f.config, f.abort.signal, {
      idle: { timeoutMs: 30000, now: () => elapsed },
      idleDelay: () => {
        elapsed += 20000;
        if (elapsed >= 60000) f.abort.abort();
        return Promise.resolve();
      },
    });
    expect(elapsed).toBe(60000);
    expect(f.database.settings.value("worker_maintenance", null)).toBeNull();
  });
  it("invalidates a lightweight prediction after actual memory exhaustion without retrying it in a loop", async () => {
    const f = fixture();
    f.config.minimumAvailableMemoryBytes = 500 * MIB;
    const candidate = {
      id: job.id,
      user_id: "owner",
      source_sha256: "b".repeat(64),
      entrypoint: "main.tex",
      engine: "lualatex" as const,
      outputs_json: '["pdf"]',
      queued_at: new Date().toISOString(),
    };
    vi.spyOn(f.database.worker, "admissionCandidates").mockReturnValue([
      candidate,
    ]);
    rememberRenderMemory(
      f.database,
      memoryProfileKey(candidate, f.config.image),
      191 * MIB,
      true,
    );
    vi.spyOn(admission, "readHostResources").mockReturnValue(
      hostResources(750 * MIB),
    );
    f.processed.mockImplementation(() => {
      f.abort.abort();
      return Promise.reject(
        new AppError("RENDERER_MEMORY_LIMIT", "Memory limit exceeded"),
      );
    });
    await runWorker(f.database, f.config, f.abort.signal);
    expect(f.processed).toHaveBeenCalledOnce();
    expect(f.failed).toHaveBeenCalledOnce();
    expect(
      planRenderMemory(f.database, candidate, f.config.image, 832 * MIB)
        .estimatedPeak,
    ).toBeNull();
  });
  it.each([
    ["OUTPUT_LIMIT", "OUTPUT_LIMIT"],
    ["OUTPUT_FILE_LIMIT", "OUTPUT_FILE_LIMIT"],
    ["OUTPUT_DIRECTORY_LIMIT", "OUTPUT_DIRECTORY_LIMIT"],
    ["UNSAFE_ARTIFACT", "RENDERER_FAILED"],
  ])("records %s from a PDF-only Job as %s", async (code, recorded) => {
    const f = fixture();
    f.processed.mockImplementation(() => {
      f.abort.abort();
      return Promise.reject(new AppError(code, "Renderer output problem"));
    });
    await runWorker(f.database, f.config, f.abort.signal);
    expect(f.failed).toHaveBeenCalledOnce();
    expect(f.failed.mock.lastCall?.[4]).toBe(recorded);
  });

  it("lets a Job grow beyond its historical peak up to the configured ceiling", async () => {
    const f = fixture();
    f.config.minimumAvailableMemoryBytes = 500 * MIB;
    f.config.maximumMemoryBytes = 2048 * MIB;
    const heavy = {
      id: "job_heavy",
      user_id: "owner",
      source_sha256: "b".repeat(64),
      entrypoint: "main.tex",
      engine: "lualatex" as const,
      outputs_json: '["pdf"]',
      queued_at: new Date(Date.now() - 1000000).toISOString(),
    };
    const light = { ...heavy, id: job.id, source_sha256: "c".repeat(64) };
    vi.spyOn(f.database.worker, "admissionCandidates").mockReturnValue([light]);
    rememberRenderMemory(
      f.database,
      memoryProfileKey(light, f.config.image),
      407 * MIB,
      true,
    );
    vi.spyOn(admission, "readHostResources").mockReturnValue(
      hostResources(750 * MIB),
    );
    f.processed.mockImplementation((_db, config) => {
      expect(config.containerMemoryBytes).toBe(2048 * MIB);
      f.abort.abort();
      return Promise.resolve();
    });
    await runWorker(f.database, f.config, f.abort.signal);
    expect(f.claimed).toHaveBeenCalledWith(
      f.database,
      f.config.workerId,
      undefined,
      light.id,
    );
    expect(f.failed).not.toHaveBeenCalled();
  });
  it("includes tmpfs output in the available-memory threshold", async () => {
    const f = fixture();
    f.config.outputTmpfs = true;
    f.config.maxOutputBytes = 200 * MIB;
    f.config.minimumAvailableMemoryBytes = 500 * MIB;
    vi.spyOn(admission, "readHostResources").mockReturnValue(
      hostResources(699 * MIB),
    );
    await runWorker(f.database, f.config, f.abort.signal, {
      idleDelay: () => {
        f.abort.abort();
        return Promise.resolve();
      },
    });
    expect(f.claimed).not.toHaveBeenCalled();
    expect(f.database.settings.value("worker_admission", {})).toMatchObject({
      state: "memory_low",
      requiredBytes: 700 * MIB,
    });
  });
  it("does not use a small prediction to bypass severe host memory pressure", async () => {
    const f = fixture();
    f.config.minimumAvailableMemoryBytes = 500 * MIB;
    const candidate = {
      id: job.id,
      user_id: "owner",
      source_sha256: "b".repeat(64),
      entrypoint: "main.tex",
      engine: "lualatex" as const,
      outputs_json: '["pdf"]',
      queued_at: new Date().toISOString(),
    };
    vi.spyOn(f.database.worker, "admissionCandidates").mockReturnValue([
      candidate,
    ]);
    rememberRenderMemory(
      f.database,
      memoryProfileKey(candidate, f.config.image),
      191 * MIB,
      true,
    );
    vi.spyOn(admission, "readHostResources").mockReturnValue(
      hostResources(750 * MIB, { memory: 15 }),
    );
    await runWorker(f.database, f.config, f.abort.signal, {
      idleDelay: () => {
        f.abort.abort();
        return Promise.resolve();
      },
    });
    expect(f.claimed).not.toHaveBeenCalled();
    expect(f.failed).not.toHaveBeenCalled();
  });
  it("keeps low-memory jobs queued without launching a renderer", async () => {
    const f = fixture();
    f.config.minimumAvailableMemoryBytes = 1024;
    vi.spyOn(admission, "readHostResources").mockReturnValue(
      hostResources(512),
    );
    vi.spyOn(f.database.worker, "nextQueued").mockReturnValue({
      id: job.id,
      queued_at: new Date().toISOString(),
    });
    await runWorker(f.database, f.config, f.abort.signal, {
      idleDelay: () => {
        f.abort.abort();
        return Promise.resolve();
      },
    });
    expect(f.claimed).not.toHaveBeenCalled();
    expect(f.processed).not.toHaveBeenCalled();
    expect(f.database.settings.value("worker_admission", null)).toMatchObject({
      state: "memory_low",
    });
  });
  it.each([true, false])(
    "counts waiting, results and Docker checks for the metrics output (enabled: %s)",
    async (enabled) => {
      const f = schedulingFixture();
      f.config.minimumAvailableMemoryBytes = 512 * MIB;
      f.config.metricsEnabled = enabled;
      const read = vi
        .spyOn(admission, "readHostResources")
        .mockReturnValue(hostResources(1));
      let now = 0;
      f.processed.mockImplementation((_db, config, request) => {
        now += 12_000;
        config.observeContainerOomKills?.(1);
        f.finishRender(request);
        return Promise.resolve();
      });
      f.enqueue.render();
      let turns = 0;
      await runWorker(f.database, f.config, f.abort.signal, {
        idle: { timeoutMs: 600_000, now: () => now },
        idleDelay: () => {
          if (++turns === 20) read.mockReturnValue(hostResources(1024 * MIB));
          if (f.processed.mock.calls.length) f.abort.abort();
          now += 1000;
          f.advance(1000);
          return Promise.resolve();
        },
      });
      const [, , , , readEngine, readMetrics] =
        vi.mocked(heartbeat.startWorkerHeartbeat).mock.calls[0] ?? [];
      expect(readEngine?.()).toMatchObject({ state: "ready" });
      if (!enabled) {
        expect(readMetrics).toBeUndefined();
        expect(f.config.observeContainerOomKills).toBeUndefined();
        return;
      }
      const counters = readMetrics?.() as ReturnType<
        ReturnType<typeof createWorkerMetrics>["read"]
      >;
      expect(counters.resourceWaitSeconds).toBeGreaterThanOrEqual(19);
      // The time after the Job is not part of the wait.
      expect(counters.resourceWaitSeconds).toBeLessThanOrEqual(turns);
      expect(counters.oomContainers).toBe(1);
      expect(counters.jobDurations.succeeded).toMatchObject({
        sum: 12,
        count: 1,
      });
    },
  );
  it("records a failed Docker check for the health record", async () => {
    const f = fixture();
    vi.mocked(docker.assertDockerIsolation).mockRejectedValue(
      new Error("unavailable"),
    );
    await runWorker(f.database, f.config, f.abort.signal, {
      idleDelay: () => {
        f.abort.abort();
        return Promise.resolve();
      },
    }).catch(() => undefined);
    const readEngine = vi.mocked(heartbeat.startWorkerHeartbeat).mock
      .calls[0]?.[4];
    expect(readEngine?.()).toMatchObject({ state: "failed" });
    expect(f.processed).not.toHaveBeenCalled();
  });
  it("does not fail a resource-blocked job when its long-wait notice becomes due", async () => {
    const f = fixture();
    f.config.minimumAvailableMemoryBytes = 1024;
    f.config.admissionWaitTimeoutMs = 1000;
    vi.spyOn(admission, "readHostResources").mockReturnValue(
      hostResources(512),
    );
    vi.spyOn(f.database.worker, "nextQueued").mockReturnValue({
      id: job.id,
      queued_at: new Date(Date.now() - 2000).toISOString(),
    });
    await runWorker(f.database, f.config, f.abort.signal, {
      idleDelay: () => {
        f.abort.abort();
        return Promise.resolve();
      },
    });
    expect(f.processed).not.toHaveBeenCalled();
    expect(f.claimed).not.toHaveBeenCalled();
    expect(f.failed).not.toHaveBeenCalled();
  });
  it("holds the queue with few reads and writes, then starts every remaining Job in order", async () => {
    const f = schedulingFixture();
    const { database, config, enqueue, advance, dispatched } = f;
    config.minimumAvailableMemoryBytes = 512 * MIB;
    const read = vi
      .spyOn(admission, "readHostResources")
      .mockImplementation(() =>
        hostResources(1024 * MIB, { memory: pressure }),
      );
    const scan = vi.spyOn(database.worker, "admissionCandidates");
    for (let i = 0; i < 40; i++) enqueue.render();
    enqueue.preview();
    const queued = () =>
      database.raw
        .prepare(
          "SELECT id,error_message FROM jobs WHERE status='queued' ORDER BY queued_at,id",
        )
        .all() as { id: string; error_message: string | null }[];
    const changes = () =>
      (
        database.raw.prepare("SELECT total_changes() AS n").get() as {
          n: number;
        }
      ).n;
    let pressure = 10,
      turns = 0,
      afterFirst = 0;
    const [canceled] = queued();
    const previewHold = () =>
      database.settings.value<string | null>("worker_preview_busy", null);
    await runWorker(database, config, f.abort.signal, {
      idleDelay: () => {
        turns++;
        if (turns === 1) {
          expect(
            queued().map((row) => parseHostResourceWait(row.error_message)),
          ).toEqual(
            Array(40).fill({ reason: "memory_pressure", longWait: false }),
          );
          afterFirst = changes();
        }
        if (turns <= 30) {
          const refreshedAt = Math.floor((turns - 1) / 10) * 10_000;
          expect(previewHold()).toBe(f.at(refreshedAt));
        }
        if (turns === 30) {
          expect(dispatched).toEqual([]);
          expect(scan).not.toHaveBeenCalled();
          expect(read).toHaveBeenCalledTimes(6);
          // Refresh the render and preview snapshots without rewriting each Job.
          expect(changes() - afterFirst).toBeLessThanOrEqual(6);
          expect(database.jobs.cancel(canceled?.id ?? "", f.at())).toBe(1);
          pressure = 0;
        }
        if (turns > 40) f.abort.abort();
        advance(1000);
        return Promise.resolve();
      },
    });
    expect(previewHold()).toBeNull();
    expect(dispatched.filter(([kind]) => kind === "render")).toHaveLength(39);
    expect(dispatched.filter(([kind]) => kind === "preview")).toHaveLength(1);
    // The next reading after the recovery starts work.
    expect(dispatched[0]?.[1]).toBeLessThanOrEqual(35_000);
    expect(queued()).toEqual([]);
    expect(f.failed).not.toHaveBeenCalled();
    expect(database.jobs.get(canceled?.id ?? "")?.status).toBe("canceled");
  });
  it("lets work with a smaller requirement start while renders wait for memory", async () => {
    const f = schedulingFixture();
    f.config.minimumAvailableMemoryBytes = 512 * MIB;
    vi.spyOn(admission, "readHostResources").mockReturnValue(
      hostResources(400 * MIB),
    );
    f.enqueue.render();
    f.enqueue.preview();
    f.enqueue.probe();
    await runWorker(f.database, f.config, f.abort.signal, {
      idleDelay: () => {
        f.abort.abort();
        return Promise.resolve();
      },
    });
    expect(f.dispatched.map(([kind]) => kind)).toEqual(["preview"]);
  });
  it("marks a long wait without failing it and updates a changed reason", async () => {
    const f = schedulingFixture();
    f.config.minimumAvailableMemoryBytes = 512 * MIB;
    f.config.admissionWaitTimeoutMs = 60_000;
    const read = vi
      .spyOn(admission, "readHostResources")
      .mockReturnValue(hostResources(1));
    f.enqueue.render();
    const id = "job_queued_1";
    const seen = new Set<string>();
    let turns = 0;
    await runWorker(f.database, f.config, f.abort.signal, {
      idleDelay: () => {
        const wait = parseHostResourceWait(
          f.database.jobs.get(id)?.error_message,
        );
        seen.add(`${wait?.reason} ${wait?.longWait}`);
        if (++turns === 20)
          read.mockReturnValue(hostResources(1024 * MIB, { io: 70 }));
        if (turns === 90) f.abort.abort();
        f.advance(1000);
        return Promise.resolve();
      },
    });
    expect([...seen]).toEqual([
      "memory_low false",
      "io_pressure false",
      "io_pressure true",
    ]);
    expect(f.database.jobs.get(id)?.status).toBe("queued");
    expect(f.database.settings.value("worker_admission", null)).toMatchObject({
      state: "io_pressure",
      blockedSince: f.at(0),
    });
  });
  it("does not claim another job or finish shutdown before the active render completes", async () => {
    const f = fixture();
    let ready!: () => void, finish!: () => void;
    const started = new Promise<void>((resolve) => {
        ready = resolve;
      }),
      active = new Promise<void>((resolve) => {
        finish = resolve;
      });
    f.processed.mockImplementation(async () => {
      ready();
      await active;
    });
    const run = runWorker(f.database, f.config, f.abort.signal);
    await started;
    f.abort.abort();
    expect(f.stopped).not.toHaveBeenCalled();
    expect(f.claimed).toHaveBeenCalledOnce();
    finish();
    await run;
    expect(f.stopped).toHaveBeenCalledOnce();
    expect(f.claimed).toHaveBeenCalledOnce();
    expect(f.failed).not.toHaveBeenCalled();
  });
  it("does not claim after a stop arriving during startup recovery", async () => {
    const f = fixture();
    f.recover.mockImplementation(() => {
      f.abort.abort();
      return Promise.resolve();
    });
    await runWorker(f.database, f.config, f.abort.signal);
    expect(f.claimed).not.toHaveBeenCalled();
    expect(f.stopped).toHaveBeenCalledOnce();
  });
  it("recovers an installed worker's stale lease while the new image is unavailable", async () => {
    const f = schedulingFixture();
    const root = await mkdtemp(join(tmpdir(), "worker-upgrade-"));
    f.config.storageRoot = root;
    f.recover.mockRestore();
    vi.mocked(heartbeat.startWorkerHeartbeat).mockRestore();
    f.enqueue.render();
    f.database.raw
      .prepare("UPDATE jobs SET id=? WHERE id='job_queued_1'")
      .run(job.id);
    const previous = f.database.worker.claimNext(
      "installed-worker",
      f.at(-30_000),
      f.at(-1),
    );
    if (!previous) throw new Error("Could not seed the installed lease");
    const attempt = join(
      root,
      "jobs",
      job.id,
      "attempts",
      String(previous.lease_generation),
    );
    await mkdir(attempt, { recursive: true });
    f.database.settings.upsert(
      "worker_heartbeat",
      { workerId: "installed-worker" },
      "tests",
      f.at(-1),
    );
    f.enqueue.render();
    const containerId = "a".repeat(64);
    vi.spyOn(docker, "runDocker").mockResolvedValue(containerId);
    const stop = vi.spyOn(docker, "dockerStopVerified").mockResolvedValue();
    const probe = vi
      .mocked(docker.assertRendererAdmission)
      .mockRejectedValue(new Error("Renderer image unavailable"));
    try {
      await runWorker(f.database, f.config, f.abort.signal, {
        idleDelay: async () => {
          expect(f.database.worker.runtimeState(job.id)).toMatchObject({
            status: "failed",
            lease_owner: null,
          });
          expect(f.database.jobs.get("job_queued_2")?.status).toBe("queued");
          expect(
            f.database.settings.value("worker_heartbeat", {}),
          ).toMatchObject({ workerId: f.config.workerId, stopping: false });
          f.abort.abort();
          await expect(lstat(attempt)).rejects.toMatchObject({
            code: "ENOENT",
          });
        },
      });
      expect(stop).toHaveBeenCalledWith(containerId);
      expect(stop.mock.invocationCallOrder[0]).toBeLessThan(
        probe.mock.invocationCallOrder[0] ?? 0,
      );
      expect(f.dispatched).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  it.each([
    ["auto", true],
    ["project-quota", true],
    ["auto", false],
  ] as const)(
    "retries disk admission on the same image in %s mode (mount failure: %s)",
    async (configuredMode, mountFailure) => {
      const f = schedulingFixture();
      const pool = await mkdtemp(join(tmpdir(), "worker-output-retry-"));
      f.config.outputDisk = { pool, blocks: 1, inodes: 20 };
      f.config.outputState = { backend: "ext4-project", configuredMode };
      const verified = {
        byteLimitEffective: true,
        fileCountLimitEffective: true,
      };
      vi.spyOn(outputSettings, "verifyRendererOutputQuota").mockReturnValue(
        verified,
      );
      vi.spyOn(output, "assertRendererOutputDisk").mockReturnValue(verified);
      vi.spyOn(locks, "acquireInheritedMutationLockForPath").mockResolvedValue({
        fd: 3,
        release: () => Promise.resolve(),
      });
      const probed: string[] = [];
      const processed: string[] = [];
      vi.mocked(docker.assertRendererAdmission).mockImplementation((config) => {
        probed.push(config.outputDisk ? "disk" : "monitoring");
        if (probed.length === 1)
          return Promise.reject(
            mountFailure
              ? new docker.RendererOutputProbeFailed("Output mount unavailable")
              : new docker.RendererDockerProbeInterrupted(
                  "Renderer image unavailable",
                ),
          );
        return Promise.resolve();
      });
      f.enqueue.render();
      f.processed.mockImplementation((_database, config, request) => {
        f.finishRender(request);
        processed.push(config.outputDisk ? "disk" : "monitoring");
        if (config.outputDisk) f.abort.abort();
        else if (processed.length === 1) {
          vi.setSystemTime(Date.now() + 30_000);
          f.enqueue.render();
        }
        return Promise.resolve();
      });
      let waits = 0;
      try {
        await runWorker(f.database, f.config, f.abort.signal, {
          idleDelay: () => {
            if (++waits >= 8) f.abort.abort();
            vi.setSystemTime(Date.now() + 5_000);
            return Promise.resolve();
          },
        });
        const fellBack = configuredMode === "auto" && mountFailure;
        expect(probed).toEqual(
          fellBack ? ["disk", "monitoring", "disk"] : ["disk", "disk"],
        );
        expect(processed).toEqual(fellBack ? ["monitoring", "disk"] : ["disk"]);
      } finally {
        await rm(pool, { recursive: true, force: true });
      }
    },
  );

  it.each([false, true])(
    "hands a deferred render to recovery immediately and serves older waits first (restart: %s)",
    async (restart) => {
      const f = schedulingFixture();
      f.recover.mockRestore();
      f.enqueue.render();
      f.database.raw
        .prepare("UPDATE jobs SET id=? WHERE id='job_queued_1'")
        .run(job.id);
      f.advance(100);
      f.enqueue.render();
      const inventory = vi.spyOn(docker, "runDocker").mockResolvedValue("");
      const error = new docker.RendererCleanupDeferred(
        "private /work/secret",
        { cause: new Error("secret") },
        { operation: "container_list", stage: "svg", attempts: 3, exitCode: 0 },
      );
      const oldWorker = f.config.workerId;
      f.processed.mockImplementationOnce(() => {
        f.advance(500);
        if (restart) f.abort.abort();
        return Promise.reject(error);
      });
      const start = async (abort: AbortController) =>
        runWorker(f.database, f.config, abort.signal, {
          idleDelay: () => {
            abort.abort();
            return Promise.resolve();
          },
        });
      await start(f.abort);
      if (restart) {
        expect(inventory).not.toHaveBeenCalled();
        expect(f.database.worker.staleLeases(f.at())).toMatchObject([
          { id: job.id, lease_generation: 1 },
        ]);
        f.database.settings.upsert(
          "worker_heartbeat",
          { workerId: oldWorker },
          "test",
          f.at(),
        );
        f.config.workerId = "replacement";
        await start(new AbortController());
      }
      expect(
        f.processed.mock.calls.map(([, , r]) => [
          r.id,
          r.lease_generation,
          r.queueWaitMs,
        ]),
      ).toEqual([
        [job.id, 1, 100],
        ["job_queued_2", 1, 500],
        [job.id, 3, 0],
      ]);
      expect(inventory).toHaveBeenCalledOnce();
      const logs = JSON.stringify(vi.mocked(console.error).mock.calls);
      expect(logs).toContain("container_list");
      expect(logs).toContain("recoveryRequested");
      expect(logs).not.toContain("secret");
      expect(f.at()).toBe(f.at(600));
    },
  );
  it.each([false, true])(
    "admits only an unrelated render when both private containers fit (capacity: %s)",
    async (capacity) => {
      const f = schedulingFixture();
      f.config.minimumAvailableMemoryBytes = 256 * MIB;
      f.config.maximumMemoryBytes = 512 * MIB;
      f.config.outputTmpfs = true;
      const free = (capacity ? 2048 : 800) * MIB;
      vi.spyOn(admission, "readHostResources").mockReturnValue(
        hostResources(free, {
          cgroup: {
            status: "ok",
            availableBytes: free,
            limitBytes: 4096 * MIB,
            highBytes: null,
            memoryPsiPercent: 0,
            ioPsiPercent: 0,
            oomKills: 0,
          },
          storage: [
            {
              roles: ["data", "docker"],
              status: "ok",
              totalBytes: 32 * 1024 * MIB,
              availableBytes: 16 * 1024 * MIB,
              availableInodes: 1_000_000,
              writable: true,
            },
          ],
        }),
      );
      f.enqueue.render();
      f.enqueue.render();
      f.processed.mockImplementationOnce(() => {
        f.enqueue.inspection(f.at(-60_000));
        return Promise.reject(
          new docker.RendererCleanupDeferred("daemon unavailable"),
        );
      });
      await runWorker(f.database, f.config, f.abort.signal, {
        idleDelay: () => {
          f.abort.abort();
          return Promise.resolve();
        },
      });
      expect(f.database.jobs.get("job_queued_1")?.status).toBe("validating");
      expect(f.database.jobs.get("job_queued_2")?.status).toBe(
        capacity ? "succeeded" : "queued",
      );
      expect(f.inspection).not.toHaveBeenCalled();
      expect(f.processed).toHaveBeenCalledTimes(capacity ? 2 : 1);
      expect(f.recover).toHaveBeenCalledTimes(2);
    },
  );
  it("keeps unknown container state out of failure publication and pauses new claims", async () => {
    const f = fixture();
    f.processed.mockRejectedValue(
      new docker.RendererCleanupDeferred("unavailable"),
    );
    vi.spyOn(f.database.worker, "runtimeState").mockReturnValue({
      status: "running",
      lease_owner: f.config.workerId,
      lease_generation: 1,
      cancel_requested_at: null,
    });
    let waits = 0;
    await runWorker(f.database, f.config, f.abort.signal, {
      idleDelay: () => {
        waits++;
        f.abort.abort();
        return Promise.resolve();
      },
    });
    expect(waits).toBe(1);
    expect(f.claimed).toHaveBeenCalledOnce();
    expect(f.failed).not.toHaveBeenCalled();
  });
  it.each([
    ["failed", 1],
    ["canceled", 1],
    ["queued", 0],
  ] as const)(
    "counts a Job once when recovery settles it as %s",
    async (settled, count) => {
      const f = fixture();
      f.config.metricsEnabled = true;
      let now = 0,
        status = "running";
      f.processed.mockImplementation(() => {
        now += 7_000;
        return Promise.reject(
          new docker.RendererCleanupDeferred("unavailable"),
        );
      });
      vi.spyOn(f.database.worker, "runtimeState").mockImplementation(() => ({
        status,
        lease_owner: null,
        lease_generation: 2,
        cancel_requested_at: null,
      }));
      f.claimed.mockReturnValueOnce(job).mockReturnValue(undefined);
      let waits = 0;
      await runWorker(f.database, f.config, f.abort.signal, {
        idle: { timeoutMs: 3_600_000, now: () => now },
        idleDelay: () => {
          // The wait for recovery is not processing time.
          now += 60_000;
          if (++waits === 2) status = settled;
          if (waits === 4) f.abort.abort();
          return Promise.resolve();
        },
      });
      const read = vi.mocked(heartbeat.startWorkerHeartbeat).mock.calls[0]?.[5];
      const { jobDurations } = read?.() as ReturnType<
        ReturnType<typeof createWorkerMetrics>["read"]
      >;
      const counted = Object.entries(jobDurations).filter(
        ([, value]) => value.count,
      );
      expect(
        counted.map(([result, value]) => [result, value.count, value.sum]),
      ).toEqual(count ? [[settled, 1, 7]] : []);
    },
  );
  it("waits for the previous worker's still-valid attempt until periodic recovery settles it", async () => {
    let now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const f = fixture();
    f.database.settings.upsert(
      "worker_heartbeat",
      { workerId: "previous" },
      "fixture",
      new Date(now).toISOString(),
    );
    vi.spyOn(f.database.worker, "ownedActiveJobIds").mockReturnValue([job.id]);
    let status = "running";
    vi.spyOn(f.database.worker, "runtimeState").mockImplementation(() => ({
      status,
      lease_owner: "previous",
      lease_generation: 1,
      cancel_requested_at: null,
    }));
    f.recover.mockImplementation(() => {
      if (f.recover.mock.calls.length > 1) status = "queued";
      return Promise.resolve();
    });
    f.claimed.mockImplementation(() => {
      expect(status).toBe("queued");
      return job;
    });
    f.processed.mockImplementation(() => {
      f.abort.abort();
      return Promise.resolve();
    });
    await runWorker(f.database, f.config, f.abort.signal, {
      idleDelay: () => {
        expect(f.claimed).not.toHaveBeenCalled();
        now += 10_000;
        return Promise.resolve();
      },
    });
    expect(f.recover).toHaveBeenCalledTimes(2);
    expect(f.claimed).toHaveBeenCalledOnce();
    expect(f.stopped).toHaveBeenCalledOnce();
  });
});
