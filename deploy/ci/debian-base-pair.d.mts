export interface DebianPair {
  image: string;
  snapshot: string;
}
export function pinnedPair(sources: string[]): DebianPair;
export function snapshotTime(snapshot: string): number;
export function isConsistentPair(created: string[], snapshot: string): boolean;
export function packageIndexes(release: string): string;
export function candidateSnapshot(now?: Date): string;
export function formatStatus(status: {
  pinned: DebianPair;
  consistent: boolean;
  image: string;
  snapshot: string;
  packagesChanged: boolean;
}): string;
