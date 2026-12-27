import { SignInRequests } from "@latex-renderer/database";
import { Hono } from "hono";
import { appendSetCookies } from "@latex-renderer/auth";
import { z } from "zod";
import { changeContentAccess } from "../services/content-access.js";
import { parse, readJson } from "./helpers.js";
import { requireActor, requireOwnerActor } from "../auth/actor.js";
import type { AdminDependencies } from "../types.js";
import { createBackupsRouter } from "./backups.js";
import { createNotificationsRouter } from "./notifications.js";
import { createApiKeysRouter } from "./api-keys.js";
import { createJobsRouter } from "./jobs.js";
import { createServiceAccountsRouter } from "./service-accounts.js";
import { createSourcesRouter } from "./sources.js";
import {
  createAuditRouter,
  createSystemRouter,
  createWorkerRouter,
} from "./system.js";
import { createTexEnvironmentRouter } from "./tex-environment.js";
import { createUpdatesRouter } from "./updates.js";
import { createUsersRouter } from "./users.js";

export const contentAccessSchema = z
  .strictObject({
    type: z.enum(["user", "admin_key"]),
    id: z.string().min(1).max(200),
    enabled: z.boolean().optional(),
    expectedVersion: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  })
  .refine(
    ({ enabled, expectedVersion }) =>
      (enabled === undefined) === (expectedVersion === undefined),
  );

export function createAdminV1Router(deps: AdminDependencies): Hono {
  const r = new Hono();
  r.get("/session", async (c) => {
    const session = await deps.browserAuth.establishSession(c.req.raw);
    appendSetCookies(c.res.headers, session.cookies);
    return c.json({
      authenticated: true,
      authMode: session.principal.authMode,
      csrfToken: session.csrfToken,
      user: {
        id: session.principal.user.id,
        email: session.principal.user.email,
        displayName: session.principal.user.display_name,
        role: session.principal.user.role,
        status: session.principal.user.status,
      },
    });
  });
  r.get("/me", async (c) => {
    const actor = await requireActor(deps, c, "admin:users:read"),
      user = deps.database.users.get(actor.userId),
      displayLocale =
        actor.type === "user"
          ? deps.database.users.displayLocale(actor.userId)
          : null;
    const requestCount = deps.browserAuth.externalProvider
      ? new SignInRequests(deps.database).count(new Date().toISOString())
      : 0;
    return c.json({
      ...(requestCount ? { requestCount } : {}),
      userId: actor.userId,
      displayName: user?.display_name ?? actor.userId,
      role: actor.role,
      ...(displayLocale === null ? {} : { displayLocale }),
    });
  });
  r.post("/content-access", async (c) => {
    const actor = await requireOwnerActor(deps, c, "admin:users:write");
    const input = parse(contentAccessSchema, await readJson(c));
    return c.json(changeContentAccess(deps, actor, input));
  });
  r.route("/users", createUsersRouter(deps));
  r.route("/service-accounts", createServiceAccountsRouter(deps));
  r.route("/api-keys", createApiKeysRouter(deps));
  r.route("/jobs", createJobsRouter(deps));
  r.route("/sources", createSourcesRouter(deps));
  r.route("/system", createSystemRouter(deps));
  r.route("/worker", createWorkerRouter(deps));
  r.route("/tex-environment", createTexEnvironmentRouter(deps));
  r.route("/updates", createUpdatesRouter(deps));
  r.route("/backups", createBackupsRouter(deps));
  r.route("/notifications", createNotificationsRouter(deps));
  r.route("/audit-logs", createAuditRouter(deps));
  return r;
}
