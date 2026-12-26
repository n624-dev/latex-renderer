import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RendererDatabase } from "@latex-renderer/database";
import { startWorkerHeartbeat } from "../apps/renderer-worker/src/heartbeat.js";
import {
  containerOomKills,
  createWorkerMetrics,
} from "../apps/renderer-worker/src/metrics.js";
import { admissionFreshMs } from "../deploy/scripts/host-resources.mjs";
import type { ContainerEngineState } from "../deploy/scripts/worker-health.mjs";
import { hostResourceWaitReasons } from "../packages/contracts/src/host-resource-wait.js";
import { SERVER_RUNTIME_LIMITS } from "../packages/server-setup-core/src/runtime-review.mjs";

const cleanups: (() => void)[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "worker-metrics-"));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  chmodSync(directory, 0o700);
  const databasePath = join(directory, "renderer.sqlite3");
  const database = new RendererDatabase(databasePath);
  cleanups.push(() => database.close());
  database.migrate();
  return {
    database,
    databasePath,
    directory,
    healthFile: join(directory, "state.json"),
    metricsFile: join(directory, "metrics.json"),
  };
}
const record = (path: string) =>
  JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;

describe("Worker counters", () => {
  it("adds up only the time in which host resources hold back the queue", () => {
    let now = 1_000;
    const metrics = createWorkerMetrics(() => now, 5_000);
    const waited = () => metrics.read().resourceWaitSeconds;
    metrics.waitEnded();
    expect(waited()).toBe(0);
    metrics.waitStarted();
    now += 1_500;
    // An open wait counts at once and is not counted twice later.
    expect(waited()).toBe(1.5);
    metrics.waitStarted();
    now += 500;
    metrics.waitEnded();
    now += 60_000;
    expect(waited()).toBe(2);
    expect(metrics.read().startTimeSeconds).toBe(5);
    expect(createWorkerMetrics(() => now).read().resourceWaitSeconds).toBe(0);
  });

  it("keeps cumulative buckets for the five fixed results", () => {
    const metrics = createWorkerMetrics(() => 0);
    metrics.jobFinished("succeeded", 5_000);
    metrics.jobFinished("succeeded", 45_000);
    metrics.jobFinished("timeout", 3_600_000);
    // Not final, or not a result of a render.
    for (const status of [undefined, "running", "queued", "expired"])
      metrics.jobFinished(status, 1_000);
    const { jobDurationBounds, jobDurations } = metrics.read();
    expect(jobDurationBounds).toEqual([5, 15, 30, 60, 120, 300, 600, 1800]);
    expect(Object.keys(jobDurations)).toEqual([
      "succeeded",
      "failed",
      "timeout",
      "canceled",
      "rejected",
    ]);
    expect(jobDurations.succeeded).toEqual({
      buckets: [1, 1, 1, 2, 2, 2, 2, 2],
      sum: 50,
      count: 2,
    });
    expect(jobDurations.timeout).toEqual({
      buckets: [0, 0, 0, 0, 0, 0, 0, 0],
      sum: 3600,
      count: 1,
    });
    expect(jobDurations.failed).toMatchObject({ sum: 0, count: 0 });
  });

  it("counts OOM only from the kernel's own number", () => {
    const metrics = createWorkerMetrics(() => 0);
    expect(metrics.read()).not.toHaveProperty("oomContainers");
    metrics.containerFinished(0);
    expect(metrics.read()).toHaveProperty("oomContainers", 0);
    metrics.containerFinished(3);
    metrics.containerFinished(1);
    expect(metrics.read()).toHaveProperty("oomContainers", 2);

    expect(containerOomKills(undefined, undefined)).toBeUndefined();
    expect(
      containerOomKills(
        { oomKills: null } as never,
        {
          runtimeBoundarySamples: { runtime_end: { oomKills: null } },
        } as never,
      ),
    ).toBeUndefined();
    expect(
      containerOomKills(
        { oomKills: 0 } as never,
        {
          runtimeBoundarySamples: { runtime_end: { oomKills: 2 } },
        } as never,
      ),
    ).toBe(2);
  });
});

describe.skipIf(process.platform === "win32")("Worker heartbeat files", () => {
  it("writes counters only when the metrics output is enabled", () => {
    const { database, healthFile, metricsFile } = fixture();
    const current: { engine?: ContainerEngineState } = {};
    const plain = startWorkerHeartbeat(
      database,
      "worker_test",
      healthFile,
      undefined,
      () => current.engine,
    );
    cleanups.push(plain);
    expect(record(healthFile)).not.toHaveProperty("engine");
    expect(() => statSync(metricsFile)).toThrow("ENOENT");
    const engine = {
      state: "ready" as const,
      checkedAt: "2026-11-27T00:00:00.000Z",
    };
    current.engine = engine;
    plain.refresh?.();
    expect(record(healthFile)).toMatchObject({ engine });

    const metrics = createWorkerMetrics(() => 0);
    const enabled = startWorkerHeartbeat(
      database,
      "worker_test",
      healthFile,
      undefined,
      undefined,
      () => metrics.read(),
    );
    expect(record(metricsFile)).toMatchObject({
      pid: process.pid,
      stopping: false,
      resourceWaitSeconds: 0,
    });
    expect(statSync(metricsFile).mode & 0o777).toBe(0o640);
    expect(statSync(metricsFile).size).toBeLessThan(4096);
    enabled();
    expect(record(metricsFile)).toMatchObject({ stopping: true });
  });

  it("keeps the health record current when the counters cannot be written", () => {
    const { database, healthFile } = fixture();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const heartbeat = startWorkerHeartbeat(
      database,
      "worker_test",
      healthFile,
      undefined,
      undefined,
      () => {
        throw new Error("unavailable");
      },
    );
    cleanups.push(heartbeat);
    rmSync(healthFile);
    heartbeat.refresh?.();
    expect(record(healthFile)).toMatchObject({
      pid: process.pid,
      stopping: false,
    });
    // One line for a lasting failure.
    expect(error.mock.calls).toEqual([
      [JSON.stringify({ event: "renderer_worker.metrics_failed" })],
    ]);
  });
});

describe.skipIf(process.platform !== "linux")(
  "passive responder contract",
  () => {
    const python = (script: string, args: string[] = []) =>
      execFileSync(
        "python3",
        [
          "-I",
          "-B",
          "-c",
          `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("health", "deploy/scripts/passive-health.py")
health = importlib.util.module_from_spec(spec); spec.loader.exec_module(health)
${script}`,
          ...args,
        ],
        { encoding: "utf8", timeout: 15_000 },
      );

    it("reads the counters and the measurement that the Worker stores", () => {
      const { database, databasePath, healthFile, metricsFile } = fixture();
      const metrics = createWorkerMetrics(() => 0, 1_700_000_000_000);
      metrics.containerFinished(1);
      metrics.jobFinished("failed", 20_000);
      cleanups.push(
        startWorkerHeartbeat(
          database,
          "worker_test",
          healthFile,
          undefined,
          undefined,
          () => metrics.read(),
        ),
      );
      const text = python(
        "print(health.metrics(sys.argv[1], lambda: health.read_worker_health(sys.argv[2])), end='')",
        [databasePath, metricsFile],
      );
      expect(text.split("\n")).toEqual(
        expect.arrayContaining([
          'renderer_metrics_source_current{source="worker"} 1',
          "renderer_worker_start_time_seconds 1700000000",
          "renderer_oom_total 1",
          'renderer_job_duration_seconds_bucket{result="failed",le="15"} 0',
          'renderer_job_duration_seconds_bucket{result="failed",le="30"} 1',
          'renderer_job_duration_seconds_count{result="failed"} 1',
        ]),
      );
      // A damaged file only removes its own values.
      writeFileSync(metricsFile, "{");
      expect(
        python(
          "print(health.metrics(sys.argv[1], lambda: health.read_worker_health(sys.argv[2])), end='')",
          [databasePath, metricsFile],
        ),
      ).toContain('source="worker"} 0');
    });

    it("uses the same reasons, age limit and default limits as the services", () => {
      const reasons = JSON.parse(
        python("print(json.dumps(health.RESOURCE_REASONS))"),
      ) as string[];
      expect([...reasons].sort()).toEqual([...hostResourceWaitReasons].sort());
      const source = readFileSync("deploy/scripts/passive-health.py", "utf8");
      expect(source).toContain(`<= ${admissionFreshMs / 1000}:`);
      const [queueName, queueLimit] = SERVER_RUNTIME_LIMITS.maxQueueLength;
      expect(source).toContain(`"${queueName}", "${queueLimit}"`);
      const [storageName, storageMinimum] =
        SERVER_RUNTIME_LIMITS.minFreeStorageBytes;
      expect(source).toContain(
        `"${storageName}", str(${Number(storageMinimum) / 1024 ** 3} * 1024 ** 3)`,
      );
    });
  },
);
