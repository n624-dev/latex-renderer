import type { ReplyAccount } from "./dispatch-capacity.js";
import { DispatchFailure } from "./renderer-dispatch.js";
import { request as httpsRequest } from "node:https";
import {
  rendererRelayAcceptBeforeHeader,
  rendererRelayAcceptBudgetHeader,
  rendererRelayMaintenanceHeader,
} from "@latex-renderer/contracts";
import { pinPublicHttps } from "@latex-renderer/shared/public-https";
import { currentGatewayRequestId, recordCapacity } from "./request-context.js";

export interface HttpsJsonRequest {
  url: URL;
  trustedOrigin: string;
  signal: AbortSignal;
  maxResponseBytes: number;
  reply?: ReplyAccount | undefined;
  accept?: string;
  protocolVersion?: string;
  acceptance?: { before: number; remainingMs: () => number };
  body?: { contentType: string; text: string };
  bearer?: string;
  readOAuthError?: boolean;
  onMaintenance?: (active: boolean) => void;
}

export type HttpsJsonClient = (options: HttpsJsonRequest) => Promise<unknown>;

export class HttpsUnavailableError extends Error {}
class InvalidJsonResponse extends Error {}

export class HttpsResponseError extends Error {
  constructor(
    readonly status: number,
    readonly oauthError?: "invalid_grant" | "invalid_client",
  ) {
    super("The upstream HTTPS endpoint rejected the request");
  }
}

export class HttpsAcceptanceExpired extends Error {
  constructor() {
    super("The Renderer relay acceptance deadline expired");
  }
}

export const requestHttpsJson: HttpsJsonClient = async (options) => {
  const {
    url,
    trustedOrigin,
    signal,
    maxResponseBytes,
    body,
    bearer,
    acceptance,
  } = options;
  if (!Number.isSafeInteger(maxResponseBytes) || maxResponseBytes < 1)
    throw new Error("An upstream response limit is required");
  if (url.port !== "")
    throw new Error("The upstream endpoint must use HTTPS port 443");
  try {
    const endpoint = await pinPublicHttps(url, trustedOrigin, signal).catch(
      (error: unknown) => {
        if (acceptance && acceptance.remainingMs() <= 0)
          throw new HttpsAcceptanceExpired();
        throw error;
      },
    );
    if (endpoint === null) throw new Error("Untrusted HTTPS endpoint");
    const budget = acceptance?.remainingMs() ?? 0;
    if (acceptance && budget <= 0) throw new HttpsAcceptanceExpired();
    // Only Renderer calls carry a bearer; client metadata fetches get no ID.
    const requestId =
      bearer === undefined ? undefined : currentGatewayRequestId();
    return await new Promise<unknown>((resolve, reject) => {
      const request = httpsRequest(
        {
          ...endpoint,
          signal,
          method: body === undefined ? "GET" : "POST",
          headers: {
            Host: url.host,
            Accept: options.accept ?? "application/json",
            "Accept-Encoding": "identity",
            ...(acceptance
              ? {
                  [rendererRelayAcceptBeforeHeader]: String(acceptance.before),
                  [rendererRelayAcceptBudgetHeader]: String(budget),
                }
              : {}),
            ...(options.protocolVersion === undefined
              ? {}
              : {
                  "MCP-Protocol-Version": options.protocolVersion,
                  "Mcp-Method": "tools/call",
                }),
            ...(body === undefined
              ? {}
              : {
                  "Content-Type": body.contentType,
                  "Content-Length": Buffer.byteLength(body.text),
                }),
            ...(bearer === undefined
              ? {}
              : { Authorization: `Bearer ${bearer}` }),
            ...(requestId === undefined ? {} : { "X-Request-Id": requestId }),
          },
        },
        (response) => {
          const status = response.statusCode ?? 502;
          const type = response.headers["content-type"]
            ?.split(";")[0]
            ?.trim()
            .toLowerCase();
          const mcpEventStream =
            options.protocolVersion !== undefined &&
            type === "text/event-stream";
          const failure =
            status < 200 || status > 299
              ? new HttpsResponseError(status)
              : undefined;
          const readOAuthError =
            options.readOAuthError && (status === 400 || status === 401);
          // Redirects must never carry credentials to a different endpoint.
          if (
            status === 503 &&
            response.headers["x-renderer-error"] === "LOCKDOWN"
          ) {
            response.destroy();
            reject(new DispatchFailure("LOCKDOWN"));
            return;
          }
          if (failure && !readOAuthError) {
            const relayAcceptanceExpired =
              status === 412 &&
              acceptance !== undefined &&
              response.headers[
                rendererRelayAcceptBeforeHeader.toLowerCase()
              ] === String(acceptance.before);
            response.destroy();
            reject(
              relayAcceptanceExpired ? new HttpsAcceptanceExpired() : failure,
            );
            return;
          }
          if (
            (type !== "application/json" && !mcpEventStream) ||
            (response.headers["content-encoding"] ?? "identity") !==
              "identity" ||
            Number(response.headers["content-length"] ?? 0) > maxResponseBytes
          ) {
            if (
              acceptance &&
              Number(response.headers["content-length"]) > maxResponseBytes
            )
              recordCapacity({ capacityRefusal: "oversize" });
            response.destroy();
            reject(
              failure ??
                new InvalidJsonResponse("Invalid upstream JSON response"),
            );
            return;
          }
          const chunks: Buffer[] = [];
          const declared = Number(
            response.headers["content-length"] ?? maxResponseBytes,
          );
          const bound =
            Number.isSafeInteger(declared) && declared > 0
              ? declared
              : maxResponseBytes;
          let size = 0;
          let waiting: Promise<void> | undefined;
          const fail = (error: unknown) => {
            reject(
              error instanceof Error ? error : new HttpsUnavailableError(),
            );
            response.destroy();
          };
          response.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > bound) {
              if (acceptance) recordCapacity({ capacityRefusal: "oversize" });
              reject(
                failure ??
                  new InvalidJsonResponse(
                    "Upstream JSON response exceeded its limit",
                  ),
              );
              response.destroy();
              return;
            }
            chunks.push(chunk);
            if (!options.reply) return;
            try {
              signal.throwIfAborted();
              const ready = options.reply.read(size, bound, signal);
              if (ready) {
                response.pause();
                waiting = ready.then(() => {
                  signal.throwIfAborted();
                  if (!response.destroyed) response.resume();
                });
                void waiting.catch(fail);
              }
            } catch (error) {
              fail(error);
            }
          });
          response.once("error", reject);
          const finish = () => {
            try {
              options.reply?.complete(size);
              const text = Buffer.concat(chunks, size).toString("utf8");
              const payload = mcpEventStream
                ? parseMcpEventStream(text)
                : (JSON.parse(text) as unknown);
              if (failure) {
                const code = oauthErrorCode(payload);
                reject(
                  code === undefined
                    ? failure
                    : new HttpsResponseError(status, code),
                );
                return;
              }
              const maintenance =
                response.headers[rendererRelayMaintenanceHeader.toLowerCase()];
              if (maintenance === "active" || maintenance === "normal")
                options.onMaintenance?.(maintenance === "active");
              resolve(payload);
            } catch {
              reject(
                failure ??
                  new InvalidJsonResponse("Malformed upstream JSON response"),
              );
            }
          };
          // Node can emit end for the last chunk while reads are paused.
          response.once("end", () => {
            if (waiting) void waiting.then(finish, fail);
            else finish();
          });
        },
      );
      request.once("error", reject);
      request.end(body?.text);
    });
  } catch (error) {
    if (
      error instanceof DispatchFailure ||
      error instanceof HttpsResponseError ||
      error instanceof InvalidJsonResponse ||
      error instanceof HttpsAcceptanceExpired
    )
      throw error;
    // Node errors can contain headers or a signed URL. Expose a fixed error.
    throw new HttpsUnavailableError(
      "Could not read the upstream HTTPS endpoint",
    );
  }
};

function oauthErrorCode(payload: unknown) {
  if (typeof payload !== "object" || payload === null || !("error" in payload))
    return undefined;
  const code = payload.error;
  return code === "invalid_grant" || code === "invalid_client"
    ? code
    : undefined;
}

/** The stateless profile call produces one JSON-RPC reply. */
export function parseMcpEventStream(text: string): unknown {
  const messages = text
    .replace(/\r\n?/g, "\n")
    .split("\n\n")
    .map((event) =>
      event
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).replace(/^ /, ""))
        .join("\n"),
    )
    .filter(Boolean);
  if (messages.length !== 1) throw new Error("Expected one upstream MCP reply");
  return JSON.parse(messages[0] ?? "") as unknown;
}
