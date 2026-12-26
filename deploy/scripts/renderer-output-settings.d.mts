import type { RendererOutputMode } from "../../packages/server-setup-core/src/output-mode.mjs";
import type {
  ScopedOutputMode,
  ScopedStorage,
  StorageAccounting,
} from "./scoped-renderer-storage.mjs";

export const rendererOutputVolume: string;
export const rendererOutputLock: string;
export const rendererOutputPool: string;
export const rendererOutputBlockSize: number;
export const rendererOutputStatePath: string;
export const rendererOutputAllocationPath: string;
export const rendererOutputProjectName: string;
export const tmpfsOutputWarning: string;
export const rendererOutputModeHelp: readonly string[];
export type RendererOutputBackend =
  | "ext4-loop"
  | "ext4-project"
  | "xfs-project"
  | "tmpfs"
  | "monitored"
  | ScopedOutputMode
  | "unavailable";
export type RendererOutputReason =
  | "backend-unavailable"
  | "preparation-required"
  | "no-automatic-backend"
  | "automatic-alternative"
  | "limits-lost"
  | "probe-failed";
export interface OutputVerification {
  result: "verified" | "failed" | "pending" | "monitoring";
  at: string | null;
  source: "host" | "worker" | null;
}
export interface OutputEffectiveness {
  byteLimitEffective: boolean;
  fileCountLimitEffective: boolean;
}
export interface RendererOutputState {
  backend: RendererOutputBackend;
  configuredMode?: RendererOutputMode;
  filesystem?: string | null;
  pool?: string;
  project?: number;
  inode?: string;
  byteLimitEffective?: boolean;
  fileCountLimitEffective?: boolean;
  lastVerification?: OutputVerification;
  fallbackReason?: string;
  reasonCode?: RendererOutputReason;
  profile?: string;
  preparedAt?: string | null;
  scoped?: ScopedStorage;
  byteLimitScope?: "shared-storage" | "per-stage" | null;
  fileCountLimitScope?: "shared-inode-budget" | null;
  storageByteLimit?: string | null;
  storageObjectLimit?: string | null;
  accounting?: StorageAccounting | null;
  limitWarning?: string | null;
  loopAllocation?: RendererOutputState;
  projectAllocation?: RendererOutputState;
  scopedAllocation?: RendererOutputState;
}
export interface RendererOutputPool {
  pool: string;
  filesystem: string;
  project?: number | undefined;
  inode?: string | undefined;
  scoped?: ScopedStorage;
}
export type RendererOutputAllocations = Pick<
  RendererOutputState,
  "loopAllocation" | "projectAllocation" | "scopedAllocation"
>;
export function readRendererOutputAllocations(
  path?: string,
): RendererOutputAllocations | null;
export function rendererOutputPools(
  state: RendererOutputState | null,
  storage: string,
  saved?: RendererOutputAllocations | null,
): RendererOutputPool[];
export interface RendererOutputStatus extends OutputEffectiveness {
  backend: RendererOutputBackend | "pending";
  label: string;
  enforced: boolean | null;
  configuredMode: RendererOutputMode;
  effectiveMode: Exclude<RendererOutputMode, "auto"> | null;
  filesystem: string | null;
  byteLimitScope: "shared-storage" | "per-stage" | null;
  storageByteLimit: string | null;
  storageObjectLimit: string | null;
  accounting: StorageAccounting | null;
  fileCountLimitScope: "shared-inode-budget" | null;
  protection: "full" | "partial" | "monitoring-only";
  lastVerification: OutputVerification;
  fallbackReason: string | null;
  reasonCode: RendererOutputReason | null;
  warning?: string;
}
export function readRendererOutputState(
  path?: string,
): RendererOutputState | null;
export function rendererOutputStatus(
  state: RendererOutputState | null,
  configuredMode?: RendererOutputMode,
): RendererOutputStatus;
export function rendererOutputDiskLocation(
  state: RendererOutputState | null,
  storage: string,
):
  | {
      pool: string;
      filesystem: "ext4" | "xfs";
      inode?: string | undefined;
      project?: number | undefined;
    }
  | undefined;
export function isScopedOutput(mode: unknown): mode is ScopedOutputMode;
export function rendererScopedDiskLocation(
  state: RendererOutputState | null,
): { pool: string; scoped: ScopedStorage } | undefined;
export function rendererOutputRuntimeState(
  environment?: NodeJS.ProcessEnv,
  state?: RendererOutputState | null,
): RendererOutputState;
export function rendererOutputReportedState(
  environment: NodeJS.ProcessEnv,
  worker?: RendererOutputState,
  state?: RendererOutputState | null,
): RendererOutputState;
export function rendererOutputProfile(environment: NodeJS.ProcessEnv): string;
export function rendererOutputFilesystem(path?: string): string | null;
export function verifyRendererOutputQuota(
  path: string,
  limits: {
    blocks: number;
    inodes: number;
    filesystem?: "ext4" | "xfs";
    inode?: string | undefined;
    project?: number | undefined;
  },
  sealed?: boolean,
): OutputEffectiveness;
export function tmpfsOutputMemory(bytes: number): number;
export function tmpfsOutputPreflight(
  environment: NodeJS.ProcessEnv,
  memoryLimit: number,
): string | undefined;
export function rendererOutputSettings(environment: NodeJS.ProcessEnv): {
  configuredMode: RendererOutputMode;
  maxOutputBytes: number;
  maxOutputFileCount: number;
  maxOutputDirectoryCount: number;
  outputDisk?: { blocks: number; inodes: number };
  outputTmpfs?: true;
};
