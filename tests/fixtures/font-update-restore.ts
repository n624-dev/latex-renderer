import {
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { expect, vi } from "vitest";
import {
  FontUpdates,
  RendererDatabase,
  pinnedFontIds,
  registerReadyRender,
  revisionFontIds,
} from "@latex-renderer/database";
import { newId, nowIso, sha256Hex } from "@latex-renderer/shared";
import { zipSingleTex } from "@latex-renderer/shared/source-preflight";
import * as docker from "../../apps/renderer-worker/src/docker.js";
import { processJob } from "../../apps/renderer-worker/src/job-processor.js";
import { renderFonts } from "../../apps/renderer-worker/src/render-fonts.js";
import { fontInspectionSchema } from "../../packages/contracts/src/font-supply.js";
import { withFontUpdateOwner } from "../../packages/database/src/font-update-restart.js";
import { reconcileFontUpdateOnStartup } from "../../deploy/scripts/font-update-startup.mjs";
import { inspectFont } from "../../packages/renderer-core/src/font-parser.js";
import { RendererFontStore } from "../../packages/renderer-core/src/font-store.js";
import { defined } from "../helpers/assert-defined.js";
import {
  blob,
  fontUpdateWorker,
  unpackedRegistration,
} from "../helpers/font-evidence.js";
import { sourcePipelineFixture } from "../helpers/source-pipeline.js";
import { policy } from "./scheduled-font-update.js";

const userId = "user_owner";
const filename = "Features.otf";

function candidate(file: string, version: string) {
  const { record, contents } = unpackedRegistration(userId, version);
  const bytes = readFileSync(join("tests/fixtures/managed-fonts", file));
  const output = { sha256: sha256Hex(bytes), size: bytes.length };
  const source = {
    ...defined(record.source),
    version: version.repeat(40),
    artifact: output,
  };
  const inspection = fontInspectionSchema.parse({
    filename: file,
    original: output,
    output,
    unpack: null,
    faces: inspectFont(file, bytes),
  });
  const read = (hash: string) =>
    hash === output.sha256
      ? bytes
      : Buffer.from(
          defined(contents.find((text) => blob(text).sha256 === hash)),
        );
  return {
    input: { source, inspection, version, license: record.license },
    read,
  };
}

function own<T>(
  db: RendererDatabase,
  storage: string,
  targetId: number,
  { input }: ReturnType<typeof candidate>,
  work: (id: string) => Promise<T>,
) {
  const updates = new FontUpdates(db.raw);
  const revision = updates.target(targetId).revision;
  const pin = input.source;
  return withFontUpdateOwner(
    db,
    storage,
    {
      targetId,
      revision,
      ownerId: userId,
      securityVersion: 1,
      type: "apply",
      pin,
      packFilesSha256: null,
      reviewSha256: input.license.evidence.sha256,
    },
    (id, at, _grantId, directoryId) => {
      updates.start(
        targetId,
        revision,
        { id, type: "apply", priority: "normal", pin, directoryId },
        at,
      );
      return id;
    },
    work,
  );
}

function queue(
  db: RendererDatabase,
  sourceId: string,
  projectId: string,
  selection: { fontId: string } | { revisionId: string },
) {
  const id = newId("job");
  const principal = db.webPrincipals.ensure(userId);
  const revisionId = db.transaction(() =>
    registerReadyRender(
      db,
      {
        rendererVersion: "test",
        maxOutputBytes: 1024 ** 2,
        maxQueueLength: 10,
        maxUserStorageBytes: 2 ** 24,
      },
      {
        id,
        userId,
        actor: { userId, type: "user", id: userId },
        action: "render.created",
        serviceAccountId: principal.service_account_id,
        apiKeyId: principal.api_key_id,
        sourceId,
        engine: "lualatex",
        outputs: ["pdf"],
        timestamp: nowIso(),
        entrypoint: "main.tex",
        ...("revisionId" in selection
          ? { project: { projectId, revisionId: selection.revisionId } }
          : {
              fontIds: [selection.fontId],
              project: {
                projectId,
                displayName: "Test",
                originalFilename: "test.zip",
                outputs: ["pdf"],
              },
            }),
      },
    ),
  );
  return { id, revisionId: defined(revisionId) };
}

function directory(storage: string) {
  const { dev, ino } = statSync(join(storage, "fonts"), { bigint: true });
  return { dev, ino };
}

function fontFiles(storage: string) {
  const path = join(storage, "fonts");
  return readdirSync(path)
    .sort()
    .map((name) => {
      const file = join(path, name);
      const { dev, ino, ctimeNs } = statSync(file, { bigint: true });
      expect(sha256Hex(readFileSync(file))).toBe(name);
      return { name, dev, ino, ctimeNs };
    });
}

export async function prepareFontRestore(
  database: string,
  storage: string,
  credential?: Parameters<
    RendererDatabase["browserAuth"]["upsertCredential"]
  >[0],
) {
  const db = new RendererDatabase(database);
  try {
    db.migrate();
    const timestamp = nowIso();
    db.users.insertInvitation({
      id: userId,
      displayName: "Owner",
      role: "owner",
      createdBy: "test",
      timestamp,
    });
    if (credential) db.browserAuth.upsertCredential(credential);
    const updates = new FontUpdates(db.raw);
    const targetId = updates.create(userId, "google-fonts", "sample");
    updates.configure(targetId, 0, policy);
    const store = new RendererFontStore(db, storage, 2 ** 24, 0);
    const stage = async (id: string, entry: ReturnType<typeof candidate>) =>
      defined(
        (
          await store.stageUpdate(
            userId,
            id,
            [entry.input],
            entry.read,
            new AbortController().signal,
            () => true,
          )
        )[0],
      );
    const first = candidate(filename, "1");
    const published = await own(db, storage, targetId, first, async (id) => {
      const fontId = await stage(id, first);
      await updates.switchSelection(
        storage,
        {
          id,
          action: "activate",
          revision: updates.target(targetId).revision,
          expectedActive: null,
        },
        fontUpdateWorker(),
      );
      return { id, fontId, sha256: first.input.inspection.output.sha256 };
    });

    const projectId = newId("project");
    const sourceId = newId("source");
    const storageKey = `sources/${sourceId}/source.zip`;
    const zip = zipSingleTex(
      Buffer.from(String.raw`% pipeline-pages: 1
\documentclass{article}
\usepackage{fontspec}
\setmainfont{${filename}}
\begin{document}A fi\end{document}`),
    );
    mkdirSync(dirname(join(storage, storageKey)), { recursive: true });
    writeFileSync(join(storage, storageKey), zip);
    db.sources.insertReserved({
      id: sourceId,
      ownerUserId: userId,
      size: zip.length,
      sha256: sha256Hex(zip),
      storageKey,
      timestamp,
      expiresAt: new Date(Date.now() + 86400000).toISOString(),
    });
    db.sources.transition(sourceId, ["reserved"], "ready", timestamp, {
      paths_json: JSON.stringify(["main.tex"]),
    });
    db.projects.insert({
      id: projectId,
      ownerUserId: userId,
      displayName: "Test",
      timestamp,
    });
    const job = queue(db, sourceId, projectId, published);

    const next = candidate("Axis.ttf", "2");
    await expect(
      own(db, storage, targetId, next, async (id) => {
        await stage(id, next);
        throw new Error("Stopped before publication");
      }),
    ).rejects.toThrow("Stopped before publication");
    const history = updates.history(targetId);
    expect(history).toMatchObject([
      { status: "running", role: "staged" },
      { id: published.id, status: "succeeded", role: "active" },
    ]);
    const pending = String(defined(history[0]).id);
    const staged = defined(
      db.raw
        .prepare(
          "SELECT font_id FROM font_update_registrations WHERE operation_id=?",
        )
        .get(pending),
    );
    return {
      job,
      sourceId,
      projectId,
      targetId,
      published,
      pending,
      staged: String(staged.font_id),
      next,
      history,
      original: directory(storage),
      files: fontFiles(storage).map(({ name }) => name),
      source: sha256Hex(zip),
      storageKey,
      oldJob: defined(db.jobs.get(job.id)),
    };
  } finally {
    db.close();
  }
}

async function renderSavedRevision(
  db: RendererDatabase,
  storageRoot: string,
  databasePath: string,
  id: string,
) {
  const fixture = await sourcePipelineFixture({}, { listenForHttp: false });
  try {
    // Use the fixture's renderer boundary with the restored queue and files.
    const config = { ...fixture.config, databasePath, storageRoot };
    const claimed = defined(
      db.worker.claimNext(
        config.workerId,
        nowIso(),
        new Date(Date.now() + 30000).toISOString(),
        undefined,
        id,
      ),
    );
    expect(claimed.hasFonts).toBe(true);
    await processJob(db, config, claimed);
    expect(db.jobs.get(id)?.status).toBe("succeeded");
    const [request, jobId] = defined(
      vi.mocked(docker.spawnRenderer).mock.lastCall,
    );
    expect(jobId).toBe(id);
    expect(request.renderFonts).toEqual(await renderFonts(db, storageRoot, id));
  } finally {
    await fixture.close();
  }
}

export async function checkFontRestore(
  data: string,
  saved: Awaited<ReturnType<typeof prepareFontRestore>>,
  mode: "lockdown" | "normal",
) {
  const { job, targetId, published, pending, staged } = saved;
  const database = join(data, "renderer.sqlite3");
  const storage = join(data, "storage");
  const destination = directory(storage);
  expect(destination).not.toEqual(saved.original);
  const files = fontFiles(storage);
  expect(files.map(({ name }) => name)).toEqual(saved.files);
  expect(saved.files).toContain(saved.next.input.inspection.output.sha256);
  const checkFiles = () => {
    expect(directory(storage)).toEqual(destination);
    expect(fontFiles(storage)).toEqual(files);
    expect(sha256Hex(readFileSync(join(storage, saved.storageKey)))).toBe(
      saved.source,
    );
  };
  const checkJob = async (db: RendererDatabase, id: string) => {
    expect(db.jobs.get(id)).toMatchObject({
      status: "queued",
      project_revision_id: job.revisionId,
      source_id: saved.sourceId,
    });
    expect(pinnedFontIds(db, id)).toEqual([published.fontId]);
    expect(await renderFonts(db, storage, id)).toMatchObject([
      {
        path: join(storage, "fonts", published.sha256),
        filename,
        sha256: published.sha256,
      },
    ]);
  };
  const checkCancelled = async (db: RendererDatabase) => {
    expect(db.settings.value("maintenance_mode", null)).toBe(mode);
    const history = new FontUpdates(db.raw).history(targetId);
    expect(history).toHaveLength(2);
    expect(history[0]).toMatchObject({
      id: pending,
      status: "failed",
      error: "cancelled",
      cancellationReason: "storage_changed",
      role: null,
    });
    expect(history[0]?.error).toMatch(/\S/);
    expect(history[0]?.finishedAt).toBeTypeOf("string");
    expect(history[1]).toEqual(saved.history[1]);
    expect(
      db.raw
        .prepare("SELECT * FROM font_update_registrations WHERE operation_id=?")
        .get(pending),
    ).toBeUndefined();
    expect(
      db.raw
        .prepare("SELECT state,expires_at FROM font_versions WHERE id=?")
        .get(staged),
    ).toEqual({ state: "deleting", expires_at: null });
    expect(
      db.raw
        .prepare(
          "SELECT font_id FROM font_update_registrations WHERE operation_id=?",
        )
        .all(published.id),
    ).toEqual([{ font_id: published.fontId }]);
    expect(db.fonts.list(userId)).toMatchObject([
      { id: published.fontId, state: "ready", sha256: published.sha256 },
    ]);
    expect(revisionFontIds(db, job.revisionId)).toEqual([published.fontId]);
    expect(db.jobs.get(job.id)).toEqual(saved.oldJob);
    await checkJob(db, job.id);
    checkFiles();
    return history;
  };

  const startup = (db: RendererDatabase) =>
    reconcileFontUpdateOnStartup(db, storage);
  const restored = new RendererDatabase(database);
  let history: typeof saved.history;
  try {
    // Restoration preserves the pending claim. Only startup retires it.
    expect(new FontUpdates(restored.raw).history(targetId)).toEqual(
      saved.history,
    );
    expect(
      restored.raw
        .prepare(
          `SELECT stage_prepared,font_id,state,sha256 FROM font_update_operations o
      JOIN font_update_registrations r ON r.operation_id=o.id
      JOIN font_versions f ON f.id=r.font_id WHERE o.id=?`,
        )
        .get(pending),
    ).toEqual({
      stage_prepared: 1,
      font_id: staged,
      state: "staging",
      sha256: saved.next.input.inspection.output.sha256,
    });
    expect(await startup(restored)).toEqual({
      status: "cancelled",
      id: pending,
    });
    history = await checkCancelled(restored);
  } finally {
    restored.close();
  }

  const restarted = new RendererDatabase(database);
  try {
    expect(await startup(restarted)).toEqual({ status: "idle" });
    expect(await checkCancelled(restarted)).toEqual(history);
    // The guided restore still requires the owner to reopen normal use.
    if (mode === "lockdown")
      restarted.settings.upsert("maintenance_mode", "normal", userId, nowIso());
    const again = queue(restarted, saved.sourceId, saved.projectId, {
      revisionId: job.revisionId,
    });
    await checkJob(restarted, again.id);
    await renderSavedRevision(restarted, storage, database, again.id);
    await own(restarted, storage, targetId, saved.next, async (id) => {
      expect(id).not.toBe(pending);
      const updates = new FontUpdates(restarted.raw);
      expect(updates.history(targetId)[0]).toMatchObject({
        id,
        status: "running",
      });
      await checkJob(restarted, job.id);
      updates.fail(id, "cancelled");
    });
    checkFiles();
  } finally {
    restarted.close();
  }
}
