import { statfsSync } from "node:fs";
import { AppError } from "@latex-renderer/shared";
import type { RendererDatabase } from "./index.js";
import { defaultMaxUserActiveJobs } from "./runtime-settings.js";

type AdmissionDatabase = Pick<RendererDatabase, "jobs" | "settings">;

export interface RenderStorageLimits {
  storageRoot?: string | undefined;
  minFreeStorageBytes?: number | undefined;
  readFreeStorageBytes?: ((storageRoot: string) => number) | undefined;
}

export interface RenderAdmissionLimits extends RenderStorageLimits {
  maxQueueLength: number;
  maxUserStorageBytes: number;
}

export function assertMinimumFreeStorage(
  storageRoot: string | undefined,
  minFreeBytes = 0,
  readFreeStorageBytes = availableStorageBytes,
): void {
  if (minFreeBytes === 0) return;
  if (storageRoot === undefined) throw new Error("Storage root is required");
  if (readFreeStorageBytes(storageRoot) < minFreeBytes)
    throw new AppError("STORAGE_PRESSURE", "Insufficient free storage", 503);
}

function availableStorageBytes(storageRoot: string): number {
  // Sample inside the synchronous registration transaction, after replay checks.
  const { bavail, bsize } = statfsSync(storageRoot);
  return bavail * bsize;
}

export function assertRenderAvailable(
  db: Pick<RendererDatabase, "settings">,
): void {
  if (db.settings.value<string>("maintenance_mode", "normal") !== "normal")
    throw new AppError(
      "MAINTENANCE",
      "New jobs are temporarily unavailable",
      503,
    );
}

export const storageCleanupGuidance = [
  "Review completed Jobs in History and delete only results you no longer need. Active processing and downloads can delay reclamation.",
  "For saved history, plan cleanup of selected unneeded revisions first. The latest, adopted, explicitly protected and reviewed revisions, a Draft's starting revision, and revisions linked to retained Job history are protected.",
  "Waiting alone will not free Source archives still referenced by saved revisions, Drafts, or Jobs. Cleanup can reclaim an archive after its last retaining reference is gone and its expiry and backup protection allow removal.",
].join(" ");

export function assertUserStorageQuota(
  db: AdmissionDatabase,
  userId: string,
  maxUserStorageBytes: number,
  requestedBytes: number,
): void {
  const maximum = db.settings.value(
    "max_user_storage_bytes",
    maxUserStorageBytes,
  );
  const used = db.jobs.storageUsageForUser(userId);
  if (requestedBytes <= maximum - used) return;
  const visible = db.jobs.storageBreakdownForUser(userId, true);
  throw new AppError(
    "USER_STORAGE_QUOTA",
    [
      `Storage quota reached. The request needs ${requestedBytes} more bytes. Quota usage is ${used} of ${maximum} bytes.`,
      `Visible usage in bytes: Source archives ${visible.sourceBytes}, Job artifacts ${visible.outputBytes}, legacy Job inputs ${visible.legacyJobSourceBytes}, Job output reservations ${visible.reservedOutputBytes}, preview reservations ${visible.previewReservationBytes}, Draft cache ${visible.draftCacheBytes}.`,
      storageCleanupGuidance,
    ].join(" "),
    429,
  );
}

// Keep the final check and the reservation in the same database transaction.
// The caller supplies the storage delta for this request (including output).
export function assertRenderAdmission(
  db: AdmissionDatabase,
  { userId, serviceAccountId }: { userId: string; serviceAccountId: string },
  limits: RenderAdmissionLimits,
  requestedBytes: number,
): void {
  assertMinimumFreeStorage(
    limits.storageRoot,
    limits.minFreeStorageBytes,
    limits.readFreeStorageBytes,
  );
  assertRenderAvailable(db);
  if (
    db.jobs.countActive() >=
    db.settings.value("max_queue_length", limits.maxQueueLength)
  )
    throw new AppError("QUEUE_FULL", "Render queue is full", 503);
  if (db.jobs.countActiveForServiceAccount(serviceAccountId) >= 5)
    throw new AppError(
      "ACCOUNT_QUEUE_LIMIT",
      "Service account pending job limit reached",
      429,
    );
  if (
    db.jobs.countActiveForUser(userId) >=
    db.settings.value("max_user_active_jobs", defaultMaxUserActiveJobs)
  )
    throw new AppError(
      "USER_QUEUE_LIMIT",
      "User pending job limit reached",
      429,
    );
  assertUserStorageQuota(
    db,
    userId,
    limits.maxUserStorageBytes,
    requestedBytes,
  );
}
