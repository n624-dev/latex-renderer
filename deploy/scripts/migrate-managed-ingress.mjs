import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { isMainModule } from "./is-main-module.mjs";
import { acquireMutationLock } from "./mutation-lock.mjs";
import { ingressHttpsJson } from "./server-ingress.mjs";
import { installationStore } from "./server-install-files.mjs";
import { importServerSetupDeploymentReview } from "../../packages/server-setup-core/src/deployment-review.mjs";
import {
  managedIngressBackup,
  managedIngressPath,
  managedIngressPending,
  recoverManagedIngress,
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

function managedIngressGroup() {
  const gid = Number(
    run("/usr/bin/getent", ["group", "latex-renderer"]).split(":")[2],
  );
  if (!Number.isSafeInteger(gid) || gid <= 0)
    throw new Error("Renderer group is not prepared");
  return gid;
}

async function setupIngress(store) {
  const env = await store.read(store.slot("environment"));
  return env === null ? null : importServerSetupDeploymentReview(env).ingress;
}

export function ingressProbeAddress(address) {
  if (address === "0.0.0.0") return "127.0.0.1";
  if (address === "::") return "::1";
  return address;
}

async function verify(ingress, gateway = false) {
  const address = ingressProbeAddress(ingress.listenAddress);
  const origin = ingress.publicOrigin;
  const health = await ingressHttpsJson(origin, "/api/v1/health", address);
  if (health.status !== 200 || health.body?.status !== "ok")
    throw new Error("Managed Nginx listener health check failed");
  if (gateway) {
    const result = await ingressHttpsJson(
      origin,
      "/api/v1/environment",
      address,
    );
    if (result.status !== 401 || result.body?.error?.code !== "UNAUTHORIZED")
      throw new Error("Managed Nginx Gateway route check failed");
  }
}

const reload = () =>
  reloadNginxWorkers(systemctl("show", "-p", "MainPID", "--value"), () =>
    systemctl("reload"),
  );

const ingressActive = () =>
  systemctl("show", "-p", "ActiveState", "--value") === "active";

async function verifyRestoredListener(ingress) {
  if (ingress.tlsProvider === "automatic")
    run("/usr/bin/systemctl", ["start", "latex-renderer-lan-https.service"]);
  // A freshly started Type=simple unit may not accept connections yet.
  for (let attempt = 0; ; attempt++) {
    try {
      await verify(ingress);
      return;
    } catch (error) {
      if (attempt === 9) throw error;
      await delay(200);
    }
  }
}

const bridge = "latex-renderer-lan-https.service";

async function recoverIngress(operation) {
  try {
    return await operation();
  } catch (error) {
    if (await managedIngressPending().catch(() => true)) {
      // The master may still have candidate workers even after disk rollback.
      // Also cancel automatic service restarts if recovery could not start it.
      try {
        run("/usr/bin/systemctl", ["stop", bridge, unit]);
      } catch (stopError) {
        throw new AggregateError(
          [error, stopError],
          "Could not stop managed ingress",
          { cause: stopError },
        );
      }
    }
    throw error;
  }
}

async function activatePredecessor(ingress) {
  if (ingress?.mode !== "standalone")
    throw new Error(
      "Managed Nginx recovery requires the trusted ingress review",
    );
  systemctl("restart");
  await verifyRestoredListener(ingress);
}

async function runMigration(recoveryOnly) {
  const parentLock =
    process.env.LATEX_RENDERER_PARENT_MUTATION_LOCK === "application-update";
  // Systemd may need to recover an authentication or setup transaction before
  // starting consumers. Wait for its guard before taking the foreground lock.
  // The application update already started its consumers before migration.
  if (!parentLock && (await managedIngressPending()))
    run("/usr/bin/systemctl", [
      "start",
      "latex-renderer-authentication-recovery.service",
    ]);
  const lock = parentLock ? null : await acquireMutationLock();
  try {
    const gid = managedIngressGroup();
    const store = installationStore(gid);
    if (await store.journal())
      throw new Error(
        "Server setup recovery must finish before ingress migration",
      );
    await recoverIngress(async () => {
      await recoverManagedIngress({
        path: managedIngressPath,
        gid,
        activate: async () => activatePredecessor(await setupIngress(store)),
      });
      if (!recoveryOnly) await migrate(store, gid);
    });
  } finally {
    await lock?.release();
  }
}

async function migrate(store, gid) {
  const { serverSetupIngressCheckArgs } =
    await import("./server-setup-initial-host.mjs");
  const ingress = await setupIngress(store).catch(() => null);
  const result = await migrateManagedIngress({
    path: managedIngressPath,
    gid,
    ingress,
    validate: (path) => {
      if (!ingressActive())
        throw new Error("Managed Nginx service is inactive");
      run(
        "/usr/bin/systemd-run",
        serverSetupIngressCheckArgs(
          path,
          "latex-renderer-ingress-update-check",
        ),
      );
    },
    reload,
    verify: () => verify(ingress, true),
    restore: () => activatePredecessor(ingress),
  });
  if (result.status === "migrated") {
    console.log(`Managed Nginx ingress update: migrated (${result.mode})`);
    console.log(
      `Previous managed Nginx configuration: ${managedIngressBackup(managedIngressPath)}`,
    );
  } else if (result.status === "manual-merge") {
    console.log(
      "Managed Nginx ingress update: manual merge required (setup provenance could not be verified)",
    );
  } else {
    console.log("Managed Nginx ingress update: already current");
  }
}

if (isMainModule(import.meta.url)) {
  const [verb, ...extra] = process.argv.slice(2);
  if (
    process.geteuid() !== 0 ||
    extra.length ||
    ![undefined, "--recover"].includes(verb)
  )
    throw new Error("Root deployment required");
  runMigration(verb === "--recover").catch((error) => {
    for (const detail of error instanceof AggregateError
      ? error.errors
      : [error])
      console.error(`Managed Nginx ingress update error: ${detail.message}`);
    process.exitCode = 1;
  });
}
