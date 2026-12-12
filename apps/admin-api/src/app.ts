import { storageDiagnosticsPreference } from "@latex-renderer/contracts";
import {
  localizedDiagnostic,
  localizedStorageQuotaDetails,
} from "@latex-renderer/shared/diagnostic-locale";
import { Hono } from "hono";
import { secureHeaders } from "hono/secure-headers";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import {
  ADMIN_API_PREFIX,
  publicPreviewErrorDetails,
  safeError,
} from "@latex-renderer/shared";
import { installBodyLimit } from "./middleware/body-limit.js";
import { installLegacyAdminDeprecation, LEGACY_ADMIN_PREFIX } from "./middleware/legacy-admin-prefix.js";
import { installRequestPolicy } from "./middleware/request-policy.js";
import { createAdminV1Router } from "./routes/index.js";
import { createAppV1Router } from "./routes/app.js";
import { createAuthenticationRouter } from "./routes/auth.js";
import { AdminSystemService } from "./services/system.js";
import type { AdminDependencies } from "./types.js";

export type { AdminActor, AdminDependencies } from "./types.js";

export function createAdminApp(deps: AdminDependencies): Hono {
  const app = new Hono();
  app.use(
    "*",
    secureHeaders({
      contentSecurityPolicy: { defaultSrc: ["'none'"] },
      xFrameOptions: "DENY",
    }),
  );
  installLegacyAdminDeprecation(app);
  installRequestPolicy(app, deps);
  installBodyLimit(app, 64 * 1024);
  app.route("/auth", createAuthenticationRouter(deps));
  app.route(ADMIN_API_PREFIX, createAdminV1Router(deps));
  app.route(LEGACY_ADMIN_PREFIX, createAdminV1Router(deps));
  app.route("/app/api/v1", createAppV1Router(deps));
  app.get("/health", (c) => c.json({ status: "ok" }));
  app.get("/health/rendering", (c) => {
    const health = new AdminSystemService(deps).renderingHealth();
    const publicHealth = { operational: health.operational };
    return health.operational
      ? c.json(publicHealth)
      : c.json(publicHealth, 503);
  });
  app.onError((error, c) => {
    const safe = safeError(error);
    const language = c.req.header("Accept-Language");
    if (safe.status === 503 && safe.code.startsWith("PREVIEW_"))
      c.header("Retry-After", "2");
    console.error(
      JSON.stringify({
        event: "admin_api.error",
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
