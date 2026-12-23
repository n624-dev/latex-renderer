import { readFileSync, readdirSync, lstatSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
if (
  process.getuid() !== 0 ||
  process.env.RUNNER_ENVIRONMENT !== "github-hosted"
)
  throw new Error("CI diagnostics only");
const marker = JSON.parse(
  readFileSync("/etc/latex-renderer-ci-host.json", "utf8"),
);
if (marker.runId !== process.env.GITHUB_RUN_ID) throw new Error("Wrong CI run");
let log = execFileSync(
  "/usr/bin/journalctl",
  [
    "--no-pager",
    "--output=cat",
    "-n",
    "200",
    "-u",
    "latex-renderer-host-mutation",
    "-u",
    "latex-renderer-authentication-recovery",
    "-u",
    "latex-renderer-host-runtime-recovery",
    "-u",
    "latex-renderer-host-runtime-refresh",
    "-u",
    "latex-renderer-updater-activate",
    "-u",
    "latex-renderer-updater-recovery",
    "-u",
    "latex-renderer-update-manager",
    "-u",
    "latex-renderer-update-manager.socket",
    "-u",
    "latex-renderer-image-manager",
    "-u",
    "latex-renderer-image-operation-watchdog",
    "-u",
    "latex-renderer-worker",
    "-u",
    "latex-renderer-api",
    "-u",
    "latex-renderer-standalone-gateway",
  ],
  { encoding: "utf8", maxBuffer: 1024 * 1024 },
).slice(-32 * 1024);
try {
  const database = new DatabaseSync(
    "/var/lib/latex-renderer/renderer.sqlite3",
    { readOnly: true },
  );
  try {
    database.exec("PRAGMA busy_timeout=1000");
    log +=
      "\n" +
      JSON.stringify({
        event: "ci.job_diagnostic",
        states: database
          .prepare("SELECT status,COUNT(*) AS count FROM jobs GROUP BY status")
          .all(),
      });
  } finally {
    database.close();
  }
  log +=
    "\n" +
    execFileSync("/usr/bin/ps", ["-eo", "pid,ppid,comm,stat,wchan:28"], {
      encoding: "utf8",
      timeout: 5000,
      maxBuffer: 128 * 1024,
    }).slice(-16384);
} catch {
  log += '\n{"event":"ci.job_diagnostic_unavailable"}';
}
try {
  const root = "/var/lib/latex-renderer-image-manager";
  const statePath = `${root}/state.json`;
  const info = lstatSync(statePath);
  if (!info.isFile() || info.nlink !== 1 || info.size > 1024 * 1024)
    throw new Error("Invalid bounded manager diagnostic state");
  const state = JSON.parse(readFileSync(statePath, "utf8"));
  let operation = null;
  if (/^imgop_[0-9]{13}_[a-z0-9]{1,16}$/.test(state.lastOperationId ?? "")) {
    const path = `${root}/operations/${state.lastOperationId}.json`;
    const entry = lstatSync(path);
    if (!entry.isFile() || entry.nlink !== 1 || entry.size > 1024 * 1024)
      throw new Error("Invalid bounded manager diagnostic operation");
    const value = JSON.parse(readFileSync(path, "utf8"));
    operation = { type: value.type, status: value.status, error: value.error };
  }
  log +=
    "\n" +
    JSON.stringify({
      event: "ci.manager_diagnostic",
      lastApplyError: state.lastApplyError,
      lastCleanupAt: state.lastCleanupAt,
      operation,
    }).slice(-8192);
} catch {
  log += '\n{"event":"ci.manager_diagnostic_unavailable"}';
}
try {
  // Runtime activation waits for a fresh Worker heartbeat. Show why it is not.
  const directory = "/run/latex-renderer-worker-health";
  const path = `${directory}/state.json`;
  const describe = (target) => {
    try {
      const info = lstatSync(target);
      return { uid: info.uid, gid: info.gid, mode: (info.mode & 0o7777).toString(8), nlink: info.nlink, size: info.size };
    } catch (error) {
      return { error: error.code };
    }
  };
  let record = null;
  try {
    const info = lstatSync(path);
    if (info.isFile() && info.size <= 4096) {
      const { at, pid, mode, stopping } = JSON.parse(readFileSync(path, "utf8"));
      record = { at, pid, mode, stopping };
    }
  } catch (error) {
    record = { error: error.code ?? "invalid" };
  }
  const unit = execFileSync(
    "/usr/bin/systemctl",
    ["show", "--property=ActiveState,SubState,MainPID,NRestarts,Result", "--no-pager", "latex-renderer-worker.service"],
    { encoding: "utf8", timeout: 5000 },
  ).trim().split("\n");
  let settings = [];
  try {
    const database = new DatabaseSync("/var/lib/latex-renderer/renderer.sqlite3", { readOnly: true });
    try {
      database.exec("PRAGMA busy_timeout=1000");
      settings = database
        .prepare("SELECT key, substr(value_json, 1, 600) AS value FROM system_settings WHERE key IN ('worker_mode','worker_admission','worker_output_health','worker_heartbeat')")
        .all();
    } finally {
      database.close();
    }
  } catch {
    settings = [{ error: "unavailable" }];
  }
  log +=
    "\n" +
    JSON.stringify({
      event: "ci.worker_health_diagnostic",
      now: new Date().toISOString(),
      directory: describe(directory),
      file: describe(path),
      record,
      unit,
      settings,
    }).slice(-8192) +
    "\n" +
    execFileSync(
      "/usr/bin/journalctl",
      ["--no-pager", "--output=short-iso", "-n", "80", "-u", "latex-renderer-worker"],
      { encoding: "utf8", maxBuffer: 1024 * 1024 },
    ).slice(-12 * 1024);
} catch {
  log += '\n{"event":"ci.worker_health_diagnostic_unavailable"}';
}
try {
  // An installed controller's deployment output stays in its operation log.
  const operations = "/var/lib/latex-renderer/update-manager/operations";
  const latest = readdirSync(operations)
    .filter((name) => /^updop_[0-9]{13}_[a-z0-9]{1,16}\.log$/.test(name))
    .map((name) => ({ name, info: lstatSync(`${operations}/${name}`) }))
    .filter(({ info }) => info.isFile() && info.nlink === 1)
    .sort((a, b) => b.info.mtimeMs - a.info.mtimeMs)[0];
  if (latest)
    log +=
      `\n{"event":"ci.update_operation_log","operation":"${latest.name}"}\n` +
      readFileSync(`${operations}/${latest.name}`, "utf8").slice(-16 * 1024);
} catch {
  log += '\n{"event":"ci.update_operation_log_unavailable"}';
}
try {
  // Settings and authentication changes restart these managed services.
  log +=
    "\n" +
    execFileSync(
      "/usr/bin/journalctl",
      [
        "--no-pager",
        "--output=short-iso",
        "-n",
        "120",
        "-u",
        "latex-renderer-ingress",
        "-u",
        "latex-renderer-admin-api",
        "-u",
        "latex-renderer-remote-mcp",
      ],
      { encoding: "utf8", maxBuffer: 1024 * 1024 },
    ).slice(-16 * 1024);
} catch {
  log += '\n{"event":"ci.service_journal_unavailable"}';
}
const secrets = "/etc/latex-renderer/secrets";
let secretNames;
try {
  secretNames = readdirSync(secrets);
} catch (error) {
  if (error.code !== "ENOENT") throw error;
  secretNames = [];
}
for (const name of secretNames) {
  const path = `/etc/latex-renderer/secrets/${name}`,
    info = lstatSync(path);
  if (info.isFile() && info.size < 4096) {
    const secret = readFileSync(path, "utf8").trim();
    if (secret.length >= 16) log = log.replaceAll(secret, "[REDACTED]");
  }
}
console.log(log.replace(/Bearer\s+\S+|lrk_[A-Za-z0-9_-]+/g, "[REDACTED]"));
