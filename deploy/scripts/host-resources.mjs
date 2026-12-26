import {
  accessSync,
  constants,
  readFileSync,
  realpathSync,
  statSync,
  statfsSync,
} from "node:fs";
import { dirname, resolve, sep } from "node:path";

// Shared host resource checks for starting heavy work. Reading takes a few
// small files and never waits for load to change. An assessment is not a
// reservation: the host can change between the check and the start.

/** Cached readings are reused this long while work waits. */
export const resourceSampleMaxAgeMs = 5_000;
/** avg10 describes about ten seconds, so an older value says little about now. */
export const psiValueMaxAgeMs = 15_000;
/** A pressure value that stays unreadable holds new work this long. After that
 * only the unreadable check is skipped, so a broken file cannot stop rendering. */
export const psiFailureHoldMs = 30_000;
/** A blocked check clears below this share of its limit. avg10 falls from the
 * limit to this level about one second after the load ends. */
export const psiReleaseRatio = 0.9;

/** A stored measurement is current for this long. While work waits it is stored
 * every ten seconds, otherwise every minute. */
export const admissionFreshMs = 90_000;

const wholeNumber = (text) => {
  const value = /^\d{1,16}$/.test(text ?? "") ? Number(text) : NaN;
  return Number.isSafeInteger(value) ? value : null;
};

/** The "full avg10" percentage, or undefined for missing or invalid data. */
export function parsePsiFull(text) {
  const match = /^full avg10=(\d{1,3}(?:\.\d+)?)(?: |$)/m.exec(text);
  const percent = match ? Number(match[1]) : NaN;
  return percent <= 100 ? percent : undefined;
}

function readPsi(path, readFile) {
  let text;
  try {
    text = readFile(path);
  } catch (error) {
    // The kernel omits the files or rejects reads when PSI is not available.
    return ["ENOENT", "ENOTSUP", "EOPNOTSUPP"].includes(error.code)
      ? { status: "unsupported" }
      : { status: "failed" };
  }
  const percent = parsePsiFull(text);
  return percent === undefined
    ? { status: "failed" }
    : { status: "ok", percent };
}

function readMeminfo(proc, readFile) {
  let text = "";
  try {
    text = readFile(`${proc}/meminfo`);
  } catch {
    /* Unknown is not spare capacity. */
  }
  const bytes = (name) => {
    const kib = wholeNumber(
      new RegExp(`^${name}:\\s+(\\d+) kB$`, "m").exec(text)?.[1],
    );
    return kib === null || !Number.isSafeInteger(kib * 1024)
      ? null
      : kib * 1024;
  };
  return {
    availableBytes: bytes("MemAvailable"),
    totalBytes: bytes("MemTotal"),
    swapTotalBytes: bytes("SwapTotal"),
  };
}

/** Memory limits above render containers. `parent` is the cgroup in which the
 * Worker has seen a verified render container. The visible root also contains
 * every container, so its limit applies before a container has been seen. */
export function readContainerCgroup(
  parent,
  { root = "/sys/fs/cgroup", readFile = readText } = {},
) {
  const empty = {
    limitBytes: null,
    availableBytes: null,
    highBytes: null,
    memoryPsiPercent: null,
    ioPsiPercent: null,
    oomKills: null,
  };
  try {
    readFile(`${root}/cgroup.controllers`);
  } catch (error) {
    return {
      status: error.code === "ENOENT" ? "unsupported" : "failed",
      ...empty,
    };
  }
  const base = resolve(root);
  let known = false;
  if (parent !== undefined) {
    try {
      known =
        (parent + sep).startsWith(base + sep) &&
        realpathSync(parent) === parent;
    } catch {
      /* The daemon's cgroup was replaced; wait for the next container. */
    }
  }
  const result = { status: known ? "ok" : "unidentified", ...empty };
  const smaller = (key, value) => {
    if (value !== null)
      result[key] = result[key] === null ? value : Math.min(result[key], value);
  };
  for (
    let directory = known ? parent : base;
    ;
    directory = dirname(directory)
  ) {
    const read = (name) => {
      try {
        return readFile(`${directory}/${name}`).trim();
      } catch (error) {
        // Levels without the memory controller, such as the root of a host,
        // have no limit files.
        if (error.code !== "ENOENT") result.status = "failed";
        return undefined;
      }
    };
    const limit = (name) => {
      const text = read(name);
      if (text === undefined || text === "max") return null;
      const value = wholeNumber(text);
      if (value === null) result.status = "failed";
      return value;
    };
    // memory.high only throttles, so it is reported but does not count as the
    // capacity limit.
    smaller("highBytes", limit("memory.high"));
    const maximum = limit("memory.max");
    if (maximum !== null) {
      smaller("limitBytes", maximum);
      const current = wholeNumber(read("memory.current"));
      // The kernel frees file cache and reclaimable slab on demand, so a cache
      // filled by earlier renders does not take room from the next one.
      const stat = read("memory.stat") ?? "";
      const reclaimable = [
        "inactive_file",
        "active_file",
        "slab_reclaimable",
      ].reduce(
        (total, name) =>
          total +
          (wholeNumber(new RegExp(`^${name} (\\d+)$`, "m").exec(stat)?.[1]) ??
            0),
        0,
      );
      if (current === null) result.status = "failed";
      else
        smaller(
          "availableBytes",
          Math.max(0, maximum - Math.max(0, current - reclaimable)),
        );
    }
    if (known && directory === parent) {
      result.memoryPsiPercent =
        parsePsiFull(read("memory.pressure") ?? "") ?? null;
      result.ioPsiPercent = parsePsiFull(read("io.pressure") ?? "") ?? null;
      result.oomKills = wholeNumber(
        /^oom_kill (\d+)$/m.exec(read("memory.events") ?? "")?.[1],
      );
    }
    if (directory === base) return result;
  }
}

/** Free space for each file system behind `locations`. Paths on the same file
 * system share one entry, so their space is not counted twice. */
export function readStorage(
  locations,
  fs = { accessSync, statSync, statfsSync },
) {
  const entries = new Map();
  for (const { role, path, checkWritable } of locations) {
    let device, stats;
    try {
      device = fs.statSync(path).dev;
      stats = fs.statfsSync(path);
    } catch {
      entries.set(role, {
        roles: [role],
        status: "failed",
        totalBytes: null,
        availableBytes: null,
        availableInodes: null,
        writable: null,
      });
      continue;
    }
    const entry = entries.get(device) ?? {
      roles: [],
      status: "ok",
      totalBytes: stats.blocks * stats.bsize,
      availableBytes: stats.bavail * stats.bsize,
      // File systems without a fixed inode table report zero for both counts.
      availableInodes: stats.files === 0 ? null : stats.ffree,
      writable: null,
    };
    entry.roles.push(role);
    if (checkWritable && entry.writable !== false) {
      try {
        fs.accessSync(path, constants.W_OK);
        entry.writable = true;
      } catch (error) {
        // Only a read-only file system is conclusive. Services may write to
        // subdirectories without write access to this directory.
        if (error.code === "EROFS") entry.writable = false;
      }
    }
    entries.set(device, entry);
  }
  return [...entries.values()];
}

function readText(path) {
  return readFileSync(path, "utf8");
}

export function readHostResources({
  proc = "/proc",
  cgroupRoot = "/sys/fs/cgroup",
  containerParent,
  storage = [],
  readFile = readText,
} = {}) {
  return {
    memory: readMeminfo(proc, readFile),
    memoryPsi: readPsi(`${proc}/pressure/memory`, readFile),
    ioPsi: readPsi(`${proc}/pressure/io`, readFile),
    cgroup: readContainerCgroup(containerParent, {
      root: cgroupRoot,
      readFile,
    }),
    storage: readStorage(storage),
  };
}

/** Keeps the latest reading and decides whether work can start.
 *
 * `read` returns readHostResources(). `limits` returns the current PSI limits.
 * `previous` is the last stored assessment and only continues a known
 * measurement failure across a restart. */
export function createResourceMonitor({
  read,
  limits,
  now = Date.now,
  previous,
}) {
  const pressure = Object.fromEntries(
    ["memoryPsi", "ioPsi"].map((key) => {
      const since =
        previous?.[key]?.status === "failed"
          ? Date.parse(previous[key].failingSince)
          : NaN;
      return [
        key,
        {
          percent: null,
          measuredAt: null,
          blocked: false,
          failingSince: since <= now() ? since : null,
        },
      ];
    }),
  );
  let reading,
    readAt = NaN;

  const sample = (maxAgeMs = resourceSampleMaxAgeMs) => {
    const time = now(),
      age = time - readAt;
    if (age >= 0 && age < maxAgeMs) return false;
    reading = read();
    readAt = time;
    const current = limits();
    for (const [key, limit] of [
      ["memoryPsi", current.memory],
      ["ioPsi", current.io],
    ]) {
      const metric = reading[key],
        state = pressure[key];
      state.limit = limit;
      if (metric.status === "ok") {
        state.status = "ok";
        state.percent = metric.percent;
        state.measuredAt = time;
        state.failingSince = null;
      } else if (metric.status === "unsupported" && state.measuredAt === null) {
        state.status = "unsupported";
        state.failingSince = null;
      } else {
        // A file that worked before and then disappeared is a failure.
        state.status = "failed";
        state.failingSince ??= time;
      }
      state.blocked =
        limit !== "off" &&
        state.percent !== null &&
        state.percent >= (state.blocked ? limit * psiReleaseRatio : limit);
    }
    return true;
  };

  const assessPressure = (key, time) => {
    const { percent, measuredAt, blocked, status, limit, failingSince } =
      pressure[key];
    const usable =
      measuredAt !== null &&
      time - measuredAt <= psiValueMaxAgeMs &&
      time >= measuredAt;
    const result =
      limit === "off"
        ? "off"
        : status === "unsupported"
          ? "unsupported"
          : usable
            ? blocked
              ? "blocked"
              : "met"
            : status === "failed" && time - failingSince > psiFailureHoldMs
              ? "unverified"
              : "unknown";
    return {
      result,
      status,
      percent,
      limit,
      measuredAt:
        measuredAt === null ? null : new Date(measuredAt).toISOString(),
      ...(failingSince !== null && {
        failingSince: new Date(failingSince).toISOString(),
      }),
    };
  };

  const assess = ({ memoryBytes, storage: needs = {} }) => {
    if (reading === undefined) sample();
    const time = now();
    const { memory, cgroup } = reading;
    const available = memory.availableBytes;
    const memoryPsi = assessPressure("memoryPsi", time);
    const ioPsi = assessPressure("ioPsi", time);
    // A limit that can never cover the requirement is a configuration finding.
    // Waiting for it would hold work that has been able to start so far.
    const cgroupBlocked =
      cgroup.availableBytes !== null &&
      cgroup.limitBytes >= memoryBytes &&
      cgroup.availableBytes < memoryBytes;
    const storage = reading.storage.map((entry) => {
      const requiredBytes = entry.roles.reduce(
        (sum, role) => sum + (needs[role]?.bytes ?? 0),
        0,
      );
      const requiredInodes = entry.roles.reduce(
        (sum, role) => sum + (needs[role]?.inodes ?? 0),
        0,
      );
      const result =
        entry.status !== "ok"
          ? "unverified"
          : entry.writable === false
            ? "unavailable"
            : entry.availableBytes < requiredBytes ||
                (entry.availableInodes !== null &&
                  entry.availableInodes < requiredInodes)
              ? "blocked"
              : "met";
      return { ...entry, result, requiredBytes, requiredInodes };
    });
    const reasons = [
      available === null && "metrics_unavailable",
      ((available !== null && available < memoryBytes) || cgroupBlocked) &&
        "memory_low",
      memoryPsi.result === "blocked" && "memory_pressure",
      ioPsi.result === "blocked" && "io_pressure",
      storage.some(({ result }) => result === "unavailable") &&
        "storage_unavailable",
      storage.some(({ result }) => result === "blocked") && "storage_low",
      available !== null &&
        [memoryPsi, ioPsi].some(({ result }) => result === "unknown") &&
        "metrics_unavailable",
    ].filter(Boolean);
    return {
      state: reasons[0] ?? "ready",
      reasons,
      checkedAt: new Date(readAt).toISOString(),
      memory: {
        result:
          available === null
            ? "unknown"
            : available < memoryBytes
              ? "blocked"
              : "met",
        ...memory,
        requiredBytes: memoryBytes,
      },
      memoryPsi,
      ioPsi,
      cgroup: {
        result: cgroupBlocked
          ? "blocked"
          : cgroup.status === "ok"
            ? "met"
            : "unverified",
        ...cgroup,
      },
      storage,
    };
  };

  return { sample, assess };
}

/** Prepares the stored Worker measurement for administrators. The Worker does
 * not measure while it is stopped or while a render runs, so the age and
 * whether the values are current are part of the result. Returns null before
 * the first measurement. */
export function admissionStatus(snapshot, now = Date.now()) {
  const measured = Date.parse(snapshot?.checkedAt);
  if (!Array.isArray(snapshot?.reasons) || Number.isNaN(measured)) return null;
  const age = now - measured;
  const fresh = age >= 0 && age <= admissionFreshMs;
  const since = Date.parse(snapshot.blockedSince);
  const {
    state,
    reasons,
    checkedAt,
    blockedSince,
    containerMemoryBytes,
    memory,
    memoryPsi,
    ioPsi,
    cgroup,
    storage,
    findings,
  } = snapshot;
  return {
    state,
    reasons,
    checkedAt,
    blockedSince,
    containerMemoryBytes,
    memory,
    memoryPsi,
    ioPsi,
    cgroup,
    storage,
    findings,
    fresh,
    ageSeconds: Math.max(0, Math.floor(age / 1000)),
    waitSeconds: Number.isNaN(since)
      ? null
      : Math.max(0, Math.floor(((fresh ? now : measured) - since) / 1000)),
  };
}

/** Settings that this host cannot satisfy ("blocking") or that carry a risk
 * ("warning"). Unknown host values produce no finding. Nothing is changed. */
export function reviewResourceSettings(settings, host) {
  const {
    startMemoryBytes,
    maximumMemoryBytes,
    maximumSwapBytes,
    minFreeStorageBytes,
    psi,
  } = settings;
  const above = (required, total) =>
    typeof required === "number" &&
    typeof total === "number" &&
    required > total;
  const finding = (code, severity, requiredBytes, totalBytes) => ({
    code,
    severity,
    ...(requiredBytes === undefined ? {} : { requiredBytes, totalBytes }),
  });
  return [
    above(startMemoryBytes, host.totalBytes) &&
      finding(
        "start_memory_exceeds_host",
        "blocking",
        startMemoryBytes,
        host.totalBytes,
      ),
    above(startMemoryBytes, host.cgroupLimitBytes) &&
      finding(
        "start_memory_exceeds_cgroup",
        "warning",
        startMemoryBytes,
        host.cgroupLimitBytes,
      ),
    above(maximumMemoryBytes, host.totalBytes) &&
      finding(
        "render_memory_exceeds_host",
        "warning",
        maximumMemoryBytes,
        host.totalBytes,
      ),
    above(maximumMemoryBytes, startMemoryBytes) &&
      finding(
        "start_memory_below_render_limit",
        "warning",
        startMemoryBytes,
        maximumMemoryBytes,
      ),
    maximumSwapBytes > 0 &&
      host.swapTotalBytes === 0 &&
      finding("swap_missing", "warning"),
    above(minFreeStorageBytes, host.storageTotalBytes) &&
      finding(
        "free_storage_exceeds_capacity",
        "blocking",
        minFreeStorageBytes,
        host.storageTotalBytes,
      ),
    (psi.memory === "off" || psi.memory >= 50) &&
      finding("memory_psi_relaxed", "warning"),
    (psi.io === "off" || psi.io >= 90) && finding("io_psi_relaxed", "warning"),
  ].filter(Boolean);
}
