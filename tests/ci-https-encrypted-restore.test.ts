import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  readPredecessorFixture,
  readRecoveryDatabase,
  verifyUpdateRecoveryPoint,
} from "../deploy/ci/predecessor-recovery.mjs";
import { standaloneSmokeArgs } from "../deploy/ci/standalone-fixture.mjs";
import { rehearseEncryptedRestore } from "../deploy/ci/test-hosts/https-encrypted-restore.mjs";
import {
  recoveryPolicy,
  RecoveryStore,
} from "../deploy/scripts/update-recovery.mjs";

const { guest, host, pending, login } = vi.hoisted(() => ({
  guest: vi.fn(),
  host: vi.fn(),
  pending: vi.fn(),
  login: vi.fn(),
}));
vi.mock("../deploy/ci/test-hosts/https-predecessor-guest.mjs", () => ({
  checkPredecessorHost: guest,
}));
vi.mock("../deploy/scripts/restore-host.mjs", () => ({
  restoreHost: host,
  restorePending: pending,
  requireUpdateIdle: vi.fn(),
}));
vi.mock("../deploy/ci/predecessor-recovery.mjs", async (original) => ({
  ...(await original<typeof import("../deploy/ci/predecessor-recovery.mjs")>()),
  verifiedOwnerSession: login,
}));

const previous = { version: "A", commit: "a".repeat(40) };
const digest = "sha256:" + "d".repeat(64);
const earlier = { version: "historical", commit: "c".repeat(40) };
const units = [
  "latex-renderer-api.socket",
  "latex-renderer-api.service",
  "latex-renderer-worker.service",
];
const data = "private sentinel";

function insertJob(database: string, id: string) {
  using db = new DatabaseSync(database);
  db.prepare(
    "INSERT INTO service_accounts VALUES (?, 'production-smoke', 'disabled')",
  ).run(id);
  db.prepare("INSERT INTO api_keys VALUES (?, ?, 'revoked')").run(id, id);
  db.prepare(
    `INSERT INTO jobs VALUES (?, 'owner', 'source', 'created', ?, ?, 'succeeded', 'deleting')`,
  ).run(id, id, id);
}

// Real format-1 ciphertext, SQLite and file moves. Only the guest boundary,
// system services, installed smoke client and HTTPS login are substitutes.
async function setup() {
  vi.resetAllMocks();
  guest.mockResolvedValue("amd64");
  const root = await mkdtemp(join(tmpdir(), "a-point-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const live = join(root, "data");
  const database = join(live, "renderer.sqlite3");
  const storage = join(live, "storage");
  const file = join(storage, "jobs/result.pdf");
  await mkdir(join(storage, "jobs"), { recursive: true });
  await mkdir(join(storage, "empty"));
  await writeFile(file, "archived");
  await writeFile(join(storage, "update-e2e-sentinel"), data);
  {
    using db = new DatabaseSync(database);
    db.exec(`
      PRAGMA user_version=17;
      CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY);
      INSERT INTO schema_migrations VALUES (1);
      CREATE TABLE users(id PRIMARY KEY, display_name, role, status);
      INSERT INTO users VALUES ('owner','Name','owner','active');
      CREATE TABLE local_credentials(user_id PRIMARY KEY, login_name, password_hash);
      INSERT INTO local_credentials VALUES ('owner','login','private');
      CREATE TABLE service_accounts(id PRIMARY KEY, purpose, status);
      CREATE TABLE api_keys(id PRIMARY KEY, service_account_id, revoked_at);
      CREATE TABLE jobs(id PRIMARY KEY, user_id, source_sha256, created_at,
        service_account_id, api_key_id, render_status, status);
    `);
  }
  insertJob(database, "seed");
  const fixture = readPredecessorFixture(1, database);
  const identity = join(root, "key");
  const recipient = join(root, "recipient");
  execFileSync("age-keygen", ["-o", identity], { stdio: "pipe" });
  await writeFile(recipient, execFileSync("age-keygen", ["-y", identity]));
  const recovery = new RecoveryStore(
    join(root, "recovery"),
    recoveryPolicy({ minFreeBytes: 0 }),
  );
  const inputs = { database, storage, identity, recipient };
  const now = Date.now();
  const old = await recovery.create({ ...inputs, now, release: earlier });
  insertJob(database, "at-A");
  const point = await recovery.create({
    ...inputs,
    now: now + 1,
    release: previous,
  });
  const retained = { id: point.id, sha256: point.archive.sha256 };
  const options = {
    root,
    recovery,
    identity,
    data,
    retained,
    release: previous,
    databaseBefore: readRecoveryDatabase(database, "seed"),
    run: execFileSync,
  };
  const { recovered } = await verifyUpdateRecoveryPoint(options);
  const calls: string[] = [];
  const resume = vi.fn((original: string[]) => {
    expect(original).toEqual(units);
    calls.push("resume");
  });
  const prepare = vi.fn(async (_db: string, dir: string) => {
    expect(await readdir(dir)).toContain("empty");
  });
  const stopped = vi.fn();
  host.mockReturnValue({
    data: live,
    available: vi.fn(),
    active: () => units,
    assertStopped: stopped,
    prepare,
    resume,
  });
  const run = vi.fn((command: string, args: string[]) => {
    if (command === "/usr/bin/systemctl") {
      expect(args).toEqual(["stop", ...units]);
      calls.push("stop");
    } else if (command === "/usr/local/bin/node") {
      expect(args[1]).toBe("ready");
      calls.push("ready");
    } else {
      expect(command).toBe("/usr/bin/env");
      expect(args).toEqual(standaloneSmokeArgs);
      const job = calls.length ? "fresh" : "discarded";
      insertJob(database, job);
      if (job === "discarded") writeFileSync(file, "after");
      calls.push(job);
    }
  });
  const owner = {
    session: "session=opaque",
    csrf: "__Host-latex_renderer_csrf=token",
    csrfToken: "token",
  };
  login.mockImplementation(() => {
    expect(readFileSync(file, "utf8")).toBe("archived");
    expect(readFileSync(join(storage, "update-e2e-sentinel"), "utf8")).toBe(
      data,
    );
    expect(existsSync(join(storage, "ci-after-a-point"))).toBe(false);
    calls.push("login");
    return owner;
  });
  const logout = vi.fn<typeof fetch>().mockImplementation((url, init) => {
    expect(url).toBe("https://latex-renderer-ci.test/auth/logout");
    expect(init).toMatchObject({
      method: "POST",
      redirect: "error",
      headers: {
        Cookie: owner.session + "; " + owner.csrf,
        "X-CSRF-Token": owner.csrfToken,
      },
    });
    calls.push("logout");
    return Promise.resolve(new Response(null, { status: 204 }));
  });
  vi.stubGlobal("fetch", logout);
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const recheck = vi.fn(async () => {
    expect(await recovery.points()).toEqual([point, old]);
  });
  const context = {
    root,
    target: {},
    fixture,
    data,
    run,
    maintenance: { paused: () => true },
    httpsBuilds: { previous: { ...previous, digest } },
  };
  const request = { recovered, point, schema: 1, recheck };
  const restore = () => rehearseEncryptedRestore(context, request);
  const clean = async () => {
    expect(
      (await readdir(root)).filter((name) => name.startsWith("ci-a-restore-")),
    ).toEqual([]);
  };
  return {
    restore,
    clean,
    request,
    options,
    old,
    calls,
    database,
    prepare,
    resume,
    stopped,
    run,
    logout,
  };
}

it("restores only A's encrypted point and proves a distinct render after owner authentication", async () => {
  const f = await setup();
  expect(await f.restore()).toEqual({
    architecture: "amd64",
    ...previous,
    digest,
    recovery: f.request.point.id,
    ciphertext: f.request.point.archive.sha256,
    sqliteUserVersion: 17,
    schema: 1,
    storageFiles: 2,
    database: true,
    ownerLogin: true,
    logout: true,
    freshRender: true,
    prerequisitesOnly: true,
    published: false,
    qualified: false,
  });
  expect(f.calls).toEqual([
    "discarded",
    "stop",
    "resume",
    "ready",
    "login",
    "logout",
    "fresh",
  ]);
  expect(login).toHaveBeenCalledOnce();
  using db = new DatabaseSync(f.database, { readOnly: true });
  expect(
    db
      .prepare("SELECT id FROM jobs ORDER BY id")
      .all()
      .map(({ id }) => id),
  ).toEqual(["at-A", "fresh", "seed"]);
  await f.clean();
});

it("refuses a historical point even at the same schema, changed ciphertext and an unsealed guest", async () => {
  const f = await setup();
  await expect(
    verifyUpdateRecoveryPoint({
      ...f.options,
      retained: { id: f.old.id, sha256: f.old.archive.sha256 },
    }),
  ).rejects.toThrow(/complete baseline/);
  const { point } = f.request;
  await expect(
    verifyUpdateRecoveryPoint({
      ...f.options,
      retained: { id: point.id, sha256: f.old.archive.sha256 },
    }),
  ).rejects.toThrow(/ciphertext changed/);
  guest.mockRejectedValueOnce(new Error("guest"));
  await expect(f.restore()).rejects.toThrow("guest");
  pending.mockResolvedValueOnce(true);
  await expect(f.restore()).rejects.toThrow();
  f.request.point = f.old;
  await expect(f.restore()).rejects.toThrow();
  const archive = join(
    f.options.recovery.root,
    "points",
    point.id,
    "recovery.tar.age",
  );
  const bytes = readFileSync(archive);
  bytes[0] = 0;
  await writeFile(archive, bytes);
  await expect(verifyUpdateRecoveryPoint(f.options)).rejects.toThrow(
    /Corrupt recovery archive/,
  );
  expect(f.run).not.toHaveBeenCalled();
  expect(login).not.toHaveBeenCalled();
});

it("checks the installed bytes before restart and undoes a failed switch", async () => {
  const f = await setup();
  const storage = join(f.options.root, "data/storage");
  const file = join(storage, "jobs/result.pdf");
  f.stopped.mockImplementation(() => {
    if (readFileSync(file, "utf8") === "archived")
      writeFileSync(file, "corrupt");
  });
  await expect(f.restore()).rejects.toThrow();
  expect(readFileSync(file, "utf8")).toBe("after");
  expect(readFileSync(join(storage, "update-e2e-sentinel"), "utf8")).toBe(data);
  expect(existsSync(join(storage, "ci-after-a-point"))).toBe(false);
  expect(f.calls).toEqual(["discarded", "stop", "resume"]);
  await f.clean();
});

it.each([
  "busy",
  "file",
  "database",
  "retention",
  "resume",
  "login",
  "logout",
  "no render",
  "key",
])("rejects %s failure and cleans private staging", async (fault) => {
  const f = await setup();
  if (fault === "busy")
    f.stopped.mockImplementationOnce(() => {
      throw new Error("writer");
    });
  if (fault === "file" || fault === "database")
    f.prepare.mockImplementationOnce((db, dir) =>
      writeFile(
        fault === "file" ? join(dir, "jobs/result.pdf") : db,
        "changed",
      ),
    );
  if (fault === "retention")
    f.request.recheck
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("point changed"));
  if (fault === "resume")
    f.resume.mockImplementationOnce(() => {
      throw new Error("restart");
    });
  if (fault === "login") login.mockRejectedValueOnce(new Error("owner"));
  if (fault === "logout")
    f.logout.mockResolvedValueOnce(new Response(null, { status: 403 }));
  if (fault === "no render" || fault === "key")
    f.logout.mockImplementationOnce(() => {
      f.run.mockImplementationOnce(() => {
        if (fault === "key") {
          insertJob(f.database, "unrevoked");
          using db = new DatabaseSync(f.database);
          db.exec("UPDATE api_keys SET revoked_at=NULL WHERE id='unrevoked'");
        }
      });
      return Promise.resolve(new Response(null, { status: 204 }));
    });
  await expect(f.restore()).rejects.toThrow();
  expect(f.resume).toHaveBeenCalledOnce();
  expect(login).toHaveBeenCalledTimes(
    ["login", "logout", "no render", "key"].includes(fault) ? 1 : 0,
  );
  await f.clean();
});
