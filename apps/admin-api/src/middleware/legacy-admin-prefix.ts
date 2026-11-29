import type { Hono } from "hono";

/** Deprecated Standalone alias for the Admin API (see #455). */
export const LEGACY_ADMIN_PREFIX = "/admin/v1";

export function installLegacyAdminDeprecation(app: Hono): void {
  app.use(`${LEGACY_ADMIN_PREFIX}/*`, async (c, next) => {
    await next();
    // RFC 9745 structured date for 2026-11-29 00:00 UTC.
    c.header("Deprecation", "@1795910400");
  });
}
