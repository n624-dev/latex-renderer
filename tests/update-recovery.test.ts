import {
  chmod,
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  readdir,
  lstat,
  rm,
  symlink,
  rename,
  readlink,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { cwd, execPath } from "node:process";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { execFileSync, type ExecFileSyncOptions } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import {
  readFileSync,
  readlinkSync,
  symlinkSync,
  writeFileSync,
  statSync,
} from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import {
  checkFontRestore,
  prepareFontRestore,
} from "./fixtures/font-update-restore.js";
import {
  capturePredecessorHost,
  configurePredecessorRecovery,
  extractPredecessorRecovery,
  readPredecessorFixture,
  readRecoveryDatabase,
  restorePredecessorHost,
  retainUnitPolicy,
  startPredecessorRecovery,
  restorePredecessorUnits,
  verifyPredecessorFixture,
  verifyPredecessorHost,
  verifyPredecessorSchema,
  verifyRecoveryContents,
  verifyRestoredOwnerLogin,
  verifyUpdateRecoveryPoint,
  verifyWalReader,
} from "../deploy/ci/predecessor-recovery.mjs";
import { stageLegacyUnitPolicy } from "../deploy/scripts/host-mutation-policy.mjs";
import {
  RecoveryStore,
  recoveryPolicy,
} from "../deploy/scripts/update-recovery.mjs";
import {
  assertNormalMaintenanceForDeployment,
  holdStoppedAgent,
  wasIngressActiveBeforeSnapshot,
  withQuiescedRecovery,
} from "../deploy/scripts/update-recovery-host.mjs";

const roots: string[] = [];
const now = 1789430400000;
afterEach(async () => {
  for (const path of roots.splice(0))
    await rm(path, { recursive: true, force: true });
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "update-recovery-"));
  roots.push(root);
  const storage = join(root, "storage"),
    database = join(root, "db.sqlite3");
  await mkdir(join(storage, "jobs/result"), { recursive: true });
  await mkdir(join(storage, "empty"));
  await writeFile(join(storage, "jobs/result/output.pdf"), "PDF fixture");
  const db = new DatabaseSync(database);
  db.exec(
    "PRAGMA user_version=17; CREATE TABLE owner(id PRIMARY KEY); INSERT INTO owner VALUES('existing-owner');",
  );
  db.close();
  const identity = join(root, "identity"),
    recipient = join(root, "recipient");
  execFileSync("age-keygen", ["-o", identity], { stdio: "pipe" });
  await writeFile(recipient, execFileSync("age-keygen", ["-y", identity]), {
    mode: 0o600,
  });
  const store = new RecoveryStore(
    join(root, "managed"),
    recoveryPolicy({ maxBytes: 512 * 1024 ** 2, minFreeBytes: 0 }),
  );
  return {
    root,
    store,
    database,
    storage,
    identity,
    recipient,
    release: { version: "1.3.5", commit: "a".repeat(40) },
    now,
  };
}

it("encrypts and actually decrypt-verifies the DB, complete storage and empty directories", async () => {
  const f = await fixture();
  using db = new DatabaseSync(f.database);
  db.exec("CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY)");
  const point = await f.store.create(f);
  expect(point).toMatchObject({ storageIncluded: true, schema: 17, files: 2 });
  expect(await readdir(join(f.store.root, "staging"))).toEqual([]);
  expect(await readdir(join(f.store.root, "points", point.id))).toEqual([
    "recovery.tar.age",
    "summary.json",
  ]);
  const archive = join(f.store.root, "points", point.id, "recovery.tar.age");
  const tar = execFileSync("age", ["-d", "-i", f.identity, archive]);
  const listing = execFileSync("tar", ["-tf", "-"], {
    input: tar,
    encoding: "utf8",
  });
  expect(listing).toContain("./storage/empty/");
  expect(
    execFileSync("tar", ["-xOf", "-", "./storage/jobs/result/output.pdf"], {
      input: tar,
      encoding: "utf8",
    }),
  ).toBe("PDF fixture");
  expect((await lstat(archive)).mode & 0o777).toBe(0o600);
  const recovered = await extractPredecessorRecovery(
    f.root,
    point,
    tar,
    execFileSync,
    readRecoveryDatabase(f.database),
  );
  const output = join(recovered, "storage/jobs/result/output.pdf");
  await writeFile(output, "PDF altered");
  await expect(verifyRecoveryContents(recovered, point)).rejects.toThrow(
    "Recovery file digest changed",
  );
});

it("rejects a decrypted recovery copy with the predecessor ledger and a candidate-only column", async () => {
  const f = await fixture();
  const db = new DatabaseSync(f.database);
  try {
    db.exec(`
      CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY);
      INSERT INTO schema_migrations VALUES (1);
      CREATE TABLE users(id TEXT PRIMARY KEY, display_name TEXT, role TEXT, status TEXT);
      INSERT INTO users VALUES ('owner-id', 'Owner', 'owner', 'active');
      CREATE TABLE local_credentials(user_id TEXT PRIMARY KEY REFERENCES users(id), login_name TEXT, password_hash TEXT, password_updated_at TEXT);
      INSERT INTO local_credentials VALUES ('owner-id', 'release-e2e', 'password-hash', '2026-12-04');
      CREATE TABLE service_accounts(id TEXT PRIMARY KEY, purpose TEXT);
      INSERT INTO service_accounts VALUES ('smoke', 'production-smoke');
      CREATE TABLE jobs(id TEXT PRIMARY KEY, user_id TEXT, source_sha256 TEXT, created_at TEXT, service_account_id TEXT);
      INSERT INTO jobs VALUES ('job-id', 'owner-id', 'source-digest', '2026-12-04', 'smoke');
      CREATE INDEX job_owned ON jobs(user_id);
    `);
    const predecessor = readPredecessorFixture(1, f.database);
    const decrypt = (id: string) =>
      execFileSync("age", [
        "-d",
        "-i",
        f.identity,
        join(f.store.root, "points", id, "recovery.tar.age"),
      ]);
    const correctPoint = await f.store.create(f);
    const clean = join(f.root, "clean");
    await mkdir(clean);
    const cleanRoot = await extractPredecessorRecovery(
      clean,
      correctPoint,
      decrypt(correctPoint.id),
      execFileSync,
      readRecoveryDatabase(f.database, "job-id"),
    );
    expect(() =>
      verifyPredecessorSchema(predecessor, join(cleanRoot, "renderer.sqlite3")),
    ).not.toThrow();

    db.exec("ALTER TABLE jobs ADD COLUMN candidate_only TEXT");
    const mixedPoint = await f.store.create({ ...f, now: now + 1 });
    const mixedRoot = await extractPredecessorRecovery(
      f.root,
      mixedPoint,
      decrypt(mixedPoint.id),
      execFileSync,
      readRecoveryDatabase(f.database),
    );
    const mixedDatabase = join(mixedRoot, "renderer.sqlite3");
    expect(mixedPoint.applicationSchemaVersion).toBe(1);
    await expect(
      verifyPredecessorFixture(predecessor, 1, mixedDatabase),
    ).resolves.toBeUndefined();
    expect(() => verifyPredecessorSchema(predecessor, mixedDatabase)).toThrow(
      "SQLite schema definitions differ",
    );
    expect(() => verifyPredecessorSchema(predecessor, f.database)).toThrow(
      "SQLite schema definitions differ",
    );
  } finally {
    db.close();
  }
});

it("decrypts the original retained ciphertext after the second hop and rejects replacement or pruning", async () => {
  const f = await fixture();
  using db = new DatabaseSync(f.database);
  db.exec(
    "CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY); INSERT INTO schema_migrations VALUES(1)",
  );
  const predecessor = { version: "1.7.2", commit: "a".repeat(40) };
  const transition = { version: "1.7.3", commit: "b".repeat(40) };
  const options = await recoveryCheckOptions(f);
  const firstCheck = {
    ...options,
    release: predecessor,
    databaseBefore: readRecoveryDatabase(f.database),
  };
  const first = await f.store.create({ ...f, release: predecessor });
  const { recovered, retained } = await verifyUpdateRecoveryPoint(firstCheck);
  expect(retained).toEqual({ id: first.id, sha256: first.archive.sha256 });
  await rm(recovered, { recursive: true });
  db.exec(
    "ALTER TABLE owner ADD COLUMN transition_only TEXT; INSERT INTO schema_migrations VALUES(2)",
  );
  await f.store.create({ ...f, release: transition, now: now + 1 });
  const restore = { ...firstCheck, retained };
  const reopened = await verifyUpdateRecoveryPoint(restore);
  expect(reopened.retained).toEqual(retained);
  expect(
    readRecoveryDatabase(join(reopened.recovered, "renderer.sqlite3")),
  ).toEqual(firstCheck.databaseBefore);

  const pointPath = join(f.store.root, "points", first.id);
  const archivePath = join(pointPath, "recovery.tar.age");
  const tar = execFileSync("age", ["-d", "-i", f.identity, archivePath]);
  const replacement = execFileSync("age", ["-R", f.recipient], { input: tar });
  await writeFile(archivePath, replacement);
  const archive = {
    bytes: replacement.length,
    sha256: createHash("sha256").update(replacement).digest("hex"),
  };
  await writeFile(
    join(pointPath, "summary.json"),
    JSON.stringify({ ...first, archive }),
  );
  expect(await f.store.points()).toContainEqual({ ...first, archive });
  await expect(verifyUpdateRecoveryPoint(restore)).rejects.toThrow(
    "ciphertext changed",
  );

  await f.store.discard(first.id);
  await expect(verifyUpdateRecoveryPoint(restore)).rejects.toThrow(
    "is no longer retained",
  );
});

async function recoveryCheckOptions(f: Awaited<ReturnType<typeof fixture>>) {
  const data = "pre-apply storage";
  await writeFile(join(f.storage, "update-e2e-sentinel"), data);
  return {
    root: f.root,
    recovery: f.store,
    identity: f.identity,
    run: execFileSync,
    data,
  };
}

it("cancels an interrupted font update at startup after a full update recovery point restore", async () => {
  const f = await fixture();
  const database = join(f.root, "renderer.sqlite3");
  const saved = await prepareFontRestore(database, f.storage);
  const options = await recoveryCheckOptions(f);
  const databaseBefore = readRecoveryDatabase(database, saved.job.id);
  const point = await f.store.create({ ...f, database });
  const { recovered } = await verifyUpdateRecoveryPoint({
    ...options,
    release: f.release,
    databaseBefore,
    retained: { id: point.id, sha256: point.archive.sha256 },
  });
  await checkFontRestore(recovered, saved, "normal");
});

it("checks each hop against its pre-apply schema, migration ledger, owner, credential and seeded Job", async () => {
  const f = await fixture();
  using db = new DatabaseSync(f.database);
  db.exec(`
    CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
    INSERT INTO schema_migrations VALUES (1, 'predecessor');
    CREATE TABLE users(id TEXT PRIMARY KEY, display_name TEXT, role TEXT, status TEXT);
    INSERT INTO users VALUES ('owner-id', 'Owner', 'owner', 'active');
    CREATE TABLE local_credentials(user_id TEXT PRIMARY KEY REFERENCES users(id), login_name TEXT, password_hash TEXT, password_updated_at TEXT);
    INSERT INTO local_credentials VALUES ('owner-id', 'release-e2e', 'password-hash', '2026-12-04');
    CREATE TABLE service_accounts(id TEXT PRIMARY KEY, purpose TEXT);
    INSERT INTO service_accounts VALUES ('smoke', 'production-smoke');
    CREATE TABLE jobs(id TEXT PRIMARY KEY, user_id TEXT, source_sha256 TEXT, created_at TEXT, service_account_id TEXT);
    INSERT INTO jobs VALUES ('job-id', 'owner-id', 'source-digest', '2026-12-04', 'smoke');
  `);
  const seeded = readPredecessorFixture(1, f.database);
  const options = await recoveryCheckOptions(f);
  const first = {
    ...options,
    release: f.release,
    databaseBefore: readRecoveryDatabase(f.database, "job-id"),
  };
  await f.store.create(f);
  await expect(verifyUpdateRecoveryPoint(first)).resolves.toBeDefined();
  db.exec("DELETE FROM local_credentials");
  const missingCredential = await f.store.create({ ...f, now: now + 1 });
  await expect(verifyUpdateRecoveryPoint(first)).rejects.toThrow(
    "Recovery seeded owner local credential differs",
  );
  await expect(verifyPredecessorFixture(seeded, 1, f.database)).rejects.toThrow(
    "Baseline owner local credential changed",
  );
  await f.store.discard(missingCredential.id);
  db.exec(
    "INSERT INTO local_credentials VALUES ('owner-id', 'release-e2e', 'password-hash', '2026-12-04')",
  );

  db.exec(
    "ALTER TABLE jobs ADD COLUMN transition_only TEXT; INSERT INTO schema_migrations VALUES (2, 'transition')",
  );
  const release = { version: "1.7.3", commit: "b".repeat(40) };
  const databaseBefore = readRecoveryDatabase(f.database, "job-id");
  const second = { ...options, release, databaseBefore };
  await f.store.create({ ...f, release, now: now + 1 });
  await expect(verifyUpdateRecoveryPoint(second)).resolves.toBeDefined();

  const corruptions = [
    [
      "DELETE FROM schema_migrations WHERE version=1",
      "INSERT INTO schema_migrations VALUES (1, 'predecessor')",
      "Recovery migration ledger differs",
    ],
    [
      "UPDATE schema_migrations SET applied_at='stale' WHERE version=2",
      "UPDATE schema_migrations SET applied_at='transition' WHERE version=2",
      "Recovery migration ledger differs",
    ],
    [
      "UPDATE users SET status='inactive'",
      "UPDATE users SET status='active'",
      "Recovery owner or seeded Job differs",
    ],
    [
      "UPDATE local_credentials SET password_hash='wrong'",
      "UPDATE local_credentials SET password_hash='password-hash'",
      "Recovery seeded owner local credential differs",
    ],
    [
      "UPDATE jobs SET source_sha256='wrong'",
      "UPDATE jobs SET source_sha256='source-digest'",
      "Recovery owner or seeded Job differs",
    ],
    [
      "ALTER TABLE jobs ADD COLUMN candidate_only TEXT",
      "ALTER TABLE jobs DROP COLUMN candidate_only",
      "SQLite schema definitions differ",
    ],
  ] as const;
  for (const [change, undo, message] of corruptions) {
    db.exec(change);
    const point = await f.store.create({ ...f, release, now: now + 2 });
    expect(point.applicationSchemaVersion).toBe(
      databaseBefore.applicationSchemaVersion,
    );
    expect(point.sqliteUserVersion).toBe(databaseBefore.sqliteUserVersion);
    await expect(verifyUpdateRecoveryPoint(second)).rejects.toThrow(message);
    await f.store.discard(point.id);
    db.exec(undo);
  }
});

it("requires a listening backup socket, a real status reply and successful WAL reader shutdown", async () => {
  const socket = "latex-renderer-backup-control.socket";
  const reader = "latex-renderer-sqlite-wal-reader.service";
  function probe({
    listening = true,
    active = "inactive",
    result = "success",
    reply = JSON.stringify({ active: "inactive", error: null }),
    launch = true,
  } = {}) {
    let requested = false;
    return verifyWalReader((command: string, args: string[]) => {
      if (command === "/usr/bin/python3") {
        expect(args.at(-1)).toBe(reader);
        if (!launch) throw new Error("WAL reader did not activate");
        requested = true;
        return reply;
      }
      expect(command).toBe("/usr/bin/systemctl");
      if (args[0] === "list-units") return listening ? socket : "";
      expect(args.at(-1)).toBe(reader);
      switch (args[2]) {
        case "StopWhenUnneeded":
          return "yes";
        case "Type":
          return "notify";
        case "StartLimitIntervalUSec":
          return "0s";
        case "ActiveState":
          return requested ? active : "inactive";
        case "Result":
          return requested ? result : "success";
        default:
          throw new Error("Unexpected reader property");
      }
    });
  }
  await expect(probe()).resolves.toEqual({
    socket,
    activated: true,
    status: true,
    idle: true,
  });
  await expect(probe({ listening: false })).rejects.toThrow(/socket/);
  await expect(probe({ launch: false })).rejects.toThrow(/activate/);
  await expect(
    probe({ reply: JSON.stringify({ error: "BACKUP_CONTROL_FAILED" }) }),
  ).rejects.toThrow();
  await expect(
    probe({ reply: JSON.stringify({ active: "unknown", error: null }) }),
  ).rejects.toThrow();
  await expect(probe({ active: "failed" })).rejects.toThrow(/reader state/);
  await expect(probe({ result: "exit-code" })).rejects.toThrow();
  let now = 0;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => (now += 16000));
  try {
    await expect(probe({ active: "active" })).rejects.toThrow(/return to idle/);
  } finally {
    clock.mockRestore();
  }
});

it("restores predecessor ingress, systemd configuration and active units, client programs and Image Manager state", async () => {
  const root = await mkdtemp(join(tmpdir(), "predecessor-host-"));
  roots.push(root);
  const paths = {
    launcher: join(root, "n624-latex"),
    render: join(root, "latex-render.cjs"),
    admin: join(root, "latex-render-admin.mjs"),
  };
  const managerRoot = join(root, "image-manager");
  const operationRoot = join(managerRoot, "operations");
  const environmentPath = join(root, "renderer.env");
  const statePath = join(managerRoot, "state.json");
  const baselineRoot = join(root, "verified-predecessor");
  const template = join(
    baselineRoot,
    "deploy/reverse-proxy/nginx.conf.example",
  );
  const proxyPath = join(root, "latex-renderer-ci.conf");
  const systemdPath = join(root, "systemd");
  const unitRoot = join(systemdPath, "system");
  const wants = join(unitRoot, "timers.target.wants");
  const timer = "latex-renderer-update-refresh.timer";
  const socket = "latex-renderer-backup-control.socket";
  const pathUnit = "latex-renderer-host-runtime-refresh.path";
  const service = "latex-renderer-worker.service";
  const reader = "latex-renderer-sqlite-wal-reader.service";
  let onDemand = false;
  const transient = "latex-renderer-updater-cutover-123.timer";
  const collected = "latex-renderer-job-456.service";
  const connection = "latex-renderer-status@1.service";
  const candidateTimer = "latex-renderer-cleanup-follow-up.timer";
  const journal = join(systemdPath, "journald@latex-renderer-mcp-gateway.conf");
  const candidateJournal = join(
    systemdPath,
    "journald@latex-renderer-lan.conf",
  );
  const unrelatedJournal = join(systemdPath, "journald.conf");
  const predecessorProxy = "server_name latex-renderer-ci.test;\n";
  const runtime = `sha256:${"a".repeat(64)}`;
  const candidateRuntime = `sha256:${"b".repeat(64)}`;
  const state = {
    version: 1,
    current: { runtimeImageId: runtime },
    previous: null,
    desired: { languages: ["collection-langenglish"] },
    lastOperationId: "predecessor-op",
  };
  await mkdir(operationRoot, { recursive: true });
  await mkdir(join(baselineRoot, "deploy/reverse-proxy"), { recursive: true });
  await writeFile(template, "server_name latex.example.com;\n");
  await writeFile(proxyPath, predecessorProxy);
  await mkdir(wants, { recursive: true });
  await writeFile(join(unitRoot, timer), "predecessor timer");
  await writeFile(journal, "predecessor journal config", { mode: 0o644 });
  await writeFile(unrelatedJournal, "unrelated journal config");
  await symlink(`../${timer}`, join(wants, timer));
  await symlink("../unrelated.timer", join(wants, "unrelated.timer"));
  await writeFile(environmentPath, `RENDERER_IMAGE=${runtime}\n`);
  await writeFile(statePath, JSON.stringify(state));
  await writeFile(join(operationRoot, "predecessor-op.json"), "{}");
  for (const [name, path] of Object.entries(paths))
    writeFileSync(path, `predecessor ${name}`);
  const active = new Set([
    timer,
    socket,
    pathUnit,
    service,
    transient,
    collected,
    connection,
    "latex-renderer-output-quota@5-10-994.service",
    "latex-renderer-output-quota.socket",
  ]);
  const vanished = "LoadState=not-found\nTransient=no\n";
  const properties = new Map<string, string | Error>([
    [transient, "LoadState=loaded\nTransient=yes\n"],
    [collected, vanished],
  ]);
  let unitsStart = false;
  const run = vi.fn(
    (
      command: string,
      args: string[],
      options?: Parameters<typeof execFileSync>[2],
    ) => {
      if (command === "/usr/bin/systemctl") {
        if (args[0] === "list-units")
          return [...active]
            .map((unit) => `${unit} loaded active running description\n`)
            .join("");
        if (args[0] === "show") {
          const unit = args.at(-1) ?? "";
          if (unit === reader && args[2] === "StopWhenUnneeded")
            return onDemand ? "yes" : "no";
          expect(args).toEqual([
            "show",
            "--property=LoadState,Transient",
            unit,
          ]);
          const response = properties.get(unit);
          if (response instanceof Error) throw response;
          return response ?? "Transient=no\nLoadState=loaded\n";
        }
        expect(args[0]).toBe("start");
        if (unitsStart) for (const unit of args.slice(1)) active.add(unit);
      } else if (command === "/bin/sh") {
        for (const [name, path] of Object.entries(paths))
          writeFileSync(path, `predecessor ${name}`);
      } else {
        return execFileSync(command, args, options);
      }
    },
  );
  const hostOptions = {
    root,
    run,
    baselineSource: baselineRoot,
    pinnedBaseline: true,
    paths,
    managerRoot,
    environmentPath,
    proxyPath,
    systemdPath,
  };
  const candidateProxy =
    predecessorProxy + "location ^~ /api/v1/environment/ {}\n";
  await writeFile(proxyPath, candidateProxy);
  await expect(capturePredecessorHost(hostOptions)).rejects.toThrow(
    "Baseline ingress differs from its verified template",
  );
  await writeFile(proxyPath, predecessorProxy);
  for (const requiredUnit of [socket, timer]) {
    active.delete(requiredUnit);
    await expect(capturePredecessorHost(hostOptions)).rejects.toThrow(
      `Required baseline units are inactive: ${requiredUnit}`,
    );
    active.add(requiredUnit);
  }
  properties.set(timer, vanished);
  await expect(capturePredecessorHost(hostOptions)).rejects.toThrow(
    `Required baseline units are inactive: ${timer}`,
  );
  properties.delete(timer);
  for (const response of [
    "LoadState=masked\nTransient=no\n",
    "LoadState=error\nTransient=yes\n",
    "LoadState=unknown\nTransient=no\n",
    "Transient=no\n",
    "LoadState=not-found\n",
    "LoadState=loaded\nTransient=invalid\n",
    "LoadState=loaded\nTransient=no\nTransient=yes\n",
    "",
  ]) {
    properties.set(service, response);
    await expect(capturePredecessorHost(hostOptions)).rejects.toThrow(
      `Unexpected systemctl show response for ${service}`,
    );
  }
  properties.set(service, new Error("systemctl show failed"));
  await expect(capturePredecessorHost(hostOptions)).rejects.toThrow(
    "systemctl show failed",
  );
  properties.delete(service);
  await mkdir(join(baselineRoot, "deploy/systemd"));
  await writeFile(
    join(baselineRoot, "deploy/systemd", reader),
    "[Unit]\nStopWhenUnneeded=yes\n",
  );
  active.add(reader);
  await expect(capturePredecessorHost(hostOptions)).rejects.toThrow();
  onDemand = true;
  active.delete(socket);
  await expect(capturePredecessorHost(hostOptions)).rejects.toThrow(
    /backup control socket/,
  );
  active.add(socket);
  run.mockClear();
  const host = await capturePredecessorHost(hostOptions);
  for (const unit of [collected, transient, service]) {
    expect(
      run.mock.calls.filter(
        ([, args]) => args[0] === "show" && args.at(-1) === unit,
      ),
    ).toHaveLength(1);
  }
  expect(host.walReader).toBe(true);
  const quota = "latex-renderer-output-quota.socket";
  expect(host.activeUnits).toEqual([socket, pathUnit, quota, timer, service]);
  const options = { ...hostOptions, host };
  const candidateState = {
    ...state,
    current: { runtimeImageId: candidateRuntime },
  };

  await writeFile(paths.render, "candidate render");
  await expect(verifyPredecessorHost(options)).rejects.toThrow(
    "Host-installed client differs",
  );
  await writeFile(join(unitRoot, timer), "candidate timer");
  await rm(join(wants, timer));
  await writeFile(join(unitRoot, candidateTimer), "candidate-only timer");
  await symlink(`../${candidateTimer}`, join(wants, candidateTimer));
  await expect(verifyPredecessorHost(options)).rejects.toThrow(
    "Installed systemd units, enablement links or journal configuration differ",
  );
  await writeFile(proxyPath, candidateProxy);
  await expect(verifyPredecessorHost(options)).rejects.toThrow(
    "Restored ingress differs",
  );
  await writeFile(statePath, JSON.stringify(candidateState));
  await writeFile(join(operationRoot, "candidate-op.json"), "{}");
  await writeFile(join(managerRoot, "activation-journal.json"), "{}");
  active.clear();
  active.add(service);
  active.add(quota);
  await writeFile(journal, "candidate journal config");
  await writeFile(candidateJournal, "candidate-only journal config");
  const tools = "/opt/latex-renderer/legacy-tools/" + "a".repeat(64);
  await stageLegacyUnitPolicy(async (name: string, template: string) => {
    const path = join(unitRoot, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, template.replaceAll("@TOOLS@", tools), {
      mode: 0o644,
    });
  });
  const { uid } = await lstat(unitRoot);
  const retain = (generation = tools) =>
    retainUnitPolicy(host.systemd, generation, unitRoot, uid);
  await expect(
    retain(tools.replace(/a{64}$/, "b".repeat(64))),
  ).rejects.toThrow();
  const binding = join(
    unitRoot,
    "latex-renderer-image-manager.service.d/zz-host-policy.conf",
  );
  const policy = await readFile(binding, "utf8");
  await writeFile(
    binding,
    policy.replace("wait-image-manager-http", "start-image-manager"),
  );
  await expect(retain()).rejects.toThrow();
  await writeFile(binding, policy);
  await chmod(binding, 0o640);
  await expect(retain()).rejects.toThrow();
  await chmod(binding, 0o644);
  await retain();
  await restorePredecessorHost({
    run,
    baselineRoot,
    host,
    managerRoot,
    proxyPath,
    systemdPath,
  });
  const recoveryUnit = "latex-renderer-authentication-recovery.service";
  const mutationUnit = "latex-renderer-host-mutation.service";
  await expect(readFile(join(unitRoot, mutationUnit), "utf8")).resolves.toMatch(
    /^ExecStart=.*privileged-runtime\.py host-boot provision$/m,
  );
  await expect(
    readFile(join(unitRoot, `${recoveryUnit}.d/30-host-mutation.conf`), "utf8"),
  ).resolves.toContain(`Requires=${mutationUnit}`);
  const node = join(root, "node");
  const hostRuntime = join(root, "host-runtime");
  await writeFile(node, "baseline node");
  const corepack = join(root, "corepack");
  const entry = join(root, "ci-corepack/dist/corepack.js");
  await mkdir(dirname(entry), { recursive: true });
  await writeFile(entry, "baseline corepack");
  await symlink(entry, corepack);
  for (const version of ["1.7.2", "1.7.4"]) {
    const starts: string[][] = [];
    const control = (command: string, args: string[]) => {
      if (command === "/usr/bin/install") return execFileSync(command, args);
      expect(command).toBe("/usr/bin/systemctl");
      if (args[0] === "show") {
        const unit = args.at(-1);
        if (!unit) throw new Error("Missing systemd unit");
        const policy =
          unit === "latex-renderer-updater-recovery.service" ||
          unit === "latex-renderer-update-manager.service";
        const file = policy ? "zz-host-policy.conf" : "30-host-mutation.conf";
        const override = readFileSync(
          unit === mutationUnit
            ? join(unitRoot, unit)
            : join(unitRoot, unit + ".d", file),
          "utf8",
        );
        const argv = /^ExecStart=!?(.+)$/m.exec(override)?.[1];
        return `{ path=/usr/bin/python3 ; argv[]=${argv} ; ignore_errors=no ; }`;
      }
      expect(readFileSync(node, "utf8")).toBe("baseline node");
      expect(statSync(hostRuntime).mode & 0o022).toBe(0);
      expect(readlinkSync(node)).toBe(join(hostRuntime, "bin/node"));
      expect(readlinkSync(corepack)).toBe(
        join(hostRuntime, "corepack/dist/corepack.js"),
      );
      expect(readFileSync(corepack, "utf8")).toBe("baseline corepack");
      if (args[0] === "restart") {
        symlinkSync(
          readlinkSync(join(hostRuntime, "confirmed")),
          join(hostRuntime, "active"),
        );
        writeFileSync(
          join(hostRuntime, "last-result.json"),
          '{"status":"rolled-back"}',
          { flag: "wx" },
        );
      }
      starts.push(args);
    };
    const options = { node, corepack, runtime: hostRuntime };
    await expect(
      startPredecessorRecovery(
        (command: string, args: string[]) => {
          const result = control(command, args);
          if (args.at(-1) === "latex-renderer-host-runtime-refresh.service")
            return String(result).replace(
              "runtime-refresh ;",
              "runtime-refresh --recover ;",
            );
          return result;
        },
        version,
        options,
      ),
    ).rejects.toThrow("Expected the installed recovery command");
    await startPredecessorRecovery(control, version, options);
    expect(starts).toEqual([
      [
        "start",
        "latex-renderer-host-runtime-recovery.service",
        "latex-renderer-updater-recovery.service",
        recoveryUnit,
      ],
      ["start", "latex-renderer-host-runtime-refresh.service"],
      ["restart", "latex-renderer-host-runtime-recovery.service"],
      ["restart", "latex-renderer-host-runtime-refresh.service"],
    ]);
    expect(await readFile(node, "utf8")).toBe("baseline node");
    expect(await readlink(corepack)).toBe(entry);
    await expect(lstat(hostRuntime)).rejects.toMatchObject({ code: "ENOENT" });
  }
  expect(await readFile(binding, "utf8")).toBe(policy);
  expect(policy).toContain("BindReadOnlyPaths=" + tools + ":/usr/local/bin");
  expect(run).toHaveBeenCalledWith("/bin/sh", [
    join(baselineRoot, "deploy/scripts/install-n624-latex.sh"),
  ]);
  expect(await readdir(operationRoot)).toEqual(["predecessor-op.json"]);
  expect(readFileSync(statePath, "utf8")).toBe(JSON.stringify(state));
  expect(await readFile(proxyPath, "utf8")).toBe(predecessorProxy);
  expect(await readFile(join(unitRoot, timer), "utf8")).toBe(
    "predecessor timer",
  );
  await expect(lstat(join(unitRoot, candidateTimer))).rejects.toMatchObject({
    code: "ENOENT",
  });
  expect((await readdir(wants)).sort()).toEqual([timer, "unrelated.timer"]);
  expect(await readlink(join(wants, timer))).toBe(`../${timer}`);
  expect(await readFile(journal, "utf8")).toBe("predecessor journal config");
  expect(await readFile(unrelatedJournal, "utf8")).toBe(
    "unrelated journal config",
  );
  await expect(lstat(candidateJournal)).rejects.toMatchObject({
    code: "ENOENT",
  });
  await writeFile(candidateJournal, "candidate-only journal config");
  await expect(verifyPredecessorHost(options)).rejects.toThrow(
    "journal configuration differ",
  );
  await rm(candidateJournal);
  expect(() => restorePredecessorUnits(host, run)).toThrow(
    `Predecessor units are inactive: ${socket}, ${pathUnit}, ${timer}`,
  );
  unitsStart = true;
  run.mockClear();
  restorePredecessorUnits(host, run);
  expect(
    run.mock.calls
      .map(([, args]) => args)
      .filter(([action]) => action === "start"),
  ).toEqual([
    ["start", socket],
    ["start", pathUnit, timer],
  ]);
  await expect(verifyPredecessorHost(options)).resolves.toBeUndefined();
  active.delete(service);
  await expect(verifyPredecessorHost(options)).rejects.toThrow(
    `Predecessor units are inactive: ${service}`,
  );
  active.add(service);
  active.delete(socket);
  await expect(verifyPredecessorHost(options)).rejects.toThrow(
    `Predecessor units are inactive: ${socket}`,
  );
  active.add(socket);

  // Startup can rewrite renderer.env to match leftover candidate state.
  await writeFile(statePath, JSON.stringify(candidateState));
  await writeFile(environmentPath, `RENDERER_IMAGE=${candidateRuntime}\n`);
  await expect(verifyPredecessorHost(options)).rejects.toThrow(
    "Image Manager startup changed the predecessor Runtime",
  );
});

it("uses the captured pre-update Nginx configuration in the managed rollback row", async () => {
  const source = await readFile("deploy/ci/update-e2e.mjs", "utf8");
  const rollback = /await restorePredecessor\(\{([\s\S]*?)\}\);/.exec(
    source,
  )?.[1];
  expect(rollback).toMatch(/^\s+managedIngress,$/m);
});

it("requires the restored owner's original password to start a session over HTTPS", async () => {
  const root = await mkdtemp(join(tmpdir(), "predecessor-login-"));
  roots.push(root);
  const passwordFile = join(root, "password");
  await writeFile(passwordFile, "original-password\n");
  const options = {
    passwordFile,
    fixture: {
      owner: { id: "owner-id" },
      credential: { login_name: "release-e2e" },
    },
  };
  const session = {
    authenticated: true,
    authMode: "password",
    user: { id: "owner-id", role: "owner" },
  };
  const cookie = "__Host-latex_renderer_session=fixture";
  const attributes = ["Secure", "HttpOnly", "Path=/", "SameSite=Lax"];
  const loggedIn = (suffix = attributes) =>
    Response.json(session, {
      headers: { "Set-Cookie": [cookie, ...suffix].join("; ") },
    });
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(Response.json(session));
  await expect(verifyRestoredOwnerLogin(options, request)).rejects.toThrow(
    "Restored owner password login failed",
  );
  await expect(verifyRestoredOwnerLogin(options, request)).rejects.toThrow(
    "did not issue a unique session cookie",
  );
  for (const missing of attributes) {
    request
      .mockClear()
      .mockResolvedValueOnce(
        loggedIn(attributes.filter((attribute) => attribute !== missing)),
      );
    await expect(verifyRestoredOwnerLogin(options, request)).rejects.toThrow(
      missing,
    );
    expect(request).toHaveBeenCalledTimes(1);
  }
  request
    .mockClear()
    .mockResolvedValueOnce(
      loggedIn(["Secure", "HttpOnly", "Path=/", "SameSite=Strict"]),
    );
  await expect(verifyRestoredOwnerLogin(options, request)).rejects.toThrow(
    "SameSite=Lax",
  );
  request
    .mockClear()
    .mockResolvedValueOnce(
      loggedIn(["Secure", "HttpOnly", "Path=/=other", "SameSite=Lax"]),
    );
  await expect(verifyRestoredOwnerLogin(options, request)).rejects.toThrow(
    "Path=/",
  );
  request
    .mockClear()
    .mockResolvedValueOnce(loggedIn())
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  await expect(verifyRestoredOwnerLogin(options, request)).rejects.toThrow(
    "Restored owner session replay failed",
  );
  request
    .mockClear()
    .mockResolvedValueOnce(loggedIn())
    .mockResolvedValueOnce(
      Response.json({
        ...session,
        user: { ...session.user, id: "other-owner" },
      }),
    );
  await expect(verifyRestoredOwnerLogin(options, request)).rejects.toThrow(
    "Session replay did not authenticate the restored owner",
  );
  request
    .mockClear()
    .mockResolvedValueOnce(loggedIn())
    .mockResolvedValueOnce(Response.json(session));
  await expect(verifyRestoredOwnerLogin(options, request)).resolves.toBe(
    cookie.split(";", 1)[0],
  );
  expect(request).toHaveBeenNthCalledWith(
    1,
    "https://latex-renderer-ci.test/auth/password/login",
    expect.objectContaining({
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://latex-renderer-ci.test",
      },
      redirect: "error",
      body: JSON.stringify({
        loginName: "release-e2e",
        password: "original-password",
      }),
    }),
  );
  expect(request).toHaveBeenLastCalledWith(
    "https://latex-renderer-ci.test/auth/session",
    expect.objectContaining({
      method: "GET",
      headers: { Cookie: cookie },
      redirect: "error",
    }),
  );
});
it("replays the restored owner's session with its CSRF cookie and keeps a rotated session", async () => {
  const root = await mkdtemp(join(tmpdir(), "predecessor-login-csrf-"));
  roots.push(root);
  const passwordFile = join(root, "password");
  await writeFile(passwordFile, "original-password\n");
  const options = {
    passwordFile,
    fixture: {
      owner: { id: "owner-id" },
      credential: { login_name: "release-e2e" },
    },
  };
  const session = {
    authenticated: true,
    authMode: "password",
    user: { id: "owner-id", role: "owner" },
  };
  const headers = new Headers();
  headers.append(
    "Set-Cookie",
    "__Host-latex_renderer_session=first; Secure; HttpOnly; Path=/; SameSite=Lax",
  );
  headers.append(
    "Set-Cookie",
    "__Host-latex_renderer_csrf=token; Secure; Path=/; SameSite=Lax",
  );
  const rotated = new Headers();
  rotated.append(
    "Set-Cookie",
    "__Host-latex_renderer_session=second; Secure; HttpOnly; Path=/; SameSite=Lax",
  );
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(session, { headers }))
    .mockResolvedValueOnce(Response.json(session, { headers: rotated }));
  await expect(verifyRestoredOwnerLogin(options, request)).resolves.toBe(
    "__Host-latex_renderer_session=second",
  );
  expect(request).toHaveBeenLastCalledWith(
    "https://latex-renderer-ci.test/auth/session",
    expect.objectContaining({
      headers: {
        Cookie:
          "__Host-latex_renderer_session=first; __Host-latex_renderer_csrf=token",
      },
    }),
  );
});
it("keeps published generations and reports while excluding renderer work trees (real recovery archive)", async () => {
  const f = await fixture();
  const job = `jobs/job_${"a".repeat(32)}`;
  const inspection = `pdf-inspections/inspect_${"b".repeat(32)}`;
  const probe = `pdf-inspections/probe_${"c".repeat(32)}`;
  for (const directory of [
    `${job}/attempts/1`,
    `${job}/preview-attempts/2`,
    `${job}/outputs/3`,
    `${inspection}/input`,
    `${inspection}/output`,
    `${probe}/output.incoming-abc123`,
  ]) {
    await mkdir(join(f.storage, directory), { recursive: true });
    await writeFile(join(f.storage, directory, "data"), "fixture");
  }
  await writeFile(join(f.storage, inspection, "report.json"), "{}");
  const point = await f.store.create(f);
  const archive = join(f.store.root, "points", point.id, "recovery.tar.age");
  const tar = execFileSync("age", ["-d", "-i", f.identity, archive]);
  const listing = execFileSync("tar", ["-tf", "-"], {
    input: tar,
    encoding: "utf8",
  });
  expect(listing).toContain(`./storage/${job}/outputs/3/data`);
  expect(listing).toContain(`./storage/${inspection}/report.json`);
  expect(listing).not.toMatch(
    /\/(?:attempts|preview-attempts|input|output|output\.incoming-abc123)\//,
  );
});
it("retains the original predecessor ciphertext through the three CI upgrades", async () => {
  const f = await fixture();
  const policy = await configurePredecessorRecovery(f.root);
  const path = join(f.root, "update-recovery.json");
  expect((await lstat(path)).mode & 0o777).toBe(0o600);
  expect(JSON.parse(await readFile(path, "utf8"))).toEqual(policy);
  const store = new RecoveryStore(
    f.store.root,
    recoveryPolicy({ ...policy, minFreeBytes: 0 }),
  );
  const create = async (patch: number) => {
    const point = await store.create({
      ...f,
      release: { ...f.release, version: [1, 7, patch].join(".") },
      now: now + patch,
    });
    await store.collect({ now: now + patch, protectedId: point.id });
    return point;
  };
  const first = await create(2);
  const archive = join(store.root, "points", first.id, "recovery.tar.age");
  const ciphertext = await readFile(archive);
  await create(3);
  await create(4);
  expect(await store.points()).toContainEqual(first);
  expect(await readFile(archive)).toEqual(ciphertext);
});

it("keeps two generations, expires after seven days, and leaves unrelated backups untouched", async () => {
  const f = await fixture();
  await writeFile(join(f.root, "legacy-backup.age"), "keep");
  const first = await f.store.create(f);
  await f.store.create({ ...f, now: now + 1 });
  await f.store.create({ ...f, now: now + 2 });
  await f.store.collect({ now: now + 3 });
  expect((await f.store.points()).map((point) => point.id)).not.toContain(
    first.id,
  );
  expect(await f.store.points()).toHaveLength(2);
  await f.store.collect({ now: now + 8 * 24 * 3600_000 });
  expect(await f.store.points()).toEqual([]);
  expect(await readFile(join(f.root, "legacy-backup.age"), "utf8")).toBe(
    "keep",
  );
});
it("checks capacity cleanup and resumes expired point removal only after recovery clears", async () => {
  const f = await fixture();
  const point = await f.store.create(f);
  const expired = now + 8 * 24 * 3600_000;
  const original = join(f.store.root, "points", point.id, "recovery.tar.age");
  const trash = join(f.store.root, "trash", point.id, "recovery.tar.age");
  const ciphertext = await readFile(original);
  let blocked = true;
  let interruptRemoval = true;
  const store = new RecoveryStore(f.store.root, f.store.policy, async () => {
    if (
      blocked ||
      (interruptRemoval &&
        (await readdir(join(f.store.root, "trash"))).includes(point.id))
    )
      throw new Error("pending setup");
  });
  await expect(store.create({ ...f, now: expired })).rejects.toThrow(
    "pending setup",
  );
  expect(await store.points()).toEqual([point]);
  expect(await readFile(original)).toEqual(ciphertext);
  blocked = false;
  await expect(store.collect({ now: expired })).rejects.toThrow(
    "pending setup",
  );
  expect(await readFile(trash)).toEqual(ciphertext);
  await expect(store.collect({ now: expired })).rejects.toThrow(
    "pending setup",
  );
  expect(await readFile(trash)).toEqual(ciphertext);
  interruptRemoval = false;
  expect(await store.collect({ now: expired })).toEqual([]);
  expect(await readdir(join(store.root, "trash"))).toEqual([]);
});

it("returns only verified GC survivors, including a protected expired point", async () => {
  const f = await fixture();
  const first = await f.store.create(f);
  const second = await f.store.create({ ...f, now: now + 1 });
  expect(
    await f.store.collect({
      now: now + 8 * 24 * 3600_000,
      protectedId: first.id,
    }),
  ).toEqual([first]);
  expect(await readdir(join(f.store.root, "points"))).toEqual([first.id]);
  expect(second.id).not.toBe(first.id);
});

it("hashes each point once per GC and checks again on the next invocation", async () => {
  const f = await fixture();
  const point = await f.store.create(f);
  const inspect = vi.spyOn(f.store, "points");
  expect(await f.store.collect({ now })).toEqual([point]);
  expect(inspect).toHaveBeenCalledTimes(1);
  const archive = join(f.store.root, "points", point.id, "recovery.tar.age");
  const bytes = await readFile(archive);
  bytes[0] = (bytes[0] ?? 0) ^ 1;
  await writeFile(archive, bytes);
  await expect(f.store.collect({ now })).rejects.toThrow(
    "Corrupt recovery archive",
  );
  expect(inspect).toHaveBeenCalledTimes(2);
  expect(await readdir(join(f.store.root, "points"))).toEqual([point.id]);
});

it("resumes an interrupted deletion without requiring completed metadata in trash", async () => {
  const f = await fixture(),
    point = await f.store.create(f);
  const trash = join(f.store.root, "trash", point.id);
  await rename(join(f.store.root, "points", point.id), trash);
  await rm(join(trash, "summary.json"));
  await f.store.collect({ now });
  expect(await readdir(join(f.store.root, "trash"))).toEqual([]);
  expect(await f.store.points()).toEqual([]);
  await expect(f.store.remove(f.storage)).rejects.toThrow(
    "Invalid recovery removal target",
  );
  await expect(f.store.discard("../../storage")).rejects.toThrow(
    "Invalid recovery point ID",
  );
});
it("blocks on working peak, not just tiny finished archive size", async () => {
  const f = await fixture();
  f.store.policy.maxBytes = 100 * 1024 ** 2;
  await expect(f.store.create(f)).rejects.toThrow("RECOVERY_CAPACITY_BLOCKED");
  expect(await readdir(join(f.store.root, "staging"))).toEqual([]);
  expect(await f.store.points()).toEqual([]);
});
it("includes committed WAL pages in admission even when the main DB file is small", async () => {
  const f = await fixture();
  const db = new DatabaseSync(f.database);
  try {
    db.exec(
      "PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE pending(value BLOB); INSERT INTO pending VALUES(zeroblob(4194304));",
    );
    expect((await lstat(f.database)).size).toBeLessThan(1024 * 1024);
    f.store.policy.maxBytes = 200 * 1024 ** 2;
    await expect(f.store.create(f)).rejects.toThrow(
      "RECOVERY_CAPACITY_BLOCKED",
    );
    expect(await f.store.points()).toEqual([]);
  } finally {
    db.close();
  }
});
it("does not publish a point with the wrong decryption key and cleans plaintext staging", async () => {
  const f = await fixture(),
    other = join(f.root, "other-key");
  execFileSync("age-keygen", ["-o", other], { stdio: "pipe" });
  await expect(f.store.create({ ...f, identity: other })).rejects.toThrow();
  expect(await f.store.points()).toEqual([]);
  expect(await readdir(join(f.store.root, "staging"))).toEqual([]);
});
it("drains the authenticated producer through EOF even with delayed tar zero padding", async () => {
  const f = await fixture(),
    commands = join(f.root, "commands");
  await mkdir(commands, { mode: 0o700 });
  // Make the reader/producer race deterministic: real age verifies the archive,
  // then its fixture wrapper delays the last zero-padding record and pipe EOF.
  await writeFile(
    join(commands, "age"),
    `#!/usr/bin/env node
import { spawn } from 'node:child_process';
const child = spawn('/usr/bin/age', process.argv.slice(2), {stdio:['inherit','pipe','inherit']});
child.stdout.pipe(process.stdout, {end:false});
child.on('error', () => process.exit(1));
child.on('close', code => {
  if (code !== 0) process.exit(code ?? 1);
  if (process.argv[2] === '-d') setTimeout(() => process.stdout.write(Buffer.alloc(10240), () => process.exit(0)), 100);
  else process.exit(0);
});
`,
    { mode: 0o700 },
  );
  const priorPath = process.env.PATH;
  process.env.PATH = `${commands}:${priorPath ?? ""}`;
  try {
    await expect(f.store.create(f)).resolves.toMatchObject({
      storageIncluded: true,
    });
    expect(await readdir(join(f.store.root, "staging"))).toEqual([]);
  } finally {
    if (priorPath === undefined) delete process.env.PATH;
    else process.env.PATH = priorPath;
  }
});
it("cleans a private incomplete SQLite destination after ENOSPC", async () => {
  const f = await fixture();
  // Keep the dynamic database receiver while intercepting only VACUUM below.
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const prepare = DatabaseSync.prototype.prepare;
  const spy = vi
    .spyOn(DatabaseSync.prototype, "prepare")
    .mockImplementation(function (this: DatabaseSync, sql: string) {
      const statement = prepare.call(this, sql);
      if (sql === "VACUUM INTO ?")
        vi.spyOn(statement, "run").mockImplementation((path) => {
          if (typeof path !== "string")
            throw new Error("Invalid SQLite destination");
          expect(statSync(path).mode & 0o777).toBe(0o600);
          writeFileSync(path, "incomplete SQLite snapshot");
          throw new Error("ENOSPC");
        });
      return statement;
    });
  try {
    await expect(f.store.create(f)).rejects.toThrow("ENOSPC");
    expect(await f.store.points()).toEqual([]);
    expect(await readdir(join(f.store.root, "staging"))).toEqual([]);
  } finally {
    spy.mockRestore();
  }
});
it("does not collect good backups when another archive is corrupt", async () => {
  const f = await fixture(),
    first = await f.store.create(f),
    second = await f.store.create({ ...f, now: now + 1 });
  const path = join(f.store.root, "points", second.id, "recovery.tar.age");
  const bytes = await readFile(path);
  bytes[0] = (bytes[0] ?? 0) ^ 1;
  await writeFile(path, bytes);
  await expect(
    f.store.collect({ now: now + 8 * 24 * 3600_000 }),
  ).rejects.toThrow("Corrupt recovery archive");
  expect(await readdir(join(f.store.root, "points"))).toContain(first.id);
});
it("rejects storage links and managed cleanup links without following them", async () => {
  const f = await fixture();
  const outside = join(f.root, "outside");
  await mkdir(outside);
  await writeFile(join(outside, "keep"), "keep");
  await symlink(outside, join(f.storage, "escape"));
  await expect(f.store.create(f)).rejects.toThrow("Unsafe entry");
  await symlink(outside, join(f.store.root, "staging/work-abcdef"));
  await expect(f.store.collect()).rejects.toThrow("Unsafe entry");
  expect(await readFile(join(outside, "keep"), "utf8")).toBe("keep");
});
it("validates capacity and retention settings", () => {
  for (const config of [
    { maxBytes: 0 },
    { retainCount: 0 },
    { retainHours: NaN },
    { minFreeBytes: -1 },
    { maxBytes: 2 ** 50 },
  ])
    expect(() => recoveryPolicy(config)).toThrow();
  expect(recoveryPolicy().maxBytes).toBe(4 * 1024 ** 3);
});

it("rejects inherited-name keys and non-object configuration without changing valid defaults", () => {
  for (const config of [
    null,
    [],
    "",
    3,
    true,
    JSON.parse('{"constructor":1}') as unknown,
    JSON.parse('{"__proto__":1}') as unknown,
    { toString: 1 },
    { hasOwnProperty: 1 },
    { unexpected: 1 },
    { [Symbol("maxBytes")]: 1 },
    Object.create({ maxBytes: 10 }) as unknown,
  ])
    expect(() => recoveryPolicy(config)).toThrow();
  expect(recoveryPolicy({ minFreeBytes: 0, retainCount: 3 })).toMatchObject({
    minFreeBytes: 0,
    retainCount: 3,
    maxBytes: 4 * 1024 ** 3,
  });
  expect(recoveryPolicy(Object.create(null) as unknown)).toEqual(
    recoveryPolicy(),
  );
});

it("records application migration18 separately from SQLite user_version0 in summary and encrypted manifest", async () => {
  const f = await fixture();
  const db = new DatabaseSync(f.database);
  db.exec(
    "PRAGMA user_version=0; CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,applied_at TEXT NOT NULL); INSERT INTO schema_migrations VALUES(1,'fixture'),(17,'fixture'),(18,'fixture');",
  );
  db.close();
  const original = await readFile(f.database);
  const point = await f.store.create(f);
  expect(point).toMatchObject({
    format: 1,
    schema: 0,
    sqliteUserVersion: 0,
    applicationSchemaVersion: 18,
  });
  const tar = execFileSync("age", [
    "-d",
    "-i",
    f.identity,
    join(f.store.root, "points", point.id, "recovery.tar.age"),
  ]);
  const manifest: unknown = JSON.parse(
    execFileSync("tar", ["-xOf", "-", "./manifest.json"], {
      input: tar,
      encoding: "utf8",
    }),
  );
  expect(manifest).toMatchObject({
    schema: 0,
    sqliteUserVersion: 0,
    applicationSchemaVersion: 18,
  });
  expect(await readFile(f.database)).toEqual(original);
  expect((await f.store.points())[0]).toEqual(point);
});

it("does not mistake an absent migration history for SQLite's user_version", async () => {
  const f = await fixture();
  expect(await f.store.create(f)).toMatchObject({
    schema: 17,
    sqliteUserVersion: 17,
    applicationSchemaVersion: null,
  });
});

it("reads historical format1 metadata without rewriting its summary or encrypted archive", async () => {
  const f = await fixture();
  const point = await f.store.create(f);
  const summaryPath = join(f.store.root, "points", point.id, "summary.json");
  const archivePath = join(
    f.store.root,
    "points",
    point.id,
    "recovery.tar.age",
  );
  delete point.sqliteUserVersion;
  delete point.applicationSchemaVersion;
  await writeFile(summaryPath, JSON.stringify(point), { mode: 0o600 });
  const before = await Promise.all([
    readFile(summaryPath),
    readFile(archivePath),
  ]);
  expect(await f.store.points()).toEqual([point]);
  expect(
    await Promise.all([readFile(summaryPath), readFile(archivePath)]),
  ).toEqual(before);
});

it.each([
  "CREATE TABLE schema_migrations(version); INSERT INTO schema_migrations VALUES('invalid');",
  "CREATE TABLE schema_migrations(version); INSERT INTO schema_migrations VALUES(-1);",
  "CREATE TABLE schema_migrations(version); INSERT INTO schema_migrations VALUES(NULL);",
  "CREATE TABLE schema_migrations(version); INSERT INTO schema_migrations VALUES(9007199254740992);",
  "CREATE VIEW schema_migrations AS SELECT 18 AS version;",
])(
  "fails closed on malformed application migration history: %s",
  async (sql) => {
    const f = await fixture();
    const db = new DatabaseSync(f.database);
    db.exec(sql);
    db.close();
    await expect(f.store.create(f)).rejects.toThrow(
      "Invalid recovery application migration history",
    );
    expect(await f.store.points()).toEqual([]);
    expect(await readdir(join(f.store.root, "staging"))).toEqual([]);
  },
);

it("rejects a CHECK-corrupt private recovery copy without altering the source", async () => {
  const f = await fixture();
  const db = new DatabaseSync(f.database);
  db.exec(
    "CREATE TABLE checked(value INTEGER CHECK(value>0)); PRAGMA ignore_check_constraints=ON; INSERT INTO checked VALUES(-1);",
  );
  db.close();
  const before = await readFile(f.database);
  await expect(f.store.create(f)).rejects.toThrow(
    "Recovery database verification failed",
  );
  expect(await f.store.points()).toEqual([]);
  expect(await readdir(join(f.store.root, "staging"))).toEqual([]);
  expect(await readFile(f.database)).toEqual(before);
});

it("does not collect old points when explicit version metadata is corrupt", async () => {
  const f = await fixture();
  const point = await f.store.create(f);
  const path = join(f.store.root, "points", point.id, "summary.json");
  for (const fields of [
    { sqliteUserVersion: 1 },
    { applicationSchemaVersion: -1 },
    { applicationSchemaVersion: "18" },
    { applicationSchemaVersion: 1.5 },
  ]) {
    await writeFile(path, JSON.stringify({ ...point, ...fields }), {
      mode: 0o600,
    });
    await expect(
      f.store.collect({ now: now + 8 * 24 * 3600_000 }),
    ).rejects.toThrow("Corrupt recovery database version metadata");
    expect(await readdir(join(f.store.root, "points"))).toEqual([point.id]);
  }
});

async function quiescedFixture() {
  const f = await fixture();
  const enabled = new Set([
    "latex-renderer-api.service",
    "latex-renderer-worker.service",
    "latex-renderer-web.service",
    "latex-renderer-cleanup.timer",
  ]);
  const original = [...enabled],
    calls: string[][] = [];
  const owner = (pid = 123) =>
    Promise.resolve({
      pid,
      start: "123",
      boot: "fixture-boot",
    });
  const run = (...args: string[]) => {
    calls.push(args);
    if (!args[1]) throw new Error("Missing unit");
    if (args[0] === "stop") enabled.delete(args[1]);
    else enabled.add(args[1]);
  };
  const create = vi.fn(async () => {
    expect(enabled.size).toBe(0);
    return f.store.create(f);
  });
  return {
    ...f,
    enabled,
    original,
    calls,
    options: {
      store: f.store,
      create,
      inspect: (unit: string) => enabled.has(unit),
      run,
      owner,
    },
  };
}
it("creates a recovery point while the verifier waits for the updater lock", async () => {
  const f = await quiescedFixture();
  const verify = "latex-renderer-backup-verify.service";
  const action = vi.fn(() => Promise.resolve());
  await withQuiescedRecovery(
    {
      ...f.options,
      inspect: (name: string) => name === verify || f.options.inspect(name),
    },
    action,
  );
  expect(f.options.create).toHaveBeenCalledBefore(action);
  expect(action).toHaveBeenCalledOnce();
  expect(f.calls.flat()).not.toContain(verify);
  expect([...f.enabled].sort()).toEqual(f.original.sort());
});
it("explains how to end the wait of a scheduled backup", async () => {
  const f = await quiescedFixture();
  const action = vi.fn();
  f.enabled.add("latex-renderer-backup.service");
  await expect(withQuiescedRecovery(f.options, action)).rejects.toThrow(
    /^Recovery waits for active backup\/cleanup\/export to finish\. .*`n624-latex admin backup create`/,
  );
  f.enabled.delete("latex-renderer-backup.service");
  f.enabled.add("latex-renderer-audit-export.service");
  await expect(withQuiescedRecovery(f.options, action)).rejects.toThrow(
    /^Recovery waits for active backup\/cleanup\/export to finish$/,
  );
  expect(action).not.toHaveBeenCalled();
});
it.each([
  { state: "inactive", file: "enabled", held: true },
  { state: "inactive", file: "disabled", held: false },
  { state: "active", file: "enabled", held: false },
  { state: "failed", file: "enabled", held: false },
  { state: "activating", file: "enabled", held: false },
])(
  "holds an agent with state=$state file=$file: $held",
  async ({ state, file, held }) => {
    const root = await mkdtemp(join(tmpdir(), "update-recovery-"));
    roots.push(root);
    const directory = join(root, "agent.service.d");
    const run = vi.fn((verb: string) =>
      verb === "show" ? `ActiveState=${state}\nUnitFileState=${file}\n` : "",
    );
    const release = await holdStoppedAgent(run, directory);
    expect(release !== undefined).toBe(held);
    if (!release) {
      expect(run).toHaveBeenCalledOnce();
      return;
    }
    const path = join(directory, "90-recovery.conf");
    expect(await readFile(path, "utf8")).toBe(
      `[Unit]\nConditionPathExists=!/proc/${process.pid}\n`,
    );
    await release();
    await expect(lstat(path)).rejects.toMatchObject({ code: "ENOENT" });
    expect(
      run.mock.calls.filter(([verb]) => verb === "daemon-reload"),
    ).toHaveLength(2);
  },
);
it.each([true, false])(
  "holds the agent from before the stop until after the restore, with its socket active: %s",
  async (listening) => {
    const f = await quiescedFixture();
    const remote = "latex-renderer-remote-mcp.service";
    if (listening) f.enabled.add(remote);
    const holdAgent = vi.fn(() => {
      expect(f.calls).toEqual([]);
      return Promise.resolve(() => {
        expect(f.calls.at(-1)?.[0]).toBe("start");
        expect(f.enabled.has(remote)).toBe(true);
        f.calls.push(["released"]);
        return Promise.resolve();
      });
    });
    await expect(
      withQuiescedRecovery({ ...f.options, holdAgent }, () => {
        expect(f.calls).not.toContainEqual(["released"]);
        return Promise.reject(new Error("Deployment fixture failed"));
      }),
    ).rejects.toThrow("Deployment fixture failed");
    expect(holdAgent).toHaveBeenCalledTimes(listening ? 1 : 0);
    expect(f.calls.some(([verb]) => verb === "released")).toBe(listening);
  },
);
it("finds the custom-TLS listener in the live v1.7.2 snapshot journal", async () => {
  const f = await quiescedFixture();
  const ingress = "latex-renderer-ingress.service";
  f.enabled.add(ingress);
  const readJournal = async (): Promise<unknown> =>
    JSON.parse(await readFile(join(f.store.root, "operation.json"), "utf8"));
  await withQuiescedRecovery(f.options, async () => {
    expect(f.enabled.has(ingress)).toBe(false);
    await expect(
      wasIngressActiveBeforeSnapshot({ readJournal, owner: f.options.owner }),
    ).resolves.toBe(true);
    const staleOwner = async (pid: number) => ({
      ...(await f.options.owner(pid)),
      start: "124",
    });
    await expect(
      wasIngressActiveBeforeSnapshot({ readJournal, owner: staleOwner }),
    ).resolves.toBe(false);
  });
  await expect(wasIngressActiveBeforeSnapshot({ readJournal })).resolves.toBe(
    false,
  );
});
it("reclaims an abandoned ZIP workspace before snapshotting an update and restores the original units", async () => {
  const f = await quiescedFixture();
  const workspace = join(f.storage, ".zip-intake", "0", "work");
  const reservation = join(workspace, "..", "reservation.json");
  await mkdir(workspace, { recursive: true });
  await writeFile(join(workspace, "abandoned.zip"), "Staged ZIP");
  await writeFile(reservation, "{}");
  const releasePath = cwd();
  const runReclaimer = vi.fn(
    (
      command: string,
      args: readonly string[],
      options: ExecFileSyncOptions,
    ) => {
      expect(f.enabled.size).toBe(0);
      expect(f.options.create).not.toHaveBeenCalled();
      expect(command).toBe("/usr/sbin/runuser");
      expect(args).toEqual([
        "-u",
        "latex-renderer",
        "--",
        process.execPath,
        join(releasePath, "deploy/scripts/reclaim-zip-intake.mjs"),
      ]);
      expect(options.env).toEqual({ STORAGE_ROOT: f.storage });
      execFileSync(execPath, args.slice(4), {
        ...options,
        env: { ...process.env, ...options.env },
      });
    },
  );
  const create = async () => {
    await expect(lstat(workspace)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(lstat(reservation)).rejects.toMatchObject({ code: "ENOENT" });
    return f.options.create();
  };
  await withQuiescedRecovery(
    {
      ...f.options,
      create,
      zipIntake: { releasePath, storage: f.storage, run: runReclaimer },
    },
    async () => {
      expect(runReclaimer).toHaveBeenCalledOnce();
      expect(f.enabled.size).toBe(0);
      await expect(
        readFile(join(f.storage, "jobs/result/output.pdf"), "utf8"),
      ).resolves.toBe("PDF fixture");
    },
  );
  expect([...f.enabled].sort()).toEqual(f.original.sort());
  expect(f.calls).toContainEqual(["stop", "latex-renderer-web.service"]);
  expect(f.calls).toContainEqual(["start", "latex-renderer-web.service"]);
  expect(f.calls).not.toContainEqual([
    "start",
    "latex-renderer-admin-web.service",
  ]);
  expect(await readdir(f.store.root)).not.toContain("operation.json");
});
it("cancels the cleanup delay before recovery and keeps follow-ups stopped through deployment", async () => {
  const f = await quiescedFixture();
  const hourly = "latex-renderer-cleanup.timer";
  const followUp = "latex-renderer-cleanup-follow-up.timer";
  const cleanup = "latex-renderer-cleanup.service";
  const [service, timer] = await Promise.all([
    readFile(`deploy/systemd/${cleanup}`, "utf8"),
    readFile(`deploy/systemd/${followUp}`, "utf8"),
  ]);
  expect(service).not.toMatch(/^Restart(=|ForceExitStatus=)/m);
  expect(timer.split("\n")).toEqual(
    expect.arrayContaining([
      `Requisite=${hourly}`,
      `After=${hourly}`,
      `PartOf=${hourly}`,
      `Unit=${cleanup}`,
      "OnActiveSec=1min",
    ]),
  );
  const hook = service.match(/^ExecStopPost=-!:\/bin\/sh -c '(.+)'$/m)?.[1];
  expect(hook).toContain("/usr/bin/systemctl");
  const command = (hook ?? "").replace(
    "/usr/bin/systemctl",
    "/usr/bin/printf '%s\\n'",
  );

  // Execute the service's exit-status hook against a stand-in for systemctl.
  // Model the timer's Requisite and PartOf dependencies in the recovery fixture.
  const armFollowUp = (status: string) => {
    const output = execFileSync("/bin/sh", ["-c", command], {
      env: { ...process.env, EXIT_CODE: "exited", EXIT_STATUS: status },
      encoding: "utf8",
    });
    if (!output) return false;
    expect(output.trim().split("\n")).toEqual([
      "--no-block",
      "--job-mode=fail",
      "restart",
      followUp,
    ]);
    if (!f.enabled.has(hourly)) return false;
    f.enabled.add(followUp);
    return true;
  };
  const run = (...args: string[]) => {
    f.options.run(...args);
    if (args[0] === "stop" && args[1] === hourly) f.enabled.delete(followUp);
  };
  const elapseDelay = () => {
    if (f.enabled.delete(followUp)) f.enabled.add(cleanup);
  };

  expect(armFollowUp("0")).toBe(false);
  expect(armFollowUp("75")).toBe(true);
  expect(f.enabled.has(cleanup)).toBe(false);
  await withQuiescedRecovery({ ...f.options, run }, () => {
    expect(armFollowUp("75")).toBe(false);
    elapseDelay();
    expect(f.enabled.has(cleanup)).toBe(false);
    expect(f.enabled.has(followUp)).toBe(false);
    return Promise.resolve();
  });
  expect(f.enabled.has(hourly)).toBe(true);
  expect(f.enabled.has(followUp)).toBe(false);
  expect(armFollowUp("75")).toBe(true);
});
it("rejects non-normal maintenance before stopping writers or protecting a recovery point", async () => {
  const f = await quiescedFixture();
  const database = new DatabaseSync(f.database);
  database.exec(
    "CREATE TABLE system_settings(key TEXT PRIMARY KEY,value_json TEXT); INSERT INTO system_settings VALUES ('maintenance_mode','\"reject-new-jobs\"');",
  );
  database.close();
  const action = vi.fn(() => Promise.resolve());
  const options = {
    ...f.options,
    preflight: () => assertNormalMaintenanceForDeployment(f.database),
  };
  await expect(withQuiescedRecovery(options, action)).rejects.toThrow(
    "requires normal maintenance mode",
  );
  expect(action).not.toHaveBeenCalled();
  expect(f.options.create).not.toHaveBeenCalled();
  expect(f.calls).toEqual([]);
  expect([...f.enabled].sort()).toEqual(f.original.sort());
  expect(await readdir(f.store.root)).not.toContain("operation.json");
  expect(await f.store.points()).toEqual([]);

  const ready = new DatabaseSync(f.database);
  ready
    .prepare("UPDATE system_settings SET value_json=? WHERE key=?")
    .run('"normal"', "maintenance_mode");
  ready.close();
  await withQuiescedRecovery(options, action);
  expect(action).toHaveBeenCalledOnce();
  expect(await readdir(f.store.root)).not.toContain("operation.json");
});
it("restores services without deploying when point creation fails", async () => {
  const f = await quiescedFixture(),
    action = vi.fn();
  f.options.create.mockRejectedValueOnce(new Error("ENOSPC"));
  await expect(withQuiescedRecovery(f.options, action)).rejects.toThrow(
    "ENOSPC",
  );
  expect(action).not.toHaveBeenCalled();
  expect([...f.enabled].sort()).toEqual(f.original.sort());
});
it("retains the recovery journal after failed deployment and blocks an unsafe retry", async () => {
  const f = await quiescedFixture();
  await expect(
    withQuiescedRecovery(f.options, () =>
      Promise.reject(new Error("deployment failed")),
    ),
  ).rejects.toThrow("RECOVERY_REVIEW_REQUIRED");
  const journal = JSON.parse(
    await readFile(join(f.store.root, "operation.json"), "utf8"),
  ) as { pointId: string };
  expect(journal.pointId).toMatch(/^rp-/);
  await expect(
    withQuiescedRecovery(
      {
        ...f.options,
        owner: (pid = 999) =>
          Promise.resolve({
            pid,
            start: "124",
            boot: "new-boot",
          }),
      },
      async () => {},
    ),
  ).rejects.toThrow("RECOVERY_REVIEW_REQUIRED");
});

it("does not report a completed deployment as failed solely because post-update GC fails", async () => {
  const f = await quiescedFixture();
  const warning = vi.spyOn(console, "error").mockImplementation(() => {});
  await withQuiescedRecovery(f.options, () => {
    vi.spyOn(f.store, "collect").mockRejectedValue(new Error("GC failed"));
    return Promise.resolve();
  });
  expect(warning).toHaveBeenCalledWith(
    expect.stringContaining("Recovery GC failed"),
  );
  expect(await readdir(f.store.root)).not.toContain("operation.json");
  warning.mockRestore();
});
it("never guesses a live owner or corrupt journal is safe to discard", async () => {
  const f = await quiescedFixture();
  await f.store.initialize();
  await f.store.atomic("operation.json", {
    format: 1,
    owner: await f.options.owner(),
    units: [],
    pointId: null,
  });
  await expect(withQuiescedRecovery(f.options, async () => {})).rejects.toThrow(
    "RECOVERY_BUSY",
  );
  await f.store.atomic("operation.json", { bad: true });
  await expect(withQuiescedRecovery(f.options, async () => {})).rejects.toThrow(
    "Corrupt recovery",
  );
});

it("rejects a foreign-key-broken database before publishing any point", async () => {
  const f = await fixture();
  const db = new DatabaseSync(f.database);
  db.exec(
    "PRAGMA foreign_keys=OFF; CREATE TABLE child(owner REFERENCES owner(id)); INSERT INTO child VALUES('missing');",
  );
  db.close();
  await expect(f.store.create(f)).rejects.toThrow("database verification");
  expect(await f.store.points()).toEqual([]);
  expect(await readdir(join(f.store.root, "staging"))).toEqual([]);
});

it("collects abandoned private staging but preserves a protected expired point", async () => {
  const f = await fixture(),
    point = await f.store.create(f);
  const abandoned = join(f.store.root, "staging/work-abcdef");
  await mkdir(abandoned, { mode: 0o700 });
  await writeFile(join(abandoned, "plaintext"), "discard interrupted staging", {
    mode: 0o600,
  });
  await f.store.collect({
    protectedId: point.id,
    now: now + 8 * 24 * 3600_000,
  });
  expect(await readdir(join(f.store.root, "staging"))).toEqual([]);
  expect(await f.store.points()).toHaveLength(1);
});

it("attempts all unit restorations and retains the journal when a restoration fails", async () => {
  const f = await quiescedFixture();
  const run = (...args: string[]) => {
    if (args[0] === "start" && args[1] === "latex-renderer-api.service")
      throw new Error("start failed");
    f.options.run(...args);
  };
  await expect(
    withQuiescedRecovery({ ...f.options, run }, () => Promise.resolve()),
  ).rejects.toThrow("could not restore units");
  expect(f.enabled.has("latex-renderer-worker.service")).toBe(true);
  expect(f.enabled.has("latex-renderer-cleanup.timer")).toBe(true);
  expect(await readdir(f.store.root)).toContain("operation.json");
});
