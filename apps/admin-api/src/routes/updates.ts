import { observeStatus, publicStatus } from "../services/audit-operations.js";
import { Hono } from "hono";
import { z } from "zod";
import {
  adminMutationReasonRequestSchema,
  adminMutationReasonSchema,
} from "@latex-renderer/contracts";
import { AppError } from "@latex-renderer/shared";
import { requireActor, requireOwnerActor } from "../auth/actor.js";
import type { AdminActor, AdminDependencies } from "../types.js";
import { recordPolicyEvents } from "../services/update-manager.js";
import { parse, readJson } from "./helpers.js";

const versionSchema = z
  .string()
  .regex(
    /^v?(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-rc\.[1-9]\d*)?$/,
  );
export const updateCheckRequestSchema = z
  .object({ version: versionSchema.optional() })
  .strict();
export const updateApplyRequestSchema = updateCheckRequestSchema.extend({
  reason: adminMutationReasonSchema,
});
export const updatePolicyRequestSchema = z
  .object({
    channel: z.literal("stable").default("stable"),
    mode: z.enum(["notify", "automatic"]),
    reason: adminMutationReasonSchema,
  })
  .strict();
type OperationResponse = { id?: string };

const lostAnswer = new Set([
  "UPDATE_MANAGER_TIMEOUT",
  "UPDATE_MANAGER_CONNECTION_LOST",
  "UPDATE_MANAGER_INVALID_RESPONSE",
  "UPDATE_MANAGER_UNAVAILABLE",
]);

export function createUpdatesRouter(deps: AdminDependencies): Hono {
  const router = new Hono();
  const manager = () => {
    if (!deps.updateManager)
      throw new AppError(
        "UPDATE_MANAGER_UNAVAILABLE",
        "Application Update Manager is not configured",
        503,
      );
    return deps.updateManager;
  };
  router.get("/state", async (context) => {
    await requireActor(deps, context, "admin:update:read");
    const state = await manager().state();
    try {
      recordPolicyEvents(deps.database, state);
      observeStatus(deps, "application_update", state);
    } catch {
      // The status stays readable. The next sync records the same events.
      console.warn("Could not record update policy audit events. Will retry.");
    }
    return context.json(publicStatus(state));
  });
  router.get("/operations/:id", async (context) => {
    await requireActor(deps, context, "admin:update:read");
    const op = await manager().operation(context.req.param("id"));
    observeStatus(deps, "application_update", op);
    return context.json(op);
  });
  router.post("/check", async (context) => {
    const actor = await requireActor(deps, context, "admin:update:read");
    const input = parse(updateCheckRequestSchema, await readJson(context));
    const result = await manager().check(input.version);
    audit(
      deps,
      actor,
      "application_update.checked",
      input.version ?? "stable",
      "success",
    );
    return context.json(result);
  });
  router.post("/policy", async (context) => {
    const actor = await requireOwnerActor(deps, context, "admin:update:write");
    const input = parse(updatePolicyRequestSchema, await readJson(context));
    const result = await manager().policy(input.mode);
    audit(
      deps,
      actor,
      "application_update.policy_updated",
      `${input.channel}:${input.mode}`,
      "success",
      { reason: input.reason },
    );
    return context.json(result);
  });
  router.post("/refresh", async (context) => {
    const actor = await requireOwnerActor(deps, context, "admin:update:write");
    const input = parse(
      adminMutationReasonRequestSchema,
      await readJson(context),
    );
    const result = await manager()
      .refresh()
      .catch((error: unknown) => {
        audit(
          deps,
          actor,
          "application_update.refresh_requested",
          "stable",
          // The check may still have finished if only its answer was lost.
          error instanceof AppError && !lostAnswer.has(error.code)
            ? "failed"
            : "requested",
          { reason: input.reason },
        );
        throw error;
      });
    audit(
      deps,
      actor,
      "application_update.refresh_requested",
      "stable",
      "success",
      { reason: input.reason },
    );
    return context.json(result);
  });
  router.post("/apply", async (context) => {
    const actor = await requireOwnerActor(deps, context, "admin:update:write");
    const input = parse(updateApplyRequestSchema, await readJson(context));
    if (
      deps.database.settings.value<unknown>("maintenance_mode", "normal") !==
      "normal"
    )
      throw new AppError(
        "UPDATE_MAINTENANCE_ACTIVE",
        "Application update requires normal maintenance mode for its production render smoke; disable maintenance and drain active jobs first",
        409,
      );
    const result = (await manager().apply(input.version)) as OperationResponse;
    audit(
      deps,
      actor,
      "application_update.apply_requested",
      result.id ?? input.version ?? "stable",
      "requested",
      { reason: input.reason },
    );
    return context.json(result, 202);
  });
  router.post("/rollback", async (context) => {
    const actor = await requireOwnerActor(deps, context, "admin:update:write");
    const input = parse(
      adminMutationReasonRequestSchema,
      await readJson(context),
    );
    const result = (await manager().rollback()) as OperationResponse;
    audit(
      deps,
      actor,
      "application_update.rollback_requested",
      result.id ?? "rollback",
      "requested",
      { reason: input.reason },
    );
    return context.json(result, 202);
  });
  return router;
}

function audit(
  deps: AdminDependencies,
  actor: AdminActor,
  action: string,
  targetId: string,
  result: "success" | "failed" | "requested",
  metadata: Record<string, unknown> = {},
): void {
  deps.database.audit({
    actorType: actor.type,
    actorId: actor.id,
    action,
    targetType: "application_update",
    targetId,
    result,
    metadata,
  });
}
