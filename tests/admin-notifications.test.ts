import type { FontEvidence } from "../apps/admin-api/src/services/font-notifications.js";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { RendererDatabase } from "@latex-renderer/database";
import { AppError } from "@latex-renderer/shared";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  createAdminApp,
  type AdminActor,
  type AdminDependencies,
} from "../apps/admin-api/src/app.js";
import { NotificationDelivery } from "../apps/admin-api/src/services/notification-delivery.js";
import {
  Notifications,
  type Observations,
} from "../apps/admin-api/src/services/notifications.js";
import {
  backupSignals,
  createNotificationMonitor,
  imageSignals,
  retentionSignals,
  updateSignals,
} from "../apps/admin-api/src/services/notification-monitor.js";

const owner: AdminActor = {
  type: "user",
  role: "owner",
  id: "fixture",
  userId: "fixture",
};
function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("Missing notification");
  return value;
}

function fixture() {
  const db = new RendererDatabase(":memory:");
  onTestFinished(() => db.close());
  db.migrate();
  return { db, store: new Notifications(db) };
}

it("restricts pending access notifications to users readers", () => {
  const { store } = fixture();
  const key: AdminActor = {
    ...owner,
    type: "admin_key",
    scopes: ["admin:system:read"],
  };
  store.observe(store.beginPoll(), { sign_in_pending: true });
  expect(store.list(key)).toEqual([]);
  expect(
    store.list({ ...key, scopes: ["admin:system:read", "admin:users:read"] }),
  ).toMatchObject([{ cause: "sign_in_pending" }]);
  store.observe(store.beginPoll(), { sign_in_pending: false });
  expect(store.list(owner)).toEqual([]);
});
it("merges repeated signals, preserves seen state, rejects stale replies and bounds only closed history", () => {
  const { store } = fixture();
  const old = store.beginPoll();
  store.observe(store.beginPoll(), { worker_unavailable: true });
  const first = required(store.list(owner)[0]);
  expect(first).toMatchObject({
    severity: "critical",
    seenAt: null,
    closedAt: null,
  });
  const seen = store.markSeen(owner, first.id);
  expect(seen.seenAt).toBeTruthy();
  store.observe(old, { worker_unavailable: false });
  store.observe(store.beginPoll(), { worker_unavailable: true });
  store.observe(store.beginPoll(), { worker_unavailable: undefined });
  expect(store.list(owner)).toEqual([seen]);
  expect(store.markSeen(owner, first.id)).toEqual(seen);
  store.observe(store.beginPoll(), { worker_unavailable: false });
  expect(store.list(owner)).toEqual([]);
  expect(store.get(owner, first.id).closedAt).toBeTruthy();
  store.observe(store.beginPoll(), { worker_unavailable: true });
  const reopened = required(store.list(owner)[0]);
  expect(reopened.id).not.toBe(first.id);
  expect(reopened.seenAt).toBeNull();
  for (let i = 0; i < 70; i++) {
    store.observe(store.beginPoll(), { storage_low: true });
    store.observe(store.beginPoll(), { storage_low: false });
  }
  expect(store.list(owner)).toEqual([reopened]);
  expect(store.list(owner, true)).toHaveLength(65);
  expect(() => store.get(owner, first.id)).toThrow("Notification not found");
});

it("serializes concurrent processes against the same database and survives restart", async () => {
  const dir = mkdtempSync(join(tmpdir(), "notifications-"));
  const path = join(dir, "shared.sqlite");
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const db = new RendererDatabase(path);
  db.migrate();
  const settings = () => ({
    webhook: {
      id: "9f04a19d-69d8-4ef6-a812-3ce520c3ad09",
      kinds: ["storage_low" as const],
      destination: {
        url: "https://hooks.example.test/",
        key: "x".repeat(32),
        privateHost: "",
      },
    },
  });
  const origin = "https://renderer.example.test";
  const store = new Notifications(
    db,
    new NotificationDelivery(db, origin, settings),
  );
  store.observe(store.beginPoll(), { storage_low: true });
  const id = required(store.list(owner)[0]).id;
  db.close();
  const child = `
    import { RendererDatabase } from "@latex-renderer/database";
    import { Notifications } from "./apps/admin-api/src/services/notifications.ts";
    const db = new RendererDatabase(process.argv[1]);
    const store = new Notifications(db);
    for (let i=0;i<8;i++) {
      store.observe(store.beginPoll(), {worker_unavailable:true, [process.argv[2]]:true});
      store.markSeen({type:"user",role:"owner"}, process.argv[3]);
    }
    db.close();
  `;
  await Promise.all(
    ["update_failed", "image_failed"].map((cause) =>
      promisify(execFile)(
        process.execPath,
        [
          "--import",
          "tsx",
          "--input-type=module",
          "--eval",
          child,
          path,
          cause,
          id,
        ],
        { timeout: 15000 },
      ),
    ),
  );
  const reopened = new RendererDatabase(path);
  try {
    const send = vi.fn(() => Promise.resolve());
    const delivery = new NotificationDelivery(reopened, origin, settings, send);
    await delivery.tick();
    await delivery.tick();
    expect(send).toHaveBeenCalledTimes(1);
    const entries = new Notifications(reopened).list(owner, true);
    expect(entries.map((item) => item.cause).sort()).toEqual([
      "image_failed",
      "storage_low",
      "update_failed",
      "worker_unavailable",
    ]);
    expect(entries.find((item) => item.id === id)?.seenAt).toBeTruthy();
  } finally {
    reopened.close();
  }
}, 30000);

const healthyUpdate = {
  lastError: null,
  activeOperationId: null,
  policy: { mode: "notify" },
  updater: { status: "ready" },
  lastOperationOutcome: "succeeded",
};
const healthyImage = {
  lastApplyError: null,
  activeOperationId: null,
  replacementWithheld: false,
  operationFailed: false,
  updatePolicy: { lastSecurityCheckStatus: "no-applicable-advisory" },
};

it("does not notify for an idle Worker with an old resource reading and setup advice", async () => {
  const { db, store } = fixture();
  const at = "2026-01-01T00:00:00Z";
  db.settings.upsert(
    "worker_admission",
    {
      checkedAt: at,
      reasons: [],
      findings: [
        { code: "start_memory_below_render_limit", severity: "warning" },
      ],
    },
    "system",
    at,
  );
  const monitor = createNotificationMonitor({
    database: db,
    storageRoot: "/",
    minFreeStorageBytes: 100,
    readFreeStorageBytes: () => 1000,
    workerStatus: () => ({ state: "idle", operational: true }),
  } as unknown as AdminDependencies);
  await monitor.refresh();
  expect(store.list(owner)).toEqual([]);
});

it("keeps output failures active through recovery without duplicating a storage warning", async () => {
  const { db, store } = fixture();
  let free = 100;
  const deps = {
    database: db,
    storageRoot: "/",
    minFreeStorageBytes: 100,
    readFreeStorageBytes: () => free,
  } as unknown as AdminDependencies;
  const poll = async (failed: boolean) => {
    const at = new Date().toISOString();
    db.settings.upsert(
      "worker_heartbeat",
      {
        workerId: "test",
        at,
        ...(failed && { output: { backend: "unavailable" } }),
      },
      "test",
      at,
    );
    await createNotificationMonitor(deps).refresh();
  };
  await poll(true);
  expect(store.list(owner).map((item) => item.cause)).toEqual(["storage_low"]);
  free = 120;
  await poll(true);
  const worker = required(store.list(owner)[0]);
  expect(worker.cause).toBe("worker_unavailable");
  const seen = store.markSeen(owner, worker.id);
  await poll(true);
  expect(store.list(owner)).toEqual([seen]);
  free = 100;
  await poll(true);
  expect(store.get(owner, worker.id)).toEqual(seen);
  free = 120;
  await poll(false);
  expect(store.list(owner)).toEqual([]);
});

it("samples real controller shapes without storing free text, credentials or identities", async () => {
  const { db, store } = fixture();
  const secret = "example@example.test private Source and token";
  let failed = true;
  const deps = {
    database: db,
    storageRoot: "/",
    minFreeStorageBytes: 100,
    readFreeStorageBytes: () => (failed ? 119 : 120),
    workerStatus: () =>
      failed
        ? { state: "unavailable", operational: false }
        : { state: "idle", operational: true },
    imageManager: {
      state: () =>
        Promise.resolve(
          failed
            ? {
                ...healthyImage,
                operationFailed: true,
                replacementWithheld: true,
                lastApplyError: secret,
                runningAffectedImage: { message: secret },
                updatePolicy: { lastSecurityCheckStatus: "affected" },
              }
            : healthyImage,
        ),
    },
    updateManager: {
      state: () =>
        Promise.resolve(
          failed
            ? {
                ...healthyUpdate,
                updater: { status: "unavailable" },
                lastError: secret,
                policyReason: "preflight",
              }
            : healthyUpdate,
        ),
    },
    backupControls: {
      status: () =>
        Promise.resolve({
          backup: {
            active: failed ? "failed" : "inactive",
            result: failed ? "exit-code" : "success",
            invocationId: secret,
          },
          backupFailure: "insufficient_space",
          nextBackupAt: "2027-01-02T03:04:05.006Z",
          nextRuns: { backup: "waiting" },
          path: secret,
          project: secret,
          keyId: secret,
          lastError: secret,
        }),
      retention: () =>
        Promise.resolve({
          schedule: "daily",
          latestBackup: failed
            ? null
            : { archive: secret, modifiedAt: new Date().toISOString() },
        }),
    },
  } as unknown as AdminDependencies;
  const monitor = createNotificationMonitor(deps);
  await Promise.all([monitor.refresh(), monitor.refresh()]);
  expect(
    store
      .list(owner)
      .map((item) => item.cause)
      .sort(),
  ).toEqual([
    "backup_failed",
    "backup_stale",
    "image_failed",
    "image_withheld",
    "security_fix_missing",
    "storage_low",
    "update_failed",
    "update_withheld",
    "updater_unavailable",
    "worker_unavailable",
  ]);
  expect(db.settings.get("admin_notifications")?.value_json).not.toContain(
    secret,
  );
  expect(store.open("backup_failed")).toMatchObject({
    backupFailure: "insufficient_space",
    nextBackupAt: "2027-01-02T03:04:05.006Z",
  });
  failed = false;
  await createNotificationMonitor(deps).refresh();
  expect(store.list(owner)).toEqual([]);
  expect(store.list(owner, true)).toHaveLength(10);
  expect(db.settings.get("admin_notifications")?.value_json).not.toMatch(
    /backupFailure|nextBackupAt/,
  );
});

it("uses only top-level backup details and preserves the last failure during a retry", () => {
  const { db, store } = fixture();
  const backup = { active: "inactive", result: "exit-code" };
  const nextBackupAt = "2028-02-29T12:00:00.123Z";
  const legacy = backupSignals({
    backup: { ...backup, backupFailure: "key", nextBackupAt },
    nextRuns: { backup: nextBackupAt },
    verification: { backupFailure: "timeout" },
  });
  expect(legacy).toStrictEqual({ backup_failed: true });
  const late = store.beginPoll();
  store.observe(store.beginPoll(), legacy);
  const first = required(store.open("backup_failed"));
  const seen = store.markSeen(owner, first.id);
  const details = { backupFailure: "mismatch", nextBackupAt };
  store.observe(
    store.beginPoll(),
    backupSignals({
      backup,
      ...details,
      nextRuns: { backup: "waiting" },
    }),
  );
  store.observe(late, backupSignals({ backup, backupFailure: "conflict" }));
  for (const unit of [
    { active: "activating", result: "success" },
    { active: "inactive", result: "unknown" },
  ]) {
    store.observe(
      store.beginPoll(),
      backupSignals({
        backup: unit,
        backupFailure: "other",
        nextRuns: { backup: "waiting" },
      }),
    );
  }
  expect(new Notifications(db).list(owner)).toEqual([{ ...seen, ...details }]);
  store.observe(
    store.beginPoll(),
    backupSignals({ backup, backupFailure: "timeout" }),
  );
  expect(store.get(owner, first.id)).toEqual({
    ...seen,
    backupFailure: "timeout",
  });
  store.observe(
    store.beginPoll(),
    backupSignals({
      backup: { active: "inactive", result: "success" },
      ...details,
    }),
  );
  const closed = store.get(owner, first.id);
  expect(closed.closedAt).toBeTruthy();
  expect(closed).toStrictEqual({ ...seen, closedAt: closed.closedAt });
  store.observe(store.beginPoll(), legacy);
  const reopened = required(store.open("backup_failed"));
  expect(reopened.id).not.toBe(first.id);
  expect(reopened.seenAt).toBeNull();
  expect(reopened).not.toHaveProperty("backupFailure");
  expect(reopened).not.toHaveProperty("nextBackupAt");
});

it("requires a valid previous failure classification while a backup is running", () => {
  const nextBackupAt = "2027-02-28T12:34:56.000Z";
  for (const active of ["activating", "active", "deactivating"]) {
    const backup = { active, result: "exit-code" };
    for (const extra of [
      {},
      { nextBackupAt },
      { backupFailure: null },
      { backupFailure: "unknown", nextBackupAt },
      { backupFailure: ["timeout"], nextBackupAt },
      { verification: { backupFailure: "key" } },
    ])
      expect(backupSignals({ backup, ...extra })).toStrictEqual({});
    const signals = backupSignals({
      backup,
      backupFailure: "other",
      nextBackupAt: "waiting",
    });
    expect(signals).toMatchObject({
      backup_failed: true,
      backupFailure: "other",
    });
    expect(signals).not.toHaveProperty("nextBackupAt");
  }
});

it("drops invalid optional details independently at observation, storage and reload", () => {
  const { db, store } = fixture();
  const backup = { active: "failed", result: "timeout" };
  const nextBackupAt = "2027-02-28T12:34:56.000Z";
  for (const bad of [
    "waiting",
    null,
    123,
    [nextBackupAt],
    "2027-02-29T12:34:56.000Z",
    "2027-02-28T12:34:56Z",
    "2027-02-28T12:34:56.000+00:00",
    "2027-02-28T12:34:56.0000Z",
    nextBackupAt + "\nprivate",
  ]) {
    expect(
      backupSignals({ backup, backupFailure: "key", nextBackupAt: bad }),
    ).toStrictEqual({ backup_failed: true, backupFailure: "key" });
  }
  for (const bad of [
    "timeout\nprivate",
    "KEY",
    "__proto__",
    ["key"],
    { key: "private" },
  ])
    expect(
      backupSignals({ backup, backupFailure: bad, nextBackupAt }),
    ).toStrictEqual({ backup_failed: true, nextBackupAt });
  store.observe(store.beginPoll(), {
    backup_failed: true,
    storage_low: true,
    backupFailure: "private",
    nextBackupAt: "private",
  } as unknown as Observations);
  const key = "admin_notifications";
  expect(db.settings.get(key)?.value_json).not.toMatch(
    /private|backupFailure|nextBackupAt/,
  );
  const failed = required(store.open("backup_failed"));
  const storage = required(store.open("storage_low"));
  const state = db.settings.value(key, { versions: {}, entries: [] });
  db.settings.upsert(
    key,
    {
      ...state,
      entries: [
        { ...failed, backupFailure: "private", nextBackupAt, keyId: "private" },
        { ...storage, backupFailure: "key", nextBackupAt },
      ],
    },
    "system",
    failed.openedAt,
  );
  const restarted = new Notifications(db);
  expect(restarted.get(owner, failed.id)).toStrictEqual({
    ...failed,
    nextBackupAt,
  });
  expect(restarted.get({ ...owner, role: "admin" }, storage.id)).toEqual(
    storage,
  );
  restarted.markSeen(owner, failed.id);
  expect(db.settings.get(key)?.value_json).not.toMatch(/private|backupFailure/);
});

it("keeps an outstanding fix open on failed checks and preserves failure state during retries", () => {
  const { store } = fixture();
  store.observe(store.beginPoll(), {
    security_fix_missing: true,
    update_failed: true,
    backup_failed: true,
  });
  store.observe(store.beginPoll(), {
    ...imageSignals({
      ...healthyImage,
      updatePolicy: { lastSecurityCheckStatus: "advisory-check-failed" },
    }),
    ...updateSignals({ ...healthyUpdate, activeOperationId: "retry" }),
    ...backupSignals({ backup: { active: "activating", result: "success" } }),
  });
  expect(
    store
      .list(owner)
      .map((item) => item.cause)
      .sort(),
  ).toEqual([
    "backup_failed",
    "security_check_failed",
    "security_fix_missing",
    "update_failed",
  ]);
  expect(updateSignals(null)).toEqual({ updater_unavailable: true });
  expect(
    imageSignals({
      ...healthyImage,
      updatePolicy: { lastSecurityCheckStatus: "security-update-failed" },
    }),
  ).toMatchObject({ image_failed: true });
  expect(
    updateSignals({
      ...healthyUpdate,
      policyReason: "rollback",
      lastOperationOutcome: "interrupted",
    }),
  ).toMatchObject({ update_failed: true, update_withheld: true });
  expect(updateSignals(healthyUpdate).update_withheld).toBe(false);
  const available = { version: "1.2.0", installable: false };
  expect(
    updateSignals({
      ...healthyUpdate,
      available,
      installed: { version: "1.1.0" },
    }).update_withheld,
  ).toBe(true);
  expect(
    updateSignals({
      ...healthyUpdate,
      available,
      installed: { version: "1.2.0" },
    }).update_withheld,
  ).toBe(false);
  expect(
    imageSignals({
      ...healthyImage,
      lastApplyError: "blocked",
      replacementWithheld: true,
    }),
  ).toMatchObject({ image_withheld: true, image_failed: false });
  store.observe(store.beginPoll(), imageSignals(healthyImage));
  expect(
    store
      .list(owner)
      .map((item) => item.cause)
      .sort(),
  ).toEqual(["backup_failed", "update_failed"]);
});

it("uses the configured backup interval and never infers age from verification or an unknown schedule", () => {
  const latestBackup = { modifiedAt: "2026-12-01T00:00:00.000Z" };
  for (const [schedule, hours] of [
    ["every-12-hours", 12],
    ["daily", 24],
    ["weekly", 168],
  ] as const) {
    const due = Date.parse(latestBackup.modifiedAt) + hours * 2 * 3600000;
    expect(
      retentionSignals({ schedule, latestBackup }, due - 1).backup_stale,
    ).toBe(false);
    expect(retentionSignals({ schedule, latestBackup }, due).backup_stale).toBe(
      true,
    );
  }
  expect(retentionSignals({ schedule: "custom", latestBackup })).toEqual({});
});

const firstAt = "2026-01-01T00:00:00.000Z";
const nextAt = "2026-01-02T00:00:00.000Z";
const target = "private-font-id";
const findings: FontEvidence[] = [
  { cause: "font_update_available", target, at: firstAt, result: "available" },
  {
    cause: "font_license_changed",
    target,
    at: firstAt,
    result: "requires_review",
  },
  {
    cause: "font_security_issue",
    target,
    at: firstAt,
    result: "requires_review",
  },
  { cause: "font_original_damaged", target, at: firstAt, result: "missing" },
  {
    cause: "font_compatibility_changed",
    target,
    at: firstAt,
    result: "changed",
  },
  {
    cause: "font_auto_update_failed",
    target: 1,
    revision: 2,
    result: "failed",
  },
  { cause: "font_auto_repair_failed", target, at: firstAt, result: "failed" },
];

it("filters list, detail and seen by admin role and scopes, including on the legacy prefix", async () => {
  const { db, store } = fixture();
  const details = {
    backupFailure: "conflict",
    nextBackupAt: "2027-01-02T03:04:05.000Z",
  } as const;
  store.observe(store.beginPoll(), {
    storage_low: true,
    backup_failed: true,
    ...details,
    update_failed: true,
    image_failed: true,
    fonts: findings,
  });
  const lookup = (cause: string) =>
    required(store.list(owner).find((item) => item.cause === cause)).id;
  const hidden = lookup("backup_failed");
  const visible = lookup("storage_low");
  const logs = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => {
    logs.mockRestore();
  });
  let role = "admin";
  let scopes = ["admin:system:read"];
  const refreshNotifications = vi.fn(() => Promise.resolve());
  const deps = {
    database: db,
    writeEnabled: true,
    refreshNotifications,
    notificationDelivery: new NotificationDelivery(
      db,
      "https://renderer.example.test",
      () => ({}),
    ),
    apiKeys: {
      authenticate: (_token: string, scope: string) => {
        if (!scopes.includes(scope))
          throw new AppError("FORBIDDEN", "Forbidden", 403);
        return { keyKind: "admin", apiKeyId: "key", userId: "fixture", scopes };
      },
    },
    browserAuth: {
      authenticate: () =>
        Promise.resolve({ user: { role, status: "active", id: "fixture" } }),
      requireMutationCsrf: () => {
        throw new AppError("FORBIDDEN", "Forbidden", 403);
      },
    },
  } as unknown as AdminDependencies;
  vi.spyOn(db.users, "get").mockImplementation(
    () => ({ role, status: "active" }) as never,
  );
  const app = createAdminApp(deps);
  const root = "/admin/api/v1/notifications";
  const call = (suffix = "", method = "GET") =>
    app.request(root + suffix, {
      method,
      headers: { Authorization: "Bearer fixture" },
    });
  role = "user";
  expect((await call()).status).toBe(403);
  expect(refreshNotifications).not.toHaveBeenCalled();
  role = "admin";
  expect(await (await call("?all=true")).json()).toEqual({
    items: [store.get(owner, visible)],
  });
  expect((await call("?all=invalid")).status).toBe(400);
  expect((await call("/" + visible + "/seen", "POST")).status).toBe(403);
  scopes.push("admin:system:write");
  for (const id of [
    hidden,
    lookup("image_failed"),
    lookup("update_failed"),
    ...findings.map((item) => lookup(item.cause)),
  ]) {
    expect((await call("/" + id)).status).toBe(404);
    expect((await call("/" + id + "/seen", "POST")).status).toBe(404);
  }
  expect((await app.request("/admin/v1/notifications/" + hidden)).status).toBe(
    404,
  );
  expect(
    (await app.request(root + "/" + visible + "/seen", { method: "POST" }))
      .status,
  ).toBe(403);
  expect(store.get(owner, visible).seenAt).toBeNull();
  scopes = ["admin:system:write"];
  expect((await call("/" + visible + "/seen", "POST")).status).toBe(404);
  scopes.push(
    "admin:system:read",
    "admin:update:read",
    "admin:tex-environment:read",
  );
  expect((await call("/" + lookup("image_failed"))).status).toBe(200);
  expect((await call("/" + lookup("update_failed"))).status).toBe(200);
  role = "owner";
  expect(await (await call("?all=true")).json()).toMatchObject({
    delivery: [
      { channel: "webhook", enabled: false, pending: 0, failed: false },
      { channel: "smtp", enabled: false, pending: 0, failed: false },
    ],
  });
  const fontId = lookup("font_security_issue");
  expect((await call("/" + fontId + "/seen", "POST")).status).toBe(200);
  expect(store.get(owner, fontId).closedAt).toBeNull();
  const detail = await call("/" + hidden);
  expect(detail.status).toBe(200);
  expect(await detail.json()).toMatchObject(details);
  const marked = await call("/" + hidden + "/seen", "POST");
  expect(marked.status).toBe(200);
  expect(await marked.json()).toMatchObject(details);
  expect(store.get(owner, hidden).seenAt).toBeTruthy();
  deps.writeEnabled = false;
  expect((await call("/" + visible + "/seen", "POST")).status).toBe(503);
  expect((await call("/" + fontId + "/seen", "POST")).status).toBe(503);
});

it("keeps the scope unknown for a first automatic update failure before registration", () => {
  const { store } = fixture();
  store.observe(store.beginPoll(), {
    fonts: [
      {
        cause: "font_auto_update_failed",
        target: 1,
        revision: 1,
        result: "failed",
      },
    ],
  });
  const notice = required(store.list(owner)[0]);
  expect(notice.cause).toBe("font_auto_update_failed");
  expect(notice).not.toHaveProperty("fontScope");
  expect(store.get(owner, notice.id)).not.toHaveProperty("fontScope");
  expect(store.list({ ...owner, role: "admin" })).toEqual([]);
});

it("routes registered fonts by scope without exposing the registration", () => {
  const { db, store } = fixture();
  db.users.insertInvitation({
    id: "fixture",
    role: "owner",
    displayName: "Owner",
    createdBy: "test",
    timestamp: firstAt,
  });
  for (const scope of ["shared", "private"] as const) {
    const id = "registration-" + scope;
    db.raw
      .prepare(
        `INSERT INTO font_versions(id,owner_user_id,scope,origin,version,license_name,license_text,filename,faces_json,sha256,size,charged_bytes,state,created_at)
      VALUES (?, 'fixture', ?, 'manual', '1', 'OFL', 'Terms', 'A.ttf', '[]', printf('%064d',0), 1, 1, 'ready', ?)`,
      )
      .run(id, scope, firstAt);
    store.observe(store.beginPoll(), {
      fonts: [
        {
          cause: "font_original_damaged",
          target: id,
          result: "missing",
          at: firstAt,
        },
      ],
    });
    const notice = required(store.list(owner)[0]);
    expect(notice.fontScope).toBe(scope);
    expect(store.get(owner, notice.id).fontScope).toBe(scope);
    expect(store.markSeen(owner, notice.id).fontScope).toBe(scope);
    expect(JSON.stringify(notice)).not.toContain(id);
  }
  db.raw.exec(`
    INSERT INTO font_update_targets(id, owner_user_id, provider, item_id) VALUES (1,'fixture','debian-main','demo');
    INSERT INTO font_update_operations(id,target_id,revision,type,requested_version,pin_json,started_at,finished_at,status,role,registrations_sha256)
      VALUES ('previous',1,1,'apply','1','{"version":"1"}','date','date','succeeded','active',printf('%064d',0));
    INSERT INTO font_update_registrations VALUES ('previous',0,'registration-shared');
  `);
  store.observe(store.beginPoll(), {
    fonts: [
      {
        cause: "font_auto_update_failed",
        target: 1,
        revision: 2,
        result: "failed",
      },
    ],
  });
  expect(store.list(owner)[0]).toMatchObject({
    cause: "font_auto_update_failed",
    fontScope: "shared",
  });
  expect(store.list({ ...owner, role: "admin" })).toEqual([]);
});

it("keeps each font cause owner-only, including detail, history and shared receipts", () => {
  const { db, store } = fixture();
  const legacy = {
    id: "17f95818-b6d0-42db-a556-f40edb407969",
    cause: "font_unavailable",
    seenAt: firstAt,
    openedAt: firstAt,
    closedAt: null,
  };
  db.settings.upsert(
    "admin_notifications",
    { entries: [legacy], versions: { font_unavailable: 1 } },
    "system",
    firstAt,
  );
  store.observe(store.beginPoll(), { fonts: findings });
  expect(store.get(owner, legacy.id)).toEqual({
    ...legacy,
    severity: "warning",
  });
  const key: AdminActor = {
    ...owner,
    type: "admin_key",
    scopes: ["admin:system:read"],
  };
  expect(store.list(key)).toHaveLength(findings.length + 1);
  for (const actor of [
    { ...key, role: "admin" as const, scopes: ["admin:*"] },
    { ...key, scopes: ["admin:system:write"] },
    { ...owner, role: "admin" as const },
  ]) {
    expect(store.list(actor, true)).toEqual([]);
    for (const { id } of store.list(owner)) {
      expect(() => store.get(actor, id)).toThrow(/not found/);
      expect(() => store.markSeen(actor, id)).toThrow(/not found/);
    }
  }
  for (const [index, issue] of findings.entries()) {
    const item = required(store.list(key).find((i) => i.cause === issue.cause));
    expect(item.severity).toBe(index < 1 ? "info" : "critical");
    store.markSeen(owner, item.id);
  }
  const seen = store.list(owner);
  store.observe(store.beginPoll(), { fonts: findings });
  store.observe(store.beginPoll(), { fonts: [] });
  expect(new Notifications(db).list(owner)).toEqual(seen);
  expect(JSON.stringify(seen)).not.toMatch(/fingerprint|target|private-font/);
  expect(db.settings.get("admin_notifications")?.value_json).not.toContain(
    target,
  );
});

it("resolves only matching evidence and rejects stale results even after explicit action", () => {
  const { store } = fixture();
  const observe = (fonts: FontEvidence[]) =>
    store.observe(store.beginPoll(), { fonts });
  const other = {
    cause: "font_original_damaged",
    target: "other",
    at: firstAt,
    result: "damaged",
  } as const;
  observe([...findings, other]);
  store.observe(store.beginPoll(), {
    font_unavailable: true,
    storage_low: true,
  });
  store.observe(store.beginPoll(), {
    font_unavailable: false,
    storage_low: false,
  });
  observe([
    {
      ...other,
      target,
      at: nextAt,
      result: "reviewed",
    } as unknown as FontEvidence,
  ]);
  expect(store.list(owner)).toHaveLength(findings.length + 1);
  const originals = store.list(owner).filter((i) => i.cause === other.cause);
  expect(originals).toHaveLength(2);
  observe([
    { cause: "font_update_available", target, at: nextAt, result: "applied" },
    { cause: "font_license_changed", target, at: nextAt, result: "reviewed" },
    { cause: "font_security_issue", target, at: nextAt, result: "reviewed" },
    {
      cause: "font_original_damaged",
      target,
      at: nextAt,
      result: "recheck_passed",
    } as unknown as FontEvidence,
    {
      cause: "font_compatibility_changed",
      target,
      at: nextAt,
      result: "recheck_passed",
    },
    {
      cause: "font_auto_update_failed",
      target: 1,
      revision: 2,
      result: "handled",
    },
    { cause: "font_auto_repair_failed", target, at: nextAt, result: "handled" },
  ]);
  observe(findings);
  expect(store.list(owner)).toEqual(originals);
  observe([
    {
      ...other,
      at: nextAt,
      result: "recheck_passed",
    } as unknown as FontEvidence,
  ]);
  expect(store.list(owner)).toEqual(originals);
  observe([{ ...other, at: "2026-01-03T00:00:00.000Z" }]);
  expect(store.list(owner)).toEqual(originals);
});
