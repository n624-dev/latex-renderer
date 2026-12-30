import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RendererDatabase } from "@latex-renderer/database";
import { runPostBackupRetention } from "../deploy/scripts/backup-retention.mjs";
import {
  protectBackupSources,
  withBackupLeaseState,
  withBackupProtection,
} from "../deploy/scripts/backup-source-protection.mjs";
import {
  backupIsRunning,
  backupRecords,
  processIdentity,
  readWorkRecords,
  saveWorkRecord,
} from "../deploy/scripts/management-work.mjs";
import { acquireMutationLockOnHandle } from "../deploy/scripts/mutation-lock.mjs";
import { readableBackupPath } from "./fixtures/readable-backup.js";
import { blob, unpackedRegistration } from "./helpers/font-evidence.js";

const probe = resolve("tests/fixtures/backup-retirement-probe.mjs");
const create = resolve("deploy/scripts/backup.mjs");

describe.runIf(process.platform === "linux")("B19 backup coverage", () => {
  let root: string;
  let coordination: string;
  let records: string;
  let env: NodeJS.ProcessEnv;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "backup-retirement-"));
    coordination = join(root, "coordination");
    records = backupRecords(coordination);
    mkdirSync(coordination);
    writeFileSync(join(coordination, "snapshot.lock"), "");
    mkdirSync(join(root, "backups"));
    env = {
      PATH: readableBackupPath(root),
      TMPDIR: root,
      DATABASE_PATH: join(root, "renderer.sqlite3"),
      STORAGE_ROOT: root,
      BACKUP_DIRECTORY: join(root, "backups"),
      BACKUP_SOURCE_COORDINATION_DIR: coordination,
      INVOCATION_ID: "a".repeat(32),
      BACKUP_AGE_RECIPIENT_FILE: join(root, "recipient"),
      BACKUP_UPLOAD_EXECUTABLE: process.execPath,
      BACKUP_UPLOAD_ARGS_JSON: JSON.stringify([probe, "upload"]),
    };
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  function run(overrides: NodeJS.ProcessEnv = {}) {
    return spawnSync(
      process.execPath,
      ["--import", probe, create, "--create-only"],
      {
        env: { ...env, ...overrides },
        cwd: root,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 15_000,
      },
    );
  }

  function expectRunLockAvailable() {
    const result = spawnSync(
      "/usr/bin/flock",
      ["--exclusive", "--nonblock", coordination, "/usr/bin/true"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 2000 },
    );
    expect(result.status, result.error?.message ?? result.stderr).toBe(0);
  }

  function failPreflight() {
    const child = run({
      BACKUP_TEMPORARY_RESERVE_BYTES: "-1",
      INVOCATION_ID: "b".repeat(32),
    });
    expect(child.status, child.stderr).toBe(1);
    expect(child.stderr).toContain("BACKUP_TEMPORARY_RESERVE_BYTES");
    expectRunLockAvailable();
    const record = readWorkRecords(records).backup;
    expect(record).toMatchObject({
      state: "finished",
      process: { pid: child.pid },
    });
    return record;
  }

  it("allows a different process to start and fail preflight inside a clear snapshot scan", async () => {
    await withBackupProtection(coordination, (ids) => {
      expect(ids).toEqual(new Set());
      expect(readWorkRecords(records)).toEqual({});
      expect(backupIsRunning(coordination)).toBe(false);
      failPreflight();
      expect(backupIsRunning(coordination)).toBe(false);
    });
  });

  it("can lose a live owner's record to a second writer", () => {
    expect(
      saveWorkRecord(records, "backup", {
        state: "running",
        process: processIdentity(),
      }),
    ).toBe(true);
    expect(backupIsRunning(coordination)).toBe(true);
    failPreflight();
    expect(backupIsRunning(coordination)).toBe(false);
  });

  it("still detects an empty legacy lease when the run lock is free", async () => {
    const lease = await protectBackupSources(coordination, () => []);
    try {
      const scanned = await withBackupLeaseState(coordination, (state) => {
        expectRunLockAvailable();
        expect(state).toEqual({
          hasActiveLease: true,
          protectedIds: new Set(),
        });
        expect(backupIsRunning(coordination)).toBe(false);
        return true;
      });
      expect(scanned).toBe(true);
    } finally {
      await lease.release();
    }
  });

  it.each(["writable", "missing", "stale"])(
    "shares the run lock through creation and releases it before separate retention with a %s record",
    async (scenario) => {
      const databasePath = join(root, "renderer.sqlite3");
      const db = new RendererDatabase(databasePath);
      try {
        db.migrate();
        const { row, record, contents } = unpackedRegistration();
        db.users.insertInvitation({
          id: row.userId,
          email: null,
          displayName: "Backup owner",
          role: "user",
          createdBy: "test",
          timestamp: new Date().toISOString(),
        });
        db.fonts.reserve(row, record);
        db.fonts.finish(row.id, "ready");
        mkdirSync(join(root, "fonts"));
        for (const text of contents)
          writeFileSync(join(root, "fonts", blob(text).sha256), text);
      } finally {
        db.close();
      }
      const previous = scenario === "stale" ? failPreflight() : undefined;
      // A directory at the temporary name makes replacement fail even as root.
      if (scenario !== "writable") mkdirSync(records + ".tmp");
      const result = run();
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain("backup.completed");
      expectRunLockAvailable();
      const running = scenario === "writable";
      const state = running
        ? "running"
        : scenario === "missing"
          ? null
          : "finished";
      expect(
        readFileSync(join(coordination, "observations"), "utf8")
          .trim()
          .split("\n"),
      ).toEqual(
        [
          "preflight",
          "copy",
          "encryption",
          "publication",
          "upload",
          "cleanup",
        ].map((phase) => JSON.stringify([phase, state, running])),
      );
      const finished = readWorkRecords(records).backup;
      if (running)
        expect(finished).toMatchObject({
          state: "finished",
          process: { pid: result.pid },
        });
      else expect(finished).toEqual(previous);
      expect(backupIsRunning(coordination)).toBe(false);

      // ExecStartPost takes the verification directory lock in another invocation.
      const verification = join(root, "verification");
      mkdirSync(verification);
      let observed = false;
      const retention = await runPostBackupRetention({
        databasePath,
        directory: join(root, "backups"),
        receiptPath: join(verification, "latest.json"),
        log: () => {},
        async writeState() {
          await expect(
            acquireMutationLockOnHandle(await open(verification, "r")),
          ).rejects.toMatchObject({ code: "MUTATION_LOCK_BUSY" });
          await withBackupProtection(coordination, (ids) => {
            expectRunLockAvailable();
            expect(ids).toEqual(new Set());
            expect(readWorkRecords(records).backup).toEqual(finished);
            expect(backupIsRunning(coordination)).toBe(false);
            observed = true;
          });
        },
      });
      expect(retention.status).toBe("succeeded");
      expect(observed).toBe(true);
    },
  );
});
