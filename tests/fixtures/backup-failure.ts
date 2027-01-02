import * as fs from "node:fs/promises";
import { join } from "node:path";
import { RendererDatabase } from "@latex-renderer/database";
import { expect, onTestFinished, vi } from "vitest";
import { handleBackupRequest } from "../../deploy/scripts/backup-control.mjs";
import { NotificationDelivery } from "../../apps/admin-api/src/services/notification-delivery.js";
import { createNotificationMonitor } from "../../apps/admin-api/src/services/notification-monitor.js";
import { Notifications } from "../../apps/admin-api/src/services/notifications.js";
import type { DeliveryEvent } from "../../apps/admin-api/src/services/notification-transport.js";
import type {
  AdminActor,
  AdminDependencies,
} from "../../apps/admin-api/src/types.js";
import { changeDelivery } from "../../deploy/scripts/setup-notifications.mjs";

const timer =
  "LoadState=loaded\nUnitFileState=enabled\nActiveState=active\nNextElapseUSecRealtime=Tue 2030-01-01 02:27:43 UTC\n";
export const unit = (active: string, result: string, id = "") =>
  `ActiveState=${active}\nResult=${result}\nInvocationID=${id}\n`;

export function systemctlStatus(args: string[], service: string) {
  if (args[0] === "list-jobs") return "";
  if (args.at(-1) === "latex-renderer-backup.timer") return timer;
  if (args.at(-1) === "latex-renderer-backup.service") return service;
  return unit("inactive", "success");
}

export function readBackupStatus(root: string, uid = process.geteuid?.() ?? 0) {
  return handleBackupRequest("status\n", {
    receiptPath: join(root, "latest.json"),
    coordinationDirectory: root,
    now: new Date("2029-01-01T00:00:00Z"),
    fs: {
      ...fs,
      readFile: ((file: string) => {
        if (file === "/etc/passwd")
          return Promise.resolve(
            `latex-renderer-backup:x:${uid}:1::/:/bin/false\n`,
          );
        return Promise.reject(new Error("Unexpected read"));
      }) as unknown as typeof fs.readFile,
    },
  });
}

export function backupMarkers(root: string) {
  return async (id: string, result: string, time: number, type = "create") => {
    const file = join(root, `audit-${type}-${id}-${result}`);
    await fs.writeFile(file, "");
    await fs.utimes(file, time, time);
  };
}

export const operations = {
  page: 1,
  pageSize: 10,
  view: "operations",
} as const;

export function retainedBackup(status: () => Promise<unknown>) {
  // SQLite uses its own clock for the 45-second scheduled request grace
  // period. Keep both starts older than that and inside even one day's retention.
  const now = Math.min(Date.now(), Date.parse("2029-01-01T00:00:00Z"));
  const start = Math.floor(now / 1000) - 600;
  return {
    ...watchBackup(status, new Date(now)),
    start,
    iso: (seconds: number) => new Date(seconds * 1000).toISOString(),
  };
}

export function watchBackup(
  status: () => Promise<unknown>,
  now = new Date("2029-01-01T00:00:00Z"),
) {
  const db = new RendererDatabase(":memory:");
  onTestFinished(() => {
    vi.useRealTimers();
    db.close();
  });
  db.migrate();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  const owner: AdminActor = {
    role: "owner",
    type: "user",
    id: "owner",
    userId: "owner",
  };
  const webhook = changeDelivery(
    {},
    {
      action: "set",
      channel: "webhook",
      kinds: ["backup_failed"],
      destination: {
        url: "https://hooks.example.test/events",
        key: "x".repeat(40),
      },
    },
  );
  const settings = changeDelivery(webhook, {
    action: "set",
    channel: "smtp",
    kinds: ["backup_failed"],
    destination: {
      host: "mail.example.test",
      port: 465,
      from: "alerts@example.test",
      to: "owner@example.test",
    },
  });
  const sent: Record<"webhook" | "smtp", DeliveryEvent[]> = {
    webhook: [],
    smtp: [],
  };
  const verifyLatest = vi.fn<() => Promise<object>>().mockResolvedValue({});
  const restart = () => {
    const delivery = new NotificationDelivery(
      db,
      "https://renderer.example.test",
      () => settings,
      (_settings, channel, event) => {
        sent[channel].push(event);
        return Promise.resolve();
      },
    );
    const readStatus = vi.fn(status);
    const monitor = createNotificationMonitor({
      database: db,
      notificationDelivery: delivery,
      storageRoot: "/",
      minFreeStorageBytes: 100,
      readFreeStorageBytes: () => 500,
      backupControls: {
        status: readStatus,
        verifyLatest,
        retention: () =>
          Promise.resolve({
            schedule: "daily",
            latestBackup: { modifiedAt: new Date().toISOString() },
          }),
      },
    } as unknown as AdminDependencies);
    return async (catchUp = false) => {
      vi.setSystemTime(Date.now() + 60_000);
      readStatus.mockClear();
      await monitor.refresh(catchUp);
      expect(readStatus).toHaveBeenCalledTimes(1);
      await delivery.tick();
      expect(delivery.status().map((target) => target.pending)).toEqual([0, 0]);
    };
  };
  const store = new Notifications(db);

  return { db, owner, sent, restart, store, verifyLatest };
}
