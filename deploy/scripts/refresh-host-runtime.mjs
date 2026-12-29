import { execFileSync } from "node:child_process";
import { lstat, readdir, readlink, realpath, rm, stat } from "node:fs/promises";
import { tryCollectionLock } from "./updater-slot-entry.mjs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import {
  acquireInheritedMutationLock,
  acquireInheritedMutationLockForPath,
} from "./inherited-mutation-lock.mjs";
import {
  HOST_MUTATION_DIRECTORY,
  openHostMutationLockForPath,
  readMutationIdentity,
  sameInode,
} from "./mutation-lock.mjs";
import { isMainModule } from "./is-main-module.mjs";
import { HTTP_SERVICE_PORTS } from "./http-services.mjs";
import {
  isHostRuntimeGeneration,
  recordHostRuntimeResult,
  replaceHostRuntimeLink,
  stageHostRuntime,
} from "./host-runtime-generation.mjs";
import { serverToolchainStatus } from "./server-toolchain-status.mjs";

const root = "/opt/latex-renderer/host-runtime";
const databasePath = "/var/lib/latex-renderer/renderer.sqlite3";
const launchers = [
  ["/usr/local/bin/node", "bin/node"],
  ["/usr/local/bin/corepack", "corepack/dist/corepack.js"],
];
const nodeUnits = [
  "api",
  "admin-api",
  "admin-web",
  "internal-api",
  "image-manager",
  "remote-mcp",
  "standalone-gateway",
  "web",
  "worker",
  "update-manager",
  "public-mcp-agent",
  "public-mcp-gateway",
  "lan-https",
  "lan-authority",
].map((name) => `latex-renderer-${name}.service`);

function run(executable, args) {
  return execFileSync(executable, args, {
    encoding: "utf8",
    env: { PATH: "/usr/local/bin:/usr/bin:/bin", LANG: "C.UTF-8" },
    timeout: 120_000,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

async function entry(path) {
  return lstat(path).catch((error) => {
    if (
      error.code !== "ENOENT" ||
      error.syscall !== "lstat" ||
      error.path !== path
    )
      throw error;
  });
}

async function pointer(name) {
  const path = join(root, name);
  const info = await entry(path);
  if (!info) return null;
  const target =
    info.uid === 0 && info.isSymbolicLink() && (await readlink(path));
  if (target !== "." && !isHostRuntimeGeneration(target))
    throw new Error(`Invalid host runtime pointer: ${name}`);
  const directory = await entry(join(root, target));
  if (
    !directory?.isDirectory() ||
    directory.uid !== 0 ||
    directory.mode & 0o022
  )
    throw new Error(`Invalid host runtime generation: ${name}`);
  return target;
}

async function managedLaunchers() {
  for (const [launcher, relative] of launchers) {
    const stat = await entry(launcher);
    if (!stat?.isSymbolicLink() || stat.uid !== 0) return false;
    const target = await readlink(launcher);
    if (
      target !== join(root, relative) &&
      target !== join(root, "active", relative)
    )
      return false;
  }
  return true;
}

function renderBusy(path) {
  const db = new DatabaseSync(path, {
    readOnly: true,
    timeout: 2000,
  });
  try {
    const variants = db
      .prepare(
        "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='job_preview_variants'",
      )
      .get();
    return Boolean(
      db
        .prepare(
          `
      SELECT 1 FROM jobs
      WHERE status IN ('validating', 'running') OR lease_owner IS NOT NULL
      UNION ALL SELECT 1 FROM job_preview_requests WHERE status = 'running'
      ${variants ? "UNION ALL SELECT 1 FROM job_preview_variants WHERE status = 'running'" : ""}
      UNION ALL SELECT 1 FROM pdf_inspections WHERE status = 'running'
      UNION ALL SELECT 1 FROM document_probes WHERE status = 'running'
      LIMIT 1
    `,
        )
        .get(),
    );
  } finally {
    db.close();
  }
}

export async function tryAcquireHostRuntimeActivation(root, path) {
  // The Worker takes a shared lock on this directory through claim commit.
  // Take the exclusive lock before the final busy check and hold it through
  // service validation or rollback. Queued work can still be registered.
  const lock = await acquireInheritedMutationLockForPath(root, {
    directory: true,
  });
  try {
    if (path === null || !renderBusy(path)) return lock;
  } catch (error) {
    await lock.release();
    throw error;
  }
  await lock.release();
}

function installedAptClient() {
  try {
    return (
      run("/usr/bin/dpkg-query", [
        "-W",
        "-f=${db:Status-Status}",
        "n624-latex",
      ]) === "installed"
    );
  } catch (error) {
    if (error.status === 1) return false;
    throw error;
  }
}

async function activeNodeUnits() {
  const lines = run("/usr/bin/systemctl", [
    "show",
    "--property=Id",
    "--property=MainPID",
    ...nodeUnits,
  ]);
  const node = await realpath(launchers[0][0]);
  const units = [];
  for (const block of lines.split("\n\n")) {
    const name = /^Id=(.*)$/m.exec(block)?.[1];
    const pid = /^MainPID=([1-9][0-9]*)$/m.exec(block)?.[1];
    if (!name || !pid || !nodeUnits.includes(name)) continue;
    const executable = await readlink(`/proc/${pid}/exe`).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (executable === node) units.push(name);
  }
  return units;
}

async function restartAndCheck(units) {
  if (units.length === 0) return;
  run("/usr/bin/systemctl", ["restart", ...units]);
  await Promise.all(units.map(checkService));
}

export async function waitForUpdateManagerSocket({
  systemctl = run,
  inspect = entry,
  sleep = delay,
} = {}) {
  const unit = "latex-renderer-update-manager.service";
  for (let attempt = 1; attempt <= 30; attempt++) {
    try {
      systemctl("/usr/bin/systemctl", ["is-active", "--quiet", unit]);
    } catch (cause) {
      throw new Error(
        "Update Manager service stopped before its socket became ready",
        { cause },
      );
    }
    if ((await inspect("/run/latex-renderer/update-manager.sock"))?.isSocket())
      return;
    if (attempt < 30) await sleep(1000);
  }
  throw new Error(
    "Update Manager socket did not become ready after 30 attempts",
  );
}

async function checkService(unit) {
  const port = HTTP_SERVICE_PORTS[unit];
  if (port && unit !== "latex-renderer-standalone-gateway.service") {
    const deadline = Date.now() + 30_000;
    while (true) {
      const response = await globalThis
        .fetch(`http://127.0.0.1:${port}/health`, {
          redirect: "error",
          signal: globalThis.AbortSignal.timeout(2000),
        })
        .catch(() => null);
      await response?.body?.cancel();
      if (response?.ok) break;
      if (Date.now() >= deadline)
        throw new Error(`The service did not become healthy: ${unit}`);
      await delay(200);
    }
  }
  if (unit === "latex-renderer-update-manager.service")
    await waitForUpdateManagerSocket();
  run("/usr/bin/systemctl", ["is-active", unit]);
  const pid = run("/usr/bin/systemctl", [
    "show",
    "--value",
    "--property=MainPID",
    unit,
  ]);
  if (
    !/^[1-9][0-9]*$/.test(pid) ||
    (await readlink(`/proc/${pid}/exe`)) !== (await realpath(launchers[0][0]))
  )
    throw new Error(
      `The service did not start with the selected Node.js: ${unit}`,
    );
}

export async function cleanGenerations(
  keep,
  root = "/opt/latex-renderer/host-runtime",
  uid = 0,
  beforeCollection,
) {
  const device = (await lstat(root)).dev;
  for (const name of await readdir(root)) {
    if (keep.includes(name)) continue;
    if (
      !isHostRuntimeGeneration(name) &&
      !/^\.runtime-(?:stage|link)-[A-Za-z0-9]{6}$/.test(name)
    )
      continue;
    const path = join(root, name);
    const info = await lstat(path);
    if (
      !info.isDirectory() ||
      info.uid !== uid ||
      info.dev !== device ||
      info.mode & 0o022
    )
      throw new Error("Unexpected entry in the managed runtime directory");
    await beforeCollection?.();
    const lock = await tryCollectionLock(path, dirname(root), uid);
    if (!lock) continue;
    try {
      await beforeCollection?.();
      await rm(path, { recursive: true });
    } finally {
      await lock.close();
    }
  }
}

async function requireRefreshIdle(lock) {
  // Reopen for identity only. The original description owns the flock.
  const handle = await openHostMutationLockForPath(HOST_MUTATION_DIRECTORY, 0);
  try {
    const held = await readMutationIdentity("self", lock.fd);
    if (!held || !sameInode(held, await handle.stat({ bigint: true })))
      throw new Error("Missing exclusive runtime refresh lock");
  } finally {
    await handle.close();
  }
  const { installationJournal } = await import("./server-install-files.mjs");
  await installationJournal.checkSetupJournals();
}

// Boot is a prerequisite of setup and authentication recovery. Its only
// exception to the journal veto is to undo an unfinished active trial.
async function recoverBootTrial(lock, active, confirmed) {
  let idle = true;
  try {
    await requireRefreshIdle(lock);
  } catch (error) {
    if (error.code !== "RECOVERY_REQUIRED") throw error;
    idle = false;
  }
  const node = join(root, confirmed, "bin/node");
  const metadata = { bigint: true };
  const selected = await lstat(node, metadata);
  if (
    !(await managedLaunchers()) ||
    (await pointer("active")) !== active ||
    (await pointer("confirmed")) !== confirmed ||
    (await realpath(node)) !== node ||
    !selected.isFile() ||
    selected.uid !== 0n ||
    !(selected.mode & 0o111n) ||
    selected.mode & 0o022n ||
    !sameInode(selected, await stat("/proc/self/exe", metadata))
  )
    throw new Error("Changed confirmed boot runtime");
  await replaceHostRuntimeLink(join(root, "active"), confirmed);
  if (idle) {
    await requireRefreshIdle(lock);
    await recordHostRuntimeResult(root, {
      status: "rolled-back",
      checkedAt: new Date().toISOString(),
    });
  }
  console.log("Restored the previous confirmed Node.js / Corepack generation.");
}

async function refresh(bootRecovery) {
  const directory = await entry(root);
  if (!directory) return;
  if (!directory.isDirectory() || directory.uid !== 0 || directory.mode & 0o022)
    throw new Error("Untrusted managed runtime directory");
  if (!(await managedLaunchers())) return;
  const lock = await acquireInheritedMutationLock();
  let admitted = false;
  const check = async () => {
    admitted = false;
    await requireRefreshIdle(lock);
    admitted = true;
  };
  const replace = async (path, target) => {
    await check();
    await replaceHostRuntimeLink(path, target);
  };
  let activation;
  try {
    if (!bootRecovery) await check();
    const confirmed = await pointer("confirmed");
    const active = await pointer("active");
    if (active !== null && confirmed === null)
      throw new Error("Managed Node.js has no confirmed runtime");
    if (confirmed !== null && active !== confirmed) {
      activation = await tryAcquireHostRuntimeActivation(
        root,
        bootRecovery ? null : databasePath,
      );
      if (!activation) return;
      if (bootRecovery) return await recoverBootTrial(lock, active, confirmed);
      const trialUnits = active === null ? [] : await activeNodeUnits();
      await replace(join(root, "active"), confirmed);
      await check();
      await restartAndCheck(trialUnits);
      await check();
      await recordHostRuntimeResult(root, {
        status: "rolled-back",
        checkedAt: new Date().toISOString(),
      });
      await activation.release();
      activation = undefined;
      console.log(
        "Restored the previous confirmed Node.js / Corepack generation.",
      );
    }
    if (bootRecovery || !installedAptClient()) return;
    const { apt } = await serverToolchainStatus({
      nodePath: launchers[0][0],
      corepackPath: launchers[1][0],
      nodeVersion: globalThis[Symbol.for("latex-renderer.runRecovery")]
        ? process.versions.node
        : run(launchers[0][0], ["--version"]).slice(1),
    });
    if (apt?.status !== "available" || renderBusy(databasePath)) return;
    await check();
    await cleanGenerations([confirmed], root, 0, check);
    await check();
    const generation = await stageHostRuntime({
      root,
      library: "/usr/lib/n624-latex/runtime",
      nodeVersion: apt.nodeVersion,
      corepackVersion: apt.corepackVersion,
      beforeChange: check,
    });
    activation = await tryAcquireHostRuntimeActivation(root, databasePath);
    if (!activation || !installedAptClient()) return;
    const units = await activeNodeUnits();
    const prior = confirmed ?? ".";
    if (confirmed === null) {
      await replace(join(root, "confirmed"), prior);
      await replace(join(root, "active"), prior);
    }
    // Interrupted migration may have retargeted just one launcher.
    for (const [launcher, relative] of launchers) {
      if ((await readlink(launcher)) === join(root, relative))
        await replace(launcher, join(root, "active", relative));
    }
    await replace(join(root, "active"), generation);
    await check();
    try {
      await restartAndCheck(units);
      await replace(join(root, "confirmed"), generation);
    } catch (error) {
      // Losing admission during confirmation is an interruption, not a
      // failed service check. Leave the trial for a fresh locked owner.
      if (!admitted) throw error;
      await replace(join(root, "confirmed"), prior);
      await replace(join(root, "active"), prior);
      await check();
      await restartAndCheck(units);
      await check();
      await recordHostRuntimeResult(root, {
        status: "rolled-back",
        checkedAt: new Date().toISOString(),
      });
      throw error;
    }
    await check();
    await recordHostRuntimeResult(root, {
      status: "applied",
      checkedAt: new Date().toISOString(),
    });
    await cleanGenerations([generation, prior], root, 0, check);
    console.log(
      `Active toolchain updated to Node.js ${apt.nodeVersion}, Corepack ${apt.corepackVersion}.`,
    );
  } catch (error) {
    if (error.code !== "RECOVERY_REQUIRED") throw error;
    console.log(
      "Deferring toolchain update until transaction recovery is complete.",
    );
  } finally {
    try {
      await activation?.release();
    } finally {
      await lock.release();
    }
  }
}

if (isMainModule(import.meta.url)) {
  if (
    process.getuid() !== 0 ||
    process.argv.length > 3 ||
    (process.argv[2] !== undefined && process.argv[2] !== "--recover")
  )
    throw new Error(
      "Host runtime refresh requires root and accepts only --recover",
    );
  try {
    await refresh(process.argv[2] === "--recover");
  } catch (error) {
    if (error?.code === "MUTATION_LOCK_BUSY" && process.argv[2] === undefined)
      console.log(
        "The toolchain update will retry after the active mutation finishes.",
      );
    else throw error;
  }
}
