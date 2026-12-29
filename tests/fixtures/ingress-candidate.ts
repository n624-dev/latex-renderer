import { EventEmitter } from "node:events";
import { constants } from "node:fs";
import { endianness } from "node:os";
import { expect, vi } from "vitest";
import { withIngressCandidate } from "../../deploy/scripts/ingress-candidate-host.mjs";

export const review = {
  format: 1,
  mode: "standalone",
  publicOrigin: "https://example.test",
  listenAddress: "10.0.0.2",
  accessScope: "lan",
  allowedNetworks: ["10.0.0.0/24"],
  tlsProvider: "custom",
};
export type Context = { host: string; port: number; signal: AbortSignal };
type Adapter = NonNullable<Parameters<typeof withIngressCandidate>[3]>;

class Child extends EventEmitter {
  pid = 123;
  exitCode: number | null = null;
  signalCode: string | null = null;
  ignoreTerm = false;
  finish(code: number | null, signal: string | null = null) {
    this.exitCode = code;
    this.signalCode = signal;
    this.emit("exit", code, signal);
  }
  kill = vi.fn((signal: string) => {
    if (signal !== "SIGTERM" || !this.ignoreTerm) this.finish(null, signal);
  });
}

export function candidateFixture() {
  const signals = new EventEmitter();
  const syntax = new Child();
  const server = new Child();
  const state = {
    uid: 901,
    syntaxCode: 0 as number | null,
    socket: "77",
    inode: "77",
    ipv6: false,
    port: 50000,
    duplicate: false,
  };
  let ino = 0;
  const entries = new Map<
    string,
    {
      ino: number;
      dir: boolean;
      uid: number;
      mode: number;
      gid: number;
      text: string;
    }
  >();
  function create(path: string, dir: boolean, mode: number) {
    if (entries.has(path)) throw new Error("collision");
    entries.set(path, { ino: ++ino, dir, uid: 0, gid: 0, mode, text: "" });
  }
  function entry(path: string) {
    const value = entries.get(path);
    if (!value) throw new Error("Unexpected path " + path);
    return value;
  }
  const stat = (path: string) => ({
    ...entry(path),
    dev: 1,
    nlink: 1,
    isFile: () => !entry(path).dir,
    isDirectory: () => entry(path).dir,
  });
  const chown = (path: string, uid: number, gid: number) =>
    Object.assign(entry(path), { uid, gid });
  const chmod = (path: string, mode: number) =>
    Object.assign(entry(path), { mode });
  const io = {
    mkdirSync: (path: string, mode: number) => create(path, true, mode),
    chmodSync: chmod,
    fchmodSync: chmod,
    chownSync: chown,
    fchownSync: chown,
    fstatSync: stat,
    lstatSync: stat,
    openSync(path: string, flags: number, mode: number) {
      if (path === (state.ipv6 ? "/proc/net/tcp6" : "/proc/net/tcp"))
        return path;
      expect(flags).toBe(
        constants.O_WRONLY |
          constants.O_CREAT |
          constants.O_EXCL |
          constants.O_NOFOLLOW,
      );
      create(path, false, mode);
      return path;
    },
    writeFileSync: vi.fn((path: string, text: string) => {
      entry(path).text = text;
    }),
    closeSync: vi.fn<(fd: string) => void>(),
    readSync(_fd: string, bytes: Buffer, offset: number) {
      const little = endianness() === "LE";
      const addr = state.ipv6
        ? "0".repeat(24) + (little ? "01000000" : "00000001")
        : little
          ? "0100007F"
          : "7F000001";
      const endpoint = addr + ":" + state.port.toString(16).toUpperCase();
      const line = `0: ${endpoint} remote 0A queue timer retry 901 0 ${state.inode}\n`;
      return offset
        ? 0
        : bytes.write("header\n" + line + (state.duplicate ? line : ""));
    },
    readdirSync: (path: string) => {
      expect(path).toBe("/proc/123/fd");
      return ["5"];
    },
    readlinkSync: () => `socket:[${state.socket}]`,
    rmdirSync: (path: string) => {
      if ([...entries.keys()].some((key) => key.startsWith(path + "/")))
        throw new Error("nonempty");
      entries.delete(path);
    },
    unlinkSync: (path: string) => entries.delete(path),
  };
  const start = vi.fn((_bin: string, args: string[], options: unknown) => {
    expect(options).toMatchObject({ uid: 901, gid: 902 });
    if (!args.includes("-t")) return server;
    if (state.syntaxCode !== null)
      queueMicrotask(() => syntax.finish(state.syntaxCode));
    return syntax;
  });
  const adapter = {
    io,
    signals,
    start,
    identity: () => ({ uid: state.uid, gid: 902 }),
    checkRuntimeParent: vi.fn<(directory: string, rootUid: number) => void>(),
    port: () => state.port,
  };
  const run = (
    probe: (ctx: Context) => unknown,
    signal?: AbortSignal,
    input?: unknown,
  ) =>
    withIngressCandidate(
      input ??
        (state.ipv6
          ? {
              ...review,
              listenAddress: "fd00::2",
              allowedNetworks: ["fd00::/64"],
            }
          : review),
      probe,
      signal,
      adapter as unknown as Adapter,
    );
  return {
    state,
    syntax,
    server,
    io,
    signals,
    start,
    entries,
    create,
    entry,
    run,
  };
}
