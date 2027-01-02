import { observeStatus } from "../services/audit-operations.js";
import { createConnection } from "node:net";
import { readFileSync } from "node:fs";
import { processIdentity } from "../../../../deploy/scripts/management-work.mjs";
import { Hono } from "hono";
import { z } from "zod";
import { adminMutationReasonSchema } from "@latex-renderer/contracts";
import { AppError, nowIso } from "@latex-renderer/shared";
import { requireOwnerActor } from "../auth/actor.js";
import type { AdminDependencies } from "../types.js";
import { parse, readJson } from "./helpers.js";

const failureReason = z.enum([
  "insufficient_space",
  "timeout",
  "mismatch",
  "key",
  "conflict",
  "data_growth",
  "other",
]);
const automaticStart = z.iso.datetime({ precision: 3 });

// Keep control diagnostics out of the public response, including nested fields.
const unitStatus = z.object({ active: z.string(), result: z.string() });
const nextRun = z.string().nullable().optional();
const statusFields = z.object({
  backup: unitStatus,
  verification: unitStatus,
  automaticVerification: z
    .enum(["after_backup", "waiting", "no_key", "disabled", "unknown"])
    .optional()
    .catch(undefined),
  verificationOutcome: z
    .enum(["succeeded", "failed"])
    .optional()
    .catch(undefined),
  latestVerification: z
    .object({ archive: z.string(), verifiedAt: z.string() })
    .nullable(),
  nextRuns: z
    .object({ backup: nextRun, verification: nextRun, cleanup: nextRun })
    .optional(),
  backupFailure: z.unknown().optional(),
  nextBackupAt: z.unknown().optional(),
});

function publicBackupStatus(
  value: object,
  action: "status" | "create" | "verify",
) {
  const status = statusFields.safeParse(value);
  if (!status.success) throw unavailable();
  const { backupFailure, nextBackupAt, ...base } = status.data;
  if (action !== "status") return base;
  const unit = base.backup;
  // While a new invocation runs, its result may already have reset to success.
  const canReport =
    ["failed", "active", "activating", "deactivating"].includes(unit.active) ||
    (unit.active === "inactive" &&
      !["success", "unknown"].includes(unit.result));
  return {
    ...base,
    ...(canReport &&
      failureReason.safeParse(backupFailure).success && { backupFailure }),
    ...(automaticStart.safeParse(nextBackupAt).success && { nextBackupAt }),
  };
}

function backupOperationId(value: object, action: string) {
  const info = z
    .object({
      backup: z.object({ invocationId: z.string().optional() }).optional(),
      verification: z
        .object({ invocationId: z.string().optional() })
        .optional(),
    })
    .safeParse(value);
  const id =
    action === "create"
      ? info.data?.backup?.invocationId
      : info.data?.verification?.invocationId;
  return id && /^[0-9a-f]{32}$/.test(id) ? `backup_${action}_${id}` : undefined;
}

const policyKey = "backup_retention_policy";
const limits = z.strictObject({
  maxAgeDays: z.int().positive(),
  maxGenerations: z.int().positive(),
  maxTotalBytes: z.int().nonnegative(),
});
// Longer than RuntimeMaxSec in latex-renderer-backup-control@.service and the
// wait of latex-renderer-sqlite-wal-reader.service, which starts before it.
const controlTimeoutMs = 100_000;
// A change waits this long for its turn and then has controlTimeoutMs, so it is
// never reported as failed while its service is still working.
const changeWaitMs = 15_000;
// More waiting requests than this are refused at once.
const maxWaitingControls = 16;
const token = z.string().regex(/^[a-f0-9]{64}$/);
export const backupRetentionRequestSchema = limits.extend({
  reason: adminMutationReasonSchema,
  previewToken: token.optional(),
});
const retentionPreview = z.object({
  archives: z.array(z.unknown()),
  previewToken: token,
  proposedPlan: z.object({ delete: z.array(z.string()) }),
});
const queryInteger = z.string().regex(/^\d+$/).transform(Number);
const proposal = z.strictObject({
  maxAgeDays: queryInteger.pipe(limits.shape.maxAgeDays),
  maxGenerations: queryInteger.pipe(limits.shape.maxGenerations),
  maxTotalBytes: queryInteger.pipe(limits.shape.maxTotalBytes),
});

const unavailable = () =>
  new AppError(
    "BACKUP_CONTROL_UNAVAILABLE",
    "Backup operation is unavailable",
    503,
  );

interface Control {
  response: Promise<object>;
  /** Settles when the control service has ended and closed the connection. */
  closed: Promise<void>;
}

// Runs at most `size` controls at a time. A control keeps its turn until its
// connection is closed, because systemd counts it until then. A control waits at
// most `waitMs` for its turn, and `totalMs` limits the wait and the run together.
function controlQueue(size: number, waitMs: number, totalMs: number) {
  let running = 0;
  const waiting: (() => void)[] = [];
  // The next control takes over a turn that ends.
  const release = () => {
    const next = waiting.shift();
    if (next) next();
    else running--;
  };
  return async (run: (timeoutMs: number) => Control): Promise<object> => {
    const deadline = Date.now() + totalMs;
    if (running < size) running++;
    else if (waiting.length >= maxWaitingControls) throw unavailable();
    else
      await new Promise<void>((resolve, reject) => {
        const start = () => {
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(() => {
          waiting.splice(waiting.indexOf(start), 1);
          reject(unavailable());
        }, waitMs);
        waiting.push(start);
      });
    const timeoutMs = Math.min(controlTimeoutMs, deadline - Date.now());
    if (timeoutMs <= 0) {
      release();
      throw unavailable();
    }
    const { response, closed } = run(timeoutMs);
    void closed.then(release);
    return await response;
  };
}

function requestRetention(
  timeoutMs: number,
  minFreeStorageBytes: number,
  proposedPolicy?: z.infer<typeof limits>,
) {
  const options = { minFreeStorageBytes, proposedPolicy };
  return requestBackup(timeoutMs, `retention ${JSON.stringify(options)}`, true);
}

export interface RetirementGuard {
  current(): boolean;
  release(): void;
}

function liveHolder(pid: number, start: string) {
  try {
    const state = /^State:\s+(\w)/m.exec(
      readFileSync(`/proc/${pid}/status`, "utf8"),
    )?.[1];
    return (
      !!state &&
      !["X", "Z"].includes(state) &&
      processIdentity(pid)?.start === start
    );
  } catch {
    return false;
  }
}

function requestBackup(
  timeoutMs: number,
  action: string,
  retention = false,
  hold?: (guard: RetirementGuard) => void,
): Control {
  const started = performance.now();
  const socket = createConnection("/run/latex-renderer-backup-control.sock");
  const closed = new Promise<void>((resolve) => {
    // The service cannot run longer than this, even if the caller gave up.
    const limit = setTimeout(() => socket.destroy(), controlTimeoutMs);
    socket.once("close", () => {
      clearTimeout(limit);
      resolve();
    });
  });
  const response = new Promise<object>((resolve, reject) => {
    let settled = false;
    // Only the sending side is closed here. The service closes the other side
    // when it ends.
    const finish = (result?: object) => {
      if (settled) return;
      settled = true;
      if (result && hold) {
        const parsed = z
          .object({
            holder: z.object({
              pid: z.int().positive(),
              start: z.string().regex(/^\d+$/),
            }),
          })
          .safeParse(result);
        if (parsed.success) {
          const { pid, start } = parsed.data.holder;
          // Leave ample time before systemd's 60-second service limit.
          // Recheck the actual holder even while SQLite blocks event delivery.
          hold({
            current: () =>
              !socket.destroyed &&
              socket.writable &&
              !socket.readableEnded &&
              performance.now() - started < 30000 &&
              liveHolder(pid, start),
            release: () => {
              socket.end();
            },
          });
          resolve(result);
          return;
        }
        result = undefined;
      }
      if (result) resolve(result);
      else reject(unavailable());
      socket.end();
    };
    const failure = () => finish();
    let text = "";
    socket.setEncoding("utf8");
    socket.setTimeout(timeoutMs, failure);
    socket.once("error", failure);
    socket.once("connect", () => socket.write(`${action}\n`));
    socket.on("data", (chunk: string) => {
      if (settled) return;
      text += chunk;
      if (text.length > (retention ? 4 * 1024 * 1024 : 64 * 1024))
        return failure();
      if (!text.endsWith("\n")) return;
      try {
        const result: unknown = JSON.parse(text);
        if (typeof result !== "object" || result === null || "error" in result)
          return failure();
        finish(result);
      } catch {
        failure();
      }
    });
    socket.once("end", failure);
    socket.once("close", failure);
  });
  return { response, closed };
}

export function createBackupControls(minFreeStorageBytes: number) {
  // latex-renderer-backup-control.socket refuses a fifth connection. At most
  // three are used here. Reads have their own queue, so slow reads never delay
  // a change.
  const readQueue = controlQueue(2, controlTimeoutMs, controlTimeoutMs);
  const changeQueue = controlQueue(
    1,
    changeWaitMs,
    changeWaitMs + controlTimeoutMs,
  );
  const reads = new Map<string, Promise<object>>();
  const read = (key: string, request: (timeoutMs: number) => Control) => {
    const running = reads.get(key);
    if (running) return running;
    const result = readQueue(request).finally(() => {
      if (reads.get(key) === result) reads.delete(key);
    });
    reads.set(key, result);
    return result;
  };
  // Requests that arrive during or after a change must not share a read that
  // started before it. The change may wait for its turn first, and a new
  // retention policy is saved just before its prune is requested.
  const change = async (request: (timeoutMs: number) => Control) => {
    reads.clear();
    try {
      return await changeQueue((timeoutMs) => {
        reads.clear();
        return request(timeoutMs);
      });
    } finally {
      reads.clear();
    }
  };
  return {
    change,
    changeQueue,
    verifyLatest: () =>
      change((timeoutMs) => requestBackup(timeoutMs, "verify")),
    // Retirement must not join a request started before exclusive admission.
    status: (hold?: (guard: RetirementGuard) => void) =>
      hold
        ? readQueue((timeoutMs) =>
            requestBackup(timeoutMs, "status retirement", false, hold),
          )
        : read("status", (timeoutMs) => requestBackup(timeoutMs, "status")),
    retention: (proposedPolicy?: z.infer<typeof limits>) =>
      read(`retention ${JSON.stringify(proposedPolicy)}`, (timeoutMs) =>
        requestRetention(timeoutMs, minFreeStorageBytes, proposedPolicy),
      ),
  };
}

export function createBackupsRouter(deps: AdminDependencies): Hono {
  const router = new Hono();
  const { change, changeQueue, status, retention } =
    deps.backupControls ?? createBackupControls(deps.minFreeStorageBytes);
  router.get("/status", async (c) => {
    await requireOwnerActor(deps, c, "admin:system:read");
    const value = await status();
    observeStatus(deps, "backup", value);
    return c.json(publicBackupStatus(value, "status"));
  });
  for (const action of ["create", "verify"] as const) {
    router.post(`/${action}`, async (c) => {
      const actor = await requireOwnerActor(deps, c, "admin:system:write");
      const status = await change((timeoutMs) =>
        requestBackup(timeoutMs, action),
      );
      deps.database.audit({
        actorType: actor.type,
        actorId: actor.id,
        action: `backup.${action}_requested`,
        targetType: "system",
        targetId: backupOperationId(status, action) ?? "backup",
        result: "requested",
      });
      observeStatus(deps, "backup", status);
      return c.json(publicBackupStatus(status, action), 202);
    });
  }
  router.get("/retention", async (c) => {
    await requireOwnerActor(deps, c, "admin:system:read");
    // Only parameters present in the request have values.
    const query = Object.entries(c.req.queries()).flatMap(([key, values]) =>
      values ? [[key, values.length === 1 ? values[0] : values] as const] : [],
    );
    const proposedPolicy =
      query.length === 0
        ? undefined
        : parse(proposal, Object.fromEntries(query));
    return c.json(await retention(proposedPolicy));
  });
  router.post("/retention", async (c) => {
    const actor = await requireOwnerActor(deps, c, "admin:system:write");
    const { reason, previewToken, ...confirmedLimits } = parse(
      backupRetentionRequestSchema,
      await readJson(c),
    );
    const preview = retentionPreview.safeParse(
      await changeQueue((timeoutMs) =>
        requestRetention(timeoutMs, deps.minFreeStorageBytes, confirmedLimits),
      ),
    );
    if (!preview.success)
      throw new AppError(
        "BACKUP_CONTROL_UNAVAILABLE",
        "Backup operation is unavailable",
        503,
      );
    const { archives, proposedPlan, previewToken: currentToken } = preview.data;
    if (archives.length === 0)
      throw new AppError(
        "BACKUP_REQUIRED",
        "Create the first backup before confirming retention",
        409,
      );
    if (
      previewToken !== currentToken &&
      (previewToken !== undefined || proposedPlan.delete.length > 0)
    )
      throw new AppError(
        "RETENTION_CONFIRMATION_REQUIRED",
        "Review the backup retention preview and confirm the deletion list.",
        409,
      );
    const policy = {
      ...confirmedLimits,
      confirmedAt: nowIso(),
      confirmedBy: actor.id,
    };
    deps.database.transaction(() => {
      deps.database.settings.upsert(
        policyKey,
        { ...policy, previewToken: currentToken },
        actor.id,
        policy.confirmedAt,
      );
      deps.database.audit({
        actorType: actor.type,
        actorId: actor.id,
        action: "backup.retention.confirmed",
        targetType: "system_setting",
        targetId: policyKey,
        result: "success",
        metadata: { ...policy, reason, previewToken: currentToken },
      });
    });

    const prune = await change((timeoutMs) =>
      requestBackup(timeoutMs, "prune", true),
    ).catch((error: unknown) => {
      if (
        !(error instanceof AppError) ||
        error.code !== "BACKUP_CONTROL_UNAVAILABLE"
      )
        throw error;
      return { status: "failed", warnings: [error.code] };
    });
    return c.json({ policy, prune });
  });
  return router;
}
