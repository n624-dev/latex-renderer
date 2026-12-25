import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  fetchWithIdleLimit,
} from "../apps/admin-web/src/browser/app/artifact-download.js";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
});

function transfer() {
  let body!: ReadableStreamDefaultController<Uint8Array>;
  const fetcher = (_url: RequestInfo | URL, init?: RequestInit) => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        body = controller;
      },
    });
    init?.signal?.addEventListener("abort", () =>
      body.error(init.signal?.reason),
    );
    return Promise.resolve(
      new Response(stream, { headers: { "Content-Type": "application/pdf" } }),
    );
  };
  return { fetcher, body: () => body };
}

it("completes a slow transfer while data keeps arriving", async () => {
  const { fetcher, body } = transfer();
  const response = await fetchWithIdleLimit(fetcher, "/result.pdf", {});
  const received = response.blob();
  // Observe a rejection immediately; the assertions below still await it.
  received.catch(() => undefined);
  for (let part = 1; part <= 4; part++) {
    await vi.advanceTimersByTimeAsync(10_000);
    body().enqueue(Uint8Array.of(part));
  }
  await vi.advanceTimersByTimeAsync(10_000);
  body().close();
  const blob = await received;
  expect(blob.type).toBe("application/pdf");
  expect(new Uint8Array(await blob.arrayBuffer())).toEqual(
    Uint8Array.of(1, 2, 3, 4),
  );
  expect(vi.getTimerCount()).toBe(0);
});

it("ends a transfer which stops sending data", async () => {
  const { fetcher, body } = transfer();
  const response = await fetchWithIdleLimit(fetcher, "/result.pdf", {});
  const received = expect(response.blob()).rejects.toMatchObject({
    name: "TimeoutError",
  });
  await vi.advanceTimersByTimeAsync(10_000);
  body().enqueue(Uint8Array.of(1));
  await vi.advanceTimersByTimeAsync(15_000);
  await received;
});

it("ends a request without a response", async () => {
  const request = expect(
    fetchWithIdleLimit(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(init.signal?.reason as Error),
          );
        }),
      "/result.pdf",
      {},
    ),
  ).rejects.toMatchObject({ name: "TimeoutError" });
  await vi.advanceTimersByTimeAsync(15_000);
  await request;
});
