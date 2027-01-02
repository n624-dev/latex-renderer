// Loaded only by the fixture's earlier import, before the snapshot preload.
// Keep real file operations inside the fixture and synthesize host ownership.
import assert from "node:assert/strict";
import cp from "node:child_process";
import { EventEmitter } from "node:events";
import sync, { constants as flags, writeSync } from "node:fs";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import process from "node:process";
import { URL } from "node:url";

const { open, lstat, rename, unlink, stat, readFile } = fs;
const { fstatSync, lstatSync, statSync, closeSync, openSync, readFileSync } =
  sync;
const settings = "/etc/latex-renderer";
const root = settings + "/installation-transaction";
const setupJournal = root + "/journal.json";
const journal = root + "/ingress-reload.json";
const record = settings + "/ingress-management.json";
const nginx = settings + "/ingress-nginx.conf";
const temporary = ".server-setup-tmp";
const directory = "/run/latex-renderer-mutation";
const lock = directory + "/mutation.lock";
const unit = "/etc/systemd/system/latex-renderer-ingress.service";
const front = "/etc/systemd/system/latex-renderer-lan-https.service";
const writes = new Map([
  [journal, "journal"],
  [record, "record"],
  [nginx, "nginx"],
]);
const paths = new Set([
  ...writes.keys(),
  ...Array.from(writes.keys(), (path) => path + temporary),
  settings + "/renderer.env",
  settings + "/lan-https-client.json",
  unit,
]);
const parents = new Set([
  "/",
  "/etc",
  "/etc/systemd",
  "/etc/systemd/system",
  settings,
  root,
]);
const log = (event) => writeSync(1, event + " ");
const unsafe = () => {
  log("unexpected");
  throw Error("private fixture contents");
};
function local(path) {
  if (!paths.has(path)) unsafe();
  return new URL("./host" + path, import.meta.url);
}

export function injectStoppedHost(online) {
  if (online) paths.add(front);
  // Stopped custom recovery also hashes the protected pair, without sockets.
  if (
    online ||
    (process.env.FIXTURE_LOAN &&
      JSON.parse(process.env.FIXTURE_INSTALLATION).journal.ingress
        .tlsProvider === "custom")
  ) {
    parents.add(settings + "/secrets");
    paths.add(settings + "/secrets/https-cert.pem");
    paths.add(settings + "/secrets/https-key.pem");
  }
  const fault = process.env.FAULT;
  const nested = Boolean(process.env.FIXTURE_LOAN);
  const evidence = fs.lstat;
  const exec = cp.execFileSync;
  let opened = 0,
    outstanding = 0,
    active = nested,
    acquired = nested,
    staged = false;
  process.geteuid = () => (fault === "nonroot" ? 900 : 0);
  if (fault === "inherited")
    globalThis[Symbol.for("latex-renderer.admission")] = unsafe;
  const identity = {
    dev: 3n,
    ino: 9n,
    uid: 0n,
    gid: 901n,
    mode: 0o440n,
    nlink: 1n,
    isFile: () => true,
  };
  if (nested) {
    // Use the actual isolated lock, descriptor and fdinfo across fork and
    // exec. Only the host UID/GID and protected pathname are synthetic.
    const info = statSync(process.env.FIXTURE_LOAN, { bigint: true });
    Object.assign(identity, {
      dev: info.dev,
      ino: info.ino,
      ctimeNs: info.ctimeNs,
    });
    fs.stat = (path, options) => {
      assert.equal(path, "/proc/self/fd/3");
      return stat(path, options);
    };
    const injected = fs.readFile;
    fs.readFile = (path, ...args) =>
      path === "/proc/self/fdinfo/3"
        ? readFile(path, ...args)
        : injected(path, ...args);
    sync.readFileSync = (path, ...args) => {
      if (path !== "/proc/self/fdinfo/3") return readFileSync(path, ...args);
      const file = openSync(path, flags.O_RDONLY);
      try {
        const evidence = readFileSync(file, "utf8");
        if (fault === "leaking")
          return evidence.replace(/^flags:.*$/m, "flags: 0");
        if (fault === "shared") return evidence.replace("WRITE", "READ");
        if (fault === "late-loss" && !acquired) return "";
        return evidence;
      } finally {
        closeSync(file);
      }
    };
    sync.closeSync = (fd) => {
      if (fd === 3) {
        assert(active && !outstanding);
        online?.checkClosed();
        active = false;
        log("returned");
      }
      closeSync(fd);
    };
  }
  sync.fstatSync = (fd, options) => {
    if (nested && fd === 3) {
      const actual = fstatSync(fd, options);
      return Object.assign(actual, { uid: 0n, gid: 901n });
    }
    // The boot provider reopens the selected unit through verifiedSource
    // after proving the loan. Use its actual device and inode.
    if (
      nested &&
      !online &&
      opened &&
      sync.readlinkSync("/proc/self/fd/" + fd) ===
        new URL(
          "./releases/first/deploy/systemd/latex-renderer-ingress.service",
          import.meta.url,
        ).pathname
    )
      return fstatSync(fd, options);
    // Snapshot verification precedes the first synthetic open.
    if (!opened) return fstatSync(fd, options);
    if (!active || fd !== 17 || !options.bigint) unsafe();
    return identity;
  };
  sync.statfsSync = (path) => {
    assert.equal(path, lock);
    return { type: fault === "persistent-lock" ? 0xef53 : 0x01021994 };
  };
  const base = new URL("./", import.meta.url).pathname;
  sync.lstatSync = (path, options) => {
    if (
      nested &&
      [
        base + "current",
        base + "host-runtime/confirmed",
        base + "host-runtime/node-24.20.0-corepack-0.34.6/bin/node",
        base + "host" + journal,
      ].includes(path)
    ) {
      assert.equal(options.bigint, true);
      return lstatSync(path, options);
    }
    if (path !== lock || !options.bigint) unsafe();
    return fault === "swapped" ? { ...identity, ino: 12n } : identity;
  };
  fs.lstat = async (path, options) => {
    if (options?.bigint && [journal, journal + temporary].includes(path)) {
      const file = await lstat(local(path), options);
      file.uid = file.gid = 0n;
      if (fault === "unknown-creation") file.birthtimeNs = 0n;
      return file;
    }
    if (path === "/run")
      return { isDirectory: () => true, uid: 0, mode: 0o755 };
    if (path === directory)
      return { ...identity, ino: 8n, mode: 0o750n, isDirectory: () => true };
    if (path === lock)
      return fault === "unsafe-lock" ? { ...identity, mode: 0o640n } : identity;
    if (fault === "setup-intent" && path === setupJournal) {
      if (!active || !acquired) unsafe();
      const info = await lstat(new URL("./host" + path, import.meta.url));
      assert(info.isFile());
      log("setup-stat");
      return info;
    }
    if (staged && fault === "late-setup" && path === setupJournal) {
      log("conflict");
      return {};
    }
    if (options?.bigint || (!parents.has(path) && !paths.has(path)))
      return evidence(path, options);
    if (parents.has(path))
      return {
        uid: 0,
        mode: path === root && fault !== "public-root" ? 0o700 : 0o755,
        isDirectory: () => true,
      };
    const target = local(path);
    try {
      return await lstat(target);
    } catch (error) {
      if (error.path === target.pathname) error.path = path;
      throw error;
    }
  };
  cp.spawn = (file, args, options) => {
    if (!active || acquired || file !== "/usr/bin/flock") unsafe();
    assert.deepEqual(args, [
      "--exclusive",
      "--nonblock",
      "--conflict-exit-code",
      "75",
      "3",
    ]);
    assert.deepEqual(options.stdio, ["ignore", "ignore", "ignore", 17]);
    log("flock");
    const child = new EventEmitter();
    globalThis.queueMicrotask(() => {
      if (fault === "spawn")
        return child.emit("error", Error("private fixture contents"));
      acquired = fault !== "busy";
      child.emit("close", acquired ? 0 : 75);
    });
    return child;
  };
  cp.execFileSync = (file, args, options) => {
    if (nested) {
      assert.deepEqual(options.stdio, ["ignore", "pipe", "ignore"]);
      if (fault === "late-loss") {
        log("lost");
        acquired = false;
        return exec(file, args, options);
      }
    }
    if (online && active && acquired)
      return online.command(file, args, options, exec);
    if (
      !active ||
      !acquired ||
      !["/usr/bin/getent", "/usr/bin/busctl"].includes(file) ||
      args.includes("InvocationID")
    )
      unsafe();
    if (file === "/usr/bin/getent" && fault === "gid")
      return "latex-renderer:x:902:\n";
    if (args.at(-1) === "ActiveState" && fault === "active")
      return '{"data":"active"}';
    if (args.at(-1) === "ControlPID" && fault === "control")
      return '{"data":777}';
    return exec(file, args, options);
  };
  function tracked(methods, close) {
    outstanding++;
    let closed = false;
    return {
      ...methods,
      async close() {
        if (closed) unsafe();
        closed = true;
        if ("fd" in methods) this.fd = -1;
        outstanding--;
        await close();
      },
    };
  }
  const readFlags = flags.O_RDONLY | flags.O_NOFOLLOW | flags.O_NONBLOCK;
  fs.open = async (path, mode, permissions) => {
    if (path === lock) {
      assert.equal(mode, readFlags);
      const fd = 17 + opened++;
      if (!nested && fd === 17) {
        active = true;
        log("open");
      }
      return tracked(
        {
          fd,
          stat: async () =>
            fault === "reopen" && fd === 18
              ? { ...identity, ino: 8n }
              : identity,
        },
        () => {
          if (nested || fd !== 17) return;
          if (outstanding || !active) unsafe();
          online?.checkClosed();
          active = false;
          assert.throws(
            () =>
              cp.execFileSync("/usr/bin/getent", ["group", "latex-renderer"], {
                encoding: "utf8",
                timeout: 10000,
              }),
            /Denied ingress process operation/,
          );
          log("closed");
          if (fault === "close") throw Error("private fixture contents");
        },
      );
    }
    if (!active || !acquired) unsafe();
    // A pending setup transaction must stop ingress at the metadata check.
    if (
      fault === "setup-intent" &&
      (path === setupJournal || path === journal || mode !== readFlags)
    )
      unsafe();
    if (path === root || path === settings) {
      assert.equal(mode, flags.O_RDONLY | flags.O_DIRECTORY | flags.O_NOFOLLOW);
      return tracked({ sync: async () => log("synced") }, () => {});
    }
    const target = path.endsWith(temporary)
      ? path.slice(0, -temporary.length)
      : path;
    const gid = [journal, record, unit, front].includes(target) ? 0 : 901;
    if (mode !== readFlags) {
      if (target === path || !writes.has(target)) unsafe();
      assert.equal(
        mode,
        flags.O_WRONLY | flags.O_CREAT | flags.O_EXCL | flags.O_NOFOLLOW,
      );
      assert.equal(permissions, target === nginx ? 0o640 : 0o600);
    }
    const file = await open(local(path), mode, permissions);
    return tracked(
      {
        async stat(options) {
          const info = await file.stat(options);
          info.uid = options?.bigint ? 0n : 0;
          info.gid = options?.bigint ? BigInt(gid) : gid;
          return info;
        },
        read: file.read.bind(file),
        async chown(uid, group) {
          assert.deepEqual([uid, group], [0, gid]);
        },
        async chmod(value) {
          assert.equal(value, permissions);
          await file.chmod(value);
        },
        writeFile: file.writeFile.bind(file),
        async sync() {
          await file.sync();
          if (path === journal + temporary) staged = true;
          if (staged && fault === "stage-substitution") {
            await unlink(local(path));
            const other = await open(local(path), "wx", 0o600);
            try {
              await other.writeFile("competing entry");
              log("substituted");
            } finally {
              await other.close();
            }
          }
        },
      },
      () => file.close(),
    );
  };
  fs.rename = async (from, to) => {
    if (!active || !acquired || !writes.has(to) || from !== to + temporary)
      unsafe();
    if (to === journal && fault === "before-handoff")
      throw Error("interrupted");
    await rename(local(from), local(to));
    log(writes.get(to));
    if (to === journal && fault === "after-handoff") throw Error("interrupted");
    if (to === record && fault === "interrupted")
      throw Error("private fixture contents");
  };
  fs.unlink = async (path) => {
    if (!active || !acquired || (path !== journal && !path.endsWith(temporary)))
      unsafe();
    await unlink(local(path));
    log(path === journal ? "cleared" : "discarded");
  };
  syncBuiltinESMExports();
}
