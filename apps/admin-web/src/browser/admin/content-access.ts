import type { AdminView } from "./view.js";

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
) {
  const access = (enabled?: boolean) =>
    request("/content-access", {
      method: "POST",
      ...jsonBody({ type, id, enabled }),
    });
  const current = (await access()) as { enabled: boolean };
  if (typeof current.enabled !== "boolean")
    throw new Error(adminMessage("dailyChanged"));
  confirmDialog({
    title: adminMessage("contentAccess"),
    summary: `<p><code>${esc(id)}</code></p><p>${esc(adminMessage("contentReview"))}</p>`,
    submitLabel: adminMessage(current.enabled ? "revoke" : "allow"),
    danger: !current.enabled,
    onSubmit: () => access(!current.enabled),
  });
}
