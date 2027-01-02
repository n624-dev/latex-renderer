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
import { UpdaterSlots } from "../deploy/scripts/updater-slots.mjs";
import { withRetirementExclusion } from "../packages/database/src/font-retirement-exclusion.js";
import {
  acquireBackupRun,
  saveBackupProgress,
  withExclusiveBackupRun,
} from "../deploy/scripts/backup-run-lock.mjs";
import { acquireMutationLockOnHandle } from "../deploy/scripts/mutation-lock.mjs";
import {
  protectBackupSources,
  withBackupProtection,
} from "../deploy/scripts/backup-source-protection.mjs";
import {
  backupRecords,
  readWorkRecords,
  saveWorkRecord,
} from "../deploy/scripts/management-work.mjs";
import { readableBackupPath } from "./fixtures/readable-backup.js";

const fixture = resolve("tests/fixtures/backup-run-lock.mjs");
const script = resolve("deploy/scripts/backup.mjs");

describe.runIf(process.platform === "linux")("backup creation flock", () => {
  let root: string;
  let directory: string;
  let handle: FileHandle;
  let commandPath: string;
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
    commandPath = readableBackupPath(root);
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
    if (!existsSync(databasePath)) {
      const database = new RendererDatabase(databasePath);
      try {
        database.migrate();
      } finally {
        database.close();
      }
      mkdirSync(file("backups"));
    }
    const child = spawn(
      process.execPath,
      ["--import", fixture, script, "--create-only"],
      {
        cwd: root,
        env: {
          PATH: commandPath,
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
      INVOCATION_ID: "a".repeat(32),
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
      expect(record()?.archiveReady).toMatchObject({
        invocationId: "a".repeat(32),
        readersExited: true,
        slotId: null,
        archive: readdirSync(file("backups")).find((name) =>
          name.endsWith(".tar.age"),
        ),
      });
      expect(readFileSync(file("commands"), "utf8").trim().split("\n")).toEqual(
        [
          "running",
          "/usr/bin/prlimit",
          "tar",
          "/usr/bin/tar",
          "age",
          "published",
          "upload",
          "finished",
        ],
      );
      expect(await exclusive()).toBe(true);
    } finally {
      child.kill("SIGKILL");
      await closed;
    }
  });

  it("replaces a legacy finish with the next managed archive, deployment and locked directory", async () => {
    const invocationId = "c".repeat(32);
    const slotId = "d".repeat(64);
    const slots = new UpdaterSlots(file("updater"));
    await slots.initialize();
    await slots.save({
      schemaVersion: 1,
      current: slotId,
      candidate: null,
      previous: null,
      pending: null,
    });
    expect(statSync(slots.root).mode & 0o777).toBe(0o755);
    expect(statSync(file("updater/state.json")).mode & 0o777).toBe(0o644);
    const path = backupRecords(directory);
    expect(
      saveWorkRecord(path, "backup", { state: "finished", trigger: null }),
    ).toBe(true);
    expect(
      saveWorkRecord(path, "backupFailure", {
        invocationId: "b".repeat(32),
        reason: "other",
      }),
    ).toBe(true);
    expect(record()?.archiveReady).toBeUndefined();
    const { closed, errors } = start({
      INVOCATION_ID: invocationId,
      BACKUP_UPLOAD_EXECUTABLE: undefined,
    });
    expect(await closed, errors()).toEqual([0, null]);
    const pin = await handle.stat({ bigint: true });
    const release = statSync(root, { bigint: true });
    const saved = record()?.archiveReady;
    expect(statSync(path).mode & 0o777).toBe(0o640);
    expect(readWorkRecords(path).backupFailure).toBeUndefined();
    expect(saved).toMatchObject({
      invocationId,
      readersExited: true,
      generation: "",
      slotId,
      archive: readdirSync(file("backups")).find((name) =>
        name.endsWith(".tar.age"),
      ),
      directory: [String(pin.dev), String(pin.ino)],
    });
    expect(saved?.release.slice(0, 2)).toEqual([
      String(release.dev),
      String(release.ino),
    ]);
    expect(saved?.release[2]).toMatch(/^\d+$/);
    expect(saved?.archive).toMatch(/\.tar\.age$/);
    expect(
      readFileSync(file("commands"), "utf8").trim().split("\n").slice(-2),
    ).toEqual(["published", "finished"]);
  });

  it("records an unconfirmed reading if another process remains before upload", async () => {
    const { closed, errors } = start({
      INVOCATION_ID: "d".repeat(32),
      EXTRA_MEMBER: "1",
    });
    expect(await closed, errors()).toEqual([0, null]);
    expect(record()?.archiveReady?.readersExited).toBe(false);
    expect(readFileSync(file("commands"), "utf8")).toContain(
      "published\nupload\nfinished",
    );
  });

  it("only finishes the same process start under the work file lock", async () => {
    const path = backupRecords(directory);
    const owner = { pid: process.pid, start: "234" };
    const active = { state: "running", process: owner } as const;
    const failure = { invocationId: "b".repeat(32), reason: "key" } as const;
    expect(saveWorkRecord(path, "backupFailure", failure)).toBe(true);
    expect(await saveBackupProgress(path, active, { claim: true })).toBe(true);
    const finish = (start: string) =>
      saveBackupProgress(
        path,
        { state: "finished", process: { ...owner, start } },
        { failure: null },
      );
    const lock = await acquireMutationLockOnHandle(await open(path, "r"));
    try {
      expect(await finish(owner.start)).toBe(false);
    } finally {
      await lock.release();
    }
    expect(await finish("123")).toBe(false);
    expect(readWorkRecords(path)).toEqual({
      backup: active,
      backupFailure: failure,
    });
    expect(await finish(owner.start)).toBe(true);
    expect(readWorkRecords(path)).toEqual({
      backup: { state: "finished", process: owner },
    });
  });

  it.each(["success", "failure"])(
    "does not let late upload %s replace a newer creation or its outcome",
    async (mode) => {
      const old = start({
        INVOCATION_ID: "a".repeat(32),
        UPLOAD_MODE: mode,
      });
      try {
        await waitForFile("uploading");
        expect(record()?.archiveReady?.readersExited).toBe(true);
        expect(await exclusive()).toBe(true);
        const invocationId = "b".repeat(32);
        const failNext = mode === "success";
        const next = start({
          INVOCATION_ID: invocationId,
          BACKUP_UPLOAD_EXECUTABLE: undefined,
          ...(failNext && { BACKUP_TEMPORARY_RESERVE_BYTES: "-1" }),
        });
        expect(await next.closed, next.errors()).toEqual([
          failNext ? 1 : 0,
          null,
        ]);
        const path = backupRecords(directory);
        const saved = readWorkRecords(path);
        expect(saved.backup?.state).toBe("finished");
        expect(saved.backup?.process?.pid).toBe(next.child.pid);
        if (failNext) {
          expect(saved.backupFailure).toEqual({
            invocationId,
            reason: "other",
          });
          expect(saved.backup?.archiveReady).toBeUndefined();
        } else {
          expect(saved.backupFailure).toBeUndefined();
          expect(saved.backup?.archiveReady?.invocationId).toBe(invocationId);
        }
        const inode = statSync(path).ino;
        writeFileSync(file("finish"), "");
        expect(await old.closed, old.errors()).toEqual([
          failNext ? 0 : 1,
          null,
        ]);
        expect(existsSync(file("uploaded"))).toBe(true);
        expect(readWorkRecords(path)).toEqual(saved);
        expect(statSync(path).ino).toBe(inode);
      } finally {
        writeFileSync(file("finish"), "");
        await old.closed;
      }
    },
  );

  it("keeps the new writer's running state when the old sender exits during creation", async () => {
    const old = start({
      INVOCATION_ID: "a".repeat(32),
      UPLOAD_MODE: "success",
    });
    try {
      await waitForFile("uploading");
      await withBackupProtection(directory, async () => {
        const next = start({ INVOCATION_ID: "b".repeat(32) });
        try {
          await vi.waitFor(
            () => expect(record()?.process?.pid).toBe(next.child.pid),
            { timeout: 10000 },
          );
          const active = record();
          expect(active?.state).toBe("running");
          expect(active?.archiveReady).toBeUndefined();
          writeFileSync(file("finish"), "");
          expect(await old.closed, old.errors()).toEqual([0, null]);
          expect(record()).toEqual(active);
          expect(await exclusive()).toBeUndefined();
        } finally {
          next.child.kill("SIGKILL");
          await next.closed;
        }
      });
    } finally {
      writeFileSync(file("finish"), "");
      await old.closed;
    }
  });

  it("releases on preflight failure and leaves no persistent lock file", async () => {
    const { closed, errors } = start({
      BACKUP_TEMPORARY_RESERVE_BYTES: "-1",
      INVOCATION_ID: "b".repeat(32),
    });
    expect(await closed).toEqual([1, null]);
    expect(errors()).toContain("BACKUP_TEMPORARY_RESERVE_BYTES");
    expect(record()?.state).toBe("finished");
    expect(record()?.archiveReady).toBeUndefined();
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
        expect(record()?.archiveReady).toBeUndefined();
        expect(await exclusive()).toBeUndefined();
      } finally {
        child.kill("SIGKILL");
        await closed;
      }
      expect(record()?.state).toBe("running");
      expect(await exclusive()).toBe(true);
    });
  });

  it("keeps creation locked while encryption survives its coordinator", async () => {
    const { child, closed } = start({
      INVOCATION_ID: "c".repeat(32),
      HOLD_ENCRYPTION: "1",
    });
    try {
      await waitForFile("encrypting");
      child.kill("SIGKILL");
      expect(await closed).toEqual([null, "SIGKILL"]);
      expect(record()?.state).toBe("running");
      expect(record()?.archiveReady).toBeUndefined();
      expect(await exclusive()).toBeUndefined();
    } finally {
      writeFileSync(file("finish"), "");
      child.kill("SIGKILL");
      await closed;
      if (existsSync(file("encrypting"))) await waitForFile("encrypted");
    }
    await vi.waitFor(async () => expect(await exclusive()).toBe(true), {
      timeout: 5000,
    });
  });

  it.each(["managed", "missing", "standalone"])(
    "releases creation before a surviving %s upload without trusting a missing record",
    async (mode) => {
      if (mode === "missing") mkdirSync(backupRecords(directory) + ".tmp");
      const standalone = mode === "standalone";
      const invocationId = "a".repeat(32);
      const { child, closed } = start({
        INVOCATION_ID: invocationId,
        UPLOAD_MODE: mode,
        BACKUP_SOURCE_COORDINATION_DIR: standalone ? undefined : directory,
      });
      try {
        await waitForFile("uploading");
        if (mode === "managed") {
          expect(record()).toMatchObject({
            state: "running",
            archiveReady: { invocationId, readersExited: true },
          });
          expect(readdirSync(file("backups"))).toContain(
            record()?.archiveReady?.archive,
          );
        } else expect(record()).toBeUndefined();
        expect(await exclusive()).toBe(true);
        child.kill("SIGKILL");
        expect(await closed).toEqual([null, "SIGKILL"]);
        expect(await exclusive()).toBe(true);
        expect(existsSync(file("uploaded"))).toBe(false);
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
                  creationReadersExited: () => true,
                  latestFinished: () => undefined,
                }),
            },
            transaction,
          ),
        ).toBe("blocked");
        expect(transaction).not.toHaveBeenCalled();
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
