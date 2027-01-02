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
import { describe, expect, it, onTestFinished } from "vitest";
import {
  FontUpdates,
  bindInspectedFontsource,
  claimFontPreparation,
  checkFontsourcePin,
  fontsourceContinuity,
  RendererDatabase,
  latestDatabaseMigration,
  pinnedFontIds,
  revisionFontIds,
  verifyStorageFile,
} from "@latex-renderer/database";
import { sha256Hex } from "@latex-renderer/shared";
import { fontBackupRows } from "../deploy/scripts/backup-boundary.mjs";
import { applyMigrationsThrough } from "./fixtures/database-migrations.js";
import { defined } from "./helpers/assert-defined.js";
import { blob, unpackedRegistration } from "./helpers/font-evidence.js";
import {
  confirmFontsourceContinuity,
  previewFontsourceConfirmation,
} from "../packages/renderer-core/src/fontsource-continuity.js";

const previous = 63; // v1.12.0
const migrations = readdirSync("deploy/migrations")
  .filter((name) => name.endsWith(".sql"))
  .sort();
const pinMigration = defined(
  migrations.find((name) => name.endsWith("_fontsource_pins.sql")),
);
const pinVersion = Number(pinMigration.slice(0, 3));
const ledger = (db: RendererDatabase) =>
  db.raw.prepare("SELECT * FROM schema_migrations ORDER BY version").all();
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

function registrations(db: RendererDatabase) {
  return {
    projects: db.raw.prepare("SELECT * FROM projects").all(),
    sources: db.raw.prepare("SELECT * FROM sources").all(),
    versions: db.raw.prepare("SELECT * FROM font_versions ORDER BY id").all(),
    jobs: db.raw.prepare("SELECT * FROM jobs").all(),
    revisions: db.raw.prepare("SELECT * FROM project_revisions").all(),
    jobPins: pinnedFontIds(db, "job"),
    revisionPins: revisionFontIds(db, "rev"),
    mounted: db.fonts.forJob("job"),
  };
}

function snapshot(db: RendererDatabase) {
  return { ...registrations(db), files: fontBackupRows(db.raw) };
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

it("checks the published font store boundary against the ledger", () => {
  const db = new RendererDatabase(":memory:");
  onTestFinished(() => db.close());
  applyMigrationsThrough(db, 55);
  expect(fontBackupRows(db.raw)).toEqual([]);
  db.raw.exec("DELETE FROM schema_migrations WHERE version=55");
  expect(() => fontBackupRows(db.raw)).toThrow(/Incomplete font backup schema/);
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

function expectUpgraded(
  db: RendererDatabase,
  before: ReturnType<typeof snapshot>,
) {
  expect(ledger(db).at(-1)?.version).toBe(latestDatabaseMigration);
  expect(snapshot(db)).toEqual(before);
  expect(
    db.raw.prepare("SELECT * FROM font_registration_evidence").all(),
  ).toEqual([]);
  expect(db.raw.prepare("SELECT * FROM font_update_targets").all()).toEqual([]);
  for (const table of [
    "font_generation_retirements",
    "font_retired_registrations",
  ])
    expect(db.raw.prepare(`SELECT * FROM ${table}`).all()).toEqual([]);
  expect(db.raw.prepare("SELECT * FROM fontsource_pins").all()).toEqual([]);
  expect(db.fonts.list("reader").map((row) => row.id)).toEqual([activeId]);
  for (const id of [sharedId, privateId, activeId])
    expect(db.fonts.rights("owner", id)).toMatchObject({
      record: null,
      share: "unknown",
      rights: { backup: "unknown", restore: "unknown" },
    });
  const owner = defined(db.users.get("owner"));
  expect(
    db.raw
      .prepare(
        "SELECT name FROM sqlite_schema WHERE name IN ('font_catalogue_reviews','font_pack_evidence')",
      )
      .all(),
  ).toEqual([]);
  expect(db.fonts.inspect("owner", privateId).faces[0]?.version).toBe("");
  db.raw.exec("SAVEPOINT sharing");
  db.fonts.change(owner, privateId, "share");
  expect(db.fonts.inspect("reader", privateId).scope).toBe("shared");
  db.raw.exec("ROLLBACK TO sharing; RELEASE sharing");
  expect(snapshot(db)).toEqual(before);
  expect(() => db.fonts.change(owner, sharedId, "delete")).toThrow(
    /job or revision/,
  );
  expect(db.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
}

it("preserves the v1.12.0 registrations, rights and saved selections on startup", () => {
  const db = previousDatabase();
  const before = snapshot(db);
  expect(before.mounted).toMatchObject([{ sha256: digest }]);
  expect(before.jobPins).toEqual([sharedId]);
  expect(before.revisionPins).toEqual([sharedId]);
  db.migrate();
  db.migrate();
  expectUpgraded(db, before);
});

it("keeps the original and unpack options without inferring a licence or a face version", () => {
  const db = previousDatabase();
  db.migrate();
  const { row, record } = unpackedRegistration("owner");
  row.licenseName = row.licenseText = "";
  row.faces = row.faces
    .replace('"version":"1",', "")
    .replace('"fsType":0', '"fsType":2');
  db.fonts.reserve(row, { ...record, license: null });
  db.fonts.finish(row.id, "ready");
  expect(db.fonts.inspect("owner", row.id).faces[0]).toMatchObject({
    version: "",
    fsType: 2,
  });
  expect(db.fonts.rights("owner", row.id).record?.license).toBeNull();
  expect(
    fontBackupRows(db.raw)
      .map((file) => file.sha256)
      .sort(),
  ).toEqual(
    [
      digest,
      row.sha256,
      record.original.sha256,
      defined(record.unpack).options.sha256,
    ].sort(),
  );
  expect(
    db.raw
      .prepare("SELECT faces_json FROM font_versions WHERE id=?")
      .get(row.id)?.faces_json,
  ).toBe(row.faces);
});

it("keeps ordered memberships and their guards when widening the position range", () => {
  const db = previousDatabase();
  const index = migrations.findIndex((name) =>
    name.endsWith("_font_family_members.sql"),
  );
  expect(index).toBeGreaterThan(previous);
  for (const file of migrations.slice(previous, index))
    db.raw.exec(readFileSync(join("deploy/migrations", file), "utf8"));
  // Exercise both ends of the old SQL range independently of provider admission.
  db.raw.exec(`
    INSERT INTO font_update_targets(id,owner_user_id,provider,item_id,revision)
      VALUES (1,'owner','google-fonts','sample',1);
    INSERT INTO font_update_operations(id,target_id,revision,type,requested_version,pin_json,started_at)
      VALUES ('op',1,1,'apply','v1','{"version":"v1"}','date');
    INSERT INTO font_update_registrations VALUES ('op',15,'${privateId}'),('op',0,'${activeId}');
    INSERT INTO font_generation_retention VALUES ('op',printf('%036d',1),'2026-01-01T00:00:00.000Z');
  `);
  const rows = () =>
    db.raw
      .prepare("SELECT * FROM font_update_registrations ORDER BY position")
      .all();
  const before = rows();
  const move = (position: number) =>
    db.raw
      .prepare(
        "UPDATE font_update_registrations SET position=? WHERE font_id=?",
      )
      .run(position, privateId);
  expect(() => move(16)).toThrow();
  db.raw.exec(
    readFileSync(join("deploy/migrations", defined(migrations[index])), "utf8"),
  );
  expect(rows()).toEqual(before);
  const retained = () =>
    db.raw.prepare("SELECT * FROM font_generation_retention").all();
  expect(retained()).toHaveLength(1);
  expect(() => move(64)).toThrow();
  expect(retained()).toHaveLength(1);
  expect(move(63).changes).toBe(1);
  expect(retained()).toEqual([]);
  expect(() =>
    db.raw
      .prepare("UPDATE font_versions SET state='deleting' WHERE id=?")
      .run(privateId),
  ).toThrow(/still references/);
  expect(db.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
});

it("retries after the update schema commits and preserves every v1.12.0 selection", () => {
  const db = previousDatabase();
  const before = snapshot(db);
  const updates = defined(
    readdirSync("deploy/migrations").find((name) =>
      name.endsWith("_font_updates.sql"),
    ),
  );
  const version = Number(updates.slice(0, 3));
  // Inject a failure between migrations without running the application there.
  db.raw
    .exec(`CREATE TEMP TRIGGER stop_after_updates AFTER INSERT ON schema_migrations
    WHEN NEW.version=${version + 1}
    BEGIN SELECT RAISE(ABORT,'interrupted after updates'); END`);
  expect(() => db.migrate()).toThrow(/interrupted after updates/);
  expect(db.raw.isTransaction).toBe(false);
  expect(db.raw.prepare("SELECT * FROM font_update_staging").all()).toEqual([]);
  expect(
    db.raw.prepare("SELECT max(version) AS v FROM schema_migrations").get()?.v,
  ).toBe(version);
  db.raw.exec("DROP TRIGGER stop_after_updates");
  db.migrate();
  db.migrate();
  expect(snapshot(db)).toEqual(before);
  expect(db.raw.prepare("PRAGMA integrity_check").get()?.integrity_check).toBe(
    "ok",
  );
  expect(db.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
});

it.each(["job_fonts", "revision_fonts"])(
  "rejects a lost %s pin even when the output hash remains registered",
  (table) => {
    const db = previousDatabase();
    db.migrate();
    db.raw.exec(`DELETE FROM ${table}`);
    expect(() => fontBackupRows(db.raw)).toThrow(/selection/);
  },
);

it("returns using the pre-upgrade database and its matching storage, then upgrades the recovered copy", async () => {
  expect(
    JSON.parse(readFileSync("deploy/release-policy.json", "utf8")),
  ).toMatchObject({ rollbackCompatible: false });
  const root = mkdtempSync(join(tmpdir(), "font-return-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const live = previousDatabase(join(root, "live.db"));
  const prior = ledger(live);
  const before = snapshot(live);
  const saved = join(root, "recovery.db");
  const storage = join(root, "fonts");
  mkdirSync(storage);
  writeFileSync(join(storage, digest), bytes);
  live.raw.prepare("VACUUM INTO ?").run(saved);
  const savedDigest = sha256Hex(readFileSync(saved));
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
  writeFileSync(join(storage, digest), Buffer.alloc(bytes.length));
  const recovered = join(root, "recovered");
  mkdirSync(join(recovered, "fonts"), { recursive: true });
  const recoveredDb = join(recovered, "renderer.sqlite3");
  copyFileSync(saved, recoveredDb);
  const restored = new RendererDatabase(recoveredDb);
  onTestFinished(() => restored.close());
  expect(
    restored.raw
      .prepare("SELECT MAX(version) AS v FROM schema_migrations")
      .get()?.v,
  ).toBe(previous);
  expect(ledger(restored)).toEqual(prior);
  expect(snapshot(restored)).toEqual(before);
  for (const file of fontBackupRows(restored.raw)) {
    await expect(
      verifyStorageFile(root, file.storagePath, file, "Restore"),
    ).rejects.toThrow(/Restore file is invalid/);
    copyFileSync(
      join(root, "saved-" + file.sha256),
      join(recovered, file.storagePath),
    );
    const data = readFileSync(join(recovered, file.storagePath));
    expect(data.length).toBe(file.size);
    expect(sha256Hex(data)).toBe(file.sha256);
    await verifyStorageFile(recovered, file.storagePath, file, "Restore");
  }
  expect(readdirSync(join(recovered, "fonts"))).toEqual([digest]);
  expect(
    restored.raw.prepare("PRAGMA integrity_check").get()?.integrity_check,
  ).toBe("ok");
  expect(restored.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  // v1.12.0 guided restore marks the recovered database before startup.
  restored.settings.upsert(
    "lockdown_generation",
    "stop_previous",
    "host-restore",
    "date",
  );
  restored.migrate();
  expect(fontsourceContinuity(restored.raw).paused).toBe(true);
  expectUpgraded(restored, before);
  expect(sha256Hex(readFileSync(saved))).toBe(savedDigest);
  expect(readFileSync(join(root, "saved-" + digest))).toEqual(bytes);
});

function expectDevelopmentStop(db: RendererDatabase) {
  const state = () => ({
    migrations: ledger(db),
    data: registrations(db),
    schema: db.raw.prepare("PRAGMA schema_version").get(),
    changes: db.raw.prepare("SELECT total_changes() AS n").get(),
  });
  const before = state();
  const guidance =
    /development build.*unchanged.*separate directory.*same verified v1\.12\.x backup.*063.*keep the services stopped/;
  // Even the bootstrap schema must not run before the compatibility check.
  db.raw.exec("PRAGMA query_only=ON");
  expect(() => db.migrate()).toThrow(guidance);
  expect(() => fontBackupRows(db.raw)).toThrow(guidance);
  expect(db.raw.isTransaction).toBe(false);
  expect(state()).toEqual(before);
}

// These numbers identify past development snapshots, not the target release.
it.each([64, 65, 66, 67, 68, 69, 70])(
  "stops before writing to a development database at schema %i",
  (version) => {
    const db = previousDatabase();
    // The two-column evidence table persisted across all seven drafts.
    for (const file of migrations.slice(previous, Math.min(version, 69)))
      db.raw.exec(readFileSync(join("deploy/migrations", file), "utf8"));
    db.raw.exec(
      "ALTER TABLE font_registration_evidence DROP COLUMN record_sha256",
    );
    if (version === 70)
      db.raw.exec("INSERT INTO schema_migrations VALUES (70,'development')");
    expect(ledger(db).at(-1)?.version).toBe(version);
    expectDevelopmentStop(db);
  },
);

it.each([
  "ALTER TABLE font_update_operations ADD COLUMN pack_files_sha256 TEXT",
  "ALTER TABLE font_generation_retirements ADD COLUMN pack_json TEXT",
  "DROP TABLE font_debian_releases; CREATE TABLE font_debian_releases (target TEXT PRIMARY KEY, released INTEGER, digest TEXT)",
  "CREATE TABLE font_pack_evidence (font_id TEXT)",
  "CREATE TABLE font_catalogue_reviews (id TEXT)",
])("rejects development objects even with current markers (%s)", (sql) => {
  const db = previousDatabase();
  db.migrate();
  db.raw.exec(sql);
  expectDevelopmentStop(db);
});

it("keeps the signed release floor when upgrading to the observation table", () => {
  const db = previousDatabase();
  const observation = defined(
    migrations.find((file) => file.endsWith("_font_observations.sql")),
  );
  for (const file of migrations.slice(
    previous,
    migrations.indexOf(observation),
  ))
    db.raw.exec(readFileSync(join("deploy/migrations", file), "utf8"));
  const hash = sha256Hex("release");
  db.raw
    .prepare(
      "INSERT INTO font_debian_releases (codename,release_date,release_sha256) VALUES ('fixture',1000,?)",
    )
    .run(hash);
  db.migrate();
  db.migrate();
  expect(db.raw.prepare("SELECT * FROM font_debian_releases").all()).toEqual([
    { codename: "fixture", release_date: 1000, release_sha256: hash },
  ]);
  expect(db.raw.prepare("SELECT * FROM font_fetch_observations").all()).toEqual(
    [],
  );
  expect(() => fontBackupRows(db.raw)).not.toThrow();
});

it("runs every numbered SQL from v1.12.0 and accepts only the complete upgrade for backup", () => {
  const db = previousDatabase();
  const before = snapshot(db);
  const registrationsBefore = registrations(db);
  for (const file of migrations.slice(previous)) {
    const version = Number(file.slice(0, 3));
    db.raw.exec(readFileSync(join("deploy/migrations", file), "utf8"));
    expect(ledger(db).at(-1)?.version).toBe(version);
    expect(registrations(db)).toEqual(registrationsBefore);
    if (version === pinVersion) {
      expect(db.raw.prepare("SELECT * FROM fontsource_pins").all()).toEqual([]);
      expect(fontsourceContinuity(db.raw).paused).toBe(false);
    }
    if (version < latestDatabaseMigration)
      expect(() => fontBackupRows(db.raw)).toThrow(
        /Incomplete font backup schema/,
      );
  }
  const applied = ledger(db);
  expect(snapshot(db)).toEqual(before);
  db.migrate();
  expect(ledger(db)).toEqual(applied);
  expectUpgraded(db, before);
});

it.each(migrations.slice(previous))(
  "rolls back only %s and preserves the v1.12.0 guided restore pause on retry",
  (file) => {
    const db = previousDatabase();
    const before = snapshot(db);
    const registrationsBefore = registrations(db);
    const version = Number(file.slice(0, 3));
    const original = ledger(db);
    db.settings.upsert(
      "lockdown_generation",
      "stop_previous",
      "host-restore",
      "date",
    );
    db.raw.exec(`CREATE TEMP TRIGGER interrupt AFTER INSERT ON schema_migrations
    WHEN NEW.version=${version} BEGIN SELECT RAISE(ABORT,'interrupted'); END;`);
    expect(() => db.migrate()).toThrow(/interrupted/);
    expect(db.raw.isTransaction).toBe(false);
    const committed = ledger(db);
    expect(committed.slice(0, previous)).toEqual(original);
    expect(committed.map((row) => row.version)).toEqual(
      Array.from({ length: version - 1 }, (_, i) => i + 1),
    );
    // Compare the partial schema with the exact prefix of standalone SQL.
    const prefix = new RendererDatabase(":memory:");
    onTestFinished(() => prefix.close());
    applyMigrationsThrough(prefix, version - 1);
    const objects = (database: RendererDatabase) =>
      database.raw
        .prepare(
          "SELECT name,type,sql FROM sqlite_schema WHERE name GLOB '*font*' ORDER BY name",
        )
        .all();
    expect(objects(db)).toEqual(objects(prefix));
    expect(registrations(db)).toEqual(registrationsBefore);
    if (version === previous + 1) {
      // Nothing committed yet. The published recovery point is still valid.
      expect(snapshot(db)).toEqual(before);
    } else {
      expect(() => fontBackupRows(db.raw)).toThrow(
        /Incomplete font backup schema/,
      );
    }
    const existing =
      version > pinVersion ? fontsourceContinuity(db.raw) : undefined;
    db.raw.exec("DROP TRIGGER interrupt");
    db.migrate();
    const upgraded = ledger(db);
    const pause = fontsourceContinuity(db.raw);
    expect(pause.paused).toBe(true);
    if (existing) expect(pause).toEqual(existing);
    expect(upgraded.slice(0, committed.length)).toEqual(committed);
    expect(upgraded.filter((row) => row.version === version)).toHaveLength(1);
    db.migrate();
    expect(ledger(db)).toEqual(upgraded);
    expect(fontsourceContinuity(db.raw)).toEqual(pause);
    expectUpgraded(db, before);
    expect(
      db.raw.prepare("PRAGMA integrity_check").get()?.integrity_check,
    ).toBe("ok");
  },
);

it.each([
  "font_update_targets",
  "font_update_operations",
  "font_update_registrations",
  "font_local_members",
  "font_collection_names",
  "font_google_index",
  "font_debian_releases",
  "font_fetch_observations",
  "font_family_lookups",
  "fontsource_pins",
  "font_preparation_claims",
  "font_preparation_epochs",
  "font_preparation_approvals",
  "font_preparation_commits",
  "font_preparation_dispatches",
  "font_generation_retention",
  "font_generation_retirements",
  "font_retired_registrations",
])(
  "starts with empty %s and rejects its loss even without new registrations",
  (name) => {
    const db = previousDatabase();
    db.migrate();
    expect(db.raw.prepare(`SELECT * FROM ${name}`).all()).toEqual([]);
    db.raw.exec(`DROP TABLE ${name}`);
    expect(() => fontBackupRows(db.raw)).toThrow(
      /Incomplete font backup schema/,
    );
  },
);

it("rejects a complete font store with a missing or older ledger", () => {
  const db = previousDatabase();
  db.migrate();
  db.raw
    .prepare("DELETE FROM schema_migrations WHERE version=?")
    .run(pinVersion);
  expect(() => fontBackupRows(db.raw)).toThrow(/Incomplete font backup schema/);
  db.raw.prepare("DELETE FROM schema_migrations WHERE version>?").run(previous);
  expect(() => fontBackupRows(db.raw)).toThrow(/Incomplete font backup schema/);
  db.raw.exec("DROP TABLE schema_migrations");
  expect(() => fontBackupRows(db.raw)).toThrow(/Incomplete font backup schema/);
});

it("requires the claim markers, dispatch layout and live approval index in a current backup", () => {
  const db = previousDatabase();
  db.migrate();
  for (const damage of [
    "ALTER TABLE font_preparation_commits RENAME COLUMN binding_hash TO wrong_binding",
    "ALTER TABLE font_preparation_claims DROP COLUMN exchanged",
    "ALTER TABLE font_preparation_claims DROP COLUMN dispatched",
    "ALTER TABLE font_preparation_dispatches DROP COLUMN request_json",
    "ALTER TABLE font_preparation_dispatches RENAME COLUMN session_binding TO wrong_binding",
    "ALTER TABLE font_preparation_dispatches RENAME COLUMN session_expires_at TO wrong_expiry",
    "ALTER TABLE font_preparation_dispatches RENAME COLUMN result_id TO wrong_result",
    "ALTER TABLE font_preparation_dispatches ADD COLUMN extra TEXT",
    "DROP INDEX idx_font_preparation_dispatch_expiry",
    "ALTER TABLE font_fetch_observations RENAME COLUMN inspection TO wrong_inspection",
    "ALTER TABLE font_family_lookups RENAME COLUMN binding TO wrong_binding",
    "DROP TRIGGER immutable_font_family_lookup",
    "ALTER TABLE font_debian_releases RENAME COLUMN release_date TO wrong_date",
    "DROP TRIGGER guard_font_debian_release",
    "DROP TRIGGER advance_font_debian_release",
    "DROP TRIGGER retain_font_debian_release",
    "DROP TRIGGER keep_font_collection_name",
    "DROP TRIGGER immutable_font_collection_name",
    "DROP TRIGGER insert_font_collection_name",
    "DROP TRIGGER single_font_preparation_lease",
    "DROP TRIGGER expire_font_preparation_dispatches",
    "DROP TRIGGER revoke_font_preparation_dispatch",
    "DROP INDEX idx_font_preparation_live",
  ]) {
    db.raw.exec("BEGIN");
    db.raw.exec(damage);
    expect(() => fontBackupRows(db.raw)).toThrow(
      /Incomplete font backup schema/,
    );
    db.raw.exec("ROLLBACK");
  }
});

it("does not treat an ordinary v1.12.0 lockdown as a guided restore", () => {
  const db = previousDatabase();
  db.settings.upsert("lockdown_generation", "stop_previous", "owner", "date");
  db.migrate();
  expect(fontsourceContinuity(db.raw).paused).toBe(false);
});

describe("current Fontsource pins and recovery", () => {
  const path = "@fontsource/test@1.2.3/files/test-latin-400-normal.woff2";
  const review = sha256Hex("first review");

  function fixture() {
    const root = mkdtempSync(join(tmpdir(), "fontsource-migration-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const db = previousDatabase(join(root, "live.db"));
    db.migrate();
    const { row, record, contents } = unpackedRegistration("owner");
    const pin = {
      source: "fontsource" as const,
      itemId: "sample",
      version: "1.2.3",
      artifact: record.original,
    };
    record.origin = pin.source;
    record.source = pin;
    db.fonts.reserve({ ...row, origin: pin.source }, record);
    db.fonts.finish(row.id, "ready");
    const updates = new FontUpdates(db.raw);
    const target = updates.create("owner", pin.source, pin.itemId);
    updates.configure(target, 0, {
      enabled: false,
      normal: false,
      security: false,
      pin,
    });
    const state = (database: RendererDatabase) => ({
      ...snapshot(database),
      rights: database.fonts.rights("owner", row.id),
      target: new FontUpdates(database.raw).target(target),
    });
    const before = state(db);
    expect(before.rights.record).toEqual(record);
    expect(before.jobPins).toEqual([sharedId]);
    expect(before.revisionPins).toEqual([sharedId]);
    expect(before.files).toHaveLength(contents.length + 1);
    mkdirSync(join(root, "fonts"));
    for (const data of [bytes, ...contents])
      writeFileSync(join(root, "fonts", sha256Hex(data)), data);
    return { db, root, before, state, original: record.original };
  }

  const pins = (db: RendererDatabase) =>
    db.raw.prepare("SELECT * FROM fontsource_pins ORDER BY path").all();

  it("keeps downloads paused when a registered original is changed or missing", async () => {
    const { db, root, before, state, original } = fixture();
    db.raw.exec("UPDATE fontsource_continuity SET paused=1");
    const pause = fontsourceContinuity(db.raw);
    expect(() =>
      bindInspectedFontsource(db.raw, path, original, review, () => true),
    ).toThrow(/paused/);
    const operation = {
      db,
      root,
      signal: new AbortController().signal,
      current: () => ({
        type: "user" as const,
        id: "owner",
        userId: "owner",
        securityVersion: 1,
      }),
    };
    const file = join(root, "fonts", original.sha256);
    const approval = await previewFontsourceConfirmation(operation);
    writeFileSync(file, "wrong data");
    await expect(previewFontsourceConfirmation(operation)).rejects.toThrow();
    await expect(
      confirmFontsourceContinuity(operation, approval),
    ).rejects.toThrow();
    rmSync(file);
    await expect(previewFontsourceConfirmation(operation)).rejects.toThrow();
    expect(fontsourceContinuity(db.raw)).toEqual(pause);
    writeFileSync(file, "woff bytes");
    await confirmFontsourceContinuity(
      operation,
      await previewFontsourceConfirmation(operation),
    );
    expect(state(db)).toEqual(before);
    expect(pins(db)).toEqual([]);
    expect(fontsourceContinuity(db.raw).paused).toBe(false);
  });

  it("rejects a changed pin and missing guards or continuity state", () => {
    const { db, original, before, state } = fixture();
    bindInspectedFontsource(db.raw, path, original, review, () => true);
    db.migrate();
    expect(fontsourceContinuity(db.raw).paused).toBe(false);
    expect(state(db)).toEqual(before);
    expect(() => checkFontsourcePin(db.raw, path, blob("changed"))).toThrow(
      /Changed/,
    );
    for (const sql of [
      "DROP TRIGGER unique_fontsource_pin",
      "DROP TRIGGER immutable_fontsource_pin",
      "DROP TRIGGER retain_fontsource_pin",
      "DROP TABLE fontsource_continuity",
      "DELETE FROM fontsource_continuity",
    ]) {
      db.raw.exec("BEGIN;" + sql);
      expect(() => fontBackupRows(db.raw)).toThrow();
      db.raw.exec("ROLLBACK");
    }
  });

  it("recovers current pins, settings, registrations and their matching files", () => {
    const { root, db, before, state, original } = fixture();
    const storage = join(root, "fonts");
    const bind = (file: string) =>
      bindInspectedFontsource(db.raw, file, original, review, () => true);
    bind(path);
    const saved = join(root, "saved");
    mkdirSync(join(saved, "fonts"), { recursive: true });
    const markers = ledger(db);
    expect(state(db)).toEqual(before);
    db.raw.prepare("VACUUM INTO ?").run(join(saved, "snapshot.db"));
    for (const file of before.files)
      copyFileSync(join(root, file.storagePath), join(saved, file.storagePath));

    // These writes are outside the snapshot, even on the same schema.
    const later = path.replace("@1.2.3/", "@1.2.4/");
    bind(later);
    expect(pins(db)).toHaveLength(2);
    db.raw.exec("UPDATE font_versions SET state='disabled'");
    writeFileSync(join(storage, sha256Hex("Terms")), "changed");

    const recovered = join(root, "recovered.db");
    copyFileSync(join(saved, "snapshot.db"), recovered);
    const restored = new RendererDatabase(recovered);
    try {
      expect(ledger(restored)).toEqual(markers);
      expect(state(restored)).toEqual(before);
      for (const file of fontBackupRows(restored.raw)) {
        const data = readFileSync(join(saved, file.storagePath));
        expect(data.length).toBe(file.size);
        expect(sha256Hex(data)).toBe(file.sha256);
      }
      expect(
        restored.raw.prepare("PRAGMA integrity_check").get()?.integrity_check,
      ).toBe("ok");
      expect(restored.raw.prepare("PRAGMA foreign_key_check").all()).toEqual(
        [],
      );
      restored.migrate();
      expect(state(restored)).toEqual(before);
      expect(checkFontsourcePin(restored.raw, later, original)).toBe(false);
      expect(checkFontsourcePin(restored.raw, path, original)).toBe(true);
      expect(() =>
        bindInspectedFontsource(
          restored.raw,
          path,
          blob("changed"),
          sha256Hex("later review"),
          () => true,
        ),
      ).toThrow(/Changed Fontsource artifact/);
      expect(pins(restored)).toEqual([
        {
          path,
          origin: "fontsource",
          publisher: "unsigned",
          ...original,
          review_sha256: review,
        },
      ]);
    } finally {
      restored.close();
    }
  });
});

it("recovers the current preparation hold with its files without allowing reuse", () => {
  const root = mkdtempSync(join(tmpdir(), "font-claims-migration-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const db = previousDatabase(join(root, "live.db"));
  db.migrate();
  const before = snapshot(db);
  const prior = ledger(db);
  mkdirSync(join(root, "fonts"));
  writeFileSync(join(root, "fonts", digest), bytes);
  const claim = (database: RendererDatabase) =>
    claimFontPreparation(
      database,
      {
        storageRoot: root,
        maxUserStorageBytes: 1024 ** 3,
        readFreeStorageBytes: () => 1024 ** 3,
      },
      "spent",
      { digest: sha256Hex("plan"), userId: "owner", charge: 1234 },
      () => true,
    );
  const hold = defined(claim(db));
  expect(db.fonts.pendingBytes()).toBe(1234);
  expect(snapshot(db)).toEqual(before);
  const saved = join(root, "during");
  mkdirSync(join(saved, "fonts"), { recursive: true });
  db.raw.prepare("VACUUM INTO ?").run(join(saved, "saved.db"));
  for (const file of before.files)
    copyFileSync(join(root, file.storagePath), join(saved, file.storagePath));
  hold.release();
  db.raw.exec("UPDATE font_versions SET state='disabled'");
  writeFileSync(join(root, "fonts", digest), "changed");
  const restored = new RendererDatabase(join(saved, "saved.db"));
  try {
    expect(snapshot(restored)).toEqual(before);
    expect(sha256Hex(readFileSync(join(saved, "fonts", digest)))).toBe(digest);
    expect(
      restored.raw.prepare("PRAGMA integrity_check").get()?.integrity_check,
    ).toBe("ok");
    expect(restored.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(ledger(restored)).toEqual(prior);
    restored.migrate();
    expect(restored.fonts.pendingBytes()).toBe(1234);
    expect(claim(restored)).toBeUndefined();
    restored.settings.upsert(
      "lockdown_generation",
      "stop_new",
      "host-restore",
      "date",
    );
    expect(claim(restored)).toBeUndefined();
    expect(restored.fonts.pendingBytes()).toBe(0);
    expect(snapshot(restored)).toEqual(before);
  } finally {
    restored.close();
  }
});
