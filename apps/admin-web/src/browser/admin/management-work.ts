import { formatDate } from "../format.js";
import type { WaitingWork } from "../../../../../deploy/scripts/management-work.mjs";
import type { AdminMessage } from "../../admin-messages.js";
import { resourceReasonMessages } from "./resource-status.js";
import type { AdminView } from "./view.js";

const workMessages: Readonly<Record<string, AdminMessage>> = {
  backup: "managementWorkBackup",
  tex_update: "managementWorkTexUpdate",
  image_cleanup: "managementWorkImageCleanup",
  cleanup_follow_up: "managementWorkCleanupFollowUp",
};

/** Lists scheduled management tasks that wait for the host load to fall. */
export function managementWork(
  {
    adminMessage: t,
    esc,
    table,
  }: Pick<AdminView, "adminMessage" | "esc" | "table">,
  items: readonly WaitingWork[],
): string {
  const time = (value: string) =>
    formatDate(value, document.documentElement.lang || "en");
  const reason = (value: string) =>
    t(
      value === "management_work_active"
        ? "managementWorkActive"
        : (resourceReasonMessages[value] ?? "unknown"),
    );
  return `<p class="muted" data-dated>${esc(t("managementWorkNote"))}</p>${table(
    items,
    [
      [
        t("managementWorkTask"),
        ({ work }) => t(workMessages[work] ?? "unknown"),
      ],
      [t("reason"), ({ reasons }) => reasons.map(reason).join(" ")],
      [t("managementWorkSince"), ({ since }) => time(since), "date"],
      [t("managementWorkLimit"), ({ until }) => time(until), "date"],
    ],
  )}`;
}
