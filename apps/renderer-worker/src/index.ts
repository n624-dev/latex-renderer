import { execFileSync } from "node:child_process";
import { RendererDatabase } from "@latex-renderer/database";
import { workerFontInspection } from "@latex-renderer/database/font-handoff";
import { reconcileFontUpdateOnStartup } from "../../../deploy/scripts/font-update-startup.mjs";
import { loadWorkerConfig } from "./config.js";
import { runWorker } from "./worker.js";
import {
  workerIdleConfiguration,
  workerWakeListener,
  workerHasDemand,
  notifyWorker,
} from "../../../deploy/scripts/worker-demand.mjs";

const config = loadWorkerConfig();
if (config.healthFile) {
  try {
    const uid = Number(
      execFileSync("/usr/bin/id", ["-u", "latex-renderer"], {
        encoding: "utf8",
        timeout: 2000,
      }),
    );
    if (Number.isSafeInteger(uid) && uid > 0) config.iconApiUid = uid;
  } catch {
    /* Keep rendering available when the API account is absent. */
  }
}
config.fontInspection = workerFontInspection();
const database = new RendererDatabase(config.databasePath);
database.migrate();
await reconcileFontUpdateOnStartup(database, config.storageRoot);
const shutdown = new AbortController();
const idle = workerIdleConfiguration();
const listener = await workerWakeListener();
const stop = () => shutdown.abort();
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
try {
  await runWorker(
    database,
    config,
    shutdown.signal,
    listener && idle.enabled
      ? {
          idle: {
            timeoutMs: idle.timeoutMs,
            initialMaintenance: !workerHasDemand(database.raw),
          },
        }
      : {},
  );
  if (listener && !shutdown.signal.aborted) await listener.drain();
} finally {
  const closed = listener?.close();
  // A commit racing the last loop check must be queued on systemd's retained
  // listener for the next process. Do not await an ACK from this closing one.
  if (!shutdown.signal.aborted && listener && workerHasDemand(database.raw))
    void notifyWorker();
  await closed;
  process.off("SIGTERM", stop);
  process.off("SIGINT", stop);
  database.close();
}
