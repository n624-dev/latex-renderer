interface Options {
  releasesRoot: string;
  currentLink: string;
  statePath: string;
  uid?: number;
  now?: number;
}
export function assertInstallationSettled(
  journal?: string,
  held?: {
    primaryFd: number;
    legacyFd?: number;
  },
): Promise<void>;
export function assertRecoveryCollection(): Promise<void>;
export function validateLedger(value: unknown): {
  format: 1;
  previous: string | null;
  successful: { id: string; verifiedAt: number }[];
  deleting: { id: string; trash: string }[];
};
export function captureReleaseRetention(
  options: Options & { installationJournal?: string },
): Promise<{
  format: number;
  previous: string | null;
  successful: { id: string; verifiedAt: number }[];
}>;
export function collectReleases(
  options: Options & {
    releaseId: string;
    protectedIds?: string[];
    mountPaths?: string[];
    markVerified?: boolean;
    beforeCollection?: () => Promise<void>;
    checkpoint?: (
      phase: "deletion-recorded" | "trashed" | "deleted",
    ) => Promise<void>;
  },
): Promise<{ removed: number; retained: string[] }>;
export function collectHostReleaseArtifacts(
  releaseId?: string | null,
): Promise<unknown>;
export function collectHelperStages(options: {
  beforeCollection?: () => Promise<void>;
  root: string;
  uid?: number;
  mountPaths?: string[];
}): Promise<number>;
