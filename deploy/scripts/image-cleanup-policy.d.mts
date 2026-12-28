export function retainedPreviewRuntimeIds(
  databasePath: string,
  keepPreviewRuntimes?: boolean,
): Set<string>;
export function imageCleanupProbeInterval(idle: {
  enabled: boolean;
  timeoutMs: number;
}): number;
export function imageCleanupPolicy(
  environment: Record<string, string | undefined>,
): {
  keepPreviewRuntimes: boolean;
  intervalHours: number;
  retentionHours: number;
  cacheMaxGiB: number;
};
export function eligibleManagedImage(
  info: {
    Id?: string;
    Created?: string;
    Config?: { Labels?: Record<string, string> };
  },
  protectedIds: Set<string>,
  retentionHours: number,
  now?: number,
): boolean;
