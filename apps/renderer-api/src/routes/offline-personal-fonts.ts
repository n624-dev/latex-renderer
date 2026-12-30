import type { Handler, Hono } from "hono";

// Test-only alias for the authenticated internal handler. No proxy or listener.
export function mountOfflineRendererFonts(app: Hono, handler: Handler) {
  app.post("/api/v1/fonts/personal-preparation", handler);
}
