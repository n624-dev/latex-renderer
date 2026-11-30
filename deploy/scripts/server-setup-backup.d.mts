import type {
  BackupArchive,
  BackupRetentionPolicy,
  BackupRetentionRun,
  planBackupRetention,
} from "./backup-retention.mjs";

export type SetupBackupRequest =
  | Record<string, never>
  | { create: true }
  | { policy: BackupRetentionPolicy; confirmation?: string };

export type SetupBackupReview = {
  status: "review" | "awaiting-backup";
  schedule: string;
  freeBytes: number;
  firstBackup: BackupArchive | null;
  candidates: BackupRetentionPolicy | null;
  proposedPlan: ReturnType<typeof planBackupRetention> | null;
  previewToken: string | null;
  backup?: { active: string; result: string };
};

export type SetupBackupResult =
  | SetupBackupReview
  | { status: "configured" }
  | {
      status: "confirmed";
      prune: Pick<BackupRetentionRun, "status" | "warnings">;
    };

export type SetupBackupRetention = (
  request: SetupBackupRequest,
) => Promise<SetupBackupResult>;

export function reviewSetupBackupRetention(
  request: SetupBackupRequest,
  adapters: {
    control(action: string, policy?: BackupRetentionPolicy): Promise<unknown>;
    save(policy: BackupRetentionPolicy, token: string): Promise<void>;
  },
): Promise<SetupBackupResult>;

export function writeInitialBackupRetention(
  databasePath: string,
  policy: BackupRetentionPolicy,
  previewToken: string,
): void;
