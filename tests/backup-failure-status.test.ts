import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  backupMarkers,
  operations,
  readBackupStatus,
  retainedBackup,
  systemctlStatus,
  unit,
  watchBackup,
} from "./fixtures/backup-failure.js";
import {
  backupRecords,
  processIdentity,
  saveWorkRecord,
} from "../deploy/scripts/management-work.mjs";

const systemctl = vi.hoisted(() =>
  vi.fn<(file: string, args: string[]) => string>(),
);
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  execFileSync: systemctl,
}));

const first = "a".repeat(32);
const firstTarget = "backup_create_" + first;
const second = "b".repeat(32);
const third = "c".repeat(32);
const sensitive = "/private/project/user/age1secret";

describe.skipIf(process.platform !== "linux")(
  "internal backup failure status",
  () => {
    let root: string;
    let marker: ReturnType<typeof backupMarkers>;
    let path: string;
    let service: string;
    let legacy: boolean;
    let uid: number;

    beforeEach(async () => {
      root = await fs.mkdtemp(join(tmpdir(), "backup-status-"));
      marker = backupMarkers(root);
      path = backupRecords(root);
      uid = process.geteuid?.() ?? 0;
      legacy = false;
      service = unit("failed", "exit-code", first);
      systemctl.mockImplementation((_file, args) => {
        if (
          legacy &&
          (args[1]?.includes("InvocationID") || args[0] === "list-jobs")
        )
          throw new Error("unsupported");
        return systemctlStatus(args, service);
      });
    });
    afterEach(async () => fs.rm(root, { recursive: true, force: true }));

    const status = () => readBackupStatus(root, uid);
    const failure = async (result = "exit-code") => {
      await marker(first, "start", 10);
      await marker(first, result, 20);
      expect(
        saveWorkRecord(path, "backupFailure", {
          invocationId: first,
          reason: "key",
        }),
      ).toBe(true);
    };

    it("retains a completed failure through a live wait and drops it on success even with a stale record", async () => {
      await failure();
      expect(await status()).toHaveProperty("backupFailure", "key");
      await marker(second, "start", 30);
      service = unit("activating", "success", second);
      const now = new Date().toISOString();
      saveWorkRecord(path, "backup", {
        state: "waiting",
        process: processIdentity(),
        since: now,
        until: now,
        checkedAt: now,
        reasons: ["io_pressure"],
      });
      expect(await status()).toMatchObject({
        backupFailure: "key",
        nextRuns: { backup: "waiting" },
        nextBackupAt: "2030-01-01T02:27:43.000Z",
      });
      service = unit("inactive", "success");
      expect(await status()).not.toHaveProperty("backupFailure");
      await marker(second, "success", 40);
      await marker(third, "start", 50);
      service = unit("activating", "success", third);
      expect(await status()).not.toHaveProperty("backupFailure");
    });

    it("uses the terminal timeout even when the worker recorded another reason", async () => {
      await failure("timeout");
      service = unit("failed", "timeout", first);
      expect(await status()).toHaveProperty("backupFailure", "timeout");
      service = unit("activating", "success", second);
      expect(await status()).toHaveProperty("backupFailure", "timeout");
    });

    it("falls back to the unit on old hosts without trusting unpaired details", async () => {
      await failure();
      legacy = true;
      service = unit("failed", "exit-code");
      expect(await status()).toHaveProperty("backupFailure", "other");
      service = unit("inactive", "timeout");
      expect(await status()).toHaveProperty("backupFailure", "timeout");
      service = unit("inactive", "success");
      expect(await status()).not.toHaveProperty("backupFailure");
    });

    it("never assigns an earlier reason to a different failure or to verification", async () => {
      await failure();
      service = unit("failed", "exit-code", second);
      expect(await status()).toHaveProperty("backupFailure", "other");
      await marker(second, "start", 30);
      await marker(second, "exit-code", 40);
      await marker(third, "start", 50, "verify");
      await marker(third, "timeout", 60, "verify");
      expect(await status()).toHaveProperty("backupFailure", "other");
      saveWorkRecord(path, "backupFailure", {
        invocationId: second,
        reason: "conflict",
      });
      expect(await status()).toHaveProperty("backupFailure", "conflict");
      await marker(second, "success", 41);
      service = unit("activating", "success", third);
      expect(await status()).not.toHaveProperty("backupFailure");
    });

    it("requires a complete create pair and never infers failure from the record alone", async () => {
      saveWorkRecord(path, "backupFailure", {
        invocationId: first,
        reason: "mismatch",
      });
      await marker(first, "start", 10);
      await marker(first, "exit-code", 20, "verify");
      expect(await status()).toHaveProperty("backupFailure", "other");
      service = unit("activating", "success", third);
      expect(await status()).not.toHaveProperty("backupFailure");
      await marker(first, "exit-code", 20);
      expect(await status()).toHaveProperty("backupFailure", "mismatch");
      await marker(second, "success", 30);
      expect(await status()).not.toHaveProperty("backupFailure");
    });

    it("opens one growth notification across polls, read acknowledgement, restart and retry, then resolves on success", async () => {
      await marker(first, "start", 10);
      await marker(first, "exit-code", 20);
      await fs.writeFile(
        path,
        JSON.stringify({
          backupFailure: { invocationId: first, reason: "data_growth" },
        }),
        { mode: 0o640 },
      );
      await fs.chmod(path, 0o640);
      const { owner, sent, restart, store } = watchBackup(status);
      const poll = restart();
      await poll();
      const incident = store.open("backup_failed");
      if (!incident) throw new Error("Missing growth notification");
      const details = {
        backupFailure: "data_growth",
        nextBackupAt: "2030-01-01T02:27:43.000Z",
      };
      expect(incident).toMatchObject(details);
      await poll();
      const seen = store.markSeen(owner, incident.id);
      const resumed = restart();
      await resumed();
      await marker(second, "start", 30);
      for (const phase of ["activating", "active", "deactivating"]) {
        service = unit(phase, "success", second);
        expect(await status()).toMatchObject(details);
        await resumed();
      }
      expect(store.open("backup_failed")).toStrictEqual(seen);
      const base = {
        id: incident.id,
        kind: "backup_failed",
        severity: "critical",
      };
      const opened = {
        ...base,
        state: "opened",
        time: incident.openedAt,
        ...details,
      };
      expect(sent).toStrictEqual({ webhook: [opened], smtp: [opened] });
      await marker(second, "success", 40);
      service = unit("inactive", "success");
      await resumed();
      await resumed();
      expect(store.open("backup_failed")).toBeUndefined();
      const closed = store.get(owner, incident.id);
      expect(closed.closedAt).toBeTruthy();
      const events = [
        opened,
        { ...base, state: "resolved", time: closed.closedAt },
      ];
      expect(sent).toStrictEqual({ webhook: events, smtp: events });
    });

    it.each([
      ["exact invocation", firstTarget, first, first, "data_growth", true],
      ["time only", "backup", first, first, "data_growth", false],
      ["different worker", firstTarget, second, first, "other", false],
      ["different service", firstTarget, first, second, "other", false],
    ] as const)(
      "attributes retained growth only by invocation (%s)",
      async (_scenario, targetId, worker, current, reason, attributed) => {
        service = unit("failed", "exit-code", current);
        const { db, start, iso, restart, sent, store } = retainedBackup(status);
        await marker(first, "start", start);
        await marker(first, "exit-code", start + 20);
        expect(
          saveWorkRecord(path, "backupFailure", {
            invocationId: worker,
            reason: "data_growth",
          }),
        ).toBe(true);
        const now = Date.now();
        vi.setSystemTime((start - 1) * 1000);
        db.audit({
          actorType: "user",
          actorId: "owner",
          action: "backup.create_requested",
          targetType: "system",
          targetId,
          result: "requested",
        });
        vi.setSystemTime(now);
        const poll = restart();
        await poll();
        await poll();
        const history = db.auditLogs.search(operations, [], true);
        expect(history).toMatchObject({
          total: 1,
          items: [
            {
              target_id: targetId,
              actor_id: "owner",
              outcome: "failed",
              completion: { result: "failed", created_at: iso(start + 20) },
            },
          ],
        });
        if (attributed)
          expect(history.items[0]?.completion).toHaveProperty(
            "backupFailure",
            "data_growth",
          );
        else
          expect(JSON.stringify(history)).not.toMatch(
            /backupFailure|data_growth/,
          );
        expect(store.open("backup_failed")).toHaveProperty(
          "backupFailure",
          reason,
        );
        for (const events of Object.values(sent)) {
          expect(events).toHaveLength(1);
          expect(events[0]).toMatchObject({
            state: "opened",
            backupFailure: reason,
          });
        }
      },
    );

    it("rejects missing, damaged, mismatched or revealing details without forwarding any record fields", async () => {
      await failure();
      await fs.unlink(path);
      const fallback = await status();
      expect(fallback).toHaveProperty("backupFailure", "other");
      for (const data of [
        "{",
        "null",
        "[]",
        "{}",
        JSON.stringify({
          backupFailure: { invocationId: first, reason: "key" },
          junk: "x".repeat(65536),
        }),
        ...[
          { invocationId: first, reason: sensitive },
          { invocationId: first, reason: "data_growth " },
          { invocationId: second, reason: "data_growth" },
          { invocationId: first, reason: "data_growth", bytes: 123 },
          { invocationId: first, reason: ["key"] },
          { invocationId: first, reason: "key", message: sensitive },
          { invocationId: second, reason: "key" },
          { invocationId: first + sensitive, reason: "key" },
        ].map((backupFailure) => JSON.stringify({ backupFailure })),
      ]) {
        await fs.writeFile(path, data);
        await fs.chmod(path, 0o640);
        expect(await status()).toEqual(fallback);
      }
    });

    it("rejects an unsafe work record in the shared directory", async () => {
      await failure();
      uid++;
      expect(await status()).toHaveProperty("backupFailure", "other");
      uid--;
      await fs.chmod(path, 0o660);
      expect(await status()).toHaveProperty("backupFailure", "other");
      await fs.chmod(path, 0o640);
      const alternate = join(root, "alternate");
      await fs.link(path, alternate);
      expect(await status()).toHaveProperty("backupFailure", "other");
      await fs.unlink(path);
      await fs.symlink(alternate, path);
      expect(await status()).toHaveProperty("backupFailure", "other");
      saveWorkRecord(path, "backup", { state: "running" });
      expect(await status()).toHaveProperty("backupFailure", "other");
    });
  },
);
