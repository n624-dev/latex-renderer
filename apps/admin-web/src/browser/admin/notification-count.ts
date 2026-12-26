import { startRefresh } from "@latex-renderer/client-core/browser-refresh";
import { readPage } from "./list-responses.js";

interface Receipt {
  seenAt: string | null;
  closedAt: string | null;
}

export function isReceipt(value: unknown): value is Receipt {
  const row = value as Partial<Receipt> | null;
  return (
    (row?.seenAt === null || typeof row?.seenAt === "string") &&
    (row.closedAt === null || typeof row.closedAt === "string")
  );
}

export function showNotificationCount(items?: readonly Receipt[]) {
  const count = items?.filter((item) => !item.seenAt && !item.closedAt).length;
  for (const badge of document.querySelectorAll<HTMLElement>(
    "[data-notification-count]",
  )) {
    const number = badge.querySelector("strong");
    if (number) number.textContent = count === undefined ? "" : String(count);
    badge.hidden = count === undefined;
  }
}

// A slow or unavailable notification source must not block the page's own reads.
export function watchNotificationCount() {
  if (
    document.body.dataset.page === "notifications" ||
    !document.querySelector("[data-notification-count]")
  )
    return;
  let items: Receipt[] | undefined;
  const start = () =>
    startRefresh({
      mode: "system",
      minimumDelay: () => 60_000,
      sources: [
        {
          url: "/admin/api/v1/notifications",
          change(value) {
            items = readPage(value, isReceipt, "notifications").items;
            showNotificationCount(items);
          },
        },
      ],
      event({ state }) {
        if (state === "signed-out") {
          items = undefined;
          window.addEventListener("focus", restart, { once: true });
        }
        showNotificationCount(
          state === "fresh" || state === "recovered" ? items : undefined,
        );
      },
    });
  let watch = start();
  function restart() {
    watch = start();
  }
  function stop() {
    watch.stop();
    window.removeEventListener("focus", restart);
    window.removeEventListener("pagehide", stop);
    showNotificationCount();
  }
  window.addEventListener("pagehide", stop);
  return stop;
}
