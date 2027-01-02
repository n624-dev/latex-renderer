import type { Retention, RetentionCleanup } from "@latex-renderer/contracts";
import {
  retentionLabel,
  retentionLabels,
} from "@latex-renderer/shared/retention-labels";
import type { AdminMessage } from "../admin-messages.js";
import type { AppMessage } from "../app-messages.js";
import { dateHtml, formatBytes, formatDate } from "./format.js";
import { escape } from "./html.js";

export function retentionReview(
  review: RetentionCleanup,
  lang: string,
  t: (
    key: AppMessage & AdminMessage,
    values?: Record<string, string>,
  ) => string,
  change:
    | { remove: string; result: string }
    | {
        after: string;
        adminReasons: Record<string, string>;
        target: (
          item: RetentionCleanup["entries"][number],
          index: number,
        ) => string;
      },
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
    return `<dt>${escape(label)}</dt><dd>${dateHtml(formatDate(date, lang))}${reason ? ` (${escape(reason)})` : ""}</dd>`;
  };
  const items = review.entries.map((item, index) => {
    const target =
      "after" in change
        ? change.target(item, index)
        : `<a class="link" href="/app/jobs/${encodeURIComponent(item.id)}/">${escape(change.result)} #${index + 1}</a><span class="nowrap">${formatBytes(item.bytes)}</span>`;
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
    return `<li>${target}
      <dl class="kv">${fields}</dl>${removal}</li>`;
  });
  return `<p data-dated><strong>${dateHtml(formatDate(review.expiresAt, lang), (date) => t("cleanupApplyBy", { date }))}</strong></p>
    <ul class="attributes small retention-review">${items.join("")}</ul>`;
}
