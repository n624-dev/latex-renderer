import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  boundedIntegerEnvironment,
  loadResourceLimits,
  positiveBytesEnvironment,
  positiveDurationEnvironment,
  positiveIntegerEnvironment,
  type ResourceLimits,
} from "@latex-renderer/shared";

export interface WorkerConfig extends ResourceLimits {
  reproducibilityEpoch?: number;
  databasePath: string;
  storageRoot: string;
  image: string;
  workerId: string;
  healthFile?: string;
  hostRuntimeRoot?: string;
  runtimeActivationJournal?: string;
  imageManagerStatePath?: string;
  seccompProfile: string;
  apparmorProfile: string | undefined;
  maxOutputBytes: number;
  maxOutputFileCount: number;
  maxOutputDirectoryCount: number;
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
  /** Worker-selected per-Job cap; never supplied by the document/client. */
  containerMemoryBytes?: number;
  /** Administrator-selected RAM ceiling, allocated on demand, not reserved. */
  maximumMemoryBytes?: number;
  /** Additional swap allowance; zero preserves the no-swap default. */
  maximumSwapBytes?: number;
  observeContainerMemory?: (containerName: string, peakBytes: number) => void;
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

export function loadWorkerConfig(): WorkerConfig {
  const imageManagerRoot = process.env.IMAGE_MANAGER_STATE_ROOT ?? "/var/lib/latex-renderer/image-manager";
  const config: WorkerConfig = {
    ...loadResourceLimits(process.env),
    databasePath: required("DATABASE_PATH"),
    storageRoot: required("STORAGE_ROOT"),
    image: required("RENDERER_IMAGE"),
    ...(process.env.WORKER_HEALTH_FILE
      ? {
          healthFile: process.env.WORKER_HEALTH_FILE,
          hostRuntimeRoot: "/opt/latex-renderer/host-runtime",
          runtimeActivationJournal: join(imageManagerRoot, "activation-journal.json"),
          imageManagerStatePath: join(imageManagerRoot, "state.json"),
        }
      : {}),
    workerId: process.env.WORKER_ID ?? `worker_${randomUUID()}`,
    seccompProfile: required("RENDERER_SECCOMP_PROFILE"),
    apparmorProfile: optional("RENDERER_APPARMOR_PROFILE"),
    maxOutputBytes: positiveBytesEnvironment(
      process.env,
      "MAX_OUTPUT_BYTES",
      200 * 1024 * 1024,
    ),
    maxOutputFileCount: positiveIntegerEnvironment(
      process.env,
      "MAX_OUTPUT_FILE_COUNT",
      2000,
    ),
    maxOutputDirectoryCount: positiveIntegerEnvironment(
      process.env,
      "MAX_OUTPUT_DIRECTORY_COUNT",
      200,
    ),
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
  };
  if (config.containerUid === 0 || config.containerGid === 0)
    throw new Error("Renderer container UID and GID must both be non-zero");
  const memory = config.maximumMemoryBytes ?? 1024 ** 3;
  const swap = config.maximumSwapBytes ?? 0;
  if (
    memory < 128 * 1024 ** 2 ||
    memory % (64 * 1024 ** 2) !== 0 ||
    swap % (64 * 1024 ** 2) !== 0 ||
    !Number.isSafeInteger(memory + swap)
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
