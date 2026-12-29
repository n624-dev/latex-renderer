import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import {
  RendererDatabase,
  pinnedFontIds,
  revisionFontIds,
} from "@latex-renderer/database";
import { sha256Hex } from "@latex-renderer/shared";
import { fontBackupRows } from "../deploy/scripts/backup-boundary.mjs";
import { applyMigrationsThrough } from "./fixtures/database-migrations.js";
import { defined } from "./helpers/assert-defined.js";
import { unpackedRegistration } from "./helpers/font-evidence.js";

const migration = defined(
  readdirSync("deploy/migrations").find((name) =>
    name.endsWith("_font_registration_evidence.sql"),
  ),
);
const previous = Number(migration.slice(0, 3)) - 1;
const sharedId = "font_" + "a".repeat(32);
const privateId = "font_" + "b".repeat(32);
const activeId = "font_" + "c".repeat(32);
const bytes = Buffer.from("previous release bytes");
const digest = sha256Hex(bytes);

function previousDatabase(path = ":memory:") {
  const db = new RendererDatabase(path);
  onTestFinished(() => db.close());
  applyMigrationsThrough(db, previous);
  db.users.insertInvitation({
    id: "owner",
    role: "admin",
    displayName: "Owner",
    createdBy: "test",
    timestamp: "date",
  });
  db.raw.exec(`
    INSERT INTO service_accounts(id,owner_user_id,name,client_type,created_at,updated_at)
      VALUES ('account','owner','Test','generic','date','date');
    INSERT INTO api_keys(id,service_account_id,name,prefix,secret_hash,pepper_id,scopes_json,created_at,created_by)
      VALUES ('key','account','Legacy','prefix','hash','v1','[]','date','test');
    INSERT INTO projects(id,owner_user_id,display_name,created_at,updated_at)
      VALUES ('project','owner','Document','date','date');
    INSERT INTO sources(id,owner_user_id,size,sha256,storage_key,status,created_at,updated_at,expires_at)
      VALUES ('source','owner',0,printf('%064d',0),'storage','ready','date','date','expiry');
    INSERT INTO project_revisions(id,project_id,source_id,revision_number,display_name,original_filename,entrypoint,created_at,font_selection)
      VALUES ('rev','project','source',1,'Document','main.tex','main.tex','date','${sharedId}');
    INSERT INTO jobs(id,user_id,service_account_id,api_key_id,status,renderer_version,source_size,source_sha256,created_at,updated_at,project_revision_id,source_id,queued_at)
      VALUES ('job','owner','account','key','queued','legacy',0,printf('%064d',0),'date','date','rev','source','date');
    INSERT INTO font_versions(id,owner_user_id,scope,origin,version,license_name,license_text,filename,faces_json,sha256,size,charged_bytes,state,created_at)
      VALUES ('${sharedId}','owner','shared','offline-pack','1','OFL','Original declaration','A.ttf','[{"index":0}]','${digest}',${bytes.length},801,'disabled','date'),
             ('${privateId}','owner','private','manual','2','OFL','Other terms','B.ttf','[{"index":0}]','${digest}',${bytes.length},702,'ready','date'),
             ('${activeId}','owner','shared','manual','3','OFL','Legacy share','C.ttf','[{"index":0}]','${digest}',${bytes.length},710,'ready','date');
    INSERT INTO job_fonts VALUES ('job','${sharedId}');
    INSERT INTO revision_fonts VALUES ('rev','${sharedId}');
  `);
  return db;
}

function snapshot(db: RendererDatabase) {
  return {
    versions: db.raw.prepare("SELECT * FROM font_versions ORDER BY id").all(),
    jobs: db.raw.prepare("SELECT * FROM jobs").all(),
    revisions: db.raw.prepare("SELECT * FROM project_revisions").all(),
    jobPins: pinnedFontIds(db, "job"),
    revisionPins: revisionFontIds(db, "rev"),
    mounted: db.fonts.forJob("job"),
    files: fontBackupRows(db.raw),
  };
}

it("reads an output-only fixture without a migration ledger", () => {
  const db = new RendererDatabase(":memory:");
  onTestFinished(() => db.close());
  db.raw.exec(
    "CREATE TABLE font_versions(sha256 TEXT,size INTEGER,state TEXT)",
  );
  db.raw
    .prepare("INSERT INTO font_versions VALUES (?,?,'ready')")
    .run(digest, bytes.length);
  expect(fontBackupRows(db.raw)).toEqual([
    { sha256: digest, size: bytes.length, storagePath: `fonts/${digest}` },
  ]);
});

it("accepts a genuine output-only snapshot but rejects the same objects after evidence migration", () => {
  const db = previousDatabase();
  expect(fontBackupRows(db.raw)).toEqual([
    { sha256: digest, size: bytes.length, storagePath: `fonts/${digest}` },
  ]);
  db.migrate();
  db.raw.exec(`
    DROP VIEW font_registration_blobs;
    DROP TABLE font_registration_evidence;
  `);
  expect(
    db.raw
      .prepare("SELECT 1 FROM schema_migrations WHERE version=?")
      .get(previous + 1),
  ).toBeDefined();
  expect(() => fontBackupRows(db.raw)).toThrow(/Incomplete font backup schema/);
});

it("allows a pre-font snapshot but rejects loss of all font objects after migration", () => {
  const db = new RendererDatabase(":memory:");
  onTestFinished(() => db.close());
  expect(fontBackupRows(db.raw)).toEqual([]);
  applyMigrationsThrough(db, 42);
  expect(fontBackupRows(db.raw)).toEqual([]);
  db.migrate();
  expect(fontBackupRows(db.raw)).toEqual([]);
  db.raw.exec(`
    DROP VIEW font_registration_blobs;
    DROP TABLE font_registration_evidence;
    DROP TABLE revision_fonts;
    DROP TABLE job_fonts;
    DROP TABLE font_versions;
  `);
  expect(() => fontBackupRows(db.raw)).toThrow(/Incomplete font backup schema/);
});

it.each(["numbered", "startup", "interrupted"])(
  "preserves the previous registrations, retention and pins through %s migration",
  (mode) => {
    const db = previousDatabase();
    const before = snapshot(db);
    expect(before.mounted).toMatchObject([{ sha256: digest }]);
    expect(before.jobPins).toEqual([sharedId]);
    expect(before.revisionPins).toEqual([sharedId]);
    if (mode === "numbered")
      db.raw.exec(readFileSync(join("deploy/migrations", migration), "utf8"));
    if (mode === "interrupted") {
      db.raw
        .exec(`CREATE TEMP TRIGGER stop_migration AFTER INSERT ON schema_migrations
      WHEN NEW.version=${previous + 1} BEGIN SELECT RAISE(ABORT,'interrupted'); END;`);
      expect(() => db.migrate()).toThrow(/interrupted/);
      expect(db.raw.isTransaction).toBe(false);
      expect(
        db.raw.prepare("SELECT MAX(version) AS v FROM schema_migrations").get()
          ?.v,
      ).toBe(previous);
      expect(
        db.raw
          .prepare(
            "SELECT name FROM sqlite_schema WHERE name LIKE 'font_registration_%'",
          )
          .all(),
      ).toEqual([]);
      expect(snapshot(db)).toEqual(before);
      db.raw.exec("DROP TRIGGER stop_migration");
    }
    db.migrate();
    db.migrate();
    expect(snapshot(db)).toEqual(before);
    expect(
      db.raw.prepare("SELECT * FROM font_registration_evidence").all(),
    ).toEqual([]);
    expect(db.fonts.list("reader").map((row) => row.id)).toEqual([activeId]);
    for (const id of [sharedId, privateId, activeId])
      expect(db.fonts.rights("owner", id)).toMatchObject({
        record: null,
        share: "unknown",
        rights: { backup: "unknown", restore: "unknown" },
      });
    const owner = defined(db.users.get("owner"));
    expect(() => db.fonts.change(owner, privateId, "share")).toThrow(
      /not permitted/,
    );
    expect(() => db.fonts.change(owner, sharedId, "delete")).toThrow(
      /job or revision/,
    );
    expect(db.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  },
);

it.each(["job_fonts", "revision_fonts"])(
  "rejects a lost %s pin even when the output hash remains registered",
  (table) => {
    const db = previousDatabase();
    db.migrate();
    db.raw.exec(`DELETE FROM ${table}`);
    expect(() => fontBackupRows(db.raw)).toThrow(/selection/);
  },
);

it("returns using the pre-upgrade database and its matching storage, then upgrades the recovered copy", () => {
  expect(
    JSON.parse(readFileSync("deploy/release-policy.json", "utf8")),
  ).toMatchObject({ rollbackCompatible: false });
  const root = mkdtempSync(join(tmpdir(), "font-return-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const live = previousDatabase(join(root, "live.db"));
  const before = snapshot(live);
  const saved = join(root, "recovery.db");
  const storage = join(root, "fonts");
  mkdirSync(storage);
  writeFileSync(join(storage, digest), bytes);
  live.raw.prepare("VACUUM INTO ?").run(saved);
  for (const file of before.files)
    copyFileSync(
      join(root, file.storagePath),
      join(root, "saved-" + file.sha256),
    );
  live.migrate();
  expect(
    Number(
      live.raw.prepare("SELECT MAX(version) AS v FROM schema_migrations").get()
        ?.v,
    ),
  ).toBeGreaterThan(previous);
  const { row, record, contents } = unpackedRegistration("owner");
  live.fonts.reserve(row, record);
  for (const text of contents)
    writeFileSync(join(storage, sha256Hex(text)), text);
  live.fonts.finish(row.id, "ready");
  expect(fontBackupRows(live.raw)).toHaveLength(
    before.files.length + contents.length,
  );
  live.raw.exec("UPDATE font_versions SET state='disabled'");
  writeFileSync(join(storage, digest), "changed");
  const restored = new RendererDatabase(saved);
  onTestFinished(() => restored.close());
  expect(
    restored.raw
      .prepare("SELECT MAX(version) AS v FROM schema_migrations")
      .get()?.v,
  ).toBe(previous);
  expect(snapshot(restored)).toEqual(before);
  const recovered = join(root, "recovered");
  mkdirSync(join(recovered, "fonts"), { recursive: true });
  for (const file of fontBackupRows(restored.raw)) {
    copyFileSync(
      join(root, "saved-" + file.sha256),
      join(recovered, file.storagePath),
    );
    const data = readFileSync(join(recovered, file.storagePath));
    expect(data.length).toBe(file.size);
    expect(sha256Hex(data)).toBe(file.sha256);
  }
  expect(readdirSync(join(recovered, "fonts"))).toEqual([digest]);
  expect(
    restored.raw.prepare("PRAGMA integrity_check").get()?.integrity_check,
  ).toBe("ok");
  expect(restored.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  restored.migrate();
  expect(snapshot(restored)).toEqual(before);
  expect(
    restored.raw.prepare("SELECT * FROM font_registration_evidence").all(),
  ).toEqual([]);
});
