import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { expect, vi } from "vitest";
import { generateManagedIngressFiles } from "../../packages/server-setup-core/src/ingress-management.mjs";
import { custom, lan } from "./online-ingress.js";

type Request = {
  path: string;
  headers: Record<string, string>;
  createConnection(): unknown;
};

type FixtureStream = EventEmitter & { destroy: () => void };
type FixtureSocket = FixtureStream & {
  localAddress: string;
  remoteAddress: string;
  remotePort: number;
  localPort: number;
  authorized: boolean;
};
type ServingTransport = {
  requests: Request[];
  sockets: FixtureSocket[];
  readonly peer: number;
  connect: () => FixtureSocket;
  tlsConnect: () => FixtureSocket;
  request: (options: Request) => FixtureStream & { end: () => void };
};

export function servingTransport(
  fault = "",
  automatic = false,
  review = automatic ? lan : custom,
): ServingTransport {
  const port = automatic ? 3180 : 8443;
  const loaded =
    fault === "other template"
      ? { ...custom, publicOrigin: "https://localhost:8444" }
      : review;
  const { nginx } = generateManagedIngressFiles(loaded);
  const requests: Request[] = [];
  const sockets: FixtureSocket[] = [];
  let peer = 49000;
  let previousNonce: string | undefined;
  function socket(event: string) {
    const stream = Object.assign(new EventEmitter(), {
      localAddress: "127.0.0.1",
      remoteAddress: "127.0.0.1",
      remotePort: port,
      localPort: peer,
      authorized:
        fault !== "tls" && !(fault === "proof TLS" && requests.length === 2),
      destroy: vi.fn(),
    });
    sockets.push(stream);
    queueMicrotask(() => stream.emit(event));
    return stream;
  }

  return {
    requests,
    sockets,
    get peer() {
      return peer;
    },
    connect: vi.fn(() => {
      peer++;
      return socket("connect");
    }),
    tlsConnect: vi.fn(() => socket("secureConnect")),
    request: (options) => {
      expect(options.createConnection()).toBe(sockets.at(-1));
      requests.push(options);
      const call = new EventEmitter();
      return Object.assign(call, {
        destroy: vi.fn(),
        end() {
          const id = options.headers["X-Request-Id"];
          const wrong = options.headers.Host === "wrong.invalid";
          const status = wrong
            ? 421
            : options.path.startsWith("/mcp/")
              ? 404
              : id
                ? 401
                : 200;
          const headers: Record<string, string[]> =
            status === 401 || status === 200
              ? { "content-type": ["application/json"] }
              : { "strict-transport-security": ["max-age=63072000"] };
          const proof = options.headers["X-Latex-Renderer-Template"];
          if (wrong && proof && fault !== "missing echo") {
            const marker = proof.slice(0, 64);
            const nonce = proof.slice(65);
            if (
              /^[0-9a-f]{64}:[0-9a-f]{32}$/.test(proof) &&
              nginx.includes("~^1:" + marker + ":")
            ) {
              const echo =
                fault === "replay" ? (previousNonce ?? nonce) : nonce;
              previousNonce = nonce;
              headers["x-latex-renderer-template"] =
                fault === "duplicate echo"
                  ? [echo, echo]
                  : [fault === "wrong echo" ? marker : echo];
            }
          }
          if (fault === "redirect")
            headers.location = ["https://other.invalid"];
          if (wrong && fault === "missing HSTS")
            delete headers["strict-transport-security"];
          if (id) {
            headers["x-request-id"] = [fault === "stale" ? "other" : id];
            headers["x-latex-renderer-standalone-gateway"] = [
              createHash("sha256")
                .update("GET " + options.path)
                .digest("hex"),
            ];
            if (fault === "fallback")
              headers["x-latex-renderer-gateway-forwarded"] = ["1"];
          }
          const body = id
            ? JSON.stringify({
                error: {
                  code: "UNAUTHORIZED",
                  message: "Bearer API key is required",
                  requestId: id,
                },
              })
            : status === 200
              ? fault === "health"
                ? "{}"
                : '{"status":"ok"}'
              : `<title>${status} denied</title>`;
          call.emit(
            "response",
            Object.assign(Readable.from([Buffer.from(body)]), {
              headersDistinct: headers,
              complete: true,
              rawTrailers: [],
              statusCode: fault === "denial" && status === 404 ? 200 : status,
            }),
          );
        },
      });
    },
  };
}
