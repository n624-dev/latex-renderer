import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import { lstat, open, readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  isMutationLockPlaceholder,
  optionalStat,
} from "./host-mutation-boot.mjs";
import {
  checkRuntimeParent,
  openHostMutationLockForPath,
  sameInode,
} from "./mutation-lock.mjs";

const bits = { bigint: true };
const bootstrap =
  "/opt/latex-renderer/updater/bootstrap-v1/updater-bootstrap.mjs";

async function processEntry(read) {
  try {
    return await read();
  } catch (error) {
    if (!["ENOENT", "ESRCH", "EBADF"].includes(error.code)) throw error;
    return null;
  }
}

// fdinfo reports locks on the open description, including those acquired by a
// short-lived flock subprocess and inherited by the deployment driver.
export function heldMutationIdentity(pid, fd) {
  return processEntry(async () => {
    const prefix = `/proc/${pid}`;
    const info = await stat(`${prefix}/fd/${fd}`, bits);
    if (!info.isFile()) return null;
    const descriptor = await readFile(`${prefix}/fdinfo/${fd}`, "utf8");
    const holdsLock = descriptor.split("\n").some((line) => {
      const lock =
        /^lock:\s+\d+: FLOCK\s+ADVISORY\s+WRITE\s+-?\d+\s+([\da-f]+):([\da-f]+):(\d+)\s+0\s+EOF$/i.exec(
          line,
        );
      const major =
        ((info.dev >> 8n) & 0xfffn) | ((info.dev >> 32n) & 0xfffff000n);
      const minor = (info.dev & 0xffn) | ((info.dev >> 12n) & 0xffffff00n);
      return (
        lock &&
        BigInt(`0x${lock[1]}`) === major &&
        BigInt(`0x${lock[2]}`) === minor &&
        BigInt(lock[3]) === info.ino
      );
    });
    const current = await stat(`${prefix}/fd/${fd}`, bits);
    return holdsLock && sameInode(current, info) ? current : null;
  });
}

// Called while the protected directory is private and both locks are held.
// The only references that may remain are the driver's inherited descriptions.
export async function requireDrainedMutationReaders(identity) {
  const held = await heldMutationIdentity("self", 9);
  if (!held || !sameInode(held, identity)) throw new Error("Expected the held protected lock");
  // A Linux write lease requires the driver's open description to be the
  // only open description. Duplicated inherited descriptors are permitted.
  try {
    execFileSync("/usr/bin/python3", ["-I", "-B", "-S", "-c",
      "import fcntl; fcntl.fcntl(3, fcntl.F_SETLEASE, fcntl.F_WRLCK); fcntl.fcntl(3, fcntl.F_SETLEASE, fcntl.F_UNLCK)"],
      { stdio: ["ignore", "ignore", "pipe", 9], timeout: 5000 });
  } catch {
    throw Object.assign(new Error("Wait for existing mutation readers to finish"), {
      code: "MUTATION_LOCK_BUSY",
    });
  }
}

export async function openLegacyLock(directory, entry, rootUid) {
  await checkRuntimeParent(directory, rootUid);
  const socket = await lstat(directory, bits);
  const root = BigInt(rootUid);
  const updater =
    socket.uid === root && entry.uid === root
      ? root
      : BigInt(
          execFileSync("/usr/bin/id", ["-u", "latex-renderer-update"], {
            encoding: "utf8",
            timeout: 5_000,
          }).trim(),
        );
  const validOwner = (uid) => uid === root || uid === updater;
  const validEntry = (info) =>
    info.isFile() &&
    info.nlink === 1n &&
    !(info.mode & 0o002n) &&
    validOwner(info.uid) &&
    sameInode(info, entry);
  if (
    !socket.isDirectory() ||
    socket.mode & 0o002n ||
    !validOwner(socket.uid) ||
    !validEntry(entry)
  )
    throw new Error("Invalid legacy mutation lock");
  const path = join(directory, "mutation.lock");
  const handle = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    if (
      !validEntry(await handle.stat(bits)) ||
      !validEntry(await lstat(path, bits)) ||
      !sameInode(socket, await lstat(directory, bits))
    )
      throw new Error("Legacy mutation lock identity changed");
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}

export async function readDirectMutationLayout(
  directory,
  socketDirectory,
  rootUid,
) {
  const compat = await optionalStat(join(socketDirectory, "mutation.lock"));
  const protectedLock = await optionalStat(join(directory, "mutation.lock"));
  const legacyOnly = Boolean(
    compat &&
      (!protectedLock ||
        (!sameInode(compat, protectedLock) &&
          (protectedLock.mode & 0o7777n) === 0n)),
  );
  if (legacyOnly) {
    await checkRuntimeParent(directory, rootUid);
    const parent = await optionalStat(directory);
    const owner = BigInt(rootUid);
    if (
      parent &&
      (!parent.isDirectory() || parent.uid !== owner || parent.mode & 0o022n)
    )
      throw new Error("Invalid protected mutation directory");
    if (protectedLock && !isMutationLockPlaceholder(protectedLock, owner))
      throw new Error("Invalid protected mutation lock placeholder");
  }
  return { compat, protectedLock, legacyOnly };
}

// Direct deployment passes its primary lock on fd 9 and a separate legacy
// lock, when needed, on fd 8. Before migration fd 9 holds the legacy inode.
export async function verifyDirectMutationLocks(directory, socketDirectory) {
  const { compat, legacyOnly } = await readDirectMutationLayout(
    directory,
    socketDirectory,
    0,
  );
  const primary = await heldMutationIdentity("self", 9);
  const secondary = await heldMutationIdentity("self", 8);
  let protectedLock = null;
  if (!legacyOnly) {
    const handle = await openHostMutationLockForPath(directory, 0);
    try {
      if (!primary || !sameInode(primary, await handle.stat(bits)))
        throw new Error("Missing held protected mutation lock");
      protectedLock = primary;
    } finally {
      await handle.close();
    }
  }
  if (!compat || (protectedLock && sameInode(compat, protectedLock))) {
    if (secondary) throw new Error("Unexpected held legacy mutation lock");
    return { protectedLock, legacy: null };
  }
  if (legacyOnly && secondary)
    throw new Error("Unexpected secondary mutation lock");
  const legacy = legacyOnly ? primary : secondary;
  if (!legacy || !sameInode(legacy, compat))
    throw new Error("Missing held legacy mutation lock");
  const handle = await openLegacyLock(socketDirectory, compat, 0);
  await handle.close();
  return { protectedLock, legacy };
}

export async function findLegacyMutationHolder(
  controllerPid,
  { activation = false, bootstrapEntrypoint = bootstrap } = {},
) {
  const own = await heldMutationIdentity("self", 3);
  if (own && !activation) return own;

  // Legacy wrappers retained flock in a cat or sleep child. Relate that child
  // to the root bootstrap invoking activation or to the supervised controller.
  const owners = new Set(controllerPid ? [String(controllerPid)] : []);
  const pids = (await readdir("/proc")).filter((item) => /^\d+$/.test(item));
  for (const pid of pids) {
    const owner = await processEntry(async () => {
      const status = await readFile(`/proc/${pid}/status`, "utf8");
      if (!/^Uid:\s+0\s+0\s/m.test(status)) return false;
      const args = (await readFile(`/proc/${pid}/cmdline`, "utf8")).split("\0");
      const position = args.indexOf(bootstrapEntrypoint);
      return (
        position > 0 && ["upgrade", "activate"].includes(args[position + 1])
      );
    });
    if (owner) owners.add(pid);
  }

  let identity;
  for (const owner of owners) {
    const children = await processEntry(() =>
      readFile(`/proc/${owner}/task/${owner}/children`, "utf8"),
    );
    for (const pid of [owner, ...(children?.match(/\d+/g) ?? [])]) {
      const args = await processEntry(() =>
        readFile(`/proc/${pid}/cmdline`, "utf8"),
      );
      if (
        !args ||
        (pid !== owner &&
          !["/usr/bin/cat", "/usr/bin/sleep"].includes(args.split("\0")[0]))
      )
        continue;
      const fds = await processEntry(() => readdir(`/proc/${pid}/fdinfo`));
      for (const fd of fds ?? []) {
        const current = await heldMutationIdentity(pid, fd);
        if (!current) continue;
        if (identity && !sameInode(current, identity))
          throw new Error("Multiple mutation lock identities during handoff");
        identity = current;
      }
    }
  }
  if (!identity) throw new Error("No live legacy mutation lock descriptor");
  return identity;
}
