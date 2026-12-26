import { spawn } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  backupIsRunning,
  backupRecords,
  backupTimerTrigger,
  backupWasRequested,
  cleanupRecords,
  createStartCheck,
  decideStart,
  imageOperationIsRunning,
  imageRecords,
  processIdentity,
  readPsiLimits,
  readWorkRecords,
  requestWaitingBackup,
  saveWorkRecord,
  scheduledWork,
  waitForStart,
  waitingWork,
  type WorkRecord,
  type WorkWaitReason,
} from "../deploy/scripts/management-work.mjs";
import type { HostResources } from "../deploy/scripts/host-resources.mjs";
import { hostResources } from "./helpers/host-resources.js";

const gib = 1024 ** 3;
const minute = 60_000;
const start = Date.parse("2026-12-24T00:00:00.000Z");
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "management-work-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** A wait on a simulated clock. `load` returns the readings for each check. */
function simulate(
  load: (elapsedMs: number) => HostResources,
  options: { previous?: WorkRecord } = {},
) {
  let clock = start;
  const waits: WorkWaitReason[][] = [];
  const check = createStartCheck({
    environment: {},
    databasePath: join(root, "missing.sqlite3"),
    read: () => load(clock - start),
    now: () => clock,
    ...options,
  });
  const result = waitForStart({
    work: "backup",
    check,
    now: () => clock,
    onWait: ({ reasons }) => waits.push(reasons) > 0,
    sleep: (ms) => {
      clock += ms;
      return Promise.resolve();
    },
  });
  return { result, waits, elapsed: () => clock - start };
}

describe("waiting for a scheduled start", () => {
  it("starts at once on an idle host", async () => {
    const run = simulate(() => hostResources(4 * gib));
    await expect(run.result).resolves.toEqual({
      outcome: "ready",
      reasons: [],
    });
    expect(run.elapsed()).toBe(0);
    expect(run.waits).toEqual([]);
  });

  it("starts after the pressure falls below the release level", async () => {
    // 47 percent is below the default limit of 50, but above its release level.
    const run = simulate((elapsed) =>
      hostResources(4 * gib, {
        io: elapsed < minute ? 80 : elapsed < 2 * minute ? 47 : 10,
      }),
    );
    await expect(run.result).resolves.toEqual({
      outcome: "ready",
      reasons: [],
    });
    expect(run.elapsed()).toBe(2 * minute);
    expect(run.waits).toEqual(Array(4).fill(["io_pressure"]));
  });

  it("starts at the limit when the load does not end", async () => {
    const run = simulate(() => hostResources(0, { memory: 90 }));
    await expect(run.result).resolves.toEqual({
      outcome: "limit",
      reasons: ["memory_low", "memory_pressure"],
    });
    expect(run.elapsed()).toBe(scheduledWork.backup.waitMs);
  });

  it("does not wait long for unreadable pressure and is bounded without any reading", async () => {
    const failed = { status: "failed" } as const;
    const pressure = simulate(() =>
      hostResources(4 * gib, { memoryPsi: failed, ioPsi: failed }),
    );
    await expect(pressure.result).resolves.toMatchObject({ outcome: "ready" });
    expect(pressure.elapsed()).toBeLessThanOrEqual(minute);
    const memory = simulate(() => hostResources(null));
    await expect(memory.result).resolves.toEqual({
      outcome: "limit",
      reasons: ["metrics_unavailable"],
    });
    // A later process continues the failure instead of holding work again.
    const since = new Date(start - minute).toISOString();
    const previous = {
      state: "waiting",
      ioPsi: { status: "failed", failingSince: since },
    } as const;
    const restarted = simulate(
      () => hostResources(4 * gib, { ioPsi: failed }),
      { previous },
    );
    await expect(restarted.result).resolves.toMatchObject({ outcome: "ready" });
    expect(restarted.elapsed()).toBe(0);
  });

  it("ends on request and starts when the wait cannot be recorded", async () => {
    const request = new AbortController();
    const blocked = () => ({ reasons: ["io_pressure"] as WorkWaitReason[] });
    const waiting = waitForStart({
      work: "backup",
      check: blocked,
      requested: request.signal,
      onWait: () => {
        queueMicrotask(() => request.abort());
        return true;
      },
    });
    await expect(waiting).resolves.toEqual({
      outcome: "requested",
      reasons: [],
    });
    await expect(
      waitForStart({ work: "backup", check: blocked, onWait: () => false }),
    ).resolves.toEqual({ outcome: "unrecorded", reasons: ["io_pressure"] });
  });
});

describe("checking a start", () => {
  const check = (
    options: Partial<Parameters<typeof createStartCheck>[0]> = {},
  ) =>
    createStartCheck({
      environment: {},
      databasePath: join(root, "missing.sqlite3"),
      read: () => hostResources(4 * gib),
      ...options,
    });

  it("uses the start conditions of renders and names other heavy work", () => {
    expect(check()("tex_update").reasons).toEqual([]);
    expect(
      check({ read: () => hostResources(gib) })("tex_update").reasons,
    ).toEqual(["memory_low"]);
    expect(check({ read: () => hostResources(gib) })("backup").reasons).toEqual(
      [],
    );
    expect(
      check({
        read: () => hostResources(gib),
        environment: { RENDERER_MIN_AVAILABLE_MEMORY_BYTES: String(gib / 2) },
      })("tex_update").reasons,
    ).toEqual([]);
    expect(check({ otherWork: () => true })("backup").reasons).toEqual([
      "management_work_active",
    ]);
  });

  it("requires the free storage reserve on the given file system", () => {
    const read = vi.fn(() =>
      hostResources(4 * gib, {
        storage: [
          {
            roles: ["data"],
            status: "ok",
            totalBytes: 100 * gib,
            availableBytes: 4 * gib,
            availableInodes: null,
            writable: null,
          },
        ],
      }),
    );
    expect(check({ read, storagePath: "/data" })("tex_update").reasons).toEqual(
      ["storage_low"],
    );
    expect(read).toHaveBeenCalledWith({
      storage: [{ role: "data", path: "/data" }],
    });
    expect(
      check({ read, environment: { MIN_FREE_STORAGE_BYTES: String(gib) } })(
        "tex_update",
      ).reasons,
    ).toEqual([]);
  });

  it("reads the pressure limits of the saved settings, then of the host", () => {
    const path = join(root, "renderer.sqlite3");
    const database = new DatabaseSync(path);
    database.exec(
      "CREATE TABLE system_settings (key TEXT PRIMARY KEY, value_json TEXT)",
    );
    const environment = {
      RENDERER_MEMORY_PSI_LIMIT_PERCENT: "20",
      RENDERER_IO_PSI_LIMIT_PERCENT: "invalid",
    };
    try {
      expect(readPsiLimits(path, environment)).toEqual({ memory: 20, io: 50 });
      database
        .prepare("INSERT INTO system_settings VALUES (?,?)")
        .run("renderer_io_psi_limit_percent", '"off"');
      database
        .prepare("INSERT INTO system_settings VALUES (?,?)")
        .run("renderer_memory_psi_limit_percent", "1000");
      expect(readPsiLimits(path, environment)).toEqual({
        memory: 20,
        io: "off",
      });
      const read = () => hostResources(4 * gib, { io: 99 });
      expect(
        check({ databasePath: path, environment, read })("tex_update").reasons,
      ).toEqual([]);
    } finally {
      database.close();
    }
  });

  it("bounds a wait across checks and clock changes", () => {
    const reasons: WorkWaitReason[] = ["io_pressure"];
    const since = new Date(start).toISOString();
    const until = new Date(
      start + scheduledWork.tex_update.waitMs,
    ).toISOString();
    const at = Date.parse(until);
    expect(decideStart("tex_update", { reasons }, since, at - 1)).toEqual({
      outcome: "wait",
      since,
      until,
    });
    expect(decideStart("tex_update", { reasons }, since, at).outcome).toBe(
      "limit",
    );
    expect(
      decideStart("tex_update", { reasons: [] }, since, start).outcome,
    ).toBe("ready");
    for (const invalid of [
      undefined,
      "invalid",
      new Date(start + 1).toISOString(),
    ])
      expect(decideStart("tex_update", { reasons }, invalid, start)).toEqual({
        outcome: "wait",
        since,
        until,
      });
  });

  it("never delays cleanup because of low storage", () => {
    for (const work of ["image_cleanup", "cleanup_follow_up"] as const) {
      expect(
        decideStart(work, { reasons: ["io_pressure"] }, undefined, start)
          .outcome,
      ).toBe("wait");
      expect(
        decideStart(
          work,
          { reasons: ["io_pressure", "storage_low"] },
          undefined,
          start,
        ).outcome,
      ).toBe("ready");
    }
  });
});

describe.skipIf(process.platform !== "linux")("work records", () => {
  const record = (overrides: Partial<WorkRecord> = {}): WorkRecord => ({
    state: "waiting",
    reasons: ["io_pressure"],
    since: new Date(start).toISOString(),
    until: new Date(start + minute).toISOString(),
    checkedAt: new Date(start).toISOString(),
    ...overrides,
  });
  const options = () => ({
    coordinationDirectory: root,
    imageStateDirectory: root,
    now: start,
  });

  it("stores one record per task for the shared group and tolerates damage", () => {
    const path = imageRecords(root);
    expect(saveWorkRecord(path, "tex_update", record())).toBe(true);
    expect(saveWorkRecord(path, "image_cleanup", record())).toBe(true);
    expect(statSync(path).mode & 0o777).toBe(0o640);
    expect(saveWorkRecord(path, "tex_update", null)).toBe(true);
    expect(readWorkRecords(path)).toEqual({ image_cleanup: record() });
    expect(readdirSync(root)).toEqual(["management-work.json"]);
    writeFileSync(path, "{");
    expect(readWorkRecords(path)).toEqual({});
    expect(
      saveWorkRecord(join(root, "missing", "file"), "backup", record()),
    ).toBe(false);
  });

  it("lists only current waits and known reasons", () => {
    const own = processIdentity();
    saveWorkRecord(
      imageRecords(root),
      "tex_update",
      record({ reasons: ["io_pressure", "other" as WorkWaitReason] }),
    );
    saveWorkRecord(
      cleanupRecords(root),
      "cleanup_follow_up",
      record({ checkedAt: new Date(start - 4 * 60 * minute).toISOString() }),
    );
    saveWorkRecord(backupRecords(root), "backup", record({ process: own }));
    const wait = {
      reasons: ["io_pressure"],
      since: record().since,
      until: record().until,
      checkedAt: record().checkedAt,
    };
    expect(waitingWork(options())).toEqual([
      { work: "backup", ...wait },
      { work: "tex_update", ...wait },
    ]);
    // A reused PID does not count as the backup.
    saveWorkRecord(
      backupRecords(root),
      "backup",
      record({ process: { pid: process.pid, start: "1" } }),
    );
    expect(waitingWork(options()).map(({ work }) => work)).toEqual([
      "tex_update",
    ]);
    chmodSync(imageRecords(root), 0o640);
    writeFileSync(
      imageRecords(root),
      JSON.stringify({ tex_update: { state: "waiting", since: 1 } }),
    );
    expect(waitingWork(options())).toEqual([]);
  });

  it("notices a running backup only while its process exists", async () => {
    const child = spawn(process.execPath, ["-e", "process.stdin.resume()"], {
      stdio: ["pipe", "ignore", "ignore"],
    });
    const closed = new Promise((resolve) => child.once("close", resolve));
    saveWorkRecord(backupRecords(root), "backup", {
      state: "running",
      process: processIdentity(child.pid),
    });
    expect(backupIsRunning(root)).toBe(true);
    child.stdin.end();
    await closed;
    expect(backupIsRunning(root)).toBe(false);
  });

  it("signals only a waiting process of the backup service", () => {
    const signal = vi.fn(() => true);
    const readCgroup = () => "0::/system.slice/latex-renderer-backup.service\n";
    expect(requestWaitingBackup(root, { signal, readCgroup })).toBe(false);
    saveWorkRecord(
      backupRecords(root),
      "backup",
      record({ process: processIdentity() }),
    );
    expect(
      requestWaitingBackup(root, {
        signal,
        readCgroup: () => "0::/user.slice\n",
      }),
    ).toBe(false);
    expect(signal).not.toHaveBeenCalled();
    expect(requestWaitingBackup(root, { signal, readCgroup })).toBe(true);
    expect(signal).toHaveBeenCalledWith(process.pid, "SIGCONT");
    saveWorkRecord(
      backupRecords(root),
      "backup",
      record({ state: "running", process: processIdentity() }),
    );
    expect(requestWaitingBackup(root, { signal, readCgroup })).toBe(false);
  });

  it("applies a backup request only to an earlier timer trigger", () => {
    const path = join(root, "requested.json");
    expect(backupWasRequested(path, start)).toBe(false);
    writeFileSync(
      path,
      JSON.stringify({ requestedAt: new Date(start).toISOString() }),
    );
    expect(backupWasRequested(path, start - 0.5)).toBe(true);
    expect(backupWasRequested(path, start + 1)).toBe(false);
    writeFileSync(path, "{");
    expect(backupWasRequested(path, start)).toBe(false);
  });

  it("recognizes one start for each timer trigger", () => {
    const path = join(root, "stamp");
    expect(backupTimerTrigger(undefined, { path, now: start })).toBeNull();
    writeFileSync(path, "");
    utimesSync(path, start / 1000, start / 1000);
    expect(backupTimerTrigger(undefined, { path, now: start + 1000 })).toBe(
      start,
    );
    expect(
      backupTimerTrigger(
        { state: "waiting", trigger: start },
        { path, now: start + 1000 },
      ),
    ).toBeNull();
    // The checks before the process can take minutes on a loaded host.
    expect(
      backupTimerTrigger(undefined, { path, now: start + 4 * minute }),
    ).toBe(start);
    expect(
      backupTimerTrigger(undefined, { path, now: start + 5 * minute }),
    ).toBeNull();
    expect(backupTimerTrigger(undefined, { path, now: start - 1 })).toBeNull();
  });

  it("notices a running image operation, but not an interrupted one", () => {
    const id = "imgop_1_abc";
    mkdirSync(join(root, "operations"));
    const save = (status: string) =>
      writeFileSync(
        join(root, "operations", `${id}.json`),
        JSON.stringify({ status, startedAt: new Date(start).toISOString() }),
      );
    expect(imageOperationIsRunning(root, start)).toBe(false);
    writeFileSync(
      join(root, "state.json"),
      JSON.stringify({ lastOperationId: id }),
    );
    save("running");
    expect(imageOperationIsRunning(root, start)).toBe(true);
    expect(imageOperationIsRunning(root, start + 4 * 60 * minute)).toBe(false);
    save("succeeded");
    expect(imageOperationIsRunning(root, start)).toBe(false);
  });
});
