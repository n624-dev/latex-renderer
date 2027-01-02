import {
  fontUploadTimeoutMs,
  isFontUpload,
  maxFontUploadBytes,
} from "@latex-renderer/contracts/font-upload";
import { localizedDiagnostic } from "@latex-renderer/shared/diagnostic-locale";
import {
  AppError,
  gatewayForwardingHeader,
  movedGatewayRoutes,
  standaloneGatewayHeader,
  standaloneProbeAuthorization,
} from "@latex-renderer/shared";
import type { Hono } from "hono";
import { proxy } from "hono/proxy";
import type { UnofficialStatusCode } from "hono/utils/http-status";
import type { IncomingMessage } from "node:http";
import {
  createGatewayForwardingLimit,
  forwardingClientAddress,
} from "./gateway-forwarding-limit.js";

type NodeBindings = {
  incoming?: { socket: Pick<IncomingMessage["socket"], "remoteAddress"> };
};

const gatewayHeaderTimeoutMs = 30_000;
const forwardedBodyTimeoutMs = 5_000;
const maxForwardedJsonBytes = 64 * 1024;

// Keep small JSON bodies replayable on older Node versions.
async function readForwardedJson(
  request: Request,
): Promise<
  Uint8Array<ArrayBuffer> | undefined | "too-large" | "timeout" | "canceled"
> {
  if (request.method === "GET" || request.method === "HEAD") return undefined;
  const declared = request.headers.get("Content-Length");
  if (declared !== null && !(Number(declared) <= maxForwardedJsonBytes))
    return "too-large";
  const signal = request.signal;
  if (signal.aborted) return "canceled";
  if (request.body === null) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body.getReader();
  const deadline = new AbortController();
  const readSignal = AbortSignal.any([signal, deadline.signal]);
  const cancelRead = () => {
    // Cancel settles pending reads immediately, even if stream cleanup stalls.
    void reader.cancel().catch(() => {});
  };
  const timer = setTimeout(() => deadline.abort(), forwardedBodyTimeoutMs);
  readSignal.addEventListener("abort", cancelRead, { once: true });
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxForwardedJsonBytes) {
        cancelRead();
        return "too-large";
      }
      chunks.push(value);
    }
    readSignal.throwIfAborted();
  } catch (error) {
    if (deadline.signal.aborted) return "timeout";
    if (readSignal.aborted) return "canceled";
    throw error;
  } finally {
    clearTimeout(timer);
    readSignal.removeEventListener("abort", cancelRead);
    reader.releaseLock();
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

function fontBody(request: Request, headers: Headers) {
  // Bodyless route probes must reach Gateway authentication too.
  const length = request.headers.get("Content-Length");
  if (
    length === null &&
    !request.headers.has("Content-Type") &&
    !request.headers.has("Transfer-Encoding")
  )
    return undefined;
  if (length === null)
    throw new AppError("LENGTH_REQUIRED", "Content-Length is required", 411);
  if (!/^\d{1,10}$/.test(length) || Number(length) > maxFontUploadBytes)
    return "too-large";
  if (Number(length) === 0) return undefined;
  if (!request.body)
    throw new AppError(
      "CONTENT_LENGTH_MISMATCH",
      "Content-Length does not match the request body",
      400,
    );
  // Node frames the incoming stream by Content-Length and fetch enforces
  // the same length on the outgoing connection. Never buffer a font pack.
  headers.set("Content-Length", length);
  return request.body;
}

async function fetchGateway(
  request: Request,
  timeoutMs: number,
): Promise<Response> {
  // The deadline covers connection establishment as well as response headers.
  // Only the client signal can cancel the download once headers arrive.
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), timeoutMs);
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
    if (code === "UND_ERR_REQ_CONTENT_LENGTH_MISMATCH")
      throw new AppError(
        "CONTENT_LENGTH_MISMATCH",
        "Content-Length does not match the request body",
        400,
      );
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

export function installGatewayForwarding(
  app: Hono,
  trustLoopbackProxy: boolean,
): void {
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
              requestId: c.get("requestId"),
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
      if (c.req.header(gatewayForwardingHeader) !== undefined)
        throw new AppError("GATEWAY_ERROR", "Gateway request failed", 502);
      const incoming = new URL(c.req.url);
      const target = new URL("http://127.0.0.1:3105");
      target.pathname = incoming.pathname;
      target.search = incoming.search;
      const headers = new Headers({
        "X-Request-Id": c.get("requestId"),
        [gatewayForwardingHeader]: "1",
      });
      for (const name of [
        "Authorization",
        "Content-Type",
        "Accept-Language",
        "Idempotency-Key",
        "Prefer",
      ]) {
        const value = c.req.header(name);
        if (value !== undefined) headers.set(name, value);
      }
      const upload = isFontUpload(c.req.method, incoming.pathname);
      // Preparation can wait for the same Worker inspection as a font upload.
      // Its request still uses the normal JSON size and read limits.
      const preparation =
        c.req.method === "POST" &&
        incoming.pathname === "/api/v1/fonts/preparation";
      const body = upload
        ? fontBody(c.req.raw, headers)
        : await readForwardedJson(c.req.raw);
      if (body === "canceled") return c.body(null, 499 as UnofficialStatusCode);
      if (body === "timeout") {
        // Send the response before closing the HTTP/1 connection.
        c.header("Connection", "close");
        return c.json(
          {
            error: {
              requestId: c.get("requestId"),
              code: "REQUEST_TIMEOUT",
              message: localizedDiagnostic(
                "Request body timed out",
                c.req.header("Accept-Language"),
              ),
            },
          },
          408,
        );
      }
      if (body === "too-large")
        return c.json(
          {
            error: {
              requestId: c.get("requestId"),
              code: "REQUEST_TOO_LARGE",
              message: localizedDiagnostic(
                upload
                  ? "Request body is too large"
                  : "JSON request is too large",
                c.req.header("Accept-Language"),
              ),
            },
          },
          413,
        );
      if (body instanceof Uint8Array)
        headers.set("Content-Length", String(body.byteLength));
      const response = await proxy(target, {
        method: c.req.method,
        headers,
        ...(body === undefined ? {} : { body }),
        // Suppress Node's credential retry on 401 for a non-replayable
        // stream. Authorization comes only from the allowlist above.
        ...(upload ? { duplex: "half", credentials: "omit" as const } : {}),
        signal: c.req.raw.signal,
        redirect: "manual",
        customFetch: (request) =>
          fetchGateway(
            request,
            upload || preparation
              ? fontUploadTimeoutMs + gatewayHeaderTimeoutMs
              : gatewayHeaderTimeoutMs,
          ),
      });
      response.headers.delete(standaloneGatewayHeader);
      response.headers.set(gatewayForwardingHeader, "1");
      return response;
    });
  }
}
