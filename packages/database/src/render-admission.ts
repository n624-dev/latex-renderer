import { maintenanceMode } from "./maintenance.js";
import { statfsSync } from "node:fs";
import { AppError } from "@latex-renderer/shared";
import type { RendererDatabase } from "./index.js";
import {
  defaultMaxServiceAccountActiveJobs,
  defaultMaxUserActiveJobs,
} from "./runtime-settings.js";

type ShortageDatabase = Pick<
  RendererDatabase,
  "settings" | "shortageLimitMinutes"
>;
type AdmissionDatabase = ShortageDatabase &
  Pick<RendererDatabase, "jobs" | "readSnapshot">;

/** Without a Worker measurement for this long, an earlier wait or shortage is
 * neither continued nor assumed to last. */
export const resourceMeasurementGapMs = 120_000;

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
  if (maintenanceMode(db) !== "normal")
    throw new AppError(
      "MAINTENANCE",
      "New jobs are temporarily unavailable",
      503,
    );
}

/** The optional automatic limit. It is derived from the stored setting and the
 * last Worker measurement, so it needs no state of its own and never changes
 * the maintenance mode. It starts after an unbroken measured shortage and ends
 * with the first reading that does not confirm the shortage, or when readings
 * stop. It can only start again after the whole period. */
export function resourceShortageLimit(db: ShortageDatabase, now = Date.now()) {
  const configured = db.settings.value<unknown>(
    "resource_shortage_limit_minutes",
    db.shortageLimitMinutes,
  );
  const minutes = typeof configured === "number" ? configured : 0;
  if (!(minutes > 0)) return { minutes: 0, active: false, shortageSince: null };
  const measurement = db.settings.value<{
    checkedAt?: string;
    shortageSince?: string | null;
  } | null>("worker_admission", null);
  const measuredAt = Date.parse(measurement?.checkedAt ?? "");
  const shortageSince = measurement?.shortageSince ?? null;
  const age = now - measuredAt;
  if (shortageSince === null || !(age >= 0 && age <= resourceMeasurementGapMs))
    return { minutes, active: false, shortageSince: null };
  return {
    minutes,
    active: measuredAt - Date.parse(shortageSince) >= minutes * 60_000,
    shortageSince,
  };
}

/** Only for requests that add a Job. Replays and existing results return
 * before this check. */
export function assertNewJobsAccepted(db: ShortageDatabase): void {
  assertRenderAvailable(db);
  if (resourceShortageLimit(db).active)
    throw new AppError(
      "RESOURCE_SHORTAGE",
      "New jobs are temporarily not accepted because the server has been short of resources for some time. Accepted jobs stay queued. Try again later.",
      503,
    );
}

export function assertUserStorageQuota(
  db: AdmissionDatabase,
  userId: string,
  maxUserStorageBytes: number,
  requestedBytes: number,
): void {
  db.readSnapshot(() => {
    const maximum = db.settings.value(
      "max_user_storage_bytes",
      maxUserStorageBytes,
    );
    const enforced = db.jobs.storageBreakdownForUser(userId);
    const used = enforced.totalBytes;
    if (requestedBytes <= maximum - used) return;
    const { visible, quotaOnly } = db.jobs.describeStorageQuota(
      userId,
      enforced,
    );
    throw new AppError(
      "USER_STORAGE_QUOTA",
      "User storage quota is exhausted",
      429,
      { requestedBytes, used, maximum, visible, quotaOnly },
    );
  });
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
  assertNewJobsAccepted(db);
  if (
    db.jobs.countActive() >=
    db.settings.value("max_queue_length", limits.maxQueueLength)
  )
    throw new AppError("QUEUE_FULL", "Render queue is full", 503);
  if (
    db.jobs.countActiveForServiceAccount(serviceAccountId) >=
    db.settings.value(
      "max_service_account_active_jobs",
      defaultMaxServiceAccountActiveJobs,
    )
  )
    // The message is a fixed diagnostic catalog key; name the setting so an
    // operator can find where the limit comes from.
    throw new AppError(
      "ACCOUNT_QUEUE_LIMIT",
      "Service account pending job limit reached. Administrators can change the limit with the max_service_account_active_jobs runtime setting (default 5).",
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
