import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RendererDatabase } from "@latex-renderer/database";
import { withRetirementExclusion } from "../packages/database/src/font-retirement-exclusion.js";
import {
  acquireBackupRun,
  withExclusiveBackupRun,
} from "../deploy/scripts/backup-run-lock.mjs";
import {
  protectBackupSources,
  withBackupProtection,
} from "../deploy/scripts/backup-source-protection.mjs";
import {
  backupRecords,
  readWorkRecords,
} from "../deploy/scripts/management-work.mjs";
import { readableBackupPath } from "./fixtures/readable-backup.js";

const fixture = resolve("tests/fixtures/backup-run-lock.mjs");
const script = resolve("deploy/scripts/backup.mjs");

describe.runIf(process.platform === "linux")("backup creation flock", () => {
  let root: string;
  let directory: string;
  let handle: FileHandle;
  const file = (name: string) => join(root, name);
  const trusted = () => ({
    handle,
    rootUid: statSync(root).uid,
    gid: statSync(root).gid,
  });
  const exclusive = () =>
    withExclusiveBackupRun(directory, trusted(), () => true);
  const record = () => readWorkRecords(backupRecords(directory)).backup;

  beforeEach(async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "backup-run-")));
    directory = file("coordination");
    mkdirSync(directory);
    chmodSync(directory, 0o2770);
    handle = await open(directory, "r");
  });
  afterEach(async () => {
    await handle.close();
    rmSync(root, { recursive: true, force: true });
  });

  it("shares creation across writers and never waits for them under the snapshot guard", async () => {
    writeFileSync(join(directory, "snapshot.lock"), "");
    const first = await acquireBackupRun(directory);
    try {
      const second = await acquireBackupRun(directory);
      try {
        await first.release();
        await withBackupProtection(directory, async (ids) => {
          expect(ids).toEqual(new Set());
          expect(await exclusive()).toBeUndefined();
        });
      } finally {
        await second.release();
      }
    } finally {
      await first.release();
    }
    let saved: (() => boolean) | undefined;
    await expect(
      withExclusiveBackupRun(directory, trusted(), async (current) => {
        saved = current;
        expect(await exclusive()).toBeUndefined();
        expect(current()).toBe(true);
        throw new Error("rollback");
      }),
    ).rejects.toThrow("rollback");
    expect(saved?.()).toBe(false);
    expect(await exclusive()).toBe(true);
    expect(readdirSync(directory)).toEqual(["snapshot.lock"]);
  });

  it("skips unknown rollout, missing paths, wrong ownership, unsafe modes and aliases", async () => {
    const use = vi.fn();
    await withExclusiveBackupRun(directory, undefined, use);
    await withExclusiveBackupRun(undefined, trusted(), use);
    await withExclusiveBackupRun(file("missing"), trusted(), use);
    await withExclusiveBackupRun(
      directory,
      { ...trusted(), gid: trusted().gid + 1 },
      use,
    );
    chmodSync(directory, 0o770);
    await withExclusiveBackupRun(directory, trusted(), use);
    chmodSync(directory, 0o2770);
    chmodSync(root, 0o777);
    await withExclusiveBackupRun(directory, trusted(), use);
    chmodSync(root, 0o700);
    symlinkSync(directory, file("alias"));
    await withExclusiveBackupRun(file("alias"), trusted(), use);
    await expect(acquireBackupRun(file("alias"))).rejects.toThrow();
    expect(use).not.toHaveBeenCalled();
    expect(readdirSync(directory)).toEqual([]);
    expect(existsSync(file("missing"))).toBe(false);
  });

  it("cannot detect a legacy copy that only holds an ID lease", async () => {
    const id = "source_" + "a".repeat(32);
    const legacy = await protectBackupSources(directory, () => [{ id }]);
    try {
      // A bare flock can succeed. Without confirmed rollout the adapter
      // must skip, and even after rollout it must still scan leases.
      expect(await exclusive()).toBe(true);
      const use = vi.fn();
      await withExclusiveBackupRun(directory, undefined, use);
      expect(use).not.toHaveBeenCalled();
      const ids = await withBackupProtection(directory, (leased) => leased);
      expect(ids).toEqual(new Set([id]));
    } finally {
      await legacy.release();
    }
  });

  it("rejects a replacement even when the old writer's directory is no longer named", async () => {
    const writer = await acquireBackupRun(directory);
    try {
      renameSync(directory, file("old"));
      mkdirSync(directory);
      chmodSync(directory, 0o2770);
      expect(await exclusive()).toBeUndefined();
    } finally {
      await writer.release();
    }
    renameSync(directory, file("replacement"));
    renameSync(file("old"), directory);
    const checked = await withExclusiveBackupRun(
      directory,
      trusted(),
      (current) => {
        expect(current()).toBe(true);
        renameSync(directory, file("old"));
        renameSync(file("replacement"), directory);
        expect(current()).toBe(false);
        return true;
      },
    );
    expect(checked).toBe(true);
  });

  function start(overrides: NodeJS.ProcessEnv = {}) {
    const databasePath = file("renderer.sqlite3");
    const database = new RendererDatabase(databasePath);
    try {
      database.migrate();
    } finally {
      database.close();
    }
    mkdirSync(file("backups"));
    const child = spawn(
      process.execPath,
      ["--import", fixture, script, "--create-only"],
      {
        cwd: root,
        env: {
          PATH: readableBackupPath(root),
          TMPDIR: root,
          HOST_READINGS_DIRECTORY: root,
          IMAGE_MANAGER_STATE_ROOT: file("images"),
          DATABASE_PATH: databasePath,
          STORAGE_ROOT: root,
          BACKUP_DIRECTORY: file("backups"),
          BACKUP_SOURCE_COORDINATION_DIR: directory,
          BACKUP_AGE_RECIPIENT_FILE: file("recipient"),
          BACKUP_UPLOAD_EXECUTABLE: process.execPath,
          BACKUP_UPLOAD_ARGS_JSON: JSON.stringify([fixture, "upload"]),
          ...overrides,
        },
        stdio: ["ignore", "ignore", "pipe"],
        timeout: 20_000,
        killSignal: "SIGKILL",
      },
    );
    const closed = once(child, "close");
    let errors = "";
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      errors += chunk;
    });
    return { child, closed, errors: () => errors };
  }

  function waitForFile(name: string) {
    return vi.waitFor(() => expect(existsSync(file(name))).toBe(true), {
      timeout: 10_000,
    });
  }

  it("waits outside creation, then reads the latest profile after contention clears", async () => {
    writeFileSync(file("timer-stamp"), "");
    writeFileSync(
      file("io"),
      "some avg10=95.00\nfull avg10=90.00 avg60=90.00\n",
    );
    const profile = file("profile");
    writeFileSync(profile, "BACKUP_TEMPORARY_RESERVE_BYTES=-1\n");
    const { child, closed, errors } = start({
      BACKUP_PREFLIGHT_PROFILE: profile,
    });
    try {
      await vi.waitFor(() => expect(record()?.state).toBe("waiting"), {
        timeout: 10_000,
      });
      const held = await withExclusiveBackupRun(
        directory,
        trusted(),
        async () => {
          child.kill("SIGCONT");
          await waitForFile("contended");
          expect(record()?.state).toBe("waiting");
          expect(readdirSync(file("backups"))).toEqual([]);
          writeFileSync(profile, "");
          return true;
        },
      );
      expect(held).toBe(true);
      expect(await closed, errors()).toEqual([0, null]);
      expect(record()?.state).toBe("finished");
      expect(readFileSync(file("commands"), "utf8").trim().split("\n")).toEqual(
        [
          "running",
          "/usr/bin/prlimit",
          "tar",
          "/usr/bin/tar",
          "age",
          process.execPath,
          "finished",
        ],
      );
      expect(await exclusive()).toBe(true);
    } finally {
      child.kill("SIGKILL");
      await closed;
    }
  });

  it("releases on preflight failure and leaves no persistent lock file", async () => {
    const { closed, errors } = start({ BACKUP_TEMPORARY_RESERVE_BYTES: "-1" });
    expect(await closed).toEqual([1, null]);
    expect(errors()).toContain("BACKUP_TEMPORARY_RESERVE_BYTES");
    expect(record()?.state).toBe("finished");
    expect(await exclusive()).toBe(true);
    expect(readdirSync(directory)).toEqual(["management-backup.json"]);
  });

  it("releases on parent death before the snapshot without trusting the stale record", async () => {
    writeFileSync(join(directory, "snapshot.lock"), "");
    await withBackupProtection(directory, async (ids) => {
      expect(ids).toEqual(new Set());
      const { child, closed } = start();
      try {
        await vi.waitFor(() => expect(record()?.state).toBe("running"), {
          timeout: 10_000,
        });
        expect(await exclusive()).toBeUndefined();
      } finally {
        child.kill("SIGKILL");
        await closed;
      }
      expect(record()?.state).toBe("running");
      expect(await exclusive()).toBe(true);
    });
  });

  it.each(["inherit", "close", "standalone"])(
    "checks the surviving upload process with %s descriptors",
    async (mode) => {
      // A failed record replacement cannot release the kernel lock.
      mkdirSync(backupRecords(directory) + ".tmp");
      const standalone = mode === "standalone";
      const { child, closed } = start({
        UPLOAD_MODE: mode,
        BACKUP_SOURCE_COORDINATION_DIR: standalone ? undefined : directory,
      });
      try {
        await waitForFile("uploading");
        expect(record()).toBeUndefined();
        expect(await exclusive()).toBe(standalone ? true : undefined);
        child.kill("SIGKILL");
        expect(await closed).toEqual([null, "SIGKILL"]);
        // A program closing its inherited fd or a nonparticipating writer
        // demonstrates why successful exclusion alone cannot permit retirement.
        expect(await exclusive()).toBe(mode === "inherit" ? undefined : true);
        expect(existsSync(file("uploaded"))).toBe(false);
        const report = vi.fn();
        const transaction = vi.fn(() => "unexpected");
        expect(
          await withRetirementExclusion(
            directory,
            {
              applicationState: () => undefined,
              backupEvidence: () =>
                Promise.resolve({
                  trusted: trusted(),
                  backupUid: statSync(root).uid,
                  legacyWritersExited: () => true,
                  allWritersParticipate: () => !standalone,
                  uploadProtected: () => mode === "inherit",
                  latestFinished: () => undefined,
                }),
              onBackupDeferral: report,
            },
            transaction,
          ),
        ).toBe("blocked");
        expect(transaction).not.toHaveBeenCalled();
        expect(report.mock.calls).toEqual([
          [
            standalone
              ? "writers_unknown"
              : mode === "close"
                ? "upload_protection_unknown"
                : "exclusion_unavailable",
          ],
        ]);
      } finally {
        writeFileSync(file("finish"), "");
        child.kill("SIGKILL");
        await closed;
        if (existsSync(file("uploading"))) await waitForFile("uploaded");
      }
      await vi.waitFor(async () => expect(await exclusive()).toBe(true), {
        timeout: 5000,
      });
    },
  );
});
