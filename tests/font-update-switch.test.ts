import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  FontUpdates,
  RendererDatabase,
  StorageFileMismatchError,
  pinnedFontIds,
  revisionFontIds,
} from "@latex-renderer/database";
import { fontInspectionSchema } from "../packages/contracts/src/font-supply.js";
import { fontBackupRows } from "../deploy/scripts/backup-boundary.mjs";
import { acquireMutationLockForPath } from "../deploy/scripts/mutation-lock.mjs";
import {
  protectBackupFiles,
  withBackupFontProtection,
} from "../deploy/scripts/backup-source-protection.mjs";
import { collectFonts } from "../packages/database/src/font-cleanup.js";
import { FontGenerationRetention } from "../packages/database/src/font-generation-retention.js";
import { validateFontSelection } from "../packages/database/src/font-selection.js";
import { recordedPinnedFonts } from "../packages/renderer-core/src/pdf-inspection.js";
import { RendererFontStore } from "../packages/renderer-core/src/font-store.js";
import { projectWriter, saveRevision } from "./fixtures/font-update-project.js";
import { quiet, retirementDirectory } from "./fixtures/font-retirement.js";
import { idle, updater } from "./fixtures/scheduled-font-update.js";
import { defined } from "./helpers/assert-defined.js";
import { sourcePipelineFixture } from "./helpers/source-pipeline.js";
import {
  blob,
  fontUpdateWorker,
  unpackedRegistration,
  type WorkerAdapter,
} from "./helpers/font-evidence.js";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "font-switch-"));
  const path = join(root, "db");
  const db = new RendererDatabase(path);
  db.migrate();
  const other = new RendererDatabase(path);
  onTestFinished(() => {
    other.close();
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  db.users.insertInvitation({
    id: "alice",
    role: "admin",
    displayName: "Alice",
    createdBy: "test",
    timestamp: "date",
  });
  const visible = () => other.fonts.list("alice").map((row) => row.id);
  return { db, root, path, other, visible, ...switchSetup(db, root, "alice") };
}

function switchSetup(db: RendererDatabase, root: string, owner: string) {
  const updates = new FontUpdates(db.raw);
  const store = new RendererFontStore(db, root, 2 ** 24, 0);
  const target = updates.create(owner, "google-fonts", "sample");
  updates.configure(target, 0, {
    enabled: true,
    normal: false,
    security: false,
    pin: null,
  });
  const revision = () => updates.target(target).revision;
  const stage = async (digit: string, interrupt?: (hash: string) => void) => {
    const { row, record, contents } = unpackedRegistration(owner, digit);
    const source = { ...defined(record.source), version: digit.repeat(40) };
    const id = "updop_" + digit;
    updates.start(target, revision(), {
      id,
      priority: "normal",
      type: "apply",
      pin: source,
    });
    const [face] = fontInspectionSchema.shape.faces.parse(
      JSON.parse(row.faces),
    );
    const inspection = fontInspectionSchema.parse({
      filename: "Family.ttc",
      original: record.original,
      output: record.output,
      unpack: record.unpack,
      faces: [
        face,
        {
          ...face,
          index: 1,
          style: "Bold",
          weight: 700,
          postScriptName: "Test-Bold",
        },
      ],
    });
    const ids = await store.stageUpdate(
      owner,
      id,
      [{ inspection, version: digit, license: record.license, source }],
      (hash) => {
        interrupt?.(hash);
        return Buffer.from(
          defined(contents.find((text) => blob(text).sha256 === hash)),
        );
      },
      new AbortController().signal,
      () => true,
    );
    return { id, font: defined(ids[0]), source };
  };
  const activate = (
    id: string,
    expectedActive: string | null,
    adapter = fontUpdateWorker(),
  ) =>
    updates.switchSelection(
      root,
      { action: "activate", id, revision: revision(), expectedActive },
      adapter,
    );
  return { store, updates, target, revision, stage, activate };
}

it("checks and renders the saved success after a switch without reopening it for selection", async () => {
  const f = await sourcePipelineFixture();
  onTestFinished(f.close);
  const { database: db, renders, storage } = f;
  const actor = {
    userId: "pipeline_user",
    scopes: ["mcp:read", "mcp:render"],
  } as const;
  const { stage, activate } = switchSetup(db, storage, actor.userId);
  const first = await stage("1");
  await activate(first.id, null);
  const source = await renders.createSource(actor, [
    {
      path: "main.tex",
      text: String.raw`% pipeline-pages: 1
\setmainfont{Test-Regular}`,
    },
  ]);
  const input = {
    sourceId: source.id,
    entrypoint: "main.tex",
    engine: "lualatex",
  } as const;
  const projectId = renders.createProject(actor, "Saved").id;
  const revisionId = renders.attachProjectRevision(actor, {
    ...input,
    fontIds: [first.font],
    projectId,
    displayName: "First",
    originalFilename: "main.tex",
    outputs: ["pdf"],
  }).id;
  const saved = { projectId, revisionId, diagnosis: {} };
  const next = await stage("2");
  await activate(next.id, first.id);
  expect(db.fonts.list(actor.userId).map((font) => font.id)).toEqual([
    next.font,
  ]);
  expect(() => db.fonts.inspect(actor.userId, first.font)).toThrow(
    /unavailable/,
  );
  const direct = await renders.fontDependencies(actor, {
    ...input,
    fontIds: [first.font],
  });
  expect(direct.selectionIssues).toEqual([
    { id: first.font, reason: "missing_or_inaccessible" },
  ]);
  expect(direct.candidates.map((font) => font.id)).toEqual([next.font]);
  const report = await renders.fontDependencies(actor, saved);
  expect(report).toMatchObject({
    unavailable: [],
    selectionIssues: [],
    items: [{ status: "available" }],
    diagnosis: { items: [{ state: "not_checked" }] },
    candidates: [
      { id: first.font, version: "1", selected: true },
      { id: next.font, version: "2", selected: false },
    ],
  });
  const display = db.fonts.recordedRevisionSelection(revisionId, actor.userId);
  expect(display).toEqual([
    { id: first.font, name: "Family.ttc", version: "1" },
  ]);
  expect(
    db.fonts.recordedRevisionSelection(revisionId, "pipeline_other"),
  ).toBeNull();
  const job = await renders.renderProjectRevision(actor, projectId, revisionId);
  expect(pinnedFontIds(db, job.id)).toEqual([first.font]);
  expect(db.fonts.recordedSelection(job.id, actor.userId)).toEqual(display);
  await f.runNext();
  expect(db.jobs.get(job.id)?.status).toBe("succeeded");
  rmSync(join(storage, "fonts", blob("output").sha256));
  expect(
    (await renders.fontDependencies(actor, saved)).selectionIssues,
  ).toEqual([{ id: first.font, reason: "missing_or_damaged" }]);
  db.raw
    .prepare("UPDATE revision_fonts SET font_id=? WHERE revision_id=?")
    .run(next.font, revisionId);
  expect(
    db.fonts.recordedRevisionSelection(revisionId, actor.userId),
  ).toBeNull();
  await expect(renders.fontDependencies(actor, saved)).rejects.toMatchObject({
    code: "FONT_REVISION",
  });
});

it("binds before writing, hides direct IDs and leaves backup leases intact after interruption", async () => {
  const { db, root, other, store, updates, stage, visible } = fixture();
  const clean = () =>
    withBackupFontProtection(root, (ids) =>
      collectFonts(db.raw, root, ids, new Date().toISOString(), 100),
    );
  const bound = () =>
    other.raw.prepare("SELECT font_id FROM font_update_registrations").get();
  await expect(
    stage("1", (hash) => {
      if (hash !== blob("Terms").sha256) return;
      expect(bound()).toBeDefined();
      expect(visible()).toEqual([]);
      expect(fontBackupRows(other.raw)).toEqual([]);
      throw new Error("storage interrupted");
    }),
  ).rejects.toThrow(/storage interrupted/);
  expect(bound()).toBeUndefined();
  expect(visible()).toEqual([]);
  await clean();

  const { id, font } = await stage("2");
  expect(bound()?.font_id).toBe(font);
  expect(store.page("alice")).toMatchObject({ items: [], hasMore: false });
  expect(() => store.registeredFonts("alice", undefined, font)).toThrow(
    /unavailable/,
  );
  expect(() => db.fonts.rights("alice", font)).toThrow(/unavailable/);
  for (const action of ["share", "disable", "delete"] as const)
    expect(() => store.change("alice", font, action)).toThrow(/unavailable/);
  await expect(store.exportPack("alice", [font])).rejects.toMatchObject({
    code: "FONT_NOT_FOUND",
  });
  for (const pinned of [false, true])
    expect(() =>
      db.transaction(() =>
        validateFontSelection(db, "alice", "lualatex", [font], pinned),
      ),
    ).toThrow(/unavailable/);
  const output = join(root, "fonts", blob("output").sha256);
  writeFileSync(output, "damage");
  expect((await store.diagnose("alice")).findings).toEqual([]);
  writeFileSync(output, "output");
  const lease = await protectBackupFiles(
    root,
    () => fontBackupRows(db.raw),
    (rows) => rows.map((row) => "font_" + row.sha256),
  );
  try {
    expect(lease.files).toHaveLength(7);
    db.raw
      .exec(`CREATE TEMP TRIGGER stop_failure BEFORE UPDATE OF status ON font_update_operations
      WHEN NEW.status='failed' BEGIN SELECT RAISE(ABORT,'failure interrupted'); END`);
    expect(() => updates.fail(id, "interrupted")).toThrow(
      /failure interrupted/,
    );
    expect(bound()?.font_id).toBe(font);
    expect(visible()).toEqual([]);
    db.raw.exec("DROP TRIGGER stop_failure");
    new FontUpdates(other.raw).fail(id, "interrupted");
    expect(bound()).toBeUndefined();
    expect(visible()).toEqual([]);
    expect(fontBackupRows(db.raw)).toEqual([]);
    expect((await store.diagnose("alice")).findings).toEqual([]);
    await clean();
    expect(readFileSync(output, "utf8")).toBe("output");
  } finally {
    await lease.release();
  }
  await clean();
  expect(db.raw.prepare("SELECT * FROM font_versions").all()).toEqual([]);
});

type Reply = Awaited<ReturnType<WorkerAdapter["loadAndVerify"]>>;
it("requires a new verified load for every face and rejects stale, partial or replayed evidence", async () => {
  const { db, root, stage, activate, visible } = fixture();
  const first = await stage("1");
  await activate(first.id, null);
  const next = await stage("2");
  const adapter = fontUpdateWorker();
  let previous: Reply | undefined;
  const reject = async (change: (reply: Reply) => void) => {
    await expect(
      activate(next.id, first.id, {
        ...adapter,
        loadAndVerify: async (...args) => {
          const reply = await adapter.loadAndVerify(...args);
          previous ??= structuredClone(reply);
          change(reply);
          return reply;
        },
      }),
    ).rejects.toThrow();
    expect(visible()).toEqual([first.font]);
  };
  await reject((reply) => {
    reply.loaded.pop();
  });
  await reject((reply) => Object.assign(reply, defined(previous)));
  const copy = join(root, "snapshot");
  db.raw.prepare("VACUUM INTO ?").run(copy);
  const restored = new RendererDatabase(copy);
  try {
    expect(restored.fonts.list("alice").map((font) => font.id)).toEqual([
      first.font,
    ]);
    const recovery = new FontUpdates(restored.raw);
    await expect(
      recovery.switchSelection(
        root,
        {
          id: next.id,
          action: "activate",
          expectedActive: first.id,
          revision: 3,
        },
        {
          ...adapter,
          loadAndVerify: () => Promise.resolve(defined(previous)),
        },
      ),
    ).rejects.toThrow(/stale/);
    recovery.fail(next.id, "interrupted");
    expect(restored.fonts.list("alice").map((font) => font.id)).toEqual([
      first.font,
    ]);
  } finally {
    restored.close();
  }
  await reject((reply) => {
    reply.loaded.reverse();
  });
  await reject((reply) => {
    reply.leaseId = "another";
  });
  await reject((reply) => {
    reply.cacheSha256 = blob("old").sha256;
  });
  await reject((reply) => {
    reply.operationId = first.id;
  });
  for (const change of [
    { stage: "registered" },
    { id: first.font },
    { faceIndex: 0 },
    { scope: "shared" },
    { output: blob("different") },
    { runtimeDigest: "sha256:" + "b".repeat(64) },
    { engine: "xelatex" },
  ])
    await reject((reply) => Object.assign(defined(reply.loaded[1]), change));
  const file = join(root, "fonts", blob("Terms").sha256);
  writeFileSync(file, "wrong");
  const corrupt = activate(next.id, first.id);
  await expect(corrupt).rejects.toBeInstanceOf(StorageFileMismatchError);
  await expect(corrupt).rejects.toThrow(
    new Error(`Font file is invalid: fonts/${blob("Terms").sha256}`),
  );
  writeFileSync(file, "Terms");
  await reject(() => {
    defined(adapter.current()).leaseId = "replaced";
  });
  defined(adapter.current()).expiresAt = 0;
  await expect(activate(next.id, first.id, adapter)).rejects.toThrow();
  expect(db.fonts.list("alice").map((font) => font.id)).toEqual([first.font]);
  await activate(next.id, first.id);
  expect(visible()).toEqual([next.font]);
});

it("keeps concurrent Job and revision pins through switch, restart and verified rollback", async () => {
  const { db, other, path, root, stage, activate, visible, revision, target } =
    fixture();
  const first = await stage("1");
  await activate(first.id, null);
  const next = await stage("2");
  const queue = projectWriter(other);
  const adapter = fontUpdateWorker();
  await activate(next.id, first.id, {
    ...adapter,
    loadAndVerify: (...args) => {
      expect(visible()).toEqual([first.font]);
      expect(() => queue("early", next.font)).toThrow(/unavailable/);
      queue("during", first.font);
      saveRevision(other, first.font);
      return adapter.loadAndVerify(...args);
    },
  });
  expect(visible()).toEqual([next.font]);
  expect(() => queue("obsolete", first.font)).toThrow(/unavailable/);
  queue("after", next.font);
  queue("saved", first.font, true);
  expect(pinnedFontIds(db, "during")).toEqual([first.font]);
  expect(() => db.fonts.inspect("alice", first.font)).toThrow(/unavailable/);
  for (const id of ["during", "saved"])
    expect(recordedPinnedFonts(db, { id, user_id: "alice" })).toEqual({
      status: "recorded",
      items: [{ id: first.font, name: "Family.ttc", version: "1" }],
    });
  expect(recordedPinnedFonts(db, { id: "during", user_id: "other" })).toEqual({
    status: "not_recorded",
    items: [],
  });
  expect(pinnedFontIds(db, "saved")).toEqual([first.font]);
  expect(db.fonts.forJob("during")).toHaveLength(1);
  const files = fontBackupRows(db.raw);
  const reopened = new RendererDatabase(path);
  try {
    const recovery = new FontUpdates(reopened.raw);
    const rollback = {
      action: "rollback",
      id: first.id,
      revision: revision(),
      expectedActive: next.id,
    } as const;
    await expect(
      recovery.switchSelection(root, rollback, {
        ...adapter,
        current: () => undefined,
      }),
    ).rejects.toThrow();
    expect(visible()).toEqual([next.font]);
    await recovery.switchSelection(root, rollback, fontUpdateWorker());
    expect(visible()).toEqual([first.font]);
    expect(recovery.history(target).map((row) => row.role)).toEqual([
      "retained",
      "active",
    ]);
    expect(fontBackupRows(reopened.raw)).toEqual(files);
    expect(revisionFontIds(reopened, "rev")).toEqual([first.font]);
    expect(pinnedFontIds(reopened, "after")).toEqual([next.font]);
    expect(reopened.fonts.forJob("after")[0]?.sha256).toBe(
      blob("output").sha256,
    );
  } finally {
    reopened.close();
  }
});

it("rejects a second switch after a competing commit and restores the earlier good order", async () => {
  const { stage, activate, root, other, revision, visible, updates, target } =
    fixture();
  const first = await stage("1");
  await activate(first.id, null);
  const second = await stage("2");
  await activate(second.id, first.id);
  const third = await stage("3");
  const adapter = fontUpdateWorker();
  await expect(
    activate(third.id, second.id, {
      ...adapter,
      loadAndVerify: async (...args) => {
        await new FontUpdates(other.raw).switchSelection(
          root,
          {
            action: "activate",
            id: third.id,
            revision: revision(),
            expectedActive: second.id,
          },
          fontUpdateWorker(),
        );
        return adapter.loadAndVerify(...args);
      },
    }),
  ).rejects.toThrow();
  expect(visible()).toEqual([third.font]);
  await updates.switchSelection(
    root,
    {
      id: second.id,
      action: "rollback",
      revision: revision(),
      expectedActive: third.id,
    },
    fontUpdateWorker(),
  );
  expect(visible()).toEqual([second.font]);
  expect(updates.history(target).map((row) => row.role)).toEqual([
    "retained",
    "active",
    "last_good",
  ]);
  expect(fontBackupRows(other.raw)).toHaveLength(9);
});

it("keeps a concurrent disable and never revives it from a stale load", async () => {
  const { root, other, stage, activate, visible, updates } = fixture();
  const first = await stage("1");
  await activate(first.id, null);
  const next = await stage("2");
  const adapter = fontUpdateWorker();
  await expect(
    activate(next.id, first.id, {
      ...adapter,
      loadAndVerify: (...args) => {
        other.fonts.change(
          defined(other.users.get("alice")),
          first.font,
          "disable",
        );
        return adapter.loadAndVerify(...args);
      },
    }),
  ).rejects.toThrow();
  updates.fail(next.id, "validation");
  expect(visible()).toEqual([first.font]);
  expect(other.fonts.inspect("alice", first.font).state).toBe("disabled");
  expect(fontBackupRows(other.raw)).toHaveLength(7);
  expect(readFileSync(join(root, "fonts", blob("output").sha256), "utf8")).toBe(
    "output",
  );
});

const grace = 30 * 86_400_000;
async function retained() {
  const f = fixture();
  const directory = retirementDirectory(f.root);
  const first = await f.stage("1");
  await f.activate(first.id, null);
  const queue = projectWriter(f.other);
  queue("original", first.font);
  // Release the queued output reservation while retaining the Job's pin.
  f.other.transitionJob("original", ["queued"], "succeeded", {
    completed_at: "2026-01-01T00:00:00.000Z",
    output_size: 0,
  });
  expect(pinnedFontIds(f.db, "original")).toEqual([first.font]);
  const second = await f.stage("2");
  await f.activate(second.id, first.id);
  const third = await f.stage("3");
  await f.activate(third.id, second.id);
  const time = {
    utc: Date.parse("2099-01-01T00:00:00.000Z"),
    monotonic: 0n,
    known: true,
  };
  const advance = (ms: number) => {
    time.utc += ms;
    time.monotonic += BigInt(ms) * 1_000_000n;
  };
  const observer = (id = first.id, db = f.db) =>
    new FontGenerationRetention(db.raw, directory, id, () =>
      time.known ? { ...time } : undefined,
    );
  const record = () =>
    f.other.raw.prepare("SELECT * FROM font_generation_retention").get();
  const release = () =>
    f.other.raw.exec("DELETE FROM job_fonts WHERE job_id='original'");
  return {
    ...f,
    directory,
    first,
    second,
    third,
    time,
    advance,
    observer,
    record,
    release,
    queue,
  };
}

it("starts the 30 days at the first complete observation and never authorizes collection", async () => {
  const f = await retained();
  const { db, root, first, second, third, observer, record, advance } = f;
  f.release();
  const before = fontBackupRows(db.raw);
  expect(record()).toBeUndefined();
  const fourth = await f.stage("4");
  for (const op of [second, third, fourth]) {
    const protectedGeneration = observer(op.id);
    expect(await protectedGeneration.observe()).toBe(false);
    advance(grace);
    expect(await protectedGeneration.observe()).toBe(false);
    expect(await protectedGeneration.retireOffline(quiet)).toBe("blocked");
  }
  expect(record()).toBeUndefined();
  f.updates.fail(fourth.id, "interrupted");
  const retention = observer();
  expect(await retention.observe()).toBe(false);
  const saved = record();
  expect(saved).toMatchObject({
    operation_id: first.id,
    unreferenced_since: new Date(f.time.utc).toISOString(),
  });
  advance(grace - 1);
  expect(await retention.observe()).toBe(false);
  advance(1);
  expect(await retention.observe()).toBe(true);
  expect(record()).toEqual(saved);
  expect(() =>
    db.raw
      .prepare("UPDATE font_versions SET state='deleting' WHERE id=?")
      .run(first.font),
  ).toThrow(/references/);
  await withBackupFontProtection(f.directory, (leases) =>
    collectFonts(db.raw, root, leases, "2199", 100),
  );
  expect(fontBackupRows(db.raw)).toEqual(before);
  expect(f.visible()).toEqual([third.font]);
  expect(readFileSync(join(root, "fonts", blob("output").sha256), "utf8")).toBe(
    "output",
  );
});

it("tracks the final pin, including reacquisition and release between observations on another writer", async () => {
  const { first, other, advance, observer, record, release, queue } =
    await retained();
  const retention = observer();
  expect(await retention.observe()).toBe(false);
  advance(grace);
  expect(record()).toBeUndefined();
  const save = () =>
    other.transaction(() => {
      other.raw
        .prepare(
          `INSERT INTO project_revisions(id,project_id,source_id,revision_number,display_name,original_filename,entrypoint,created_at,font_selection)
      VALUES ('rev','project','source',1,'Document','main.tex','main.tex','date',?)`,
        )
        .run(first.font);
      other.raw
        .prepare("INSERT INTO revision_fonts VALUES ('rev',?)")
        .run(first.font);
    });
  save();
  release();
  advance(grace);
  expect(await retention.retireOffline(quiet)).toBe("blocked");
  expect(await retention.observe()).toBe(false);
  expect(record()).toBeUndefined();
  queue("saved", first.font, true);
  expect(pinnedFontIds(other, "saved")).toEqual([first.font]);
  other.raw.exec(
    "DELETE FROM jobs WHERE id='saved'; DELETE FROM project_revisions WHERE id='rev'",
  );
  expect(await retention.observe()).toBe(false);
  const original = record();
  advance(grace);
  const pin = () =>
    other.raw
      .prepare("INSERT INTO job_fonts VALUES ('original',?)")
      .run(first.font);
  other.raw.exec("BEGIN IMMEDIATE");
  pin();
  expect(record()).toBeUndefined();
  other.raw.exec("ROLLBACK");
  expect(record()).toEqual(original);
  expect(await retention.observe()).toBe(true);
  pin();
  release();
  expect(record()).toBeUndefined();
  expect(await retention.retireOffline(quiet)).toBe("blocked");
  expect(await retention.observe()).toBe(false);
  advance(grace);
  save();
  other.raw.exec("DELETE FROM project_revisions WHERE id='rev'");
  expect(record()).toBeUndefined();
  expect(await retention.observe()).toBe(false);
  advance(grace - 1);
  expect(await retention.observe()).toBe(false);
  advance(1);
  expect(await retention.observe()).toBe(true);
});

it("serializes the final check against a racing pin and refuses incomplete membership", async () => {
  const f = await retained();
  f.release();
  f.other.raw.exec("PRAGMA busy_timeout=0");
  const pin = () =>
    f.other.raw
      .prepare("INSERT INTO job_fonts VALUES ('original',?)")
      .run(f.first.font);
  const retention = new FontGenerationRetention(
    f.db.raw,
    f.directory,
    f.first.id,
    () => {
      expect(pin).toThrow(/locked/);
      return { ...f.time };
    },
  );
  expect(await retention.observe()).toBe(false);
  f.advance(grace);
  expect(await retention.observe()).toBe(true);
  pin();
  expect(f.record()).toBeUndefined();
  expect(await retention.retireOffline(quiet)).toBe("blocked");
  expect(await retention.observe()).toBe(false);
  f.release();
  expect(await retention.observe()).toBe(false);
  f.advance(grace);
  f.other.raw
    .prepare("DELETE FROM font_update_registrations WHERE font_id=?")
    .run(f.first.font);
  await expect(retention.retireOffline(quiet)).rejects.toThrow();
  await expect(retention.observe()).rejects.toThrow();
  expect(f.record()).toBeUndefined();
});

it("protects another project's Draft base, even between the last observation and commit", async () => {
  const f = await retained();
  f.release();
  const retention = f.observer();
  expect(await retention.observe()).toBe(false);
  f.advance(grace);
  expect(await retention.observe()).toBe(true);
  const { raw } = f.other;
  raw.exec(`INSERT INTO projects(id,owner_user_id,display_name,created_at,updated_at)
    VALUES ('second','alice','Draft','date','date')`);
  raw
    .prepare(
      `INSERT INTO project_revisions(id,project_id,source_id,revision_number,display_name,original_filename,entrypoint,created_at,font_selection)
    VALUES ('base','second','source',1,'Draft','main.tex','main.tex','date',?)`,
    )
    .run(f.first.font);
  raw.prepare("INSERT INTO revision_fonts VALUES ('base',?)").run(f.first.font);
  raw.exec(`INSERT INTO project_drafts(project_id,version,entrypoint,engine,outputs_json,created_at,updated_at,base_revision_id)
    VALUES ('second',1,'main.tex','lualatex','["pdf"]','date','date','base')`);
  expect(f.record()).toBeUndefined();
  expect(await retention.retireOffline(quiet)).toBe("blocked");
  raw.exec("DELETE FROM revision_fonts WHERE revision_id='base'");
  await expect(retention.retireOffline(quiet)).rejects.toThrow(/selection/);
  raw.exec("UPDATE project_revisions SET font_selection='' WHERE id='base'");
  expect(await retention.retireOffline(quiet)).toBe("blocked");
  f.advance(grace);
  raw.exec("UPDATE project_drafts SET project_id='project'");
  await expect(retention.retireOffline(quiet)).rejects.toThrow(/selection/);
  expect(
    raw.prepare("SELECT * FROM font_generation_retirements").get(),
  ).toBeUndefined();
});

it("refuses unrelated running renders, canceled leases and previews without extending grace", async () => {
  const f = await retained();
  f.release();
  const retention = f.observer();
  expect(await retention.observe()).toBe(false);
  f.advance(grace);
  const witness = f.record();
  const { raw } = f.other;
  for (const update of [
    "status='validating'",
    "status='running'",
    "status='canceled',lease_owner='worker',lease_expires_at='2000'",
  ]) {
    raw.exec("UPDATE jobs SET " + update + " WHERE id='original'");
    expect(await retention.retireOffline(quiet)).toBe("blocked");
  }
  raw.exec(`UPDATE jobs SET status='succeeded',lease_owner=NULL,lease_expires_at=NULL;
    INSERT INTO artifacts(id,job_id,type,relative_path,size,sha256,created_at)
      VALUES ('pdf','original','pdf','result.pdf',1,printf('%064d',0),'date');
    INSERT INTO job_preview_documents(job_id,pdf_artifact_id,pdf_sha256,page_count,runtime_image,created_at)
      VALUES ('original','pdf',printf('%064d',0),1,'test','date');
    INSERT INTO job_preview_variants(job_id,page,resolution_mode,resolution_value,status,created_at,updated_at)
      VALUES ('original',1,'dpi',300,'running','date','date')`);
  expect(await retention.retireOffline(quiet)).toBe("blocked");
  raw.exec("DELETE FROM job_preview_documents");
  raw.exec(`INSERT INTO document_probes(id,user_id,runtime_image,fingerprint,input_json,status,requested_at,expires_at)
    VALUES ('probe','alice','test',printf('%064d',0),'{}','running','date','expiry')`);
  expect(await retention.retireOffline(quiet)).toBe("blocked");
  raw.exec("DELETE FROM document_probes");
  expect(f.record()).toEqual(witness);
  expect(await retention.retireOffline(quiet)).toBe("retired");
  expect(
    raw.prepare("SELECT id FROM artifacts WHERE id='pdf'").get(),
  ).toBeDefined();
});

it("rechecks application priority before starting, under the writer and after sealing", async () => {
  const f = await retained();
  f.release();
  const retention = f.observer();
  const candidate = {
    ...idle,
    updater: { ...updater, candidateSlotId: "d".repeat(64) },
  };
  for (const state of [
    undefined,
    {},
    candidate,
    { ...idle, activeOperationId: "updop_app" },
    { ...idle, updater: { ...updater, selectedSlotId: "b".repeat(64) } },
  ]) {
    expect(
      await retention.retireOffline({
        ...quiet,
        applicationState: () => state,
      }),
    ).toBe("blocked");
    expect(f.record()).toBeUndefined();
  }
  expect(await retention.observe()).toBe(false);
  f.advance(grace);
  const before = fontBackupRows(f.other.raw);
  expect(
    await retention.retireOffline({
      ...quiet,
      applicationState: () => (f.db.raw.isTransaction ? candidate : idle),
    }),
  ).toBe("blocked");
  await expect(
    retention.retireOffline({
      ...quiet,
      applicationState: () =>
        f.db.raw.prepare("SELECT 1 FROM font_generation_retirements").get()
          ? candidate
          : idle,
    }),
  ).rejects.toThrow(/interrupted/);
  expect(f.db.raw.isTransaction).toBe(false);
  expect(fontBackupRows(f.other.raw)).toEqual(before);
  expect(
    f.other.raw.prepare("SELECT * FROM font_generation_retirements").get(),
  ).toBeUndefined();
});

it("requires an independent writer and holds it through the final check and seal", async () => {
  const f = await retained();
  f.release();
  const retention = f.observer();
  f.db.raw.exec("BEGIN");
  try {
    await expect(retention.retireOffline(quiet)).rejects.toThrow(/independent/);
    expect(f.db.raw.isTransaction).toBe(true);
  } finally {
    f.db.raw.exec("ROLLBACK");
  }
  expect(await retention.observe()).toBe(false);
  f.advance(grace);
  f.other.raw.exec("PRAGMA busy_timeout=0");
  let checks = 0;
  expect(
    await retention.retireOffline({
      ...quiet,
      activeBackups: (path) => {
        expect(path).toBe(f.directory);
        expect(f.db.raw.isTransaction).toBe(true);
        expect(() =>
          f.other.raw
            .prepare("INSERT INTO job_fonts VALUES ('original',?)")
            .run(f.first.font),
        ).toThrow(/locked/);
        checks++;
        return 0;
      },
    }),
  ).toBe("retired");
  expect(checks).toBe(2);
  expect(f.other.raw.prepare("SELECT 1 FROM job_fonts").get()).toBeUndefined();
});

it("invalidates the witness on an exact policy hold and a rollback promotion", async () => {
  const f = await retained();
  f.release();
  const retention = f.observer();
  expect(await retention.observe()).toBe(false);
  f.advance(grace);
  const pin = f.first.source;
  const configure = (value: typeof pin | null) =>
    f.updates.configure(f.target, f.revision(), {
      enabled: true,
      normal: false,
      security: false,
      pin: value,
    });
  configure(pin);
  expect(f.record()).toBeUndefined();
  expect(await retention.retireOffline(quiet)).toBe("blocked");
  expect(await retention.observe()).toBe(false);
  configure(null);
  expect(await retention.observe()).toBe(false);
  f.advance(grace);
  expect(await retention.observe()).toBe(true);
  await f.updates.switchSelection(
    f.root,
    {
      id: f.second.id,
      revision: f.revision(),
      action: "rollback",
      expectedActive: f.third.id,
    },
    fontUpdateWorker(),
  );
  expect(f.record()).toBeUndefined();
  expect(await retention.retireOffline(quiet)).toBe("blocked");
  expect(await retention.observe()).toBe(false);
  const rolledBack = f.observer(f.third.id);
  expect(await rolledBack.observe()).toBe(false);
  f.advance(grace);
  expect(await rolledBack.observe()).toBe(true);
  expect(f.visible()).toEqual([f.second.font]);
});

it("keeps the deadline across daily backups and requires all backups to finish before retirement", async () => {
  const f = await retained();
  f.release();
  const retention = f.observer();
  expect(await retention.observe()).toBe(false);
  const original = defined(f.record());
  for (let day = 1; day <= 30; day++) {
    f.advance(grace / 30);
    const daily = await protectBackupFiles(
      f.directory,
      () => fontBackupRows(f.db.raw),
      (rows) => rows.map(({ sha256 }) => "font_" + sha256),
    );
    try {
      if (day === 30) expect(await retention.observe()).toBe(false);
      expect(await retention.retireOffline(quiet)).toBe("blocked");
    } finally {
      await daily.release();
    }
    expect(await retention.observe()).toBe(day === 30);
    expect(f.record()).toEqual(original);
  }
  const held = await protectBackupFiles(
    f.directory,
    () => ["font_" + blob("Terms").sha256],
    (ids) => ids,
  );
  try {
    f.advance(grace);
    expect(await retention.observe()).toBe(false);
    expect(f.record()).toEqual(original);
  } finally {
    await held.release();
  }
  expect(await retention.observe()).toBe(true);
  const unrelated = await protectBackupFiles(
    f.directory,
    () => ["font_" + blob("other").sha256],
    (ids) => ids,
  );
  try {
    expect(await retention.observe()).toBe(true);
    expect(await retention.retireOffline(quiet)).toBe("blocked");
  } finally {
    await unrelated.release();
  }
  const blocked = await protectBackupFiles(
    f.directory,
    () => retention.observe(),
    () => [],
  );
  try {
    expect(blocked.files).toBe(false);
  } finally {
    await blocked.release();
  }
  const empty = await protectBackupFiles(
    f.directory,
    () => retention.retireOffline(quiet),
    () => [],
  );
  try {
    expect(empty.files).toBe("blocked");
    // Model a live, zero-file backup after it releases the snapshot guard.
    expect(
      await retention.retireOffline({ ...quiet, activeBackups: () => 1 }),
    ).toBe("blocked");
  } finally {
    await empty.release();
  }
  const path = join(f.directory, "lease-12345678-1234-4321-8123-123456789012");
  writeFileSync(path, "[]", { mode: 0o640 });
  const lease = await acquireMutationLockForPath(path);
  try {
    expect(
      await retention.retireOffline({
        applicationState: quiet.applicationState,
      }),
    ).toBe("blocked");
    expect(
      await retention.retireOffline({
        ...quiet,
        activeBackups: () => undefined,
      }),
    ).toBe("blocked");
    expect(
      await retention.retireOffline({ ...quiet, activeBackups: () => 1 }),
    ).toBe("blocked");
  } finally {
    await lease.release();
  }
  expect(
    await retention.retireOffline({ applicationState: quiet.applicationState }),
  ).toBe("blocked");
  expect(await retention.observe()).toBe(true);
  expect(f.record()).toEqual(original);
  expect(readFileSync(join(f.directory, "snapshot.lock"))).toHaveLength(0);
  expect(await retention.retireOffline(quiet)).toBe("retired");
  expect(f.record()).toBeUndefined();
});

it("uses lease ownership after a backup crash even when the lease file remains", async () => {
  const f = await retained();
  f.release();
  const retention = f.observer();
  expect(await retention.observe()).toBe(false);
  const original = defined(f.record());
  f.advance(grace);
  const module = new URL(
    "../deploy/scripts/backup-source-protection.mjs",
    import.meta.url,
  );
  const child = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    const { protectBackupFiles } = await import(process.argv[1]);
    await protectBackupFiles(process.argv[2], () => [process.argv[3]], ids => ids);
    process.stdout.write("ready");
    setInterval(() => {}, 30000);
  `,
      module.href,
      f.directory,
      "font_" + blob("Terms").sha256,
    ],
    { stdio: ["ignore", "pipe", "inherit"], timeout: 15000 },
  );
  const stopped = once(child, "close");
  try {
    const ready = await Promise.race([
      once(child.stdout, "data").then(([value]) => String(value)),
      stopped.then(() => "exited"),
    ]);
    expect(ready).toBe("ready");
    const lease = defined(
      readdirSync(f.directory).find((name) => name.startsWith("lease-")),
    );
    expect(await retention.observe()).toBe(false);
    expect(f.record()).toEqual(original);
    child.kill("SIGKILL");
    await stopped;
    await vi.waitFor(
      async () => {
        expect(await retention.observe()).toBe(true);
      },
      { timeout: 5000 },
    );
    expect(readdirSync(f.directory)).toContain(lease);
    expect(f.record()).toEqual(original);
  } finally {
    if (child.exitCode === null && child.signalCode === null)
      child.kill("SIGKILL");
    await stopped;
  }
});

it("requires 720 hours on both fresh clocks and rejects a regression after eligibility", async () => {
  const { release, advance, time, observer, record } = await retained();
  release();
  const retention = observer();
  expect(await retention.observe()).toBe(false);
  advance(grace - 1);
  time.utc++;
  expect(await retention.retireOffline(quiet)).toBe("blocked");
  time.monotonic += 1_000_000n;
  expect(await retention.observe()).toBe(true);
  time.monotonic--;
  expect(await retention.retireOffline(quiet)).toBe("blocked");
  expect(record()).toBeUndefined();
  expect(await retention.observe()).toBe(false);
  advance(grace);
  expect(await retention.observe()).toBe(true);
  time.utc--;
  expect(await retention.retireOffline(quiet)).toBe("blocked");
  expect(record()).toBeUndefined();
  expect(await retention.observe()).toBe(false);
  advance(grace);
  time.utc--;
  expect(await retention.retireOffline(quiet)).toBe("blocked");
  time.utc++;
  expect(await retention.retireOffline(quiet)).toBe("retired");
});

it("discards clock gaps, regressing samples, missing history and interrupted writes", async () => {
  const { db, release, time, observer, record, advance } = await retained();
  release();
  const retention = observer();
  db.raw
    .exec(`CREATE TEMP TRIGGER stop_observation AFTER INSERT ON font_generation_retention
    BEGIN SELECT RAISE(ABORT,'interrupted'); END`);
  await expect(retention.observe()).rejects.toThrow(/interrupted/);
  expect(db.raw.isTransaction).toBe(false);
  expect(record()).toBeUndefined();
  db.raw.exec("DROP TRIGGER stop_observation");
  advance(grace);
  expect(await retention.observe()).toBe(false);
  time.utc += grace;
  expect(await retention.observe()).toBe(false);
  time.utc -= 1;
  expect(await retention.observe()).toBe(false);
  expect(record()).toBeUndefined();
  advance(grace);
  expect(await retention.observe()).toBe(false);
  time.monotonic -= 1n;
  expect(await retention.observe()).toBe(false);
  expect(record()).toBeUndefined();
  advance(grace);
  expect(await retention.observe()).toBe(false);
  advance(grace);
  time.known = false;
  expect(await retention.observe()).toBe(false);
  time.known = true;
  expect(await retention.observe()).toBe(false);
  advance(grace);
  db.raw.exec("DELETE FROM font_generation_retention");
  expect(await retention.observe()).toBe(false);
  advance(grace);
  db.raw.exec("DROP TRIGGER font_retention_job");
  await expect(retention.observe()).rejects.toThrow(/schema/);
  expect(() => fontBackupRows(db.raw)).toThrow(/schema/);
});

it("preserves a witness in the snapshot without counting offline time after restart or restore", async () => {
  const f = await retained();
  f.release();
  const retention = f.observer();
  expect(await retention.observe()).toBe(false);
  const saved = f.record();
  const inventory = fontBackupRows(f.db.raw);
  const copy = join(f.root, "snapshot");
  f.db.raw.prepare("VACUUM INTO ?").run(copy);
  f.advance(grace);
  for (const path of [f.path, copy]) {
    const reopened = new RendererDatabase(path);
    try {
      reopened.migrate();
      expect(
        reopened.raw.prepare("SELECT * FROM font_generation_retention").get(),
      ).toEqual(saved);
      const recovery = f.observer(f.first.id, reopened);
      expect(await recovery.retireOffline(quiet)).toBe("blocked");
      expect(await recovery.observe()).toBe(false);
      expect(
        reopened.raw.prepare("SELECT * FROM font_generation_retention").get(),
      ).not.toEqual(saved);
      expect(fontBackupRows(reopened.raw)).toEqual(inventory);
      f.advance(grace);
      expect(await recovery.observe()).toBe(true);
    } finally {
      reopened.close();
    }
  }
  expect(await retention.observe()).toBe(false);
});
