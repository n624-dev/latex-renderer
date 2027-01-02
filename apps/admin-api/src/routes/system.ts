import { brandingInput, regenerateIcon } from "../services/server-brand.js";
import {
  fontPreferencesSchema,
  saveFontFetchPolicySchema,
} from "@latex-renderer/contracts/font-supply";
import { Hono } from "hono";
import { z } from "zod";
import {
  adminMutationReasonSchema,
  adminRetentionCleanupSchema,
  maintenanceModeSchema,
  utcTimestampSchema,
  type MaintenanceMode,
} from "@latex-renderer/contracts";
import { AppError, brandingKey } from "@latex-renderer/shared";
import {
  fontsourceContinuity,
  pinningKey,
  reviewExistingRetention,
  retentionSettingKeys,
  runtimeSettingKeys,
} from "@latex-renderer/database";
import {
  fontUpdateView,
  saveFontPreferences,
} from "../services/font-updates.js";
import { createFontsourceRouter, fontWriteOperation } from "./fontsource.js";
import { requireActor } from "../auth/actor.js";
import { AdminSystemService } from "../services/system.js";
import { readHttpsManagement } from "../services/https-management.js";
import type { AdminActor, AdminDependencies } from "../types.js";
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
  expiresAt: utcTimestampSchema,
});

function checkFontActor(expected: string | undefined, actor: AdminActor) {
  if (
    expected !== undefined &&
    expected !== `${actor.role}:${encodeURIComponent(actor.userId)}`
  )
    throw new AppError("ADMIN_FORBIDDEN", "Admin access is not permitted", 403);
}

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
      ...(fontsourceContinuity(deps.database.raw).paused
        ? { fontsourcePaused: true }
        : {}),
      ...(revoked.length
        ? { revokedTicketKids: revoked.map((row) => row.kid) }
        : {}),
      reverseProxyWarning: await service.reverseProxyStatus(),
      ...(deps.deploymentMode === "standalone"
        ? { httpsManagement: await readHttpsManagement(deps.httpsStatusSource) }
        : {}),
    });
  });
  r.get("/font-fetch-policy", async (c) => {
    const actor = await requireActor(deps, c, "admin:system:read");
    checkFontActor(c.req.header("X-Expected-Admin-Actor"), actor);
    parse(z.strictObject({}), c.req.query());
    return c.json(service.fontFetchPolicy());
  });
  r.patch("/font-fetch-policy", async (c) => {
    const operation = await fontWriteOperation(deps, c);
    const { actor, db, signal } = operation;
    checkFontActor(c.req.header("X-Expected-Admin-Actor"), actor);
    parse(z.strictObject({}), c.req.query());
    const version = db.users.get(actor.userId)?.security_version;
    const input = parse(saveFontFetchPolicySchema, await readJson(c));
    return c.json(
      service.saveFontFetchPolicy(
        actor,
        input,
        () =>
          !signal.aborted &&
          version !== undefined &&
          operation.current()?.securityVersion === version,
      ),
    );
  });
  r.get("/font-updates", async (c) => {
    const actor = await requireActor(deps, c, "admin:system:read");
    // A later /me can see a different session. Only the authenticated actor
    // selects the account, even when the request carries a cached ETag.
    checkFontActor(c.req.header("X-Expected-Admin-Actor"), actor);
    return c.json(
      fontUpdateView(deps, actor, c.req.header("X-Font-Family-Links") === "1"),
    );
  });
  r.patch("/font-updates", async (c) => {
    const operation = await fontWriteOperation(deps, c);
    const { actor } = operation;
    checkFontActor(c.req.header("X-Expected-Admin-Actor"), actor);
    parse(z.strictObject({}), c.req.query());
    const input = parse(fontPreferencesSchema, await readJson(c));
    return c.json(
      saveFontPreferences(
        deps,
        actor,
        input,
        () => operation.current() !== undefined,
      ),
    );
  });
  r.route("/fontsource", createFontsourceRouter(deps));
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
  r.post("/branding", async (c) => {
    let actor = await requireActor(deps, c, "admin:system:write");
    const input = parse(brandingInput, await readJson(c));
    const expected = deps.database.settings.get(brandingKey);
    if ("reset" in input)
      return c.json(service.setBrand(actor, input.reason, expected));
    const images =
      typeof input.icon === "string"
        ? await regenerateIcon(deps, actor.userId, input.icon, c.req.raw.signal)
        : input.icon;
    if (input.icon) actor = await requireActor(deps, c, "admin:system:write");
    return c.json(
      service.setBrand(actor, input.reason, expected, input.name, images),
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
    from: utcTimestampSchema.optional(),
    to: utcTimestampSchema.optional(),
  });
  const r = new Hono(),
    service = new AdminSystemService(deps);
  r.get("/", async (c) => {
    const actor = await requireActor(deps, c, "admin:audit:read");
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
    return c.json(await service.audit(query, actor));
  });
  return r;
}
