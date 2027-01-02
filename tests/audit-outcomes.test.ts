import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, it, expect, vi } from "vitest";
import { RendererDatabase } from "@latex-renderer/database";
import { ApiKeyService } from "@latex-renderer/auth";
import { createAdminApp } from "../apps/admin-api/src/app.js";
import { recordOperations } from "../apps/admin-api/src/services/audit-operations.js";
import { recordPolicyEvents } from "../apps/admin-api/src/services/update-manager.js";
import { AdminSystemService } from "../apps/admin-api/src/services/system.js";
import { describeAudit } from "@latex-renderer/shared/audit";
import { auditLabels } from "@latex-renderer/shared/audit-messages";
import { responseContract } from "./helpers/openapi-response.js";

const labels = auditLabels("en", []);
const page = { page: 1, pageSize: 10, view: "operations" } as const;
const startedAt = new Date(Date.now() - 60000).toISOString();
const finishedAt = new Date().toISOString();
let root: string;
let db: RendererDatabase;
function open() {
  db = new RendererDatabase(join(root, "state.sqlite3"));
  db.migrate();
}
function start() {
  root = mkdtempSync(join(tmpdir(), "audit-results-"));
  open();
  db.users.insertInvitation({
    id: "owner",
    email: "user@example.test",
    displayName: "Sam",
    role: "owner",
    createdBy: "local",
    timestamp: startedAt,
  });
  db.raw
    .exec(`INSERT INTO service_accounts(id,owner_user_id,name,client_type,created_at,updated_at) VALUES ('service','owner','Automation','generic','2026','2026');
 INSERT INTO api_keys(id,service_account_id,name,prefix,secret_hash,pepper_id,scopes_json,created_at,created_by) VALUES ('key','service','Operations','prefix','hash','v1','[]','2026','owner')`);
}
afterEach(() => {
  vi.useRealTimers();
  db.close();
  if (root) rmSync(root, { recursive: true, force: true });
});
const actor = { actorType: "admin_key", actorId: "key" };
const operations = [
  ["application_update", "apply"],
  ["application_update", "rollback"],
  ["application_update", "refresh"],
  ["tex_environment", "apply"],
  ["tex_environment", "rollback"],
  ["tex_environment", "refresh"],
  ["tex_environment", "revalidate"],
  ["tex_environment", "cleanup"],
  ["tex_environment", "reconcile"],
  ["backup", "create"],
  ["backup", "verify"],
] as const;

it.each(operations)(
  "replays %s %s across restarts without guessing or duplicating results",
  async (manager, type) => {
    start();
    const action = manager + "." + type + "_requested",
      targetType = manager === "backup" ? "system" : manager;
    const id = manager + "_" + type;
    db.audit({
      ...actor,
      action,
      targetType,
      targetId: id,
      result: "requested",
    });
    const op = {
      id,
      type,
      startedAt,
      progress: { fromVersion: "1.9.0", toVersion: "1.10.0" },
      log: "private",
    };
    let state: unknown = {};
    const read = () => Promise.resolve(state);
    const service = () =>
      new AdminSystemService({
        database: db,
        ...(manager === "backup"
          ? { backupControls: { status: read } }
          : manager === "application_update"
            ? { updateManager: { state: read } }
            : { imageManager: { state: read } }),
      } as never);
    expect(
      (await service().audit({ ...page, outcome: "no_result" })).total,
    ).toBe(1);
    state = {
      activeOperationId: id,
      auditOperations: [{ ...op, status: "running" }],
    };
    expect(
      (await service().audit({ ...page, outcome: "in_progress" })).total,
    ).toBe(1);
    db.close();
    open();
    state = {
      activeOperationId: null,
      auditOperations: [{ ...op, status: "unconfirmed" }],
    };
    expect((await service().audit(page)).items[0]?.outcome).toBe("no_result");
    state = {
      auditOperations: [
        { ...op, status: "succeeded", finishedAt },
        { ...op, status: "failed", id: id + "_2", finishedAt },
      ],
    };
    await Promise.all([service().audit(page), service().audit(page)]);
    db.close();
    open();
    state = {};
    const success = await service().audit({ ...page, outcome: "succeeded" });
    expect(success).toMatchObject({
      total: 1,
      items: [
        {
          result: "requested",
          outcome: "succeeded",
          actor_name: "Operations",
          completion: { result: "succeeded", created_at: finishedAt },
        },
      ],
    });
    const first = success.items[0];
    if (!first?.completion) throw Error("Missing linked result");
    expect(JSON.parse(first.completion.metadata_json)).toMatchObject({
      requestId: first.id,
    });
    if (manager === "application_update")
      expect(describeAudit(first, labels).target).toBe("v1.9.0 → v1.10.0");
    expect(JSON.stringify(success)).not.toContain("private");
    expect(await service().audit({ ...page, outcome: "failed" })).toMatchObject(
      { total: 1, items: [{ actor_type: "system", outcome: "failed" }] },
    );
    expect(db.auditLogs.search({ ...page, view: "entries" }).total).toBe(4);
    expect(
      db.auditLogs.search({ ...page, view: "entries", result: "requested" })
        .total,
    ).toBe(2);
    expect(
      db.auditLogs.search({ ...page, pageSize: 1, page: 2 }),
    ).toMatchObject({
      totalPages: 2,
      total: 2,
      items: [{ target_id: expect.any(String) as string }],
    });
  },
);

it("deduplicates the same manager ID across an overlapping status read and response", () => {
  start();
  const id = "updop_1234567891234_test";
  const request = {
    ...actor,
    action: "application_update.apply_requested",
    targetType: "application_update",
    targetId: id,
    result: "requested",
  };
  db.audit(request);
  recordOperations(db, "application_update", {
    id,
    type: "apply",
    status: "succeeded",
    startedAt,
    finishedAt,
  });
  db.audit(request);
  expect(db.auditLogs.list()).toHaveLength(2);
  expect(db.auditLogs.search(page)).toMatchObject({
    total: 1,
    items: [{ actor_name: "Operations", outcome: "succeeded" }],
  });
});

it("links a backup to a request made before its run was known", () => {
  start();
  const request = {
    ...actor,
    action: "backup.create_requested",
    targetType: "system",
    targetId: "backup",
    result: "requested",
  };
  db.audit(request);
  const begun = new Date(Date.now() + 1000).toISOString();
  const run = {
    id: "backup_create_" + "a".repeat(32),
    type: "create",
    status: "succeeded",
    startedAt: begun,
    finishedAt: begun,
  };
  for (let i = 0; i < 2; i++)
    recordOperations(db, "backup", { auditOperations: [run] });
  expect(db.auditLogs.search(page)).toMatchObject({
    total: 1,
    items: [{ actor_name: "Operations", outcome: "succeeded" }],
  });
});

it("gives a second backup run its own entry instead of the first request", () => {
  start();
  const base = Date.now() - 600_000;
  vi.useFakeTimers({ toFake: ["Date"], now: base });
  db.audit({
    ...actor,
    action: "backup.create_requested",
    targetType: "system",
    targetId: "backup",
    result: "requested",
  });
  vi.useRealTimers();
  const run = (letter: string, minutes: number, status: string) => {
    const at = new Date(base + minutes * 60_000 + 1000).toISOString();
    return {
      id: "backup_create_" + letter.repeat(32),
      type: "create",
      status,
      startedAt: at,
      finishedAt: at,
    };
  };
  const runs = [run("b", 5, "failed"), run("a", 0, "succeeded")];
  for (let i = 0; i < 2; i++)
    recordOperations(db, "backup", { auditOperations: runs });
  expect(db.auditLogs.search(page)).toMatchObject({
    total: 2,
    items: [
      { actor_type: "system", outcome: "failed" },
      { actor_name: "Operations", outcome: "succeeded" },
    ],
  });
});

const invocationId = "a".repeat(32);
const backup = { active: "failed", result: "exit-code", invocationId };
const failed = {
  id: "backup_create_" + invocationId,
  type: "create",
  status: "failed",
  startedAt,
  finishedAt,
};
const growth = {
  backup,
  backupFailure: "data_growth",
  auditOperations: [failed],
};
const later = {
  ...failed,
  id: "backup_create_" + "b".repeat(32),
  startedAt: new Date(Date.parse(finishedAt) + 1000).toISOString(),
  finishedAt: new Date(Date.parse(finishedAt) + 2000).toISOString(),
  status: "succeeded",
};
const backupRequest = (targetId: string) =>
  db.audit({
    ...actor,
    action: "backup.create_requested",
    targetType: "system",
    targetId,
    result: "requested",
  });
const details = () =>
  db.raw
    .prepare(
      "SELECT * FROM system_settings WHERE key GLOB 'audit_backup_failure:*'",
    )
    .all();

it("keeps a late confirmed reason on its exact completion across success, replay and restart", () => {
  start();
  backupRequest(failed.id);
  recordOperations(db, "backup", { auditOperations: [failed] });
  const legacy = db.auditLogs.list();
  expect(details()).toEqual([]);
  backupRequest(later.id);
  recordOperations(db, "backup", {
    backup: { active: "inactive", result: "success" },
    auditOperations: [later, failed],
  });
  for (let i = 0; i < 2; i++)
    recordOperations(db, "backup", {
      ...growth,
      message: "private",
      auditOperations: [{ ...failed, path: "/private", bytes: 123, count: 4 }],
    });
  db.close();
  open();
  expect(
    db.auditLogs.list().filter((row) => row.target_id === failed.id),
  ).toEqual(legacy);
  const result = db.auditLogs.search(page, [], true);
  expect(result.total).toBe(2);
  const completion = result.items.find(
    (row) => row.target_id === failed.id,
  )?.completion;
  expect(completion).toMatchObject({
    result: "failed",
    backupFailure: "data_growth",
  });
  if (!completion) throw new Error("Missing completion");
  expect(
    result.items.find((row) => row.target_id === later.id)?.completion,
  ).not.toHaveProperty("backupFailure");
  expect(JSON.stringify(result)).not.toMatch(/private|bytes|count/);
  expect(JSON.stringify(db.auditLogs.search(page))).not.toMatch(
    /backupFailure|data_growth/,
  );
  expect(details()).toEqual([
    {
      key: "audit_backup_failure:" + completion.id,
      value_json: '"data_growth"',
      updated_by: "system",
      updated_at: finishedAt,
    },
  ]);
  expect(JSON.stringify(db.settings.listMutable())).not.toContain(
    "data_growth",
  );
  db.raw.prepare("DELETE FROM audit_logs WHERE id=?").run(completion.id);
  expect(details()).toEqual([]);
});

it("skips incomplete, conflicting, stale and unrelated growth observations", () => {
  start();
  backupRequest(failed.id);
  recordOperations(db, "backup", { auditOperations: [failed] });
  for (const change of [
    { backupFailure: "other" },
    { backupFailure: ["data_growth"] },
    { backup: undefined },
    { backup: { ...backup, invocationId: undefined } },
    { backup: { ...backup, invocationId: "b".repeat(32) } },
    {
      backup: { ...backup, invocationId: "0".repeat(32) },
      auditOperations: [{ ...failed, id: "backup_create_" + "0".repeat(32) }],
    },
    { backup: { ...backup, active: "activating" } },
    { backup: { ...backup, result: "timeout" } },
    { backup: { ...backup, active: "inactive", result: "success" } },
    { auditOperations: undefined, items: [failed] },
    { auditOperations: [failed, failed] },
    { auditOperations: [failed, { ...failed, status: "succeeded" }] },
    { auditOperations: [failed, { ...failed, id: later.id }] },
    {
      auditOperations: [
        failed,
        { ...later, status: "running", finishedAt: undefined },
      ],
    },
    { auditOperations: [later, failed] },
    { auditOperations: [{ ...failed, startedAt: later.startedAt }] },
    { auditOperations: [{ ...failed, startedAt: undefined }] },
    { auditOperations: [{ ...failed, finishedAt: undefined }] },
    { auditOperations: [{ ...failed, finishedAt: later.finishedAt }] },
    { auditOperations: [{ ...failed, type: "verify" }] },
    { auditOperations: [{ ...failed, status: "succeeded" }] },
    { auditOperations: [{ ...failed, status: "unconfirmed" }] },
    { auditOperations: [{ ...failed, status: "running" }] },
  ]) {
    recordOperations(db, "backup", { ...growth, ...change });
    expect(details(), JSON.stringify(change)).toEqual([]);
  }
  recordOperations(db, "application_update", growth);
  expect(details()).toEqual([]);
});

it("never labels a time-matched request or replaces a previously successful result", () => {
  start();
  backupRequest("backup");
  const at = new Date().toISOString();
  recordOperations(db, "backup", {
    ...growth,
    auditOperations: [{ ...failed, startedAt: at, finishedAt: at }],
  });
  expect(db.auditLogs.search(page, [], true)).toMatchObject({
    total: 1,
    items: [{ target_id: "backup", outcome: "failed" }],
  });
  backupRequest(failed.id);
  recordOperations(db, "backup", {
    auditOperations: [{ ...failed, status: "succeeded" }],
  });
  recordOperations(db, "backup", growth);
  expect(details()).toEqual([]);
  expect(db.auditLogs.search({ ...page, outcome: "succeeded" }).total).toBe(1);
});

it("only exposes scheduled creation details to owners with both read permissions", async () => {
  start();
  const apiKeys = new ApiKeyService(
    db,
    new Map([["test", Buffer.alloc(32, 1)]]),
    "test",
  );
  const app = createAdminApp({
    database: db,
    allowedOrigins: new Set(),
    writeEnabled: true,
    storageRoot: root,
    apiKeys,
    browserAuth: {
      authenticate: () => Promise.resolve({ user: db.users.get("owner") }),
    },
    backupControls: { status: () => Promise.resolve(growth) },
  } as never);
  const key = (scopes: string[]) => {
    const credential = apiKeys.create("admin");
    db.apiKeys.insert({
      ...credential,
      serviceAccountId: "service",
      name: scopes.join(" "),
      scopes,
      createdAt: startedAt,
      createdBy: "owner",
    });
    return credential.token;
  };
  const conform = responseContract("admin");
  const read = async (view: string, token?: string) =>
    conform(
      "GET /audit-logs",
      await app.request("/admin/api/v1/audit-logs?view=" + view, {
        headers: token ? { Authorization: "Bearer " + token } : {},
      }),
      200,
    );
  const limited = key(["admin:audit:read"]);
  const both = key(["admin:audit:read", "admin:system:read"]);
  const all = key(["admin:*"]);
  await conform(
    "GET /audit-logs",
    await app.request("/admin/api/v1/audit-logs", {
      headers: { Authorization: "Bearer " + key(["admin:system:read"]) },
    }),
    403,
  );
  for (const token of [undefined, both, all]) {
    await expect(read("operations", token)).resolves.toMatchObject({
      total: 1,
      items: [
        { actor_type: "system", completion: { backupFailure: "data_growth" } },
      ],
    });
    const entries = await read("entries", token);
    expect(entries).toMatchObject({
      total: 2,
      items: [
        { result: "failed", backupFailure: "data_growth" },
        { result: "requested" },
      ],
    });
  }
  for (const view of ["entries", "operations"])
    expect(JSON.stringify(await read(view, limited))).not.toMatch(
      /backupFailure|data_growth/,
    );
  db.raw.exec("UPDATE users SET role='admin' WHERE id='owner'");
  for (const token of [undefined, both, all])
    for (const view of ["entries", "operations"])
      expect(JSON.stringify(await read(view, token))).not.toMatch(
        /backupFailure|data_growth/,
      );
});

const daysAgo = (days: number, seconds = 0) =>
  new Date(Date.now() - days * 86_400_000 + seconds * 1000).toISOString();
const finishedRun = (id: string, days: number, seconds = 0) => ({
  id,
  type: "apply",
  status: "succeeded",
  startedAt: daysAgo(days, seconds),
  finishedAt: daysAgo(days, seconds + 60),
});
const refreshed = (letter: string, days: number) => ({
  id: letter.repeat(32),
  at: daysAgo(days),
  result: "success",
});
const switched = (letter: string, days: number) => ({
  id: letter.repeat(32),
  at: daysAgo(days),
  cause: "preflight",
  oldMode: "automatic",
  newMode: "notify",
});
const keepFor = (days: number) =>
  db.settings.upsert("audit_log_retention_days", days, "owner", startedAt);
const markPruned = (before: string) =>
  db.settings.upsert("audit_pruned_before", before, "system", startedAt);
const recordedIds = () =>
  db.raw
    .prepare("SELECT id FROM audit_logs ORDER BY id")
    .all()
    .map((row) => row.id);

it("applies the saved retention period when replaying manager history", () => {
  start();
  const replay = () => {
    recordOperations(db, "application_update", {
      auditOperations: [
        finishedRun("updop_recent", 1),
        finishedRun("updop_old", 60),
      ],
      refreshEvents: [refreshed("a", 1), refreshed("b", 60)],
    });
    recordPolicyEvents(db, {
      policyEvents: [switched("c", 1), switched("d", 60)],
    });
  };
  const recent = [
    "audit_" + "c".repeat(32),
    "audit_end_audit_manager_updop_recent",
    "audit_manager_updop_recent",
    "audit_refresh_" + "a".repeat(32),
  ];
  keepFor(30);
  replay();
  expect(recordedIds()).toEqual(recent);
  keepFor(90);
  replay();
  expect(recordedIds()).toHaveLength(recent.length * 2);
});

it("leaves out a run whose earlier request was already pruned", () => {
  start();
  markPruned(daysAgo(30));
  const run = (letter: string, seconds: number) => ({
    ...finishedRun("backup_create_" + letter.repeat(32), 30, seconds),
    type: "create",
  });
  recordOperations(db, "backup", {
    auditOperations: [run("b", 16 * 60), run("a", 10 * 60)],
  });
  expect(recordedIds()).toEqual([
    "audit_end_audit_manager_backup_create_" + "b".repeat(32),
    "audit_manager_backup_create_" + "b".repeat(32),
  ]);
});

it("does not recreate entries pruned while the history is being replayed", () => {
  start();
  const prepare = db.raw.prepare.bind(db.raw);
  const exec = db.raw.exec.bind(db.raw);
  const before = daysAgo(30);
  let prunes = 0;
  // Commit the cutoff after the first read and just before the write.
  const prune = () => {
    prunes++;
    prepare(
      `INSERT OR REPLACE INTO system_settings(key,value_json,updated_by,updated_at)
       VALUES ('audit_pruned_before',?,'system',?)`,
    ).run(JSON.stringify(before), before);
  };
  const spies = [
    vi.spyOn(db.raw, "prepare").mockImplementation((sql) => {
      if (sql.includes("INSERT INTO audit_logs")) prune();
      return prepare(sql);
    }),
    vi.spyOn(db.raw, "exec").mockImplementation((sql) => {
      if (sql === "BEGIN IMMEDIATE") prune();
      exec(sql);
    }),
  ];
  try {
    recordOperations(db, "application_update", {
      auditOperations: [finishedRun("updop_old", 60)],
    });
    expect(prunes).toBe(1);
    db.settings.delete("audit_pruned_before");
    recordOperations(db, "application_update", {
      auditOperations: [],
      refreshEvents: [refreshed("a", 60)],
    });
    expect(prunes).toBe(2);
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
  expect(recordedIds()).toEqual([]);
});

it("waits for the caller before recording an operation as scheduled", () => {
  start();
  const run = {
    id: "updop_fresh",
    type: "apply",
    status: "running",
    startedAt: new Date().toISOString(),
  };
  recordOperations(db, "application_update", run);
  expect(db.auditLogs.list()).toEqual([]);
  db.audit({
    ...actor,
    action: "application_update.apply_requested",
    targetType: "application_update",
    targetId: run.id,
    result: "requested",
  });
  recordOperations(db, "application_update", {
    ...run,
    status: "succeeded",
    finishedAt: new Date().toISOString(),
  });
  expect(db.auditLogs.search(page)).toMatchObject({
    total: 1,
    items: [{ actor_name: "Operations", outcome: "succeeded" }],
  });
});

it("shows a backup that was cut off without a result", () => {
  start();
  recordOperations(db, "backup", {
    auditOperations: [
      {
        id: "backup_verify_" + "b".repeat(32),
        type: "verify",
        status: "unconfirmed",
        startedAt,
      },
    ],
  });
  expect(db.auditLogs.search(page)).toMatchObject({
    total: 1,
    items: [{ actor_type: "system", outcome: "no_result" }],
  });
});

it("links a scheduled application update to its own request", () => {
  start();
  const value = {
    id: "updop_auto",
    type: "automatic-apply",
    status: "succeeded",
    startedAt,
    finishedAt,
  };
  for (let i = 0; i < 3; i++) recordOperations(db, "application_update", value);
  expect(db.auditLogs.list()).toHaveLength(2);
  expect(db.auditLogs.search(page)).toMatchObject({
    items: [
      {
        actor_type: "system",
        action: "application_update.apply_requested",
        outcome: "succeeded",
      },
    ],
  });
});

it.each([
  "render.canceled",
  "render.deleted",
  "render.retried",
  "render.svg.retried",
  "remote_mcp.render.retried",
  "render.bulk_deleted",
  "admin.source.deleted",
])("records %s on commit and survives a writer restart", (action) => {
  start();
  const source = action === "admin.source.deleted";
  const deleting = action.endsWith("deleted");
  const targetType = source ? "source" : "job";
  const table = source ? "sources" : "jobs";
  const request = { ...actor, action, targetType, result: "requested" };
  for (const id of ["ok", "bad"]) {
    if (source)
      db.sources.insertReserved({
        id,
        ownerUserId: "owner",
        size: 10,
        sha256: "a".repeat(64),
        storageKey: id,
        timestamp: startedAt,
        expiresAt: finishedAt,
      });
    else
      db.jobs.insertReserved({
        id,
        userId: "owner",
        serviceAccountId: "service",
        apiKeyId: "key",
        rendererVersion: "test",
        sourceSize: 1,
        sourceSha256: "a".repeat(64),
        timestamp: startedAt,
        reservedOutputBytes: 0,
      });
    db.raw
      .prepare(
        `UPDATE ${table} SET ${deleting ? "status='deleting',deletion_status='pending'" : "status='running'"} WHERE id=?`,
      )
      .run(id);
    db.audit({ ...request, targetId: id });
  }
  db.audit({ ...request, targetId: "lost" });
  expect(db.auditLogs.search({ ...page, outcome: "no_result" }).total).toBe(1);
  expect(db.auditLogs.search({ ...page, outcome: "in_progress" }).total).toBe(
    2,
  );
  db.close();
  open();
  const finish = () =>
    db.raw.exec(
      deleting
        ? `UPDATE ${table} SET deletion_status=CASE id WHEN 'ok' THEN 'deleted' ELSE 'failed' END`
        : `UPDATE jobs SET status=CASE id WHEN 'ok' THEN '${action === "render.canceled" ? "canceled" : "succeeded"}' ELSE 'failed' END`,
    );
  db.raw.exec("BEGIN");
  finish();
  db.raw.exec("ROLLBACK");
  expect(db.auditLogs.search({ ...page, outcome: "in_progress" }).total).toBe(
    2,
  );
  if (deleting) db.raw.exec(`UPDATE ${table} SET deletion_status='retry'`);
  finish();
  finish();
  expect(db.auditLogs.list()).toHaveLength(5);
  expect(db.auditLogs.search({ ...page, outcome: "succeeded" })).toMatchObject({
    total: 1,
    items: [{ target_id: "ok" }],
  });
  expect(db.auditLogs.search({ ...page, outcome: "failed" })).toMatchObject({
    total: 1,
    items: [{ target_id: "bad" }],
  });
});

it("filters legacy values before paging and resolves names without storing them", () => {
  start();
  for (const result of [
    "failure",
    "failed",
    "timeout",
    "rejected",
    "success",
    "succeeded",
    "canceled",
    "requested",
  ]) {
    db.audit({
      actorType: "user",
      actorId: "missing",
      action: "render.failed",
      targetType: "service_account",
      targetId: "service",
      result,
    });
    expect(db.auditLogs.search({ ...page, result }).total).toBe(1);
  }
  const failed = db.auditLogs.search({
    ...page,
    outcome: "failed",
    pageSize: 2,
    page: 2,
  });
  expect(failed).toMatchObject({ total: 4, totalPages: 2 });
  expect(failed.items).toHaveLength(2);
  for (const row of db.auditLogs.search(page).items) {
    const text = describeAudit(row, labels);
    expect(text.actor).toBe("Deleted user");
    expect(text.target).toBe("Automation");
    expect(row.metadata_json).toBe("{}");
    if (row.result === "timeout")
      expect(text.result).toBe("Failed (Timed out)");
    if (row.result === "rejected")
      expect(text.result).toBe("Failed (Rejected)");
    if (row.result === "canceled") expect(text.result).toBe("Canceled");
  }
  expect(db.auditLogs.search({ ...page, outcome: "succeeded" }).total).toBe(2);
  expect(db.auditLogs.search({ ...page, outcome: "no_result" }).total).toBe(1);
});
