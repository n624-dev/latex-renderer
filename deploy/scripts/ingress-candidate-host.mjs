import { execFileSync, spawn } from "node:child_process";
import { randomInt } from "node:crypto";
import fs, { constants } from "node:fs";

import { planIngressCandidate } from "../../packages/server-setup-core/src/ingress-nginx.mjs";
import { ownedSocket, socketInode } from "./ingress-socket-evidence.mjs";
import {
  applicationRuntimeGroup,
  checkRuntimeParent,
  sameInode,
} from "./mutation-lock.mjs";

export { ownedSocket, socketInode };

const env = { PATH: "/usr/bin:/bin", LANG: "C" };
// The reload observer supplies its remaining command budget and the group
// pinned for this operation. Other checks make their own account lookups.
export function ingressIdentity(run = undefined, gid = undefined) {
  const args = ["-u", "latex-renderer"];
  const output = run
    ? run("/usr/bin/id", args)
    : execFileSync("/usr/bin/id", args, {
        env,
        timeout: 5000,
        killSignal: "SIGKILL",
        maxBuffer: 1024,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
  const uid = /^[1-9]\d*\n$/.test(output) ? Number(output) : NaN;
  return { uid, gid: gid ?? applicationRuntimeGroup() };
}

function identifiable(stat) {
  return (
    Number.isSafeInteger(stat.dev) &&
    Number.isSafeInteger(stat.ino) &&
    stat.ino > 0
  );
}

// The root-owned parent never grants rename access to the service. Only the
// five leaf directories and the precreated PID file need to be writable.
function prepare(io, { directory, nginx }, { uid, gid }, entries) {
  const config = directory + "/nginx.conf";
  for (const [path, text, mode] of [
    [config, nginx, 0o640],
    [directory + "/nginx.pid", "", 0o660],
  ]) {
    const fd = io.openSync(
      path,
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_EXCL |
        constants.O_NOFOLLOW,
      0o600,
    );
    try {
      const stat = io.fstatSync(fd);
      if (
        !identifiable(stat) ||
        !stat.isFile() ||
        stat.uid !== 0 ||
        stat.nlink !== 1
      )
        throw new Error("Unsafe candidate file");
      entries.push({ path, stat, uid: 0, gid, mode });
      io.writeFileSync(fd, text);
      io.fchownSync(fd, 0, gid);
      io.fchmodSync(fd, mode);
    } finally {
      io.closeSync(fd);
    }
  }
  for (const name of ["client", "proxy", "fastcgi", "uwsgi", "scgi"]) {
    const path = directory + "/" + name;
    io.mkdirSync(path, 0o700);
    const stat = io.lstatSync(path);
    if (
      !identifiable(stat) ||
      !stat.isDirectory() ||
      stat.uid !== 0 ||
      (stat.mode & 0o7777) !== 0o700
    )
      throw new Error("Unsafe candidate subdirectory");
    entries.push({ path, stat, uid, gid, mode: 0o700 });
    io.chownSync(path, uid, gid);
  }
  io.chownSync(directory, 0, gid);
  io.chmodSync(directory, 0o750);
  return config;
}

function checkRoot(io, directory, root) {
  const current = io.lstatSync(directory);
  if (
    !root.isDirectory() ||
    !current.isDirectory() ||
    current.uid !== 0 ||
    current.mode & 0o022 ||
    !sameInode(root, current)
  )
    throw new Error("Candidate directory changed");
  return current;
}

function checkEntry(stat, actual) {
  if (
    !sameInode(stat, actual) ||
    (stat.isDirectory()
      ? !actual.isDirectory()
      : !actual.isFile() || actual.nlink !== 1)
  )
    throw new Error("Candidate entry changed");
}

function checkPrepared(io, directory, root, entries, gid) {
  const current = checkRoot(io, directory, root);
  if (current.gid !== gid || (current.mode & 0o7777) !== 0o750)
    throw new Error("Candidate permissions changed");
  for (const entry of entries) {
    const actual = io.lstatSync(entry.path);
    checkEntry(entry.stat, actual);
    if (
      actual.uid !== entry.uid ||
      actual.gid !== entry.gid ||
      (actual.mode & 0o7777) !== entry.mode
    )
      throw new Error("Candidate entry permissions changed");
  }
}

function cleanup(io, directory, root, entries) {
  const failures = [];
  for (const { path, stat } of [
    ...entries.reverse(),
    { path: directory, stat: root },
  ]) {
    checkRoot(io, directory, root);
    try {
      checkEntry(stat, io.lstatSync(path));
      if (stat.isDirectory()) io.rmdirSync(path);
      else io.unlinkSync(path);
    } catch (error) {
      if (error.code !== "ENOENT") failures.push(error);
    }
  }
  if (failures.length)
    throw new AggregateError(failures, "Candidate cleanup failed");
}

function launch(start, account, plan, config, syntax) {
  // Single process keeps the listener and all work in the child we reap.
  // setpriv execs in place after the UID/GID drop. A parent death signal
  // limits orphan lifetime even if the adapter cannot run its finally block.
  const child = start(
    "/usr/bin/setpriv",
    [
      "--no-new-privs",
      "--pdeathsig",
      "KILL",
      "--",
      "/usr/sbin/nginx",
      ...(syntax ? ["-t"] : []),
      "-p",
      plan.directory + "/",
      "-e",
      "stderr",
      "-c",
      config,
      "-g",
      "daemon off; master_process off;",
    ],
    { ...account, cwd: plan.directory, env, stdio: "ignore" },
  );
  // Keep the original handle and its identity in this invocation. A pid file
  // or a socket owner is never authority to send a signal.
  const pid = child.pid;
  const sameChild = () =>
    Number.isSafeInteger(pid) && pid > 1 && child.pid === pid;
  let reaped = false;
  const exited = new Promise((resolve) => {
    child.on("error", () => {
      if (!pid) {
        reaped = true;
        resolve(null);
      }
    });
    child.once("exit", (code) => {
      reaped = true;
      resolve(sameChild() ? code : null);
    });
  });
  const owned = () =>
    !reaped &&
    sameChild() &&
    child.exitCode === null &&
    child.signalCode === null;
  return { child, pid, owned, exited, reaped: () => reaped };
}

async function stop({ child, owned, exited, reaped }) {
  for (const signal of ["SIGTERM", "SIGKILL"]) {
    if (reaped()) return;
    if (owned()) {
      try {
        child.kill(signal);
      } catch {
        // Still wait for exit and recheck ownership before escalation.
      }
    }
    let timer;
    try {
      if (
        await Promise.race([
          exited.then(() => true),
          new Promise((resolve) => {
            timer = globalThis.setTimeout(() => resolve(false), 1000);
          }),
        ])
      )
        return;
    } finally {
      globalThis.clearTimeout(timer);
    }
  }
  child.unref();
  throw new Error("Candidate termination unconfirmed");
}

const hostAdapter = {
  io: fs,
  start: spawn,
  identity: ingressIdentity,
  checkRuntimeParent,
  port: () => randomInt(49152, 65536),
  signals: process,
};

/**
 * Internal only. The callback must honor signal for every future probe socket.
 * @template T
 * @param {unknown} input
 * @param {(target: Readonly<{host:string, port:number, signal:AbortSignal, assertOwned:()=>void}>) => T | Promise<T>} probe
 * @param {AbortSignal} [signal]
 * @param {typeof hostAdapter} [adapter]
 * @returns {Promise<T>}
 */
export async function withIngressCandidate(
  input,
  probe,
  signal,
  adapter = hostAdapter,
) {
  const { io, start, signals } = adapter;
  const plan = {
    ...planIngressCandidate(input, adapter.port()),
    uniqueListener: true,
  };
  const { directory, host, port } = plan;
  signal?.throwIfAborted();
  const account = adapter.identity();
  if (
    ![account.uid, account.gid].every(
      (id) => Number.isSafeInteger(id) && id > 0 && id < 0xffffffff,
    )
  )
    throw new Error("Prepared non-root ingress identity required");
  const entries = [];
  const controller = new globalThis.AbortController();
  let interruptedByHost = false;
  const interrupted = () => {
    interruptedByHost = true;
    controller.abort(new Error("Candidate interrupted"));
  };
  const events = ["SIGINT", "SIGTERM", "SIGHUP"];
  let timer, running, result, root;
  const aborted = new Promise((resolve) =>
    controller.signal.addEventListener("abort", resolve, { once: true }),
  );
  async function untilAbort(...promises) {
    const value = await Promise.race([...promises, aborted]);
    controller.signal.throwIfAborted();
    return value;
  }

  const deadline = (ms) => {
    globalThis.clearTimeout(timer);
    timer = globalThis.setTimeout(
      () => controller.abort(new Error("Candidate timed out")),
      ms,
    );
  };
  try {
    for (const name of events) signals.on(name, interrupted);
    signal?.addEventListener("abort", interrupted, { once: true });
    deadline(5000);
    await untilAbort(adapter.checkRuntimeParent(directory, 0));
    controller.signal.throwIfAborted();
    io.mkdirSync(directory, 0o700);
    // Only record the directory for cleanup after establishing its identity.
    const created = io.lstatSync(directory);
    if (
      !identifiable(created) ||
      !created.isDirectory() ||
      created.uid !== 0 ||
      (created.mode & 0o7777) !== 0o700
    )
      throw new Error("Unsafe candidate directory");
    root = created;
    const config = prepare(io, plan, account, entries);
    controller.signal.throwIfAborted();
    checkPrepared(io, directory, root, entries, account.gid);
    deadline(5000);
    running = launch(start, account, plan, config, true);
    if ((await untilAbort(running.exited)) !== 0)
      throw new Error("Candidate syntax check failed");
    controller.signal.throwIfAborted();
    checkPrepared(io, directory, root, entries, account.gid);
    deadline(5000);
    running = launch(start, account, plan, config, false);
    const { pid, owned, exited } = running;
    const lost = exited.then(() => {
      throw new Error("Candidate exited");
    });
    let inode;
    while (!inode) {
      let poll;
      try {
        await untilAbort(
          new Promise((resolve) => {
            poll = globalThis.setTimeout(resolve, 50);
          }),
          lost,
        );
      } finally {
        globalThis.clearTimeout(poll);
      }
      if (!owned()) throw new Error("Candidate exited");
      inode = ownedSocket(io, plan, account.uid, pid);
    }
    const assertOwned = () => {
      controller.signal.throwIfAborted();
      if (!owned() || ownedSocket(io, plan, account.uid, pid) !== inode)
        throw new Error("Candidate listener changed");
    };
    assertOwned();
    deadline(15000);
    result = await untilAbort(
      lost,
      probe(
        Object.freeze({ host, port, signal: controller.signal, assertOwned }),
      ),
    );
    assertOwned();
  } finally {
    globalThis.clearTimeout(timer);
    controller.abort();
    try {
      if (running) await stop(running);
      if (root) cleanup(io, directory, root, entries);
    } finally {
      signal?.removeEventListener("abort", interrupted);
      for (const name of events) signals.removeListener(name, interrupted);
    }
  }
  if (interruptedByHost) throw new Error("Candidate interrupted");
  return result;
}
