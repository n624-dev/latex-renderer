import {
  backupReason,
  backupTime,
  type BackupDetails,
} from "./backup-details.js";
import type { AdminMessage } from "../../admin-messages.js";
import { statusBadge } from "../status.js";
import { hasText, readPage } from "./list-responses.js";
import { adminSource, updatePanel } from "./management-refresh.js";
import { isReceipt, showNotificationCount } from "./notification-count.js";
import {
  copyText,
  dailyHeader,
  identityCheck,
  refreshDaily,
  watchDaily,
  type AdminView,
} from "./view.js";

const updates = ["softwareUpdates", "/admin/updates/"] as const;
const tex = ["texEnvironment", "/admin/tex-environment/"] as const;
const backups = ["backups", "/admin/backups/"] as const;
const fonts = ["fonts", "/app/fonts/"] as const;
const destinations = {
  delivery_failed: ["delivery", "/admin/notifications/#delivery"],
  font_update_available: fonts,
  font_license_changed: fonts,
  font_security_issue: fonts,
  font_original_damaged: fonts,
  font_compatibility_changed: fonts,
  font_auto_update_failed: fonts,
  font_auto_repair_failed: fonts,
  font_unavailable: ["jobs", "/admin/jobs/"],
  sign_in_pending: ["users", "/admin/users/"],
  update_failed: updates,
  update_withheld: updates,
  image_failed: tex,
  image_withheld: tex,
  security_fix_missing: tex,
  security_check_failed: tex,
  backup_failed: backups,
  backup_verification_failed: backups,
  backup_stale: backups,
  storage_low: ["resourceFreeStorage", "/admin/system/#storage"],
  worker_unavailable: ["system", "/admin/system/"],
  updater_unavailable: updates,
} as const satisfies Record<string, readonly [AdminMessage, string]>;

interface Entry extends BackupDetails {
  id: string;
  cause: keyof typeof destinations;
  fontScope?: "private" | "shared";
  severity: "critical" | "warning" | "info";
  openedAt: string;
  closedAt: string | null;
  seenAt: string | null;
}

function isEntry(value: unknown): value is Entry {
  return (
    hasText(value, "id", "cause", "severity", "openedAt") &&
    !!value.id &&
    Object.hasOwn(destinations, value.cause) &&
    (value.fontScope === undefined ||
      value.fontScope === "shared" ||
      value.fontScope === "private") &&
    (value.severity === "critical" ||
      value.severity === "warning" ||
      value.severity === "info") &&
    isReceipt(value)
  );
}

export function createNotifications(view: AdminView) {
  const { adminMessage: t, esc, fmt, out, me, err, ok, request } = view;
  const label = (key: AdminMessage) => esc(t(key));
  return function notifications() {
    const signal = view.beginManagerWatch();
    dailyHeader(out);
    let items: Entry[] = [];
    let writable = false;
    let delivery = "";
    function deliveryStatus(value: unknown) {
      const data = (value as { delivery?: unknown } | null)?.delivery;
      if (me.role !== "owner" || data == null) return "";
      if (!Array.isArray(data)) throw new Error(invalid);
      const lines = data.map((item: unknown) => {
        if (
          !item ||
          typeof item !== "object" ||
          !("channel" in item) ||
          (item.channel !== "webhook" && item.channel !== "smtp") ||
          !("pending" in item) ||
          typeof item.pending !== "number" ||
          !Number.isSafeInteger(item.pending) ||
          item.pending < 0 ||
          !("enabled" in item) ||
          typeof item.enabled !== "boolean" ||
          !("failed" in item) ||
          typeof item.failed !== "boolean"
        )
          throw new Error(invalid);
        const queued =
          item.pending > 0
            ? `<span>${esc(t("deliveryPending", { count: item.pending }))}</span>`
            : "";
        const failure = item.failed ? statusBadge("failed", t("failed")) : "";
        return `<li><strong>${item.channel === "webhook" ? "Webhook" : label("deliveryEmail")}</strong>
          <div class="actions"><span>${label(item.enabled ? "enabled" : "disabled")}</span>${queued}${failure}</div></li>`;
      });
      return `<section id="delivery"><h2>${label("delivery")}</h2><ul class="ops" role="list">${lines.join("")}</ul>
        <details id="delivery-setup"><summary>${label("deliverySetup")}</summary>
          <p>${esc(t("deliverySetupHelp", { delivery: t("delivery") }))}</p>
          <div class="actions"><code tabindex="0">sudo n624-latex server setup --web</code>
            <button type="button" data-copy-delivery>${label("copyCredential")}</button></div>
        </details></section>`;
    }
    const pending = new Set<string>();
    const invalid = t("theServerReturnedAnInvalidResponse");
    const time = (key: AdminMessage, value: string) =>
      `<span><span>${label(key)}</span> <time datetime="${esc(value)}">${esc(fmt(value))}</time></span>`;
    function backupSummary(item: Entry) {
      if (
        me.role !== "owner" ||
        item.cause !== "backup_failed" ||
        item.closedAt !== null
      )
        return "";
      const reason = backupReason(item.backupFailure);
      const next = backupTime(item.nextBackupAt);
      if (!reason && !next) return "";
      return `<div class="notification-backup">${reason ? `<span>${label(reason)}</span>` : ""}${next ? time("nextAutomaticBackup", next) : ""}</div>`;
    }
    let inspected: Entry | undefined;
    function row(item: Entry) {
      const [page, destination] = destinations[item.cause];
      const href =
        page === "fonts" &&
        (item.fontScope === "shared" ||
          (item.cause === "font_auto_update_failed" &&
            item.fontScope === undefined))
          ? "/admin/fonts/"
          : destination;
      const id = esc(item.id);
      const critical = item.severity === "critical";
      const severity = statusBadge(
        critical ? "failed" : item.severity,
        t(
          critical
            ? "notificationCritical"
            : item.severity === "info"
              ? "notificationInfo"
              : "notificationWarning",
        ),
      );
      const seen = item.seenAt
        ? time("notificationSeen", item.seenAt)
        : `<strong>${label("notificationUnseen")}</strong>`;
      return `<li id="entry-${id}" data-row="${id}">
        <strong id="cause-${id}">${label(item.cause)}</strong>
        ${severity}
        <div class="notification-dates">${seen}${time("started", item.openedAt)}${item.closedAt ? time("finished", item.closedAt) : ""}</div>
        <div class="actions"><a class="btn quiet" href="${href}">${label(page)}</a>
        <button type="button" id="details-${id}" data-notification-details="${id}" aria-describedby="cause-${id}">${label("details")}</button>${writable && !item.seenAt ? `<button type="button" data-seen="${id}" aria-describedby="cause-${id}"${pending.has(item.id) ? " disabled" : ""}>${label("notificationMark")}</button>` : ""}</div>
        ${backupSummary(item)}</li>`;
    }
    function group(key: AdminMessage, entries: Entry[]) {
      if (!entries.length)
        return key === "notificationOpen"
          ? `<p id="notificationOpen" class="empty gap">${label("noOpenNotifications")}</p>`
          : "";
      return `<section aria-labelledby="${key}"><h2 id="${key}">${label(key)} <span class="muted num">(${entries.length})</span></h2><ul class="ops notification-entries" role="list">${entries.map(row).join("")}</ul></section>`;
    }
    function display() {
      showNotificationCount(items);
      // A resolved entry changes lists. Keep focus with that entry and let
      // the panel remove its old row before adding it to the history.
      const active = document.activeElement;
      const id = active?.closest<HTMLElement>("[data-row]")?.dataset.row;
      const current = items.find((item) => item.id === id);
      const moved =
        current?.closedAt &&
        active?.closest('[aria-labelledby="notificationOpen"]');
      const removed =
        active instanceof HTMLElement &&
        active.dataset.seen &&
        (!writable || current?.seenAt);
      if ((moved || removed) && active instanceof HTMLElement) active.blur();
      const applied = updatePanel(
        out,
        group(
          "notificationOpen",
          items.filter((item) => !item.closedAt),
        ) +
          group(
            "notificationPast",
            items.filter((item) => item.closedAt),
          ) +
          delivery,
      );
      if (id && (moved || removed))
        document
          .getElementById("details-" + id)
          ?.focus({ preventScroll: true });
      return applied;
    }

    out.onclick = (event) => {
      const button =
        event.target instanceof Element ? event.target.closest("button") : null;
      if (!button || button.disabled) return;
      if (button.hasAttribute("data-copy-delivery")) {
        const code = button.closest("details")?.querySelector("code");
        if (code) copyText(button, code.textContent, t, { source: code });
        return;
      }
      const id = button.dataset.notificationDetails ?? button.dataset.seen;
      const item = items.find((entry) => entry.id === id);
      if (!item) return;
      if (button.dataset.notificationDetails) {
        inspected = item.cause === "backup_failed" ? item : undefined;
        const {
          id,
          cause,
          severity,
          openedAt,
          seenAt,
          closedAt,
          backupFailure,
          nextBackupAt,
        } = item;
        const summary = backupSummary(item);
        view.details(
          {
            id,
            cause,
            severity,
            openedAt,
            seenAt,
            closedAt,
            ...(summary && backupReason(backupFailure) && { backupFailure }),
            ...(summary && backupTime(nextBackupAt) && { nextBackupAt }),
          },
          t(item.cause),
          summary || undefined,
        );
        return;
      }
      if (!writable || item.seenAt || pending.has(item.id)) return;
      err.textContent = ok.textContent = "";
      pending.add(item.id);
      const focused = button === document.activeElement;
      button.disabled = true;
      void view.adminAction(async () => {
        try {
          const result = await request(
            "/notifications/" + encodeURIComponent(item.id) + "/seen",
            { method: "POST", signal },
          );
          if (signal.aborted) return;
          if (!isEntry(result) || result.id !== item.id || !result.seenAt)
            throw new Error(invalid);
          // A newer list may already have recorded the end of this incident.
          const current = items.find((entry) => entry.id === result.id);
          if (!current) return;
          current.seenAt = result.seenAt;
          ok.textContent = t("notificationSeen") + " (" + t(item.cause) + ")";
          display();
          if (focused && document.activeElement === document.body)
            document
              .getElementById("details-" + item.id)
              ?.focus({ preventScroll: true });
        } finally {
          pending.delete(item.id);
          if (!signal.aborted) {
            const retry = document
              .getElementById("entry-" + item.id)
              ?.querySelector<HTMLButtonElement>("[data-seen]");
            if (retry) retry.disabled = false;
            refreshDaily();
          }
        }
      })();
    };

    function clear() {
      view.closeAdminDialog();
      inspected = undefined;
      writable = false;
      items = [];
      delivery = "";
      out.replaceChildren();
      ok.textContent = "";
      showNotificationCount();
    }
    signal.addEventListener("abort", clear, { once: true });
    watchDaily(
      out,
      t,
      {
        mode: "overview",
        immediate: true,
        sources: [
          identityCheck(me),
          adminSource("/notifications?all=true", (value) => {
            const nextDelivery = deliveryStatus(value);
            items = readPage(value, isEntry, invalid).items.filter(
              (item) =>
                me.role === "owner" ||
                (destinations[item.cause] !== backups &&
                  item.cause !== "delivery_failed" &&
                  !item.cause.startsWith("font_")),
            );
            if (inspected) {
              const current = items.find((item) => item.id === inspected?.id);
              if (
                !current ||
                current.closedAt !== inspected.closedAt ||
                current.backupFailure !== inspected.backupFailure ||
                current.nextBackupAt !== inspected.nextBackupAt
              ) {
                view.closeAdminDialog();
                inspected = undefined;
              }
            }
            delivery = nextDelivery;
            return display();
          }),
          adminSource("/system/status", (value) => {
            const enabled = (value as { writeEnabled?: unknown } | null)
              ?.writeEnabled;
            if (typeof enabled !== "boolean") throw new Error(invalid);
            if (writable === enabled) return;
            writable = enabled;
            return display();
          }),
        ],
      },
      ({ state }) => {
        if (state === "signed-out" || state === "forbidden") clear();
      },
    );
    return Promise.resolve();
  };
}
