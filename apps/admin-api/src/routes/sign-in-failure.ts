import { safeError } from "@latex-renderer/shared";
import type { Context } from "hono";
import { logAdminError } from "../middleware/error-response.js";
import { wantsRecoveryPage } from "./recovery-confirmation.js";

function reason(error: unknown) {
  const { code, status } = safeError(error);
  switch (code) {
    case "OIDC_STATE_INVALID":
      return "timeout";
    case "ACCOUNT_DISABLED":
    case "AUTH_MODE_MISMATCH":
    case "IDENTITY_NOT_PROVISIONED":
    case "OIDC_PROVIDER_MISCONFIGURED":
      return "contact";
    default:
      return status === 429 || status >= 500 ? "unavailable" : "incomplete";
  }
}

/**
 * Returns a browser that opened an external sign-in address to the login page.
 * Other clients keep the JSON error, which the caller throws. The page explains one of four fixed
 * reasons, so nothing from the provider or the request is shown.
 */
export function signInFailure(
  c: Context,
  error: unknown,
  returnTo?: string,
): Response | undefined {
  if (c.req.method !== "GET" || !wantsRecoveryPage(c.req.raw.headers))
    return undefined;
  logAdminError(error, c);
  const query = new URLSearchParams({ reason: reason(error) });
  if (returnTo) query.set("return_to", returnTo);
  return c.redirect("/login/?" + query.toString(), 303);
}
