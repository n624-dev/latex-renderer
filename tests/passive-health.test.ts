import {
  chmodSync,
  existsSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  linkSync,
} from "node:fs";
import { ChildProcess, execFile, execFileSync } from "node:child_process";
import http, {
  type ClientRequest,
  type IncomingMessage,
  type RequestOptions,
} from "node:http";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import {
  readHealthComponents,
  readPassiveWorkerHealth,
  readWorkerHealth,
  type WorkerHealth,
  writeWorkerHealth,
} from "../deploy/scripts/worker-health.mjs";
import { readHttpServicesSnapshot } from "../deploy/scripts/http-services.mjs";
import { createStatusProbe } from "../apps/admin-web/src/status-probe.js";
import type { ClientDistribution } from "../apps/admin-web/src/client-distribution.js";

const { requestPassiveHealth } = vi.hoisted(() => ({
  requestPassiveHealth:
    vi.fn<
      (
        options: RequestOptions,
        callback: (response: IncomingMessage) => void,
      ) => ClientRequest
    >(),
}));
vi.mock("node:http", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:http")>()),
  request: requestPassiveHealth,
}));
vi.mock(import("node:child_process"), { spy: true });

// Answers the next asynchronous unit query with fixed systemctl output.
function answerUnitQuery(output: string) {
  vi.mocked(execFile).mockImplementationOnce((...args: unknown[]) => {
    const done = args.at(-1) as (
      error: Error | null,
      stdout: string,
      stderr: string,
    ) => void;
    queueMicrotask(() => done(null, output, ""));
    return new ChildProcess();
  });
}

it.skipIf(process.platform === "win32")(
  "keeps passive worker health bounded, fresh and bound to the running PID",
  () => {
    const directory = mkdtempSync(join(tmpdir(), "worker-health-")),
      path = join(directory, "state.json"),
      databasePath = join(directory, "state.sqlite3");
    const db = new DatabaseSync(databasePath);
    const now = Date.now();
    const run =
      (pid = process.pid, active = "active") =>
      () => `Id=latex-renderer-worker.service
LoadState=loaded
ActiveState=${active}
MainPID=${pid}
Result=success

Id=latex-renderer-worker.socket
ActiveState=active
SubState=listening`;
    const options = { path, now, databasePath, run: run() };
    const write = (mode = "running", stopping = false, at = now) =>
      writeWorkerHealth(path, {
        at: new Date(at).toISOString(),
        mode,
        stopping,
      });
    try {
      db.exec("CREATE TABLE system_settings(key TEXT, value_json TEXT)");
      write();
      expect(readWorkerHealth(options).operational).toBe(true);
      expect(
        readWorkerHealth({ ...options, now: now + 31_000 }).operational,
      ).toBe(false);
      expect(
        readWorkerHealth({
          ...options,
          run: run(999999),
        }).operational,
      ).toBe(false);
      expect(
        readWorkerHealth({
          ...options,
          run: run(process.pid, "activating"),
        }).operational,
      ).toBe(false);
      write("paused");
      expect(readWorkerHealth(options).operational).toBe(true);
      write("running", true);
      expect(readWorkerHealth(options).operational).toBe(false);
      write();
      linkSync(path, join(directory, "second-link"));
      expect(readWorkerHealth(options).operational).toBe(false);
      rmSync(join(directory, "second-link"));
      const alias = join(directory, "alias.json");
      symlinkSync(path, alias);
      expect(readWorkerHealth({ ...options, path: alias }).operational).toBe(
        false,
      );
      chmodSync(directory, 0o770);
      expect(readWorkerHealth(options).operational).toBe(false);
    } finally {
      db.close();
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

it.skipIf(process.platform === "win32").each([
  { workerReason: "activation_wait", reason: "activation_wait" },
  { workerReason: "service_failed", reason: "service_failed" },
  { workerReason: "output_unavailable", reason: "output_unavailable" },
  { workerReason: undefined },
  { workerReason: "unknown" },
  { localFailed: true, workerReason: undefined, reason: "service_failed" },
  {
    localFailed: true,
    workerReason: "activation_wait",
    reason: "activation_wait",
  },
  { localFailed: true, worker: "idle", workerReason: undefined },
])(
  "reads passive Worker health ($worker, $workerReason, local failure: $localFailed)",
  async ({ localFailed, worker = "unavailable", workerReason, reason }) => {
    const directory = mkdtempSync(join(tmpdir(), "passive-health-"));
    const socketPath = join(directory, "status.sock");
    const operational = worker === "idle";
    const server = http.createServer((_request, response) => {
      response.writeHead(operational ? 200 : 503);
      response.end(
        JSON.stringify({
          rendering: operational,
          worker,
          workerReason,
        }),
      );
    });
    vi.mocked(execFileSync).mockClear();
    answerUnitQuery(
      localFailed
        ? `Id=latex-renderer-worker.service
LoadState=loaded
ActiveState=failed
Result=exit-code

Id=latex-renderer-worker.socket`
        : "",
    );
    requestPassiveHealth.mockImplementationOnce((options, callback) =>
      http.request({ ...options, socketPath }, callback),
    );
    try {
      await new Promise<void>((resolve) => server.listen(socketPath, resolve));
      expect(await readPassiveWorkerHealth()).toEqual({
        operational,
        state: worker,
        ...(reason && { reason }),
      });
      // The unit query runs as an asynchronous child process.
      expect(execFileSync).not.toHaveBeenCalled();
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

it.skipIf(process.platform === "win32").each([
  {
    status: 200,
    body: {
      checkedAt: "2026-11-27T00:00:00.000Z",
      api: { state: "running" },
      authentication: { state: "running" },
      worker: { state: "idle" },
      docker: { state: "idle" },
      jobIntake: { state: "accepting" },
      renderStart: { state: "ready" },
      metrics: { enabled: false },
    },
  },
  // Another release may leave out a part that this one shows.
  {
    status: 200,
    body: { checkedAt: "2026-11-27T00:00:00.000Z", worker: { state: "idle" } },
    missing: true,
  },
  { status: 200, body: {}, missing: true },
  // A responder from an earlier release does not know the path.
  { status: 404, body: { error: "NOT_FOUND" }, missing: true },
])(
  "reads the separate states or reports them as missing ($status)",
  async ({ status, body, missing }) => {
    const directory = mkdtempSync(join(tmpdir(), "passive-health-"));
    const socketPath = join(directory, "status.sock");
    const paths: (string | undefined)[] = [];
    const server = http.createServer((request, response) => {
      paths.push(request.url);
      response.writeHead(status);
      response.end(JSON.stringify(body));
    });
    requestPassiveHealth.mockImplementationOnce((options, callback) =>
      http.request({ ...options, socketPath }, callback),
    );
    try {
      await new Promise<void>((resolve) => server.listen(socketPath, resolve));
      expect(await readHealthComponents()).toEqual(missing ? null : body);
      expect(paths).toEqual(["/health/components"]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(directory, { recursive: true, force: true });
    }
    requestPassiveHealth.mockImplementationOnce((options, callback) =>
      http.request({ ...options, socketPath }, callback),
    );
    expect(await readHealthComponents()).toBeNull();
  },
);

it
  .skipIf(process.platform === "win32")
  .each([
    { reply: "larger than the size limit" },
    { reply: "cut short" },
  ] as const)(
  "falls back to local Worker health when the passive reply is $reply",
  async ({ reply }) => {
    const directory = mkdtempSync(join(tmpdir(), "passive-health-"));
    const socketPath = join(directory, "status.sock");
    const server = http.createServer((_request, response) => {
      response.writeHead(200);
      if (reply === "cut short") {
        response.write('{"rendering":');
        setImmediate(() => response.socket?.destroy());
      } else response.end(JSON.stringify({ padding: "x".repeat(70_000) }));
    });
    answerUnitQuery("");
    requestPassiveHealth.mockImplementationOnce((options, callback) =>
      http.request({ ...options, socketPath }, callback),
    );
    try {
      await new Promise<void>((resolve) => server.listen(socketPath, resolve));
      expect(await readPassiveWorkerHealth()).toEqual({
        operational: false,
        state: "unavailable",
      });
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(directory, { recursive: true, force: true });
    }
  },
  5_000,
);

it.skipIf(process.platform === "win32")(
  "falls back to local Worker health when the passive reply is not complete within four seconds",
  async () => {
    const directory = mkdtempSync(join(tmpdir(), "passive-health-"));
    const socketPath = join(directory, "status.sock");
    let drip: ReturnType<typeof setInterval> | undefined;
    let started = () => {};
    const dripping = new Promise<void>((resolve) => {
      started = resolve;
    });
    const server = http.createServer((_request, response) => {
      response.writeHead(200);
      // Each byte arrives well inside the idle timeout.
      drip = setInterval(() => response.write(" "), 20);
      started();
    });
    answerUnitQuery("");
    requestPassiveHealth.mockImplementationOnce((options, callback) =>
      http.request({ ...options, socketPath }, callback),
    );
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await new Promise<void>((resolve) => server.listen(socketPath, resolve));
      let settled = false;
      const health = readPassiveWorkerHealth().then((value) => {
        settled = true;
        return value;
      });
      await dripping;
      await vi.advanceTimersByTimeAsync(3_999);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await health).toEqual({
        operational: false,
        state: "unavailable",
      });
    } finally {
      vi.useRealTimers();
      clearInterval(drip);
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(directory, { recursive: true, force: true });
    }
  },
  5_000,
);

it.skipIf(process.platform !== "linux" || !existsSync("/run/systemd/system"))(
  "reads the HTTP service snapshot with an asynchronous unit query",
  async () => {
    const names = [
      "api",
      "web",
      "admin-web",
      "admin-api",
      "internal-api",
      "remote-mcp",
      "standalone-gateway",
    ];
    vi.mocked(execFileSync).mockClear();
    answerUnitQuery(
      names
        .flatMap((name) => [
          `Id=latex-renderer-${name}.service\nLoadState=loaded\nActiveState=inactive\nResult=success`,
          `Id=latex-renderer-${name}.socket\nLoadState=loaded\nActiveState=active\nSubState=listening`,
        ])
        .join("\n\n"),
    );
    const snapshot = await readHttpServicesSnapshot();
    expect(snapshot.managed).toBe(true);
    expect(snapshot.services.map((entry) => entry.state)).toEqual(
      Array.from({ length: 5 }, () => "idle"),
    );
    expect(execFileSync).not.toHaveBeenCalled();
  },
);

const workerStates: WorkerHealth[] = [
  { operational: true, state: "running" },
  { operational: false, state: "unavailable" },
  { operational: false, state: "unavailable", reason: "activation_wait" },
  { operational: false, state: "unavailable", reason: "service_failed" },
];

it.each(workerStates)("probes $state ($reason) passively", async (worker) => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const distribution = {
    archive: new Uint8Array([1]),
    manifest: new Uint8Array([1]),
    installer: new Uint8Array([1]),
  } as ClientDistribution;
  try {
    const probe = createStatusProbe(
      {
        port: 3101,
        publicOrigin: "https://latex.example.com",
        clientDistRoot: "/unused",
        renderingHealthUrl: "http://127.0.0.1:3102/health/rendering",
        statusProbeTimeoutMs: 100,
      },
      distribution,
      {
        services: () => ({
          managed: true,
          services: ["api", "admin-api"].map((name) => ({
            service: `latex-renderer-${name}.service`,
            state: "idle",
            operational: true,
            managed: true,
            active: true,
          })),
        }),
        worker: () => worker,
      },
    );
    const snapshot = await probe();
    expect(snapshot).toMatchObject({
      api: true,
      apiIdle: true,
      rendering: worker.operational,
    });
    expect(snapshot.workerReason).toBe(worker.reason);
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});
