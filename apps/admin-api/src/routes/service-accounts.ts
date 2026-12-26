import { Hono } from "hono";
import { z } from "zod";
import {
  createApiKeySchema,
  createServiceAccountSchema,
} from "@latex-renderer/contracts";
import { pageSize } from "@latex-renderer/shared";
import { requireActor } from "../auth/actor.js";
import { AdminApiKeysService } from "../services/api-keys.js";
import { ServiceAccountsService } from "../services/service-accounts.js";
import type { AdminDependencies } from "../types.js";
import { parse, readJson } from "./helpers.js";

export const updateServiceAccountRequestSchema = createServiceAccountSchema
  .omit({ ownerUserId: true })
  .partial()
  .refine(
    (value) => value.name !== undefined || value.clientType !== undefined,
  );

export function createServiceAccountsRouter(deps: AdminDependencies): Hono {
  const r = new Hono(),
    service = new ServiceAccountsService(deps),
    keys = new AdminApiKeysService(deps);
  r.get("/", async (c) => {
    await requireActor(deps, c, "admin:service-accounts:read");
    return c.json(
      service.list({
        cursor: c.req.query("cursor"),
        limit: pageSize(c.req.query("pageSize")),
        query: c.req.query("query"),
      }),
    );
  });
  r.get("/:id", async (c) => {
    await requireActor(deps, c, "admin:service-accounts:read");
    return c.json(service.get(c.req.param("id")));
  });
  r.post("/", async (c) => {
    const actor = await requireActor(deps, c, "admin:service-accounts:write"),
      input = parse(createServiceAccountSchema, await readJson(c));
    return c.json({ id: service.create(actor, input) }, 201);
  });
  r.post("/:id/api-keys", async (c) => {
    const actor = await requireActor(deps, c, "admin:api-keys:write"),
      input = parse(createApiKeySchema, await readJson(c));
    return c.json(keys.create(actor, c.req.param("id"), input), 201);
  });
  r.post("/:id/:action", async (c) => {
    const actor = await requireActor(deps, c, "admin:service-accounts:write"),
      action = parse(z.enum(["enable", "disable"]), c.req.param("action"));
    return c.json(service.changeStatus(actor, c.req.param("id"), action));
  });
  r.patch("/:id", async (c) => {
    const actor = await requireActor(deps, c, "admin:service-accounts:write"),
      input = parse(updateServiceAccountRequestSchema, await readJson(c));
    service.update(actor, c.req.param("id"), input);
    return c.json({ id: c.req.param("id"), updated: true });
  });
  r.delete("/:id", async (c) => {
    const actor = await requireActor(deps, c, "admin:service-accounts:write");
    service.delete(actor, c.req.param("id"));
    return c.body(null, 204);
  });
  return r;
}
