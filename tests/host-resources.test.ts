import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createResourceMonitor,
  parsePsiFull,
  psiFailureHoldMs,
  psiReleaseRatio,
  psiValueMaxAgeMs,
  readContainerCgroup,
  readHostResources,
  readStorage,
  resourceSampleMaxAgeMs,
  reviewResourceSettings,
  type HostResources,
  type PsiReading,
} from "../deploy/scripts/host-resources.mjs";
import type { PsiLimit } from "../packages/server-setup-core/src/psi-limit.mjs";
import { hostResources } from "./helpers/host-resources.js";

const MIB = 1024 ** 2,
  GIB = 1024 ** 3;
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function tree(files: Record<string, string>) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "host-resources-")));
  directories.push(root);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  return root;
}
const failure = (code: string) => () => {
  throw Object.assign(new Error(code), { code });
};
const pressure = (full: string) =>
  `some avg10=99.00 avg60=0.00 avg300=0.00 total=1\nfull avg10=${full} avg60=0.00 avg300=0.00 total=1\n`;

function monitored(
  initial: HostResources,
  limits: { memory: PsiLimit; io: PsiLimit } = { memory: 10, io: 50 },
  previous?: Parameters<typeof createResourceMonitor>[0]["previous"],
) {
  const state = { reading: initial, limits, time: 1_000_000, reads: 0 };
  const monitor = createResourceMonitor({
    read: () => {
      state.reads++;
      return state.reading;
    },
    limits: () => state.limits,
    now: () => state.time,
    previous,
  });
  return {
    state,
    monitor,
    at: (milliseconds: number, reading?: HostResources, memoryBytes = GIB) => {
      state.time = 1_000_000 + milliseconds;
      if (reading) state.reading = reading;
      monitor.sample(0);
      return monitor.assess({ memoryBytes });
    },
  };
}

describe("host resource readings", () => {
  it("accepts only a complete full avg10 percentage", () => {
    expect(parsePsiFull(pressure("0.00"))).toBe(0);
    expect(parsePsiFull(pressure("100.00"))).toBe(100);
    for (const text of [
      "",
      "some avg10=1.00 avg60=0.00 avg300=0.00 total=1\n",
      pressure("100.01"),
      pressure("-1.00"),
      pressure("nan"),
      pressure("1e1"),
      "full avg60=1.00 avg10=2.00\n",
    ])
      expect(parsePsiFull(text), text).toBeUndefined();
  });

  it("distinguishes a normal zero, missing support, a failed read and invalid data", () => {
    const proc = tree({
      meminfo: "MemTotal: 2048 kB\nMemAvailable: 1024 kB\nSwapTotal: 0 kB\n",
      "pressure/memory": pressure("0.00"),
      "pressure/io": "unexpected",
    });
    const missing = join(proc, "missing");
    expect(readHostResources({ proc, cgroupRoot: missing })).toMatchObject({
      memory: { availableBytes: MIB, totalBytes: 2 * MIB, swapTotalBytes: 0 },
      memoryPsi: { status: "ok", percent: 0 },
      ioPsi: { status: "failed" },
      cgroup: { status: "unsupported" },
      storage: [],
    });
    expect(
      readHostResources({ proc: missing, cgroupRoot: missing }),
    ).toMatchObject({
      memory: { availableBytes: null, totalBytes: null, swapTotalBytes: null },
      memoryPsi: { status: "unsupported" },
      ioPsi: { status: "unsupported" },
    });
    for (const [code, status] of [
      ["EOPNOTSUPP", "unsupported"],
      ["ENOTSUP", "unsupported"],
      ["EACCES", "failed"],
      ["EIO", "failed"],
    ] as const)
      expect(
        readHostResources({ readFile: failure(code) }).memoryPsi,
        code,
      ).toEqual({ status });
  });

  it("reads the container cgroup and every level above it", () => {
    const root = tree({
      "cgroup.controllers": "cpu io memory\n",
      "guest/memory.max": `${4 * GIB}\n`,
      "guest/memory.current": `${3 * GIB}\n`,
      "guest/memory.stat": `anon 1\nshmem 7\ninactive_file ${GIB / 2}\nactive_file ${GIB / 4}\nslab_reclaimable ${GIB / 4}\n`,
      "guest/memory.high": "max\n",
      "guest/engine/memory.max": "max\n",
      "guest/engine/memory.high": `${GIB}\n`,
      "guest/engine/memory.pressure": pressure("12.50"),
      "guest/engine/io.pressure": pressure("0.00"),
      "guest/engine/memory.events": "low 0\noom 3\noom_kill 2\n",
    });
    expect(readContainerCgroup(join(root, "guest/engine"), { root })).toEqual({
      status: "ok",
      limitBytes: 4 * GIB,
      availableBytes: 2 * GIB,
      highBytes: GIB,
      memoryPsiPercent: 12.5,
      ioPsiPercent: 0,
      oomKills: 2,
    });
  });

  it("uses only the visible root until a render container was seen", () => {
    const root = tree({
      "cgroup.controllers": "memory\n",
      "memory.max": `${2 * GIB}\n`,
      "memory.current": `${GIB}\n`,
    });
    expect(readContainerCgroup(undefined, { root })).toMatchObject({
      status: "unidentified",
      limitBytes: 2 * GIB,
      availableBytes: GIB,
      memoryPsiPercent: null,
    });
    // A directory outside the root or one that was removed is not followed.
    for (const parent of [dirname(root), join(root, "removed"), `${root}/../x`])
      expect(readContainerCgroup(parent, { root }).status, parent).toBe(
        "unidentified",
      );
  });

  it("works without cgroup v2 and reports unreadable or invalid limits", () => {
    expect(
      readContainerCgroup(undefined, { root: tree({ "memory/tasks": "" }) }),
    ).toMatchObject({
      status: "unsupported",
      limitBytes: null,
      availableBytes: null,
    });
    expect(
      readContainerCgroup(undefined, {
        root: "/x",
        readFile: failure("EACCES"),
      }).status,
    ).toBe("failed");
    const invalid = tree({
      "cgroup.controllers": "memory\n",
      "memory.max": "lots\n",
    });
    expect(readContainerCgroup(undefined, { root: invalid })).toMatchObject({
      status: "failed",
      limitBytes: null,
      availableBytes: null,
    });
  });

  it("reports each file system once and keeps unknown values unknown", () => {
    const fs = {
      statSync: (path: string) => {
        if (path === "/missing") failure("ENOENT")();
        return { dev: path === "/other" ? 2 : 1 };
      },
      statfsSync: (path: string) => ({
        blocks: 100,
        bsize: 4096,
        bavail: 10,
        files: path === "/other" ? 0 : 50,
        ffree: path === "/other" ? 0 : 5,
      }),
      accessSync: (path: string) => {
        if (path === "/other") failure("EROFS")();
        if (path === "/restricted") failure("EACCES")();
      },
    };
    expect(
      readStorage(
        [
          { role: "data", path: "/data", checkWritable: true },
          { role: "docker", path: "/docker" },
        ],
        fs,
      ),
    ).toEqual([
      {
        roles: ["data", "docker"],
        status: "ok",
        totalBytes: 409600,
        availableBytes: 40960,
        availableInodes: 5,
        writable: true,
      },
    ]);
    expect(
      readStorage(
        [
          { role: "data", path: "/other", checkWritable: true },
          { role: "docker", path: "/missing" },
        ],
        fs,
      ),
    ).toEqual([
      {
        roles: ["data"],
        status: "ok",
        totalBytes: 409600,
        availableBytes: 40960,
        availableInodes: null,
        writable: false,
      },
      {
        roles: ["docker"],
        status: "failed",
        totalBytes: null,
        availableBytes: null,
        availableInodes: null,
        writable: null,
      },
    ]);
    expect(
      readStorage(
        [{ role: "data", path: "/restricted", checkWritable: true }],
        fs,
      )[0]?.writable,
    ).toBeNull();
  });
});

describe("start decision", () => {
  it("starts work only with the required available memory", () => {
    const { at } = monitored(hostResources(GIB));
    expect(at(0).state).toBe("ready");
    expect(at(1, hostResources(GIB - 1))).toMatchObject({
      state: "memory_low",
      memory: { result: "blocked", requiredBytes: GIB },
    });
    // Unknown available memory is not spare capacity.
    expect(at(2, hostResources(null))).toMatchObject({
      state: "metrics_unavailable",
      memory: { result: "unknown" },
    });
  });

  it("blocks at the limit and lists every unmet condition", () => {
    const { at } = monitored(
      hostResources(2 * GIB, { memory: 9.99, io: 49.99 }),
    );
    expect(at(0).reasons).toEqual([]);
    expect(at(1, hostResources(2 * GIB, { memory: 10, io: 50 }))).toMatchObject(
      {
        state: "memory_pressure",
        reasons: ["memory_pressure", "io_pressure"],
      },
    );
    expect(at(2, hostResources(1, { memory: 100, io: 100 })).reasons).toEqual([
      "memory_low",
      "memory_pressure",
      "io_pressure",
    ]);
  });

  it.each([
    [{ memory: "off", io: 50 }, ["io_pressure"]],
    [{ memory: 10, io: "off" }, ["memory_pressure"]],
    [{ memory: "off", io: "off" }, []],
  ] as const)(
    "turns off only the selected pressure checks: %j",
    (limits, reasons) => {
      const { at, state } = monitored(
        hostResources(2 * GIB, { memory: 90, io: 90 }),
        limits,
      );
      expect(at(0).reasons).toEqual(reasons);
      // Available memory still counts, also when nothing can be read.
      expect(at(1, hostResources(1)).reasons).toContain("memory_low");
      if (limits.memory === "off" && limits.io === "off")
        expect(
          at(
            2,
            hostResources(2 * GIB, {
              memoryPsi: { status: "failed" },
              ioPsi: { status: "failed" },
            }),
          ).state,
        ).toBe("ready");
      state.limits = { memory: 10, io: 50 };
      expect(
        at(3, hostResources(2 * GIB, { memory: 90, io: 90 })).reasons,
      ).toEqual(["memory_pressure", "io_pressure"]);
    },
  );

  it("releases a wait shortly after a load ends and does not flap around the limit", () => {
    const { at } = monitored(hostResources(2 * GIB, { memory: 10 }));
    expect(at(0).state).toBe("memory_pressure");
    expect(at(1000, hostResources(2 * GIB, { memory: 9.5 })).state).toBe(
      "memory_pressure",
    );
    expect(
      at(2000, hostResources(2 * GIB, { memory: 10 * psiReleaseRatio - 0.01 }))
        .state,
    ).toBe("ready");
    expect(at(3000, hostResources(2 * GIB, { memory: 9.5 })).state).toBe(
      "ready",
    );
  });

  it("follows the ten-second average for short, sustained and severe stalls", () => {
    // The kernel updates avg10 every two seconds with exp(-2/10).
    const simulate = (stall: (second: number) => number) => {
      const { at } = monitored(hostResources(2 * GIB));
      let average = 0;
      const blocked: number[] = [];
      for (let second = 2; second <= 120; second += 2) {
        const decay = Math.exp(-2 / 10);
        average = average * decay + stall(second) * (1 - decay);
        if (
          at(second * 1000, hostResources(2 * GIB, { memory: average }))
            .state !== "ready"
        )
          blocked.push(second);
      }
      return blocked;
    };
    // One second of full stall within one update stays below ten percent.
    expect(simulate((second) => (second === 10 ? 50 : 0))).toEqual([]);
    // A constant stall below the limit never blocks.
    expect(simulate(() => 9)).toEqual([]);
    // A complete stall blocks at the first update and clears after it ends.
    const severe = simulate((second) =>
      second >= 10 && second <= 20 ? 100 : 0,
    );
    expect(severe[0]).toBe(10);
    expect(severe.at(-1)).toBeLessThanOrEqual(20 + 10 * Math.log(100 / 9) + 2);
    // A sustained stall above the limit blocks until it ends.
    const sustained = simulate((second) => (second <= 60 ? 20 : 0));
    expect(sustained[0]).toBeLessThanOrEqual(10);
    expect(sustained).toContain(60);
    expect(sustained.at(-1)).toBeLessThanOrEqual(
      60 + 10 * Math.log(20 / 9) + 2,
    );
  });

  it("reuses a reading and rejects one from a clock that moved back", () => {
    const { monitor, state } = monitored(hostResources(GIB));
    expect(monitor.sample()).toBe(true);
    state.time += resourceSampleMaxAgeMs - 1;
    expect(monitor.sample()).toBe(false);
    expect(monitor.sample(1000)).toBe(true);
    state.time -= 3_600_000;
    expect(monitor.sample()).toBe(true);
    expect(state.reads).toBe(3);
  });
});

describe("unavailable pressure information", () => {
  const readings = (
    memoryPsi: PsiReading,
    ioPsi: PsiReading = { status: "ok", percent: 0 },
  ) => hostResources(2 * GIB, { memoryPsi, ioPsi });

  it("starts work on hosts without PSI and still checks memory", () => {
    const { at } = monitored(
      readings({ status: "unsupported" }, { status: "unsupported" }),
    );
    expect(at(0)).toMatchObject({
      state: "ready",
      memoryPsi: { result: "unsupported", percent: null },
      ioPsi: { result: "unsupported" },
    });
    expect(
      at(1, hostResources(1, { memoryPsi: { status: "unsupported" } })).state,
    ).toBe("memory_low");
  });

  it("uses the last value briefly, then waits, then skips only the unreadable check", () => {
    const { at } = monitored(readings({ status: "ok", percent: 1 }));
    expect(at(0).memoryPsi.result).toBe("met");
    const failed = readings({ status: "failed" });
    expect(at(1000, failed)).toMatchObject({
      state: "ready",
      memoryPsi: { result: "met", status: "failed", percent: 1 },
    });
    expect(at(psiValueMaxAgeMs + 1, failed)).toMatchObject({
      state: "metrics_unavailable",
      memoryPsi: { result: "unknown" },
      ioPsi: { result: "met" },
    });
    expect(at(1000 + psiFailureHoldMs, failed).state).toBe(
      "metrics_unavailable",
    );
    expect(at(1001 + psiFailureHoldMs, failed)).toMatchObject({
      state: "ready",
      memoryPsi: { result: "unverified", status: "failed" },
    });
    // The other pressure check and the memory check keep working.
    expect(
      at(40_000, readings({ status: "failed" }, { status: "ok", percent: 60 }))
        .reasons,
    ).toEqual(["io_pressure"]);
    const recovered = at(50_000, readings({ status: "ok", percent: 30 }));
    expect(recovered).toMatchObject({
      state: "memory_pressure",
      memoryPsi: { status: "ok" },
    });
    expect(recovered.memoryPsi.failingSince).toBeUndefined();
  });

  it("keeps blocking on the last high value until it is outdated", () => {
    const { at } = monitored(readings({ status: "ok", percent: 80 }));
    at(0);
    expect(at(psiValueMaxAgeMs, readings({ status: "failed" })).state).toBe(
      "memory_pressure",
    );
    expect(at(psiValueMaxAgeMs + 1, readings({ status: "failed" })).state).toBe(
      "metrics_unavailable",
    );
  });

  it("treats a file that disappears after a successful read as a failure", () => {
    const { at } = monitored(readings({ status: "ok", percent: 0 }));
    at(0);
    expect(at(20_000, readings({ status: "unsupported" }))).toMatchObject({
      state: "metrics_unavailable",
      memoryPsi: { status: "failed" },
    });
  });

  it("does not repeat the hold for a known failure after a restart", () => {
    const failing = (failingSince: string) => ({
      memoryPsi: {
        result: "unverified" as const,
        status: "failed" as const,
        percent: null,
        limit: 10,
        measuredAt: null,
        failingSince,
      },
    });
    const past = new Date(1_000_000 - psiFailureHoldMs - 1).toISOString();
    const failed = readings({ status: "failed" });
    expect(monitored(failed, undefined, failing(past)).at(0).state).toBe(
      "ready",
    );
    expect(monitored(failed).at(0).state).toBe("metrics_unavailable");
    for (const invalid of ["", new Date(2_000_000).toISOString()])
      expect(
        monitored(failed, undefined, failing(invalid)).at(0).state,
        invalid,
      ).toBe("metrics_unavailable");
  });
});

describe("cgroup and storage conditions", () => {
  const cgroup = (
    limitBytes: number | null,
    availableBytes: number | null,
  ) => ({
    cgroup: {
      status: "ok" as const,
      limitBytes,
      availableBytes,
      highBytes: null,
      memoryPsiPercent: 90,
      ioPsiPercent: 90,
      oomKills: 1,
    },
  });
  it("waits for headroom in the container cgroup although the host has memory", () => {
    const { at } = monitored(hostResources(8 * GIB, cgroup(2 * GIB, GIB - 1)));
    expect(at(0)).toMatchObject({
      reasons: ["memory_low"],
      memory: { result: "met" },
      cgroup: { result: "blocked" },
    });
    expect(at(1, hostResources(8 * GIB, cgroup(2 * GIB, GIB))).state).toBe(
      "ready",
    );
  });
  it("does not wait for a cgroup limit that can never cover the requirement", () => {
    const { at } = monitored(hostResources(8 * GIB, cgroup(GIB - 1, 1)));
    expect(at(0)).toMatchObject({
      state: "ready",
      cgroup: { limitBytes: GIB - 1 },
    });
  });

  const entry = {
    roles: ["data", "docker"] as ("data" | "docker")[],
    status: "ok" as const,
    totalBytes: 1000,
    availableBytes: 300,
    availableInodes: 30 as number | null,
    writable: true as boolean | null,
  };
  const need = {
    data: { bytes: 200, inodes: 20 },
    docker: { bytes: 100, inodes: 10 },
  };
  it.each([
    ["enough shared space", {}, "ready", "met"],
    [
      "not enough shared space",
      { availableBytes: 299 },
      "storage_low",
      "blocked",
    ],
    ["not enough inodes", { availableInodes: 29 }, "storage_low", "blocked"],
    ["unknown inodes", { availableInodes: null }, "ready", "met"],
    [
      "a read-only file system",
      { writable: false },
      "storage_unavailable",
      "unavailable",
    ],
    ["unknown write access", { writable: null }, "ready", "met"],
    [
      "a failed reading",
      { status: "failed" as const, availableBytes: null },
      "ready",
      "unverified",
    ],
  ])("handles %s", (_name, change, state, result) => {
    const reading = hostResources(GIB, { storage: [{ ...entry, ...change }] });
    const monitor = createResourceMonitor({
      read: () => reading,
      limits: () => ({ memory: 10, io: 50 }),
    });
    expect(monitor.assess({ memoryBytes: 1, storage: need })).toMatchObject({
      state,
      storage: [{ result, requiredBytes: 300, requiredInodes: 30 }],
    });
  });
  it("recovers when storage becomes available and checks separate file systems separately", () => {
    const at = (docker: number) => {
      const reading = hostResources(GIB, {
        storage: [
          { ...entry, roles: ["data"] },
          { ...entry, roles: ["docker"], availableBytes: docker },
        ],
      });
      return createResourceMonitor({
        read: () => reading,
        limits: () => ({ memory: 10, io: 50 }),
      }).assess({ memoryBytes: 1, storage: need });
    };
    expect(at(99).storage.map(({ result }) => result)).toEqual([
      "met",
      "blocked",
    ]);
    expect(at(100).state).toBe("ready");
  });
});

describe("resource settings review", () => {
  const settings = {
    startMemoryBytes: 2 * GIB,
    maximumMemoryBytes: 2 * GIB,
    maximumSwapBytes: 0,
    minFreeStorageBytes: 5 * GIB,
    psi: { memory: 10 as PsiLimit, io: 50 as PsiLimit },
  };
  const host = {
    totalBytes: 4 * GIB,
    swapTotalBytes: GIB,
    cgroupLimitBytes: null,
    storageTotalBytes: 50 * GIB,
  };
  const codes = (
    change: Partial<typeof settings>,
    hostChange: Partial<Record<keyof typeof host, number | null>> = {},
  ) =>
    reviewResourceSettings(
      { ...settings, ...change },
      { ...host, ...hostChange },
    ).map(({ code, severity }) => `${severity}:${code}`);

  it("finds nothing on a fitting host or when the host is unknown", () => {
    expect(codes({})).toEqual([]);
    expect(
      codes(
        {},
        { totalBytes: null, swapTotalBytes: null, storageTotalBytes: null },
      ),
    ).toEqual([]);
  });
  it("separates impossible settings from risky ones", () => {
    expect(codes({}, { totalBytes: 2 * GIB - 1 })).toEqual([
      "blocking:start_memory_exceeds_host",
      "warning:render_memory_exceeds_host",
    ]);
    expect(codes({}, { cgroupLimitBytes: GIB })).toEqual([
      "warning:start_memory_exceeds_cgroup",
    ]);
    expect(codes({ maximumMemoryBytes: 3 * GIB })).toEqual([
      "warning:start_memory_below_render_limit",
    ]);
    expect(codes({ maximumSwapBytes: GIB }, { swapTotalBytes: 0 })).toEqual([
      "warning:swap_missing",
    ]);
    expect(codes({}, { storageTotalBytes: GIB })).toEqual([
      "blocking:free_storage_exceeds_capacity",
    ]);
    expect(codes({ psi: { memory: "off", io: "off" } })).toEqual([
      "warning:memory_psi_relaxed",
      "warning:io_psi_relaxed",
    ]);
  });
});
