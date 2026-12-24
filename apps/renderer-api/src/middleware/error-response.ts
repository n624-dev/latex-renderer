import { routePath } from "hono/route";
import { storageDiagnosticsPreference } from "@latex-renderer/contracts/storage-diagnostics";
import {
  AppError,
  publicPreviewErrorDetails,
  safeError,
} from "@latex-renderer/shared";
import {
  localizedDiagnostic,
  localizedStorageQuotaDetails,
} from "@latex-renderer/shared/diagnostic-locale";
import {
  errorBodyRequestId,
  errorLogFields,
} from "@latex-renderer/shared/request-diagnostics";
import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

export function handleRendererError(error: Error, c: Context): Response {
  const safe = safeError(error);
  const language = c.req.header("Accept-Language");
  const extended = c.req.header("Prefer") === storageDiagnosticsPreference;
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
      path: routePath(c, -1),
      ...errorLogFields(error, c.get("requestId")),
    }),
  );
  return c.json(
    {
      error: {
        code: safe.code,
        message: localizedDiagnostic(safe.message, language),
        details: localizedStorageQuotaDetails(error, language, extended),
        ...publicPreviewErrorDetails(error),
        ...errorBodyRequestId(c.get("requestId")),
      },
    },
    safe.status as ContentfulStatusCode,
  );
}
