import { request as httpsRequest } from "node:https";
import { rendererRelayAcceptBeforeHeader } from "@latex-renderer/contracts";
import { pinPublicHttps } from "@latex-renderer/shared/public-https";

export interface HttpsJsonRequest {
  url: URL;
  trustedOrigin: string;
  signal: AbortSignal;
  maxResponseBytes: number;
  accept?: string;
  protocolVersion?: string;
  acceptBefore?: number;
  body?: { contentType: string; text: string };
  bearer?: string;
}

export type HttpsJsonClient = (options: HttpsJsonRequest) => Promise<unknown>;

export class HttpsResponseError extends Error {
  constructor(
    readonly status: number,
    readonly relayAcceptanceExpired = false,
  ) {
    super("The upstream HTTPS endpoint rejected the request");
  }
}

export const requestHttpsJson: HttpsJsonClient = async (options) => {
  const { url, trustedOrigin, signal, maxResponseBytes, body, bearer } =
    options;
  if (!Number.isSafeInteger(maxResponseBytes) || maxResponseBytes < 1)
    throw new Error("An upstream response limit is required");
  if (url.port !== "")
    throw new Error("The upstream endpoint must use HTTPS port 443");
  try {
    const endpoint = await pinPublicHttps(url, trustedOrigin, signal);
    if (endpoint === null) throw new Error("Untrusted HTTPS endpoint");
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
            ...(options.acceptBefore === undefined
              ? {}
              : { [rendererRelayAcceptBeforeHeader]: String(options.acceptBefore) }),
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
          },
        },
        (response) => {
          const status = response.statusCode ?? 502;
          const type = response.headers["content-type"]
            ?.split(";")[0]
            ?.trim()
            .toLowerCase();
          const mcpEventStream =
            options.protocolVersion !== undefined && type === "text/event-stream";
          // Redirects must never carry credentials to a different endpoint.
          if (status < 200 || status > 299) {
            const acceptBefore = options.acceptBefore;
            const relayAcceptanceExpired =
              status === 412 &&
              acceptBefore !== undefined &&
              response.headers[rendererRelayAcceptBeforeHeader.toLowerCase()] === String(acceptBefore);
            response.destroy();
            reject(new HttpsResponseError(status, relayAcceptanceExpired));
            return;
          }
          if (
            (type !== "application/json" && !mcpEventStream) ||
            (response.headers["content-encoding"] ?? "identity") !==
              "identity" ||
            Number(response.headers["content-length"] ?? 0) > maxResponseBytes
          ) {
            response.destroy();
            reject(new Error("Invalid upstream JSON response"));
            return;
          }
          const chunks: Buffer[] = [];
          let size = 0;
          response.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > maxResponseBytes) {
              reject(new Error("Upstream JSON response exceeded its limit"));
              response.destroy();
              return;
            }
            chunks.push(chunk);
          });
          response.once("error", reject);
          response.once("end", () => {
            try {
              const text = Buffer.concat(chunks, size).toString("utf8");
              resolve(
                mcpEventStream
                  ? parseMcpEventStream(text)
                  : (JSON.parse(text) as unknown),
              );
            } catch {
              reject(new Error("Malformed upstream JSON response"));
            }
          });
        },
      );
      request.once("error", reject);
      request.end(body?.text);
    });
  } catch (error) {
    if (error instanceof HttpsResponseError) throw error;
    // Node errors can contain headers or a signed URL. Expose a fixed error.
    // eslint-disable-next-line preserve-caught-error
    throw new Error("Could not read the upstream HTTPS endpoint");
  }
};

/** The stateless profile call produces one JSON-RPC reply. */
export function parseMcpEventStream(text: string): unknown {
  const messages = text
    .replace(/\r\n?/g, "\n")
    .split("\n\n")
    .map((event) =>
      event.split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).replace(/^ /, ""))
        .join("\n"),
    )
    .filter(Boolean);
  if (messages.length !== 1)
    throw new Error("Expected one upstream MCP reply");
  return JSON.parse(messages[0] ?? "") as unknown;
}
