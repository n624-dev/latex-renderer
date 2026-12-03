import { syncDirectory, writeAtomic } from "./durable-storage.mjs";
import { isMainModule } from "./is-main-module.mjs";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmod, chown, lstat, mkdtemp, open, readFile, realpath, rename, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { URL } from "node:url";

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
  if (!info.isDirectory() || info.uid !== uid || info.gid !== gid ||
      (info.mode & 0o7777) !== mode || await realpath(path) !== path)
    throw new Error(`Unsafe Image Manager directory: ${path}`);
}

async function verifyManagerParent(path, uid) {
  const info = await lstat(path);
  if (!info.isDirectory() || info.uid !== uid || info.mode & 0o022)
    throw new Error(`Unsafe Image Manager parent: ${path}`);
  if (dirname(path) !== path) await verifyManagerParent(dirname(path), uid);
}

async function verifyManagerState(path, uid, gid) {
  for (const file of ["state.json", "activation-journal.json"]) {
    const entry = join(path, file);
    const info = await lstat(entry).catch(absent);
    if (!info) continue;
    if (!info.isFile() || info.uid !== uid || info.mode & 0o022 || info.nlink !== 1)
      throw new Error(`Unsafe Image Manager state: ${entry}`);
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
  await writeAtomic(statePath, `${JSON.stringify(state, null, 2)}\n`, 0o640, undefined, { uid, gid });
}

function verifyServiceAccess(path) {
  for (const user of ["latex-render-worker", "latex-renderer", "latex-renderer-update", "latex-renderer-backup", "latex-renderer-web"]) {
    execFileSync("/usr/sbin/runuser", ["-u", user, "--", "/bin/sh", "-ec", `
      test ! -w "$1"
      test ! -w "$2"
      test ! -w "$2/state.json"
      if [ "$3" = latex-render-worker ]; then
        test -x "$2" && { test ! -e "$2/state.json" || test -r "$2/state.json"; }
      fi
    `, "verify-image-manager-access", dirname(path), path, user], { timeout: 5_000 });
  }
}

async function moveManagerDirectory(previous, path) {
  try {
    await rename(previous, path);
  } catch (error) {
    if (error.code !== "EXDEV") throw error;
    // Some hosts mount the shared application data separately. Keep the old
    // state until a complete copy is published durably on the destination.
    const stage = await mkdtemp(join(dirname(path), ".image-manager-"));
    try {
      const copy = join(stage, "state");
      execFileSync("/usr/bin/cp", ["-a", "--", previous, copy], { timeout: 120_000 });
      execFileSync("/usr/bin/sync", ["-f", copy], { timeout: 120_000 });
      await rename(copy, path);
      await syncDirectory(dirname(path));
      await rm(previous, { recursive: true });
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
  }
  await syncDirectory(dirname(path));
  await syncDirectory(dirname(previous));
}

export async function migrateManagerDirectory(path, previous, uid, gid, verifyParent = verifyManagerParent) {
  await verifyParent(dirname(path), uid);
  if (!await lstat(path).catch(absent)) {
    const parent = dirname(previous);
    const info = await lstat(parent).catch(absent);
    if (info) {
      if (!info.isDirectory() || info.uid !== uid || await realpath(parent) !== parent)
        throw new Error(`Unsafe legacy Image Manager parent: ${parent}`);
      // Pin root-owned entries before looking at the legacy directory. The
      // service group can still write its own entries in the shared parent.
      const mode = info.mode & 0o7777;
      await chmod(parent, mode | 0o1000);
      try {
        const legacy = await lstat(previous).catch(absent);
        if (legacy) {
          if (!legacy.isDirectory() || legacy.uid !== uid || legacy.gid !== gid || legacy.mode & 0o022)
            throw new Error("Unsafe legacy Image Manager directory");
          for (const dir of ["operations", "tmp"]) {
            const child = join(previous, dir);
            const entry = await lstat(child).catch(absent);
            if (entry && (!entry.isDirectory() || entry.uid !== uid || entry.mode & 0o022))
              throw new Error(`Unsafe legacy Image Manager directory: ${child}`);
          }
          await verifyManagerState(previous, uid, gid);
          await revokeMigratedCheckpoint(previous, uid, gid);
          await moveManagerDirectory(previous, path);
        }
      } finally {
        await chmod(parent, mode);
      }
    }
  } else {
    const info = await lstat(path);
    if (!info.isDirectory() || info.uid !== uid || info.gid !== gid || info.mode & 0o022)
      throw new Error("Unsafe Image Manager state directory");
    await verifyManagerState(path, uid, gid);
  }
}

export async function installManagerTmpfiles(
  directory = "/etc/tmpfiles.d",
  apply = (path) =>
    execFileSync("systemd-tmpfiles", ["--create", path], { timeout: 30_000 }),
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

if (isMainModule(import.meta.url)) {
  if (process.getuid() !== 0 || process.argv.length !== 2)
    throw new Error(
      "Manager tmpfiles installation requires root without arguments",
    );
  const gid = Number(execFileSync("getent", ["group", "latex-renderer"], {
    encoding: "utf8", timeout: 5_000,
  }).split(":")[2]);
  if (!Number.isInteger(gid) || gid <= 0) throw new Error("Invalid Image Manager group");
  await migrateManagerDirectory(managerDirectory, oldManagerDirectory, 0, gid);
  await installManagerTmpfiles();
  await verifyManagerDirectory(managerDirectory, 0, gid, 0o2750);
  for (const name of ["tmp", "operations"])
    await verifyManagerDirectory(join(managerDirectory, name), 0, gid, 0o750);
  verifyServiceAccess(managerDirectory);
}
