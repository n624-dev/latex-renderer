import type { PsiLimit } from "../../packages/server-setup-core/src/psi-limit.mjs";

export const resourceSampleMaxAgeMs: number;
export const psiValueMaxAgeMs: number;
export const psiFailureHoldMs: number;
export const psiReleaseRatio: number;
export const admissionFreshMs: number;

export type PsiReading =
  { status: "ok"; percent: number } | { status: "unsupported" | "failed" };
export type StorageRole = "data" | "docker";
export interface CgroupReading {
  status: "ok" | "unidentified" | "unsupported" | "failed";
  limitBytes: number | null;
  availableBytes: number | null;
  highBytes: number | null;
  memoryPsiPercent: number | null;
  ioPsiPercent: number | null;
  oomKills: number | null;
}
export interface StorageReading {
  roles: StorageRole[];
  status: "ok" | "failed";
  totalBytes: number | null;
  availableBytes: number | null;
  availableInodes: number | null;
  writable: boolean | null;
}
export interface HostResources {
  memory: {
    availableBytes: number | null;
    totalBytes: number | null;
    swapTotalBytes: number | null;
  };
  memoryPsi: PsiReading;
  ioPsi: PsiReading;
  cgroup: CgroupReading;
  storage: StorageReading[];
}
export interface StorageLocation {
  role: StorageRole;
  path: string;
  checkWritable?: boolean;
}
export function parsePsiFull(text: string): number | undefined;
export function readContainerCgroup(
  parent: string | undefined,
  options?: { root?: string; readFile?: (path: string) => string },
): CgroupReading;
export function readStorage(
  locations: readonly StorageLocation[],
  fs?: {
    accessSync(path: string, mode: number): void;
    statSync(path: string): { dev: number };
    statfsSync(path: string): {
      blocks: number;
      bsize: number;
      bavail: number;
      files: number;
      ffree: number;
    };
  },
): StorageReading[];
export function readHostResources(options?: {
  proc?: string;
  cgroupRoot?: string;
  containerParent?: string | undefined;
  storage?: readonly StorageLocation[];
  readFile?: (path: string) => string;
}): HostResources;

export type ResourceWaitReason =
  | "memory_low"
  | "memory_pressure"
  | "io_pressure"
  | "storage_low"
  | "storage_unavailable"
  | "metrics_unavailable";
export interface ResourceNeed {
  memoryBytes: number;
  storage?: Partial<Record<StorageRole, { bytes: number; inodes: number }>>;
}
export interface PsiAssessment {
  result: "met" | "blocked" | "off" | "unsupported" | "unknown" | "unverified";
  status: PsiReading["status"];
  percent: number | null;
  limit: PsiLimit;
  measuredAt: string | null;
  failingSince?: string;
}
export interface ResourceAssessment {
  state: "ready" | ResourceWaitReason;
  /** Every unmet condition, in the order used to select `state`. */
  reasons: ResourceWaitReason[];
  checkedAt: string;
  memory: HostResources["memory"] & {
    result: "met" | "blocked" | "unknown";
    requiredBytes: number;
  };
  memoryPsi: PsiAssessment;
  ioPsi: PsiAssessment;
  cgroup: CgroupReading & { result: "met" | "blocked" | "unverified" };
  storage: (StorageReading & {
    result: "met" | "blocked" | "unavailable" | "unverified";
    requiredBytes: number;
    requiredInodes: number;
  })[];
}
export interface ResourceMonitor {
  /** Reads again unless the current reading is younger than maxAgeMs. Returns
   * whether it read. */
  sample(maxAgeMs?: number): boolean;
  assess(need: ResourceNeed): ResourceAssessment;
}
export function createResourceMonitor(options: {
  read: () => HostResources;
  limits: () => { memory: PsiLimit; io: PsiLimit };
  now?: () => number;
  previous?:
    Partial<Pick<ResourceAssessment, "memoryPsi" | "ioPsi">> | null | undefined;
}): ResourceMonitor;

export interface ResourceFinding {
  code:
    | "start_memory_exceeds_host"
    | "start_memory_exceeds_cgroup"
    | "render_memory_exceeds_host"
    | "start_memory_below_render_limit"
    | "swap_missing"
    | "free_storage_exceeds_capacity"
    | "memory_psi_relaxed"
    | "io_psi_relaxed";
  severity: "blocking" | "warning";
  requiredBytes?: number;
  totalBytes?: number;
}
/** The stored measurement. Only administrators can read it. */
export interface AdmissionSnapshot extends ResourceAssessment {
  /** When the current wait began, or null while work can start. */
  blockedSince: string | null;
  /** When the current shortage was first measured, or null if the last reading
   * did not confirm one. Unreadable values are not a shortage. */
  shortageSince: string | null;
  availableBytes: number | null;
  requiredBytes: number;
  containerMemoryBytes: number;
  findings: ResourceFinding[];
}
export type AdmissionStatus = Omit<
  AdmissionSnapshot,
  "availableBytes" | "requiredBytes" | "shortageSince"
> & {
  fresh: boolean;
  ageSeconds: number;
  waitSeconds: number | null;
};
export function admissionStatus(
  snapshot: Partial<AdmissionSnapshot> | null | undefined,
  now?: number,
): AdmissionStatus | null;
export function reviewResourceSettings(
  settings: {
    startMemoryBytes: number;
    maximumMemoryBytes: number;
    maximumSwapBytes: number;
    minFreeStorageBytes: number;
    psi: { memory: PsiLimit; io: PsiLimit };
  },
  host: {
    totalBytes: number | null;
    swapTotalBytes: number | null;
    cgroupLimitBytes?: number | null;
    storageTotalBytes?: number | null;
  },
): ResourceFinding[];
