import { localizedDiagnostic } from "@latex-renderer/shared/diagnostic-locale";
import { Hono } from "hono";
import { secureHeaders } from "hono/secure-headers";
import { installGatewayForwarding } from "./gateway-forwarding.js";
import { handleRendererError } from "./middleware/error-response.js";
import { installNoStore } from "./middleware/no-store.js";
import { createRendererV1Router } from "./routes/index.js";
import type { RendererApiDependencies } from "./types.js";

export type { RendererApiDependencies } from "./types.js";

export function createRendererApp(
  deps: RendererApiDependencies,
  standalone = false,
  trustLoopbackProxy = false,
): Hono {
  const app = new Hono();
  app.use("*", secureHeaders());
  installNoStore(app);
  if (standalone) installGatewayForwarding(app, trustLoopbackProxy);
  app.route("/api/v1", createRendererV1Router(deps));
  app.route("/v1", createRendererV1Router(deps));
  app.get("/health", (c) => c.json({ status: "ok" }));
  app.get("/ready", async (c) => {
    deps.database.raw.prepare("SELECT 1").get();
    const { statfs } = await import("node:fs/promises");
    await statfs(deps.storageRoot);
    return c.json({ status: "ready" });
  });
  app.onError(handleRendererError);
  app.notFound((c) =>
    c.json({ error: { code: "NOT_FOUND", message: localizedDiagnostic("Route not found", c.req.header("Accept-Language")) } }, 404),
  );
  return app;
}
