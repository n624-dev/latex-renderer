import {
  lockdownGeneration,
  ordinaryRequest,
  requestGeneration,
} from "@latex-renderer/database";
import { requestIdOptions } from "@latex-renderer/contracts/request-id";
import { routePath } from "hono/route";
import { cleanupRecovery } from "@latex-renderer/contracts/renderer-mcp-definitions";
import {
  localFontPreparationDiagnostic,
  storageDiagnosticsPreference,
} from "@latex-renderer/contracts";
import {
  errorBodyRequestId,
  errorLogFields,
  requestIdHeader,
} from "@latex-renderer/shared/request-diagnostics";
import { Hono } from "hono";
import { requestId } from "hono/request-id";
import { secureHeaders } from "hono/secure-headers";
import { AppError, lockdownResponse, safeError } from "@latex-renderer/shared";
import {
  isDraftReplyQuotaErrorCode,
  localizedDiagnostic,
  localizedStorageQuotaDetails,
} from "@latex-renderer/shared/diagnostic-locale";
import { createInternalV1Router } from "./routes.js";
import type { InternalApiDependencies } from "./types.js";
export type { InternalApiDependencies } from "./types.js";
export function createInternalApp(deps: InternalApiDependencies): Hono {
  const app = new Hono();
  app.use("*", requestId(requestIdOptions));
  // Raw Response objects (including downloads) bypass Hono's prepared headers.
  app.use("*", async (c, next) => {
    await next();
    c.res.headers.set(requestIdHeader, c.get("requestId"));
  });
  app.use("*", secureHeaders());
  app.use("*", async (c, next) => {
    c.header(
      "Cache-Control",
      "private, no-store, no-cache, max-age=0, must-revalidate",
    );
    c.header("Cloudflare-CDN-Cache-Control", "no-store");
    c.header("CDN-Cache-Control", "no-store");
    c.header("Pragma", "no-cache");
    c.header("Expires", "0");
    await next();
  });
  app.use("*", async (c, next) => {
    if (c.req.path === "/health") return next();
    const expected = c.req.header("X-Renderer-Generation");
    await ordinaryRequest(deps.database, c, c.get("requestId"), async () => {
      if (
        expected !== undefined &&
        expected !== (requestGeneration() || "initial")
      ) {
        c.res = lockdownResponse(c.get("requestId"));
        return;
      }
      await next();
    });
  });
  app.route("/internal/v1", createInternalV1Router(deps));
  app.get("/health", (c) => {
    // A slow Gateway intake can check access without changing liveness.
    if (c.req.method === "HEAD") {
      const generation = lockdownGeneration(deps.database);
      c.header(
        "X-Renderer-Access",
        generation === undefined ? "stopped" : "open",
      );
      if (generation !== undefined)
        c.header("X-Renderer-Generation", generation || "initial");
      if (generation) {
        const row = deps.database.settings.get("lockdown_generation");
        if (row && JSON.parse(row.value_json) === generation)
          c.header(
            "X-Renderer-Generation-Age-Ms",
            String(Date.now() - Date.parse(row.updated_at)),
          );
      }
    }
    return c.json({ status: "ok" });
  });
  app.onError((error, c) => {
    const { code, message: originalMessage, status } = safeError(error);
    console.error(
      JSON.stringify({
        event: "internal_api.error",
        code,
        path: routePath(c, -1),
        ...errorLogFields(error, c.get("requestId")),
      }),
    );
    if (
      (status === 429 || status === 503) &&
      c.req.path.startsWith("/internal/v1/fonts")
    ) {
      const retry =
        error instanceof AppError
          ? error.details?.retryAfterSeconds
          : undefined;
      c.header("Retry-After", String(typeof retry === "number" ? retry : 2));
    }
    const currentVersion =
      error instanceof AppError &&
      (code === "DRAFT_VERSION_CONFLICT" ||
        code === "DOCUMENT_CONDITIONS_CONFLICT")
        ? error.details?.currentVersion
        : undefined;
    const recovery =
      currentVersion === null ||
      (typeof currentVersion === "number" &&
        Number.isSafeInteger(currentVersion) &&
        currentVersion >= 0)
        ? { currentVersion }
        : {};
    const language = c.req.header("Accept-Language");
    const font = localFontPreparationDiagnostic(
      code,
      status,
      error instanceof AppError ? error.details : undefined,
      (template) => localizedDiagnostic(template, language),
    );
    const message = font?.message ?? originalMessage;
    const extended = c.req.header("Prefer") === storageDiagnosticsPreference;
    return c.json(
      {
        error: {
          code,
          message:
            c.req.path.startsWith("/internal/v1/fonts") ||
            code.startsWith("FONT_") ||
            code === "INVALID_FONT" ||
            code === "USER_STORAGE_QUOTA" ||
            code === "OUTPUTS_PROTECTED" ||
            code === "PROJECT_HAS_KEPT_OUTPUTS" ||
            code === "RETENTION_CHANGED" ||
            code === "RETENTION_CONFLICT" ||
            (code === "DRAFT_VERSION_CONFLICT" &&
              c.req.method === "GET" &&
              c.req.path.endsWith("/draft")) ||
            (extended && isDraftReplyQuotaErrorCode(code))
              ? localizedDiagnostic(message, language)
              : message,
          details:
            font?.details ??
            localizedStorageQuotaDetails(error, language, extended),
          ...recovery,
          ...errorBodyRequestId(c.get("requestId")),
          ...cleanupRecovery(
            code,
            error instanceof AppError
              ? error.details?.cleanupRetention
              : undefined,
          ),
        },
      },
      status as 400,
    );
  });
  app.notFound((c) =>
    c.json(
      {
        error: {
          code: "NOT_FOUND",
          message: "Route not found",
          ...errorBodyRequestId(c.get("requestId")),
        },
      },
      404,
    ),
  );
  return app;
}
