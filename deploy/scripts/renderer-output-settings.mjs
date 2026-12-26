import { positiveIntegerEnvironment } from "./environment.mjs";
import { lstatSync, readFileSync, realpathSync, statfsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  rendererOutputMode,
  rendererOutputModes,
} from "../../packages/server-setup-core/src/output-mode.mjs";
import {
  readProjectHardLimits,
  rendererOutputFilesystem,
  rendererScopedPool,
} from "./scoped-renderer-storage.mjs";
export { rendererOutputFilesystem };

export const rendererOutputVolume = "/var/lib/latex-renderer-output";
export const rendererOutputLock = "/var/lib/latex-renderer-output-lock";
export const rendererOutputPool = `${rendererOutputVolume}/work`;
export const rendererOutputBlockSize = 4096;
const loopProject = 1847;
export const rendererOutputStatePath =
  "/var/lib/latex-renderer-output-backend.json";
export const rendererOutputAllocationPath =
  "/var/lib/latex-renderer-output-allocations.json";
export const rendererOutputProjectName = ".renderer-output-work";
export const tmpfsOutputWarning =
  "Tmpfs is not recommended. Large documents can run out of memory because TeX and its output share host RAM.";
export const rendererOutputModeHelp = [
  `Set runtime.outputMode (RENDERER_OUTPUT_MODE) to ${rendererOutputModes.join(", ")}.`,
  "Automatic (recommended) tries a managed ext4 volume, then ext4 or XFS project quota. It uses Monitoring if neither can enforce both output limits.",
  "ZFS quota, Btrfs quota, and External storage are explicit choices. Their shared limits can provide Partial protection or Monitoring only.",
  "Use server config preview and apply to change the mode. Use server config status to check the effective mode and output protection.",
];
const enforceOutputGuidance =
  "Install the e2fsprogs and quota packages. Provide usable loop devices or enable project quotas on the XFS or ext4 storage filesystem. As root, use /usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/http-services.mjs stop latex-renderer-worker.service to stop the Worker and its activation socket. Restart latex-renderer-output.service with systemctl, then use the same helper with start to restore the configured Worker activation mode.";

export function readRendererOutputState(path = rendererOutputStatePath) {
  try {
    const state = JSON.parse(readFileSync(path, "utf8"));
    if (
      [
        "ext4-loop",
        "ext4-project",
        "xfs-project",
        "tmpfs",
        "monitored",
        "unavailable",
        "zfs-quota",
        "btrfs-quota",
        "external-storage",
      ].includes(state?.backend)
    )
      return state;
  } catch {
    /* A host awaiting preparation has no reported backend. */
  }
  return null;
}

export function rendererOutputStatus(
  state,
  configuredMode = state?.configuredMode ?? "auto",
) {
  const backend = state?.backend ?? "pending";
  const labels = {
    "ext4-loop": "ext4 loop volume",
    "ext4-project": "ext4 project quota",
    "xfs-project": "XFS project quota",
    tmpfs: "tmpfs",
    monitored: "Monitored output",
    unavailable: "Output storage unavailable",
    pending: "Automatic selection at setup",
    "zfs-quota": "ZFS quota",
    "btrfs-quota": "Btrfs quota",
    "external-storage": "External storage",
  };
  const effectiveMode =
    state?.reasonCode === "probe-failed" && backend !== "monitored"
      ? null
      : backend === "ext4-loop"
        ? "ext4-volume"
        : backend.endsWith("-project")
          ? "project-quota"
          : backend === "monitored"
            ? "monitoring"
            : backend === "tmpfs" || isScopedOutput(backend)
              ? backend
              : null;
  const verified =
    state?.lastVerification?.result === "verified" &&
    state.lastVerification.source === "worker";
  const byteLimitEffective = verified && state.byteLimitEffective === true;
  const fileCountLimitEffective =
    verified && state.fileCountLimitEffective === true;
  const protection =
    byteLimitEffective && fileCountLimitEffective && !isScopedOutput(backend)
      ? "full"
      : byteLimitEffective || fileCountLimitEffective
        ? "partial"
        : "monitoring-only";
  return {
    backend,
    label: labels[backend],
    configuredMode,
    effectiveMode,
    filesystem: state?.filesystem ?? null,
    byteLimitEffective,
    fileCountLimitEffective,
    byteLimitScope:
      state?.byteLimitScope ?? (byteLimitEffective ? "per-stage" : null),
    fileCountLimitScope:
      state?.fileCountLimitScope ??
      (fileCountLimitEffective ? "shared-inode-budget" : null),
    storageByteLimit: state?.storageByteLimit ?? null,
    storageObjectLimit: state?.storageObjectLimit ?? null,
    accounting: state?.accounting ?? null,
    protection,
    lastVerification:
      state?.lastVerification?.result === "verified" && !verified
        ? { ...state.lastVerification, result: "pending" }
        : (state?.lastVerification ?? {
            result: "pending",
            at: null,
            source: null,
          }),
    fallbackReason: state?.fallbackReason ?? null,
    reasonCode: state?.reasonCode ?? null,
    enforced: backend === "pending" ? null : protection === "full",
    ...(backend === "monitored" && {
      warning: `Output size is not enforced on this host. The worker monitors output and stops jobs it finds over the limit. ${enforceOutputGuidance}`,
    }),
    ...(backend === "pending" && {
      warning: `Automatic mode uses monitoring if it cannot verify both filesystem limits. ${enforceOutputGuidance}`,
    }),
    ...(backend === "tmpfs" && { warning: tmpfsOutputWarning }),
    ...(isScopedOutput(backend) &&
      state?.limitWarning && { warning: state.limitWarning }),
  };
}

export function isScopedOutput(mode) {
  return (
    mode === "zfs-quota" ||
    mode === "btrfs-quota" ||
    mode === "external-storage"
  );
}

export function rendererScopedDiskLocation(state) {
  if (
    isScopedOutput(state?.backend) &&
    state.scoped &&
    state.pool === rendererScopedPool
  )
    return { pool: rendererScopedPool, scoped: state.scoped };
}

export function readRendererOutputAllocations(
  path = rendererOutputAllocationPath,
) {
  try {
    const info = lstatSync(path);
    if (
      !info.isFile() ||
      info.uid !== 0 ||
      info.nlink !== 1 ||
      info.mode & 0o022 ||
      info.size > 8192
    )
      return null;
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

export function rendererOutputPools(state, storage, saved) {
  const result = new Map();
  for (const allocation of [
    saved?.loopAllocation,
    saved?.projectAllocation,
    saved?.scopedAllocation,
    state?.loopAllocation,
    state?.projectAllocation,
    state?.scopedAllocation,
    state,
  ]) {
    if (!allocation) continue;
    const disk = rendererOutputDiskLocation(allocation, storage);
    if (disk) result.set(disk.pool, disk);
    const scoped = rendererScopedDiskLocation(allocation);
    if (scoped)
      result.set(scoped.pool, {
        pool: scoped.pool,
        filesystem: scoped.scoped.filesystem,
        inode: scoped.scoped.workspaceInode,
        scoped: scoped.scoped,
      });
  }
  return [...result.values()];
}

export function rendererOutputDiskLocation(state, storage) {
  if (state?.backend === "ext4-loop")
    return {
      pool: rendererOutputPool,
      filesystem: "ext4",
      inode: state.inode,
      project: loopProject,
    };
  if (state?.backend !== "ext4-project" && state?.backend !== "xfs-project")
    return;
  if (
    typeof storage !== "string" ||
    !storage.startsWith("/") ||
    resolve(storage) !== storage
  )
    return;
  if (
    state.pool !== join(storage, rendererOutputProjectName) &&
    state.pool !== join(dirname(storage), rendererOutputProjectName)
  )
    return;
  return {
    pool: state.pool,
    filesystem: state.backend === "xfs-project" ? "xfs" : "ext4",
    inode: state.inode,
    project: state.project,
  };
}

export function rendererOutputRuntimeState(
  environment = process.env,
  state = readRendererOutputState(),
) {
  const { configuredMode } = rendererOutputSettings(environment);
  const matches =
    (!state?.configuredMode || state.configuredMode === configuredMode) &&
    (!state?.profile || state.profile === rendererOutputProfile(environment));
  if (matches && state?.configuredMode && state.backend === "unavailable")
    return state;
  if (
    matches &&
    backendMatches(configuredMode, state?.backend) &&
    (!state?.backend.endsWith("-project") ||
      rendererOutputDiskLocation(state, environment.STORAGE_ROOT)) &&
    (!isScopedOutput(state?.backend) || rendererScopedDiskLocation(state))
  )
    return { ...state, configuredMode };
  if (configuredMode === "tmpfs")
    return { backend: "tmpfs", configuredMode, filesystem: "tmpfs" };
  if (configuredMode === "monitoring" || configuredMode === "auto")
    return {
      backend: "monitored",
      configuredMode,
      filesystem: rendererOutputFilesystem(environment.STORAGE_ROOT),
      ...(configuredMode === "auto" && {
        reasonCode: "preparation-required",
        fallbackReason:
          "No matching filesystem limits have been verified by setup.",
      }),
    };
  return unavailableRendererOutput(configuredMode);
}

export function rendererOutputReportedState(
  environment,
  worker,
  recorded = readRendererOutputState(),
) {
  const prepared = rendererOutputRuntimeState(environment, recorded);
  return worker?.profile === rendererOutputProfile(environment) &&
    (worker.preparedAt ?? null) === (prepared.lastVerification?.at ?? null)
    ? worker
    : prepared;
}

function backendMatches(mode, backend) {
  if (mode === "auto")
    return ["ext4-loop", "ext4-project", "xfs-project", "monitored"].includes(
      backend,
    );
  if (mode === "project-quota")
    return backend === "ext4-project" || backend === "xfs-project";
  if (mode === "ext4-volume") return backend === "ext4-loop";
  if (mode === "monitoring") return backend === "monitored";
  if (isScopedOutput(mode)) return mode === backend;
  return mode === "tmpfs" && backend === "tmpfs";
}

export function unavailableRendererOutput(configuredMode, reason) {
  return {
    backend: "unavailable",
    configuredMode,
    reasonCode: reason ? "backend-unavailable" : "preparation-required",
    fallbackReason:
      reason ??
      (isScopedOutput(configuredMode)
        ? "Prepare /var/lib/latex-renderer/output-storage and re-run output preparation for the configured mode."
        : "The configured output mode must be prepared before rendering can start."),
  };
}

export function rendererOutputProfile(environment) {
  const settings = rendererOutputSettings(environment);
  return JSON.stringify([
    settings.configuredMode,
    environment.STORAGE_ROOT ?? "/var/lib/latex-renderer/storage",
    settings.maxOutputBytes,
    settings.maxOutputFileCount,
    settings.maxOutputDirectoryCount,
    positiveIntegerEnvironment(
      environment,
      "RENDERER_MEMORY_MAX_BYTES",
      1024 ** 3,
    ),
    positiveIntegerEnvironment(
      environment,
      "RENDERER_MIN_AVAILABLE_MEMORY_BYTES",
      1152 * 1024 ** 2,
    ),
  ]);
}

export function verifyRendererOutputQuota(
  path,
  { blocks, inodes, filesystem, inode, project },
  sealed = true,
) {
  if (sealed) {
    const info = lstatSync(path, { bigint: true });
    if (
      realpathSync(path) !== path ||
      !info.isDirectory() ||
      info.uid !== 0n ||
      (inode !== undefined && String(info.ino) !== inode)
    )
      throw new Error("Renderer output volume identity changed");
  }
  const stats = statfsSync(path, { bigint: true });
  if (
    stats.type !== (filesystem === "xfs" ? 0x58465342n : 0xef53n) ||
    stats.bsize <= 0n
  )
    throw new Error("Renderer output filesystem changed");
  if (!Number.isSafeInteger(project) || project <= 0)
    throw new Error("The prepared renderer output project is unknown");
  const bytes = BigInt(blocks) * BigInt(rendererOutputBlockSize);
  const expected = ((bytes + stats.bsize - 1n) / stats.bsize) * stats.bsize;
  const hard = readProjectHardLimits(path, project);
  return {
    byteLimitEffective: hard.bytes === expected,
    fileCountLimitEffective: hard.files === BigInt(inodes),
  };
}

export function rendererOutputSettings(environment) {
  const mode = rendererOutputMode(environment.RENDERER_OUTPUT_MODE);
  const maxOutputBytes = positiveIntegerEnvironment(
    environment,
    "MAX_OUTPUT_BYTES",
    200 * 1024 ** 2,
  );
  const maxOutputFileCount = positiveIntegerEnvironment(
    environment,
    "MAX_OUTPUT_FILE_COUNT",
    2000,
  );
  const maxOutputDirectoryCount = positiveIntegerEnvironment(
    environment,
    "MAX_OUTPUT_DIRECTORY_COUNT",
    200,
  );
  // The project includes its root and the stage directory.
  const inodes = maxOutputFileCount + maxOutputDirectoryCount + 2;
  if (!Number.isSafeInteger(inodes))
    throw new Error("Invalid renderer output inode limit");
  return {
    configuredMode: mode,
    maxOutputBytes,
    maxOutputFileCount,
    maxOutputDirectoryCount,
    ...(["auto", "ext4-volume", "project-quota"].includes(mode) ||
    isScopedOutput(mode)
      ? {
          outputDisk: {
            blocks: Math.ceil(maxOutputBytes / rendererOutputBlockSize),
            inodes,
          },
        }
      : mode === "tmpfs"
        ? { outputTmpfs: true }
        : {}),
  };
}

export function tmpfsOutputMemory(bytes) {
  return Math.ceil(bytes / 65536) * 65536;
}

export function tmpfsOutputPreflight(environment, memoryLimit) {
  const { maxOutputBytes } = rendererOutputSettings(environment);
  const working = positiveIntegerEnvironment(
    environment,
    "RENDERER_MEMORY_MAX_BYTES",
    1024 ** 3,
  );
  const admission = positiveIntegerEnvironment(
    environment,
    "RENDERER_MIN_AVAILABLE_MEMORY_BYTES",
    1152 * 1024 ** 2,
  );
  const output = tmpfsOutputMemory(maxOutputBytes);
  const mib = (bytes) => Math.ceil(bytes / 1024 ** 2);
  return Math.max(working, admission) + output > memoryLimit
    ? `The host memory limit (${mib(memoryLimit)} MiB) cannot cover the TeX working set and tmpfs output allowance (${mib(working + output)} MiB combined, ${mib(admission + output)} MiB required at admission). Use automatic output storage or raise the host memory limit.`
    : undefined;
}
