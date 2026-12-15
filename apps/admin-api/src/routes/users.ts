import { Hono } from "hono";
import { z } from "zod";
import {
  adminMutationReasonRequestSchema,
  createUserSchema,
  roleSchema,
  userDisplayNameSchema,
} from "@latex-renderer/contracts";
import { pageSize } from "@latex-renderer/shared";
import { requireActor } from "../auth/actor.js";
import { UsersService } from "../services/users.js";
import type { AdminDependencies } from "../types.js";
import { parse, readJson } from "./helpers.js";

export const resetPasswordRequestSchema = adminMutationReasonRequestSchema.extend({
  loginName: z.string().regex(/^[a-z0-9][a-z0-9._-]{2,63}$/),
  password: z.string().min(12).max(1024),
});
export const updateUserRequestSchema = z.object({
  email: z.email().max(320).nullable().optional(),
  displayName: userDisplayNameSchema.optional(),
  role: roleSchema.optional(),
}).refine(
  (value) =>
    value.email !== undefined ||
    value.displayName !== undefined ||
    value.role !== undefined,
);

export function createUsersRouter(deps: AdminDependencies): Hono {
  const router = new Hono();
  const service = new UsersService(deps);

  router.get("/", async (c) => {
    await requireActor(deps, c, "admin:users:read");
    return c.json(
      service.list({
        cursor: c.req.query("cursor"),
        limit: pageSize(c.req.query("pageSize")),
        query: c.req.query("query"),
      }),
    );
  });

  router.get("/:id", async (c) => {
    await requireActor(deps, c, "admin:users:read");
    return c.json(service.get(c.req.param("id")));
  });

  router.post("/", async (c) => {
    const actor = await requireActor(deps, c, "admin:users:write");
    const input = parse(createUserSchema, await readJson(c));
    return c.json({ id: await service.create(actor, input) }, 201);
  });

  router.post("/:id/enable", async (c) => {
    const actor = await requireActor(deps, c, "admin:users:write");
    return c.json(service.changeStatus(actor, c.req.param("id"), "enable"));
  });

  router.post("/:id/disable", async (c) => {
    const actor = await requireActor(deps, c, "admin:users:write");
    return c.json(service.changeStatus(actor, c.req.param("id"), "disable"));
  });

  router.post("/:id/identities/:identityId/unlink", async (c) => {
    const actor = await requireActor(deps, c, "admin:users:write");
    const input = parse(
      adminMutationReasonRequestSchema,
      await readJson(c),
    );
    return c.json(
      service.unlinkIdentity(
        actor,
        c.req.param("id"),
        c.req.param("identityId"),
        input.reason,
      ),
    );
  });

  router.post("/:id/password", async (c) => {
    const actor = await requireActor(deps, c, "admin:users:write");
    const input = parse(
      resetPasswordRequestSchema,
      await readJson(c),
    );
    return c.json(await service.resetPassword(actor, c.req.param("id"), input));
  });

  router.patch("/:id", async (c) => {
    const actor = await requireActor(deps, c, "admin:users:write");
    const input = parse(
      updateUserRequestSchema,
      await readJson(c),
    );
    service.update(actor, c.req.param("id"), input);
    return c.json({ id: c.req.param("id"), updated: true });
  });

  return router;
}
