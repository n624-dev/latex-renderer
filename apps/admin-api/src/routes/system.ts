import { Hono } from "hono";
import { z } from "zod";
import {
  adminMutationReasonSchema,
  adminRetentionCleanupSchema,
  maintenanceModeSchema,
  type MaintenanceMode,
} from "@latex-renderer/contracts";
import { AppError } from "@latex-renderer/shared";
import {
  pinningKey,
  reviewExistingRetention,
  retentionSettingKeys,
  runtimeSettingKeys,
} from "@latex-renderer/database";
import { requireActor } from "../auth/actor.js";
import { AdminSystemService } from "../services/system.js";
import type { AdminDependencies } from "../types.js";
import { parse, readJson } from "./helpers.js";

export const resetSystemConfigRequestSchema = z.strictObject({
  key: z.enum(runtimeSettingKeys),
  userId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,128}$/)
    .optional(),
  reason: adminMutationReasonSchema,
});
export const updateSystemConfigRequestSchema = resetSystemConfigRequestSchema
  .extend({
    value: z.union([z.number().nonnegative(), z.literal("off")]),
  })
  .refine(({ value, key }) =>
    key === "renderer_memory_psi_limit_percent" ||
    key === "renderer_io_psi_limit_percent"
      ? value !== 0
      : Number.isInteger(value) &&
        (value !== 0 ||
          key === pinningKey ||
          key === "draft_preview_keep_generations" ||
          key === "resource_shortage_limit_minutes" ||
          key === "draft_preview_max_retained_bytes_per_project"),
  );
const previewRetentionQuery = z.strictObject({
  key: z.enum(retentionSettingKeys),
  userId: resetSystemConfigRequestSchema.shape.userId,
  value: z
    .string()
    .regex(/^[0-9]+$/)
    .transform(Number)
    .pipe(z.number().int())
    .optional(),
});
export const enableMaintenanceRequestSchema = z.strictObject({
  mode: maintenanceModeSchema.exclude(["normal"]),
  reason: adminMutationReasonSchema,
});
export const revokeTicketKeyRequestSchema = z.object({
  reason: z.string().min(1).max(500),
  expiresAt: z.iso.datetime(),
});

export function createSystemRouter(deps: AdminDependencies): Hono {
  const r = new Hono(),
    service = new AdminSystemService(deps);
  r.get("/status", async (c) => {
    const actor = await requireActor(deps, c, "admin:system:read");
    const revoked =
      actor.role === "owner"
        ? deps.database.raw
            .prepare(
              "SELECT selector_value AS kid FROM revoked_tickets WHERE selector_type='kid' ORDER BY selector_value",
            )
            .all()
        : [];
    return c.json({
      ...(await service.status()),
      ...(revoked.length
        ? { revokedTicketKids: revoked.map((row) => row.kid) }
        : {}),
      reverseProxyWarning: await service.reverseProxyStatus(),
      // Neither route probes nor HTTP service health attest to host policy.
      ...(deps.deploymentMode === "standalone"
        ? {
            httpsManagement: {
              policy: "unavailable",
              eligibility: "unavailable",
              recovery: "unavailable",
            },
          }
        : {}),
    });
  });
  r.post("/retention", async (c) => {
    const actor = await requireActor(deps, c, "admin:jobs:write");
    const input = parse(adminRetentionCleanupSchema, await readJson(c));
    return c.json(
      await reviewExistingRetention(
        deps.database,
        actor,
        { ...input, role: actor.role },
        deps.storageRoot,
      ),
    );
  });
  r.get("/config", async (c) => {
    await requireActor(deps, c, "admin:system:read");
    return c.json(service.config());
  });
  r.get("/config/preview", async (c) => {
    await requireActor(deps, c, "admin:system:read");
    const { key, value, userId } = parse(previewRetentionQuery, c.req.query());
    if (userId !== undefined || key === pinningKey)
      return c.json(service.scopedConfig(key, userId, value));
    return c.json(service.previewRetention(key, value));
  });
  r.get("/ticket-keys", async (c) => {
    await requireActor(deps, c, "admin:system:read");
    return c.json(service.ticketKeys());
  });
  r.patch("/config", async (c) => {
    const actor = await requireActor(deps, c, "admin:system:write"),
      input = parse(updateSystemConfigRequestSchema, await readJson(c));
    if (input.userId !== undefined || input.key === pinningKey)
      return c.json(
        service.scopedConfig(input.key, input.userId, input.value, {
          actor,
          reason: input.reason,
        }),
      );
    service.updateConfig(actor, { ...input, key: input.key });
    return c.json({ key: input.key, value: input.value });
  });
  r.post("/config/reset", async (c) => {
    const actor = await requireActor(deps, c, "admin:system:write");
    const input = parse(resetSystemConfigRequestSchema, await readJson(c));
    if (input.userId !== undefined || input.key === pinningKey)
      return c.json(
        service.scopedConfig(input.key, input.userId, undefined, {
          actor,
          reason: input.reason,
        }),
      );
    return c.json(service.resetConfig(actor, { ...input, key: input.key }));
  });
  r.post("/maintenance/:action", async (c) => {
    const actor = await requireActor(deps, c, "admin:system:write"),
      action = parse(z.enum(["enable", "disable"]), c.req.param("action"));
    const body = await readJson(c, true);
    let mode: MaintenanceMode = "normal",
      reason: string | undefined;
    if (action === "enable") {
      const input = parse(enableMaintenanceRequestSchema, body);
      mode = input.mode;
      reason = input.reason;
    }
    return c.json({ mode: service.maintenance(actor, action, mode, reason) });
  });
  r.post("/ticket-keys/:kid/revoke", async (c) => {
    const actor = await requireActor(deps, c, "admin:system:write"),
      input = parse(revokeTicketKeyRequestSchema, await readJson(c));
    service.revokeTicketKey(actor, c.req.param("kid"), input);
    return c.json({ kid: c.req.param("kid"), revoked: true });
  });
  return r;
}

export function createWorkerRouter(deps: AdminDependencies): Hono {
  const r = new Hono(),
    service = new AdminSystemService(deps);
  r.post("/:action", async (c) => {
    const actor = await requireActor(deps, c, "admin:system:write"),
      action = c.req.param("action");
    if (action !== "pause" && action !== "resume" && action !== "drain")
      throw new AppError("NOT_FOUND", "Route not found", 404);
    return c.json({ mode: service.worker(actor, action) });
  });
  return r;
}

export function createAuditRouter(deps: AdminDependencies): Hono {
  const querySchema = z.object({
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(50),
    action: z.string().trim().max(200).optional(),
    actor: z.string().trim().max(500).optional(),
    target: z.string().trim().max(500).optional(),
    result: z.string().trim().max(100).optional(),
    view: z.enum(["entries", "operations"]).optional(),
    outcome: z
      .enum(["succeeded", "failed", "in_progress", "no_result"])
      .optional(),
    from: z.iso.datetime().optional(),
    to: z.iso.datetime().optional(),
  });
  const r = new Hono(),
    service = new AdminSystemService(deps);
  r.get("/", async (c) => {
    await requireActor(deps, c, "admin:audit:read");
    const query = parse(querySchema, {
      page: c.req.query("page"),
      pageSize: c.req.query("pageSize"),
      action: c.req.query("action"),
      actor: c.req.query("actor"),
      target: c.req.query("target"),
      result: c.req.query("result"),
      view: c.req.query("view"),
      outcome: c.req.query("outcome"),
      from: c.req.query("from"),
      to: c.req.query("to"),
    });
    return c.json(await service.audit(query));
  });
  return r;
}
