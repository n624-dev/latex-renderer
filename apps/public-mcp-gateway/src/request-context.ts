import { AsyncLocalStorage } from "node:async_hooks";
import type { ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { rendererRelayEnrollmentPaths } from "@latex-renderer/contracts";
import type { McpRequestLog } from "./mcp-request-log.js";

/**
 * The gateway assigns its own request ID to every incoming request. Calls the
 * gateway makes to a Renderer while serving that request carry the same ID,
 * so one ID connects the gateway log with the Renderer log.
 */
export interface CapacityLog {
  capacityWait?: "queued";
  capacityRefusal?:
    | "body"
    | "full"
    | "oversize"
    | "queue"
    | "profile"
    | "timeout"
    | "cancel"
    | "status"
    | "transport"
    | "download"
    | "upload";
}

const context = new AsyncLocalStorage<{
  requestId: string;
  capacity: CapacityLog;
  mcp: McpRequestLog | undefined;
  outgoing: ServerResponse | undefined;
}>();

export function currentMcpLog() {
  return context.getStore()?.mcp;
}

export function recordCapacity(event: CapacityLog) {
  const request = context.getStore();
  if (request) Object.assign(request.capacity, event);
}

export function newGatewayRequestId(): string {
  return randomUUID();
}

export function withGatewayRequestId<T>(
  requestId: string,
  action: () => T,
  capacity: CapacityLog = {},
  outgoing?: ServerResponse,
  mcp?: McpRequestLog,
): T {
  return context.run({ requestId, capacity, outgoing, mcp }, action);
}

// Node may buffer the last write after the response stream closes.
// In-process callers own the bytes once they consume or cancel the body.
export function handoff(
  response: Response,
  signal: AbortSignal,
  release: () => void,
) {
  const outgoing = context.getStore()?.outgoing;
  function finish() {
    signal.removeEventListener("abort", finish);
    outgoing?.off("finish", finish);
    outgoing?.off("close", finish);
    release();
  }
  if (
    !response.body ||
    signal.aborted ||
    outgoing?.destroyed ||
    outgoing?.writableFinished
  ) {
    finish();
    return response;
  }
  signal.addEventListener("abort", finish, { once: true });
  if (outgoing) {
    outgoing.once("finish", finish);
    outgoing.once("close", finish);
    return response;
  }
  const reader = response.body.getReader();
  return new Response(
    new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          try {
            const { done, value } = await reader.read();
            if (done) {
              finish();
              controller.close();
            } else controller.enqueue(value);
          } catch (error) {
            finish();
            controller.error(error);
          }
        },
        cancel(reason) {
          finish();
          return reader.cancel(reason);
        },
      },
      { highWaterMark: 0 },
    ),
    response,
  );
}

export function currentGatewayRequestId(): string | undefined {
  return context.getStore()?.requestId;
}

/** Keep the request ID while a streamed response body is read later. */
export function bodyWithGatewayRequestId(
  requestId: string,
  body: ReadableStream<Uint8Array>,
  outgoing?: ServerResponse,
  capacity?: CapacityLog,
  finished?: () => void,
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
  return new ReadableStream<Uint8Array>(
    {
      pull: (controller) =>
        withGatewayRequestId(
          requestId,
          async () => {
            try {
              const { done, value } = await reader.read();
              if (cancelled) return;
              if (done) {
                finished?.();
                controller.close();
              } else controller.enqueue(value);
            } catch {
              if (cancelled) return;
              finished?.();
              reportFailure();
              if (outgoing) {
                // Abort the HTTP response here so the adapter sees no second error.
                outgoing.destroy();
                controller.close();
              } else {
                controller.error(new Error("Response stream failed"));
              }
            }
          },
          capacity,
        ),
      cancel(reason) {
        cancelled = true;
        finished?.();
        reportFailure();
        return withGatewayRequestId(
          requestId,
          () => reader.cancel(reason),
          capacity,
        );
      },
    },
    { highWaterMark: 0 },
  );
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
