import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createAdmissionPublisher,
  createWorkerResourceMonitor,
  effectivePsiLimits,
  resourceWaitMessage,
  storageNeeds,
} from "../apps/renderer-worker/src/admission.js";
import type { WorkerConfig } from "../apps/renderer-worker/src/config.js";
import {
  admissionStatus,
  createResourceMonitor,
  type AdmissionSnapshot,
  type HostResources,
} from "../deploy/scripts/host-resources.mjs";
import {
  hostResourceWaitReasons,
  parseHostResourceWait,
} from "../packages/contracts/src/host-resource-wait.js";
import { RendererDatabase } from "../packages/database/src/index.js";
import {
  parsePsiLimit,
  psiLimitEnvironment,
} from "../packages/server-setup-core/src/psi-limit.mjs";
import { hostResources } from "./helpers/host-resources.js";

const MIB = 1024 ** 2;
const databases: RendererDatabase[] = [];
beforeEach(() => vi.useFakeTimers({ now: Date.parse("2026-01-02T00:00:00Z") }));
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const database of databases.splice(0)) database.close();
});
function open() {
  const database = new RendererDatabase(":memory:");
  database.migrate();
  databases.push(database);
  return database;
}

describe("PSI limits", () => {
  it("accepts percentages with two decimals and an explicit off", () => {
    for (const [input, expected] of [
      ["10", 10],
      ["0.01", 0.01],
      ["12.50", 12.5],
      ["100", 100],
      ["off", "off"],
      [10, 10],
    ] as const)
      expect(parsePsiLimit(input), String(input)).toBe(expected);
    for (const input of [
      "",
      "0",
      "-1",
      "100.01",
      "1.234",
      "1e1",
      "OFF",
      "nan",
      "10%",
      0,
      101,
      NaN,
      null,
      true,
      undefined,
    ])
      expect(parsePsiLimit(input), String(input)).toBeUndefined();
  });

  it("keeps the previous limits when nothing is configured and rejects invalid values", () => {
    expect(psiLimitEnvironment({}, "memory")).toBe(10);
    expect(psiLimitEnvironment({}, "io")).toBe(50);
    expect(
      psiLimitEnvironment({ RENDERER_IO_PSI_LIMIT_PERCENT: "off" }, "io"),
    ).toBe("off");
    expect(() =>
      psiLimitEnvironment({ RENDERER_MEMORY_PSI_LIMIT_PERCENT: "0" }, "memory"),
    ).toThrow("RENDERER_MEMORY_PSI_LIMIT_PERCENT");
  });

  it("applies valid administrator overrides one by one", () => {
    const database = open();
    const configured = { memory: 20, io: "off" } as const;
    const save = (key: string, value: unknown) =>
      database.settings.upsert(key, value, "admin", new Date().toISOString());
    expect(effectivePsiLimits(database)).toEqual({ memory: 10, io: 50 });
    expect(effectivePsiLimits(database, configured)).toEqual(configured);
    save("renderer_memory_psi_limit_percent", "off");
    expect(effectivePsiLimits(database, configured)).toEqual({
      memory: "off",
      io: "off",
    });
    save("renderer_io_psi_limit_percent", 60);
    save("renderer_memory_psi_limit_percent", 500);
    expect(effectivePsiLimits(database, configured)).toEqual({
      memory: 20,
      io: 60,
    });
  });
});

describe("Worker admission", () => {
  it("stores only the reason as a language-neutral record", () => {
    for (const reason of hostResourceWaitReasons)
      for (const longWait of [false, true]) {
        const message = resourceWaitMessage(reason, longWait);
        expect(parseHostResourceWait(message)).toEqual({ reason, longWait });
        expect(message).not.toMatch(/[^\x20-\x7e]|\d/);
      }
    expect(resourceWaitMessage("ready", false)).toBe("");
  });

  it("never requires more free storage than the reserve for accepting a Job", () => {
    const config = {
      minFreeStorageBytes: 300 * MIB,
      maxExtractedBytes: 200 * MIB,
      maxOutputBytes: 100 * MIB,
      maxLogBytes: 5 * MIB,
      maxZipEntries: 1000,
      maxOutputFileCount: 90,
      maxOutputDirectoryCount: 10,
    } as WorkerConfig;
    expect(storageNeeds(config)).toEqual({
      render: {
        data: { bytes: 300 * MIB, inodes: 1200 },
        docker: { bytes: 64 * MIB, inodes: 256 },
      },
      auxiliary: {
        data: { bytes: 100 * MIB, inodes: 100 },
        docker: { bytes: 64 * MIB, inodes: 256 },
      },
    });
    expect(
      storageNeeds({ ...config, minFreeStorageBytes: 2048 * MIB }).render.data
        ?.bytes,
    ).toBe(405 * MIB);
    expect(
      storageNeeds({ ...config, minFreeStorageBytes: 1 }).render.docker?.bytes,
    ).toBe(1);
  });

  it("reads the learned container cgroup, both storage areas and changed limits", () => {
    const database = open();
    const read = vi.fn(() => hostResources(MIB, { memory: 15 }));
    const config = { storageRoot: "/data" } as WorkerConfig;
    const monitor = createWorkerResourceMonitor(database, config, read);
    monitor.sample(0);
    expect(read).toHaveBeenLastCalledWith({
      containerParent: undefined,
      storage: [{ role: "data", path: "/data", checkWritable: true }],
    });
    expect(monitor.assess({ memoryBytes: 1 }).state).toBe("memory_pressure");
    config.observeContainerCgroup?.("/sys/fs/cgroup/engine");
    config.dockerStorageRoot = "/docker";
    database.settings.upsert(
      "renderer_memory_psi_limit_percent",
      20,
      "admin",
      new Date().toISOString(),
    );
    monitor.sample(0);
    expect(read).toHaveBeenLastCalledWith({
      containerParent: "/sys/fs/cgroup/engine",
      storage: [
        { role: "data", path: "/data", checkWritable: true },
        { role: "docker", path: "/docker" },
      ],
    });
    expect(monitor.assess({ memoryBytes: 1 }).state).toBe("ready");
  });
});

describe("admission snapshot", () => {
  const settings = {
    startMemoryBytes: 512 * MIB,
    maximumMemoryBytes: 512 * MIB,
    maximumSwapBytes: 0,
    minFreeStorageBytes: 0,
  };
  function publisher(database = open()) {
    const diagnostic = vi.fn();
    const errors = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const upsert = vi.spyOn(database.settings, "upsert");
    let reading: HostResources;
    const monitor = createResourceMonitor({
      read: () => reading,
      limits: () => ({ memory: 10, io: 50 }),
      previous: database.settings.value<AdmissionSnapshot | null>(
        "worker_admission",
        null,
      ),
    });
    const publish = createAdmissionPublisher(database, settings, diagnostic);
    return {
      database,
      diagnostic,
      errors,
      upsert,
      publish(next: HostResources) {
        reading = next;
        monitor.sample(0);
        publish(monitor.assess({ memoryBytes: 512 * MIB }), 512 * MIB);
        return database.settings.value<AdmissionSnapshot | null>(
          "worker_admission",
          null,
        );
      },
    };
  }

  it("stores changes at once and refreshes an unchanged wait only every ten seconds", () => {
    const p = publisher();
    const started = new Date().toISOString();
    for (let second = 0; second < 60; second++) {
      // Changing values alone do not cause a write.
      p.publish(hostResources((100 + second) * MIB));
      vi.advanceTimersByTime(1000);
    }
    expect(p.upsert).toHaveBeenCalledTimes(6);
    expect(p.diagnostic).toHaveBeenCalledTimes(1);
    expect(p.publish(hostResources(200 * MIB, { memory: 40 }))).toMatchObject({
      state: "memory_low",
      reasons: ["memory_low", "memory_pressure"],
      blockedSince: started,
      availableBytes: 200 * MIB,
      requiredBytes: 512 * MIB,
      containerMemoryBytes: 512 * MIB,
      memoryPsi: { percent: 40, limit: 10 },
    });
    expect(p.diagnostic).toHaveBeenCalledTimes(2);
    expect(p.publish(hostResources(600 * MIB))).toMatchObject({
      state: "ready",
      blockedSince: null,
      reasons: [],
    });
    const writes = p.upsert.mock.calls.length;
    for (let second = 0; second < 60; second++) {
      vi.advanceTimersByTime(1000);
      p.publish(hostResources(600 * MIB));
    }
    expect(p.upsert).toHaveBeenCalledTimes(writes + 1);
  });

  it("continues a wait across a restart but not across a measurement gap", () => {
    const first = publisher();
    const started = first.publish(hostResources(1))?.blockedSince;
    vi.advanceTimersByTime(60_000);
    expect(
      publisher(first.database).publish(hostResources(1))?.blockedSince,
    ).toBe(started);
    vi.advanceTimersByTime(121_000);
    expect(
      publisher(first.database).publish(hostResources(1))?.blockedSince,
    ).toBe(new Date().toISOString());
  });

  it("reports a continuing measurement failure and its recovery once each", () => {
    const p = publisher();
    const failed = hostResources(600 * MIB, {
      memoryPsi: { status: "failed" },
    });
    for (let second = 0; second < 40; second++) {
      p.publish(failed);
      vi.advanceTimersByTime(1000);
    }
    expect(p.database.settings.value("worker_admission", null)).toMatchObject({
      state: "ready",
      memoryPsi: { result: "unverified", status: "failed", percent: null },
    });
    p.publish(hostResources(600 * MIB));
    p.publish(hostResources(600 * MIB));
    expect(
      p.errors.mock.calls.map(([line]) => JSON.parse(String(line)) as unknown),
    ).toEqual([
      {
        event: "renderer_worker.resource_measurement_failed",
        metric: "memoryPsi",
      },
      {
        event: "renderer_worker.resource_measurement_recovered",
        metric: "memoryPsi",
      },
    ]);
  });

  it("shows settings that this host cannot satisfy", () => {
    const small = hostResources(100 * MIB);
    small.memory.totalBytes = 256 * MIB;
    expect(
      publisher()
        .publish(small)
        ?.findings.map(({ code }) => code),
    ).toEqual(["start_memory_exceeds_host", "render_memory_exceeds_host"]);
  });

  it("prepares the stored measurement for administrators with its age", () => {
    const snapshot = publisher().publish(hostResources(1));
    const now = Date.now();
    expect(admissionStatus(snapshot, now + 30_000)).toMatchObject({
      state: "memory_low",
      fresh: true,
      ageSeconds: 30,
      waitSeconds: 30,
    });
    // An outdated measurement does not prove that the wait continued.
    expect(admissionStatus(snapshot, now + 600_000)).toMatchObject({
      fresh: false,
      ageSeconds: 600,
      waitSeconds: 0,
    });
    expect(admissionStatus(snapshot, now - 1)?.fresh).toBe(false);
    expect(admissionStatus(snapshot, now)).not.toHaveProperty("requiredBytes");
    expect(admissionStatus(null)).toBeNull();
    // Earlier Workers stored fewer fields.
    expect(
      admissionStatus({
        state: "ready",
        checkedAt: new Date(now).toISOString(),
      }),
    ).toBeNull();
  });
});
