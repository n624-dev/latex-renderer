import {
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import {
  PSI_LIMIT_DEFAULTS,
  parsePsiLimit,
  psiLimitEnvironment,
} from "../../packages/server-setup-core/src/psi-limit.mjs";
import { createResourceMonitor, readHostResources } from "./host-resources.mjs";

// Start conditions for heavy work that runs on a schedule. Each task checks
// them before it starts and releases any locks before sleeping.
// There is no shared queue. Verification fails if its wait expires.

const minute = 60_000;
const hour = 60 * minute;
// The checks before a backup process starts take longest on a loaded host.
const backupStartMs = 5 * minute;
export const scheduledWork = Object.freeze({
  // A server restart ends this wait, so it stays short.
  backup: Object.freeze({ waitMs: 30 * minute, memoryBytes: 256 * 1024 ** 2 }),
  // Use the render start memory threshold, including host overrides.
  backup_verification: Object.freeze({ waitMs: 30 * minute }),
  // The hourly refresh checks again. Its memory need is that of a render.
  tex_update: Object.freeze({ waitMs: 24 * hour }),
  // Low storage is what cleanup solves, so it never waits for that.
  image_cleanup: Object.freeze({
    waitMs: 24 * hour,
    memoryBytes: 0,
    freesStorage: true,
  }),
  // The hourly cleanup always runs. Only its extra passes wait for the next one.
  // That pass runs 55 to 65 minutes later, so the wait has to end before it.
  cleanup_follow_up: Object.freeze({
    waitMs: 50 * minute,
    memoryBytes: 0,
    freesStorage: true,
  }),
});

export const backupCoordinationDirectory =
  "/run/latex-renderer-backup-coordination";
export const imageManagerStateDirectory =
  "/var/lib/latex-renderer-image-manager";
export const backupTimerStamp =
  "/var/lib/systemd/timers/stamp-latex-renderer-backup.timer";
export const cleanupIsRunning = () => unitIsRunning("cleanup");
export const verificationIsRunning = () => unitIsRunning("backup-verify");
function unitIsRunning(unit) {
  try {
    return /^populated 1$/m.test(
      readFileSync(
        `/sys/fs/cgroup/system.slice/latex-renderer-${unit}.service/cgroup.events`,
        "utf8",
      ),
    );
  } catch {
    return false;
  }
}
const backupRecordName = "management-backup.json";
export const backupRecords = (directory = backupCoordinationDirectory) =>
  join(directory, backupRecordName);
export const cleanupRecords = (directory = backupCoordinationDirectory) =>
  join(directory, "management-cleanup.json");
export const imageRecords = (directory = imageManagerStateDirectory) =>
  join(directory, "management-work.json");

const defaultFreeStorageBytes = 5 * 1024 ** 3;
const defaultStartMemoryBytes = 1152 * 1024 ** 2;
const positiveBytes = (value, fallback) => {
  const bytes = Number(value);
  return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : fallback;
};

/** The pressure limits that also apply to renders. */
export function readPsiLimits(databasePath, environment) {
  const limits = {};
  for (const resource of ["memory", "io"]) {
    try {
      limits[resource] = psiLimitEnvironment(environment, resource);
    } catch {
      limits[resource] = PSI_LIMIT_DEFAULTS[resource];
    }
  }
  let database;
  try {
    database = new DatabaseSync(databasePath, { readOnly: true });
    const select = database.prepare(
      "SELECT value_json FROM system_settings WHERE key=?",
    );
    for (const resource of ["memory", "io"]) {
      const row = select.get(`renderer_${resource}_psi_limit_percent`);
      if (!row) continue;
      const value = JSON.parse(row.value_json);
      if (parsePsiLimit(value) === value) limits[resource] = value;
    }
  } catch {
    /* Host settings remain valid without the database. */
  } finally {
    database?.close();
  }
  return limits;
}

/** Returns a function that measures the host and lists every reason to wait.
 * `previous` is the stored record of the same task. It continues a known
 * measurement failure across a restart. */
export function createStartCheck({
  environment,
  databasePath,
  storagePath,
  previous,
  otherWork = () => false,
  read = readHostResources,
  now = Date.now,
}) {
  const monitor = createResourceMonitor({
    read: () =>
      read({
        storage: storagePath ? [{ role: "data", path: storagePath }] : [],
      }),
    limits: () => readPsiLimits(databasePath, environment),
    previous,
    now,
  });
  const storage = {
    data: {
      bytes: positiveBytes(
        environment.MIN_FREE_STORAGE_BYTES,
        defaultFreeStorageBytes,
      ),
      inodes: 0,
    },
  };
  return (work) => {
    monitor.sample();
    const { reasons, memoryPsi, ioPsi } = monitor.assess({
      memoryBytes:
        scheduledWork[work].memoryBytes ??
        positiveBytes(
          environment.RENDERER_MIN_AVAILABLE_MEMORY_BYTES,
          defaultStartMemoryBytes,
        ),
      storage,
    });
    const failure = ({ status, failingSince }) => ({ status, failingSince });
    return {
      reasons: otherWork() ? [...reasons, "management_work_active"] : reasons,
      memoryPsi: failure(memoryPsi),
      ioPsi: failure(ioPsi),
    };
  };
}

/** Decides on one check of a task that is checked again later. `since` is the
 * start of the wait. A time in the future comes from a clock change. */
export function decideStart(work, { reasons }, since, now = Date.now()) {
  const recorded = typeof since === "string" ? Date.parse(since) : NaN;
  const first = recorded <= now ? recorded : now;
  const { waitMs, freesStorage } = scheduledWork[work];
  const until = first + waitMs;
  // Low storage also outweighs load and failed readings: only cleanup ends it.
  const ready =
    reasons.length === 0 || (freesStorage && reasons.includes("storage_low"));
  return {
    outcome: ready ? "ready" : now >= until ? "limit" : "wait",
    since: new Date(first).toISOString(),
    until: new Date(until).toISOString(),
  };
}

/** Waits until work can start, the limit is reached or `requested` aborts.
 * The caller must not hold a lock. */
export async function waitForStart({
  work,
  check,
  onWait,
  requested,
  pollMs = 30_000,
  now = () => performance.now(),
  sleep = (ms, signal) => delay(ms, undefined, { signal }),
}) {
  const deadline = now() + scheduledWork[work].waitMs;
  for (;;) {
    if (requested?.aborted) return { outcome: "requested", reasons: [] };
    const result = await check(work);
    if (result.reasons.length === 0) return { outcome: "ready", reasons: [] };
    const remaining = deadline - now();
    if (remaining <= 0) return { outcome: "limit", reasons: result.reasons };
    // Without a record nobody can see the wait or end it.
    if (!(await onWait(result)))
      return { outcome: "unrecorded", reasons: result.reasons };
    try {
      await sleep(Math.min(pollMs, remaining), requested);
    } catch (error) {
      if (!requested?.aborted) throw error;
    }
  }
}

// Other service accounts can replace entries in the coordination directory.
// Check the same descriptor we read, including when carrying a failure forward.
function readBackupRecords(path, expectedUid) {
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const info = fstatSync(fd);
    if (
      !info.isFile() ||
      info.nlink !== 1 ||
      (expectedUid !== undefined && info.uid !== expectedUid) ||
      (info.mode & 0o7777) !== 0o640 ||
      info.size > 16384
    )
      return {};
    const data = Buffer.alloc(info.size + 1);
    if (readSync(fd, data) !== info.size) return {};
    return JSON.parse(data.toString("utf8", 0, info.size));
  } finally {
    closeSync(fd);
  }
}

/** The records of the tasks in one file. A missing or damaged file has none. */
export function readWorkRecords(path, expectedUid) {
  try {
    const value =
      expectedUid !== undefined || basename(path) === backupRecordName
        ? readBackupRecords(path, expectedUid)
        : JSON.parse(readFileSync(path, "utf8"));
    return value && typeof value === "object" && !Array.isArray(value)
      ? value
      : {};
  } catch {
    return {};
  }
}

/** Replaces or removes one record. Returns whether it is stored. */
export function saveWorkRecord(path, work, record, backupFailure) {
  const records = readWorkRecords(
    path,
    basename(path) === backupRecordName ? process.geteuid?.() : undefined,
  );
  if (record === null && records[work] === undefined) return true;
  if (record === null) delete records[work];
  else records[work] = record;
  // Publish the terminal state and outcome in the same rename. Unidentified
  // runs and intermediate writes leave the previous failure intact.
  if (work === "backup" && backupFailure !== undefined) {
    if (backupFailure === null) delete records.backupFailure;
    else records.backupFailure = backupFailure;
  }
  try {
    const temporary = `${path}.tmp`;
    rmSync(temporary, { force: true });
    writeFileSync(temporary, JSON.stringify(records), {
      flag: "wx",
      mode: 0o640,
    });
    // The Admin API reads the record through the shared group.
    chmodSync(temporary, 0o640);
    renameSync(temporary, path);
    return true;
  } catch {
    return false;
  }
}

/** Identifies a process, so a reused PID is not taken for it. */
export function processIdentity(pid = process.pid) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return { pid, start: stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19] };
  } catch {
    return null;
  }
}

function isAlive(owner) {
  return (
    Number.isSafeInteger(owner?.pid) &&
    owner.pid > 0 &&
    typeof owner.start === "string" &&
    processIdentity(owner.pid)?.start === owner.start
  );
}

function liveBackup(directory, state) {
  const record = readWorkRecords(backupRecords(directory)).backup;
  return record?.state === state && isAlive(record.process) ? record : null;
}

export const backupIsRunning = (directory) =>
  liveBackup(directory, "running") !== null;

const readBackupCgroup = (pid) => readFileSync(`/proc/${pid}/cgroup`, "utf8");

/** Ends the wait of a scheduled backup, because an administrator asked for a
 * backup now. A backup that is not waiting ignores the signal. */
export function requestWaitingBackup(
  directory,
  { readCgroup = readBackupCgroup, signal = process.kill } = {},
) {
  const pid = liveBackup(directory, "waiting")?.process.pid;
  if (pid === undefined) return false;
  try {
    // Other service accounts can write the record, but not join the unit.
    if (!/\/latex-renderer-backup\.service$/m.test(readCgroup(pid)))
      return false;
    return signal(pid, "SIGCONT");
  } catch {
    return false;
  }
}

/** Whether an administrator asked for a backup after the timer's `trigger`.
 * `path` holds the time of the last request. See backup-control.mjs. */
export function backupWasRequested(path, trigger) {
  return Date.parse(readWorkRecords(path).requestedAt) >= trigger;
}

/** Whether the timer started this process. systemd keeps the trigger variables
 * of an earlier timer start for later manual starts, so they cannot tell. The
 * timer's stamp can. A start that replaces one for the same trigger, such as
 * the backup before an update, is not a scheduled one. */
export function backupTimerTrigger(
  previous,
  { path = backupTimerStamp, now = Date.now() } = {},
) {
  let trigger;
  try {
    trigger = statSync(path).mtimeMs;
  } catch {
    return null;
  }
  const age = now - trigger;
  return age >= 0 && age < backupStartMs && previous?.trigger !== trigger
    ? trigger
    : null;
}

/** Whether the Image Manager is running an operation. The watchdog ends one
 * after four hours. */
export function imageOperationIsRunning(
  directory = imageManagerStateDirectory,
  now = Date.now(),
) {
  const { lastOperationId } = readWorkRecords(join(directory, "state.json"));
  if (
    typeof lastOperationId !== "string" ||
    !/^imgop_[a-z0-9_]{1,64}$/.test(lastOperationId)
  )
    return false;
  const operation = readWorkRecords(
    join(directory, "operations", `${lastOperationId}.json`),
  );
  return (
    operation.status === "running" &&
    now - Date.parse(operation.startedAt) < 4 * hour
  );
}

const reasonCodes = new Set([
  "memory_low",
  "memory_pressure",
  "io_pressure",
  "metrics_unavailable",
  "storage_low",
  "storage_unavailable",
  "management_work_active",
]);
const isTime = (value) =>
  typeof value === "string" && !Number.isNaN(Date.parse(value));

/** The scheduled tasks that wait now, for administrators. */
export function waitingWork({
  coordinationDirectory = backupCoordinationDirectory,
  imageStateDirectory = imageManagerStateDirectory,
  now = Date.now(),
} = {}) {
  const records = {
    ...readWorkRecords(imageRecords(imageStateDirectory)),
    ...readWorkRecords(cleanupRecords(coordinationDirectory)),
    backup_verification: undefined, // The oneshot owns its wait until it exits.
    backup: liveBackup(coordinationDirectory, "waiting"),
  };
  return Object.keys(scheduledWork).flatMap((work) => {
    const record = records[work];
    if (
      record?.state !== "waiting" ||
      !Array.isArray(record.reasons) ||
      ![record.since, record.until, record.checkedAt].every(isTime)
    )
      return [];
    // A task whose schedule was turned off no longer updates its record.
    if (now - Date.parse(record.checkedAt) > 3 * hour) return [];
    const { since, until, checkedAt } = record;
    return [
      {
        work,
        since,
        until,
        checkedAt,
        reasons: record.reasons.filter((reason) => reasonCodes.has(reason)),
      },
    ];
  });
}
