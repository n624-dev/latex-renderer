import { createHash, randomBytes } from "node:crypto";
import { lstat, mkdir, rename, rm, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { readSetupDatabase } from "./server-setup-state.mjs";
import { authenticationOwnerReadiness } from "./authentication-owner-readiness.mjs";
import { archivePattern } from "./backup-retention.mjs";
import {
  assertBackupDatabase,
  fontBackupRows,
  projectSourceRows,
  projectSourceStorageKey,
  readBackupApplicationIdentity,
  reconcileSnapshotJobs,
} from "./backup-boundary.mjs";
import { extractVerifiedBackup } from "./restore-test.mjs";
import { copyBounded, digest, mounts, tree } from "./update-recovery.mjs";
import { readFreeFilesystemBytes } from "./disk-space.mjs";
import { verifyStorageFile } from "../../packages/database/src/storage-file.ts";
import {
  syncArtifactTree,
  syncDirectory,
  syncFile,
} from "./durable-storage.mjs";

// Keep the rollback boundary fixed. Archive or database names never
// determine what is moved out of the live installation.
const dbName = "renderer.sqlite3";
export function restoreTargets(restoreFonts) {
  const replacements = [dbName, "storage/sources", "storage/jobs"];
  if (restoreFonts) replacements.push("storage/fonts");
  return {
    targets: [dbName + "-wal", dbName + "-shm", ...replacements],
    replacements,
  };
}
const hash = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
export function requireRestore(condition, code = "RESTORE_INVALID") {
  if (!condition) throw Object.assign(new Error(code), { code });
}
export async function optional(path) {
  return lstat(path).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
}

async function capacity(host, bytes) {
  const free = await (host.free ?? readFreeFilesystemBytes)(host.data);
  requireRestore(
    Number.isSafeInteger(bytes) && free >= BigInt(bytes) + BigInt(host.reserve),
    "RESTORE_SPACE",
  );
  return String(free);
}

async function layout(host, restoreFonts = false) {
  const device = (await lstat(dirname(host.state))).dev;
  const mounted = await mounts();
  for (const path of [host.data, join(host.data, "storage")]) {
    const info = await lstat(path);
    requireRestore(
      info.isDirectory() &&
        info.dev === device &&
        (await realpath(path)) === path,
    );
  }
  requireRestore(!(await optional(join(host.data, dbName + "-journal"))));
  const original = [];
  for (const target of restoreTargets(restoreFonts).targets) {
    const path = join(host.data, target);
    const info = await optional(path);
    if (!info) continue;
    requireRestore(
      info.dev === device &&
        !mounted.includes(path) &&
        (target.startsWith("storage/")
          ? info.isDirectory()
          : info.isFile() && info.nlink === 1),
    );
    original.push(target);
  }
  requireRestore(original.includes(dbName));
  return original;
}

function mode(db, schema = "main") {
  const value = db
    .prepare(
      "SELECT value_json FROM " +
        schema +
        ".system_settings WHERE key='maintenance_mode'",
    )
    .get()?.value_json;
  const result = JSON.parse(value);
  requireRestore(
    ["normal", "reject-new-jobs", "read-only", "lockdown"].includes(result),
  );
  return result;
}
function checkSchema(db, schema, version) {
  const versions = db
    .prepare(
      "SELECT version FROM " + schema + ".schema_migrations ORDER BY version",
    )
    .all();
  requireRestore(
    version > 0 &&
      versions.length === version &&
      versions.every((row, i) => row.version === i + 1),
    "RESTORE_VERSION",
  );
  return db
    .prepare(
      "SELECT type,name,tbl_name,sql FROM " +
        schema +
        ".sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name",
    )
    .all();
}

function preserveTicketRevocations(db) {
  db.exec(`INSERT INTO saved.revoked_tickets(selector_type,selector_value,reason,expires_at,created_at)
    SELECT selector_type,selector_value,reason,expires_at,created_at FROM main.revoked_tickets WHERE selector_type='kid'
    ON CONFLICT(selector_type,selector_value) DO UPDATE SET
      reason=excluded.reason, expires_at=excluded.expires_at, created_at=excluded.created_at
      WHERE excluded.expires_at > revoked_tickets.expires_at`);
}

// Compare before taking the union. A second pass after stopping writers
// sees the already normalized private copy, so a pause must be sticky.
function preserveFontsource(db) {
  const live = db
    .prepare(
      "SELECT generation,paused FROM main.fontsource_continuity WHERE singleton=1",
    )
    .get();
  const saved = db
    .prepare(
      "SELECT generation,paused FROM saved.fontsource_continuity WHERE singleton=1",
    )
    .get();
  requireRestore(live && saved);
  requireRestore(
    !db
      .prepare(
        `SELECT 1 FROM main.fontsource_pins a
    JOIN saved.fontsource_pins b USING(path)
    WHERE a.sha256<>b.sha256 OR a.size<>b.size OR a.review_sha256<>b.review_sha256 LIMIT 1`,
      )
      .get(),
  );
  const different =
    live.paused ||
    saved.paused ||
    live.generation !== saved.generation ||
    db
      .prepare(
        `SELECT 1 FROM main.fontsource_pins a FULL JOIN saved.fontsource_pins b USING(path)
      WHERE a.path IS NULL OR b.path IS NULL LIMIT 1`,
      )
      .get();
  if (different) {
    db.exec(`UPDATE saved.fontsource_continuity SET paused=1;
      INSERT INTO saved.fontsource_pins
      SELECT a.* FROM main.fontsource_pins a
      WHERE NOT EXISTS (SELECT 1 FROM saved.fontsource_pins b WHERE b.path=a.path)`);
  }
}

// Keep both histories on the private copy. Neither side can clear a
// revocation or replace a binding. No row grants current approval.
function preserveCatalogueReviews(db) {
  requireRestore(
    !db
      .prepare(
        `SELECT 1 FROM main.font_catalogue_reviews a
    JOIN saved.font_catalogue_reviews b USING(source,item_id,version)
    WHERE a.artifact_sha256<>b.artifact_sha256 OR a.artifact_size<>b.artifact_size
       OR a.review_sha256<>b.review_sha256 OR a.review<>b.review LIMIT 1`,
      )
      .get(),
  );
  db.exec(`INSERT INTO saved.font_catalogue_reviews
    SELECT a.* FROM main.font_catalogue_reviews a
    WHERE NOT EXISTS (SELECT 1 FROM saved.font_catalogue_reviews b
      WHERE (b.source,b.item_id,b.version)=(a.source,a.item_id,a.version));
    UPDATE saved.font_catalogue_reviews AS b SET revoked=1
    WHERE b.revoked=0 AND EXISTS (SELECT 1 FROM main.font_catalogue_reviews a
      WHERE (a.source,a.item_id,a.version)=(b.source,b.item_id,b.version) AND a.revoked=1)`);
}

function compare(current, backup, version, createdAt) {
  const db = new DatabaseSync(current);
  try {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA automatic_index=OFF");
    assertBackupDatabase(db);
    db.prepare("ATTACH DATABASE ? AS saved").run(backup);
    const tables = checkSchema(db, "main", version);
    requireRestore(
      isDeepStrictEqual(tables, checkSchema(db, "saved", version)) &&
        db.prepare("PRAGMA user_version").get().user_version ===
          db.prepare("PRAGMA saved.user_version").get().user_version,
      "RESTORE_VERSION",
    );
    // Normalize older archives only after verifying their schema and before
    // counting changes, so the approval describes the actual restored rows.
    // Both preview and the post-stop comparison use a private copy of live data.
    if (tables.some(({ name }) => name === "revoked_tickets"))
      preserveTicketRevocations(db);
    preserveFontsource(db);
    const mergeReviews = !!db
      .prepare("SELECT 1 FROM main.font_catalogue_reviews LIMIT 1")
      .get();
    if (mergeReviews) preserveCatalogueReviews(db);
    const sources = inputs(backup, createdAt, mergeReviews);
    const lostOrChanged = {},
      newer = {};
    for (const { name, type } of tables) {
      if (type !== "table") continue;
      requireRestore(/^[a-zA-Z0-9_]+$/.test(name));
      const fields = db
        .prepare(
          "SELECT name,pk,\"notnull\" FROM pragma_table_xinfo(?, 'main')",
        )
        .all(name);
      const columns = fields.map(({ name }) => {
        requireRestore(/^[a-zA-Z0-9_]+$/.test(name));
        return name;
      });
      const times = ["created_at", "updated_at", "marked_at", "kept_at"].filter(
        (column) => columns.includes(column),
      );
      const later = times.length
        ? times.map((column) => column + ">$stamp").join(" OR ")
        : "0";
      // Every application table has a primary key. Probe its existing index
      // per live row, comparing nullable fields without building a set of rows.
      const same = columns
        .map((column) => `b."${column}" IS a."${column}"`)
        .join(" AND ");
      // SQLite rowid tables can contain duplicate rows with a NULL key.
      // Preserve EXCEPT's distinct counts without sorting the entire table.
      const key = fields.filter((field) => field.pk);
      const unique =
        key.some((field) => !field.notnull) || !key.length
          ? `AND ((${key.map((field) => `a."${field.name}" IS NOT NULL`).join(" AND ") || "0"})
            OR NOT EXISTS (SELECT 1 FROM main."${name}" b WHERE b.rowid<a.rowid AND ${same}))`
          : "";
      const summary = db.prepare(
        `SELECT COUNT(*) AS count, COUNT(*) FILTER (WHERE ${later}) AS recent
         FROM main."${name}" a WHERE NOT EXISTS (
           SELECT 1 FROM saved."${name}" b WHERE ${same}
         ) ${unique}`,
      );
      const { count, recent } = times.length
        ? summary.get({ $stamp: createdAt })
        : summary.get();
      if (count) lostOrChanged[name] = count;
      if (recent) newer[name] = recent;
    }
    return {
      sources,
      change: {
        lostOrChanged,
        newer,
        currentMode: mode(db),
        backupMode: mode(db, "saved"),
      },
    };
  } finally {
    db.close();
  }
}

// SQLite may create sidecars even for a read-only connection. Snapshot the
// database and WAL into a private directory and let SQLite replay only there.
async function databaseFiles(host) {
  const files = [];
  for (const name of [dbName, dbName + "-wal"]) {
    const info = await optional(join(host.data, name));
    if (info) {
      requireRestore(info.isFile() && info.nlink === 1);
      files.push({
        name,
        size: info.size,
        ino: info.ino,
        ctime: info.ctimeMs,
        mtime: info.mtimeMs,
      });
    }
  }
  requireRestore(files[0]?.name === dbName);
  return files;
}

export async function inspectCurrent(
  host,
  work,
  backup,
  createdAt,
  restoreFonts,
) {
  const original = await layout(host, restoreFonts);
  const files = await databaseFiles(host);
  await capacity(host, 2 * files.reduce((sum, file) => sum + file.size, 0));
  const copy = join(work, "live");
  await mkdir(copy);
  try {
    for (const file of files)
      await copyBounded(
        join(host.data, file.name),
        join(copy, file.name),
        file.size,
      );
    requireRestore(
      isDeepStrictEqual(files, await databaseFiles(host)),
      "RESTORE_CHANGED",
    );
    const current = join(copy, dbName);
    const { change, sources } = compare(
      current,
      backup,
      host.version,
      createdAt,
    );
    const storage = {};
    for (const name of original.filter((name) => name.startsWith("storage/"))) {
      const { files, bytes, directories } = await tree(
        join(host.data, name),
        1000000,
      );
      storage[name] = {
        files: files.length,
        bytes,
        identity: hash([files, directories]),
      };
    }
    // Last close checkpoints the private WAL. Closing the live services can
    // checkpoint identical pages, so the presence of a WAL is not an edit.
    const fingerprint = hash([await digest(current), storage]);
    return { original, fingerprint, change, storage, sources };
  } finally {
    await rm(copy, { recursive: true, force: true });
  }
}

function inputs(path, createdAt, mergedReviews) {
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA trusted_schema=OFF");
    // Check the merged history and its total budget before switching.
    if (mergedReviews) fontBackupRows(db);
    for (const table of ["project_revisions", "project_draft_files"]) {
      requireRestore(
        !db
          .prepare(
            `SELECT 1 FROM ${table} r JOIN projects p ON p.id=r.project_id LEFT JOIN sources s ON s.id=r.source_id WHERE p.deleted_at IS NULL AND (s.id IS NULL OR s.owner_user_id<>p.owner_user_id OR s.status<>'ready') LIMIT 1`,
          )
          .get(),
      );
    }
    requireRestore(
      !db
        .prepare(
          `SELECT 1 FROM (
   SELECT project_id,job_id FROM project_final_versions
   UNION ALL
   SELECT project_id,job_id FROM project_kept_jobs
 ) f
 JOIN jobs j ON j.id=f.job_id JOIN projects p ON p.id=f.project_id
 LEFT JOIN project_revisions r ON r.id=j.project_revision_id
 WHERE p.deleted_at IS NOT NULL OR r.id IS NULL OR r.project_id<>f.project_id
 OR j.user_id<>p.owner_user_id OR j.source_id IS NOT r.source_id LIMIT 1`,
        )
        .get(),
    );
    // Older archives may still have active Jobs without archived inputs.
    // Only edit the verified, private copy.
    reconcileSnapshotJobs(db, createdAt);
    const sources = projectSourceRows(db);
    return sources.map((row) => ({
      ...row,
      storagePath: projectSourceStorageKey(row),
    }));
  } finally {
    db.close();
  }
}

// Use the same read-only check after snapshot normalization and after staging.
export function restoreOwnerMethods(backup, plan, approved) {
  const { ready, methods } = readSetupDatabase(backup, (db) =>
    authenticationOwnerReadiness(db, plan),
  );
  requireRestore(ready, "OWNER_NOT_READY");
  if (approved !== undefined)
    requireRestore(isDeepStrictEqual(methods, approved), "RESTORE_CHANGED");
  return methods;
}

// Keep protected file errors and the private binding out of operator output.
export async function restoreAuthenticationSnapshot(host, expected) {
  try {
    const evidence = await host.readAuthentication();
    if (
      evidence?.plan &&
      typeof evidence.binding === "string" &&
      /^[a-f0-9]{64}$/.test(evidence.binding) &&
      (expected === undefined || expected === evidence.binding)
    )
      return evidence;
  } catch {
    // Missing or unreadable evidence invalidates the approval too.
  }
  requireRestore(
    false,
    expected === undefined ? "RESTORE_INVALID" : "RESTORE_CHANGED",
  );
}

export async function previewRestore(host, name, work, previous) {
  requireRestore(typeof name === "string" && archivePattern.test(name));
  const { plan: authPlan, binding: authentication } =
    await restoreAuthenticationSnapshot(host);
  const archive = join(host.backups, name);
  const info = await lstat(archive);
  requireRestore(
    info.isFile() &&
      info.nlink === 1 &&
      info.size > 0 &&
      (await realpath(archive)) === archive,
  );
  await layout(host);
  const files = await databaseFiles(host);
  const live = files.reduce((sum, file) => sum + file.size, 0);
  let requiredBytes = 4 * info.size + 2 * live + 16 * 1024 ** 2;
  const freeBytes = await capacity(host, requiredBytes);
  const encrypted = join(work, "input.age");
  await copyBounded(archive, encrypted, info.size);
  const { sha256 } = await digest(encrypted);
  const { manifest, report } = await extractVerifiedBackup({
    archive: encrypted,
    identity: host.identity,
    work,
    async beforeExtract(m) {
      requireRestore(
        m.format === 2 &&
          m.database.name === dbName &&
          new Date(m.createdAt).toISOString() === m.createdAt,
      );
      requireRestore(
        m.databaseSchemaVersion === host.version &&
          host.release &&
          isDeepStrictEqual(
            readBackupApplicationIdentity(m.application),
            host.release,
          ),
        "RESTORE_VERSION",
      );
      const entries = [
        ...m.projectSources.sources,
        ...(m.projectFinalArtifacts ?? []),
        ...(m.fonts ?? []),
      ];
      const remaining =
        2 * live +
        m.database.size +
        entries.reduce((sum, file) => sum + file.size + 24576, 0);
      requiredBytes = Math.max(requiredBytes, 2 * info.size + remaining);
      await capacity(host, remaining);
    },
  });
  const fonts = manifest.fonts ?? [];
  const restoreFonts = fonts.length > 0;
  const backup = join(work, dbName);
  const { change, fingerprint, storage, sources } = await inspectCurrent(
    host,
    work,
    backup,
    manifest.createdAt,
    restoreFonts,
  );
  const plan = {
    archive: name,
    ownerReadiness: restoreOwnerMethods(backup, authPlan),
    sha256,
    createdAt: manifest.createdAt,
    application: report.application,
    schema: host.version,
    replace: restoreTargets(restoreFonts).targets,
    fontFiles: fonts.length,
    restoreFonts,
    projectInputs: sources.length,
    finalFiles: report.projectFinalArtifactCount,
    currentFiles: Object.fromEntries(
      Object.entries(storage).map(([key, { files, bytes }]) => [
        key,
        { files, bytes },
      ]),
    ),
    ...change,
    restoredMode: "lockdown",
  };
  // Free space is checked on each run, not included in the approval. Even
  // writing the approval to disk can change the available block count.
  const approval = hash([
    plan,
    authentication,
    fingerprint,
    previous,
    host.data,
    host.backups,
    host.reserve,
  ]);
  return {
    authentication,
    preview: {
      ...plan,
      requiredBytes,
      freeBytes,
      reserveBytes: host.reserve,
      approval,
    },
    fingerprint,
    backup,
    sources,
    artifacts: manifest.projectFinalArtifacts ?? [],
    fonts,
  };
}

export async function stageRestore(host, work, candidate) {
  const { backup, sources, artifacts, fonts } = candidate;
  const storage = join(work, "storage");
  await mkdir(storage);
  await mkdir(join(storage, "sources"));
  if (fonts.length) await rename(join(work, "fonts"), join(storage, "fonts"));
  if (await optional(join(work, "jobs")))
    await rename(join(work, "jobs"), join(storage, "jobs"));
  else await mkdir(join(storage, "jobs"));
  for (const source of sources) {
    const path = join(storage, source.storagePath);
    await mkdir(dirname(path), { recursive: true });
    await rename(join(work, "project-sources", source.id, "source.zip"), path);
  }
  const db = new DatabaseSync(backup);
  let fontsourcePaused;
  try {
    db.exec("PRAGMA trusted_schema=OFF; BEGIN");
    fontsourcePaused =
      db
        .prepare(
          "UPDATE fontsource_continuity SET generation=lower(hex(randomblob(32))) WHERE singleton=1 AND paused=1",
        )
        .run().changes === 1;
    const setting = db.prepare(
      "INSERT OR REPLACE INTO system_settings(key,value_json,updated_by,updated_at) VALUES(?,?,'host-restore',?)",
    );
    const now = new Date().toISOString();
    setting.run("maintenance_mode", JSON.stringify("lockdown"), now);
    setting.run(
      "lockdown_generation",
      JSON.stringify("stop_" + randomBytes(16).toString("hex")),
      now,
    );
    db.exec("COMMIT");
    assertBackupDatabase(db);
  } finally {
    db.close();
  }
  requireRestore(
    !(await optional(backup + "-wal")) &&
      !(await optional(backup + "-journal")),
  );
  const files = [...sources, ...artifacts, ...fonts];
  const expected = await digest(backup);
  await host.prepare(backup, storage);
  await syncFile(backup);
  for (const name of ["jobs", "sources"])
    await syncDirectory(join(storage, name));
  await syncArtifactTree(
    storage,
    files.map((file) => file.storagePath),
  );
  await syncDirectory(work);
  await capacity(host, 0);
  return { files, expected, fontsourcePaused };
}

export async function verifyInstalled(host, { files, expected }) {
  const backup = join(host.data, dbName);
  requireRestore(isDeepStrictEqual(await digest(backup), expected));
  readSetupDatabase(backup, (db) => {
    checkSchema(db, "main", host.version);
    requireRestore(mode(db) === "lockdown");
    requireRestore(
      isDeepStrictEqual(
        fontBackupRows(db),
        files.filter(({ storagePath }) => storagePath.startsWith("fonts/")),
      ),
    );
  });
  for (const file of files)
    await verifyStorageFile(
      join(host.data, "storage"),
      file.storagePath,
      file,
      "Restore",
    );
  for (const suffix of ["-wal", "-shm", "-journal"])
    requireRestore(!(await optional(backup + suffix)));
}
