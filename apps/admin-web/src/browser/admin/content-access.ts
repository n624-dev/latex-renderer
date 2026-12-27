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
) {
  const access = (change?: { enabled: boolean; expectedVersion: string }) =>
    request("/content-access", {
      method: "POST",
      ...jsonBody({ type, id, ...change }),
    });
  const current = (await access()) as {
    enabled?: unknown;
    version?: unknown;
  } | null;
  if (
    typeof current?.enabled !== "boolean" ||
    typeof current.version !== "string" ||
    !/^[a-f0-9]{64}$/.test(current.version)
  )
    throw new Error(adminMessage("theServerReturnedAnInvalidResponse"));
  const { enabled, version } = current;
  confirmDialog({
    title: adminMessage("contentAccess"),
    summary: `<p><code>${esc(id)}</code></p><p>${esc(adminMessage("contentReview"))}</p>`,
    submitLabel: adminMessage(enabled ? "revoke" : "allow"),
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
