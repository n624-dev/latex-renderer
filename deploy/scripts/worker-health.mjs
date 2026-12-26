import {
  constants,
  openSync,
  closeSync,
  fstatSync,
  readFileSync,
  writeFileSync,
  lstatSync,
  realpathSync,
  renameSync,
  unlinkSync,
  chmodSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { execFile, execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { workerHasDemand } from "./worker-demand.mjs";
import { request } from "node:http";

const workerModes = new Set(["running", "paused", "draining"]);
const workerService = "latex-renderer-worker.service";
const workerSocket = "latex-renderer-worker.socket";
const workerUnitQuery = [
  "show",
  "--no-pager",
  "--property=Id,LoadState,ActiveState,SubState,Result,MainPID",
  workerService,
  workerSocket,
];

export function isWorkerHeartbeatFresh(at, now = Date.now()) {
  if (typeof at !== "string") return false;
  const age = now - Date.parse(at);
  // Keep the clock-skew and expiry bounds in sync with passive-health.py.
  return age >= -1_000 && age <= 30_000;
}

export function isWorkerOutputUnavailable(output) {
  return (
    output?.backend === "unavailable" ||
    output?.lastVerification?.result === "failed"
  );
}

// Volatile liveness and aggregate queue data. The dedicated RuntimeDirectory
// is owned by the worker and readable, never writable, by the Web service's group.
export function writeWorkerHealth(
  path,
  { at, mode, stopping, queues, output, engine },
) {
  if (!workerModes.has(mode)) throw new Error("Invalid worker health mode");
  writeRuntimeRecord(path, { at, mode, stopping, queues, output, engine });
}

// Counters of this Worker process for the optional metrics output. A separate
// file keeps them out of the size limit and the failures of the health record.
export function writeWorkerMetrics(healthPath, record) {
  writeRuntimeRecord(join(dirname(healthPath), "metrics.json"), record);
}

function writeRuntimeRecord(path, record) {
  const directory = dirname(path),
    info = lstatSync(directory);
  if (
    !info.isDirectory() ||
    info.uid !== process.getuid() ||
    info.mode & 0o022 ||
    realpathSync(directory) !== directory
  )
    throw new Error("Unsafe worker health directory");
  const temporary = `${path}.${randomUUID()}`;
  try {
    writeFileSync(temporary, JSON.stringify({ pid: process.pid, ...record }), {
      mode: 0o640,
      flag: "wx",
    });
    chmodSync(temporary, 0o640);
    renameSync(temporary, path);
  } finally {
    try {
      unlinkSync(temporary);
    } catch {
      // Best-effort removal must not replace the primary publication error.
    }
  }
}

export function readWorkerOutputState(
  path = "/run/latex-renderer-worker-health/state.json",
) {
  try {
    const heartbeat = readWorkerHeartbeat(path);
    if (isWorkerHeartbeatFresh(heartbeat.at) && heartbeat.stopping !== true)
      return heartbeat.output;
  } catch {
    return undefined;
  }
}

// readWorkerHealth for long-running servers: the event loop keeps serving
// other requests while systemctl runs.
export async function readWorkerHealthAsync(options = {}) {
  const run = await new Promise((resolve) => {
    execFile(
      "/usr/bin/systemctl",
      workerUnitQuery,
      { encoding: "utf8", timeout: 3000, maxBuffer: 16_384 },
      (error, stdout) =>
        resolve(() => {
          if (error) throw error;
          return stdout;
        }),
    );
  });
  return readWorkerHealth({ ...options, run });
}

export async function readPassiveWorkerHealth() {
  const current = await readWorkerHealthAsync();
  if (
    current.state !== "unavailable" ||
    current.reason === "output_unavailable"
  )
    return current;
  const value = await requestPassiveStatus("/health/rendering", [200, 503]);
  if (
    typeof value?.rendering !== "boolean" ||
    !["running", "idle", "paused", "draining", "unavailable"].includes(
      value.worker,
    )
  )
    return current;
  const health = { operational: value.rendering, state: value.worker };
  if (value.worker === "unavailable") {
    const reason = [
      "activation_wait",
      "service_failed",
      "output_unavailable",
    ].includes(value.workerReason)
      ? value.workerReason
      : current.reason;
    if (reason !== undefined) health.reason = reason;
  }
  return health;
}

const healthComponentNames = [
  "api",
  "authentication",
  "worker",
  "docker",
  "jobIntake",
  "renderStart",
  "metrics",
];

/** The separate service states, or null while the passive responder cannot
 * answer. It only accepts root and the account of the application. */
export async function readHealthComponents() {
  const value = await requestPassiveStatus("/health/components", [200]);
  // The responder of another release can answer while an update runs.
  return typeof value?.checkedAt === "string" &&
    healthComponentNames.every(
      (name) => typeof value[name] === "object" && value[name] !== null,
    )
    ? value
    : null;
}

// One bounded request to the passive responder. Resolves with undefined for
// every failure, so callers can fall back.
function requestPassiveStatus(path, accepted) {
  return new Promise((resolve) => {
    const settle = (value) => {
      globalThis.clearTimeout(limit);
      resolve(value);
    };
    const fallback = () => settle(undefined);
    // The idle timeout below restarts with every byte received, so the whole
    // exchange also has one fixed limit.
    const limit = globalThis.setTimeout(() => {
      call.destroy();
      fallback();
    }, 4000);
    limit.unref();
    const call = request(
      {
        socketPath: "/run/latex-renderer-status/status.sock",
        path,
        timeout: 4000,
      },
      (response) => {
        let text = "";
        response.on("data", (data) => {
          text += String(data);
          if (text.length > 4096) response.destroy();
        });
        response.once("error", fallback);
        // A response that is cut short or exceeds the size limit closes
        // without "end"; resolving twice is harmless after a complete reply.
        response.once("close", fallback);
        response.once("end", () => {
          try {
            const value = JSON.parse(text);
            settle(accepted.includes(response.statusCode) ? value : undefined);
          } catch {
            fallback();
          }
        });
      },
    );
    call.once("error", fallback);
    call.once("timeout", () => call.destroy());
    call.end();
  });
}
function readWorkerHeartbeat(path) {
  const directory = dirname(path),
    dir = lstatSync(directory);
  if (
    !dir.isDirectory() ||
    dir.mode & 0o022 ||
    realpathSync(directory) !== directory
  )
    throw new Error("Unsafe health directory");
  const descriptor = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const info = fstatSync(descriptor);
    if (
      !info.isFile() ||
      info.uid !== dir.uid ||
      info.nlink !== 1 ||
      info.mode & 0o022 ||
      info.size > 4096
    )
      throw new Error("Unsafe health record");
    return JSON.parse(readFileSync(descriptor, "utf8"));
  } finally {
    closeSync(descriptor);
  }
}

export function readWorkerHealth({
  path = "/run/latex-renderer-worker-health/state.json",
  now = Date.now(),
  databasePath = process.env.DATABASE_PATH ??
    "/var/lib/latex-renderer/renderer.sqlite3",
  run = (...args) =>
    execFileSync("/usr/bin/systemctl", args, {
      encoding: "utf8",
      timeout: 3000,
      maxBuffer: 16_384,
      stdio: ["ignore", "pipe", "pipe"],
    }),
} = {}) {
  const unavailable = { operational: false, state: "unavailable" };
  try {
    const output = run(...workerUnitQuery);
    const units = new Map(
      output
        .trim()
        .split(/\n\s*\n/)
        .map((block) => {
          const unit = Object.fromEntries(
            block.split("\n").map((line) => line.split("=")),
          );
          return [unit.Id, unit];
        }),
    );
    const service = units.get(workerService),
      socket = units.get(workerSocket);
    if (
      !databasePath ||
      units.size !== 2 ||
      service?.LoadState !== "loaded" ||
      !socket
    )
      return unavailable;
    if (
      service.ActiveState === "failed" ||
      (service.Result && service.Result !== "success")
    )
      return { ...unavailable, reason: "service_failed" };
    if (service.Result !== "success" || socket.ActiveState === "failed")
      return unavailable;

    const running = service.ActiveState === "active";
    const idle =
      service.ActiveState === "inactive" &&
      socket.ActiveState === "active" &&
      socket.SubState === "listening";
    if (!running && !idle) return unavailable;

    const database = new DatabaseSync(databasePath, { readOnly: true });
    try {
      database.exec("PRAGMA busy_timeout=100; PRAGMA cache_size=-256");
      const row = database
        .prepare(
          "SELECT value_json FROM system_settings WHERE key='worker_mode'",
        )
        .get();
      const mode = row ? JSON.parse(row.value_json) : "running";
      if (!workerModes.has(mode)) return unavailable;
      let output;

      if (idle) {
        if (
          workerHasDemand(database, {
            includeMaintenance: false,
            now: new Date(now).toISOString(),
          })
        )
          return { ...unavailable, reason: "activation_wait" };
      } else {
        const heartbeat = readWorkerHeartbeat(path);
        if (
          !isWorkerHeartbeatFresh(heartbeat.at, now) ||
          !Number.isSafeInteger(heartbeat.pid) ||
          heartbeat.pid <= 1 ||
          String(heartbeat.pid) !== service.MainPID ||
          heartbeat.stopping !== false
        )
          return unavailable;
        output = heartbeat.output;
        if (mode === "running" && isWorkerOutputUnavailable(output))
          return { ...unavailable, reason: "output_unavailable", output };
      }
      return {
        operational: mode === "running",
        state: idle && mode === "running" ? "idle" : mode,
        ...(output && { output }),
      };
    } finally {
      database.close();
    }
  } catch {
    return unavailable;
  }
}
