import { createConnection } from "node:net";
import { Hono } from "hono";
import { z } from "zod";
import { adminMutationReasonSchema } from "@latex-renderer/contracts";
import { AppError, nowIso } from "@latex-renderer/shared";
import { requireOwnerActor } from "../auth/actor.js";
import type { AdminDependencies } from "../types.js";
import { parse, readJson } from "./helpers.js";

const policyKey = "backup_retention_policy";
const limits = z.strictObject({
  maxAgeDays: z.int().positive(),
  maxGenerations: z.int().positive(),
  maxTotalBytes: z.int().nonnegative(),
});
// Longer than RuntimeMaxSec in latex-renderer-backup-control@.service and the
// wait of latex-renderer-sqlite-wal-reader.service, which starts before it.
const controlTimeoutMs = 100_000;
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

function requestRetention(
  minFreeStorageBytes: number,
  proposedPolicy?: z.infer<typeof limits>,
) {
  const options = { minFreeStorageBytes, proposedPolicy };
  return requestBackup(`retention ${JSON.stringify(options)}`, true);
}

function requestBackup(action: string, retention = false): Promise<object> {
  return new Promise((resolve, reject) => {
    const socket = createConnection("/run/latex-renderer-backup-control.sock");
    const failure = () => {
      reject(
        new AppError(
          "BACKUP_CONTROL_UNAVAILABLE",
          "Backup operation is unavailable",
          503,
        ),
      );
      socket.destroy();
    };
    let response = "";
    socket.setEncoding("utf8");
    socket.setTimeout(controlTimeoutMs, failure);
    socket.once("error", failure);
    socket.once("connect", () => socket.write(`${action}\n`));
    socket.on("data", (chunk: string) => {
      response += chunk;
      if (response.length > (retention ? 4 * 1024 * 1024 : 4096))
        return failure();
      if (!response.endsWith("\n")) return;
      try {
        const result: unknown = JSON.parse(response);
        if (typeof result !== "object" || result === null || "error" in result)
          return failure();
        resolve(result);
        socket.destroy();
      } catch {
        failure();
      }
    });
    socket.once("end", failure);
  });
}

export function createBackupsRouter(deps: AdminDependencies): Hono {
  const router = new Hono();
  // The socket accepts four controls at a time. Page reloads share a running
  // read, so they cannot use all of them on a slow host.
  const reads = new Map<string, Promise<object>>();
  const read = (key: string, request: () => Promise<object>) => {
    const running = reads.get(key);
    if (running) return running;
    const result = request().finally(() => {
      if (reads.get(key) === result) reads.delete(key);
    });
    reads.set(key, result);
    return result;
  };
  // Requests that arrive during or after a change must not share a read that
  // started before it.
  const change = async <T>(request: () => Promise<T>) => {
    reads.clear();
    try {
      return await request();
    } finally {
      reads.clear();
    }
  };
  router.get("/status", async (c) => {
    await requireOwnerActor(deps, c, "admin:system:read");
    return c.json(await read("status", () => requestBackup("status")));
  });
  for (const action of ["create", "verify"] as const) {
    router.post(`/${action}`, async (c) => {
      const actor = await requireOwnerActor(deps, c, "admin:system:write");
      const status = await change(() => requestBackup(action));
      deps.database.audit({
        actorType: actor.type,
        actorId: actor.id,
        action: `backup.${action}_requested`,
        targetType: "system",
        targetId: "backup",
        result: "requested",
      });
      return c.json(status, 202);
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
    return c.json(
      await read(`retention ${JSON.stringify(proposedPolicy)}`, () =>
        requestRetention(deps.minFreeStorageBytes, proposedPolicy),
      ),
    );
  });
  router.post("/retention", async (c) => {
    const actor = await requireOwnerActor(deps, c, "admin:system:write");
    const { reason, previewToken, ...confirmedLimits } = parse(
      backupRetentionRequestSchema,
      await readJson(c),
    );
    const preview = retentionPreview.safeParse(
      await requestRetention(deps.minFreeStorageBytes, confirmedLimits),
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

    const prune = await change(() => requestBackup("prune", true)).catch(
      (error: unknown) => {
        if (
          !(error instanceof AppError) ||
          error.code !== "BACKUP_CONTROL_UNAVAILABLE"
        )
          throw error;
        return { status: "failed", warnings: [error.code] };
      },
    );
    return c.json({ policy, prune });
  });
  return router;
}
