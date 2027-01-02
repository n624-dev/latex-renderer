import {
  patchReadout,
  startRefresh,
} from "@latex-renderer/client-core/browser-refresh";
import type { StatusSnapshot } from "../status-probe.js";
import {
  serviceIcon,
  serviceStates,
  statusSummary,
  type statusKeys,
} from "../status-view.js";
import { formatDate } from "./format.js";

function snapshot(value: unknown): StatusSnapshot {
  const data = value as Partial<StatusSnapshot> | null;
  if (
    typeof data?.api !== "boolean" ||
    typeof data.rendering !== "boolean" ||
    typeof data.downloads !== "boolean" ||
    typeof data.apiIdle !== "boolean" ||
    typeof data.checkedAt !== "string" ||
    !Number.isFinite(Date.parse(data.checkedAt))
  )
    throw new Error("Invalid status");
  return {
    api: data.api,
    apiIdle: data.apiIdle,
    rendering: data.rendering,
    downloads: data.downloads,
    checkedAt: data.checkedAt,
  };
}

export function installPublicStatus() {
  const panel = document.querySelector<HTMLElement>("[data-status-labels]");
  const lead = panel?.querySelector<HTMLElement>(".lead-state");
  const title = lead?.querySelector("strong");
  const note = lead?.querySelector("p");
  const time = panel?.querySelector("time");
  const bar = document.querySelector<HTMLElement>("main .livebar");
  if (!panel?.dataset.statusLabels || !lead || !title || !note || !time || !bar)
    return;
  const labels = JSON.parse(panel.dataset.statusLabels) as Record<
    (typeof statusKeys)[number],
    string
  >;
  const rows = panel.querySelectorAll<HTMLElement>(".state");
  const locale = document.documentElement.lang;
  let dismiss: number | undefined;
  startRefresh({
    mode: "system",
    sources: [
      {
        url: "/status/",
        change(raw) {
          const data = snapshot(raw);
          // Keep the summary, rows and time together while a reader copies them.
          const selection = document.getSelection();
          if (
            selection &&
            !selection.isCollapsed &&
            selection.containsNode(panel, true)
          )
            return false;
          const summary = statusSummary(data);
          if (!patchReadout(title, labels[summary])) return false;
          lead.dataset.icon = serviceIcon(summary);
          note.hidden = data.rendering;
          panel.dataset.renderingStatus = data.rendering ? "online" : "offline";
          for (const [index, state] of serviceStates(data).entries()) {
            const row = rows[index],
              value = row?.querySelector("span");
            if (!row || !value || !patchReadout(value, labels[state]))
              return false;
            row.dataset.icon = serviceIcon(state);
          }
          if (!patchReadout(time, formatDate(data.checkedAt, locale)))
            return false;
          time.dateTime = data.checkedAt;
          return true;
        },
      },
    ],
    event({ state, lastSuccess }) {
      window.clearTimeout(dismiss);
      const stale = state !== "fresh" && state !== "recovered";
      bar.classList.toggle("stale", stale);
      if (state === "stale" || state === "fresh") {
        bar.replaceChildren();
        return;
      }
      bar.classList.add("notice");
      bar.dataset.icon = stale ? "warning" : "success";
      if (stale) {
        const updated = document.createElement("time");
        updated.dateTime =
          lastSuccess === undefined
            ? time.dateTime
            : new Date(lastSuccess).toISOString();
        updated.textContent =
          lastSuccess === undefined
            ? time.textContent
            : formatDate(lastSuccess, locale);
        const message = document.createElement("span");
        message.append(labels.disconnected, " ", updated);
        bar.replaceChildren(message);
        return;
      }
      bar.textContent = labels.reconnected;
      dismiss = window.setTimeout(() => bar.replaceChildren(), 4000);
    },
  });
}
