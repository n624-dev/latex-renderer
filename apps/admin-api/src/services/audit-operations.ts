import { z } from "zod";
import type {
  RendererDatabase,
  AuditOperation,
} from "@latex-renderer/database";
import type { AdminDependencies } from "../types.js";

const actions = {
  application_update: ["apply", "rollback", "refresh"],
  tex_environment: [
    "apply",
    "rollback",
    "refresh",
    "revalidate",
    "cleanup",
    "reconcile",
  ],
  backup: ["create", "verify"],
};
type Manager = keyof typeof actions;
const version = z
  .string()
  .regex(/^v?\d[\d.a-z-]{0,63}$/i)
  .nullish()
  .catch(undefined);
const operation = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  type: z.string(),
  status: z.enum(["running", "succeeded", "failed", "unconfirmed"]),
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullish(),
  progress: z.object({ fromVersion: version, toVersion: version }).nullish(),
  requestedVersion: version,
});
const refreshEvent = z.object({
  id: z.string().regex(/^[a-f0-9]{32}$/),
  at: z.iso.datetime(),
  result: z.enum(["success", "failure"]),
});
const history = z.object({
  refreshEvents: z.array(z.unknown()).max(60).optional(),
  auditOperations: z.array(z.unknown()).max(100).optional(),
  items: z.array(z.unknown()).max(100).optional(),
  activeOperationId: z.string().nullish(),
});

// backup-control checks the worker record against the paired create receipts.
// During a retry the reason can still describe a previous invocation, so only
// a terminal service result supplies an ID for that reason.
const growthStatus = z.object({
  backupFailure: z.literal("data_growth"),
  backup: z.object({
    active: z.enum(["failed", "inactive"]),
    result: z.literal("exit-code"),
    invocationId: z.string().regex(/^(?!0{32}$)[a-f0-9]{32}$/),
  }),
});

function confirmedGrowth(value: unknown, entries: unknown[], cutoff: number) {
  const parsed = growthStatus.safeParse(value);
  if (!parsed.success) return;
  const receipts = z.array(operation).safeParse(entries);
  if (!receipts.success) return;
  const id = "backup_create_" + parsed.data.backup.invocationId;
  const run = receipts.data.find((item) => item.id === id);
  if (run?.type !== "create" || run.status !== "failed" || !run.finishedAt)
    return;
  const start = Date.parse(run.startedAt);
  if (start < cutoff || Date.parse(run.finishedAt) < start) return;
  // Reject duplicates, overlaps and newer starts, regardless of receipt order.
  for (const other of receipts.data) {
    if (other === run) continue;
    if (other.id === id) return;
    if (other.type !== "create") continue;
    if (
      Date.parse(other.startedAt) >= start ||
      (other.finishedAt && Date.parse(other.finishedAt) >= start)
    )
      return;
  }
  return { id, finishedAt: run.finishedAt };
}

// Never copy logs, error text, archive names or arbitrary manager fields.
export function recordOperations(
  database: RendererDatabase,
  manager: Manager,
  value: unknown,
): string[] {
  const parsed = history.safeParse(value);
  if (!parsed.success) return [];
  const { auditOperations, items, activeOperationId } = parsed.data;
  // Respect the same retention window as the audit export cleanup. Replaying
  // a long-lived manager journal must not resurrect pruned entries.
  const days = Number(process.env.AUDIT_LOG_RETENTION_DAYS);
  const cutoff =
    Date.now() -
    (Number.isSafeInteger(days) && days > 0 ? days : 365) * 86400000;
  if (manager === "application_update") {
    for (const item of parsed.data.refreshEvents ?? []) {
      const event = refreshEvent.safeParse(item);
      if (event.success && Date.parse(event.data.at) >= cutoff)
        database.audit(
          {
            actorType: "system",
            actorId: "update-manager",
            targetType: "application_update",
            targetId: "stable",
            action: "application_update.refresh_requested",
            result: event.data.result,
          },
          { id: "refresh_" + event.data.id, at: event.data.at },
        );
    }
  }
  const batch: AuditOperation[] = [];
  const live = new Set<string>();
  if (activeOperationId) live.add(activeOperationId);
  for (const entry of auditOperations ?? items ?? [value]) {
    const op = operation.safeParse(entry);
    if (!op.success) continue;
    const {
      id,
      type,
      status,
      startedAt,
      finishedAt,
      progress,
      requestedVersion,
    } = op.data;
    const kind = type === "automatic-apply" ? "apply" : type;
    if (!actions[manager].includes(kind) || Date.parse(startedAt) < cutoff)
      continue;
    if (status === "unconfirmed") {
      live.delete(id);
      // A backup without a result was cut off. The other managers can still
      // settle theirs.
      if (manager !== "backup") continue;
    }
    const target = manager === "backup" ? "system" : manager;
    const fromVersion = progress?.fromVersion;
    const toVersion = progress?.toVersion ?? requestedVersion;
    if (status === "running") {
      if (auditOperations && manager !== "backup" && activeOperationId !== id)
        continue;
      live.add(id);
    }
    batch.push({
      id,
      action: `${manager}.${kind}_requested`,
      target,
      startedAt,
      ...((status === "succeeded" || status === "failed") && finishedAt
        ? { finishedAt, result: status }
        : {}),
      metadata: {
        ...(fromVersion ? { fromVersion } : {}),
        ...(toVersion ? { toVersion } : {}),
      },
    });
  }
  database.auditLogs.observe(batch);
  if (manager === "backup" && auditOperations) {
    const growth = confirmedGrowth(value, auditOperations, cutoff);
    if (growth)
      database.auditLogs.recordBackupGrowth(growth.id, growth.finishedAt);
  }
  return [...live];
}

// Manager receipts belong to the audit endpoint. Keep the public status
// payloads and their authorization boundaries unchanged.
export function publicStatus(value: unknown) {
  if (!value || typeof value !== "object") return value;
  const copy = { ...value } as Record<string, unknown>;
  delete copy.auditOperations;
  delete copy.refreshEvents;
  for (const key of ["backup", "verification"]) {
    const unit = copy[key];
    if (unit && typeof unit === "object" && "invocationId" in unit) {
      const status = { ...unit } as Record<string, unknown>;
      delete status.invocationId;
      copy[key] = status;
    }
  }
  return copy;
}

export function observeStatus(
  deps: AdminDependencies,
  manager: Manager,
  state: unknown,
) {
  try {
    return recordOperations(deps.database, manager, state);
  } catch {
    console.warn(
      "Could not record operation results. Will retry on the next status read.",
    );
    return [];
  }
}

// Reuse manager reads on demand. A failed status source must never prevent
// reading the local history. No polling or per-entry calls.
export async function liveOperations(deps: AdminDependencies) {
  const live: string[] = [];
  // Do not tie audit access to a slow backup service or an updater restart.
  const read = async (
    manager: Manager,
    get: () => Promise<unknown> | undefined,
  ) => {
    const value = await get();
    if (value && deps.database.raw.isOpen)
      live.push(...observeStatus(deps, manager, value));
  };
  const all = Promise.allSettled([
    read("application_update", () => deps.updateManager?.state()),
    read("tex_environment", () => deps.imageManager?.state()),
    read("backup", () => deps.backupControls?.status()),
  ]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      all,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 3000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
  return live;
}
