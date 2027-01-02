import { closeSync, fstatSync, lstatSync, readFileSync } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import {
  HOST_MUTATION_DIRECTORY,
  openHostMutationLockForPath,
  readMutationIdentity,
  sameInode,
} from "./mutation-lock.mjs";

const settings = "/etc/latex-renderer";
const transaction = settings + "/authentication-transaction";
const ancestors = ["/", "/etc", settings, transaction];
const metadata = { bigint: true };

function deny() {
  throw new Error("Cannot verify ingress prerequisites");
}

// Only the checked fork/exec path binds this slot. Never reopen fd 3 through
// procfs to obtain a handle: that would be a different open description.
export async function inheritedIngressLoan(operation, admission) {
  const fd = 3;
  const path = HOST_MUTATION_DIRECTORY + "/mutation.lock";
  const closeOnExec = 0o2000000,
    pathOnly = 0o10000000;
  if (
    !admission ||
    !Object.isFrozen(admission) ||
    admission.operation !== operation ||
    admission.pid !== process.pid ||
    admission.owner !== process.ppid
  )
    deny();
  let closed = false;
  let invalid = false;
  const matches = (stat) =>
    stat.isFile() &&
    stat.uid === 0n &&
    stat.nlink === 1n &&
    (stat.mode & 0o7777n) === 0o440n &&
    String(stat.dev) === admission.device &&
    String(stat.ino) === admission.inode &&
    String(stat.gid) === admission.gid &&
    String(stat.ctimeNs) === admission.ctime;

  function verify(requested) {
    try {
      if (
        closed ||
        invalid ||
        requested !== operation ||
        admission.operation !== operation ||
        !Object.isFrozen(admission) ||
        process.geteuid() !== 0 ||
        admission.pid !== process.pid ||
        admission.owner !== process.ppid ||
        globalThis[Symbol.for("latex-renderer.admission")] !== undefined
      )
        deny();
      const before = fstatSync(fd, metadata);
      if (!matches(before) || !matches(lstatSync(path, metadata))) deny();
      const info = readFileSync("/proc/self/fdinfo/3", "utf8").split("\n");
      const flags = info.filter((line) => line.startsWith("flags:"));
      // Keep the exact whole-file write lock verified by the owner and by
      // the forked launcher. readMutationIdentity also proves it at entry.
      const locks = info.filter((line) => line.startsWith("lock:"));
      const bits =
        flags.length === 1 && /^flags:\s+([0-7]{1,12})$/.exec(flags[0]);
      // Linux O_CLOEXEC must already be set by Node at startup. Refuse to
      // spawn even a read-only helper if it could inherit the loan.
      if (
        !bits ||
        (Number.parseInt(bits[1], 8) & (pathOnly | closeOnExec | 3)) !==
          closeOnExec ||
        locks.length !== 1 ||
        locks[0] !== admission.flock ||
        !matches(fstatSync(fd, metadata))
      )
        deny();
    } catch {
      invalid = true;
      deny();
    }
  }

  const handle = {
    get fd() {
      return closed ? -1 : fd;
    },
    async close() {
      if (closed) return;
      closed = true;
      if (!matches(fstatSync(fd, metadata))) deny();
      closeSync(fd);
    },
  };
  try {
    verify(operation);
    const protectedFile = await openHostMutationLockForPath(
      HOST_MUTATION_DIRECTORY,
      0,
    );
    try {
      if (!matches(await protectedFile.stat(metadata))) deny();
    } finally {
      await protectedFile.close();
    }
    verify(operation);
    return { handle, verify };
  } catch {
    await handle.close();
    deny();
  }
}

// Only an absent final entry under already verified ancestors is optional.
async function entry(path) {
  try {
    const info = await lstat(path, metadata);
    if (!info) deny();
    return info;
  } catch (error) {
    if (
      error.code === "ENOENT" &&
      error.syscall === "lstat" &&
      error.path === path
    )
      return null;
    throw error;
  }
}

async function directories() {
  const identities = [];
  for (const path of ancestors) {
    const info = await entry(path);
    if (info === null && path === transaction) break;
    if (
      !info?.isDirectory() ||
      info.uid !== 0n ||
      (info.mode & 0o100n) === 0n ||
      (info.mode & 0o022n) !== 0n ||
      (path === transaction && (info.mode & 0o7777n) !== 0o700n) ||
      typeof info.dev !== "bigint" ||
      info.dev < 0n ||
      typeof info.ino !== "bigint" ||
      info.ino <= 0n ||
      typeof info.ctimeNs !== "bigint" ||
      (await realpath(path)) !== path
    )
      deny();
    identities.push([info.dev, info.ino, info.ctimeNs]);
  }
  return identities;
}

// No phase, including committed, permits entry. Never open or parse an
// authentication journal or remove an interrupted writer's staging files.
async function requireIdle() {
  const before = await directories();
  if ((await entry(settings + "/.authentication-env.tmp")) !== null) deny();
  if (before.length === ancestors.length) {
    for (const name of ["journal.json", ".journal.tmp"])
      if ((await entry(transaction + "/" + name)) !== null) deny();
  }
  if (!isDeepStrictEqual(before, await directories())) deny();
}

// Bind the proof to this operation's descriptor. Never accept a PID or
// descriptor selected by a release, or return the underlying stat object.
export function ingressRuntimeChecks(handle, checkLoan = undefined) {
  const fd = handle.fd;
  if (!Number.isSafeInteger(fd) || fd < 3) deny();
  let pinned;
  let proved = false;
  let idle = false;
  let closed = false;
  function verify() {
    if (closed || handle.fd !== fd) deny();
    checkLoan?.();
  }
  const checks = Object.freeze({
    async heldMutationIdentity(pid, requested) {
      proved = false;
      idle = false;
      try {
        verify();
        if (pid !== "self" || requested !== fd) deny();
        const identity = await readMutationIdentity("self", fd);
        verify();
        if (!identity || (pinned && !sameInode(pinned, identity))) deny();
        pinned ??= { dev: identity.dev, ino: identity.ino };
        proved = true;
        return { ...pinned };
      } catch {
        deny();
      }
    },
    async authenticationChangeStatus() {
      idle = false;
      try {
        verify();
        if (!proved) deny();
        await requireIdle();
        verify();
        if (!proved) deny();
        idle = true;
        return null;
      } catch {
        deny();
      }
    },
  });
  return {
    fd,
    checks,
    ready: () => !closed && handle.fd === fd && proved && idle,
    revoke() {
      closed = true;
    },
  };
}
