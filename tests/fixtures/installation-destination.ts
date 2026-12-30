import { X509Certificate } from "node:crypto";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { vi } from "vitest";
import { workerFixture } from "./ingress-reload-host.js";
import { custom, unit } from "./online-ingress.js";
import { certificate, destinationFixture } from "./return-destination.js";
import { servingTransport } from "./serving-transport.js";

const group = "/system.slice/" + unit;
const leaf = new X509Certificate(certificate);
export const account = { uid: 900, gid: 901 };

export function installationTransport(
  origin: string,
  configPath: string,
  fault = "",
  config?: (nonce: string | undefined) => Promise<Response>,
) {
  const transport = servingTransport(fault, false, {
    ...custom,
    publicOrigin: origin,
  });
  const { state, proc } = workerFixture(transport);
  const { observer } = destinationFixture(fault);
  const controls = {
    members: "124\n123\n",
    group,
    binary: 12n,
    directory: 10n,
    onRequest: vi.fn<() => void>(),
  };
  const opened = vi.fn(proc.openSync);
  const destroy = vi.fn<() => void>();
  const wire = vi.fn<(path: string, method: string, body?: string) => void>();
  const io = {
    proc: {
      ...proc,
      openSync: opened,
      readFileSync(path: string) {
        if (path === "/sys/fs/cgroup" + group + "/cgroup.procs")
          return controls.members;
        if (path.endsWith("/cgroup")) return "0::" + controls.group + "\n";
        return proc
          .readFileSync(path)
          .replace("/etc/latex-renderer/ingress-nginx.conf", configPath);
      },
      readlinkSync(path: string) {
        if (fault === "descriptor" && path.endsWith("/fd/6"))
          throw new Error("Unavailable descriptor");
        return proc.readlinkSync(path);
      },
      lstatSync(path: string) {
        if (path === "/sys/fs/cgroup" + group)
          return {
            dev: 4n,
            ino: controls.directory,
            uid: 0n,
            mode: 0o755n,
            isDirectory: () => true,
          };
        return {
          ...state.file,
          nlink: 1n,
          isFile: () => true,
          ino:
            state.privateMount && path.startsWith("/proc/")
              ? 3n
              : state.file.ino,
        };
      },
      statSync(path: string) {
        return {
          ...state.file,
          ino: path === "/usr/sbin/nginx" ? 12n : controls.binary,
          uid: 0n,
          mode: 0o755n,
          isFile: () => true,
        };
      },
    },
    connect: vi.fn(
      (options: { host: string; port: number; localAddress: string }) => {
        const socket = transport.connect();
        if (fault === "peer") socket.remoteAddress = options.host + "1";
        return socket;
      },
    ),
    tlsConnect: vi.fn(
      (options: {
        host: string;
        servername: string;
        rejectUnauthorized: boolean;
      }) => {
        // A second lookup on this socket has no certificate. Each new
        // request still has to observe its own peer, including owner probes.
        const read = vi.fn((): X509Certificate | undefined => undefined);
        if (fault !== "later leaf" || transport.requests.length < 4)
          read.mockReturnValueOnce(leaf);
        return Object.assign(transport.tlsConnect(), {
          getPeerX509Certificate: read,
          servername: options.servername,
        });
      },
    ),
    interfaces: () =>
      fault === "interface" ? {} : { lo: [{ address: "127.0.0.1" }] },
    request(
      options: Parameters<typeof transport.request>[0] & {
        method: string;
        signal: AbortSignal;
      },
    ) {
      if (transport.requests.length < 4) return transport.request(options);
      const call = new EventEmitter();
      return Object.assign(call, {
        destroy,
        end(body?: string) {
          wire(options.path, options.method, body);
          controls.onRequest();
          if (fault === "hang") return;
          const result =
            options.path === "/auth/config" && config
              ? config(options.headers["X-Latex-Renderer-Hostname-Probe"])
              : observer.request(origin + options.path, {});
          void result
            .then(async (result) => {
              const headers: Record<string, string[]> = {};
              result.headers.forEach((value, name) => {
                headers[name] = [value];
              });
              const hsts = "strict-transport-security";
              const nginx = "max-age=63072000";
              const upstream = "max-age=15552000; includeSubDomains";
              headers[hsts] =
                options.path === "/health/rendering"
                  ? [nginx]
                  : [upstream, nginx];
              if (fault === "reversed HSTS") headers[hsts] = [nginx, upstream];
              if (fault === "extra HSTS")
                headers[hsts] = [upstream, nginx, nginx];
              if (fault === "changed HSTS")
                headers[hsts] = ["max-age=0", nginx];
              if (fault === "passive HSTS") headers[hsts] = [upstream, nginx];
              if (fault === "duplicate")
                headers["content-type"] = [
                  "application/json",
                  "application/json",
                ];
              if (fault === "encoding") headers["content-encoding"] = ["gzip"];
              if (fault === "session") headers["mcp-session-id"] = ["private"];
              const data =
                fault === "oversize"
                  ? Buffer.alloc(16385)
                  : fault === "utf8"
                    ? Buffer.from([0xff])
                    : Buffer.from(await result.arrayBuffer());
              call.emit(
                "response",
                Object.assign(Readable.from([data]), {
                  headersDistinct: headers,
                  statusCode: result.status,
                  rawTrailers: fault === "trailer" ? ["x-test", "1"] : [],
                  complete: fault !== "partial",
                }),
              );
            })
            .catch(() => call.emit("error", new Error("Fixture failed")));
        },
      });
    },
  };
  return {
    io,
    state,
    controls,
    wire,
    destroy,
    opened,
    sockets: transport.sockets,
    attest: observer.attest,
  };
}
