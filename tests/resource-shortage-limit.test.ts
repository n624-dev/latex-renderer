import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAdmissionPublisher } from "../apps/renderer-worker/src/admission.js";
import {
  createResourceMonitor,
  type HostResources,
} from "../deploy/scripts/host-resources.mjs";
import {
  assertRenderAdmission,
  RendererDatabase,
  resourceShortageLimit,
} from "../packages/database/src/index.js";
import { resourceShortageLimitMinutes } from "../packages/server-setup-core/src/runtime-settings.mjs";
import { hostResources } from "./helpers/host-resources.js";
import { measuredShortage } from "./helpers/resource-shortage.js";

const MIB = 1024 ** 2,
  minute = 60_000;
const low = hostResources(100 * MIB),
  enough = hostResources(600 * MIB);
const databases: RendererDatabase[] = [];
beforeEach(() => vi.useFakeTimers({ now: Date.parse("2026-01-02T00:00:00Z") }));
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const database of databases.splice(0)) database.close();
});

function open() {
  const database = new RendererDatabase(":memory:");
  database.migrate();
  databases.push(database);
  return database;
}
function save(database: RendererDatabase, key: string, value: unknown) {
  database.settings.upsert(key, value, "admin", new Date().toISOString());
}
function admission(database: RendererDatabase, maxQueueLength = 10) {
  try {
    database.transaction(() =>
      assertRenderAdmission(
        database,
        { userId: "user", serviceAccountId: "account" },
        { maxQueueLength, maxUserStorageBytes: 100 },
        1,
      ),
    );
    return "accepted";
  } catch (error) {
    return (error as { code: string }).code;
  }
}
/** The Worker's own measurement and publication, with simulated readings. */
function worker(database: RendererDatabase) {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  let reading: HostResources;
  const monitor = createResourceMonitor({
    read: () => reading,
    limits: () => ({ memory: 10, io: 50 }),
  });
  const publish = createAdmissionPublisher(
    database,
    {
      startMemoryBytes: 512 * MIB,
      maximumMemoryBytes: 512 * MIB,
      maximumSwapBytes: 0,
      minFreeStorageBytes: 0,
    },
    () => undefined,
  );
  const measure = (next: HostResources) => {
    reading = next;
    monitor.sample(0);
    publish(monitor.assess({ memoryBytes: 512 * MIB }), 512 * MIB);
  };
  return {
    measure,
    /** Measures every five seconds, as the Worker does while Jobs wait. */
    during(
      milliseconds: number,
      next: HostResources,
      each: () => void = () => undefined,
    ) {
      for (let passed = 0; passed < milliseconds; passed += 5000) {
        vi.advanceTimersByTime(5000);
        measure(next);
        each();
      }
    },
  };
}

describe("automatic limit for new Jobs", () => {
  it("is off without a setting, however long the shortage lasts", () => {
    const database = open(),
      host = worker(database);
    host.measure(low);
    host.during(180 * minute, low);
    expect(admission(database)).toBe("accepted");
    expect(resourceShortageLimit(database)).toEqual({
      minutes: 0,
      active: false,
      shortageSince: null,
    });
  });

  it("starts only after the whole unbroken period and ends with the first reading that allows work", () => {
    const database = open(),
      host = worker(database);
    save(database, "resource_shortage_limit_minutes", 30);
    host.measure(low);
    const since = new Date().toISOString();
    host.during(29 * minute, low, () =>
      expect(admission(database)).toBe("accepted"),
    );
    host.during(minute, low);
    expect(admission(database)).toBe("RESOURCE_SHORTAGE");
    expect(resourceShortageLimit(database)).toEqual({
      minutes: 30,
      active: true,
      shortageSince: since,
    });
    host.during(5000, enough);
    expect(admission(database)).toBe("accepted");
    // A new shortage right after the recovery needs the whole period again.
    host.during(29 * minute, low, () =>
      expect(admission(database)).toBe("accepted"),
    );
    host.during(minute + 5000, low);
    expect(admission(database)).toBe("RESOURCE_SHORTAGE");
  });

  it("accepts Jobs throughout repeated short shortages", () => {
    const database = open(),
      host = worker(database);
    save(database, "resource_shortage_limit_minutes", 5);
    for (let round = 0; round < 20; round++) {
      host.during(4 * minute, low, () =>
        expect(admission(database)).toBe("accepted"),
      );
      host.during(5000, enough);
    }
  });

  it("counts every measured cause but not unreadable values", () => {
    const failed = hostResources(null);
    const full = hostResources(600 * MIB, {
      storage: [
        {
          roles: ["data"],
          status: "ok",
          totalBytes: 10,
          availableBytes: 5,
          availableInodes: null,
          writable: false,
        },
      ],
    });
    for (const [reading, expected] of [
      [hostResources(600 * MIB, { memory: 40 }), "RESOURCE_SHORTAGE"],
      [hostResources(600 * MIB, { io: 90 }), "RESOURCE_SHORTAGE"],
      [
        hostResources(100 * MIB, { memoryPsi: { status: "failed" } }),
        "RESOURCE_SHORTAGE",
      ],
      [full, "RESOURCE_SHORTAGE"],
      [failed, "accepted"],
    ] as const) {
      const database = open(),
        host = worker(database);
      save(database, "resource_shortage_limit_minutes", 5);
      host.measure(reading);
      host.during(6 * minute, reading);
      expect(admission(database)).toBe(expected);
      if (reading !== failed) continue;
      // Time without readable values does not count towards a later shortage.
      host.during(4 * minute, low, () =>
        expect(admission(database)).toBe("accepted"),
      );
      host.during(minute + 5000, low);
      expect(admission(database)).toBe("RESOURCE_SHORTAGE");
      host.during(5000, failed);
      expect(admission(database)).toBe("accepted");
    }
  });

  it("ends without measurements, so a stopped or idle Worker cannot keep it active", () => {
    const database = open(),
      host = worker(database);
    save(database, "resource_shortage_limit_minutes", 5);
    host.measure(low);
    host.during(6 * minute, low);
    vi.advanceTimersByTime(110_000);
    expect(admission(database)).toBe("RESOURCE_SHORTAGE");
    vi.advanceTimersByTime(20_000);
    expect(admission(database)).toBe("accepted");
    // The earlier shortage is not continued after the gap.
    host.during(4 * minute, low, () =>
      expect(admission(database)).toBe("accepted"),
    );
    host.during(minute + 5000, low);
    expect(admission(database)).toBe("RESOURCE_SHORTAGE");
    // A measurement from the future says nothing about the present.
    vi.setSystemTime(Date.now() - 10 * minute);
    expect(admission(database)).toBe("accepted");
  });

  it("continues across a short Worker restart but not across a long one", () => {
    const database = open();
    save(database, "resource_shortage_limit_minutes", 5);
    const first = worker(database);
    first.measure(low);
    first.during(4 * minute, low);
    vi.advanceTimersByTime(60_000);
    worker(database).measure(low);
    expect(admission(database)).toBe("RESOURCE_SHORTAGE");
    vi.advanceTimersByTime(130_000);
    worker(database).measure(low);
    expect(admission(database)).toBe("accepted");
    // A record of an earlier version has no shortage start.
    save(database, "worker_admission", {
      state: "memory_low",
      reasons: ["memory_low"],
      checkedAt: new Date().toISOString(),
      blockedSince: "2026-01-01T00:00:00.000Z",
    });
    expect(admission(database)).toBe("accepted");
  });

  it("applies setting changes to the next request", () => {
    const database = open();
    measuredShortage(database, { limitMinutes: 30, lastedMinutes: 31 });
    expect(admission(database)).toBe("RESOURCE_SHORTAGE");
    for (const [value, expected] of [
      [60, "accepted"],
      [5, "RESOURCE_SHORTAGE"],
      [0, "accepted"],
    ] as const) {
      save(database, "resource_shortage_limit_minutes", value);
      expect(admission(database)).toBe(expected);
    }
  });

  it("uses the host value until an administrator overrides it", () => {
    vi.stubEnv("RESOURCE_SHORTAGE_LIMIT_MINUTES", "20");
    const database = open();
    measuredShortage(database);
    database.settings.delete("resource_shortage_limit_minutes");
    expect(admission(database)).toBe("RESOURCE_SHORTAGE");
    save(database, "resource_shortage_limit_minutes", 0);
    expect(admission(database)).toBe("accepted");
    expect(resourceShortageLimitMinutes({})).toBe(0);
    for (const value of ["-1", "4", "1441", "off", "7.5"])
      expect(
        () =>
          resourceShortageLimitMinutes({
            RESOURCE_SHORTAGE_LIMIT_MINUTES: value,
          }),
        value,
      ).toThrow("RESOURCE_SHORTAGE_LIMIT_MINUTES");
  });

  it.each(["normal", "reject-new-jobs", "read-only", "lockdown"])(
    "stays independent of the manual mode %s",
    (mode) => {
      const database = open(),
        host = worker(database);
      save(database, "maintenance_mode", mode);
      save(database, "resource_shortage_limit_minutes", 5);
      const manual = mode === "normal" ? undefined : "MAINTENANCE";
      expect(admission(database)).toBe(manual ?? "accepted");
      host.measure(low);
      host.during(6 * minute, low);
      expect(resourceShortageLimit(database).active).toBe(true);
      expect(admission(database)).toBe(manual ?? "RESOURCE_SHORTAGE");
      host.during(5000, enough);
      expect(resourceShortageLimit(database).active).toBe(false);
      expect(admission(database)).toBe(manual ?? "accepted");
      expect(database.settings.value("maintenance_mode", null)).toBe(mode);
      // Clearing the manual mode does not clear the automatic limit.
      host.during(6 * minute, low);
      save(database, "maintenance_mode", "normal");
      expect(admission(database)).toBe("RESOURCE_SHORTAGE");
    },
  );

  it("keeps the queue limit and adds no other information to the error", () => {
    const database = open();
    expect(admission(database, 0)).toBe("QUEUE_FULL");
    measuredShortage(database);
    expect(admission(database, 0)).toBe("RESOURCE_SHORTAGE");
    save(database, "resource_shortage_limit_minutes", 0);
    expect(admission(database, 0)).toBe("QUEUE_FULL");
    measuredShortage(database);
    let failure: unknown;
    try {
      assertRenderAdmission(
        database,
        { userId: "user", serviceAccountId: "account" },
        { maxQueueLength: 10, maxUserStorageBytes: 100 },
        1,
      );
    } catch (error) {
      failure = error;
    }
    expect(failure).toMatchObject({ code: "RESOURCE_SHORTAGE", status: 503 });
    expect(failure).toHaveProperty("details", undefined);
    expect((failure as Error).message).not.toMatch(/memory|\d/i);
  });
});
