import { fontOperationEvidence } from "./font-notifications.js";
import { observeStatus } from "./audit-operations.js";
import {
  assertMinimumFreeStorage,
  SignInRequests,
} from "@latex-renderer/database";
import { AppError } from "@latex-renderer/shared";
import { z } from "zod";
import { compareReleaseVersions } from "../../../../deploy/scripts/release-version.mjs";
import type { AdminDependencies } from "../types.js";
import { Notifications, type Observations } from "./notifications.js";
import { backupDetails } from "./notification-transport.js";
import { AdminSystemService } from "./system.js";
import { recordPolicyEvents } from "./update-manager.js";

const updateState = z.object({
  policy: z.object({ mode: z.enum(["notify", "automatic"]) }),
  policyReason: z.string().nullish(),
  installed: z.object({ version: z.string() }).nullish(),
  available: z
    .object({ version: z.string(), installable: z.boolean().optional() })
    .nullish(),
  lastOperationOutcome: z.string().nullish(),
  lastError: z.string().nullable(),
  persistenceError: z.string().nullish(),
  activeOperationId: z.string().nullable(),
  updater: z
    .object({ status: z.enum(["ready", "activating", "unavailable"]) })
    .optional(),
});

export function updateSignals(value: unknown): Observations {
  const parsed = updateState.safeParse(value);
  if (!parsed.success) return { updater_unavailable: true };
  const state = parsed.data;
  const blockedRelease =
    state.available?.installable === false &&
    (!state.installed ||
      compareReleaseVersions(state.available.version, state.installed.version) >
        0);
  return {
    updater_unavailable: state.updater
      ? state.updater.status === "unavailable"
      : undefined,
    update_failed: state.persistenceError
      ? true
      : state.activeOperationId
        ? undefined
        : Boolean(
            state.lastError ||
            state.lastOperationOutcome === "failed" ||
            state.lastOperationOutcome === "interrupted",
          ),
    update_withheld:
      blockedRelease ||
      (state.policy.mode === "notify" &&
        (state.policyReason === "preflight" ||
          state.policyReason === "rollback")),
  };
}

const imageState = z.object({
  lastApplyError: z.string().nullable(),
  activeOperationId: z.string().nullable(),
  replacementWithheld: z.boolean().optional(),
  operationFailed: z.boolean().optional(),
  runningAffectedImage: z.object({}).optional(),
  unresolvedAdvisoryApplicability: z.object({}).optional(),
  updatePolicy: z
    .object({
      lastSecurityCheckStatus: z.string().optional(),
      securityAutoUpdateStatus: z.string().optional(),
    })
    .optional(),
});

export function imageSignals(value: unknown): Observations {
  const state = imageState.parse(value);
  const automatic = state.updatePolicy?.securityAutoUpdateStatus;
  const status = state.updatePolicy?.lastSecurityCheckStatus ?? automatic;
  const affected = Boolean(state.runningAffectedImage) || status === "affected";
  const checked =
    status === "no-applicable-advisory" || status === "security-update-applied";
  const unknown =
    Boolean(state.unresolvedAdvisoryApplicability) ||
    status === "base-unidentified" ||
    status === "advisory-check-failed";
  return {
    image_failed: state.activeOperationId
      ? undefined
      : (state.operationFailed ?? Boolean(state.lastApplyError)) ||
        status === "security-update-failed",
    image_withheld:
      automatic === "paused-for-downgrade" ? true : state.replacementWithheld,
    security_fix_missing: affected
      ? true
      : checked && !unknown
        ? false
        : undefined,
    security_check_failed: unknown
      ? true
      : checked || affected
        ? false
        : undefined,
  };
}

const backupUnit = z.object({ active: z.string(), result: z.string() });
const retention = z.object({
  latestBackup: z.object({ modifiedAt: z.iso.datetime() }).nullable(),
  schedule: z.string(),
});

export function backupSignals(value: unknown): Observations {
  const { automaticVerification, verificationOutcome, latestVerification } = z
    .object({
      automaticVerification: z.unknown().optional(),
      verificationOutcome: z.unknown().optional(),
      latestVerification: z
        .object({ verifiedAt: z.iso.datetime() })
        .nullish()
        .catch(undefined),
    })
    .parse(value);
  const signals = creationSignals(value);
  if (automaticVerification === "no_key" || automaticVerification === "unknown")
    return signals;
  if (verificationOutcome === "failed" || verificationOutcome === "succeeded")
    signals.verificationFailed = verificationOutcome === "failed";
  if (verificationOutcome === "succeeded" && latestVerification)
    signals.verifiedAt = latestVerification.verifiedAt;
  return signals;
}

function creationSignals(value: unknown): Observations {
  const { backup } = z.object({ backup: backupUnit }).parse(value);
  if (["activating", "active", "deactivating"].includes(backup.active)) {
    // Only the classification confirms a previous failure during a retry.
    const details = backupDetails(value);
    return details.backupFailure
      ? { backup_failed: true, backupRetrying: true, ...details }
      : {};
  }
  if (backup.active !== "failed") {
    if (backup.active !== "inactive" || backup.result === "unknown") return {};
    if (backup.result === "success") return { backup_failed: false };
  }
  // A deferred start in nextRuns does not replace the last result or
  // establish the time of the next automatic run.
  return { backup_failed: true, ...backupDetails(value) };
}

export function retentionSignals(
  value: unknown,
  now = Date.now(),
): Observations {
  const { latestBackup, schedule } = retention.parse(value);
  const hours =
    schedule === "every-12-hours"
      ? 12
      : schedule === "daily"
        ? 24
        : schedule === "weekly"
          ? 168
          : undefined;
  if (!latestBackup) return { backup_stale: true };
  const age = now - Date.parse(latestBackup.modifiedAt);
  if (!hours || age < 0) return {};
  return { backup_stale: age >= 2 * hours * 3600000 };
}

function storageSignals(deps: AdminDependencies): Observations {
  try {
    assertMinimumFreeStorage(
      deps.storageRoot,
      Math.ceil(deps.minFreeStorageBytes * 1.2),
      deps.readFreeStorageBytes,
    );
    return { storage_low: false };
  } catch (error) {
    if (error instanceof AppError && error.code === "STORAGE_PRESSURE")
      return { storage_low: true };
    throw error;
  }
}

export function createNotificationMonitor(deps: AdminDependencies) {
  const store = new Notifications(deps.database, deps.notificationDelivery);
  const system = new AdminSystemService(deps);
  let stopped = false;
  let pending: Promise<void> | undefined;
  let lastStart = -Infinity;

  async function poll(catchUp: boolean) {
    const version = store.beginPoll();
    // Persist independent results as they arrive. A slow or unsupported
    // controller cannot delay other observations or imply recovery.
    async function sample(probe: () => Observations | Promise<Observations>) {
      try {
        const signals = await probe();
        if (!stopped) store.observe(version, signals);
      } catch {
        if (!stopped)
          console.warn(
            "Could not refresh an administrator notification source.",
          );
      }
    }
    const { updateManager, imageManager, backupControls } = deps;
    await Promise.all([
      sample(() => ({
        sign_in_pending:
          new SignInRequests(deps.database).count(new Date().toISOString()) > 0,
      })),
      sample(() => storageSignals(deps)),
      sample(() => ({ fonts: fontOperationEvidence(deps.database) })),
      sample(() => ({ fonts: deps.fontNotificationEvidence?.() ?? [] })),
      sample(() => ({
        font_unavailable: deps.database.fonts.recentUnavailable(
          new Date(Date.now() - 24 * 3600_000).toISOString(),
        ),
      })),
      sample(async (): Promise<Observations> => {
        const health = await system.renderingHealth();
        return {
          worker_unavailable:
            health.state === "unavailable" &&
            health.reason === "output_unavailable"
              ? "output_unavailable"
              : health.state === "unavailable",
        };
      }),
      updateManager &&
        sample(async () => {
          const state = await updateManager.state().catch(() => null);
          if (state && !stopped) {
            try {
              recordPolicyEvents(deps.database, state);
              observeStatus(deps, "application_update", state);
            } catch {
              console.warn(
                "Could not sync update policy audit events. Will retry.",
              );
            }
          }
          return updateSignals(state);
        }),
      imageManager &&
        sample(async () => {
          const value = await imageManager.state();
          if (!stopped) observeStatus(deps, "tex_environment", value);
          return imageSignals(value);
        }),
      backupControls &&
        sample(async () => {
          const value = await backupControls.status();
          if (!stopped) observeStatus(deps, "backup", value);
          // Only scheduled polls and startup reconcile missed starts. Reading
          // notifications never submits work. A transport error leaves the
          // archive pending for the next poll, without opening an incident.
          if (
            catchUp &&
            !stopped &&
            "automaticVerification" in value &&
            value.automaticVerification === "waiting"
          )
            await backupControls.verifyLatest().catch(() => {
              console.warn("Could not start pending backup verification.");
            });
          return backupSignals(value);
        }),
      backupControls &&
        sample(async () => retentionSignals(await backupControls.retention())),
    ]);
  }

  function refresh(catchUp = false) {
    if (pending) return pending;
    if (stopped || Date.now() - lastStart < 60_000) return Promise.resolve();
    lastStart = Date.now();
    pending = poll(catchUp)
      .catch(() => {
        console.warn("Could not start administrator notification checks.");
      })
      .finally(() => {
        pending = undefined;
      });
    return pending;
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  function start() {
    if (stopped) return;
    void refresh(true);
    // Match cleanup.timer's calendar boundary. A service already running at
    // the scheduled wake can otherwise go idle just before its next poll.
    const now = new Date();
    const elapsed =
      (now.getMinutes() * 60 + now.getSeconds()) * 1000 + now.getMilliseconds();
    clearTimeout(timer);
    timer = setTimeout(start, 3600_000 - elapsed).unref();
  }

  return {
    start,
    refresh,
    busyUntil: () => (pending ? Date.now() + 60_000 : 0),
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
