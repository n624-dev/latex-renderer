import { storageDiagnosticsPreference } from "@latex-renderer/contracts";
import {
  localizedDiagnostic,
  localizedStorageQuotaDetails,
} from "@latex-renderer/shared/diagnostic-locale";
import { Hono } from "hono";
import { secureHeaders } from "hono/secure-headers";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import {
  AppError,
  publicPreviewErrorDetails,
  safeError,
} from "@latex-renderer/shared";
import { installGatewayForwarding } from "./gateway-forwarding.js";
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
  app.onError((error, c) => {
    const safe = safeError(error);
    const language = c.req.header("Accept-Language");
    if (safe.status === 503 && safe.code.startsWith("PREVIEW_"))
      c.header("Retry-After", "2");
    if (
      error instanceof AppError &&
      typeof error.details?.retryAfterSeconds === "number"
    )
      c.header("Retry-After", String(error.details.retryAfterSeconds));
    console.error(
      JSON.stringify({
        event: "renderer_api.error",
        code: safe.code,
        path: c.req.path,
      }),
    );
    return c.json(
      {
        error: {
          code: safe.code,
          message: localizedDiagnostic(safe.message, language),
          details: localizedStorageQuotaDetails(
            error, language, c.req.header("Prefer") === storageDiagnosticsPreference,
          ),
          ...publicPreviewErrorDetails(error),
        },
      },
      safe.status as ContentfulStatusCode,
    );
  });
  app.notFound((c) =>
    c.json({ error: { code: "NOT_FOUND", message: localizedDiagnostic("Route not found", c.req.header("Accept-Language")) } }, 404),
  );
  return app;
}
