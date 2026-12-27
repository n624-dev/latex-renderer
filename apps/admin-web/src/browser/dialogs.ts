// Safari does not necessarily focus a clicked button. Remember it for the
// duration of the event, including a dialog opened from a disclosure menu.
let clicked: HTMLElement | null = null;
export function installDialogTriggers() {
  document.addEventListener(
    "click",
    (event) => {
      clicked =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>("button,summary,a")
          : null;
      setTimeout(() => {
        clicked = null;
      });
    },
    true,
  );
}

function returnTarget(trigger: HTMLElement | null) {
  const menu = trigger?.closest<HTMLDetailsElement>(
    "details.menu, details.row-options",
  );
  const control = menu?.querySelector("summary") ?? trigger;
  const row = control?.closest("tr");
  const table = row?.closest("table");
  const index = row?.sectionRowIndex ?? 0;
  const tables = table
    ? [...document.querySelectorAll<HTMLTableElement>("main table")].indexOf(
        table,
      )
    : -1;
  const id = control?.id;
  if (menu) menu.open = false;
  return () => {
    if (document.querySelector("dialog[open]")) return;
    const rows = (
      table?.isConnected
        ? table
        : document.querySelectorAll<HTMLTableElement>("main table")[tables]
    )?.tBodies[0]?.rows;
    const candidate = control?.isConnected
      ? control
      : id
        ? document.getElementById(id)
        : null;
    const focusable =
      ".act summary, .row-options summary, button:enabled, a[href], summary";
    const heading = document.querySelector<HTMLElement>("main h1");
    if (heading) heading.tabIndex = -1;
    for (const target of [
      candidate,
      rows?.[index]?.querySelector<HTMLElement>(focusable),
      rows?.[index - 1]?.querySelector<HTMLElement>(focusable),
      heading,
    ]) {
      if (!target || target === document.body) continue;
      target.focus();
      if (document.activeElement === target) break;
    }
  };
}

/** Closes a dialog like Escape when a press starts and ends outside of it.
 * Text selected by dragging out of the dialog and edited forms stay open. */
function closeFromOutside(dialog: HTMLDialogElement, signal: AbortSignal) {
  let pressed = false,
    edited = false;
  const outside = (event: MouseEvent) => {
    if (event.target !== dialog || event.button !== 0) return false;
    const box = dialog.getBoundingClientRect();
    return (
      event.clientX < box.left ||
      event.clientX > box.right ||
      event.clientY < box.top ||
      event.clientY > box.bottom
    );
  };
  dialog.addEventListener("input", () => (edited = true), { signal });
  dialog.addEventListener(
    "pointerdown",
    (event) => (pressed = outside(event)),
    { signal },
  );
  dialog.addEventListener(
    "click",
    (event) => {
      const close = pressed && !edited && outside(event);
      pressed = false;
      // Dialogs that are saving refuse this event, as they do for Escape.
      if (
        close &&
        dialog.dispatchEvent(new Event("cancel", { cancelable: true })) &&
        dialog.open
      )
        dialog.close();
    },
    { signal },
  );
}

export function openDialog(
  dialog: HTMLDialogElement,
  options: { trigger?: HTMLElement; initial?: string; locked?: boolean } = {},
) {
  const restore = returnTarget(
    options.trigger ??
      clicked ??
      (document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null),
  );
  const listeners = new AbortController();
  const signal = listeners.signal;
  if (options.locked) {
    dialog.setAttribute("closedby", "none");
    dialog.addEventListener(
      "keydown",
      (event) => {
        if (event.key === "Escape") event.preventDefault();
      },
      { signal },
    );
    dialog.addEventListener("cancel", (event) => event.preventDefault(), {
      signal,
    });
  } else closeFromOutside(dialog, signal);
  dialog.addEventListener(
    "close",
    () => {
      listeners.abort();
      if (options.locked) dialog.removeAttribute("closedby");
      // This event can arrive late. Keep focus that the user already moved.
      const { activeElement: active } = document;
      if (
        active === null ||
        active === document.body ||
        active === previous ||
        dialog.contains(active)
      )
        restore();
    },
    { once: true },
  );
  // The browser itself returns focus here when the dialog closes.
  const previous = document.activeElement;
  dialog.showModal();
  const initial = options.initial
    ? dialog.querySelector<HTMLElement>(options.initial)
    : dialog.querySelector<HTMLElement>("[autofocus]");
  initial?.focus();
  return restore;
}
