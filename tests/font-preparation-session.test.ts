import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "node:util";
import { expect, it, onTestFinished, vi } from "vitest";
import { RendererDatabase } from "@latex-renderer/database";
import { sha256Hex } from "@latex-renderer/shared";
import {
  bindPreparationSession,
  requirePreparationSession,
} from "../packages/database/src/font-preparation-session.js";
import { defined } from "./helpers/assert-defined.js";

const token = "fixture-browser-secret";
const csrf = "fixture-csrf-secret";
const hash = sha256Hex(token);
const start = Date.parse("2031-01-02T03:04:05.000Z");
const iso = (offset = 0) => new Date(start + offset).toISOString();
const denied = "Font inspection unavailable";

function read(db: RendererDatabase, id: string) {
  const row = db.raw
    .prepare(
      "SELECT binding,expires_at FROM fixture_dispatch WHERE request_id=?",
    )
    .get(id);
  if (typeof row?.binding === "string" && typeof row.expires_at === "number")
    return { binding: row.binding, expiresAt: row.expires_at };
  return undefined;
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "preparation-session-"));
  const path = join(root, "db");
  const api = new RendererDatabase(path);
  api.migrate();
  const worker = new RendererDatabase(path);
  onTestFinished(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    worker.close();
    api.close();
    rmSync(root, { recursive: true, force: true });
  });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(start);
  worker.raw.exec("PRAGMA busy_timeout=0");
  api.raw.exec(`
    CREATE TABLE fixture_dispatch(request_id TEXT PRIMARY KEY, binding TEXT, expires_at INTEGER);
    CREATE TABLE fixture_commits(request_id TEXT PRIMARY KEY);
  `);
  for (const id of ["alice", "bob"]) {
    api.users.insertInvitation({
      id,
      displayName: id,
      role: "user",
      createdBy: "test",
      timestamp: iso(),
    });
  }
  for (const [user, secret] of [
    ["alice", token],
    ["alice", "another"],
    ["bob", "bob-session"],
  ] as const) {
    api.browserAuth.insertSession({
      token_hash: sha256Hex(secret),
      user_id: user,
      auth_mode: "password",
      identity_id: null,
      user_security_version: 1,
      csrf_hash: sha256Hex(csrf),
      created_at: iso(),
      last_seen_at: iso(),
      idle_expires_at: iso(60_000),
      absolute_expires_at: iso(120_000),
      revoked_at: null,
    });
  }
  const request: Parameters<typeof bindPreparationSession>[1] = {
    id: randomUUID(),
    userId: "alice",
    securityVersion: 1,
    deadline: start + 30_000,
  };
  function issue(input = request, key = hash) {
    return api.transaction(() => {
      const owner = bindPreparationSession(api, input, key);
      api.raw
        .prepare("INSERT INTO fixture_dispatch VALUES (?,?,?)")
        .run(input.id, owner.proof.binding, owner.proof.expiresAt);
      return owner;
    });
  }
  const owner = issue();
  const check = (input = request, action?: () => void) =>
    worker.transaction(() => {
      requirePreparationSession(worker, input, read);
      action?.();
    });
  function commit(between?: () => void) {
    api.transaction(() => {
      owner.validateLocked(read);
      between?.();
      api.raw.prepare("INSERT INTO fixture_commits VALUES (?)").run(request.id);
      api.raw
        .prepare("DELETE FROM fixture_dispatch WHERE request_id=?")
        .run(request.id);
    });
  }
  const committed = () =>
    !!worker.raw.prepare("SELECT 1 FROM fixture_commits").get();
  return { api, worker, request, owner, issue, check, commit, committed };
}

it("matches only the authenticated session, with a different value per request", () => {
  const { api, worker, request, owner, issue, check, commit, committed } =
    fixture();
  const other = { ...request, id: randomUUID() };
  const second = issue(other);
  expect(owner.proof.binding).toMatch(/^[a-f0-9]{64}$/);
  expect(second.proof.binding).not.toBe(owner.proof.binding);
  expect(read(worker, request.id)).toEqual(owner.proof);
  check();
  check(other);
  api.raw
    .prepare("UPDATE fixture_dispatch SET binding=? WHERE request_id=?")
    .run(owner.proof.binding, other.id);
  expect(() => check(other)).toThrow(denied);
  expect(() => check({ ...request, userId: "bob" })).toThrow(denied);
  expect(() => check({ ...request, securityVersion: 2 })).toThrow(denied);
  expect(() => check({ ...request, deadline: request.deadline + 1 })).toThrow(
    denied,
  );
  expect(() => issue({ ...request, id: "client-id" })).toThrow(denied);
  expect(() => issue(other, sha256Hex("bob-session"))).toThrow(denied);
  expect(() => issue(other, sha256Hex("unknown"))).toThrow(denied);
  api.browserAuth.revokeSession(sha256Hex("another"), iso());
  check();
  commit();
  expect(committed()).toBe(true);
  expect(read(worker, request.id)).toBeUndefined();
  expect(check).toThrow(denied);
  expect(commit).toThrow(denied);
});

it.each([
  "logout",
  "idle",
  "absolute",
  "disabled",
  "user version",
  "session version",
  "deleted session",
  "invalid timestamp",
  "missing dispatch",
  "unknown binding",
  "duplicate session",
  "lookup failure",
])("rejects %s on the next Worker check and final write", (fault) => {
  const { worker, check, commit, committed } = fixture();
  check();
  const sql = worker.raw;
  switch (fault) {
    case "logout":
      worker.browserAuth.revokeSession(hash, iso());
      break;
    case "idle":
      worker.browserAuth.touchSession(hash, iso(), iso());
      break;
    case "absolute":
      sql
        .prepare(
          "UPDATE web_sessions SET absolute_expires_at=? WHERE token_hash=?",
        )
        .run(iso(), hash);
      break;
    case "disabled":
      sql.exec("UPDATE users SET status='disabled' WHERE id='alice'");
      break;
    case "user version":
      worker.users.incrementSecurityVersion("alice", iso());
      break;
    case "session version":
      sql
        .prepare(
          "UPDATE web_sessions SET user_security_version=2 WHERE token_hash=?",
        )
        .run(hash);
      break;
    case "deleted session":
      sql.prepare("DELETE FROM web_sessions WHERE token_hash=?").run(hash);
      break;
    case "invalid timestamp":
      sql
        .prepare(
          "UPDATE web_sessions SET idle_expires_at='unknown' WHERE token_hash=?",
        )
        .run(hash);
      break;
    case "missing dispatch":
      sql.exec("DELETE FROM fixture_dispatch");
      break;
    case "unknown binding":
      sql
        .prepare("UPDATE fixture_dispatch SET binding=?")
        .run(sha256Hex("unknown"));
      break;
    case "duplicate session":
      // Simulate an ambiguous lookup even though the real key is unique.
      sql.exec(`ALTER TABLE web_sessions RENAME TO fixture_sessions;
        CREATE VIEW web_sessions AS SELECT * FROM fixture_sessions
        UNION ALL SELECT * FROM fixture_sessions`);
      break;
    case "lookup failure":
      sql.exec("DROP TABLE fixture_dispatch");
      break;
  }
  expect(check).toThrow(denied);
  expect(commit).toThrow(denied);
  expect(committed()).toBe(false);
});

it.each(["acquisition", "inspection", "commit"])(
  "stops at logout before %s",
  (stage) => {
    const { api, worker, request, issue, check, commit, committed } = fixture();
    const actions: string[] = [];
    function run() {
      if (stage === "acquisition") api.browserAuth.revokeSession(hash, iso());
      check(request, () => actions.push("acquired"));
      if (stage === "inspection") api.browserAuth.revokeSession(hash, iso());
      check(request, () => actions.push("inspected"));
      if (stage === "commit") worker.browserAuth.revokeSession(hash, iso());
      commit();
    }
    expect(run).toThrow(denied);
    expect(actions).toEqual(
      stage === "acquisition"
        ? []
        : stage === "inspection"
          ? ["acquired"]
          : ["acquired", "inspected"],
    );
    expect(committed()).toBe(false);
    expect(() => issue({ ...request, id: randomUUID() })).toThrow(denied);
    // Cancellation discards the handoff even when consumption was denied.
    api.raw
      .prepare("DELETE FROM fixture_dispatch WHERE request_id=?")
      .run(request.id);
    expect(read(worker, request.id)).toBeUndefined();
  },
);

it("rejects a swapped session for the same user in the original API", () => {
  const { api, request, check, commit, committed } = fixture();
  check();
  api.transaction(() => {
    const other = bindPreparationSession(api, request, sha256Hex("another"));
    api.raw
      .prepare("UPDATE fixture_dispatch SET binding=?")
      .run(other.proof.binding);
  });
  expect(commit).toThrow(denied);
  expect(committed()).toBe(false);
});

it("caps the signed lifetime and deletes expired rows without touching sessions", () => {
  const { api, request, owner, issue, check, commit } = fixture();
  const end = start + 15_000;
  expect(owner.proof.expiresAt).toBe(end);
  const earlier = issue({
    ...request,
    id: randomUUID(),
    deadline: start + 1000,
  });
  expect(earlier.proof.expiresAt).toBe(start + 1000);
  api.browserAuth.touchSession(sha256Hex("another"), iso(), iso(2000));
  const short = issue({ ...request, id: randomUUID() }, sha256Hex("another"));
  expect(short.proof.expiresAt).toBe(start + 2000);
  vi.setSystemTime(end - 1);
  check();
  vi.setSystemTime(end);
  expect(check).toThrow(denied);
  expect(commit).toThrow(denied);
  api.raw
    .prepare("UPDATE fixture_dispatch SET expires_at=? WHERE request_id=?")
    .run(end + 1, request.id);
  expect(check).toThrow(denied);
  vi.setSystemTime(end + 1);
  expect(
    api.raw
      .prepare("DELETE FROM fixture_dispatch WHERE expires_at<=?")
      .run(Date.now()).changes,
  ).toBe(3);
  expect(read(api, request.id)).toBeUndefined();
  expect(api.browserAuth.getSession(hash)?.last_seen_at).toBe(iso());
});

it("serializes the original API's last check and write against logout", () => {
  const { api, worker, owner, check, commit, committed } = fixture();
  expect(() => owner.validateLocked(read)).toThrow(denied);
  expect(() => api.readSnapshot(() => owner.validateLocked(read))).toThrow(
    denied,
  );
  check();
  const logout = () => worker.browserAuth.revokeSession(hash, iso());
  commit(() => expect(logout).toThrow(/locked/));
  expect(logout()).toBe(1);
  expect(committed()).toBe(true);
});

it("keeps credential material out of handoff rows, errors and logs", () => {
  const logs = ["log", "warn", "error", "info"] as const;
  const spies = logs.map((name) =>
    vi.spyOn(console, name).mockImplementation(() => {}),
  );
  const { api, worker, request, owner, check, issue } = fixture();
  check();
  const secrets = [token, hash, csrf, sha256Hex(csrf)];
  const stored = defined(
    api.raw.prepare("SELECT * FROM fixture_dispatch").get(),
  );
  const fail = () => {
    throw new Error(secrets.join(" "));
  };
  vi.spyOn(api.browserAuth, "getSession").mockImplementationOnce(fail);
  const failures: unknown[] = [];
  for (const attempt of [
    () => issue({ ...request, id: randomUUID() }),
    () =>
      worker.transaction(() =>
        requirePreparationSession(worker, request, fail),
      ),
    () => api.transaction(() => owner.validateLocked(fail)),
  ]) {
    try {
      attempt();
    } catch (error) {
      failures.push(error);
    }
  }
  expect(failures).toHaveLength(3);
  for (const failure of failures)
    expect(failure).toMatchObject({
      code: "FONT_UNAVAILABLE",
      message: denied,
    });
  const output = inspect(
    [owner, stored, failures, spies.map((spy) => spy.mock.calls)],
    { depth: null },
  );
  for (const secret of secrets) expect(output.includes(secret)).toBe(false);
});
