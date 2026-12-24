import { DatabaseSync } from "node:sqlite";
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import {
  workerHasDemand,
  workerIdleConfiguration,
  notifyWorker,
} from "./worker-demand.mjs";
import { isMainModule } from "./is-main-module.mjs";

export function workerMaintenanceDue(database, now = Date.now()) {
  const row = database
    .prepare(
      "SELECT value_json FROM system_settings WHERE key='worker_maintenance'",
    )
    .get();
  if (!row) return true;
  const value = JSON.parse(row.value_json);
  const completed = Date.parse(value.completedAt);
  if (!Number.isFinite(completed) || completed > now + 5000)
    throw new Error("Invalid Worker maintenance state");
  return now - completed >= 15 * 60_000;
}

export async function reconcileWorker({
  environment = process.env,
  run = (...args) =>
    execFileSync("/usr/bin/systemctl", args, {
      encoding: "utf8",
      timeout: 5000,
      stdio: ["ignore", "pipe", "pipe"],
    }),
  notify = notifyWorker,
  wait = delay,
} = {}) {
  if (!workerIdleConfiguration(environment).enabled)
    return { state: "disabled" };
  const database = new DatabaseSync(environment.DATABASE_PATH, {
    readOnly: true,
  });
  let demand, maintenance;
  try {
    database.exec("PRAGMA busy_timeout=5000");
    demand = workerHasDemand(database);
    maintenance = workerMaintenanceDue(database);
  } finally {
    database.close();
  }
  if (!demand && !maintenance) return { state: "idle" };
  // A listener deliberately stopped during deployment/maintenance must remain
  // stopped. This timer has no authority to start services or mutate the DB.
  const unit = (name, active, sub) => {
    const status = run(
      "show",
      "--no-pager",
      "--property=ActiveState,SubState",
      name,
    );
    return (
      status.split("\n").includes(`ActiveState=${active}`) &&
      status.split("\n").includes(`SubState=${sub}`)
    );
  };
  const socket = "latex-renderer-worker.socket";
  if (!unit(socket, "active", "listening"))
    return { state: "suspended", demand };
  // The notification can start the Worker, which acknowledges only once it is
  // ready. The unit allows 15 seconds for all attempts.
  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (attempt) await wait(1000);
    if (await notify()) return { state: "notified", demand, maintenance };
    if (
      unit(socket, "active", "running") &&
      unit("latex-renderer-worker.service", "active", "running")
    )
      return { state: "started", demand, maintenance };
  }
  throw new Error("Worker reconciliation could not deliver wake notification");
}
if (isMainModule(import.meta.url))
  console.log(JSON.stringify(await reconcileWorker()));
