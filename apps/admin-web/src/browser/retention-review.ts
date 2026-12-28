import type { Retention, RetentionCleanup } from "@latex-renderer/contracts";
import {
  retentionLabel,
  retentionLabels,
} from "@latex-renderer/shared/retention-labels";
import type { AdminMessage } from "../admin-messages.js";
import type { AppMessage } from "../app-messages.js";
import { formatBytes, formatDate } from "./format.js";
import { escape } from "./html.js";

export function retentionReview(
  review: RetentionCleanup,
  lang: string,
  t: (
    key: AppMessage & AdminMessage,
    values?: Record<string, string>,
  ) => string,
  change:
    | { remove: string }
    | { after: string; adminReasons: Record<string, string> },
) {
  const labels = retentionLabels(lang);
  const reasons = new Map(
    Object.entries({
      ...("adminReasons" in change && change.adminReasons),
      final: labels.final,
      separate_hold: labels.hold,
      pdf_review: t("cleanupPdfReview"),
      job_lease: t("cleanupBusy"),
      download_lease: labels.download,
      backup_check_pending: t("cleanupBackupPending"),
      backup_protection: t("cleanupBackup"),
      missing_history: t("cleanupMissingHistory"),
      expired: t("expired"),
      unchanged: t("cleanupNoShortening"),
    }),
  );
  const deadline = (
    label: string,
    date: string | null,
    retention?: Retention,
  ) => {
    const reason = retentionLabel(retention, lang);
    return `<dt>${escape(label)}</dt><dd>${escape(formatDate(date, lang))}${reason ? ` (${escape(reason)})` : ""}</dd>`;
  };
  const items = review.entries.map((item) => {
    const size = formatBytes(item.bytes);
    const info = "after" in change ? `${escape(item.userId)} (${size})` : size;
    let fields = item.currentExpiresAt
      ? deadline(
          t("cleanupBefore"),
          item.currentExpiresAt,
          item.currentRetention,
        )
      : "";
    let removal = "";
    if (item.reasons.length) {
      const explanations = new Set(
        item.reasons.map((code) => reasons.get(code) ?? labels.unknown),
      );
      fields += `<dt><strong>${escape(t("cleanupUnchanged"))}</strong></dt><dd>${[...explanations].map(escape).join("<br>")}</dd>`;
    } else if ("after" in change) {
      fields += deadline(
        change.after,
        item.proposedExpiresAt,
        item.proposedRetention,
      );
    } else {
      removal = `<strong>${escape(change.remove)}</strong>`;
    }
    return `<li><code>${escape(item.id)}</code><span>${info}</span>
      <dl class="kv">${fields}</dl>${removal}</li>`;
  });
  return `<p><strong>${escape(t("cleanupApplyBy", { date: formatDate(review.expiresAt, lang) }))}</strong></p>
    <ul class="attributes small retention-review">${items.join("")}</ul>`;
}
