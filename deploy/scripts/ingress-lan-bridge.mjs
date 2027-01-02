import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import { request } from "node:http";
import { connect } from "node:net";
import { networkInterfaces } from "node:os";
import { connect as tlsConnect } from "node:tls";
import { URL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { validateServerIngressReview } from "../../packages/server-setup-core/src/ingress-review.mjs";
import { publicHealthPaths } from "../../packages/server-setup-core/src/public-routing.mjs";
import { lanHttpsBinaryIdentity } from "../lan-https/binary.mjs";
import { sameInode } from "./mutation-lock.mjs";
import { ingressIdentity, socketInode } from "./ingress-candidate-host.mjs";
import { installationStore } from "./server-install-files.mjs";
import {
  lanConfiguration,
  validateInstallationLanFiles,
} from "./ingress-lan-configuration.mjs";
import {
  boundedIngressRequest,
  ingressTlsClientOptions,
  ingressTlsHost,
  verifyIngressInterface,
} from "./ingress-transport.mjs";

const unit = "latex-renderer-lan-https.service";
const fragment = "/etc/systemd/system/" + unit;
const configPath = "/etc/latex-renderer/lan-https-client.json";
const expected = {
  Id: unit,
  FragmentPath: fragment,
  LoadState: "loaded",
  ActiveState: "active",
  SubState: "running",
  NeedDaemonReload: "no",
  Transient: "no",
  DropInPaths: "",
  ControlPID: "0",
  User: "latex-renderer",
  Group: "latex-renderer",
};

function service(exec = execFileSync) {
  const properties = [...Object.keys(expected), "MainPID", "InvocationID"];
  const text = exec(
    "/usr/bin/systemctl",
    ["show", "--all", unit, "--property=" + properties.join(",")],
    {
      timeout: 1000,
      killSignal: "SIGKILL",
      maxBuffer: 16384,
      encoding: "utf8",
      env: { PATH: "/usr/bin:/bin", LANG: "C" },
      stdio: ["ignore", "pipe", "ignore"],
    },
  );
  const info = {};
  for (const line of text.trimEnd().split("\n")) {
    const i = line.indexOf("=");
    const name = line.slice(0, i);
    requireProof(
      i > 0 && properties.includes(name) && !Object.hasOwn(info, name),
    );
    info[name] = line.slice(i + 1);
  }
  return info;
}

// Read fixed procfs leaves only. Their stat size is normally zero.
function procText(proc, path) {
  const fd = proc.openSync(
    path,
    fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW,
  );
  try {
    const data = Buffer.alloc(16385);
    let length = 0;
    while (length < data.length) {
      const count = proc.readSync(fd, data, length, data.length - length, null);
      if (!count) return data.toString("utf8", 0, length);
      length += count;
    }
    throw new Error("Oversized LAN process evidence");
  } finally {
    proc.closeSync(fd);
  }
}

function processIdentity(proc, root, pid, binary, uid, gid) {
  const read = (leaf) => procText(proc, root + "/" + leaf);
  const stat = read("stat");
  // The comm field may be a truncated basename or an execve fd number.
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  const start = fields[19];
  requireProof(
    stat.startsWith(pid + " (") &&
      stat.includes(") ") &&
      ["R", "S"].includes(fields[0]) &&
      fields[1] === "1" &&
      /^[1-9]\d{0,19}$/.test(start) &&
      BigInt(start) <= 0xffffffffffffffffn,
  );
  const status = read("status").split("\n");
  for (const [name, id] of [
    ["Uid", uid],
    ["Gid", gid],
  ]) {
    requireProof(
      isDeepStrictEqual(
        status.filter((line) => line.startsWith(name + ":")),
        [name + ":" + ("\t" + id).repeat(4)],
      ),
    );
  }
  const [program, ...args] = read("cmdline").split("\0");
  requireProof(
    (program === binary.path || /^\/proc\/self\/fd\/\d+$/.test(program)) &&
      isDeepStrictEqual(args, ["front", "--config", configPath, ""]) &&
      proc.readlinkSync(root + "/exe") === binary.path,
  );
  for (const file of [
    proc.lstatSync(binary.path, { bigint: true }),
    proc.statSync(root + "/exe", { bigint: true }),
  ]) {
    requireProof(
      file.isFile() &&
        file.uid === 0n &&
        file.nlink === 1n &&
        sameInode(file, binary) &&
        file.ctimeNs === binary.ctimeNs,
    );
  }
  return { start, program };
}

function descriptors(proc, root, inode, peer) {
  const directory = proc.opendirSync(root + "/fd");
  const seen = new Set();
  let listener, accepted, marker;
  try {
    for (;;) {
      const entry = directory.readSync();
      if (!entry) break;
      const fd = entry.name;
      requireProof(
        seen.size < 256 && /^(0|[1-9]\d{0,6})$/.test(fd) && !seen.has(fd),
      );
      seen.add(fd);
      const path = root + "/fd/" + fd;
      const target = proc.readlinkSync(path);
      if (target === "socket:[" + inode + "]") {
        requireProof(!listener);
        listener = fd;
      } else if (peer && target === "socket:[" + peer + "]") {
        requireProof(!accepted);
        accepted = fd;
      } else if (target.startsWith("/memfd:latex-renderer-lan-config")) {
        const match =
          /^\/memfd:latex-renderer-lan-config-v1-sha256-([a-f0-9]{64}) \(deleted\)$/.exec(
            target,
          );
        requireProof(!marker && match);
        // fdinfo identifies a replacement even if its number and name match.
        // Do not open or stat any of the front's fd targets.
        const info = procText(proc, root + "/fdinfo/" + fd);
        const metadata =
          /^pos:\s+0\nflags:\s+([0-7]{1,12})\nmnt_id:\s+(\d+)\nino:\s+([1-9]\d*)\n$/.exec(
            info,
          );
        // Linux fdinfo reports octal flags including O_CLOEXEC and O_RDWR.
        requireProof(
          metadata &&
            (Number.parseInt(metadata[1], 8) & 0o2000003) === 0o2000002 &&
            proc.readlinkSync(path) === target,
        );
        marker = { fd, info, digest: match[1] };
      }
    }
    requireProof(listener && (!peer || accepted));
    return { listener, accepted, marker };
  } finally {
    directory.closeSync();
  }
}

// One directory handle for one check, including both accepted connections.
// A replacement PID cannot redirect reads through the original procfs handle.
function observe({ proc, service, binary }, endpoint, uid, gid) {
  let pin, initial;
  const plan = { ...endpoint, uniqueListener: true };
  function inspect(port) {
    const info = service();
    const pid = Number(info.MainPID);
    requireProof(
      Object.entries(expected).every(([key, value]) => info[key] === value) &&
        Number.isSafeInteger(pid) &&
        pid > 1 &&
        String(pid) === info.MainPID &&
        /^(?!0{32})[a-f0-9]{32}$/.test(info.InvocationID),
    );
    const path = "/proc/" + pid;
    pin ??= proc.openSync(
      path,
      fs.constants.O_RDONLY |
        fs.constants.O_DIRECTORY |
        fs.constants.O_NOFOLLOW,
    );
    const root = "/proc/self/fd/" + pin;
    requireProof(proc.statfsSync(root).type === 0x9fa0); // PROC_SUPER_MAGIC
    const { dev, ino } = proc.fstatSync(pin, { bigint: true });
    const directory = { dev, ino };
    const executable = binary();
    function sample() {
      requireProof(
        sameInode(directory, proc.lstatSync(path, { bigint: true })),
      );
      const identity = processIdentity(proc, root, pid, executable, uid, gid);
      const inode = socketInode(proc, plan, uid);
      const peer =
        port === undefined ? null : socketInode(proc, plan, uid, port);
      requireProof(inode && (port === undefined || peer));
      return { ...identity, inode, peer };
    }
    const before = sample();
    const scan = () => descriptors(proc, root, before.inode, before.peer);
    const first = scan();
    requireProof(
      isDeepStrictEqual(info, service()) &&
        isDeepStrictEqual(first, scan()) &&
        isDeepStrictEqual(before, sample()),
    );
    const { peer, ...identity } = before;
    const current = {
      pid,
      invocation: info.InvocationID,
      directory,
      executable,
      ...identity,
      listener: first.listener,
      marker: first.marker,
    };
    initial ??= current;
    requireProof(isDeepStrictEqual(initial, current));
    return { current, peer };
  }
  return {
    running: () => inspect().current,
    startup: ({ pid, invocation, marker }) =>
      marker ? { pid, invocation, configSha256: marker.digest } : null,
    accepted: (_endpoint, _uid, _pid, port) => inspect(port).peer,
    close() {
      if (pin !== undefined) proc.closeSync(pin);
    },
  };
}

async function installed(review, gid, shipped = undefined) {
  const store = installationStore(gid);
  const lanConfig = await store.read(store.slot("lanConfig"));
  const environment = await store.read(store.slot("environment"));
  const file = await store.read({
    path: fragment,
    gid: 0,
    mode: 0o644,
    maximum: 65536,
  });
  if (
    file !==
      (shipped
        ? shipped()
        : fs.readFileSync(
            new URL("../systemd/" + unit, import.meta.url),
            "utf8",
          )) ||
    !isDeepStrictEqual(
      validateInstallationLanFiles({ lanConfig, environment }),
      review,
    )
  )
    throw new Error("LAN installation mismatch");
  return lanConfig;
}

const system = {
  identity: ingressIdentity,
  interfaces: networkInterfaces,
  installed,
  host: {
    proc: fs,
    service,
    binary() {
      requireProof(process.geteuid() === 0);
      return lanHttpsBinaryIdentity();
    },
  },
  connect,
  tlsConnect,
  request,
};

// The dedicated verifier lives in the server snapshot. Its local files
// cannot stand in for those of the release running the public front.
export function selectedLanBridge(generation, identity, exec) {
  requireProof(
    typeof generation.frontUnit === "function" && generation.manifest,
  );
  return {
    ...system,
    identity,
    installed: (review, gid) => installed(review, gid, generation.frontUnit),
    host: {
      ...system.host,
      service: () => service(exec),
      binary() {
        requireProof(process.geteuid() === 0);
        return lanHttpsBinaryIdentity(generation);
      },
    },
  };
}

function requireProof(value) {
  if (!value) throw new Error("Missing LAN bridge evidence");
}

async function health(
  io,
  origin,
  endpoint,
  uid,
  instance,
  verify,
  wrong,
  deadline,
  until,
) {
  const stop = Math.min(until, globalThis.performance.now() + 3000);
  const signal = globalThis.AbortSignal.any([
    deadline,
    globalThis.AbortSignal.timeout(3000),
  ]);
  function checkTime() {
    signal.throwIfAborted();
    requireProof(globalThis.performance.now() < stop);
  }
  const { host, port } = endpoint;
  checkTime();
  const socket = io.connect({ host, port, localAddress: host, signal });
  // Abort or peer close may arrive while rechecking the installation.
  socket.on("error", () => socket.destroy());
  let secure;
  try {
    await once(socket, "connect", { signal });
    await verify();
    checkTime();
    // A TLS ClientHello can enroll. Verify the accepted end of this exact
    // TCP connection before handing either fresh socket to TLS.
    requireProof(
      socket.localAddress === host &&
        socket.remoteAddress === host &&
        socket.remotePort === port &&
        Number.isInteger(socket.localPort) &&
        socket.localPort > 0 &&
        socket.localPort <= 65535 &&
        /^[1-9]\d*$/.test(
          io.accepted(endpoint, uid, instance.pid, socket.localPort),
        ),
    );
    requireProof(!socket.destroyed);
    checkTime();
    secure = io.tlsConnect({
      ...ingressTlsClientOptions,
      ...ingressTlsHost(origin),
      socket,
      signal,
    });
    secure.on("error", () => secure.destroy());
    await once(secure, "secureConnect", { signal });
    requireProof(secure.authorized === true);
    await verify();
    checkTime();
    requireProof(!secure.destroyed);
    // HTTP framing on the already verified TLS socket. No Agent, lookup,
    // connection retry, redirect, credential or private candidate traffic.
    const response = await boundedIngressRequest(
      io.request,
      {
        hostname: host,
        port,
        method: "GET",
        path: publicHealthPaths.api,
        createConnection: () => secure,
        headers: {
          Host: wrong ? "wrong.invalid" : origin.host,
          Connection: "close",
        },
        maxHeaderSize: 16384,
        signal,
      },
      "LAN bridge request failed",
    );
    const { headers, status, body } = response;
    const types = headers["content-type"];
    requireProof(
      !headers.location && !headers["content-encoding"] && types?.length === 1,
    );
    if (wrong)
      requireProof(
        status === 421 &&
          types[0] === "text/plain; charset=utf-8" &&
          body === "LAN HTTPS origin mismatch\n",
      );
    else
      requireProof(
        status === 200 &&
          /^application\/json(?:;\s*charset=utf-8)?$/i.test(types[0]) &&
          body === '{"status":"ok"}',
      );
    checkTime();
  } finally {
    secure?.destroy();
    socket.destroy();
  }
}

// Host-only adapter. A startup witness must come from a trusted observer of
// bytes actually consumed by this invocation, never from the current file.
export async function checkLanBridge(input, signal, io = system) {
  const review = validateServerIngressReview(input);
  if (review.mode !== "standalone" || review.tlsProvider !== "automatic")
    throw new Error("Automatic LAN ingress required");
  const provider = review.lanHttps.provider;
  const endpoint = { host: review.listenAddress, port: provider.port };
  const origin = new URL(review.publicOrigin);
  const until = globalThis.performance.now() + 8000;
  const deadline = globalThis.AbortSignal.any([
    ...(signal ? [signal] : []),
    globalThis.AbortSignal.timeout(8000),
  ]);
  const evidence = {
    coverage: "unverified",
    local: false,
    installed: false,
    running: false,
    reviewedFallback: provider.keylessFallback,
    loaded: false,
  };
  try {
    deadline.throwIfAborted();
    const { uid, gid } = io.identity();
    requireProof(
      [uid, gid].every(
        (id) => Number.isSafeInteger(id) && id > 0 && id < 0xffffffff,
      ),
    );
    const observer = io.host ? observe(io.host, endpoint, uid, gid) : io;
    try {
      const bytes = JSON.stringify(lanConfiguration(review)) + "\n";
      const digest = createHash("sha256").update(bytes).digest("hex");
      let instance;
      async function verify() {
        deadline.throwIfAborted();
        Object.assign(evidence, {
          local: false,
          installed: false,
          running: false,
          loaded: false,
        });
        const interfaces = io.interfaces();
        requireProof(interfaces);
        verifyIngressInterface(review, interfaces);
        evidence.local = true;
        evidence.installed = (await io.installed(review, gid)) === bytes;
        const current = observer.running(endpoint, uid);
        evidence.running =
          Number.isSafeInteger(current?.pid) &&
          current.pid > 1 &&
          /^(?!0{32})[a-f0-9]{32}$/.test(current.invocation) &&
          /^[1-9]\d*$/.test(current.inode) &&
          (!instance || isDeepStrictEqual(instance, current));
        requireProof(
          evidence.installed &&
            evidence.running &&
            provider.provider === "akebi-local-acme" &&
            provider.keylessFallback === false,
        );
        instance ??= Object.freeze({ ...current });
        evidence.loaded = isDeepStrictEqual(observer.startup(instance), {
          pid: instance.pid,
          invocation: instance.invocation,
          configSha256: digest,
        });
        requireProof(evidence.loaded);
        deadline.throwIfAborted();
        requireProof(globalThis.performance.now() < until);
      }
      for (const wrong of [false, true]) {
        await verify();
        await health(
          { ...io, accepted: observer.accepted },
          origin,
          endpoint,
          uid,
          instance,
          verify,
          wrong,
          deadline,
          until,
        );
      }
      await verify();
      return { coverage: "verified" };
    } finally {
      observer.close?.();
    }
  } catch {
    const reason =
      deadline.aborted || globalThis.performance.now() >= until
        ? "interrupted"
        : !evidence.local || !evidence.installed || !evidence.running
          ? "incomplete-host-evidence"
          : evidence.reviewedFallback
            ? "fallback-capable"
            : !evidence.loaded
              ? "unproven-startup-config"
              : "probe-failed";
    throw Object.assign(new Error("Public LAN bridge unverified"), {
      evidence: { ...evidence, reason },
    });
  }
}
