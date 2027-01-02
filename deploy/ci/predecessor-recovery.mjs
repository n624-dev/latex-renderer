import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual, parseEnv } from "node:util";
import { acquireMutationLock } from "../scripts/mutation-lock.mjs";
import { verifyHostMutationLayout } from "../scripts/host-mutation-boot.mjs";
import { stageLegacyUnitPolicy } from "../scripts/host-mutation-policy.mjs";
import { startStandaloneNginx } from "./standalone-https.mjs";
import { assertRetainedManagedIngress } from "./retained-ingress-fixture.mjs";
import { retryCiMutation } from "./retry-ci-mutation.mjs";
import {
  ciHostname,
  ciProxyPath,
  readStandaloneProxy,
  standaloneSmokeArgs,
} from "./standalone-fixture.mjs";

const current = "/opt/latex-renderer/current";
const databasePath = "/var/lib/latex-renderer/renderer.sqlite3";
const settingsPath = "/etc/latex-renderer/renderer.env";
const imageManagerRoot = "/var/lib/latex-renderer/image-manager";
const systemdRoot = "/etc/systemd";
const backupSocket = "latex-renderer-backup-control.socket";
const walReader = "latex-renderer-sqlite-wal-reader.service";
const requiredPredecessorUnits = [
  backupSocket,
  "latex-renderer-update-refresh.timer",
];
const hostClient = {
  launcher: "/usr/local/bin/n624-latex",
  render: "/usr/local/lib/n624-latex/latex-render.cjs",
  admin: "/usr/local/lib/n624-latex/latex-render-admin.mjs",
};
const settings = {
  ARTIFACT_RETENTION_HOURS: "53",
  MAX_QUEUE_LENGTH: "107",
};

// The disposable host must retain the baseline through receipt, policy and
// managed application upgrades. Every published helper reads this private file.
export async function configurePredecessorRecovery(
  directory = "/etc/latex-renderer",
) {
  const policy = { retainCount: 3 };
  await writeFile(
    join(directory, "update-recovery.json"),
    JSON.stringify(policy),
    {
      mode: 0o600,
      flag: "wx",
    },
  );
  return policy;
}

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
    db.exec("BEGIN");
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

function ownerCredential(db, ownerId) {
  return db
    .prepare("SELECT * FROM local_credentials WHERE user_id=?")
    .get(ownerId);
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

/** @param {string} [path] @param {string} [jobId] */
export function readRecoveryDatabase(path = databasePath, jobId) {
  return readDatabase(path, (db) => {
    const migrations = db
      .prepare("SELECT * FROM schema_migrations ORDER BY version")
      .all();
    let records;
    let credential;
    if (jobId !== undefined) {
      records = {
        owners: db
          .prepare(
            "SELECT * FROM users WHERE role='owner' AND status='active' ORDER BY id",
          )
          .all(),
        job: db.prepare("SELECT * FROM jobs WHERE id=?").get(jobId),
      };
      if (records.job) credential = ownerCredential(db, records.job.user_id);
    }
    return {
      sqliteUserVersion: db.prepare("PRAGMA user_version").get().user_version,
      applicationSchemaVersion: migrations.at(-1)?.version ?? 0,
      sqliteSchema: sqliteSchema(db),
      migrations,
      jobId,
      records,
      credential,
    };
  });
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
    const credential = ownerCredential(db, baselineOwner.id);
    assert(credential, "Baseline owner lacks a local credential");
    return {
      schema,
      sqliteSchema: sqliteSchema(db),
      owner: baselineOwner,
      credential,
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
    assert(
      isDeepStrictEqual(
        ownerCredential(db, fixture.owner.id),
        fixture.credential,
      ),
      "Baseline owner local credential changed",
    );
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

function syncSystemdConfig(run, source, destination, options = []) {
  return run(
    "/usr/bin/rsync",
    [
      "-a",
      "--no-times",
      "--checksum",
      "--delete",
      "--prune-empty-dirs",
      "--include=/journald@latex-renderer-*.conf",
      "--include=/system/",
      "--include=/system/latex-renderer-*.d/***",
      "--include=/system/latex-renderer-*",
      "--include=/system/*.wants/",
      "--include=/system/*.requires/",
      "--include=/system/*.upholds/",
      "--include=/system/*/latex-renderer-*",
      "--exclude=*",
      ...options,
      `${source}/`,
      `${destination}/`,
    ],
    { encoding: "utf8", stdio: "pipe" },
  );
}

const systemctlOutput = { encoding: "utf8", stdio: "pipe" };

function activeRendererUnits(run) {
  return run(
    "/usr/bin/systemctl",
    [
      "list-units",
      "--state=active",
      "--plain",
      "--no-legend",
      "--no-pager",
      "latex-renderer-*",
    ],
    systemctlOutput,
  )
    .split("\n")
    .map((line) => line.trim().split(/\s+/, 1)[0])
    .filter((unit) => unit.startsWith("latex-renderer-"))
    .sort();
}

function canRestoreUnit(run, unit) {
  // A --collect job can disappear after list-units and then report Transient=no.
  const output = run(
    "/usr/bin/systemctl",
    ["show", "--property=LoadState,Transient", unit],
    systemctlOutput,
  );
  const fields = output.replace(/\n$/, "").split("\n");
  assert(
    fields.length === 2 &&
      (fields.includes("LoadState=loaded") ||
        fields.includes("LoadState=not-found")) &&
      (fields.includes("Transient=yes") || fields.includes("Transient=no")),
    `Unexpected systemctl show response for ${unit}: ${JSON.stringify(output)}`,
  );
  return fields.includes("LoadState=loaded") && fields.includes("Transient=no");
}

function missingUnits(expected, active) {
  const activeSet = new Set(active);
  return expected.filter((unit) => !activeSet.has(unit));
}

function readerProperty(run, property) {
  return run(
    "/usr/bin/systemctl",
    ["show", "-p", property, "--value", walReader],
    systemctlOutput,
  ).trim();
}

// The accepted control instance Wants the reader. A successful status alone
// cannot prove the reader started. Hold the connection open until READY.
export async function verifyWalReader(run) {
  assert.equal(readerProperty(run, "StopWhenUnneeded"), "yes");
  assert.equal(readerProperty(run, "Type"), "notify");
  assert.match(readerProperty(run, "StartLimitIntervalUSec"), /^0s?$/);
  const idle = async () => {
    const deadline = Date.now() + 15_000;
    for (;;) {
      const state = readerProperty(run, "ActiveState");
      if (state === "inactive") break;
      assert(
        ["activating", "active", "deactivating"].includes(state),
        "Unexpected WAL reader state: " + state,
      );
      assert(Date.now() < deadline, "Reader did not return to idle");
      await delay(100);
    }
    assert.equal(readerProperty(run, "Result"), "success");
    assert(
      activeRendererUnits(run).includes(backupSocket),
      "Inactive backup control socket",
    );
  };
  await idle();
  const reply = run(
    "/usr/bin/python3",
    [
      "-I",
      "-B",
      "-S",
      "-c",
      String.raw`
import json, socket, subprocess, sys, time
with socket.socket(socket.AF_UNIX) as client:
    client.settimeout(15)
    client.connect("/run/latex-renderer-backup-control.sock")
    deadline = time.monotonic() + 15
    show = ["/usr/bin/systemctl", "show", "-p", "ActiveState", "--value", sys.argv[1]]
    while subprocess.check_output(show).strip() != b"active":
        if time.monotonic() >= deadline:
            raise TimeoutError("WAL reader did not activate")
        time.sleep(0.1)
    client.sendall(b"status\n")
    status = json.loads(client.makefile().readline())
    print(json.dumps({"active": status["backup"]["active"], "error": status.get("error")}))
`,
      walReader,
    ],
    { ...systemctlOutput, timeout: 35000 },
  );
  const status = JSON.parse(reply);
  assert.equal(status.error, null);
  assert.match(status.active, /^(active|activating|deactivating|inactive)$/);
  await idle();
  return { socket: backupSocket, activated: true, status: true, idle: true };
}

function verifyPredecessorUnits(host, run) {
  const stopped = missingUnits(host.activeUnits, activeRendererUnits(run));
  assert.equal(
    stopped.length,
    0,
    `Predecessor units are inactive: ${stopped.join(", ")}`,
  );
}

export function restorePredecessorUnits(host, run, maintenance) {
  const stopped = missingUnits(host.activeUnits, activeRendererUnits(run));
  if (!stopped.length) return;
  // systemd refuses a socket whose service is already running.
  const sockets = stopped.filter((unit) => unit.endsWith(".socket"));
  const others = stopped.filter(
    (unit) => !unit.endsWith(".socket") && !maintenance?.paused(unit),
  );
  for (const units of [sockets, others])
    if (units.length) run("/usr/bin/systemctl", ["start", ...units]);
  maintenance?.resume();
  verifyPredecessorUnits(host, run);
}

export async function capturePredecessorHost({
  root,
  run,
  baselineSource,
  pinnedBaseline = false,
  paths = hostClient,
  managerRoot,
  environmentPath = settingsPath,
  proxyPath = ciProxyPath,
  systemdPath = systemdRoot,
}) {
  if (!managerRoot) {
    const policy = await readFile(
      join(
        baselineSource,
        "deploy/tmpfiles.d/latex-renderer-image-manager.conf",
      ),
      "utf8",
    );
    managerRoot = policy.includes("d /var/lib/latex-renderer-image-manager ")
      ? "/var/lib/latex-renderer-image-manager"
      : imageManagerRoot;
  }
  const proxy = await readStandaloneProxy(baselineSource);
  assert.equal(
    await readFile(proxyPath, "utf8"),
    proxy,
    "Baseline ingress differs from its verified template",
  );
  // Accepted connections and transient cutover jobs cannot be replayed.
  const activeUnits = activeRendererUnits(run).filter(
    (unit) =>
      !/^latex-renderer-(?:status|backup-control|output-quota)@/.test(unit) &&
      canRestoreUnit(run, unit),
  );
  // Older releases do not ship the reader. Only classify it as on-demand
  // when both the release and the deployed systemd policy say so.
  const reader = await lstat(
    join(baselineSource, "deploy/systemd", walReader),
  ).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (reader) {
    assert(reader.isFile());
    assert.equal(readerProperty(run, "StopWhenUnneeded"), "yes");
    assert(
      activeUnits.includes(backupSocket),
      "Inactive baseline backup control socket",
    );
    const index = activeUnits.indexOf(walReader);
    if (index >= 0) activeUnits.splice(index, 1);
  }
  if (pinnedBaseline) {
    const missing = missingUnits(requiredPredecessorUnits, activeUnits);
    assert.equal(
      missing.length,
      0,
      `Required baseline units are inactive: ${missing.join(", ")}`,
    );
  }
  assert(activeUnits.length, "No active predecessor systemd units to restore");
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
  const systemd = join(root, "predecessor-systemd");
  await mkdir(systemd, { mode: 0o700 });
  // Preserve deployed definitions, generated drop-ins, enablement links and
  // the namespaced journal configuration from the installed predecessor.
  syncSystemdConfig(run, systemdPath, systemd);
  return {
    snapshot,
    managerRoot,
    savedEnvironment,
    imageManager,
    client: await installedClientIdentity(paths),
    proxy,
    systemd,
    walReader: !!reader,
    activeUnits,
  };
}

// A data restore reinstalls the predecessor units but retains the independent
// host policy. Verify every retained file before merging it into the expected
// systemd tree. The normal checksum and mode comparison still covers all files.
export async function retainUnitPolicy(
  snapshot,
  tools,
  system = "/etc/systemd/system",
  uid = 0,
) {
  assert.match(tools, /^\/opt\/latex-renderer\/legacy-tools\/[a-f0-9]{64}$/);
  await stageLegacyUnitPolicy(async (name, template) => {
    const installed = join(system, name);
    const info = await lstat(installed);
    assert(
      info.isFile() &&
        info.uid === uid &&
        info.nlink === 1 &&
        (info.mode & 0o7777) === 0o644,
      name,
    );
    const expected = template.replaceAll("@TOOLS@", tools);
    assert.equal(await readFile(installed, "utf8"), expected, name);
    const target = join(snapshot, "system", name);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, expected, { mode: 0o644 });
  });
}

export async function restorePredecessorHost({
  run,
  baselineRoot,
  host,
  managerRoot = host.managerRoot,
  proxyPath = ciProxyPath,
  systemdPath = systemdRoot,
}) {
  run("/bin/sh", [join(baselineRoot, "deploy/scripts/install-n624-latex.sh")]);
  syncImageManagerState(run, host.snapshot, managerRoot);
  syncSystemdConfig(run, host.systemd, systemdPath);
  await writeFile(proxyPath, host.proxy);
}

export async function verifyPredecessorHost({
  host,
  run,
  paths = hostClient,
  managerRoot = host.managerRoot,
  environmentPath = settingsPath,
  proxyPath = ciProxyPath,
  systemdPath = systemdRoot,
}) {
  assert.equal(
    await readFile(proxyPath, "utf8"),
    host.proxy,
    "Restored ingress differs from the predecessor",
  );
  // The snapshot prunes OS dependency directories without renderer entries.
  // rsync reports that it keeps them because they hold excluded host links;
  // that notice is not a change to the renderer's systemd configuration.
  const systemdChanges = syncSystemdConfig(run, host.systemd, systemdPath, [
    "--dry-run",
    "--itemize-changes",
  ])
    .split("\n")
    .filter(
      (line) =>
        !/^cannot delete non-empty directory: system\/[^/]+\.(?:wants|requires|upholds)$/.test(
          line,
        ),
    )
    .join("\n")
    .trim();
  assert.equal(
    systemdChanges,
    "",
    "Installed systemd units, enablement links or journal configuration differ from the predecessor",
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
  verifyPredecessorUnits(host, run);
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
    "schema",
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

export async function verifyRestoredOwnerLogin(
  options,
  request = globalThis.fetch,
) {
  return (await verifiedOwnerSession(options, request)).session;
}

export async function verifiedOwnerSession(
  { passwordFile, fixture },
  request = globalThis.fetch,
) {
  return verifiedPasswordSession(
    {
      id: fixture.owner.id,
      role: "owner",
      loginName: fixture.credential.login_name,
      password: (await readFile(passwordFile, "utf8")).trim(),
    },
    request,
  );
}

export async function verifiedPasswordSession(
  { id, role, loginName, password },
  request = globalThis.fetch,
) {
  const origin = `https://${ciHostname}`;
  const response = await request(`${origin}/auth/password/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ loginName, password }),
    redirect: "error",
    signal: globalThis.AbortSignal.timeout(15_000),
  });
  const account = role === "owner" ? "restored owner" : role;
  assert.equal(
    response.status,
    200,
    role === "owner"
      ? "Restored owner password login failed"
      : "Password login failed",
  );
  const matches = (session) =>
    session?.authenticated === true &&
    session.authMode === "password" &&
    session.user?.id === id &&
    session.user?.role === role;
  assert(
    matches(await response.json()),
    "Password login did not authenticate the " + account,
  );
  const cookies = response.headers
    .getSetCookie()
    .filter((cookie) => cookie.startsWith("__Host-latex_renderer_session="));
  const [session, ...attributes] = (cookies[0] ?? "")
    .split(";")
    .map((part) => part.trim());
  assert(
    cookies.length === 1 && /^__Host-latex_renderer_session=\S+$/.test(session),
    "Password login did not issue a unique session cookie",
  );
  const settings = new Map(
    attributes.map((attribute) => {
      const [name, ...value] = attribute.split("=");
      return [name.trim().toLowerCase(), value.join("=").trim()];
    }),
  );
  assert(settings.has("secure"), "Restored session cookie lacks Secure");
  assert(settings.has("httponly"), "Restored session cookie lacks HttpOnly");
  assert(
    settings.get("path") === "/",
    "Restored session cookie must have Path=/",
  );
  assert(
    settings.get("samesite")?.toLowerCase() === "lax",
    "Restored session cookie must have SameSite=Lax",
  );
  assert(!settings.has("domain"), "Restored session cookie must be host-only");
  // A browser returns both cookies. Without the CSRF cookie, the session
  // endpoint rotates the session and revokes the cookie just replayed.
  const csrfCookie = (response) =>
    response.headers
      .getSetCookie()
      .find((cookie) => cookie.startsWith("__Host-latex_renderer_csrf="))
      ?.split(";", 1)[0];
  const csrf = csrfCookie(response);
  const replay = await request(`${origin}/auth/session`, {
    method: "GET",
    headers: { Cookie: csrf ? `${session}; ${csrf}` : session },
    redirect: "error",
    signal: globalThis.AbortSignal.timeout(15_000),
  });
  assert.equal(
    replay.status,
    200,
    role === "owner"
      ? "Restored owner session replay failed"
      : "Session replay failed",
  );
  const confirmed = await replay.json();
  assert(
    matches(confirmed),
    "Session replay did not authenticate the " + account,
  );
  const rotated = replay.headers
    .getSetCookie()
    .find((cookie) => cookie.startsWith("__Host-latex_renderer_session="))
    ?.split(";", 1)[0];
  return {
    session: rotated ?? session,
    csrf: csrfCookie(replay) ?? csrf,
    csrfToken: confirmed.csrfToken,
  };
}

export async function startPredecessorRecovery(
  run,
  version,
  {
    runtime = "/opt/latex-renderer/host-runtime",
    node = "/usr/local/bin/node",
    corepack = "/usr/local/bin/corepack",
  } = {},
) {
  const start = (...units) => run("/usr/bin/systemctl", ["start", ...units]);
  const authentication = "latex-renderer-authentication-recovery.service";
  const updater = "latex-renderer-updater-recovery.service";
  if (![[1, 7, 2].join("."), [1, 7, 4].join(".")].includes(version)) {
    start(updater, authentication);
    return;
  }
  const recovery = "latex-renderer-host-runtime-recovery.service";
  const refresh = "latex-renderer-host-runtime-refresh.service";
  for (const [unit, action] of [
    ["latex-renderer-host-mutation.service", "host-boot provision"],
    [authentication, "host-boot auth"],
    [updater, "updater-recover"],
    ["latex-renderer-update-manager.service", "updater-controller"],
    [recovery, "runtime-refresh --recover"],
    [refresh, "runtime-refresh"],
  ]) {
    const command = run(
      "/usr/bin/systemctl",
      ["show", "--property=ExecStart", "--value", unit],
      systemctlOutput,
    );
    assert.deepEqual(
      Array.from(
        command.matchAll(/path=(\S+) ; argv\[\]=(.*?) ; ignore_errors=(\w+)/g),
        ([, path, args, ignore]) => [path, args, ignore],
      ),
      [
        [
          "/usr/bin/python3",
          `/usr/bin/python3 -I -B -S /usr/local/libexec/privileged-runtime.py ${action}`,
          "no",
        ],
      ],
      `Expected the installed recovery command for ${unit}`,
    );
  }
  // Both direct launchers must belong to the managed runtime.
  const active = join(runtime, "active");
  const result = join(runtime, "last-result.json");
  await mkdir(runtime, { mode: 0o755 });
  try {
    await mkdir(join(runtime, "bin"), { mode: 0o755 });
    run("/usr/bin/install", ["-m", "0755", node, join(runtime, "bin/node")]);
    const entry = await realpath(corepack);
    assert(entry.endsWith("/dist/corepack.js"));
    await cp(dirname(dirname(entry)), join(runtime, "corepack"), {
      recursive: true,
    });
    await rename(node, node + ".ci-saved");
    try {
      await symlink(join(runtime, "bin/node"), node);
      await rename(corepack, corepack + ".ci-saved");
      try {
        await symlink(join(runtime, "corepack/dist/corepack.js"), corepack);
        // Exercise the original layout before either selector exists.
        start(recovery, updater, authentication);
        start(refresh);
        // Then interrupt migration after confirming the direct layout.
        // Each service must independently restore the missing selector.
        await symlink(".", join(runtime, "confirmed"));
        for (const unit of [recovery, refresh]) {
          run("/usr/bin/systemctl", ["restart", unit]);
          assert.equal(await readlink(active), ".");
          assert.equal(
            JSON.parse(await readFile(result, "utf8")).status,
            "rolled-back",
          );
          await rm(active);
          await rm(result);
        }
      } finally {
        await rename(corepack + ".ci-saved", corepack);
      }
    } finally {
      await rename(node + ".ci-saved", node);
    }
  } finally {
    await rm(runtime, { recursive: true, force: true });
  }
}

// systemctl expands globs before it queues the stop jobs. A transient unit
// may have been collected in between. Mixed failures must still fail the cell.
export function stopRendererUnits(run, ...units) {
  try {
    run("/usr/bin/systemctl", ["stop", ...units], {
      stdio: ["ignore", "inherit", "pipe"],
      encoding: "utf8",
      timeout: 120_000,
    });
  } catch (error) {
    if (
      !(error.status > 0) ||
      error.signal ||
      error.code ||
      !String(error.stderr ?? "")
        .trim()
        .split("\n")
        .every((line) =>
          /^Failed to stop (latex-renderer-[\w@.-]+): Unit \1 not loaded\.$/.test(
            line,
          ),
        )
    )
      throw error;
  }
}

// Called only after all candidate gates on the sealed disposable host. The
// recovery format contains data, so use the verified baseline release and the
// separately saved host settings to restart against the restored database.
export async function restorePredecessor({
  maintenance,
  run,
  root,
  recovered,
  baseline,
  baselineRoot,
  baselineUpdater,
  retainedUpdater = null,
  slots,
  host,
  managedIngress = null,
  fixture,
  passwordFile,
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
  await maintenance.pause();
  systemctl("stop", "nginx");
  stopRendererUnits(
    run,
    "latex-renderer-*.timer",
    "latex-renderer-*.path",
    "latex-renderer-*.socket",
  );
  stopRendererUnits(run, "latex-renderer-*.service");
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
    if (!retainedUpdater) {
      const record = JSON.parse(
        await readFile(
          join(slots.root, "host-mutation-v1/preflight.json"),
          "utf8",
        ),
      );
      assert.equal(record.phase, "complete");
      await retainUnitPolicy(host.systemd, record.tools);
    }
    const link = join(root, "restored-current");
    await symlink(baselineRoot, link);
    await rename(link, current);
    await restorePredecessorHost({
      run,
      baselineRoot,
      host,
    });
    if (managedIngress !== null)
      await assertRetainedManagedIngress(managedIngress);
    systemctl("daemon-reload");
    maintenance.restoreFrom(host.activeUnits);
    if (!retainedUpdater)
      await slots.nominate(
        await slots.stage(baseline.source, baselineUpdater.envelope),
      );
  } finally {
    await lock.release();
  }
  systemctl("try-restart", "systemd-journald@latex-renderer-*.service");
  // Complete boot recovery before activation writes its pending journal and
  // starts the controller. Its required recovery units were stopped above.
  if (retainedUpdater) {
    // This snapshot was taken after the guarded bootstrap, before Apply.
    systemctl(
      "start",
      "latex-renderer-updater-recovery.service",
      "latex-renderer-authentication-recovery.service",
    );
  } else {
    await startPredecessorRecovery(run, baseline.version);
    await retryCiMutation(() =>
      run(
        "/usr/bin/python3",
        [
          "-I",
          "-B",
          "-S",
          "/usr/local/libexec/privileged-runtime.py",
          "updater-activate",
        ],
        { stdio: ["ignore", "inherit", "pipe"] },
      ),
    );
  }
  const restored = await slots.state();
  const { envelope } = await slots.verify(restored.current);
  assert.equal(envelope.version, (retainedUpdater ?? baseline).version);
  assert.equal(envelope.commit, (retainedUpdater ?? baseline).commit);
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
  restorePredecessorUnits(host, run, maintenance);
  await verifyPredecessorHost({ host, run });
  if (managedIngress !== null) {
    systemctl("start", "latex-renderer-ingress.service");
    await assertRetainedManagedIngress(managedIngress);
  } else {
    startStandaloneNginx(run);
  }
  run("/usr/bin/env", standaloneSmokeArgs);
  await verifyRestoredOwnerLogin({ passwordFile, fixture });
  assert.equal(await realpath(current), baselineRoot);
  await verifyPredecessorFixture(fixture, fixture.schema);
  verifyPredecessorSchema(fixture);
  const reader = host.walReader ? await verifyWalReader(run) : undefined;
  await verifyPredecessorHost({ host, run });
  await verifyHostMutationLayout();
  assert.equal(
    run(hostClient.launcher, ["--version"], {
      encoding: "utf8",
      stdio: "pipe",
    }).trim(),
    // The launcher prefers the installed package, which recovery leaves alone.
    (retainedUpdater ?? baseline).version,
    "Host launcher did not run the expected client",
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
      reader,
    }),
  );
  return reader;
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
  const snapshot = readRecoveryDatabase(
    join(recovered, "renderer.sqlite3"),
    databaseBefore.jobId,
  );
  assert.deepEqual(
    snapshot.sqliteSchema,
    databaseBefore.sqliteSchema,
    "SQLite schema definitions differ from the predecessor",
  );
  assert(
    isDeepStrictEqual(snapshot.migrations, databaseBefore.migrations),
    "Recovery migration ledger differs from the pre-apply database",
  );
  assert(
    isDeepStrictEqual(snapshot.records, databaseBefore.records),
    "Recovery owner or seeded Job differs from the pre-apply database",
  );
  assert(
    isDeepStrictEqual(snapshot.credential, databaseBefore.credential),
    "Recovery seeded owner local credential differs from the pre-apply database",
  );
  return recovered;
}

/**
 * @typedef {import("../scripts/update-recovery.mjs").RecoveryStore} RecoveryStore
 * @param {{
 *   root: string,
 *   recovery: RecoveryStore,
 *   release: { version: string, commit: string },
 *   databaseBefore: ReturnType<typeof readRecoveryDatabase>,
 *   data: string,
 *   run: typeof execFileSync,
 *   retained?: { id: string, sha256: string },
 *   identity?: string,
 * }} options
 */
export async function verifyUpdateRecoveryPoint({
  root,
  recovery,
  release,
  databaseBefore,
  data,
  run,
  retained,
  identity = "/etc/latex-renderer/secrets/backup-age-identity",
}) {
  // points() validates the stored ciphertext against the summary digest.
  /** @type {Awaited<ReturnType<RecoveryStore["create"]>>[]} */
  const points = await recovery.points();
  const point = retained
    ? points.find(({ id }) => id === retained.id)
    : points[0];
  if (retained) {
    assert(point, `First recovery point ${retained.id} is no longer retained`);
    assert.equal(
      point.archive.sha256,
      retained.sha256,
      `First recovery point ${retained.id} ciphertext changed`,
    );
  }
  assert(
    point?.storageIncluded &&
      point.release.version === release.version &&
      point.release.commit === release.commit,
    "Candidate update did not preserve a complete baseline recovery point",
  );
  assert(
    point.sqliteUserVersion === databaseBefore.sqliteUserVersion &&
      point.applicationSchemaVersion ===
        databaseBefore.applicationSchemaVersion &&
      point.schema === point.sqliteUserVersion,
    "Recovery summary does not identify the baseline application database version",
  );
  const recoveredTar = execFileSync(
    "age",
    [
      "-d",
      "-i",
      identity,
      join(recovery.root, "points", point.id, "recovery.tar.age"),
    ],
    { maxBuffer: 16 * 1024 * 1024 },
  );
  const recovered = await extractPredecessorRecovery(
    root,
    point,
    recoveredTar,
    run,
    databaseBefore,
  );
  assert.equal(
    await readFile(join(recovered, "storage/update-e2e-sentinel"), "utf8"),
    data,
    "Decrypted recovery point did not preserve baseline storage",
  );
  return {
    recovered,
    retained: { id: point.id, sha256: point.archive.sha256 },
  };
}
