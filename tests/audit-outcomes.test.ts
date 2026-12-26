import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, it, expect, vi } from "vitest";
import { RendererDatabase } from "@latex-renderer/database";
import { recordOperations } from "../apps/admin-api/src/services/audit-operations.js";
import { AdminSystemService } from "../apps/admin-api/src/services/system.js";
import { describeAudit } from "@latex-renderer/shared/audit";
import { auditLabels } from "@latex-renderer/shared/audit-messages";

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
