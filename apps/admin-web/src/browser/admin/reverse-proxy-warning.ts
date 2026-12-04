import type { AdminView } from "./view.js";

export function reverseProxyWarning(
  { adminMessage: t, esc }: Pick<AdminView, "adminMessage" | "esc">,
  warning: unknown,
): string {
  if (
    !warning ||
    typeof warning !== "object" ||
    !("code" in warning) ||
    warning.code !== "REVERSE_PROXY_OUTDATED"
  )
    return "";
  return `<div class="notice warning" role="status"><strong>${esc(t("reverseProxyOutdated"))}</strong> ${esc(t("reverseProxyUpdateGuidance"))}</div>`;
}
