import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { constants } from "node:fs";
import { endianness } from "node:os";
import { Readable } from "node:stream";
import { expect, it, vi } from "vitest";
import { checkLanBridge } from "../deploy/scripts/ingress-lan-bridge.mjs";
import { ownedSocket } from "../deploy/scripts/ingress-candidate-host.mjs";
import {
  validateServerIngressReview,
  type ServerIngressReview,
} from "../packages/server-setup-core/src/index.mjs";
import { lanConfiguration } from "../deploy/scripts/server-setup-initial-host.mjs";

type Adapter = NonNullable<Parameters<typeof checkLanBridge>[2]>;
const ipv4 = {
  address: "10.0.0.2",
  network: "10.0.0.0/24",
  name: "10-0-0-2.lan.example",
  port: 8443,
};
const ipv6 = {
  address: "fd12:3456::2",
  network: "fd12:3456::/64",
  name: "fd12-3456-0000-0000-0000-0000-0000-0002.lan.example",
  port: 443,
};

function isAutomaticLan(
  ingress: ServerIngressReview,
): ingress is Parameters<typeof lanConfiguration>[0] {
  return (
    ingress.mode === "standalone" &&
    ingress.accessScope === "lan" &&
    ingress.tlsProvider === "automatic" &&
    ingress.lanHttps !== undefined &&
    ingress.allowedNetworks !== undefined
  );
}

function fixture(fault = "", { address, network, name, port } = ipv4) {
  const host = name + (port === 443 ? "" : ":" + String(port));
  const review = {
    format: 1,
    mode: "standalone",
    accessScope: "lan",
    tlsProvider: "automatic",
    listenAddress: address,
    allowedNetworks: [network],
    publicOrigin: "https://" + host,
    lanHttps: {
      format: 1,
      issuerId: "local",
      termsAccepted: true,
      provider: {
        format: 1,
        provider: fault === "keyless" ? "akebi-keyless" : "akebi-local-acme",
        keylessFallback: fault === "keyless" || fault === "fallback",
        serverOrigin: "https://ca.example",
        lanDomain: "lan.example",
        address,
        port,
      },
    },
  };
  const validated = validateServerIngressReview(review);
  if (!isAutomaticLan(validated))
    throw new Error("Expected automatic LAN fixture");
  const bytes = JSON.stringify(lanConfiguration(validated)) + "\n";
  const pid = 123,
    invocation = "a".repeat(32);
  const startup = {
    pid,
    invocation,
    configSha256: createHash("sha256").update(bytes).digest("hex"),
  };
  const abort = new AbortController();
  const sockets: { destroy: ReturnType<typeof vi.fn> }[] = [];
  function socket(event: string) {
    const value = Object.assign(new EventEmitter(), {
      localAddress: address,
      remoteAddress: address,
      remotePort: port,
      localPort: 53000 + sockets.length,
      authorized: fault !== "untrusted",
      destroy: vi.fn(),
    });
    sockets.push(value);
    queueMicrotask(() => value.emit(event));
    return value;
  }
  let reads = 0;
  const io = {
    interfaces: () => (fault === "unassigned" ? {} : { lan: [{ address }] }),
    identity: () => ({ uid: 901, gid: 902 }),
    installed: vi.fn(() =>
      Promise.resolve(fault === "drift" ? bytes + " " : bytes),
    ),
    running: vi.fn(() => {
      reads++;
      if (fault === "inactive") throw new Error("inactive");
      return {
        pid,
        invocation,
        inode:
          fault === "listener"
            ? ""
            : fault === "restart" && reads >= 2
              ? "333"
              : "222",
      };
    }),
    startup: vi.fn(() => {
      if (fault === "unknown") return null;
      if (fault === "prior invocation")
        return { ...startup, invocation: "b".repeat(32) };
      if (fault === "other pid") return { ...startup, pid: 124 };
      if (fault === "other config" || (fault === "changed" && reads >= 3))
        return { ...startup, configSha256: "0".repeat(64) };
      return startup;
    }),
    connect: vi.fn<(options: unknown) => ReturnType<typeof socket>>(() =>
      socket("connect"),
    ),
    accepted: vi.fn(() => (fault === "unrelated" ? null : "1234")),
    tlsConnect: vi.fn<(options: unknown) => ReturnType<typeof socket>>(() =>
      socket("secureConnect"),
    ),
    request: vi.fn(
      (options: {
        headers: { Host: string };
        createConnection: () => unknown;
      }) => {
        const call = new EventEmitter();
        const wrong = options.headers.Host !== host;
        return Object.assign(call, {
          destroy: vi.fn(),
          end() {
            if (fault === "cancel") {
              abort.abort();
              call.emit("error", new Error("cancelled"));
              return;
            }
            const body = wrong
              ? fault === "backend denial"
                ? "<title>421 Misdirected Request</title>"
                : "LAN HTTPS origin mismatch\n"
              : fault === "oversize"
                ? "x".repeat(16385)
                : fault === "unhealthy"
                  ? '{"status":"error"}'
                  : '{"status":"ok"}';
            call.emit(
              "response",
              Object.assign(Readable.from([Buffer.from(body)]), {
                statusCode: wrong && fault !== "host" ? 421 : 200,
                headersDistinct: {
                  "content-type": [
                    wrong ? "text/plain; charset=utf-8" : "application/json",
                  ],
                  ...(fault === "redirect"
                    ? { location: ["https://other.invalid"] }
                    : {}),
                },
                rawTrailers: [],
                complete: fault !== "truncated",
              }),
            );
          },
        });
      },
    ),
  };
  const run = () =>
    checkLanBridge(review, abort.signal, io as unknown as Adapter);
  const runHost = (host: unknown) =>
    checkLanBridge(review, abort.signal, { ...io, host } as unknown as Adapter);
  return { io, run, runHost, bytes, sockets, host, abort };
}

// Exercise the production observer through injected procfs and systemd reads.
// Only the observer's own pinned directory may be used for process leaves.
function observed(fault = "") {
  const f = fixture(fault);
  const root = "/proc/self/fd/42";
  const path = "/release/deploy/lan-https/bin/lan-https-linux-amd64";
  const info = {
    Id: "latex-renderer-lan-https.service",
    FragmentPath: "/etc/systemd/system/latex-renderer-lan-https.service",
    LoadState: "loaded",
    ActiveState: "active",
    SubState: "running",
    NeedDaemonReload: "no",
    Transient: "no",
    DropInPaths: "",
    User: "latex-renderer",
    Group: "latex-renderer",
    ControlPID: "0",
    MainPID: "123",
    InvocationID: "a".repeat(32),
  };
  const exe = { path, dev: 8n, ino: 9007199254740993n, ctimeNs: 77n };
  const file = { ...exe, isFile: () => true, nlink: 1n, uid: 0n };
  const directory = { dev: 4n, ino: 88n };
  const digest = createHash("sha256").update(f.bytes).digest("hex");
  const marker =
    "/memfd:latex-renderer-lan-config-v1-sha256-" + digest + " (deleted)";
  const ip = endianness() === "LE" ? "0200000A" : "0A000002";
  const local = ip + ":20FB";
  const listener = "0: " + local + " remote 0A queue timer retry 901 0 111\n";
  let scans = 0,
    closed = 0,
    units = 0;
  const open = new Map<number, string>();
  const proc = {
    openSync(name: string, flags: number) {
      if (!(flags & constants.O_NOFOLLOW)) throw new Error("followed link");
      const fd = name === "/proc/123" ? 42 : 43;
      if (open.has(fd)) throw new Error("descriptor leak");
      open.set(fd, name);
      return fd;
    },
    closeSync: vi.fn((fd: number) => open.delete(fd)),
    statfsSync: () => ({ type: fault === "fake proc" ? 0 : 0x9fa0 }),
    fstatSync: () => directory,
    lstatSync(name: string) {
      if (name === path)
        return fault === "installed inode" ? { ...file, ino: 10n } : file;
      if (name !== "/proc/123") throw new Error("unexpected path");
      return fault === "reused pid" && scans
        ? { ...directory, ino: 89n }
        : directory;
    },
    statSync(name: string) {
      if (name !== root + "/exe") throw new Error("followed fd target");
      return fault === "running inode" ||
        (fault === "exec after connect" && f.sockets.length)
        ? { ...file, ino: exe.ino - 1n }
        : file;
    },
    readSync(fd: number, buffer: Buffer, offset: number) {
      if (offset) return 0;
      const name = open.get(fd);
      if (name === "/proc/net/tcp") {
        const peer = f.sockets.length > 2 ? "CF0A" : "CF08";
        const second =
          fault === "two listeners" ? listener.replace("111", "112") : "";
        return buffer.write(
          "header\n" +
            listener +
            second +
            "1: " +
            local +
            " " +
            ip +
            ":" +
            peer +
            " 01 queue timer retry 901 0 222\n",
        );
      }
      if (name === root + "/stat") {
        const ticks =
          fault === "ticks" && scans ? "9007199254740992" : "9007199254740993";
        return buffer.write(
          "123 (lan-https-linux) S 1 " + "0 ".repeat(17) + ticks + " 0\n",
        );
      }
      if (name === root + "/status")
        return buffer.write(
          "Uid:" + "\t901".repeat(4) + "\nGid:" + "\t902".repeat(4) + "\n",
        );
      if (name === root + "/cmdline")
        return buffer.write(
          fault === "oversized argv"
            ? "x".repeat(buffer.length)
            : path +
                "\0front\0--config\0/etc/latex-renderer/lan-https-client.json\0",
        );
      if (name?.startsWith(root + "/fdinfo/")) {
        const changed =
          (fault === "marker inode" && scans > 1) ||
          (fault === "during acceptance" &&
            f.io.connect.mock.calls.length &&
            scans > 4) ||
          (fault === "after TLS" && f.io.tlsConnect.mock.calls.length) ||
          (fault === "between probes" && f.io.request.mock.calls.length) ||
          (fault === "final" && f.io.request.mock.calls.length === 2);
        const flags = fault === "inheritable" ? "0100002" : "02100002";
        return buffer.write(
          "pos:\t0\nflags:\t" +
            flags +
            "\nmnt_id:\t1\nino:\t" +
            (changed ? "24" : "23") +
            "\n",
        );
      }
      throw new Error("unexpected procfs read");
    },
    opendirSync(name: string) {
      if (name !== root + "/fd") throw new Error("unpinned scan");
      scans++;
      const names = ["0", "1", "2"];
      if (fault !== "missing")
        names.push(fault === "moved" && scans > 1 ? "4" : "3");
      if (fault === "duplicate" || fault === "unknown version") names.push("4");
      if (fault === "unsafe name") names.push("../exe");
      if (fault === "overflow")
        for (let i = 4; i <= 256; i++) names.push(String(i));
      let index = 0;
      return {
        readSync: () =>
          index < names.length ? { name: names[index++] } : null,
        closeSync() {
          closed++;
        },
      };
    },
    readlinkSync(name: string) {
      if (name === root + "/exe") return path;
      if (name === root + "/fd/1")
        return fault === "lost listener" && scans > 1
          ? "socket:[999]"
          : "socket:[111]";
      if (name === root + "/fd/2")
        return fault === "wrong peer" ? "socket:[999]" : "socket:[222]";
      if (name === root + "/fd/4" && fault === "unknown version")
        return marker.replace("v1", "v2");
      if (name === root + "/fd/3" || name === root + "/fd/4") {
        if (fault === "unreadable") throw new Error("private");
        if (fault === "stale digest")
          return marker.replace(digest, "a".repeat(64));
        if (fault === "suffix") return marker + " ";
        return marker;
      }
      return "/dev/null";
    },
  };
  const host = {
    proc,
    binary: () => exe,
    service: () => {
      units++;
      return fault === "invocation" && units > 1
        ? { ...info, InvocationID: "b".repeat(32) }
        : info;
    },
  };
  async function run() {
    try {
      return await f.runHost(host);
    } finally {
      expect(open.size).toBe(0);
      expect(closed).toBe(scans);
      expect(
        proc.closeSync.mock.calls.filter(([fd]) => fd === 42),
      ).toHaveLength(1);
    }
  }
  return { ...f, run };
}

it("observes the same pinned front across both probes", async () => {
  const f = observed();
  await expect(f.run()).resolves.toEqual({ coverage: "verified" });
  expect(f.io.request).toHaveBeenCalledTimes(2);
  expect(f.io.startup).not.toHaveBeenCalled();
});

it.each([
  "fallback",
  "keyless",
  "missing",
  "duplicate",
  "unknown version",
  "suffix",
  "stale digest",
  "unreadable",
  "unsafe name",
  "overflow",
  "oversized argv",
  "fake proc",
  "inheritable",
  "marker inode",
  "moved",
  "invocation",
  "ticks",
  "reused pid",
  "running inode",
  "installed inode",
  "two listeners",
  "lost listener",
])("blocks TCP on %s in the startup observer", async (fault) => {
  const f = observed(fault);
  await expect(f.run()).rejects.toMatchObject({
    evidence: { coverage: "unverified" },
  });
  expect(f.io.connect).not.toHaveBeenCalled();
});

it.each([
  ["exec after connect", 1, 0, 0],
  ["wrong peer", 1, 0, 0],
  ["during acceptance", 1, 0, 0],
  ["after TLS", 1, 1, 0],
  ["between probes", 1, 1, 1],
  ["final", 2, 2, 2],
] as const)("stops on drift %s", async (fault, tcp, tls, http) => {
  const f = observed(fault);
  await expect(f.run()).rejects.toMatchObject({
    evidence: { coverage: "unverified" },
  });
  expect(f.io.connect).toHaveBeenCalledTimes(tcp);
  expect(f.io.tlsConnect).toHaveBeenCalledTimes(tls);
  expect(f.io.request).toHaveBeenCalledTimes(http);
  for (const socket of f.sockets) expect(socket.destroy).toHaveBeenCalled();
});

it.each([
  "keyless",
  "fallback",
  "unknown",
  "prior invocation",
  "other pid",
  "other config",
  "inactive",
  "listener",
  "drift",
  "unassigned",
])("does not open a socket with %s evidence", async (fault) => {
  const { io, run } = fixture(fault);
  await expect(run()).rejects.toMatchObject({
    evidence: {
      coverage: "unverified",
      loaded: false,
      reason: ["fallback", "keyless"].includes(fault)
        ? "fallback-capable"
        : ["inactive", "listener", "drift", "unassigned"].includes(fault)
          ? "incomplete-host-evidence"
          : "unproven-startup-config",
    },
  });
  if (["fallback", "keyless", "unknown"].includes(fault)) {
    expect(io.installed).toHaveBeenCalledOnce();
    expect(io.running).toHaveBeenCalledOnce();
  }
  expect(io.connect).not.toHaveBeenCalled();
  expect(io.tlsConnect).not.toHaveBeenCalled();
  expect(io.request).not.toHaveBeenCalled();
});

it.each([ipv4, ipv6])(
  "pins both requests to the verified LAN instance on $address",
  async (endpoint) => {
    const { address, name, port } = endpoint;
    const { io, run, sockets, host } = fixture("", endpoint);
    await expect(run()).resolves.toEqual({ coverage: "verified" });
    expect(io.connect).toHaveBeenCalledTimes(2);
    expect(io.tlsConnect).toHaveBeenCalledTimes(2);
    expect(io.request).toHaveBeenCalledTimes(2);
    for (const i of [0, 1]) {
      expect(io.connect.mock.calls[i]?.[0]).toMatchObject({
        host: address,
        localAddress: address,
        port,
      });
      expect(io.accepted).toHaveBeenNthCalledWith(
        i + 1,
        { host: address, port },
        901,
        123,
        53000 + 2 * i,
      );
      expect(io.tlsConnect.mock.calls[i]?.[0]).toMatchObject({
        servername: name,
        host: name,
        minVersion: "TLSv1.2",
        rejectUnauthorized: true,
        socket: sockets[2 * i],
      });
      const options = io.request.mock.calls[i]?.[0];
      expect(options).toMatchObject({
        method: "GET",
        path: "/api/v1/health",
        hostname: address,
        port,
        maxHeaderSize: 16384,
      });
      expect(options?.headers).toEqual({
        Host: i === 0 ? host : "wrong.invalid",
        Connection: "close",
      });
      expect(options?.createConnection()).toBe(sockets[2 * i + 1]);
    }
    for (const socket of sockets) expect(socket.destroy).toHaveBeenCalled();
  },
);

it.each([
  "restart",
  "unrelated",
  "changed",
  "untrusted",
  "oversize",
  "redirect",
  "unhealthy",
  "truncated",
  "host",
  "backend denial",
  "cancel",
])("stops and closes sockets on %s", async (fault) => {
  const { io, run, sockets } = fixture(fault);
  await expect(run()).rejects.toMatchObject({
    evidence: { coverage: "unverified" },
  });
  if (fault === "unrelated" || fault === "restart")
    expect(io.tlsConnect).not.toHaveBeenCalled();
  if (fault === "changed") expect(io.connect).toHaveBeenCalledOnce();
  if (fault === "untrusted") expect(io.request).not.toHaveBeenCalled();
  for (const socket of sockets) expect(socket.destroy).toHaveBeenCalled();
});

it.each([ipv4, ipv6])(
  "distinguishes a listener from its accepted socket on $address",
  ({ address, port }) => {
    const little = endianness() === "LE";
    const ip =
      address === ipv4.address
        ? little
          ? "0200000A"
          : "0A000002"
        : little
          ? "563412FD000000000000000002000000"
          : "FD123456000000000000000000000002";
    const local = ip + (port === 443 ? ":01BB" : ":20FB");
    const endpoint = { host: address, port };
    const io = {
      openSync: vi.fn(() => 1),
      closeSync: vi.fn(),
      readSync(_fd: number, buffer: Buffer, offset: number) {
        return offset
          ? 0
          : buffer.write(
              `header\n0: ${local} remote 0A queue timer retry 901 0 111\n1: ${local} ${ip}:C350 01 queue timer retry 901 0 222\n`,
            );
      },
      readdirSync: (path: string) =>
        path === "/proc/123/fd" ? ["1", "2"] : [],
      readlinkSync: (path: string) =>
        path.endsWith("/1") ? "socket:[111]" : "socket:[222]",
    };
    expect(ownedSocket(io, endpoint, 901, 123)).toBe("111");
    expect(ownedSocket(io, endpoint, 901, 123, 50000)).toBe("222");
    expect(ownedSocket(io, endpoint, 901, 123, 50001)).toBeNull();
    expect(ownedSocket(io, endpoint, 901, 124, 50000)).toBeNull();
    expect(ownedSocket(io, endpoint, 902, 123, 50000)).toBeNull();
  },
);
