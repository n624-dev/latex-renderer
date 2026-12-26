interface ReleasePolicy {
  schemaVersion: 1;
  buildReceiptTransitionVersion: string;
  minimumSourceVersion: string;
  rollbackCompatible: boolean;
}
export type ReleaseBuildManifest = {
  version: string;
  buildReceiptTransitionVersion?: string;
  minimumSourceVersion?: string;
  minimumApplicationVersion?: string;
};
export function releaseBuildFields(
  policy: ReleasePolicy,
  version: string,
): Omit<ReleaseBuildManifest, "version">;
export function releaseBuildPolicy(manifest: ReleaseBuildManifest): {
  floor: string;
  transition?: true;
  requiredTransition?: string;
};
export function assertApplicationUpdatePath(
  manifest: ReleaseBuildManifest,
  installedVersion?: string,
): void;
export function serverDirectory(version: string): string;
export function managedRelease(version: string): boolean;
export function serverArchive(version: string): string;
export function serverAsset<T extends { name: string }>(
  assets: readonly T[],
  expected: string,
): T | null;
