import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import {
  FontUpdates,
  RendererDatabase,
  StorageFileMismatchError,
  pinnedFontIds,
  revisionFontIds,
} from "@latex-renderer/database";
import { fontInspectionSchema } from "../packages/contracts/src/font-supply.js";
import { fontBackupRows } from "../deploy/scripts/backup-boundary.mjs";
import {
  protectBackupFiles,
  withBackupFontProtection,
} from "../deploy/scripts/backup-source-protection.mjs";
import { collectFonts } from "../packages/database/src/font-cleanup.js";
import {
  pinRenderFonts,
  validateFontSelection,
} from "../packages/database/src/font-selection.js";
import { RendererFontStore } from "../packages/renderer-core/src/font-store.js";
import { defined } from "./helpers/assert-defined.js";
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
  const updates = new FontUpdates(db.raw);
  const store = new RendererFontStore(db, root, 2 ** 24, 0);
  const target = updates.create("alice", "google-fonts", "sample");
  updates.configure(target, 0, {
    enabled: true,
    normal: false,
    security: false,
    pin: null,
  });
  const revision = () => updates.target(target).revision;
  const stage = async (digit: string, interrupt?: (hash: string) => void) => {
    const { row, record, contents } = unpackedRegistration("alice", digit);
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
      "alice",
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
    return { id, font: defined(ids[0]) };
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
  const visible = () => other.fonts.list("alice").map((row) => row.id);
  return {
    db,
    root,
    path,
    other,
    store,
    updates,
    target,
    revision,
    stage,
    activate,
    visible,
  };
}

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
  other.raw.exec(`
    INSERT INTO service_accounts(id,owner_user_id,name,client_type,created_at,updated_at)
      VALUES ('account','alice','Test','generic','date','date');
    INSERT INTO api_keys(id,service_account_id,name,prefix,secret_hash,pepper_id,scopes_json,created_at,created_by)
      VALUES ('key','account','Test','prefix','hash','v1','[]','date','test');
    INSERT INTO projects(id,owner_user_id,display_name,created_at,updated_at)
      VALUES ('project','alice','Document','date','date');
    INSERT INTO sources(id,owner_user_id,size,sha256,storage_key,status,created_at,updated_at,expires_at)
      VALUES ('source','alice',0,printf('%064d',0),'storage','ready','date','date','expiry');
  `);
  const queue = (id: string, font: string, saved = false) =>
    other.transaction(() => {
      other.raw
        .prepare(
          `INSERT INTO jobs(id,user_id,service_account_id,api_key_id,status,renderer_version,source_size,source_sha256,created_at,updated_at,project_revision_id,source_id,queued_at)
      VALUES (?,'alice','account','key','queued','test',0,printf('%064d',0),'date','date',?,'source','date')`,
        )
        .run(id, saved ? "rev" : null);
      pinRenderFonts(
        other,
        { id, userId: "alice", fontIds: [font], engine: "lualatex" },
        saved ? { id: "rev" } : undefined,
      );
    });
  const adapter = fontUpdateWorker();
  await activate(next.id, first.id, {
    ...adapter,
    loadAndVerify: (...args) => {
      expect(visible()).toEqual([first.font]);
      expect(() => queue("early", next.font)).toThrow(/unavailable/);
      queue("during", first.font);
      other.raw
        .prepare(
          `INSERT INTO project_revisions(id,project_id,source_id,revision_number,display_name,original_filename,entrypoint,created_at,font_selection)
        VALUES ('rev','project','source',1,'Document','main.tex','main.tex','date',?)`,
        )
        .run(first.font);
      other.raw
        .prepare("INSERT INTO revision_fonts VALUES ('rev',?)")
        .run(first.font);
      return adapter.loadAndVerify(...args);
    },
  });
  expect(visible()).toEqual([next.font]);
  expect(() => queue("obsolete", first.font)).toThrow(/unavailable/);
  queue("after", next.font);
  queue("saved", first.font, true);
  expect(pinnedFontIds(db, "during")).toEqual([first.font]);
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
