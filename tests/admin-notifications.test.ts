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
import { Notifications } from "../apps/admin-api/src/services/notifications.js";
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
          },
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
  failed = false;
  await createNotificationMonitor(deps).refresh();
  expect(store.list(owner)).toEqual([]);
  expect(store.list(owner, true)).toHaveLength(10);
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

it("filters list, detail and seen by admin role and scopes, including on the legacy prefix", async () => {
  const { db, store } = fixture();
  store.observe(store.beginPoll(), {
    storage_low: true,
    backup_failed: true,
    update_failed: true,
    image_failed: true,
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
  for (const id of [hidden, lookup("image_failed"), lookup("update_failed")]) {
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
  expect((await call("/" + hidden)).status).toBe(200);
  expect((await call("/" + hidden + "/seen", "POST")).status).toBe(200);
  expect(store.get(owner, hidden).seenAt).toBeTruthy();
  deps.writeEnabled = false;
  expect((await call("/" + visible + "/seen", "POST")).status).toBe(503);
});
