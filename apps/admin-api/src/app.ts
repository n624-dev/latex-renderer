import { requestIdOptions } from "@latex-renderer/contracts/request-id";
import { ADMIN_API_PREFIX } from "@latex-renderer/shared";
import { localizedDiagnostic } from "@latex-renderer/shared/diagnostic-locale";
import {
  errorBodyRequestId,
  requestIdHeader,
} from "@latex-renderer/shared/request-diagnostics";
import { Hono } from "hono";
import { requestId } from "hono/request-id";
import { secureHeaders } from "hono/secure-headers";
import { installBodyLimit } from "./middleware/body-limit.js";
import { handleAdminError } from "./middleware/error-response.js";
import {
  installLegacyAdminDeprecation,
  LEGACY_ADMIN_PREFIX,
} from "./middleware/legacy-admin-prefix.js";
import { installRequestPolicy } from "./middleware/request-policy.js";
import { createAdminV1Router } from "./routes/index.js";
import { createAppV1Router } from "./routes/app.js";
import { createAuthenticationRouter } from "./routes/auth.js";
import { recoveryConfirmationPolicy } from "./routes/recovery-confirmation.js";
import { AdminSystemService } from "./services/system.js";
import type { AdminDependencies } from "./types.js";

export type { AdminActor, AdminDependencies } from "./types.js";

export function createAdminApp(deps: AdminDependencies): Hono {
  const app = new Hono();
  app.use("*", requestId(requestIdOptions));
  // Raw Response objects (including downloads) bypass Hono's prepared headers.
  app.use("*", async (c, next) => {
    await next();
    c.res.headers.set(requestIdHeader, c.get("requestId"));
  });
  // Run after secureHeaders on the response. Only the successful pairing
  // document needs its fixed stylesheet. Redirects keep the API policy.
  app.use("/auth/oidc/start", async (c, next) => {
    await next();
    if (
      c.req.method === "POST" &&
      c.res.status === 200 &&
      c.res.headers.get("Content-Type")?.startsWith("text/html;")
    ) {
      c.header("Content-Security-Policy", recoveryConfirmationPolicy);
      c.header("X-Robots-Tag", "noindex, nofollow");
      c.res.headers.append(
        "Vary",
        "Accept, Sec-Fetch-Mode, Sec-Fetch-Dest, Accept-Language, Cookie",
      );
    }
  });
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
  // Both prefixes share one router, so its limits count the requests of both.
  const adminRouter = createAdminV1Router(deps);
  app.route(ADMIN_API_PREFIX, adminRouter);
  app.route(LEGACY_ADMIN_PREFIX, adminRouter);
  app.route("/app/api/v1", createAppV1Router(deps));
  app.get("/health", (c) => c.json({ status: "ok" }));
  app.get("/health/rendering", async (c) => {
    const health = await new AdminSystemService(deps).renderingHealth();
    const publicHealth = { operational: health.operational };
    return health.operational
      ? c.json(publicHealth)
      : c.json(publicHealth, 503);
  });
  app.onError(handleAdminError);
  app.notFound((c) =>
    c.json(
      {
        error: {
          code: "NOT_FOUND",
          message: localizedDiagnostic(
            "Route not found",
            c.req.header("Accept-Language"),
          ),
          ...errorBodyRequestId(c.get("requestId")),
        },
      },
      404,
    ),
  );
  return app;
}
