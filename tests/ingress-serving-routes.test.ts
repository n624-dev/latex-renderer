import { endianness } from "node:os";
import { expect, it, vi } from "vitest";
import { verifyServingRoutes } from "../deploy/scripts/ingress-serving-routes.mjs";
import { custom, lan } from "./fixtures/online-ingress.js";
import { servingTransport } from "./fixtures/serving-transport.js";

const generationSha256 = "a".repeat(64);
const ip = endianness() === "LE" ? "0100007F" : "7F000001";

function fixture(fault = "", automatic = false) {
  const port = automatic ? 3180 : 8443;
  const review = automatic ? lan : custom;
  const transport = servingTransport(fault, automatic);
  const { requests, sockets } = transport;
  const timeout = new AbortController();
  let waits = 0,
    ready = false;
  const io = {
    routeWorker() {
      if (fault === "timeout" || (fault === "overlap" && !waits)) return null;
      return {
        uid: 901,
        worker: 123,
        generationSha256:
          fault === "change" && requests.length
            ? "b".repeat(64)
            : generationSha256,
      };
    },
    pause() {
      ready = true;
      if (++waits > 8) timeout.abort();
      return Promise.resolve();
    },
    interfaces: () =>
      fault === "unassigned" ? {} : { lo: [{ address: "127.0.0.1" }] },
    proc: {
      openSync: () => 1,
      closeSync: vi.fn(),
      readSync(_fd: number, buffer: Buffer, offset: number) {
        if (offset || !ready) return 0;
        const endpoint = (p: number) =>
          ip + ":" + p.toString(16).toUpperCase().padStart(4, "0");
        const { peer } = transport;
        const source = endpoint(fault === "tuple" ? peer + 1 : peer);
        const state = fault === "listener" ? "0A" : "01";
        return buffer.write(
          `header\n0: ${endpoint(port)} ${source} ${state} queue timer retry 901 0 789\n`,
        );
      },
      readdirSync: (path: string) => (path === "/proc/123/fd" ? ["3"] : []),
      readlinkSync: () =>
        fault === "owner" || (fault === "proof owner" && requests.length === 2)
          ? "socket:[123]"
          : "socket:[789]",
    },
    connect: vi.fn(() => {
      ready = false;
      return transport.connect();
    }),
    tlsConnect: transport.tlsConnect,
    request: transport.request,
  };
  const run = (version = "1.13.0") =>
    verifyServingRoutes(review, version, io, timeout.signal);
  return { io, requests, sockets, run };
}

it.each([
  ["1.7.2", "projects"],
  ["1.8.0", "environment"],
  ["1.10.1", "environment"],
  ["1.11.0-rc.2", "fonts"],
  ["1.13.0", "fonts"],
])(
  "waits for drain and accept on each fresh %s route",
  async (version, route) => {
    const { io, run, requests, sockets } = fixture("overlap");
    await expect(run(version)).resolves.toEqual({
      generationSha256,
      routesVerified: true,
      ...(version === "1.13.0" ? { templateVerified: true } : {}),
    });
    expect(requests.map((r) => r.path)).toEqual([
      "/api/v1/health",
      "/api/v1/" + route,
      "/api/v1/health",
      "/mcp/relay/local-operation",
    ]);
    expect(io.connect).toHaveBeenCalledTimes(4);
    expect(io.tlsConnect).toHaveBeenCalledTimes(4);
    for (let i = 0; i < 4; i++) {
      expect(io.tlsConnect).toHaveBeenNthCalledWith(
        i + 1,
        expect.objectContaining({
          host: "localhost",
          servername: "localhost",
          rejectUnauthorized: true,
          socket: sockets[2 * i],
        }),
      );
      expect(requests[i]?.headers.Authorization).toBeUndefined();
      const input = requests[i]?.headers["X-Latex-Renderer-Template"];
      if (i === 2 && version === "1.13.0") {
        expect(requests[i]?.headers.Host).toBe("wrong.invalid");
        expect(input).toMatch(/^[a-f0-9]{64}:[a-f0-9]{32}$/);
      } else expect(input).toBeUndefined();
    }
    for (const socket of sockets) expect(socket.destroy).toHaveBeenCalled();
  },
);

it("bounds even a stalled worker inspection with the common deadline", async () => {
  const timer = new AbortController();
  const deadline = vi
    .spyOn(AbortSignal, "timeout")
    .mockReturnValue(timer.signal);
  try {
    const { io } = fixture();
    const stages: string[] = [];
    const result = verifyServingRoutes(custom, "1.13.0", {
      ...io,
      routeStage: (name: string) => stages.push(name),
      routeWorker: () => new Promise<never>(() => {}),
    });
    expect(deadline).toHaveBeenCalledWith(12000);
    timer.abort();
    await expect(result).rejects.toThrow("interrupted");
    expect(stages.at(-1)).toBe("routes-deadline");
    expect(io.connect).not.toHaveBeenCalled();
  } finally {
    deadline.mockRestore();
  }
});

it("distinguishes cancellation during the first request from the route deadline", async () => {
  const { io, requests } = fixture();
  const signal = new AbortController();
  const stages: string[] = [];
  await expect(
    verifyServingRoutes(
      custom,
      "1.13.0",
      {
        ...io,
        routeStage: (name: string) => stages.push(name),
        request(options: Parameters<typeof io.request>[0]) {
          const call = io.request(options);
          call.end = () => signal.abort();
          return call;
        },
      },
      signal.signal,
    ),
  ).rejects.toThrow();
  expect(requests).toHaveLength(1);
  expect(stages.at(-1)).toBe("routes-cancelled");
});

it("uses only the private backend for automatic LAN", async () => {
  const { io, run, requests } = fixture("", true);
  await run();
  expect(io.tlsConnect).not.toHaveBeenCalled();
  expect(io.connect).toHaveBeenCalledTimes(4);
  expect(io.connect).toHaveBeenCalledWith(
    expect.objectContaining({
      host: "127.0.0.1",
      localAddress: "127.0.0.1",
      port: 3180,
    }),
  );
  for (const r of requests)
    expect(r.headers["X-Latex-Renderer-Lan-Peer"]).toBe(lan.listenAddress);
});

it.each(["proof TLS", "proof owner", "missing HSTS"])(
  "retains the wrong-Host checks on %s failure",
  async (fault) => {
    const { run, requests } = fixture(fault);
    await expect(run()).rejects.toThrow();
    expect(requests).toHaveLength(fault === "missing HSTS" ? 3 : 2);
  },
);

it.each(["timeout", "tuple", "owner", "listener", "unassigned", "tls"])(
  "sends no HTTP on %s failure",
  async (fault) => {
    const { run, requests, sockets, io } = fixture(fault);
    await expect(run()).rejects.toThrow();
    expect(requests).toHaveLength(0);
    if (fault !== "tls") expect(io.tlsConnect).not.toHaveBeenCalled();
    for (const socket of sockets) expect(socket.destroy).toHaveBeenCalled();
  },
);
it.each(["change", "health", "redirect", "stale", "fallback", "denial"])(
  "rejects %s evidence without retrying",
  async (fault) => {
    const { run, requests } = fixture(fault);
    await expect(run()).rejects.toThrow();
    expect(requests).toHaveLength(
      fault === "denial" ? 4 : ["stale", "fallback"].includes(fault) ? 2 : 1,
    );
  },
);
