import type { AdminView } from "./view.js";

export function reverseProxyWarning(
  { adminMessage: t, esc }: Pick<AdminView, "adminMessage" | "esc">,
  warning: unknown,
): string {
  if (
    !warning ||
    typeof warning !== "object" ||
    !("code" in warning)
  )
    return "";
  if (warning.code === "REVERSE_PROXY_UNKNOWN")
    return `<div class="notice warning" role="status"><strong>${esc(t("reverseProxyUnknown"))}</strong></div>`;
  if (warning.code === "REVERSE_PROXY_OUTDATED")
    return `<div class="notice warning" role="status"><strong>${esc(t("reverseProxyOutdated"))}</strong> ${esc(t("reverseProxyUpdateGuidance"))}</div>`;
  return "";
}
