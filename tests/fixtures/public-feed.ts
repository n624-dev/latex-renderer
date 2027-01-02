import { EventEmitter } from "node:events";
import type { RequestOptions } from "node:https";
import { Readable } from "node:stream";
import { beforeEach, vi } from "vitest";

const request = vi.hoisted(() =>
  vi.fn<
    (
      options: RequestOptions,
      callback: (body: Readable) => void,
    ) => EventEmitter
  >(),
);
export { request };
export const bodies: (string | undefined)[] = [];
vi.mock("node:https", () => ({ request }));
vi.mock("node:dns/promises", () => ({
  lookup: () => Promise.resolve([{ address: "151.101.2.132", family: 4 }]),
}));
beforeEach(() => {
  request.mockReset();
  bodies.length = 0;
});

export function reply(
  statusCode: number,
  data: unknown,
  headers: Record<string, string> = {},
) {
  request.mockImplementationOnce((_, callback) =>
    Object.assign(new EventEmitter(), {
      end: (body?: string) => {
        bodies.push(body);
        callback(
          Object.assign(
            Readable.from([
              Buffer.isBuffer(data) ? data : Buffer.from(JSON.stringify(data)),
            ]),
            {
              headers: { "content-type": "application/json", ...headers },
              statusCode,
              complete: true,
            },
          ),
        );
      },
    }),
  );
}
