import { EventEmitter } from "node:events";
import type { RequestOptions } from "node:https";
import { Readable } from "node:stream";
import { afterEach, beforeEach, expect, vi } from "vitest";

// Import before any provider code so source and package imports use the same
// DNS and HTTPS peers. All checks up to the network boundary stay active.
export const publicAddress = "104.18.32.47";
export const network = {
  address: publicAddress,
  peer: publicAddress,
  authorized: true,
};
export const lookup = vi.fn(() => {
  const { address } = network;
  return Promise.resolve([{ address, family: address.includes(":") ? 6 : 4 }]);
});
vi.mock("node:dns/promises", async (original) => ({
  ...(await original<typeof import("node:dns/promises")>()),
  lookup: () => lookup(),
}));
export interface Reply {
  body: Buffer;
  headers?: Record<string, string>;
  locations?: string[];
  status?: number;
  complete?: boolean;
  onRead?: () => void;
  chunks?: () => AsyncIterable<Buffer>;
}
export const replies: Reply[] = [];
const unexpectedRequests: string[] = [];
export const requests: RequestOptions[] = [];
export const sent: string[] = [];
vi.mock("node:https", async (original) => ({
  ...(await original<typeof import("node:https")>()),
  request(options: RequestOptions, receive: (response: Readable) => void) {
    requests.push(options);
    const req = Object.assign(new EventEmitter(), {
      destroy(error: Error) {
        req.emit("error", error);
        req.emit("close");
      },
      end() {
        sent.push(String(options.path));
        const reply = replies.shift();
        if (!reply) {
          unexpectedRequests.push(String(options.path));
          req.destroy(new Error("Unexpected font provider request"));
          return;
        }
        const response = Object.assign(
          Readable.from(
            (async function* () {
              reply.onRead?.();
              if (reply.chunks) yield* reply.chunks();
              else if (reply.body.length) yield reply.body;
            })(),
          ),
          {
            statusCode: reply.status ?? 200,
            headersDistinct: {
              location:
                reply.locations ??
                (reply.headers?.location
                  ? [reply.headers.location]
                  : undefined),
            },
            headers: reply.headers ?? {
              "content-length": String(reply.body.length),
            },
            complete: reply.complete ?? true,
            trailers: {},
          },
        );
        response.once("close", () => req.emit("close"));
        receive(response);
      },
    });
    queueMicrotask(() => {
      const socket = Object.assign(new EventEmitter(), {
        authorized: network.authorized,
        remoteAddress: network.peer,
      });
      req.emit("socket", socket);
      if (!network.authorized) socket.emit("secureConnect");
    });
    return req;
  },
}));

beforeEach(() => {
  network.peer = network.address = publicAddress;
  network.authorized = true;
  requests.length =
    sent.length =
    replies.length =
    unexpectedRequests.length =
      0;
  lookup.mockClear();
});
afterEach(() => {
  expect(unexpectedRequests).toEqual([]);
});
