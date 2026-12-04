import {
  localizedDiagnostic,
  localizedStorageQuotaDetails,
} from "@latex-renderer/shared/diagnostic-locale";
import { Hono } from "hono";
import { proxy } from "hono/proxy";
import { secureHeaders } from "hono/secure-headers";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { IncomingMessage } from "node:http";
import {
  AppError,
  gatewayForwardingHeader,
  movedGatewayRoutes,
  publicPreviewErrorDetails,
  safeError,
  standaloneGatewayHeader,
  standaloneProbeAuthorization,
} from "@latex-renderer/shared";
import {
  createGatewayForwardingLimit,
  forwardingClientAddress,
} from "./gateway-forwarding-limit.js";
import { installNoStore } from "./middleware/no-store.js";
import { createRendererV1Router } from "./routes/index.js";
import type { RendererApiDependencies } from "./types.js";

export type { RendererApiDependencies } from "./types.js";

type NodeBindings = {
  incoming?: { socket: Pick<IncomingMessage["socket"], "remoteAddress"> };
};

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
  trustLoopbackProxy = false,
): Hono {
  const app = new Hono();
  app.use("*", secureHeaders());
  installNoStore(app);
  if (standalone) {
    const retryWait = createGatewayForwardingLimit();
    const probeRetryWait = createGatewayForwardingLimit();
    // Older Standalone proxies send these Gateway paths to the Renderer.
    for (const path of movedGatewayRoutes) {
      app.all(path, async (c) => {
        c.header(gatewayForwardingHeader, "1");
        const env = c.env as NodeBindings | undefined;
        const client = forwardingClientAddress(
          env?.incoming?.socket.remoteAddress,
          c.req.header("X-Latex-Renderer-Client-IP"),
          trustLoopbackProxy,
        );
        // The reserved Authorization value is rejected by Gateway before any
        // operation. Give those diagnostics a separate bounded rate limit.
        const wait =
          c.req.header("Authorization") === standaloneProbeAuthorization
            ? probeRetryWait(client)
            : retryWait(client);
        if (wait > 0) {
          c.header("Retry-After", String(Math.ceil(wait / 1000)));
          return c.json(
            {
              error: {
                code: "RATE_LIMITED",
                message: localizedDiagnostic(
                  "Too many requests",
                  c.req.header("Accept-Language"),
                ),
              },
            },
            429,
          );
        }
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
        const response = await proxy(target, {
          raw: c.req.raw,
          headers,
          redirect: "manual",
          customFetch: fetchGateway,
        });
        response.headers.delete(standaloneGatewayHeader);
        response.headers.set(gatewayForwardingHeader, "1");
        return response;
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
