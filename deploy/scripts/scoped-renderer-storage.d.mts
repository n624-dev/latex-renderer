import type { BigIntStatsFs } from "node:fs";
export const rendererScopedRoot: string;
export const rendererScopedPool: string;
export const rendererScopedProfile: string;
export function btrfsOutputProfile(profile: unknown): unknown;
export function btrfsProfileIdentity(path: string): string;
export function verifyScopedRendererWorkspace(
  storage: ScopedStorage,
  root?: string,
  currentDevice?: boolean,
): unknown;
export function verifyBtrfsOutputProfile(
  storage: ScopedStorage,
  basePath: string,
): void;
export type ScopedOutputMode = "zfs-quota" | "btrfs-quota" | "external-storage";
export type StorageAccounting =
  | "zfs-project-async"
  | "zfs-dataset"
  | "btrfs-simple"
  | "btrfs-referenced"
  | "filesystem-capacity";
export interface ScopedStorage {
  device: string;
  inode: string;
  filesystem: string;
  magic: string;
  filesystemId: { location: string; source: string };
  workspaceInode: string;
  operatorStorage: boolean;
  directoryConfirmed: boolean;
  baseProfileHash?: string;
  outputProfileHash?: string;
  quota:
    | { kind: "none" | "filesystem-capacity" }
    | { kind: "project"; project: string }
    | { kind: "btrfs"; uuid: string; subvolume: string }
    | { kind: "zfs-dataset"; bytes: string }
    | {
        kind: "zfs-project";
        project: string;
        bytes: string | null;
        objects: string | null;
        datasetBytes: string | null;
      };
}
export interface ScopedEffectiveness {
  byteLimitEffective: boolean;
  fileCountLimitEffective: boolean;
  byteLimitScope: "shared-storage" | null;
  fileCountLimitScope: "shared-inode-budget" | null;
  storageByteLimit: string | null;
  storageObjectLimit: string | null;
  accounting: StorageAccounting | null;
  limitWarning: string | null;
  limitsDelayed?: boolean;
}
export function filesystemMagic(stat: Pick<BigIntStatsFs, "type">): string;
export function rendererOutputFilesystem(path?: string): string | null;
export function inspectScopedRendererStorage(
  mode: ScopedOutputMode,
  root?: string,
): Omit<ScopedStorage, "workspaceInode">;
export function verifyScopedRendererStorage(
  storage: ScopedStorage,
  maximumBytes: number,
  maximumFiles: number,
  root?: string,
): ScopedEffectiveness;
export function scopedOutputEffectiveness(
  limits: {
    bytes: bigint | null;
    files: bigint | null;
    objects: bigint | null;
    accounting: StorageAccounting | null;
  },
  maximumBytes: number,
  maximumFiles: number,
): ScopedEffectiveness;
export function btrfsOutputLimit(
  identity: { uuid: string; subvolume: string },
  read?: (path: string, encoding: "utf8") => string,
): { bytes: bigint; accounting: StorageAccounting };
export function zfsOutputLimits(
  properties: Record<string, string | null | undefined>,
): {
  bytes: bigint | null;
  projectBytes: bigint | null;
  projectObjects: bigint | null;
};

export const PROJECT_LIMITS_DELAYED: "ERR_PROJECT_LIMITS_DELAYED";
export function readProjectHardLimits(
  pool: string,
  project: string | number,
): { bytes: bigint | null; files: bigint | null };
export function projectIdentity(path: string): string | null;
