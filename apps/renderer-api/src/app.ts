import {
  localizedDiagnostic,
  localizedStorageQuotaDetails,
} from "@latex-renderer/shared/diagnostic-locale";
import { Hono } from "hono";
import { proxy } from "hono/proxy";
import { secureHeaders } from "hono/secure-headers";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import {
  AppError,
  publicPreviewErrorDetails,
  safeError,
} from "@latex-renderer/shared";
import { installNoStore } from "./middleware/no-store.js";
import { createRendererV1Router } from "./routes/index.js";
import type { RendererApiDependencies } from "./types.js";

export type { RendererApiDependencies } from "./types.js";

const gatewayHeaderTimeoutMs = 30_000;

async function fetchGateway(request: Request): Promise<Response> {
  // The deadline covers connection establishment as well as response headers.
  // Only the client signal can cancel the download once headers arrive.
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), gatewayHeaderTimeoutMs);
  try {
    return await fetch(request, {
      signal: AbortSignal.any([request.signal, deadline.signal]),
    });
  } catch (error) {
    if (request.signal.aborted)
      throw error instanceof Error
        ? error
        : new Error("Client disconnected", { cause: error });
    const cause: unknown = error instanceof Error ? error.cause : undefined;
    const code =
      cause && typeof cause === "object" && "code" in cause
        ? cause.code
        : undefined;
    if (
      deadline.signal.aborted ||
      code === "UND_ERR_CONNECT_TIMEOUT" ||
      code === "UND_ERR_HEADERS_TIMEOUT" ||
      code === "ETIMEDOUT"
    )
      throw new AppError("GATEWAY_TIMEOUT", "Gateway request timed out", 504);
    throw new AppError("GATEWAY_ERROR", "Gateway request failed", 502);
  } finally {
    clearTimeout(timer);
  }
}

export function createRendererApp(
  deps: RendererApiDependencies,
  standalone = false,
): Hono {
  const app = new Hono();
  app.use("*", secureHeaders());
  installNoStore(app);
  if (standalone) {
    // Older Standalone proxies send these Gateway paths to the Renderer.
    for (const path of [
      "/api/v1/environment",
      "/api/v1/environment/*",
      "/api/v1/pdf-inspections/compare",
      "/api/v1/sources/downloads/*",
    ]) {
      app.all(path, (c) => {
        const incoming = new URL(c.req.url);
        const target = new URL("http://127.0.0.1:3105");
        target.pathname = incoming.pathname;
        target.search = incoming.search;
        const headers = new Headers();
        for (const name of [
          "Authorization",
          "Content-Type",
          "Content-Length",
          "Accept-Language",
          "Idempotency-Key",
          "Prefer",
        ]) {
          const value = c.req.header(name);
          if (value !== undefined) headers.set(name, value);
        }
        return proxy(target, {
          raw: c.req.raw,
          headers,
          redirect: "manual",
          customFetch: fetchGateway,
        });
      });
    }
  }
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
          details: localizedStorageQuotaDetails(error, language),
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
