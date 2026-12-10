import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { optionalStat } from "./host-mutation-boot.mjs";
import { openHostMutationLockForPath, sameInode } from "./mutation-lock.mjs";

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

// Direct deployment passes the protected lock on fd 9 and any separate legacy
// lock on fd 8 through the shell, including to install-updater.mjs.
export async function verifyDirectMutationLocks(directory, socketDirectory) {
  const primary = await heldMutationIdentity("self", 9);
  const handle = await openHostMutationLockForPath(directory, 0);
  try {
    if (!primary || !sameInode(primary, await handle.stat(bits)))
      throw new Error("Missing held protected mutation lock");
  } finally {
    await handle.close();
  }
  const compat = await optionalStat(join(socketDirectory, "mutation.lock"));
  if (!compat || sameInode(compat, primary)) return { primary, legacy: null };
  const legacy = await heldMutationIdentity("self", 8);
  if (!legacy || !sameInode(legacy, compat))
    throw new Error("Missing held legacy mutation lock");
  return { primary, legacy };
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
