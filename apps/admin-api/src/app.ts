import { requestIdOptions } from "@latex-renderer/contracts/request-id";
import { ADMIN_API_PREFIX } from "@latex-renderer/shared";
import { requestIdHeader } from "@latex-renderer/shared/request-diagnostics";
import { Hono } from "hono";
import { requestId } from "hono/request-id";
import { secureHeaders } from "hono/secure-headers";
import { installBodyLimit } from "./middleware/body-limit.js";
import {
  handleAdminError,
  handleAdminNotFound,
} from "./middleware/error-response.js";
import {
  installLegacyAdminDeprecation,
  LEGACY_ADMIN_PREFIX,
} from "./middleware/legacy-admin-prefix.js";
import { installRequestPolicy } from "./middleware/request-policy.js";
import { createAdminV1Router } from "./routes/index.js";
import { createAppV1Router } from "./routes/app.js";
import { createAuthenticationRouter } from "./routes/auth.js";
import { recoveryConfirmationHeaders } from "./routes/recovery-confirmation.js";
import { AdminSystemService } from "./services/system.js";
import type { AdminDependencies } from "./types.js";

export type { AdminActor, AdminDependencies } from "./types.js";

export function createAdminApp(deps: AdminDependencies): Hono {
  const app = new Hono();
  if (deps.deploymentMode === "standalone" && deps.hostnameEvidence)
    app.use("*", deps.hostnameEvidence.middleware);
  app.use("*", requestId(requestIdOptions));
  // Raw Response objects (including downloads) bypass Hono's prepared headers.
  app.use("*", async (c, next) => {
    await next();
    c.res.headers.set(requestIdHeader, c.get("requestId"));
  });
  app.use("/auth/oidc/start", recoveryConfirmationHeaders);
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
  app.notFound(handleAdminNotFound);
  return app;
}
