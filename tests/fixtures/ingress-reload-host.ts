import { readFileSync } from "node:fs";
import { endianness } from "node:os";
import { vi } from "vitest";
import { ingressReloadHost } from "../../deploy/scripts/ingress-reload-host.mjs";
import { lanConfiguration } from "../../deploy/scripts/server-setup-initial-host.mjs";
import { validateServerIngressReview } from "../../packages/server-setup-core/src/index.mjs";
import {
  generateManagedIngressFiles,
  matchingIngressRecord,
} from "../../packages/server-setup-core/src/ingress-management.mjs";
import { SERVER_INGRESS_TLS_PATHS } from "../../packages/server-setup-core/src/ingress-nginx.mjs";
import {
  client,
  custom,
  execution,
  lan,
  online,
  snapshot,
} from "./online-ingress.js";
import type { ingressTlsFixture } from "./server-ingress.js";
import { servingTransport } from "./serving-transport.js";

const { certificate, privateKey } = SERVER_INGRESS_TLS_PATHS;
const { config, record } = snapshot(custom);
export const old = readFileSync(
  new URL("./ingress-v1.11.0-rc.2-custom.conf", import.meta.url),
  "utf8",
);
const proof = matchingIngressRecord(custom, old);
if (proof === null) throw new Error("Unrecognized ingress fixture");
export const previous = proof;

export function historical(automatic: boolean) {
  return automatic
    ? readFileSync(
        new URL("./ingress-v1.11.0-rc.2-automatic.conf", import.meta.url),
        "utf8",
      )
    : old;
}

export function workerFixture(
  transport: ReturnType<typeof servingTransport>,
  automatic = false,
) {
  const address = endianness() === "LE" ? "0100007F" : "7F000001";
  const local = address + (automatic ? ":0C6C" : ":20FB");
  const state = {
    masterStart: "9007199254740992",
    workerStart: "9007199254740993",
    worker: "124",
    file: { dev: 1n, ino: 2n, ctimeNs: 9007199254740993n },
    privateMount: false,
    reads: 100000n,
    busy: false,
    parent: 123,
    title: "worker process",
    uid: 900,
    override: false,
    listener: "888",
    duplicate: false,
    journal: null as unknown,
    reloadChecks: 0,
    replaceCommandAt: 0,
    now: 0,
    draining: "",
    onWait: undefined as (() => void) | undefined,
    onRequest: undefined as ((count: number) => void) | undefined,
    commands: [] as number[],
  };
  const proc = {
    lstatSync(path: string) {
      const master = path === "/proc/123/root" + config.path;
      if (!master && path !== config.path) throw new Error("Unexpected path");
      return {
        ...state.file,
        ino: master && state.privateMount ? 3n : state.file.ino,
        nlink: 1n,
        isFile: () => true,
      };
    },
    readFileSync: vi.fn((path: string) => {
      if (path === "/proc/123/task/123/children") return state.worker + " ";
      if (path === "/proc/123/io") return `rchar: ${state.reads}\n`;
      const master = path.startsWith("/proc/123/");
      const pid = path.split("/")[2];
      const start = master ? state.masterStart : state.workerStart;
      if (path.endsWith("/stat"))
        return `${pid} (nginx) S ${master ? 1 : state.parent} ${"0 ".repeat(17)}${start} 0\n`;
      if (path.endsWith("/status"))
        return (
          "Uid:" +
          ("\t" + String(state.uid)).repeat(4) +
          "\nGid:" +
          "\t901".repeat(4) +
          "\nState:\tS (sleeping)\nThreads:\t1\nSigPnd:\t0000000000000000\nShdPnd:\t0000000000000000\n" +
          `SigBlk:\t000000000000000${state.busy ? 1 : 0}\n`
        );
      if (path.endsWith("/cmdline"))
        return (
          "nginx: " +
          (master
            ? "master process /usr/sbin/nginx -c " +
              config.path +
              " -g daemon off;"
            : pid === state.draining
              ? "worker process is shutting down"
              : state.title) +
          "\0\0"
        );
      throw new Error("Unexpected procfs read");
    }),
    readlinkSync(path: string) {
      if (path.endsWith("/exe")) return "/usr/sbin/nginx";
      if (path === `/proc/${state.worker}/fd/6`) return "socket:[789]";
      return path === "/proc/123/fd/5"
        ? "socket:[888]"
        : "socket:[" + state.listener + "]";
    },
    readdirSync: () => ["5", "6"],
    openSync: () => 1,
    closeSync: vi.fn<(fd: number) => void>(),
    readSync(_fd: number, buffer: Buffer, offset: number) {
      return offset
        ? 0
        : buffer.write(
            "header\n" +
              `0: ${local} remote 0A queue timer retry 900 0 888\n` +
              (state.duplicate
                ? `1: ${local} remote 0A queue timer retry 900 0 999\n`
                : "") +
              (transport.peer > 49000
                ? `2: ${local} ${address}:${transport.peer.toString(16).toUpperCase()} 01 queue timer retry 900 0 789\n`
                : ""),
          );
    },
  };
  return { state, proc };
}

export function reloadFixture(
  tls: ReturnType<typeof ingressTlsFixture>,
  automatic = false,
  fault = "",
) {
  const review = automatic ? lan : custom;
  const transport = servingTransport(fault, automatic);
  const { io, files, slots, properties } = online(review);
  if (automatic) {
    const validated = validateServerIngressReview(lan);
    files.set(
      client,
      JSON.stringify(
        lanConfiguration(validated as Parameters<typeof lanConfiguration>[0]),
      ) + "\n",
    );
  } else {
    files.set(certificate, tls.certificate.toString());
    files.set(privateKey, tls.key.toString());
    files.set(config.path, old);
    files.set(record.path, previous);
  }
  properties.ControlPID = 0;
  properties.InvocationID = Array<number>(16).fill(7);
  const { state, proc } = workerFixture(transport, automatic);
  const request = vi.fn<(args: string[]) => string>(() => "");
  const source = {
    ...io,
    proc,
    identity: () => ({ uid: 900, gid: 901 }),
    interfaces: () => ({
      local: [{ address: review.listenAddress }, { address: "127.0.0.1" }],
    }),
    connect: transport.connect,
    tlsConnect: transport.tlsConnect,
    request(options: Parameters<typeof transport.request>[0]) {
      const call = transport.request(options);
      state.onRequest?.(transport.requests.length);
      return call;
    },
    manualOverride: () => state.override,
    journal: () => state.journal,
    now: () => state.now,
    pause: vi.fn((ms: number) => {
      state.now += ms;
      state.onWait?.();
    }),
    run(path: string, args: string[], { timeout }: { timeout: number }) {
      state.commands.push(timeout);
      if (path === "/usr/bin/systemctl") return request(args);
      if (
        args.at(-1) === "ExecReloadEx" &&
        ++state.reloadChecks === state.replaceCommandAt
      )
        properties.ExecReloadEx = execution("/bin/true");
      return io.run(path, args);
    },
  };
  const host = ingressReloadHost(source);
  async function published() {
    const before = historical(automatic);
    const management = matchingIngressRecord(review, before);
    files.set(config.path, before);
    files.set(record.path, management);
    const baseline = await host.inspect();
    const journal = {
      kind: "ingress-reload",
      format: 1,
      phase: "reloading",
      ingress: validateServerIngressReview(review),
      rendererGid: 901,
      tlsSha256: baseline.tlsSha256,
      previousGeneration: baseline.generationSha256,
      before: { nginx: before, ingressManagement: management },
      after: generateManagedIngressFiles(review),
    };
    state.journal = journal;
    files.set(config.path, journal.after.nginx);
    await host.inspect();
    return journal;
  }
  return {
    host,
    source,
    state,
    properties,
    files,
    slots,
    request,
    published,
    transport,
  };
}

export function handoff(f: Pick<ReturnType<typeof reloadFixture>, "state">) {
  const replacement = String(Number(f.state.worker) + 1);
  f.state.worker += " " + replacement;
  f.state.reads += 65536n;
  f.state.busy = true;
  f.state.onWait = () => {
    f.state.worker = replacement;
    f.state.busy = false;
    f.state.onWait = undefined;
  };
  return "";
}
