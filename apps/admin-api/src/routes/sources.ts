import { contentAccess } from "../services/content-access.js";
import { reviewedDownload } from "../services/content-download.js";
import { Hono } from "hono";
import { z } from "zod";
import {
  adminMutationReasonRequestSchema,
  renderEngineSchema,
  renderOutputsSchema,
  sourceDownloadPathSchema,
} from "@latex-renderer/contracts";
import { AppError, pageSize } from "@latex-renderer/shared";
import { requireActor } from "../auth/actor.js";
import { AdminSourcesService } from "../services/sources.js";
import type { AdminDependencies } from "../types.js";
import { parse, readJson } from "./helpers.js";

export const sourceDownloadSchema = adminMutationReasonRequestSchema.extend({
  file: sourceDownloadPathSchema.optional(),
  sha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
});

export function createSourcesRouter(deps: AdminDependencies): Hono {
  const router = new Hono(),
    service = new AdminSourcesService(deps);
  router.get("/", async (c) => {
    await requireActor(deps, c, "admin:jobs:read");
    const query = c.req.query("query"),
      status = c.req.query("status");
    return c.json(
      service.list({
        ...(query === undefined ? {} : { query }),
        ...(status === undefined ? {} : { status }),
        cursor: c.req.query("cursor"),
        limit: pageSize(c.req.query("pageSize")),
      }),
    );
  });
  router.get("/:id", async (c) => {
    const actor = await requireActor(deps, c, "admin:jobs:read");
    const detail = service.get(c.req.param("id"), {
      cursor: c.req.query("cursor"),
      limit: pageSize(c.req.query("pageSize")),
    });
    return c.json({
      ...detail,
      contentAccess: !!contentAccess(deps, actor, detail.owner_user_id),
    });
  });
  router.post("/:id/download", async (c) => {
    const actor = await requireActor(deps, c, "admin:jobs:read");
    const input = parse(sourceDownloadSchema, await readJson(c));
    return reviewedDownload(deps, c, actor, "source", c.req.param("id"), input);
  });
  router.post("/:id/render", async (c) => {
    const actor = await requireActor(deps, c, "admin:jobs:write"),
      key = c.req.header("Idempotency-Key");
    if (key === undefined)
      throw new AppError(
        "IDEMPOTENCY_KEY_REQUIRED",
        "A valid Idempotency-Key is required",
        400,
      );
    const input = parse(
        z
          .object({
            apiKeyId: z.string().min(1).max(128),
            entrypoint: z.string().min(1).max(240).optional(),
            engine: renderEngineSchema.optional(),
            outputs: renderOutputsSchema,
          })
          .strict(),
        await readJson(c),
      ),
      result = await service.render(actor, c.req.param("id"), input, key);
    return c.json(result.value, result.status);
  });
  router.post("/:id/source-ref", async (c) => {
    const actor = await requireActor(deps, c, "admin:jobs:write"),
      input = parse(
        z.object({ apiKeyId: z.string().min(1).max(128) }).strict(),
        await readJson(c),
      );
    return c.json(
      service.createRef(actor, c.req.param("id"), input.apiKeyId),
      201,
    );
  });
  router.delete("/:id", async (c) => {
    const actor = await requireActor(deps, c, "admin:jobs:write");
    service.delete(actor, c.req.param("id"));
    return c.body(null, 202);
  });
  return router;
}
