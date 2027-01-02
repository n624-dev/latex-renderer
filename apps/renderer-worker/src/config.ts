import type { RenderFont } from "./render-fonts.js";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  readRendererOutputState,
  rendererOutputDiskLocation,
  rendererScopedDiskLocation,
  rendererOutputSettings,
  rendererOutputRuntimeState,
  rendererOutputProfile,
  rendererOutputPools,
  readRendererOutputAllocations,
  type RendererOutputPool,
  type RendererOutputState,
  tmpfsOutputMemory,
} from "../../../deploy/scripts/renderer-output-settings.mjs";
import {
  psiLimitEnvironment,
  type PsiLimit,
  type PsiResource,
} from "../../../packages/server-setup-core/src/psi-limit.mjs";
import type { ScopedStorage } from "../../../deploy/scripts/scoped-renderer-storage.mjs";
import {
  boundedIntegerEnvironment,
  loadResourceLimits,
  positiveBytesEnvironment,
  positiveDurationEnvironment,
  positiveIntegerEnvironment,
  type ResourceLimits,
} from "@latex-renderer/shared";

export interface WorkerConfig extends ResourceLimits {
  // Trusted wiring only. No production setting enables this during validation.
  iconApiUid?: number;
  // Bound to the local API account by the service entry point.
  fontInspection?: { apiUid: number; familyIntake?: boolean };
  renderFonts?: readonly RenderFont[];
  reproducibilityEpoch?: number;
  databasePath: string;
  storageRoot: string;
  image: string;
  workerId: string;
  healthFile?: string;
  rendererEnvironmentFile?: string;
  hostRuntimeRoot?: string;
  keepPreviewRuntimes?: boolean;
  imageManagerStatePath?: string;
  runtimeActivationJournal?: string;
  seccompProfile: string;
  apparmorProfile: string | undefined;
  maxOutputBytes: number;
  maxOutputFileCount: number;
  maxOutputDirectoryCount: number;
  /** Worker-listed directories of this Job's validated Source, relative to
   * its root. The renderer mirrors them beneath the output root before TeX
   * runs, so they do not count toward maxOutputDirectoryCount. */
  outputSourceDirectories?: ReadonlySet<string>;
  outputDisk?: {
    blocks: number;
    inodes: number;
    pool?: string;
    filesystem?: "ext4" | "xfs";
    inode?: string | undefined;
    project?: number | undefined;
    scoped?: ScopedStorage;
  };
  outputMonitored?: true;
  outputTmpfs?: true;
  outputState?: RendererOutputState;
  outputPools?: RendererOutputPool[];
  outputLockFd?: number;
  outputVerificationFailed?: (reason: string) => void;
  maxLogBytes: number;
  maxSvgObjects: number;
  maxSvgBytes: number;
  maxSvgTotalBytes: number;
  svgConversionTimeoutSeconds: number;
  containerUid: number;
  containerGid: number;
  jobTimeoutMs: number;
  minimumAvailableMemoryBytes?: number;
  admissionWaitTimeoutMs?: number;
  /** PSI full avg10 percentages at which new work waits. */
  psiLimits?: Readonly<Record<PsiResource, PsiLimit>>;
  /** The daemon's data directory, once the daemon has reported it. */
  dockerStorageRoot?: string;
  /** Worker-selected per-Job cap; never supplied by the document/client. */
  containerMemoryBytes?: number;
  /** Administrator-selected RAM ceiling, allocated on demand, not reserved. */
  maximumMemoryBytes?: number;
  /** Additional swap allowance; zero preserves the no-swap default. */
  maximumSwapBytes?: number;
  observeContainerMemory?: (containerName: string, peakBytes: number) => void;
  /** Receives the cgroup directory that holds a verified render container. */
  observeContainerCgroup?: (directory: string) => void;
  /** Collects counters for the metrics output of this host. Off by default. */
  metricsEnabled?: boolean;
  /** Receives the kernel's OOM kill count of a finished render container. */
  observeContainerOomKills?: (count: number) => void;
  artifactRetentionHours?: number;
  maxUserStorageBytes?: number;
  minFreeStorageBytes?: number;
  sourceTreeMaxBytes?: number;
  sourceTreeUserMaxBytes?: number;
  sourceTreeTtlMs?: number;
  draftWorkCacheBytes?: number;
  draftPreviewSupersedeAfterMs?: number;
  diagnostic?: (record: Readonly<Record<string, unknown>>) => void;
}

export function loadWorkerConfig(
  state = readRendererOutputState(),
  allocations = readRendererOutputAllocations(),
): WorkerConfig {
  const storageRoot = required("STORAGE_ROOT");
  const { outputDisk, configuredMode, ...output } = rendererOutputSettings(
    process.env,
  );
  const prepared = rendererOutputRuntimeState(process.env, state);
  const diskLocation =
    rendererScopedDiskLocation(prepared) ??
    rendererOutputDiskLocation(prepared, storageRoot);
  const imageManagerRoot =
    process.env.IMAGE_MANAGER_STATE_ROOT ??
    "/var/lib/latex-renderer-image-manager";
  const config: WorkerConfig = {
    ...loadResourceLimits(process.env),
    ...output,
    ...(outputDisk &&
      diskLocation && { outputDisk: { ...outputDisk, ...diskLocation } }),
    ...(prepared.backend === "monitored" && { outputMonitored: true }),
    outputState: {
      ...prepared,
      configuredMode,
      profile: rendererOutputProfile(process.env),
      preparedAt: prepared.lastVerification?.at ?? null,
    },
    outputPools: rendererOutputPools(state, storageRoot, allocations),
    databasePath: required("DATABASE_PATH"),
    storageRoot,
    image: required("RENDERER_IMAGE"),
    keepPreviewRuntimes:
      process.env.IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES !== "false",
    ...(process.env.WORKER_HEALTH_FILE
      ? {
          healthFile: process.env.WORKER_HEALTH_FILE,
          rendererEnvironmentFile: "/etc/latex-renderer/renderer.env",
          hostRuntimeRoot: "/opt/latex-renderer/host-runtime",
          imageManagerStatePath: join(imageManagerRoot, "state.json"),
          runtimeActivationJournal: join(
            imageManagerRoot,
            "activation-journal.json",
          ),
        }
      : {}),
    workerId: process.env.WORKER_ID ?? `worker_${randomUUID()}`,
    seccompProfile: required("RENDERER_SECCOMP_PROFILE"),
    apparmorProfile: optional("RENDERER_APPARMOR_PROFILE"),
    maxLogBytes: positiveBytesEnvironment(
      process.env,
      "MAX_LOG_BYTES",
      10 * 1024 * 1024,
    ),
    maxSvgObjects: positiveIntegerEnvironment(
      process.env,
      "MAX_SVG_OBJECTS",
      200,
    ),
    maxSvgBytes: positiveBytesEnvironment(
      process.env,
      "MAX_SVG_BYTES",
      10 * 1024 * 1024,
    ),
    maxSvgTotalBytes: positiveBytesEnvironment(
      process.env,
      "MAX_SVG_TOTAL_BYTES",
      100 * 1024 * 1024,
    ),
    svgConversionTimeoutSeconds: positiveDurationEnvironment(
      process.env,
      "SVG_CONVERSION_TIMEOUT_SECONDS",
      120,
      86400,
    ),
    containerUid: boundedIntegerEnvironment(
      process.env,
      "RENDERER_CONTAINER_UID",
      10000,
      0,
      2147483647,
    ),
    containerGid: boundedIntegerEnvironment(
      process.env,
      "RENDERER_CONTAINER_GID",
      10000,
      0,
      2147483647,
    ),
    jobTimeoutMs:
      positiveDurationEnvironment(
        process.env,
        "RENDERER_JOB_TIMEOUT_SECONDS",
        420,
        86400,
      ) * 1000,
    artifactRetentionHours: positiveIntegerEnvironment(
      process.env,
      "ARTIFACT_RETENTION_HOURS",
      24,
    ),
    maxUserStorageBytes: positiveBytesEnvironment(
      process.env,
      "MAX_USER_STORAGE_BYTES",
      1024 * 1024 * 1024,
    ),
    minFreeStorageBytes: positiveBytesEnvironment(
      process.env,
      "MIN_FREE_STORAGE_BYTES",
      5 * 1024 * 1024 * 1024,
    ),
    sourceTreeMaxBytes: boundedIntegerEnvironment(
      process.env,
      "SOURCE_TREE_MAX_BYTES",
      64 * 1024 ** 2,
      0,
      1024 ** 3,
    ),
    sourceTreeUserMaxBytes: boundedIntegerEnvironment(
      process.env,
      "SOURCE_TREE_USER_MAX_BYTES",
      32 * 1024 ** 2,
      0,
      1024 ** 3,
    ),
    sourceTreeTtlMs:
      boundedIntegerEnvironment(
        process.env,
        "SOURCE_TREE_TTL_SECONDS",
        21600,
        60,
        86400,
      ) * 1000,
    draftWorkCacheBytes: boundedIntegerEnvironment(
      process.env,
      "DRAFT_WORK_CACHE_BYTES",
      0,
      0,
      256 * 1024 ** 2,
    ),
    draftPreviewSupersedeAfterMs:
      boundedIntegerEnvironment(
        process.env,
        "DRAFT_PREVIEW_SUPERSEDE_AFTER_SECONDS",
        30,
        0,
        86400,
      ) * 1000,
    minimumAvailableMemoryBytes: positiveBytesEnvironment(
      process.env,
      "RENDERER_MIN_AVAILABLE_MEMORY_BYTES",
      1152 * 1024 * 1024,
    ),
    maximumMemoryBytes: positiveBytesEnvironment(
      process.env,
      "RENDERER_MEMORY_MAX_BYTES",
      1024 ** 3,
    ),
    maximumSwapBytes: boundedIntegerEnvironment(
      process.env,
      "RENDERER_SWAP_MAX_BYTES",
      0,
      0,
      Number.MAX_SAFE_INTEGER,
    ),
    admissionWaitTimeoutMs:
      positiveDurationEnvironment(
        process.env,
        "RENDERER_ADMISSION_WAIT_SECONDS",
        900,
        86400,
      ) * 1000,
    psiLimits: {
      memory: psiLimitEnvironment(process.env, "memory"),
      io: psiLimitEnvironment(process.env, "io"),
    },
    metricsEnabled: process.env.RENDERER_METRICS_ENABLED === "true",
  };
  if (config.containerUid === 0 || config.containerGid === 0)
    throw new Error("Renderer container UID and GID must both be non-zero");
  const memory = config.maximumMemoryBytes ?? 1024 ** 3;
  const swap = config.maximumSwapBytes ?? 0;
  const outputMemory = rendererOutputMemory(config);
  if (
    memory < 128 * 1024 ** 2 ||
    memory % (64 * 1024 ** 2) !== 0 ||
    swap % (64 * 1024 ** 2) !== 0 ||
    !Number.isSafeInteger(memory + swap + outputMemory) ||
    !Number.isSafeInteger(
      (config.minimumAvailableMemoryBytes ?? 0) + outputMemory,
    )
  )
    throw new Error(
      "Renderer RAM/swap limits must use 64MiB units; RAM must be at least 128MiB and the total must be a safe integer",
    );
  if (
    (config.sourceTreeUserMaxBytes ?? 0) > (config.sourceTreeMaxBytes ?? 0) &&
    config.sourceTreeMaxBytes !== 0
  )
    throw new Error(
      "SOURCE_TREE_USER_MAX_BYTES must not exceed SOURCE_TREE_MAX_BYTES",
    );
  if (
    rendererRuntimeDigest(config.image) === null &&
    process.env.ALLOW_MUTABLE_RENDERER_IMAGE !== "true"
  )
    throw new Error(
      "RENDERER_IMAGE must be an image ID or registry digest; mutable tags are forbidden",
    );
  return config;
}

export function rendererOutputMemory(config: WorkerConfig): number {
  if (config.outputTmpfs !== true) return 0;
  // Cover tmpfs's page rounding on every supported host architecture.
  return tmpfsOutputMemory(config.maxOutputBytes);
}
function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.length === 0)
    throw new Error(`${name} is required`);
  return value;
}
function optional(name: string): string | undefined {
  const value = process.env[name];
  return value === undefined || value.length === 0 ? undefined : value;
}
export function rendererRuntimeDigest(image: string): string | null {
  return /(?:^|@)(sha256:[a-f0-9]{64})$/.exec(image)?.[1] ?? null;
}
