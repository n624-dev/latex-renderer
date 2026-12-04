import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { isMainModule } from "./is-main-module.mjs";
import { acquireMutationLock } from "./mutation-lock.mjs";
import { checkIngressHttpsHealth } from "./server-ingress.mjs";
import { serverSetupIngressCheckArgs } from "./server-setup-initial-host.mjs";
import {
  managedIngressBackup,
  managedIngressPath,
  migrateManagedIngress,
} from "./managed-ingress-update.mjs";

const unit = "latex-renderer-ingress.service";
const run = (command, args) =>
  execFileSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    timeout: 40_000,
  }).trim();
const systemctl = (...args) => run("/usr/bin/systemctl", [...args, unit]);

function workerPids(master) {
  if (!/^[1-9]\d*$/.test(master))
    throw new Error("Managed Nginx service is inactive");
  return run("/usr/bin/ps", ["-o", "pid=,args=", "--ppid", master])
    .split("\n")
    .flatMap(
      (line) => /^\s*(\d+)\s+nginx: worker process$/.exec(line)?.[1] ?? [],
    );
}

/** @param {string} master @param {() => void} signal */
export async function reloadNginxWorkers(master, signal) {
  const before = workerPids(master);
  signal();
  // ExecReload signals the master. Wait for it to accept the new config and
  // spawn workers instead of probing the old workers during the handoff.
  for (let attempt = 0; attempt < 50; attempt++) {
    await delay(100);
    const workers = workerPids(master);
    if (workers.length && workers.every((pid) => !before.includes(pid))) return;
  }
  throw new Error("Managed Nginx workers did not reload");
}

async function verify({ origin }) {
  await checkIngressHttpsHealth(origin);
  // The endpoint is read-only and rejects the missing API key at Gateway.
  const response = await globalThis.fetch(`${origin}/api/v1/environment`, {
    redirect: "error",
    signal: globalThis.AbortSignal.timeout(5000),
  });
  const body = await response.json();
  if (response.status !== 401 || body?.error?.code !== "UNAUTHORIZED")
    throw new Error("Managed Nginx Gateway route check failed");
}

async function main() {
  if (process.geteuid() !== 0) throw new Error("Root deployment required");
  const lock =
    process.env.LATEX_RENDERER_PARENT_MUTATION_LOCK === "application-update"
      ? null
      : await acquireMutationLock();
  try {
    await migrate();
  } finally {
    await lock?.release();
  }
}

async function migrate() {
  const mode = await migrateManagedIngress({
    path: managedIngressPath,
    validate: (path) =>
      run(
        "/usr/bin/systemd-run",
        serverSetupIngressCheckArgs(
          path,
          "latex-renderer-ingress-update-check",
        ),
      ),
    reload: () =>
      reloadNginxWorkers(systemctl("show", "-p", "MainPID", "--value"), () =>
        systemctl("reload"),
      ),
    verify,
  });
  if (mode) {
    console.log(`Managed Nginx ingress update: migrated (${mode})`);
    console.log(
      `Updated Gateway routes and per-client limits in ${managedIngressPath}.`,
    );
    console.log(
      `Previous managed Nginx configuration: ${managedIngressBackup(managedIngressPath)}`,
    );
  }
}

if (isMainModule(import.meta.url))
  await main().catch((error) => {
    for (const detail of error instanceof AggregateError
      ? error.errors
      : [error])
      console.error(`Managed Nginx ingress update error: ${detail.message}`);
    console.log("Managed Nginx ingress update: failed");
  });
