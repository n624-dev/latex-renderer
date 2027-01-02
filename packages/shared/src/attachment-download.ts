import { lookup } from "node:dns/promises";
import { once } from "node:events";
import type { IncomingMessage } from "node:http";
import { get } from "node:https";
import { AppError } from "./index.js";
import { pinPublicHttps } from "./public-https.js";
import { attachmentSettingDefinitions } from "../../server-setup-core/src/runtime-settings.mjs";
import { parseAttachmentUrl } from "../../server-setup-core/src/attachment-origins.mjs";
export { attachmentOrigins } from "../../server-setup-core/src/attachment-origins.mjs";

function checkedAttachmentUrl(value: string, ownUrls: readonly string[]) {
  const url = parseAttachmentUrl(value);
  if (!url) throw invalidOrigin();
  const name = url.hostname.replace(/\.$/, "");
  // A service can have a different public port or share its environment
  // with the other transport. Never derive exclusions from request headers.
  for (const own of [
    ...ownUrls,
    process.env.PUBLIC_ORIGIN,
    process.env.RENDERER_PUBLIC_URL,
    process.env.GATEWAY_PUBLIC_ORIGIN,
    process.env.RENDERER_RELAY_GATEWAY_ORIGIN,
  ]) {
    if (own && URL.parse(own)?.hostname.replace(/\.+$/, "") === name)
      throw invalidOrigin();
  }
  return url;
}

export function attachmentOriginForVerification(
  value: string,
  ownUrls: readonly string[] = [],
): string {
  return checkedAttachmentUrl(value, ownUrls).origin;
}

function invalidOrigin() {
  return new AppError(
    "ATTACHMENT_ORIGIN_INVALID",
    "Attachment source is unavailable for this connection",
    400,
  );
}

export const attachmentTimeoutMs =
  attachmentSettingDefinitions.REMOTE_MCP_ATTACHMENT_TIMEOUT_MS.fallback;
export {
  attachmentSetting,
  attachmentSettings,
} from "../../server-setup-core/src/runtime-settings.mjs";
export type AttachmentFormat = "ZIP" | "PDF" | "loose";

export async function openAttachment(
  source: string,
  origins: ReadonlySet<string>,
  maxBytes: number,
  format: AttachmentFormat,
  signal: AbortSignal,
  delivery: "direct" | "relay",
  onPendingLookup?: (pending: Promise<unknown>) => void,
  ownUrls: readonly string[] = [],
): Promise<AsyncGenerator<Buffer>> {
  const url = checkedAttachmentUrl(source, ownUrls);
  if (!origins.has(url.origin) && !(origins.size === 1 && origins.has("*")))
    throw invalidOrigin();

  const tooLarge = () =>
    new AppError(
      format === "PDF" ? "PDF_UPLOAD_SIZE" : "SOURCE_ARCHIVE_SIZE",
      format === "loose"
        ? "Extracted data exceeds limit"
        : `Attachment exceeds the ${format} upload limit`,
      413,
    );
  // The Azure platform virtual IP is outside the special-use subnets.
  // Keep the original OS lookup for cancellation accounting.
  let pending: Promise<unknown> | undefined;
  const connection = await pinPublicHttps(
    url,
    url.origin,
    signal,
    (lookupResult) => onPendingLookup?.(pending ?? lookupResult),
    (name) => {
      const result = lookup(name, { all: true });
      pending = result;
      return result.then((addresses) =>
        addresses
          .filter(({ address }) => address !== "168.63.129.16")
          .map(({ address, family }) => ({ address, family })),
      );
    },
  ).catch((error: unknown) => {
    if (signal.aborted)
      throw new AppError(
        "ATTACHMENT_UNAVAILABLE",
        "Attachment retrieval timed out",
        504,
      );
    throw error;
  });
  if (!connection) throw invalidOrigin();
  signal.throwIfAborted();
  const { response, finished } = await new Promise<{
    response: IncomingMessage;
    finished: Promise<boolean>;
  }>((resolve, reject) => {
    let incoming: IncomingMessage | undefined;
    const request = get(
      {
        ...connection,
        headers: { Host: url.host, "Accept-Encoding": "identity" },
        signal,
      },
      (response) => {
        incoming = response;
        resolve({ response, finished });
      },
    );
    request.once("error", (error) => {
      if (incoming) incoming.destroy();
      else reject(error);
    });
    request.once("upgrade", (_response, socket) => {
      socket.destroy();
      reject(new Error("Expected an attachment response"));
    });
    // A parser error can follow the headers even for a complete body.
    const finished = once(request, "close", { signal }).then(
      () => true,
      () => false,
    );
    void finished.then(() => {
      if (!incoming)
        reject(new Error("Attachment request ended before response"));
    });
  });
  const status = response.statusCode ?? 0;
  const headers = response.headers;
  const declared =
    headers["content-length"] === undefined
      ? undefined
      : Number(headers["content-length"]);
  const unavailable = () =>
    new AppError(
      [401, 403, 404, 410].includes(status)
        ? "ATTACHMENT_EXPIRED"
        : "ATTACHMENT_UNAVAILABLE",
      "Could not retrieve this attachment. Attach the file again or upload it directly.",
      409,
    );
  const type = headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
  if (
    status !== 200 ||
    headers["content-range"] !== undefined ||
    (headers["transfer-encoding"] !== undefined &&
      headers["transfer-encoding"].toLowerCase() !== "chunked") ||
    ![undefined, "identity"].includes(headers["content-encoding"]) ||
    (delivery === "relay" &&
      ((declared === undefined &&
        headers["transfer-encoding"]?.toLowerCase() !== "chunked") ||
        (type &&
          type !== "application/octet-stream" &&
          ((format === "PDF" && type !== "application/pdf") ||
            (format === "ZIP" &&
              ![
                "application/zip",
                "application/x-zip-compressed",
                "application/x-zip",
              ].includes(type))))))
  ) {
    response.destroy();
    throw unavailable();
  }
  if (declared !== undefined && declared > maxBytes) {
    response.destroy();
    throw tooLarge();
  }
  // A relay reader may be paused between pulls when the deadline expires.
  const stop = () => response.destroy();
  if (signal.aborted) {
    stop();
    throw unavailable();
  }
  signal.addEventListener("abort", stop, { once: true });
  response.once("close", () => signal.removeEventListener("abort", stop));
  return chunks();

  async function* chunks() {
    let received = 0;
    for await (const chunk of response as AsyncIterable<Buffer>) {
      signal.throwIfAborted();
      received += chunk.length;
      if (received > maxBytes) throw tooLarge();
      yield chunk;
    }
    signal.throwIfAborted();
    if (
      !(await finished) ||
      !response.complete ||
      (declared !== undefined && declared !== received)
    )
      throw unavailable();
  }
}
