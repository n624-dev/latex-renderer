import type { RendererRelayDownloadTarget } from "@latex-renderer/contracts";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { downloadMimeType } from "./downloads.js";
import { isRecord } from "./relay-references.js";

export const filesExtension = "io.modelcontextprotocol/files";
const fileProtocolVersion = "2026-07-28";

export function declaresFiles(
  envelope: Record<string, unknown> | undefined,
  direction: "upload" | "download",
): boolean {
  if (
    envelope?.["io.modelcontextprotocol/protocolVersion"] !==
    fileProtocolVersion
  )
    return false;
  const capabilities = envelope["io.modelcontextprotocol/clientCapabilities"];
  const extensions = isRecord(capabilities)
    ? capabilities.extensions
    : undefined;
  const settings = isRecord(extensions)
    ? extensions[filesExtension]
    : undefined;
  return (
    isRecord(settings) &&
    !("revision" in settings) &&
    isRecord(settings[direction])
  );
}

export interface GatewayDownload {
  target: RendererRelayDownloadTarget;
  file: Record<string, unknown>;
  url: string;
}

export function withNativeDownloads(
  result: CallToolResult,
  links: GatewayDownload[],
  envelope: Record<string, unknown> | undefined,
  maxBytes: number,
): CallToolResult {
  if (
    !links.length ||
    envelope?.["io.modelcontextprotocol/protocolVersion"] !==
      fileProtocolVersion
  )
    return result;
  if (declaresFiles(envelope, "download")) {
    const available = links.flatMap(({ target, file, url }) => {
      const mimeType = downloadMimeType(target);
      const { size } = file;
      if (
        file.mimeType !== mimeType ||
        typeof size !== "number" ||
        !Number.isSafeInteger(size) ||
        size <= 0 ||
        size > maxBytes
      )
        return [];
      return [
        {
          name:
            target.kind === "job_archive"
              ? "job.zip"
              : target.kind === "source"
                ? "source.zip"
                : target.kind === "one_off_source"
                  ? (target.path?.split("/").at(-1) ?? "source.zip")
                  : target.kind === "production"
                    ? target.filename
                    : target.path.slice(target.path.lastIndexOf("/") + 1),
          mimeType,
          size,
          digest: {
            algorithm: "sha-256",
            value: Buffer.from(target.sha256, "hex").toString("base64url"),
          },
          url,
          credentials: "omit",
        },
      ];
    });
    // A job's preview pages can fill the limit before its PDF.
    const downloads = available
      .sort(
        (a, b) =>
          Number(a.mimeType === "image/png") -
          Number(b.mimeType === "image/png"),
      )
      .slice(0, 10);
    if (downloads.length) {
      const selected = new Set(downloads.map(({ url }) => url));
      const restore = links.map(({ file, url }) => {
        const { downloadUrl, deliveryModes } = file;
        if (Array.isArray(deliveryModes))
          file.deliveryModes = [
            ...deliveryModes.filter(
              (mode): mode is string =>
                typeof mode === "string" && mode !== "gateway_download",
            ),
            ...(selected.has(url) ? ["native_file_download"] : []),
          ];
        return { file, downloadUrl, deliveryModes };
      });
      // Claude rejects results that repeat signed URLs outside the extension.
      for (const { file } of links) delete file.downloadUrl;
      const native = {
        ...result,
        content: [
          {
            type: "text" as const,
            text: `Offering ${downloads.map(({ name }) => (/^[\w.-]+$/.test(name) ? name : JSON.stringify(name))).join(", ")} for download.`,
          },
          ...result.content,
        ],
        _meta: { ...result._meta, [filesExtension]: { downloads } },
      };
      if (available.length > downloads.length) {
        native.content.push({
          type: "text",
          text: "Request additional preview pages individually with get_render_preview.",
        });
      }
      // For large inline previews, try the native file on its own.
      if (Buffer.byteLength(JSON.stringify(native)) > 950_000)
        native.content = native.content.filter(({ type }) => type !== "image");
      if (Buffer.byteLength(JSON.stringify(native)) <= 950_000) return native;
      for (const { file, downloadUrl, deliveryModes } of restore) {
        if (downloadUrl !== undefined) file.downloadUrl = downloadUrl;
        if (deliveryModes !== undefined) file.deliveryModes = deliveryModes;
      }
    }
  }
  result.content.push({
    type: "text",
    text: "No native file was sent. Use the HTTPS download links in the structured result.",
  });
  return result;
}
