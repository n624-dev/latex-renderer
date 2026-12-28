export function protectBackupSources<T extends { id: string }>(
  directory: string | undefined,
  snapshot: () => T[] | Promise<T[]>,
): Promise<{ sources: T[]; release(): Promise<void> }>;
export function claimUnprotectedSources<T>(
  directory: string | undefined,
  claim: (protectedSourceIds: string[]) => T[],
): Promise<T[]>;
export function withBackupProtection<T>(
  directory: string | undefined,
  use: (ids: ReadonlySet<string> | null) => T,
): Promise<T>;
export function withBackupSourceProtection<T>(
  directory: string | undefined,
  use: (protectedSourceIds: ReadonlySet<string> | null) => T,
): Promise<T>;
export function withBackupFontProtection<T>(
  directory: string | undefined,
  use: (ids: ReadonlySet<string>) => T,
): Promise<T | undefined>;
export function protectBackupFiles<T>(
  directory: string | undefined,
  snapshot: () => T | Promise<T>,
  fileIds: (files: T) => string[],
): Promise<{ files: T; release(): Promise<void> }>;
