import { isIP } from "node:net";
import { URL } from "node:url";

// Shared with the services. Deployment checks run before the TypeScript build.
export function parseAttachmentUrl(value) {
  // URL normalizes away empty userinfo, empty fragments and some malformed
  // authorities. Check those delimiters before using its IDNA hostname.
  if (
    !/^https:\/\/[^/?#@\\:]+(?::0*443)?(?:[/?]|$)/i.test(value) ||
    value.includes("#") ||
    value.includes("\\") ||
    value.trim() !== value ||
    /\p{Cc}/u.test(value)
  )
    return null;
  const url = URL.parse(value);
  if (
    !url ||
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password
  )
    return null;
  const name = url.hostname.replace(/\.$/, "");
  if (
    isIP(name) ||
    name.length > 253 ||
    !name.includes(".") ||
    /\.(?:local|localhost)$/.test(name) ||
    !name
      .split(".")
      .every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
  )
    return null;
  return url;
}

export function attachmentOrigins(value, setting = "REMOTE_MCP_FILE_ORIGINS") {
  const origins = new Set();
  if (value?.trim() === "*") return origins.add("*");
  for (const item of value?.split(",") ?? []) {
    const origin = item.trim();
    if (!origin) continue;
    const url = parseAttachmentUrl(origin);
    if (!url || !/^https:\/\/[^/?#]+\/?$/i.test(origin))
      throw new Error(
        `${setting} must be empty, * alone, or a comma-separated list of exact HTTPS DNS origins on port 443`,
      );
    origins.add(url.origin);
  }
  return origins;
}
