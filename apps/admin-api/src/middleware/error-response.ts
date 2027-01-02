import { cleanupRecovery } from "@latex-renderer/contracts/renderer-mcp-definitions";
import { routePath } from "hono/route";
import { OidcProviderError } from "@latex-renderer/auth";
import { storageDiagnosticsPreference } from "@latex-renderer/contracts/storage-diagnostics";
import {
  AppError,
  publicPreviewErrorDetails,
  safeError,
} from "@latex-renderer/shared";
import {
  errorBodyRequestId,
  errorLogFields,
} from "@latex-renderer/shared/request-diagnostics";
import {
  localizedDiagnostic,
  localizedStorageQuotaDetails,
} from "@latex-renderer/shared/diagnostic-locale";
import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

export function logAdminError(error: unknown, c: Context): void {
  // Fixed categories only: no provider URL, response content or credential.
  if (error instanceof OidcProviderError)
    console.error(
      JSON.stringify({
        event: "admin_api.oidc_provider_failure",
        stage: error.stage,
        kind: error.kind,
        requestId: c.get("requestId"),
      }),
    );
  console.error(
    JSON.stringify({
      event: "admin_api.error",
      code: safeError(error).code,
      path: routePath(c, -1),
      ...errorLogFields(error, c.get("requestId")),
    }),
  );
}

export function handleAdminError(error: Error, c: Context): Response {
  const safe = safeError(error);
  const language = c.req.header("Accept-Language");
  const extended = c.req.header("Prefer") === storageDiagnosticsPreference;
  if (
    (safe.status === 429 || safe.status === 503) &&
    c.req.path.startsWith("/app/api/v1/fonts")
  ) {
    const retry =
      error instanceof AppError ? error.details?.retryAfterSeconds : undefined;
    c.header("Retry-After", String(typeof retry === "number" ? retry : 2));
  }
  if (safe.status === 503 && safe.code.startsWith("PREVIEW_"))
    c.header("Retry-After", "2");
  logAdminError(error, c);
  return c.json(
    {
      error: {
        code: safe.code,
        message: localizedDiagnostic(safe.message, language),
        details: localizedStorageQuotaDetails(error, language, extended),
        ...publicPreviewErrorDetails(error),
        ...cleanupRecovery(
          safe.code,
          error instanceof AppError
            ? error.details?.cleanupRetention
            : undefined,
        ),
        ...errorBodyRequestId(c.get("requestId")),
      },
    },
    safe.status as ContentfulStatusCode,
  );
}

export function handleAdminNotFound(c: Context): Response {
  return c.json(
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
  );
}
