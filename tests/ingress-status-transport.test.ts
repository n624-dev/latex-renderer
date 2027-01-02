import { EventEmitter } from "node:events";
import { request } from "node:http";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  ingressStatusRelay,
  observeHelper,
} from "../deploy/scripts/privileged-process-output.mjs";
import { UpdateManagerClient } from "../apps/admin-api/src/services/update-manager.js";
import { runUpdateRefresh } from "../deploy/scripts/run-update-refresh.mjs";
import { readHttpsManagement } from "../apps/admin-api/src/services/https-management.js";
import { unavailableHttps } from "../packages/server-setup-core/src/https-management.mjs";

vi.mock("node:http", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:http")>()),
  request: vi.fn(),
}));
const now = 1_800_000_000_000;
const generation = "e".repeat(64);
const nonce = "c".repeat(32);
const target = "/v1/ingress-status?nonce=" + nonce;
const input = { method: "GET", url: target, headers: {} };
const status = {
  policy: "managed",
  eligibility: "host-unproven",
  recovery: "none",
};
const report = { version: 1, nonce, generation, checkedAt: now, status };
const bytes = JSON.stringify(report);
const ready = () => Promise.resolve(true);
const idle = () => false;

beforeEach(() => {
  vi.useFakeTimers({ now });
});
afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
});

it("admits only one canonical GET, without a body, extensions or caller-selected options", async () => {
  const invoke = vi.fn(() => Promise.resolve(bytes));
  const read = ingressStatusRelay(idle, ready, invoke);
  for (const url of [
    target + "&path=/etc",
    target + "&nonce=" + nonce,
    target + "#",
    target + "a",
    target.toUpperCase(),
    target.slice(0, -1),
    target.replace("nonce", "command"),
    target.replace("c", "%63"),
    "/v1/ingress-status",
    "/v1/ingress-status/",
    "/v1/ingress-status?nonce=" + "G".repeat(32),
  ])
    expect(await read({ ...input, url })).toBeNull();
  for (const method of ["HEAD", "POST", "PATCH", "DELETE", "PUT"])
    expect(await read({ ...input, method })).toBeNull();
  for (const name of ["transfer-encoding", "content-length"])
    expect(await read({ ...input, headers: { [name]: "1" } })).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
  expect(await read(input)).toBe(bytes);
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    { verb: "ingress-status", nonce },
    expect.any(AbortSignal),
  );
  expect(await read(input)).toBeNull();
  await vi.advanceTimersByTimeAsync(9999);
  expect(await read(input)).toBeNull();
  await vi.advanceTimersByTimeAsync(1);
  expect(await read(input)).toBeNull(); // The preceding sample has expired.
  expect(invoke).toHaveBeenCalledTimes(2);
});

it("skips active updates, older guards and races without queueing work", async () => {
  const invoke = vi.fn(() => Promise.resolve(bytes));
  const compatible = vi.fn(ready);
  expect(
    await ingressStatusRelay(() => true, compatible, invoke)(input),
  ).toBeNull();
  expect(compatible).not.toHaveBeenCalled();
  expect(
    await ingressStatusRelay(idle, () => Promise.resolve(false), invoke)(input),
  ).toBeNull();
  let busy = false;
  expect(
    await ingressStatusRelay(
      () => busy,
      () => {
        busy = true;
        return Promise.resolve(true);
      },
      invoke,
    )(input),
  ).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
  busy = false;
  expect(
    await ingressStatusRelay(
      () => busy,
      ready,
      () => {
        busy = true;
        return Promise.resolve(bytes);
      },
    )(input),
  ).toBeNull();
});

it("cancels the observation deadline, with no retry, queue or stale cache", async () => {
  const aborted = vi.fn();
  const read = ingressStatusRelay(idle, ready, (_, signal) => {
    signal.addEventListener("abort", aborted);
    return new Promise(() => {});
  });
  const pending = read(input);
  expect(await read(input)).toBeNull();
  await vi.advanceTimersByTimeAsync(900);
  expect(await pending).toBeNull();
  expect(aborted).toHaveBeenCalledOnce();
});

it("withholds diagnostics and noncanonical or unsupported helper replies from the socket", async () => {
  for (const raw of [
    null,
    "",
    "/private",
    "x".repeat(513),
    bytes + "\n",
    bytes.replace('{"version"', '{"version":2,"version"'),
    ...[
      { nonce: "a".repeat(32) },
      { generation: "old" },
      { checkedAt: now - 1 },
      { checkedAt: now + 1 },
      { path: "private" },
      { status: { ...status, eligibility: "eligible" } },
      { status: { ...status, policy: ["managed"] } },
      { status: { ...status, recovery: "setup-pending" } },
      { status: unavailableHttps },
      { status: { ...status, secret: "private" } },
    ].map((change) => JSON.stringify({ ...report, ...change })),
  ])
    expect(
      await ingressStatusRelay(idle, ready, () => Promise.resolve(raw))(input),
    ).toBeNull();
  for (const fault of [
    "none",
    "stderr",
    "trailing",
    "error",
    "timeout",
    "exit",
  ]) {
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
    });
    const controller = new AbortController();
    const result = observeHelper(child, controller.signal);
    child.stdout.write(bytes.slice(0, 20));
    child.stdout.write(bytes.slice(20));
    if (fault === "stderr") child.stderr.write("private");
    if (fault === "trailing") child.stdout.write("x".repeat(512));
    if (fault === "error") child.emit("error", new Error("private"));
    if (fault === "timeout") controller.abort();
    child.emit("close", fault === "exit" ? 1 : 0);
    expect(await result).toBe(fault === "none" ? bytes : null);
  }
});

it("allows the full host lock wait only for requests that can start an update", async () => {
  const socketPath = "/run/latex-renderer/update-manager.sock";
  const token = "x".repeat(32);
  const client = new UpdateManagerClient(socketPath, token);
  const stop = new Error("stop before connecting");
  for (const [invoke, timeout] of [
    [() => client.apply(), 90_000],
    [() => client.rollback(), 90_000],
    [() => client.refresh(), 90_000],
    [() => client.check(), 30_000],
    [() => client.policy("notify"), 30_000],
    [() => client.state(), 30_000],
    [() => client.operation("updop_fixture"), 30_000],
  ] as const) {
    vi.mocked(request).mockImplementationOnce(() => {
      throw stop;
    });
    await expect(invoke()).rejects.toBe(stop);
    expect(vi.mocked(request).mock.calls.at(-1)?.[0]).toMatchObject({
      timeout,
    });
  }
  const deadline = vi.spyOn(AbortSignal, "timeout");
  try {
    vi.mocked(request).mockImplementationOnce(() => {
      throw stop;
    });
    await expect(
      runUpdateRefresh({
        socketPath,
        token,
        maximumWaitMs: 10_000,
        pollMs: 10,
      }),
    ).rejects.toBe(stop);
    expect(vi.mocked(request).mock.calls.at(-1)?.[0]).toMatchObject({
      path: "/v1/refresh",
      timeout: 90_000,
    });
    expect(deadline).toHaveBeenCalledWith(90_000);
  } finally {
    deadline.mockRestore();
  }
});

it("uses only the authenticated update socket and bounds raw bytes before parsing", async () => {
  const socketPath = "/run/latex-renderer/update-manager.sock";
  const token = "x".repeat(32);
  const client = new UpdateManagerClient(socketPath, token);
  const sent = new Set<string>();
  for (const fault of [
    "none",
    "old",
    "partial",
    "overflow",
    "wrong-generation",
    "replay",
    "timeout",
  ]) {
    const response = Object.assign(new PassThrough(), {
      statusCode: fault === "old" ? 404 : 200,
      complete: fault !== "partial",
    });
    const call = Object.assign(new EventEmitter(), {
      end: vi.fn(),
      destroy: vi.fn(),
    });
    vi.mocked(request).mockReturnValueOnce(
      call as unknown as ReturnType<typeof request>,
    );
    const result = readHttpsManagement({
      generation: () => Promise.resolve(generation),
      read: (value, signal) => client.ingressStatus(value, signal),
    });
    await Promise.resolve();
    const options = vi.mocked(request).mock.calls.at(-1)?.[0] as unknown as {
      path: string;
      signal: AbortSignal;
    };
    expect(options).toMatchObject({
      socketPath,
      method: "GET",
      headers: { Authorization: "Bearer " + token },
      timeout: 1000,
    });
    expect(options.path).toMatch(/^\/v1\/ingress-status\?nonce=[a-f0-9]{32}$/);
    const value = options.path.slice(-32);
    expect(sent.has(value)).toBe(false);
    sent.add(value);
    call.emit("response", response);
    if (fault === "timeout") {
      await vi.advanceTimersByTimeAsync(1000);
      expect(options.signal.aborted).toBe(true);
    } else {
      const raw = JSON.stringify({
        ...report,
        nonce: fault === "replay" ? nonce : value,
        generation: fault === "wrong-generation" ? "f".repeat(64) : generation,
      });
      response.write(raw);
      if (fault === "overflow") {
        response.write("x".repeat(512));
        expect(response.destroyed).toBe(true);
      }
      response.end();
    }
    expect(await result).toEqual(fault === "none" ? status : unavailableHttps);
  }
});
