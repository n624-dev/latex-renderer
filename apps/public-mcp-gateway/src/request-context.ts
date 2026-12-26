import { AsyncLocalStorage } from "node:async_hooks";
import type { ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { rendererRelayEnrollmentPaths } from "@latex-renderer/contracts";

/**
 * The gateway assigns its own request ID to every incoming request. Calls the
 * gateway makes to a Renderer while serving that request carry the same ID,
 * so one ID connects the gateway log with the Renderer log.
 */
const context = new AsyncLocalStorage<string>();

export function newGatewayRequestId(): string {
  return randomUUID();
}

export function withGatewayRequestId<T>(requestId: string, action: () => T): T {
  return context.run(requestId, action);
}

export function currentGatewayRequestId(): string | undefined {
  return context.getStore();
}

/** Keep the request ID while a streamed response body is read later. */
export function bodyWithGatewayRequestId(
  requestId: string,
  body: ReadableStream<Uint8Array>,
  outgoing?: ServerResponse,
): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  let cancelled = false;
  const failure = JSON.stringify({
    event: "public_mcp_gateway.stream_failed",
    requestId,
  });
  let reported = false;
  function reportFailure() {
    if (reported) return;
    reported = true;
    console.error(failure);
  }
  // The reader can close while the final write is still buffered.
  outgoing?.once("close", () => {
    if (!outgoing.writableFinished) reportFailure();
  });
  if (outgoing?.destroyed && !outgoing.writableFinished) reportFailure();
  return new ReadableStream<Uint8Array>({
    pull: (controller) =>
      context.run(requestId, async () => {
        try {
          const { done, value } = await reader.read();
          if (cancelled) return;
          if (done) controller.close();
          else controller.enqueue(value);
        } catch {
          if (cancelled) return;
          reportFailure();
          if (outgoing) {
            // Abort the HTTP response here so the adapter sees no second error.
            outgoing.destroy();
            controller.close();
          } else {
            controller.error(new Error("Response stream failed"));
          }
        }
      }),
    cancel(reason) {
      cancelled = true;
      reportFailure();
      return context.run(requestId, () => reader.cancel(reason));
    },
  });
}

const fixedRoutes = new Set<string>([
  "/mcp",
  "/health",
  "/oauth/authorize",
  "/oauth/token",
  "/oauth/register",
  "/oauth/connection",
  "/oauth/renderer/callback",
  "/.well-known/oauth-authorization-server",
  "/.well-known/oauth-protected-resource",
  "/.well-known/oauth-protected-resource/mcp",
  rendererRelayEnrollmentPaths.begin,
  rendererRelayEnrollmentPaths.complete,
]);
const prefixRoutes = ["/oauth/downloads/", "/downloads/", "/uploads/"];

/**
 * A fixed route label for logs. Paths that carry identifiers or tickets are
 * reduced to their prefix, and unknown paths are not recorded.
 */
export function gatewayRouteLabel(pathname: string): string {
  if (fixedRoutes.has(pathname)) return pathname;
  const prefix = prefixRoutes.find((route) => pathname.startsWith(route));
  return prefix === undefined ? "other" : `${prefix}*`;
}
