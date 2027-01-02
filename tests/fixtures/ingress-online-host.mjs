// Earlier fixture import only. The selected release and installation live
// inside the fixture. All commands, process observations and sockets are fake.
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import os from "node:os";
import process from "node:process";
import tls from "node:tls";
import { fileURLToPath, URL } from "node:url";
import { transport } from "./ingress-online-verification.mjs";
import { injectStoppedHost } from "./ingress-stopped-host.mjs";

const original = { ...fs };
const root = fileURLToPath(new URL("./", import.meta.url));
const release = root + "releases/first/deploy/";
const log = (event) => original.writeSync(1, event + " ");
const refuse = () => {
  throw Error("private fixture contents");
};

export function injectOnlineHost(properties, apply) {
  const fault = process.env.FAULT;
  const { journal } = JSON.parse(process.env.FIXTURE_INSTALLATION);
  const review = journal.ingress;
  const automatic = review.tlsProvider === "automatic";
  let backend = transport(
    review,
    false,
    fault,
    ["restoring", "rollback-reloading"].includes(journal.phase),
  );
  const front = automatic && transport(review, true, fault);
  const unit = "latex-renderer-lan-https.service";
  const frontInfo = {
    Id: unit,
    FragmentPath: "/etc/systemd/system/" + unit,
    LoadState: "loaded",
    ActiveState: "active",
    SubState: "running",
    NeedDaemonReload: "no",
    Transient: "no",
    DropInPaths: "",
    ControlPID: "0",
    User: "latex-renderer",
    Group: "latex-renderer",
    MainPID: "125",
    InvocationID: "c".repeat(32),
  };
  const invocation = Array(16).fill(fault === "next-boot" ? 8 : 7);
  Object.assign(properties, {
    ActiveState: "active",
    SubState: "running",
    MainPID: 123,
    InvocationID: invocation,
    ControlPID: fault === "control" ? 42 : 0,
  });
  let reload = false,
    forward = false,
    samples = 0,
    busy = false,
    shows = 0,
    ids = 0;
  const virtual = new Map();
  const files = new Map();
  injectStoppedHost({
    command(file, args, options, exec) {
      assert.equal(options.cwd, "/");
      assert.equal(options.env.LANG, "C");
      if (file === "/usr/bin/id") {
        assert.deepEqual(args, ["-u", "latex-renderer"]);
        return fault === "uid" && ++ids > 1 ? "902\n" : "900\n";
      }
      if (file === "/usr/bin/systemctl") {
        if (args[0] === "reload") {
          assert.deepEqual(args, ["reload", "latex-renderer-ingress.service"]);
          assert(!reload);
          if (apply && !forward) {
            assert(apply.finished);
            log("forward");
            forward = true;
            return "";
          }
          if (forward) {
            assert(backend.sockets.every((socket) => socket.destroyed));
            backend = transport(review, false, "", true);
          }
          log("reload");
          if (fault === "failed-reload") refuse();
          reload = true;
          return "";
        }
        assert(automatic);
        assert.deepEqual(args, [
          "show",
          "--all",
          unit,
          "--property=" + Object.keys(frontInfo).join(","),
        ]);
        assert.equal(options.timeout, 1000);
        if (++shows === 1) log("front");
        if (fault === "front-restart" && shows > 1)
          frontInfo.InvocationID = "d".repeat(32);
        return Object.entries(frontInfo)
          .map(([k, v]) => k + "=" + v + "\n")
          .join("");
      }
      if (fault === "gid" && file === "/usr/bin/getent")
        return "latex-renderer:x:902:\n";
      if (args.at(-1) === "InvocationID" && fault === "invocation")
        invocation[0]++;
      if (fault === "post-candidate-drift" && apply?.finished)
        invocation[0] = 8;
      return exec(file, args, options);
    },
    checkClosed() {
      apply?.checkClosed();
      assert.equal(virtual.size, 0);
      assert.equal(files.size, 0);
      assert(
        [...backend.sockets, ...(front ? front.sockets : [])].every(
          (socket) => socket.destroyed,
        ),
      );
    },
  });
  const lockStat = fs.fstatSync,
    lockRead = fs.readFileSync,
    lockClose = fs.closeSync,
    lockPath = fs.lstatSync,
    lockFs = fs.statfsSync;
  fs.realpathSync = (path) => {
    assert(path.startsWith(root));
    return original.realpathSync.native(path);
  };
  os.networkInterfaces = () =>
    fault === "interface"
      ? {}
      : {
          local: [{ address: "127.0.0.1" }, { address: review.listenAddress }],
        };
  const target = (port) => (front && port === 443 ? front : backend);
  net.connect = (options) => {
    log(options.port === 443 ? "lan" : "route");
    return target(options.port).io.connect(options);
  };
  tls.connect = (options) =>
    target(options.socket.remotePort).io.tlsConnect(options);
  http.request = (options) => target(options.port).io.request(options);
  https.request = refuse;

  const config = "/etc/latex-renderer/ingress-nginx.conf";
  const arch = process.arch === "x64" ? "amd64" : "arm64";
  const binary = release + "lan-https/bin/lan-https-linux-" + arch;
  const status =
    "Uid:" + "\t900".repeat(4) + "\nGid:" + "\t901".repeat(4) + "\n";
  const stat = (pid, name, parent, start) =>
    pid +
    " (" +
    name +
    ") S " +
    parent +
    " " +
    "0 ".repeat(17) +
    start +
    " 0\n";
  const worker = () =>
    reload && !busy ? (forward ? 127 : 126) : forward ? 126 : 124;
  fs.readFileSync = (path, ...args) => {
    if (path === "/proc/self/fdinfo/3") return lockRead(path, ...args);
    if (
      typeof path === "number" ||
      path instanceof URL ||
      path.startsWith(root)
    )
      return original.readFileSync(path, ...args);
    if (fault === "invisible") refuse();
    if (path === "/proc/123/task/123/children") {
      busy = reload && ++samples <= 2;
      return busy ? (forward ? "126 127 " : "124 126 ") : worker() + " ";
    }
    if (path === "/proc/123/io")
      return "rchar: " + (reload ? "500000" : "1") + "\n";
    const [, pid, name] =
      /^\/proc\/(123|124|126|127)\/(stat|status|cmdline)$/.exec(path);
    const master = pid === "123";
    if (name === "stat")
      return stat(
        pid,
        "nginx",
        master ? 1 : 123,
        fault === "changed-worker" && !master && backend.requests.length
          ? 999
          : pid,
      );
    if (name === "status")
      return (
        status +
        "State:\tS (sleeping)\nThreads:\t1\nSigPnd:\t0000000000000000\nShdPnd:\t0000000000000000\nSigBlk:\t000000000000000" +
        (busy ? 1 : 0) +
        "\n"
      );
    return (
      "nginx: " +
      (master
        ? "master process /usr/sbin/nginx -c " + config + " -g daemon off;"
        : "worker process") +
      "\0"
    );
  };
  const pin = "/proc/self/fd/700";
  const directory = { dev: 6n, ino: 125n };
  const executable = () => {
    const file = original.statSync(binary, { bigint: true });
    file.uid = 0n;
    return file;
  };
  fs.lstatSync = (path, options) => {
    if (path === config || path === "/proc/123/root" + config)
      return {
        dev: 3n,
        ino: fault === "mount" && path !== config ? 6n : 5n,
        ctimeNs: 1n,
        isFile: () => true,
        nlink: 1n,
      };
    if (path === "/proc/125") return directory;
    if (path === binary) return executable();
    if (path === release + "lan-https")
      return { uid: 0, mode: 0o755, isDirectory: () => true };
    return lockPath(path, options);
  };
  fs.statSync = (path) => {
    assert.equal(path, pin + "/exe");
    const file = executable();
    if (fault === "other-inode") file.ino++;
    return file;
  };
  fs.statfsSync = (path) => {
    if (path !== pin) return lockFs(path);
    return { type: fault === "not-proc" ? 0 : 0x9fa0 };
  };
  fs.fstatSync = (fd, options) => {
    if (fd === 700) return directory;
    if (!files.has(fd)) return lockStat(fd, options);
    const file = original.fstatSync(fd, options);
    file.uid = options?.bigint ? 0n : 0;
    return file;
  };
  fs.readdirSync = (path) => {
    if (apply?.listening && path === "/proc/231/fd") {
      if (fault === "candidate-invisible") refuse();
      return ["7"];
    }
    assert.match(path, /^\/proc\/(123|124|126|127)\/fd$/);
    return ["5", "6"];
  };
  fs.readlinkSync = (path) => {
    if (apply?.listening && path === "/proc/231/fd/7") return "socket:[777]";
    if (path === pin + "/exe")
      return fault === "other-release"
        ? binary.replace("/first/", "/second/")
        : binary;
    if (path === pin + "/fd/3") return "socket:[222]";
    if (path === pin + "/fd/4")
      return fault === "lan-peer" ? "socket:[444]" : "socket:[333]";
    if (path === pin + "/fd/5")
      return (
        "/memfd:latex-renderer-lan-config-v1-sha256-" +
        (fault === "startup" ? "0".repeat(64) : journal.tlsSha256) +
        " (deleted)"
      );
    if (path.endsWith("/exe")) return "/usr/sbin/nginx";
    if (path.endsWith("/fd/5")) return "socket:[888]";
    if (
      fault === "accepted-socket-owner" &&
      path === `/proc/${worker()}/fd/6`
    ) {
      log("accepted-socket-owner");
      refuse();
    }
    return "socket:[789]";
  };
  fs.opendirSync = (path) => {
    assert.equal(path, pin + "/fd");
    const names = ["3", "4", "5"];
    return {
      readSync: () => (names.length ? { name: names.shift() } : null),
      closeSync() {},
    };
  };
  function tcp() {
    const address = (ip, port) => {
      const bytes = Buffer.from(ip.split(".").map(Number));
      if (os.endianness() === "LE") bytes.reverse();
      return (
        bytes.toString("hex").toUpperCase() +
        ":" +
        port.toString(16).toUpperCase().padStart(4, "0")
      );
    };
    const back = address("127.0.0.1", automatic ? 3180 : 8443);
    const lan = address(review.listenAddress, 443);
    const listener = (local, inode) =>
      "0: " + local + " remote 0A queue timer retry 900 0 " + inode + "\n";
    const accepted = (local, peer, inode) =>
      "1: " +
      local +
      " " +
      peer +
      " 01 queue timer retry 900 0 " +
      inode +
      "\n";
    return (
      "header\n" +
      listener(back, 888) +
      (apply?.listening
        ? listener(address("127.0.0.1", apply.port), 777)
        : "") +
      (fault === "duplicate" ? listener(back, 999) : "") +
      (front
        ? listener(lan, 222) +
          accepted(lan, address(review.listenAddress, front.peer()), 333)
        : "") +
      accepted(back, address("127.0.0.1", backend.peer()), 789)
    );
  }
  fs.openSync = (path, ...args) => {
    if (typeof path === "string" && path.startsWith("/proc/")) {
      const value = {
        "/proc/125": "",
        "/proc/net/tcp": tcp(),
        [pin + "/stat"]: stat(125, "lan", 1, 500),
        [pin + "/status"]: status,
        [pin + "/cmdline"]:
          binary +
          "\0front\0--config\0/etc/latex-renderer/lan-https-client.json\0",
        [pin + "/fdinfo/5"]:
          "pos:\t0\nflags:\t02000002\nmnt_id:\t1\nino:\t500\n",
      }[path];
      assert.notEqual(value, undefined);
      const fd = path === "/proc/125" ? 700 : 701;
      assert(!virtual.has(fd));
      virtual.set(fd, value);
      return fd;
    }
    assert((path instanceof URL ? path.pathname : path).startsWith(root));
    const fd = original.openSync(path, ...args);
    files.set(fd, path);
    return fd;
  };
  fs.readSync = (fd, buffer, offset, ...args) =>
    virtual.has(fd)
      ? offset
        ? 0
        : buffer.write(virtual.get(fd))
      : original.readSync(fd, buffer, offset, ...args);
  fs.closeSync = (fd) => {
    if (virtual.delete(fd)) return;
    files.delete(fd);
    lockClose(fd);
  };
  syncBuiltinESMExports();
}
