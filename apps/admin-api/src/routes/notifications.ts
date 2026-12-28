import { setTimeout as delay } from "node:timers/promises";
import { Hono } from "hono";
import { z } from "zod";
import { requireActor } from "../auth/actor.js";
import { Notifications } from "../services/notifications.js";
import type { AdminDependencies } from "../types.js";
import { parse } from "./helpers.js";

export function createNotificationsRouter(deps: AdminDependencies): Hono {
  const router = new Hono();
  const store = new Notifications(deps.database);
  router.get("/", async (c) => {
    const actor = await requireActor(deps, c, "admin:system:read");
    const query = parse(
      z.strictObject({ all: z.enum(["true", "false"]).optional() }),
      c.req.query(),
    );
    // Keep stored results available even if a controller is timing out.
    if (deps.refreshNotifications)
      await Promise.race([
        deps.refreshNotifications(),
        delay(2000, undefined, { ref: false }),
      ]);
    return c.json({
      items: store.list(actor, query.all === "true"),
      ...(actor.role === "owner" &&
      query.all === "true" &&
      deps.notificationDelivery
        ? { delivery: deps.notificationDelivery.status() }
        : {}),
    });
  });
  router.get("/:id", async (c) => {
    const actor = await requireActor(deps, c, "admin:system:read");
    return c.json(store.get(actor, c.req.param("id")));
  });
  router.post("/:id/seen", async (c) => {
    const actor = await requireActor(deps, c, "admin:system:write");
    return c.json(store.markSeen(actor, c.req.param("id")));
  });
  return router;
}
