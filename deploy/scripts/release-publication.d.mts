export function publishRelease(options: {
  source: string;
  releaseId: string;
  releasesRoot: string;
  journalRoot: string;
  uid?: number;
  gid?: number;
  copy?: (source: string, destination: string) => Promise<void>;
  checkpoint?: (
    phase: "journal-durable" | "copy-durable" | "published",
  ) => Promise<void>;
}): Promise<{ releaseId: string; reused: boolean }>;
export function collectReleasePublications(options: {
  beforeCollection?: () => Promise<void>;
  releasesRoot: string;
  journalRoot: string;
  uid?: number;
  now?: number;
}): Promise<number>;
export function verifyPublishedRelease(
  target: string,
  releaseId: string,
): Promise<void>;
export function assertRollbackPublication(
  target: string,
  releaseId: string,
  uid?: number,
): Promise<void>;
