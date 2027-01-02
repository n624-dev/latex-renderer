// Earlier fixture import only. No candidate paths, children or requests leave
// this process. The online fixture supplies the serving generation and flock.
import assert from "node:assert/strict";
import cp from "node:child_process";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs, { constants, writeSync } from "node:fs";
import promises from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import process from "node:process";
import { injectOnlineHost } from "./ingress-online-host.mjs";
import { transport } from "./ingress-online-verification.mjs";

const log = (event) => writeSync(1, event + " ");

export function injectApplyHost(properties) {
  const {
    journal: { ingress },
  } = JSON.parse(process.env.FIXTURE_INSTALLATION);
  const fault = process.env.FAULT;
  const automatic = ingress.tlsProvider === "automatic";
  const port = 53217;
  const cwd = "/run/latex-renderer-ingress-candidate-" + port;
  const config = cwd + "/nginx.conf";
  const entries = new Map();
  const open = new Set();
  let selected = false,
    launches = 0,
    ino = 0;
  const state = {
    port,
    listening: false,
    finished: false,
    checkClosed() {
      assert(!state.listening);
      assert.equal(open.size, 0);
      if (fault === "candidate-link") {
        assert.deepEqual([...entries.keys()], [cwd, config]);
        assert(entries.get(config).isSymbolicLink());
      } else assert.equal(entries.size, 0);
    },
  };
  injectOnlineHost(properties, state);
  const openFile = promises.open;
  promises.open = async (path, ...args) => {
    const handle = await openFile(path, ...args);
    if (
      path ===
      "/etc/latex-renderer/installation-transaction/ingress-reload.json.server-setup-tmp"
    ) {
      const write = handle.writeFile;
      handle.writeFile = (bytes) => {
        assert(!bytes.includes("BEGIN ") && !bytes.includes("PRIVATE KEY"));
        log(JSON.parse(bytes).journal.phase);
        return write(bytes);
      };
    }
    return handle;
  };
  const read = promises.readFile;
  promises.readFile = (path, ...args) => {
    if (
      path === "/proc/self/fdinfo/17" &&
      state.finished &&
      fault === "lost-after-candidate"
    )
      return Promise.resolve("pos:\t0\n");
    return read(path, ...args);
  };
  crypto.randomInt = (min, max) => {
    assert.deepEqual([min, max], [49152, 65536]);
    assert(!selected);
    selected = true;
    return port;
  };

  const online = { ...fs };
  function create(path, directory, mode) {
    assert(selected && !entries.has(path));
    assert(path === cwd || path.startsWith(cwd + "/"));
    entries.set(path, {
      dev: 1,
      ino: ++ino,
      nlink: 1,
      mode,
      uid: 0,
      gid: 0,
      isFile: () => !directory,
      isDirectory: () => directory,
    });
  }
  fs.mkdirSync = (path, mode) => {
    assert.equal(mode, 0o700);
    if (path === cwd) {
      log("mkdir");
      if (fault === "collision")
        throw Object.assign(Error("exists"), { code: "EEXIST" });
    }
    create(path, true, mode);
  };
  fs.openSync = (path, flags, mode) => {
    if (path !== config && path !== cwd + "/nginx.pid")
      return online.openSync(path, flags, mode);
    assert.equal(
      flags,
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_EXCL |
        constants.O_NOFOLLOW,
    );
    assert.equal(mode, 0o600);
    create(path, false, mode);
    open.add(path);
    return path;
  };
  fs.fstatSync = (fd, options) =>
    open.has(fd) ? { ...entries.get(fd) } : online.fstatSync(fd, options);
  fs.lstatSync = (path, options) =>
    entries.has(path)
      ? { ...entries.get(path) }
      : online.lstatSync(path, options);
  fs.closeSync = (fd) => {
    if (!open.delete(fd)) online.closeSync(fd);
  };
  fs.writeFileSync = (fd, text) => {
    assert(open.has(fd) && !text.includes("BEGIN "));
    if (fd === config) assert(text.includes("127.0.0.1:" + port));
    else assert.equal(text, "");
  };
  fs.chownSync = fs.fchownSync = (path, uid, gid) =>
    Object.assign(entries.get(path), { uid, gid });
  fs.chmodSync = fs.fchmodSync = (path, mode) =>
    Object.assign(entries.get(path), { mode });
  fs.unlinkSync = (path) => {
    assert(entries.get(path).isFile() && !open.has(path));
    entries.delete(path);
  };
  fs.rmdirSync = (path) => {
    assert(entries.get(path).isDirectory() && !state.listening);
    if (path === cwd) {
      assert.equal(entries.size, 1);
      state.finished = true;
      log("cleanup");
    }
    entries.delete(path);
  };

  const flock = cp.spawn;
  cp.spawn = (file, args, options) => {
    if (file === "/usr/bin/flock") return flock(file, args, options);
    assert.equal(file, "/usr/bin/setpriv");
    assert.deepEqual(options, {
      uid: 900,
      gid: 901,
      cwd,
      env: { PATH: "/usr/bin:/bin", LANG: "C" },
      stdio: "ignore",
    });
    const syntax = ++launches === 1;
    assert(launches <= 2);
    assert.deepEqual(args, [
      "--no-new-privs",
      "--pdeathsig",
      "KILL",
      "--",
      "/usr/sbin/nginx",
      ...(syntax ? ["-t"] : []),
      "-p",
      cwd + "/",
      "-e",
      "stderr",
      "-c",
      config,
      "-g",
      "daemon off; master_process off;",
    ]);
    const child = Object.assign(new EventEmitter(), {
      pid: syntax ? 230 : 231,
      exitCode: null,
      signalCode: null,
      kill(signal) {
        assert(!syntax && state.listening);
        assert.equal(signal, "SIGTERM");
        log("term");
        state.listening = false;
        child.signalCode = signal;
        child.emit("exit", null, signal);
        return true;
      },
    });
    log(syntax ? "syntax" : "server");
    if (syntax)
      globalThis.queueMicrotask(() => {
        if (fault === "candidate-link")
          Object.assign(entries.get(config), {
            ino: ++ino,
            isFile: () => false,
            isSymbolicLink: () => true,
          });
        child.exitCode = fault === "syntax" ? 1 : 0;
        child.emit("exit", child.exitCode);
      });
    else {
      state.listening = true;
      if (fault === "cancel")
        globalThis.queueMicrotask(() => process.emit("SIGTERM"));
    }
    return child;
  };
  const serving = http.request;
  const candidate = transport(
    ingress,
    false,
    fault === "candidate-marker" ? "marker" : "",
    false,
    true,
  );
  function request(options) {
    assert(state.listening && options.agent === false);
    assert.equal(options.hostname, "127.0.0.1");
    assert.equal(options.port, port);
    if (!automatic) assert.equal(options.rejectUnauthorized, true);
    if (!candidate.requests.length) log("probe");
    return candidate.io.request(options);
  }
  http.request = (options) =>
    automatic && options.port === port ? request(options) : serving(options);
  if (!automatic) https.request = request;
  syncBuiltinESMExports();
}
