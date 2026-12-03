#!/usr/bin/env node
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  assertBackupDatabase,
  openBackupFile,
  projectFinalArtifactRows,
  projectSourceRows,
  projectSourceStorageKey,
  validateBackupArchive,
  readBackupApplicationIdentity,
} from "./backup-boundary.mjs";

const archive = process.argv[2];
if (!archive) throw new Error("usage: restore-test.mjs BACKUP.tar.age");
const identity = required("BACKUP_AGE_IDENTITY_FILE");
const work = await mkdtemp(join(tmpdir(), "latex-restore-test-"));

try {
  const tarPath = join(work, "backup.tar");
  await run("age", ["-d", "-i", identity, "-o", tarPath, archive]);
  const entries = await validateBackupArchive(tarPath);
  await run("tar", [
    "-C",
    work,
    "--no-same-owner",
    "--no-same-permissions",
    "-xf",
    tarPath,
  ]);
  const manifest = JSON.parse(
    await readFile(join(work, "manifest.json"), "utf8"),
  );
  if (manifest.format !== 1 && manifest.format !== 2)
    throw new Error("Backup manifest format is unsupported");
  const application = readBackupApplicationIdentity(manifest.application);
  const databasePath = join(work, "renderer.sqlite3");
  const info = await stat(databasePath);
  if (
    info.size !== manifest.database?.size ||
    (await sha256(databasePath)) !== manifest.database?.sha256
  )
    throw new Error("Backup database manifest mismatch");

  // Node 24.15.0 / SQLite 3.51.3 returned "ok" for a CHECK violation when
  // opened read-only in our regression fixture. Avoid that observed runtime
  // difference by opening only this private decrypted copy read-write.
  const database = new DatabaseSync(databasePath);
  let migrations;
  try {
    assertBackupDatabase(database);
    migrations = database
      .prepare(
        "SELECT version,applied_at FROM schema_migrations ORDER BY version",
      )
      .all();
    if (
      manifest.databaseSchemaVersion !== undefined &&
      manifest.databaseSchemaVersion !== migrations.at(-1)?.version
    ) throw new Error("Backup schema version does not match the database");
    if (manifest.format === 2)
      await verifyProjectSources(database, manifest.projectSources);
    const artifacts = projectFinalArtifactRows(database);
    if (JSON.stringify(manifest.projectFinalArtifacts ?? []) !== JSON.stringify(artifacts) ||
        (manifest.artifactsIncluded === true) !== (artifacts.length > 0))
      throw new Error("Project final artifact manifest does not match the database");
    const paths = new Set(artifacts.map(({ storagePath }) => storagePath));
    if (entries.some((entry) => entry.startsWith("jobs/") && !entry.endsWith("/") && !paths.has(entry)))
      throw new Error("Backup contains an unlisted Project final artifact");
    for (const artifact of artifacts)
      await verifyBackupFile(artifact.storagePath, artifact, "Project final artifact");
  } finally {
    database.close();
  }
  console.log(
    JSON.stringify({
      event: "restore_test.completed",
      application,
      migrations,
      projectSourceCount:
        manifest.format === 2 ? manifest.projectSources.sources.length : 0,
      projectRevisionCount:
        manifest.format === 2 ? manifest.projectSources.revisions.length : 0,
      projectFinalArtifactCount: manifest.projectFinalArtifacts?.length ?? 0,
    }),
  );
} finally {
  await rm(work, { recursive: true, force: true });
}

async function verifyProjectSources(database, boundary) {
  if (
    boundary?.included !== true ||
    boundary.directory !== "project-sources" ||
    !Array.isArray(boundary.sources) ||
    !Array.isArray(boundary.revisions)
  )
    throw new Error("Project Source backup manifest is invalid");
  const expectedSources = projectSourceRows(database);
  if (boundary.sources.length !== expectedSources.length)
    throw new Error("Project Source backup set is incomplete");
  for (let index = 0; index < expectedSources.length; index += 1) {
    const expected = expectedSources[index];
    projectSourceStorageKey(expected);
    const actual = boundary.sources[index];
    const relativePath = `project-sources/${expected.id}/source.zip`;
    if (
      actual?.id !== expected.id ||
      actual?.relativePath !== relativePath ||
      actual?.size !== expected.size ||
      actual?.sha256 !== expected.sha256
    )
      throw new Error("Project Source manifest does not match the database");
    await verifyBackupFile(relativePath, expected, "Project Source");
  }
  const expectedRevisions = database
    .prepare(
      `SELECT r.id AS revisionId,r.project_id AS projectId,r.source_id AS sourceId
       FROM project_revisions r
       JOIN projects p ON p.id=r.project_id
       WHERE p.deleted_at IS NULL
       ORDER BY r.project_id,r.revision_number,r.id`,
    )
    .all();
  if (JSON.stringify(boundary.revisions) !== JSON.stringify(expectedRevisions))
    throw new Error("Project revision mapping does not match the database");
}

async function verifyBackupFile(relativePath, expected, label) {
  const handle = await openBackupFile(work, relativePath);
  try {
    const before = await handle.stat();
    if (before.size !== expected.size)
      throw new Error(`${label} backup file size is invalid`);
    const hash = createHash("sha256");
    for await (const chunk of handle.createReadStream({ autoClose: false }))
      hash.update(chunk);
    const after = await handle.stat();
    if (hash.digest("hex") !== expected.sha256 || after.size !== before.size ||
        after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs || after.nlink !== 1)
      throw new Error(`${label} backup file is invalid: ${relativePath}`);
  } finally {
    await handle.close();
  }
}

async function sha256(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

function run(command, args) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      stdio: ["ignore", "ignore", "pipe"],
      shell: false,
      env: { ...process.env, LC_ALL: "C" },
    });
    let error = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      if (error.length < 8192) error += chunk;
    });
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0
        ? resolvePromise()
        : reject(new Error(`${command} failed: ${error}`)),
    );
  });
}

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}
