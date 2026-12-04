import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseEnv } from "node:util";
import { acquireMutationLock } from "../scripts/mutation-lock.mjs";
import { retryCiMutation } from "./retry-ci-mutation.mjs";
import { ciProxyPath, readStandaloneProxy } from "./standalone-fixture.mjs";

const current = "/opt/latex-renderer/current";
const databasePath = "/var/lib/latex-renderer/renderer.sqlite3";
const settingsPath = "/etc/latex-renderer/renderer.env";
const imageManagerRoot = "/var/lib/latex-renderer/image-manager";
const systemdRoot = "/etc/systemd/system";
const hostClient = {
  launcher: "/usr/local/bin/n624-latex",
  render: "/usr/local/lib/n624-latex/latex-render.cjs",
  admin: "/usr/local/lib/n624-latex/latex-render-admin.mjs",
};
const settings = {
  ARTIFACT_RETENTION_HOURS: "53",
  MAX_QUEUE_LENGTH: "107",
};

export async function seedPredecessorSettings() {
  const lines = (await readFile(settingsPath, "utf8"))
    .trimEnd()
    .split("\n")
    .filter((line) => !Object.hasOwn(settings, line.split("=", 1)[0]));
  const seeded = [
    ...lines,
    ...Object.entries(settings).map(([name, value]) => `${name}=${value}`),
    "",
  ].join("\n");
  await writeFile(settingsPath, seeded);
}

/**
 * @template Result
 * @param {string} path
 * @param {(db: DatabaseSync) => Result} read
 * @returns {Result}
 */
function readDatabase(path, read) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return read(db);
  } finally {
    db.close();
  }
}

function owner(db) {
  return db
    .prepare(
      "SELECT id, display_name FROM users WHERE role='owner' AND status='active'",
    )
    .get();
}

function job(db, id) {
  return db
    .prepare(
      "SELECT id, user_id, source_sha256, created_at FROM jobs WHERE id=?",
    )
    .get(id);
}

function retentionHours(db, id) {
  return db
    .prepare("SELECT artifact_retention_hours FROM jobs WHERE id=?")
    .get(id)?.artifact_retention_hours;
}

function sqliteSchema(db) {
  // VACUUM INTO may move B-trees. Compare the definitions, including implicit
  // indexes, while excluding physical root page numbers.
  return db
    .prepare(
      "SELECT type, name, tbl_name, sql FROM main.sqlite_schema ORDER BY type, name, tbl_name",
    )
    .all();
}

export function readRecoveryDatabase(path = databasePath) {
  return readDatabase(path, (db) => ({
    sqliteUserVersion: db.prepare("PRAGMA user_version").get().user_version,
    applicationSchemaVersion: db
      .prepare(
        "SELECT COALESCE(MAX(version),0) AS version FROM schema_migrations",
      )
      .get().version,
    sqliteSchema: sqliteSchema(db),
  }));
}

export function readPredecessorFixture(schema, path = databasePath) {
  return readDatabase(path, (db) => {
    // The baseline production smoke renders a real Job and soft-deletes it.
    // Its recent history row survives cleanup and is included in migration 041.
    const row = db
      .prepare(
        `
      SELECT j.id FROM jobs j JOIN service_accounts a ON a.id=j.service_account_id
      WHERE a.purpose='production-smoke' ORDER BY j.created_at DESC, j.id DESC LIMIT 1
    `,
      )
      .get();
    assert(row, "Baseline production smoke did not leave a Job");
    const baselineJob = job(db, row.id);
    const baselineOwner = owner(db);
    assert.equal(baselineJob.user_id, baselineOwner?.id);
    return {
      schema,
      sqliteSchema: sqliteSchema(db),
      owner: baselineOwner,
      job: baselineJob,
      retention: schema >= 41 ? retentionHours(db, row.id) : undefined,
    };
  });
}

export function verifyPredecessorSchema(fixture, path = databasePath) {
  readDatabase(path, (db) =>
    assert.deepEqual(
      sqliteSchema(db),
      fixture.sqliteSchema,
      "SQLite schema definitions differ from the predecessor",
    ),
  );
}

export async function verifyPredecessorFixture(
  fixture,
  schema,
  path = databasePath,
) {
  readDatabase(path, (db) => {
    const versions = db
      .prepare("SELECT version FROM schema_migrations ORDER BY version")
      .all();
    assert.equal(
      versions.length,
      schema,
      "Unexpected application schema version",
    );
    assert(
      versions.every(({ version }, i) => version === i + 1),
      "Application migration history has a gap",
    );
    assert.deepEqual(owner(db), fixture.owner, "Baseline owner changed");
    assert.deepEqual(
      job(db, fixture.job.id),
      fixture.job,
      "Baseline Job changed",
    );
    if (schema >= 41)
      assert.equal(
        retentionHours(db, fixture.job.id),
        fixture.schema < 41
          ? Number(settings.ARTIFACT_RETENTION_HOURS)
          : fixture.retention,
        "Baseline Job did not retain its artifact retention hours",
      );
  });
  if (path === databasePath) {
    const environment = parseEnv(await readFile(settingsPath, "utf8"));
    for (const [name, value] of Object.entries(settings))
      assert.equal(environment[name], value, `Update changed ${name}`);
  }
}

export async function expectedSchema(source) {
  const files = (await readdir(join(source, "deploy/migrations"))).filter(
    (name) => name.endsWith(".sql"),
  );
  return files.length;
}

async function installedClientIdentity(paths) {
  const entries = await Promise.all(
    Object.entries(paths).map(async ([name, path]) => {
      const info = await lstat(path);
      assert(
        info.isFile(),
        `Expected a host-installed client program at ${path}`,
      );
      return [
        name,
        {
          uid: info.uid,
          gid: info.gid,
          mode: info.mode & 0o7777,
          digest: createHash("sha256")
            .update(await readFile(path))
            .digest("hex"),
        },
      ];
    }),
  );
  return Object.fromEntries(entries);
}

async function imageManagerIdentity(root, environment) {
  await assert.rejects(lstat(join(root, "activation-journal.json")), {
    code: "ENOENT",
  });
  const state = JSON.parse(await readFile(join(root, "state.json"), "utf8"));
  const image = parseEnv(environment).RENDERER_IMAGE;
  assert(
    /^sha256:[a-f0-9]{64}$/.test(image ?? ""),
    "Missing immutable predecessor Runtime",
  );
  assert.equal(
    state.current?.runtimeImageId,
    image,
    "Image Manager and renderer.env select different Runtimes",
  );
  return {
    version: state.version,
    current: state.current,
    previous: state.previous,
    desired: state.desired,
  };
}

function syncImageManagerState(run, source, destination) {
  run("/usr/bin/rsync", [
    "-a",
    "--checksum",
    "--delete",
    "--include=/state.json",
    "--include=/operations/***",
    "--include=/activation-journal.json",
    "--include=/migrate-legacy-languages",
    "--exclude=*",
    `${source}/`,
    `${destination}/`,
  ]);
}

function syncUnitSet(run, source, destination, options = []) {
  return run(
    "/usr/bin/rsync",
    [
      "-a",
      "--no-times",
      "--checksum",
      "--delete",
      "--prune-empty-dirs",
      "--include=/latex-renderer-*.d/***",
      "--include=/latex-renderer-*",
      "--include=/*.wants/",
      "--include=/*.requires/",
      "--include=/*.upholds/",
      "--include=/*/latex-renderer-*",
      "--exclude=*",
      ...options,
      `${source}/`,
      `${destination}/`,
    ],
    { encoding: "utf8", stdio: "pipe" },
  );
}

export async function capturePredecessorHost({
  root,
  run,
  baselineSource,
  paths = hostClient,
  managerRoot = imageManagerRoot,
  environmentPath = settingsPath,
  proxyPath = ciProxyPath,
  unitRoot = systemdRoot,
}) {
  const proxy = await readStandaloneProxy(baselineSource);
  assert.equal(
    await readFile(proxyPath, "utf8"),
    proxy,
    "Baseline ingress differs from its verified template",
  );
  const snapshot = join(root, "predecessor-image-manager");
  await mkdir(snapshot, { mode: 0o700 });
  const savedEnvironment = await readFile(environmentPath, "utf8");
  const imageManager = await imageManagerIdentity(
    managerRoot,
    savedEnvironment,
  );
  syncImageManagerState(run, managerRoot, snapshot);
  assert.deepEqual(
    await imageManagerIdentity(snapshot, savedEnvironment),
    imageManager,
  );
  const units = join(root, "predecessor-systemd");
  await mkdir(units, { mode: 0o700 });
  // Preserve deployed definitions (including generated drop-ins) and the
  // enablement links as they were with the predecessor installed.
  syncUnitSet(run, unitRoot, units);
  return {
    snapshot,
    savedEnvironment,
    imageManager,
    client: await installedClientIdentity(paths),
    proxy,
    units,
  };
}

export async function restorePredecessorHost({
  run,
  baselineRoot,
  host,
  managerRoot = imageManagerRoot,
  proxyPath = ciProxyPath,
  unitRoot = systemdRoot,
}) {
  run("/bin/sh", [join(baselineRoot, "deploy/scripts/install-n624-latex.sh")]);
  syncImageManagerState(run, host.snapshot, managerRoot);
  syncUnitSet(run, host.units, unitRoot);
  await writeFile(proxyPath, host.proxy);
}

export async function verifyPredecessorHost({
  host,
  run,
  paths = hostClient,
  managerRoot = imageManagerRoot,
  environmentPath = settingsPath,
  proxyPath = ciProxyPath,
  unitRoot = systemdRoot,
}) {
  assert.equal(
    await readFile(proxyPath, "utf8"),
    host.proxy,
    "Restored ingress differs from the predecessor",
  );
  const unitChanges = syncUnitSet(run, host.units, unitRoot, [
    "--dry-run",
    "--itemize-changes",
  ]);
  assert.equal(
    unitChanges,
    "",
    "Installed systemd units or enablement links differ from the predecessor",
  );
  assert.deepEqual(
    await installedClientIdentity(paths),
    host.client,
    "Host-installed client differs from the predecessor",
  );
  assert.deepEqual(
    await imageManagerIdentity(
      managerRoot,
      await readFile(environmentPath, "utf8"),
    ),
    host.imageManager,
    "Image Manager startup changed the predecessor Runtime or policy",
  );
}

// The caller has already checked the root-owned summary, ciphertext digest
// and age authentication. Verify the private extraction before replacing data.
export async function verifyRecoveryContents(root, point) {
  const manifest = JSON.parse(
    await readFile(join(root, "manifest.json"), "utf8"),
  );
  for (const key of [
    "id",
    "release",
    "sqliteUserVersion",
    "applicationSchemaVersion",
    "storageIncluded",
  ])
    assert.deepEqual(
      manifest[key],
      point[key],
      `Recovery manifest differs from summary: ${key}`,
    );
  assert.equal(
    manifest.files.length,
    point.files,
    "Recovery file count changed",
  );
  const files = [];
  const directories = [];
  for (const entry of await readdir(root, {
    recursive: true,
    withFileTypes: true,
  })) {
    const path = join(entry.parentPath, entry.name);
    const relative = path.slice(root.length + 1);
    if (entry.isDirectory()) {
      directories.push(relative);
    } else {
      assert(entry.isFile(), "Unexpected entry in recovery archive");
      if (relative !== "manifest.json") files.push(relative);
    }
  }
  assert.deepEqual(
    directories.sort(),
    manifest.directories.map((path) => join("storage", path)).sort(),
    "Recovery storage directories differ from manifest",
  );
  assert.deepEqual(files.sort(), manifest.files.map(({ path }) => path).sort());
  assert(
    files.includes("renderer.sqlite3") &&
      files.every(
        (path) => path === "renderer.sqlite3" || path.startsWith("storage/"),
      ),
    "Unexpected recovery file path",
  );
  for (const record of manifest.files) {
    const bytes = await readFile(join(root, record.path));
    assert.equal(bytes.length, record.bytes, "Recovery file size changed");
    assert.equal(
      createHash("sha256").update(bytes).digest("hex"),
      record.sha256,
      "Recovery file digest changed",
    );
  }
  // Use a private writable DB for SQLite's full integrity check.
  const db = new DatabaseSync(join(root, "renderer.sqlite3"));
  try {
    assert.deepEqual(
      db
        .prepare("PRAGMA integrity_check")
        .all()
        .map((row) => row.integrity_check),
      ["ok"],
    );
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    assert.equal(
      db.prepare("PRAGMA user_version").get().user_version,
      point.sqliteUserVersion,
    );
  } finally {
    db.close();
  }
}

// Called only after all candidate gates on the sealed disposable host. The
// recovery format contains data, so use the verified baseline release and the
// separately saved host settings to restart against the restored database.
export async function restorePredecessor({
  run,
  root,
  recovered,
  baseline,
  baselineRoot,
  baselineUpdater,
  slots,
  host,
  fixture,
  sentinel,
  data,
}) {
  const manifest = JSON.parse(
    await readFile(join(baselineRoot, ".latex-renderer-release.json"), "utf8"),
  );
  assert.equal(manifest.version, baseline.version);
  assert.equal(manifest.commit, baseline.commit);
  assert.equal(await realpath(baselineRoot), baselineRoot);
  const systemctl = (...args) => run("/usr/bin/systemctl", args);
  systemctl("stop", "nginx");
  systemctl(
    "stop",
    "latex-renderer-*.timer",
    "latex-renderer-*.path",
    "latex-renderer-*.socket",
  );
  systemctl("stop", "latex-renderer-*.service");
  const lock = await retryCiMutation(acquireMutationLock);
  try {
    const storage = "/var/lib/latex-renderer/storage";
    // Evidence that both the post-update contents and extra files disappear.
    await writeFile(sentinel, "post-update");
    const extra = join(storage, "update-e2e-post-update");
    await writeFile(extra, "post-update");
    run("/usr/bin/rsync", [
      "-rpog",
      "--delete",
      "--checksum",
      "--chown=latex-renderer:latex-renderer",
      "--chmod=D2770,F0660",
      `${join(recovered, "storage")}/`,
      `${storage}/`,
    ]);
    await assert.rejects(lstat(extra), { code: "ENOENT" });
    assert.equal(
      await readFile(sentinel, "utf8"),
      data,
      "Recovery did not restore storage",
    );
    const databaseStage = await mkdtemp("/var/lib/latex-renderer/ci-restore-");
    try {
      const restoredDatabase = join(databaseStage, "renderer.sqlite3");
      run("/usr/bin/install", [
        "-o",
        "latex-renderer",
        "-g",
        "latex-renderer",
        "-m",
        "0660",
        join(recovered, "renderer.sqlite3"),
        restoredDatabase,
      ]);
      for (const suffix of ["-wal", "-shm", "-journal"])
        await rm(databasePath + suffix, { force: true });
      await rename(restoredDatabase, databasePath);
    } finally {
      await rm(databaseStage, { recursive: true, force: true });
    }
    await writeFile(settingsPath, host.savedEnvironment);
    await verifyPredecessorFixture(fixture, fixture.schema);
    verifyPredecessorSchema(fixture);
    run("/bin/sh", [
      join(baselineRoot, "deploy/scripts/configure-renderer-storage-acl.sh"),
      storage,
      settingsPath,
    ]);
    run("/usr/bin/install", [
      "-o",
      "root",
      "-g",
      "root",
      "-m",
      "0755",
      "/usr/local/bin/latex-renderer-ci-node24",
      "/usr/local/bin/.latex-renderer-ci-node.next",
    ]);
    await rename(
      "/usr/local/bin/.latex-renderer-ci-node.next",
      "/usr/local/bin/node",
    );
    const link = join(root, "restored-current");
    await symlink(baselineRoot, link);
    await rename(link, current);
    await restorePredecessorHost({ run, baselineRoot, host });
    systemctl("daemon-reload");
    await slots.nominate(
      await slots.stage(baseline.source, baselineUpdater.envelope),
    );
  } finally {
    await lock.release();
  }
  // Complete boot recovery before activation writes its pending journal and
  // starts the controller. Its required recovery units were stopped above.
  systemctl(
    "start",
    "latex-renderer-updater-recovery.service",
    "latex-renderer-authentication-recovery.service",
  );
  run("/usr/local/bin/node", [
    "/opt/latex-renderer/updater/bootstrap-v1/updater-bootstrap.mjs",
    "activate",
  ]);
  const restored = await slots.state();
  const { envelope } = await slots.verify(restored.current);
  assert.equal(envelope.version, baseline.version);
  assert.equal(envelope.commit, baseline.commit);
  assert.equal(restored.pending, null);
  const http = (action, ...units) =>
    run("/usr/local/bin/node", [
      join(current, "deploy/scripts/http-services.mjs"),
      action,
      ...units,
    ]);
  http("start", "latex-renderer-image-manager.service");
  http("ready", "latex-renderer-image-manager.service");
  http(
    "start",
    ...[
      "api",
      "internal-api",
      "admin-api",
      "web",
      "remote-mcp",
      "worker",
      "standalone-gateway",
    ].map((name) => `latex-renderer-${name}.service`),
  );
  http(
    "ready",
    "latex-renderer-worker.service",
    "latex-renderer-standalone-gateway.service",
  );
  systemctl("start", "latex-renderer-status.socket");
  await verifyPredecessorHost({ host, run });
  run("/usr/sbin/nginx", ["-t"]);
  systemctl("start", "nginx");
  run("/bin/sh", [join(current, "deploy/scripts/smoke-test-production.sh")]);
  assert.equal(await realpath(current), baselineRoot);
  await verifyPredecessorFixture(fixture, fixture.schema);
  verifyPredecessorSchema(fixture);
  await verifyPredecessorHost({ host, run });
  assert.equal(
    run(hostClient.launcher, ["--version"], {
      encoding: "utf8",
      stdio: "pipe",
    }).trim(),
    baseline.version,
    "Host launcher did not run the predecessor client",
  );
  const token = (
    await readFile("/etc/latex-renderer/secrets/image-manager-token", "utf8")
  ).trim();
  const manager = await globalThis.fetch("http://127.0.0.1:3110/v1/state", {
    headers: { Authorization: `Bearer ${token}` },
    signal: globalThis.AbortSignal.timeout(10_000),
  });
  assert.equal(manager.status, 200);
  assert.equal(
    (await manager.json()).current?.runtimeImageId,
    host.imageManager.current.runtimeImageId,
    "Running Image Manager did not load the predecessor Runtime",
  );
  console.log(
    JSON.stringify({
      event: "ci.predecessor_restore.passed",
      version: baseline.version,
      commit: baseline.commit,
      schema: fixture.schema,
    }),
  );
}

export async function extractPredecessorRecovery(
  root,
  point,
  recoveredTar,
  run,
  databaseBefore,
) {
  const recovered = await mkdtemp(join(root, "verified-recovery-"));
  run(
    "/usr/bin/tar",
    ["--no-same-owner", "--no-same-permissions", "-xf", "-", "-C", recovered],
    {
      input: recoveredTar,
      stdio: ["pipe", "inherit", "inherit"],
    },
  );
  await verifyRecoveryContents(recovered, point);
  verifyPredecessorSchema(databaseBefore, join(recovered, "renderer.sqlite3"));
  return recovered;
}
