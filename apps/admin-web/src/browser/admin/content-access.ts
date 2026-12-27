import { blockDialog, type AdminView } from "./view.js";

export async function reviewContentAccess(
  {
    request,
    jsonBody,
    confirmDialog,
    adminMessage,
    esc,
  }: Pick<
    AdminView,
    "request" | "jsonBody" | "confirmDialog" | "adminMessage" | "esc"
  >,
  type: "user" | "admin_key",
  id: string,
  name: string,
) {
  const access = (change?: { enabled: boolean; expectedVersion: string }) =>
    request("/content-access", {
      method: "POST",
      ...jsonBody({ type, id, ...change }),
    });
  const current = (await access()) as {
    enabled?: unknown;
    canEnable?: unknown;
    version?: unknown;
  } | null;
  if (
    typeof current?.enabled !== "boolean" ||
    typeof current.version !== "string" ||
    !/^[a-f0-9]{64}$/.test(current.version)
  )
    throw new Error(adminMessage("theServerReturnedAnInvalidResponse"));
  const { enabled, version } = current;
  if (!enabled && current.canEnable !== true)
    throw new Error(adminMessage("dailyChanged"));
  const rules = `<p>${esc(adminMessage("contentReview"))}</p>`;
  const explanation = enabled
    ? `<p>${esc(adminMessage(type === "admin_key" ? "withdrawKeyEffect" : "withdrawUserEffect"))}</p>
       ${type === "admin_key" ? `<p>${esc(adminMessage("downloadKeyUnchanged"))}</p>` : ""}
       <details><summary>${esc(adminMessage("downloadPermissionRules"))}</summary>${rules}</details>`
    : rules;
  confirmDialog({
    title: adminMessage(
      enabled ? "withdrawDownloadTitle" : "grantDownloadTitle",
    ),
    summary: `<p><strong><bdi>${esc(name)}</bdi></strong><br><code>${esc(id)}</code></p>
      <p>${esc(adminMessage(enabled ? "downloadGranted" : "downloadNotGranted"))}</p>
      ${explanation}`,
    submitLabel: adminMessage(enabled ? "withdrawDownload" : "grantDownload"),
    danger: !enabled,
    onSubmit: async (_, dialog) => {
      try {
        return await access({ enabled: !enabled, expectedVersion: version });
      } catch (error) {
        if (
          error instanceof Error &&
          "code" in error &&
          error.code === "CONTENT_ACCESS_CONFLICT"
        )
          blockDialog(dialog, adminMessage("contentAccessChanged"));
        throw error;
      }
    },
  });
}
