import { syncDirectory, writeAtomic } from "./durable-storage.mjs";
import { runtimeEnvironment, runtimeMode } from "./runtime-mode.mjs";
import { isMainModule } from "./is-main-module.mjs";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  chmod,
  chown,
  lstat,
  mkdir,
  open,
  readFile,
  realpath,
  rename,
  rm,
  stat,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { URL } from "node:url";
import { parseEnv } from "node:util";

// Keep the historical filename: installing a second policy leaves conflicting
// legacy ownership/age rules active on upgrades from old hosts.
const name = "latex-renderer-image-manager.conf";
const managerDirectory = "/var/lib/latex-renderer-image-manager";
const oldManagerDirectory = "/var/lib/latex-renderer/image-manager";
const absent = (error) => {
  if (error.code !== "ENOENT") throw error;
  return null;
};

async function verifyManagerDirectory(path, uid, gid, mode) {
  const info = await lstat(path);
  if (
    !info.isDirectory() ||
    info.uid !== uid ||
    info.gid !== gid ||
    (info.mode & 0o7777) !== mode ||
    (await realpath(path)) !== path
  )
    throw new Error(`Unsafe Image Manager directory: ${path}`);
}

async function verifyManagerParent(path, uid) {
  const info = await lstat(path);
  if (!info.isDirectory() || info.uid !== uid || info.mode & 0o022)
    throw new Error(`Unsafe Image Manager parent: ${path}`);
  if (dirname(path) !== path) await verifyManagerParent(dirname(path), uid);
}

async function verifyManagerState(path, uid, gid, normalize) {
  for (const file of ["state.json", "activation-journal.json"]) {
    const entry = join(path, file);
    const info = await lstat(entry).catch(absent);
    if (!info) continue;
    if (
      !info.isFile() ||
      info.uid !== uid ||
      info.mode & 0o022 ||
      info.nlink !== 1
    )
      throw new Error(`Unsafe Image Manager state: ${entry}`);
    if (!normalize) continue;
    if (info.gid !== gid) await chown(entry, uid, gid);
    if ((info.mode & 0o7777) !== 0o640) await chmod(entry, 0o640);
  }
}

async function revokeMigratedCheckpoint(path, uid, gid) {
  const statePath = join(path, "state.json");
  const contents = await readFile(statePath, "utf8").catch(absent);
  if (contents === null) return;
  const state = JSON.parse(contents);
  if (!state.securityCatalog?.confirmedUntil) return;
  // Retain known affected scope and the replay floor. Renew authorization
  // from the publication head once the checkpoint has a protected location.
  state.securityCatalog.confirmedUntil = null;
  await writeAtomic(
    statePath,
    `${JSON.stringify(state, null, 2)}\n`,
    0o640,
    undefined,
    { uid, gid },
  );
}

const readyMarker = ".legacy-state-ready";
const compatibilityUnit = "latex-renderer-image-state-compatibility.service";

export function validateManagerStateOverrides(
  environment,
  path = managerDirectory,
  previous = oldManagerDirectory,
) {
  const root = environment.IMAGE_MANAGER_STATE_ROOT ?? path;
  const file = environment.IMAGE_MANAGER_STATE_FILE;
  if (
    ![path, previous].includes(root) ||
    (file !== undefined &&
      ![join(path, "state.json"), join(previous, "state.json")].includes(file))
  )
    throw new Error(
      "Image Manager state overrides must use the protected store or its legacy compatibility path",
    );
}

async function writeCompatibilityUnit(units) {
  const dependency = join(units, "latex-renderer-image-manager.service.d");
  await mkdir(dependency, { recursive: true, mode: 0o755 });
  await writeAtomic(
    join(units, compatibilityUnit),
    await readFile(new URL(`../systemd/${compatibilityUnit}`, import.meta.url)),
    0o644,
  );
  await writeAtomic(
    join(dependency, "state-compatibility.conf"),
    `[Unit]\nRequires=${compatibilityUnit}\nAfter=${compatibilityUnit}\n[Service]\nReadWritePaths=${managerDirectory} ${oldManagerDirectory}\n`,
    0o644,
  );
}

async function installCompatibilityUnit() {
  const units = "/etc/systemd/system";
  await writeCompatibilityUnit(units);
  execFileSync("/usr/bin/systemctl", ["enable", compatibilityUnit], {
    timeout: 30_000,
  });
  await syncDirectory(join(units, "sysinit.target.wants"));
  await syncDirectory(units);
}

function activateCompatibilityMount() {
  execFileSync("/usr/bin/systemctl", ["start", compatibilityUnit], {
    timeout: 30_000,
  });
}

function copyManagerDirectory(previous, stage) {
  // Always copy. This also works when the source is across devices or is itself
  // a mount point. The old path remains usable until the alias is activated.
  execFileSync("/usr/bin/cp", ["-a", "--", `${previous}/.`, stage], {
    timeout: 120_000,
  });
}

async function stateVersion(path, configured) {
  const file = join(path, "state.json");
  const info = await lstat(file).catch(absent);
  if (!info) return { matches: false, modified: -1 };
  const saved = JSON.parse(await readFile(file, "utf8"));
  const recorded = Date.parse(saved.updatedAt);
  return {
    matches: Boolean(
      configured && saved.current?.runtimeImageId === configured,
    ),
    modified: Number.isFinite(recorded) ? recorded : info.mtimeMs,
  };
}

async function verifySource(path, uid, gid, normalize = false) {
  const info = await lstat(path);
  if (!info.isDirectory() || info.uid !== uid || info.mode & 0o022)
    throw new Error(`Unsafe Image Manager directory: ${path}`);
  for (const name of ["operations", "tmp"]) {
    const child = await lstat(join(path, name)).catch(absent);
    if (
      child &&
      (!child.isDirectory() || child.uid !== uid || child.mode & 0o022)
    )
      throw new Error(`Unsafe Image Manager directory: ${join(path, name)}`);
  }
  await verifyManagerState(path, uid, gid, normalize);
}

export async function migrateManagerDirectory(
  path,
  previous,
  uid,
  gid,
  {
    environment = {},
    verifyParent = verifyManagerParent,
    prepareAlias = installCompatibilityUnit,
    activateAlias = activateCompatibilityMount,
    copyDirectory = copyManagerDirectory,
  } = {},
) {
  if (
    [path, previous].some(
      (directory) =>
        typeof directory !== "string" ||
        !directory.startsWith("/") ||
        resolve(directory) !== directory,
    )
  )
    throw new Error(
      "Image Manager state migration requires absolute normalized paths",
    );
  validateManagerStateOverrides(environment, path, previous);
  await verifyParent(dirname(path), uid);
  const parent = dirname(previous);
  const parentInfo = await lstat(parent);
  if (
    !parentInfo.isDirectory() ||
    parentInfo.uid !== uid ||
    (await realpath(parent)) !== parent
  )
    throw new Error(`Unsafe legacy Image Manager parent: ${parent}`);

  // Pin the legacy entry during cutover. Once installed, the bind mount
  // itself prevents replacement. Preserve shared app permissions for files
  // such as SQLite sidecars written by multiple service accounts.
  const parentMode = parentInfo.mode & 0o7777;
  await chmod(parent, parentMode | 0o1000);
  try {
    const target = await lstat(path).catch(absent);
    if (target) await verifySource(path, uid, gid);
    const ready = Boolean(
      target && (await lstat(join(path, readyMarker)).catch(absent)),
    );
    const legacy = await lstat(previous).catch(absent);
    if (legacy && !ready) await verifySource(previous, uid, gid);
    if (!legacy) {
      await mkdir(previous, { mode: 0o750 });
      await chown(previous, uid, gid);
      await syncDirectory(parent);
    }
    await prepareAlias();

    if (!ready) {
      let useLegacy = Boolean(legacy && !target);
      if (legacy && target) {
        // Recover hosts previously interrupted by the old, unmarked migration.
        // Prefer the state that identifies renderer.env, then the latest write.
        const old = await stateVersion(previous, environment.RENDERER_IMAGE);
        const current = await stateVersion(path, environment.RENDERER_IMAGE);
        useLegacy =
          old.matches !== current.matches
            ? old.matches
            : old.modified > current.modified;
      }
      if (useLegacy || !target) {
        const stage = join(dirname(path), `.${basename(path)}-migration`);
        await rm(stage, { recursive: true, force: true });
        await mkdir(stage, { mode: 0o750 });
        try {
          if (useLegacy) await copyDirectory(previous, stage);
          await chown(stage, uid, gid);
          await chmod(stage, 0o2750);
          await verifySource(stage, uid, gid, true);
          await revokeMigratedCheckpoint(stage, uid, gid);
          await writeAtomic(join(stage, readyMarker), "", 0o600);
          execFileSync("/usr/bin/sync", ["-f", "--", stage], {
            timeout: 120_000,
          });
          if (target) await rm(path, { recursive: true });
          // Publishing the ready marker and its complete store is one rename.
          // Before this point a retry copies the live legacy store again.
          await rename(stage, path);
          await syncDirectory(dirname(path));
        } finally {
          await rm(stage, { recursive: true, force: true });
        }
      } else {
        await verifySource(path, uid, gid, true);
        await writeAtomic(join(path, readyMarker), "", 0o600);
      }
    }
    await activateAlias(path, previous);
    const old = await stat(previous);
    const current = await stat(path);
    if (old.dev !== current.dev || old.ino !== current.ino)
      throw new Error(
        "Image Manager compatibility mount does not share the protected store",
      );
    await verifyManagerState(path, uid, gid, true);
  } finally {
    await chmod(parent, parentMode);
  }
}

export async function installManagerTmpfiles(
  directory = "/etc/tmpfiles.d",
  apply = (path) =>
    execFileSync("/usr/bin/systemd-tmpfiles", ["--create", "--", path], {
      timeout: 30_000,
    }),
) {
  directory = resolve(directory);
  const parent = await lstat(directory);
  if (
    !parent.isDirectory() ||
    parent.uid !== process.getuid() ||
    parent.mode & 0o022 ||
    (await realpath(directory)) !== directory
  )
    throw new Error("Manager tmpfiles policy requires a trusted directory");
  const target = join(directory, name);
  try {
    const info = await lstat(target);
    if (!info.isFile() || info.uid !== parent.uid || info.nlink !== 1)
      throw new Error("Manager tmpfiles policy must be an owned regular file");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const data = await readFile(
    new URL(`../tmpfiles.d/${name}`, import.meta.url),
  );
  const temporary = join(directory, `.${name}.${randomUUID()}.tmp`);
  try {
    const file = await open(temporary, "wx", 0o600);
    try {
      await file.writeFile(data);
      await file.chmod(0o644);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temporary, target);
    const dir = await open(directory, "r");
    try {
      await dir.sync();
    } finally {
      await dir.close();
    }
    // No --clean during deployment. Never age-delete an active operation.
    // Failure propagates before the application current pointer is switched.
    await apply(target);
  } finally {
    await rm(temporary, { force: true });
  }
}

// Keep the legacy restore script out of both deployment and later manager
// startups. The Runtime and inventory already published by the current driver
// remain the configuration used by the old application's consumers.
export async function configureRuntimeRestore(
  source,
  units = "/etc/systemd/system",
  values,
) {
  const advisoryGate = await lstat(
    join(source, "deploy/scripts/security-advisories.mjs"),
  ).catch(absent);
  const gated = advisoryGate?.isFile() === true;
  const managerDropIn = join(units, "latex-renderer-image-manager.service.d");
  const refreshDropIn = join(units, "latex-renderer-image-refresh.service.d");
  const guard = join(managerDropIn, "preserve-runtime.conf");
  const refresh = join(refreshDropIn, "preserve-runtime.conf");
  if (gated) {
    for (const path of [refresh, guard]) {
      if (!(await stat(path).catch(absent))) continue;
      await rm(path);
      await syncDirectory(dirname(path));
    }
  } else {
    const compact =
      runtimeMode(
        values ??
          runtimeEnvironment(
            (await readFile("/etc/latex-renderer/renderer.env", "utf8").catch(
              absent,
            )) ?? "",
          ),
      ) === "compact";
    await writeCompatibilityUnit(units);
    await mkdir(managerDropIn, { recursive: true, mode: 0o755 });
    await mkdir(refreshDropIn, { recursive: true, mode: 0o755 });
    // These files can survive an interrupted re-upgrade. At service start
    // follow the active release, whose WorkingDirectory is current.
    await writeAtomic(
      guard,
      [
        "[Service]",
        "ExecStartPre=",
        ...(compact
          ? []
          : [
              "ExecStartPre=/bin/sh deploy/scripts/wait-rootless-docker.sh",
              "ExecStartPre=/bin/sh -c 'if test -f deploy/scripts/security-advisories.mjs; then " +
                "if grep -Fq -- --defer-rebuild deploy/systemd/latex-renderer-image-manager.service 2>/dev/null; " +
                "then exec /bin/sh deploy/scripts/restore-managed-runtime.sh --cold --defer-rebuild; " +
                "else exec /bin/sh deploy/scripts/restore-managed-runtime.sh --cold; fi; fi'",
            ]),
        "",
      ].join("\n"),
      0o644,
    );
    await writeAtomic(
      refresh,
      "[Unit]\nConditionPathExists=/opt/latex-renderer/current/deploy/scripts/security-advisories.mjs\n",
      0o644,
    );
  }
  return gated;
}

if (isMainModule(import.meta.url)) {
  if (process.getuid() !== 0)
    throw new Error("Manager tmpfiles installation requires root");
  if (
    process.argv[2] === "--configure-runtime-restore" &&
    process.argv.length === 4
  ) {
    console.log(
      (await configureRuntimeRestore(process.argv[3])) ? "gated" : "preserve",
    );
    process.exit(0);
  }
  if (process.argv.length !== 2)
    throw new Error("Unexpected manager tmpfiles arguments");
  const gid = Number(
    execFileSync("/usr/bin/getent", ["group", "latex-renderer"], {
      encoding: "utf8",
      timeout: 5_000,
    }).split(":")[2],
  );
  if (!Number.isInteger(gid) || gid <= 0)
    throw new Error("Invalid Image Manager group");
  const environment = parseEnv(
    (await readFile("/etc/latex-renderer/renderer.env", "utf8").catch(
      absent,
    )) ?? "",
  );
  validateManagerStateOverrides(process.env);
  await migrateManagerDirectory(managerDirectory, oldManagerDirectory, 0, gid, {
    environment,
  });
  await installManagerTmpfiles();
  await verifyManagerDirectory(managerDirectory, 0, gid, 0o2750);
  for (const name of ["tmp", "operations"])
    await verifyManagerDirectory(join(managerDirectory, name), 0, gid, 0o750);
}
