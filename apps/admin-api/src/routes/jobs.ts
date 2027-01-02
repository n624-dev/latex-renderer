import { contentAccess } from "../services/content-access.js";
import { reviewedDownload } from "../services/content-download.js";
import { Hono } from "hono";
import { z } from "zod";
import {
  AppError,
  effectiveResourceLimits,
  pageSize,
} from "@latex-renderer/shared";
import { localizedDiagnostic } from "@latex-renderer/shared/diagnostic-locale";
import {
  createLegacyRenderTicketRequestSchema,
  adminMutationReasonRequestSchema,
  renderEngineSchema,
  renderOutputsSchema,
  sourceRenderTicketRequestSchema,
  type JobRetryResponse,
} from "@latex-renderer/contracts";
import { requestedPreviewResolution } from "@latex-renderer/database";
import { requireActor } from "../auth/actor.js";
import { AdminJobsService } from "../services/jobs.js";
import {
  adminArtifactResponse,
  adminArtifactsArchiveResponse,
  adminPreviewResponse,
} from "../services/artifacts.js";
import type { AdminDependencies } from "../types.js";
import { parse, readJson } from "./helpers.js";

export const jobDownloadSchema = adminMutationReasonRequestSchema.extend({
  includeSource: z.literal(true),
});

export function createJobsRouter(deps: AdminDependencies): Hono {
  const r = new Hono(),
    service = new AdminJobsService(deps);
  r.get("/", async (c) => {
    const actor = await requireActor(deps, c, "admin:jobs:read");
    const status = c.req.query("status"),
      query = c.req.query("query"),
      sourceId = c.req.query("sourceId");
    return c.json(
      service.list(
        {
          ...(status === undefined ? {} : { status }),
          ...(query === undefined ? {} : { query }),
          ...(sourceId === undefined ? {} : { sourceId }),
          cursor: c.req.query("cursor"),
          limit: pageSize(c.req.query("pageSize")),
        },
        c.req.query("includeAvailability") === "true",
        actor.type === "user",
      ),
    );
  });
  r.get("/render-targets", async (c) => {
    await requireActor(deps, c, "admin:jobs:write");
    return c.json({
      items: service.renderTargets(),
      sourceLimits: effectiveResourceLimits(deps),
    });
  });
  r.get("/render-capabilities", async (c) => {
    await requireActor(deps, c, "admin:jobs:write");
    return c.json(await service.renderCapabilities());
  });
  r.post("/render-tickets", async (c) => {
    const actor = await requireActor(deps, c, "admin:jobs:write"),
      key = c.req.header("Idempotency-Key");
    if (key === undefined)
      throw new AppError(
        "IDEMPOTENCY_KEY_REQUIRED",
        "A valid Idempotency-Key is required",
        400,
      );
    const input = parse(
        z.union([
          createLegacyRenderTicketRequestSchema(deps.maxUploadBytes).extend({
            apiKeyId: z.string().min(1).max(128),
            outputs: renderOutputsSchema,
            engine: renderEngineSchema.optional(),
          }),
          sourceRenderTicketRequestSchema.extend({
            apiKeyId: z.string().min(1).max(128),
          }),
        ]),
        await readJson(c),
      ),
      result = await service.createRender(actor, input, key);
    return c.json(result.value, result.status);
  });
  r.post("/source-tickets", async (c) => {
    const actor = await requireActor(deps, c, "admin:jobs:write"),
      key = c.req.header("Idempotency-Key");
    if (key === undefined)
      throw new AppError(
        "IDEMPOTENCY_KEY_REQUIRED",
        "A valid Idempotency-Key is required",
        400,
      );
    const input = parse(
        createLegacyRenderTicketRequestSchema(deps.maxUploadBytes).extend({
          apiKeyId: z.string().min(1).max(128),
          engine: renderEngineSchema.optional(),
        }),
        await readJson(c),
      ),
      result = await service.createSource(actor, input, key);
    return c.json(result.value, result.status);
  });
  r.post("/source-refs", async (c) => {
    const actor = await requireActor(deps, c, "admin:jobs:write"),
      input = parse(
        z
          .object({
            apiKeyId: z.string().min(1).max(128),
            sourceId: z.string().regex(/^source_[a-f0-9]{32}$/),
          })
          .strict(),
        await readJson(c),
      );
    return c.json(service.createSourceRef(actor, input), 201);
  });
  r.post("/bulk-delete", async (c) => {
    const actor = await requireActor(deps, c, "admin:jobs:write"),
      input = parse(
        z
          .object({
            ids: z
              .array(z.string().regex(/^job_[a-f0-9]{32}$/))
              .min(1)
              .max(100),
          })
          .strict(),
        await readJson(c),
      );
    const { accepted, rejected } = service.bulkDelete(actor, input.ids);
    const language = c.req.header("Accept-Language");
    return c.json(
      {
        accepted,
        rejected: rejected.map(({ id, code, message }) => ({
          id,
          code,
          message: localizedDiagnostic(message, language),
        })),
      },
      202,
    );
  });
  r.get("/:id", async (c) => {
    const actor = await requireActor(deps, c, "admin:jobs:read");
    const detail = service.get(c.req.param("id"));
    return c.json({
      ...detail,
      ...(actor.type === "user" &&
        deps.database.jobs.adminJobUsers([detail.id]).get(detail.id)),
      contentAccess: !!contentAccess(deps, actor, detail.user_id),
    });
  });
  r.post("/:id/download", async (c) => {
    const actor = await requireActor(deps, c, "admin:jobs:read");
    const input = parse(jobDownloadSchema, await readJson(c));
    return reviewedDownload(deps, c, actor, "job", c.req.param("id"), input);
  });
  r.post("/:id/access-ticket", async (c) => {
    await requireActor(deps, c, "admin:jobs:read");
    const actor = await requireActor(deps, c, "admin:jobs:write");
    return c.json(
      await service.issueAdminAccessTicket(actor, c.req.param("id")),
    );
  });
  r.get("/:id/archive", async (c) => {
    const actor = await requireActor(deps, c, "admin:jobs:read");
    return adminArtifactsArchiveResponse(
      deps,
      actor,
      c.req.param("id"),
      c.req.method === "HEAD",
    );
  });
  r.get("/:id/artifacts/*", async (c) => {
    const actor = await requireActor(deps, c, "admin:jobs:read");
    return adminArtifactResponse(
      deps,
      actor,
      c.req.param("id"),
      c.req.param("*") || c.req.path.split("/artifacts/").at(-1) || "",
      false,
      c.req.query("disposition") === "inline",
      undefined,
      c.req.method === "HEAD",
    );
  });
  r.get("/:id/previews/:name", async (c) => {
    const actor = await requireActor(deps, c, "admin:jobs:read");
    return adminPreviewResponse(
      deps,
      actor,
      c.req.param("id"),
      c.req.param("name"),
      c.req.raw.signal,
      undefined,
      c.req.method === "HEAD",
      requestedPreviewResolution(new URL(c.req.url).searchParams),
    );
  });
  r.post("/:id/cancel", async (c) => {
    const actor = await requireActor(deps, c, "admin:jobs:write");
    return c.json(service.cancel(actor, c.req.param("id")), 202);
  });
  r.post("/:id/retry", async (c) => {
    const actor = await requireActor(deps, c, "admin:jobs:write"),
      key = c.req.header("Idempotency-Key");
    if (key === undefined)
      throw new AppError(
        "IDEMPOTENCY_KEY_REQUIRED",
        "A valid Idempotency-Key is required",
        400,
      );
    const result = await service.retry(actor, c.req.param("id"), key);
    return c.json(
      {
        id: result.id,
        retryOfJobId: result.retryOfJobId,
      } satisfies JobRetryResponse,
      result.reused ? 200 : 202,
    );
  });
  r.post("/:id/retry-svg", async (c) => {
    const actor = await requireActor(deps, c, "admin:jobs:write"),
      key = c.req.header("Idempotency-Key");
    if (key === undefined)
      throw new AppError(
        "IDEMPOTENCY_KEY_REQUIRED",
        "A valid Idempotency-Key is required",
        400,
      );
    const result = await service.retrySvg(actor, c.req.param("id"), key);
    return c.json(result, result.reused ? 200 : 202);
  });
  r.delete("/:id", async (c) => {
    const actor = await requireActor(deps, c, "admin:jobs:write");
    service.delete(actor, c.req.param("id"));
    return c.body(null, 202);
  });
  return r;
}
