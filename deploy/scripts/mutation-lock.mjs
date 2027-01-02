#!/usr/bin/env node
import { execFileSync, spawn } from "node:child_process";
import { constants } from "node:fs";
import { lstat, mkdir, open, readFile, realpath, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

export const HOST_MUTATION_DIRECTORY = "/run/latex-renderer-mutation";
export const HOST_SOCKET_DIRECTORY = "/run/latex-renderer";
const directoryMode = 0o750;
const lockMode = 0o440;
const protectedHandles = new WeakMap();
const metadata = { bigint: true };
const fileFlags = constants.O_NOFOLLOW | constants.O_NONBLOCK;
const READY = "latex-renderer-mutation-lock-ready\n";

export function sameInode(first, second) {
  return first.dev === second.dev && first.ino === second.ino;
}

// fdinfo reports locks on the open description, including those acquired by a
// short-lived flock subprocess and inherited by the deployment driver.
export async function readMutationIdentity(pid, fd) {
  const prefix = `/proc/${pid}`;
  const info = await stat(`${prefix}/fd/${fd}`, metadata);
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
  const current = await stat(`${prefix}/fd/${fd}`, metadata);
  return holdsLock && sameInode(current, info) ? current : null;
}

export async function checkRuntimeParent(directory, rootUid) {
  const parent = dirname(directory);
  const info = await lstat(parent);
  if (
    !directory.startsWith("/") ||
    resolve(directory) !== directory ||
    !info.isDirectory() ||
    info.uid !== rootUid ||
    info.mode & 0o022 ||
    (await realpath(parent)) !== parent
  )
    throw new Error("Invalid mutation lock parent directory");
}

function trustedDirectory(info, rootUid) {
  return (
    info.isDirectory() &&
    info.uid === BigInt(rootUid) &&
    (info.mode & 0o7777n) === BigInt(directoryMode)
  );
}

function trustedLock(info, directory) {
  return (
    info.isFile() &&
    info.uid === directory.uid &&
    info.gid === directory.gid &&
    info.nlink === 1n &&
    (info.mode & 0o7777n) === BigInt(lockMode)
  );
}

export async function openHostMutationLockForPath(directory, rootUid) {
  await checkRuntimeParent(directory, rootUid);
  const parent = await lstat(directory, metadata);
  if (!trustedDirectory(parent, rootUid))
    throw new Error("Invalid mutation lock directory");
  const path = join(directory, "mutation.lock");
  const entry = await lstat(path, metadata);
  if (!trustedLock(entry, parent))
    throw new Error("Invalid mutation lock file");
  const handle = await open(path, constants.O_RDONLY | fileFlags);
  try {
    const info = await handle.stat(metadata);
    const currentParent = await lstat(directory, metadata);
    const currentEntry = await lstat(path, metadata);
    if (
      !trustedDirectory(currentParent, rootUid) ||
      !sameInode(currentParent, parent) ||
      !trustedLock(info, currentParent) ||
      !trustedLock(currentEntry, currentParent) ||
      !sameInode(info, entry) ||
      !sameInode(info, currentEntry)
    )
      throw new Error("Mutation lock identity changed");
    protectedHandles.set(handle, { directory, rootUid });
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}

export function applicationRuntimeGroup() {
  const gid = Number(
    execFileSync("/usr/bin/getent", ["group", "latex-renderer"], {
      encoding: "utf8",
      timeout: 10_000,
    }).split(":")[2],
  );
  if (!Number.isSafeInteger(gid) || gid <= 0)
    throw new Error("Prepared application group required");
  return gid;
}

// Publish the predecessor 0440 mask and the service ACL in one operation.
export function restrictMutationAccess(handle, updaterUid) {
  if (updaterUid === undefined) {
    try {
      updaterUid = Number(execFileSync("/usr/bin/id", ["-u", "latex-renderer-update"],
        { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }));
    } catch (error) {
      if (error.status !== 1) throw error;
      updaterUid = 0; // Account creation follows initial root provisioning.
    }
  }
  if (!Number.isSafeInteger(updaterUid) || updaterUid < 0)
    throw new Error("Expected a prepared Updater account");
  const reader = updaterUid ? "u:" + updaterUid + ":r--," : "";
  execFileSync("/usr/bin/setfacl",
    ["--set", "u::r--," + reader + "g::---,m::r--,o::---", "/proc/self/fd/3"],
    { stdio: ["ignore", "ignore", "pipe", handle.fd], timeout: 5000 });
}

export async function prepareRuntimeMutationLockForPath(
  directory,
  { rootUid, gid, updaterUid },
) {
  if (![rootUid, gid].every((id) => Number.isSafeInteger(id) && id >= 0))
    throw new Error("Invalid mutation lock ownership");
  await checkRuntimeParent(directory, rootUid);
  const created = await mkdir(directory, { mode: 0o700 }).then(
    () => true,
    (error) => {
      if (error.code !== "EEXIST") throw error;
      return false;
    },
  );
  const parent = await open(
    directory,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  );
  const provisioning = await acquireMutationLockOnHandle(parent);
  try {
    const info = await parent.stat(metadata);
    if (created || (info.uid === BigInt(rootUid) &&
        (info.mode & 0o7777n) === 0o700n && [0n, BigInt(gid), BigInt(process.getgid())].includes(info.gid))) {
      await parent.chown(rootUid, gid);
    } else if (!trustedDirectory(info, rootUid) || info.gid !== BigInt(gid)) {
      throw new Error("Invalid mutation lock directory owner or mode");
    }

    const path = join(directory, "mutation.lock");
    const file = await open(
      path,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | fileFlags,
      0o600,
    ).catch(async (error) => {
      if (error.code !== "EEXIST") throw error;
      const entry = await lstat(path, metadata);
      if (!entry.isFile() || entry.uid !== BigInt(rootUid) || entry.nlink !== 1n || entry.size !== 0n ||
          (entry.mode & 0o7777n) !== 0o600n ||
          ![0n, BigInt(gid), BigInt(process.getgid())].includes(entry.gid)) return null;
      const existing = await open(path, constants.O_RDONLY | fileFlags);
      if (!sameInode(entry, await existing.stat(metadata))) {
        await existing.close();
        throw new Error("Mutation lock identity changed");
      }
      return existing;
    });
    if (file)
      try {
        await file.chown(rootUid, gid);
        restrictMutationAccess(file, updaterUid);
      } finally {
        await file.close();
      }
    else {
      const existing = await open(path, constants.O_RDONLY | fileFlags);
      try {
        const entry = await existing.stat(metadata);
        if (!trustedLock(entry, await parent.stat(metadata)) || !sameInode(entry, await lstat(path, metadata)))
          throw new Error("Invalid mutation lock file");
        restrictMutationAccess(existing, updaterUid);
      } finally {
        await existing.close();
      }
    }
    await parent.chmod(directoryMode);
  } finally {
    await provisioning.release();
  }
  const verified = await openHostMutationLockForPath(directory, rootUid);
  await verified.close();
}

export function acquireMutationLockForPath(lockPath) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "/usr/bin/flock",
      [
        "--exclusive",
        "--nonblock",
        "--no-fork",
        "--conflict-exit-code",
        "75",
        lockPath,
        "/bin/sh",
        "-c",
        // The pipe is owned by this Node process. EOF releases the lock even
        // after SIGKILL, where JavaScript finally/signal handlers cannot run.
        `printf '${READY}'; exec /usr/bin/cat >/dev/null`,
      ],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    let ready = false;
    let settled = false;
    let stdout = "";
    let stderr = "";

    const fail = (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    child.on("error", fail);
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk).slice(0, 4096);
    });
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
      if (!ready && stdout === READY) {
        ready = true;
        settled = true;
        let released = false;
        resolve({
          async release() {
            if (released) return;
            released = true;
            if (child.exitCode !== null || child.signalCode !== null) return;
            await new Promise((releaseDone) => {
              child.once("close", releaseDone);
              child.kill("SIGTERM");
            });
          },
        });
      } else if (stdout.length > READY.length) {
        child.kill("SIGTERM");
        fail(
          new Error(
            "Mutation lock helper returned an invalid readiness response",
          ),
        );
      }
    });
    child.on("close", (code) => {
      if (ready || settled) return;
      const error = new Error(
        code === 75
          ? "Another application or TeX environment mutation is already running"
          : `Mutation lock helper exited ${code}: ${stderr.trim()}`,
      );
      if (code === 75) error.code = "MUTATION_LOCK_BUSY";
      fail(error);
    });
  });
}

// flock retains the open file description across fork. Close the handle
// without unlocking so an inherited reference can outlive this process.
export async function acquireMutationLockOnHandle(handle, { shared, waitSeconds } = {}) {
  try {
    const inherited = !shared && globalThis[Symbol.for("latex-renderer.admission")]?.(handle.fd);
    if (inherited) {
      await handle.close();
      return { fd: inherited, async release() {} };
    }
    await new Promise((resolve, reject) => {
      const child = spawn(
        "/usr/bin/flock",
        [
          shared ? "--shared" : "--exclusive",
          ...(waitSeconds ? ["--timeout", String(waitSeconds)] : ["--nonblock"]),
          "--conflict-exit-code",
          "75",
          "3",
        ],
        { stdio: ["ignore", "ignore", "ignore", handle.fd] },
      );
      child.once("error", reject);
      child.once("close", (code) => {
        if (code === 0) return resolve();
        const error = new Error(
          code === 75
            ? "Another application or TeX environment mutation is already running"
            : "Cannot acquire inherited mutation lock",
        );
        if (code === 75) error.code = "MUTATION_LOCK_BUSY";
        reject(error);
      });
    });
    const selected = protectedHandles.get(handle);
    if (selected) {
      const current = await openHostMutationLockForPath(selected.directory, selected.rootUid);
      try {
        if (!sameInode(await current.stat(metadata), await handle.stat(metadata)))
          throw new Error("Mutation lock identity changed during acquisition");
      } finally {
        await current.close();
      }
    }
    let closed = false;
    return {
      fd: handle.fd,
      async release() {
        if (!closed) {
          closed = true;
          await handle.close();
        }
      },
    };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

export const RESTORE_STATE = "/var/lib/latex-renderer-restore";

// Check under the mutation lock, after any wait. The unprivileged controller
// cannot traverse the journal directory. The sibling workspace stays present
// from before the first journal write through publication of the receipt.
export async function restoreInProgress(state, privileged) {
  const paths = privileged
    ? [join(state, "pending.json"), join(state, "resume.json")]
    : [state + ".stage"];
  for (const path of paths) {
    try {
      await lstat(path);
      return true;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  return false;
}

export async function guardHostMutation(
  lock,
  state = RESTORE_STATE,
  privileged = process.geteuid?.() === 0,
) {
  try {
    if (await restoreInProgress(state, privileged)) {
      const message =
        "Finish backup restore with sudo n624-latex server restore recover";
      throw Object.assign(new Error(message), {
        code: "MUTATION_LOCK_BUSY",
        publicMessage: message,
      });
    }
    return lock;
  } catch (error) {
    await lock.release();
    throw error;
  }
}

export async function withHostMutationLock(operation) {
  const lock = await acquireMutationLock();
  try {
    return await operation();
  } finally {
    await lock.release();
  }
}

export async function acquireMutationLock({
  waitSeconds,
  restore = false,
} = {}) {
  const lock = await acquireMutationLockOnHandle(
    await openHostMutationLockForPath(HOST_MUTATION_DIRECTORY, 0),
    { waitSeconds },
  );
  return restore ? lock : guardHostMutation(lock);
}
