export function parseAttachmentUrl(value: string): URL | null;
export function attachmentOrigins(
  value: string | undefined,
  setting?: "REMOTE_MCP_FILE_ORIGINS" | "GATEWAY_FILE_ORIGINS",
): ReadonlySet<string>;
