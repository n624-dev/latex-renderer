import { loginLink } from "../login-link.js";
import {
  patchReadout,
  startRefresh,
  type RefreshEvent,
  type RefreshMode,
  type RefreshSource,
} from "@latex-renderer/client-core/browser-refresh";
import { storageDiagnosticsPreference } from "@latex-renderer/contracts/storage-diagnostics";
import { formatDate } from "../format.js";
import { afterSignIn, type AdminView } from "./view.js";

export const adminSource = (
  path: string,
  change: RefreshSource["change"],
): RefreshSource => ({ url: "/admin/api/v1" + path, change });

export function invalidateDialog(view: AdminView) {
  const dialog = document.querySelector<HTMLDialogElement>(
    "dialog.admin-dialog[open]",
  );
  if (!dialog) return;
  const submit = dialog.querySelector<HTMLButtonElement>(
    'button[type="submit"]',
  );
  if (!submit) return;
  submit.disabled = true;
  dialog.dataset.changed = "true";
  const error = dialog.querySelector(".dialog-error");
  if (error) error.textContent = view.adminMessage("managementChanged");
}

// A failed read is temporary. Only restore a submit button we disabled,
// and never clear a separate warning about a changed target.
function dialogConnection(message?: string) {
  const dialog = document.querySelector<HTMLDialogElement>(
    "dialog.admin-dialog[open]",
  );
  const submit = dialog?.querySelector<HTMLButtonElement>(
    "button[type=submit]",
  );
  const error = dialog?.querySelector(".dialog-error");
  if (!dialog || !submit || !error) return;
  if (message) {
    dialog.dataset.stale ??=
      submit.disabled && dialog.dataset.busy !== "true" ? "disabled" : "true";
    submit.disabled = true;
    if (!dialog.dataset.changed) error.textContent = message;
  } else if (dialog.dataset.stale) {
    const disabled = dialog.dataset.stale === "disabled";
    delete dialog.dataset.stale;
    if (!dialog.dataset.changed) {
      error.textContent = "";
      submit.disabled = disabled || dialog.dataset.busy === "true";
    }
  }
}

// Only used for read-only sections. Keep the controls, expanded disclosures,
// log and any selected text in place while measurements change.
export function updatePanel(root: HTMLElement, html: string) {
  const template = document.createElement("template");
  template.innerHTML = html;
  let applied = true;
  const selection = document.getSelection();
  function patch(current: Node, next: Node) {
    if (current.isEqualNode(next)) return;
    if (
      current instanceof HTMLElement &&
      next instanceof HTMLElement &&
      current.tagName === next.tagName &&
      current.id === next.id
    ) {
      for (const key of current.getAttributeNames()) {
        if (key !== "open" && !next.hasAttribute(key))
          current.removeAttribute(key);
      }
      for (const attr of next.attributes) {
        // A failure may request expansion. Never collapse a disclosure
        // the reader opened when the service recovers.
        if (
          (attr.name !== "open" || next.hasAttribute("data-service-list")) &&
          current.getAttribute(attr.name) !== attr.value
        )
          current.setAttribute(attr.name, attr.value);
      }
      if (
        !current.childElementCount &&
        !next.childElementCount &&
        current.textContent !== next.textContent &&
        !current.closest("details,button,summary")
      ) {
        if (!patchReadout(current, next.textContent)) applied = false;
      } else children(current, next);
      return;
    }
    if (
      (selection?.containsNode(current, true) && !selection.isCollapsed) ||
      current.contains(document.activeElement) ||
      (current instanceof Element &&
        (current.matches("details[open]") ||
          current.querySelector("details[open]")))
    ) {
      applied = false;
      return;
    }
    if (current instanceof Text && next instanceof Text)
      current.data = next.data;
    else current.parentNode?.replaceChild(next, current);
  }
  function children(current: Node, next: Node) {
    const incoming = [...next.childNodes];
    for (const [index, node] of incoming.entries()) {
      const old = current.childNodes[index];
      // Insert and remove optional notices around a stable section without
      // moving the section itself (which would drop keyboard focus).
      if (
        old instanceof HTMLElement &&
        old.id &&
        incoming
          .slice(index + 1)
          .some((child) => child instanceof HTMLElement && child.id === old.id)
      ) {
        current.insertBefore(node, old);
        continue;
      }
      const following = current.childNodes[index + 1];
      if (
        node instanceof HTMLElement &&
        node.id &&
        old &&
        following instanceof HTMLElement &&
        following.id === node.id &&
        !old.contains(document.activeElement) &&
        !selection?.containsNode(old, true)
      ) {
        old.remove();
        patch(following, node);
        continue;
      }
      if (!old) current.appendChild(node);
      else patch(old, node);
    }
    for (const node of [...current.childNodes].slice(incoming.length)) {
      if (
        (node instanceof Element &&
          (node.matches("details[open]") ||
            node.querySelector("details[open]"))) ||
        node.contains(document.activeElement) ||
        selection?.containsNode(node, true)
      )
        applied = false;
      else node.remove();
    }
  }
  children(root, template.content);
  return applied;
}

export function managementRefresh(view: AdminView, signal: AbortSignal) {
  const { out, adminMessage: t, esc } = view;
  const bar = document.createElement("div");
  bar.setAttribute("role", "status");
  bar.hidden = true;
  out.after(bar);
  let controller: ReturnType<typeof startRefresh> | undefined;
  let clearTimer: ReturnType<typeof setTimeout> | undefined;
  let locked = false;
  let stale = false;
  let recovery: ReturnType<typeof afterSignIn>;
  const block = (e: Event) => {
    if (!(e.target instanceof Element)) return;
    const button = e.target.closest("button");
    if (
      e.type === "click" &&
      (!button || button.matches("[data-dialog-cancel],.dialog-close"))
    )
      return;
    if (
      (locked &&
        e.target.closest("#content,dialog.admin-dialog,#admin-title")) ||
      (stale &&
        (e.target.closest("dialog.admin-dialog") ||
          (button?.closest("#content") &&
            button.matches(
              "[data-config],[data-maint],[data-worker],#ticket-revoke,[data-backup],#retention-edit,[data-tex-action],#tex-country,[data-update-action]",
            )))) ||
      (e.target.closest("dialog[data-changed]") &&
        !button?.matches("[data-review]"))
    ) {
      if (stale && !e.target.closest("dialog")) bar.hidden = false;
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  };
  document.addEventListener("submit", block, { capture: true, signal });
  document.addEventListener("click", block, { capture: true, signal });
  signal.addEventListener("abort", () => {
    recovery?.stop();
    controller?.stop();
    clearTimeout(clearTimer);
    bar.remove();
  });
  const pause = () => controller?.stop();
  function watch(
    mode: RefreshMode,
    sources: RefreshSource[],
    onConnection?: (state: RefreshEvent["state"]) => void,
    initialSuccess?: number,
  ) {
    if (signal.aborted || locked) return;
    pause();

    controller = startRefresh({
      mode,
      sources: sources.map((source) => ({
        ...source,
        change(value) {
          const before = controller;
          const result = source.change(value);
          // A completed operation can switch from progress to state reads
          // before the old controller can announce its recovery.
          if (stale && before !== controller && !signal.aborted && !locked) {
            stale = false;
            dialogConnection();
            out.classList.remove("outdated");
            bar.hidden = true;
          }
          return result;
        },
      })),
      ...(initialSuccess === undefined ? {} : { initialSuccess }),
      headers: {
        Accept: "application/json",
        "Accept-Language": document.documentElement.lang || "en",
        Prefer: storageDiagnosticsPreference,
      },
      event({ state, lastSuccess }) {
        clearTimeout(clearTimer);
        const lost =
          state === "stale" || state === "offline" || state === "conflict";
        stale = lost;
        const signedOut = state === "signed-out";
        locked = signedOut || state === "forbidden";
        out.classList.toggle("outdated", lost || locked);
        const last = lastSuccess
          ? formatDate(
              new Date(lastSuccess).toISOString(),
              document.documentElement.lang,
            )
          : "—";
        const healthy = out.querySelector<HTMLElement>("[data-healthy]");
        const warning =
          state === "conflict"
            ? t("managementChanged")
            : t("managementOffline", { time: last });
        dialogConnection(lost ? warning : undefined);
        if (healthy)
          healthy.textContent =
            lost || locked
              ? t("managementLastHealthy", { time: last })
              : t("healthy");
        onConnection?.(state);
        bar.className = "livebar notice" + (lost || locked ? " stale" : "");
        bar.dataset.icon = lost || locked ? "warning" : "success";
        bar.hidden = state === "fresh" || state === "stale";
        if (locked) {
          const dialog = document.querySelector("dialog.admin-dialog[open]");
          const editing = Boolean(
            document.querySelector(
              "dialog[open] form,#tex-image-form,#audit-filter",
            ),
          );

          bar.innerHTML = signedOut
            ? `<a href="${esc(loginLink())}"${editing ? ' target="_blank" rel="noopener"' : ""}>${esc(t("managementSignIn"))}</a>`
            : `<div>${esc(t("managementDenied"))} <a href="/app/">${esc(t("convertToPdf"))}</a></div>`;
          for (const button of document.querySelectorAll<HTMLButtonElement>(
            "#content button:enabled,dialog.admin-dialog button:enabled:not(.dialog-close,[data-dialog-cancel])",
          )) {
            button.dataset.paused = "";
            button.disabled = true;
          }
          if (signedOut)
            recovery = afterSignIn(() => {
              locked = false;
              bar.hidden = true;
              out.after(bar);
              out.classList.remove("outdated");
              watch(mode, sources, onConnection);
            });
          if (dialog) {
            dialog.prepend(bar);
            dialog.addEventListener("close", () => out.after(bar), {
              once: true,
              signal,
            });
          }
          return;
        }
        bar.textContent =
          state === "recovered" ? t("managementRecovered") : warning;
        if (state === "recovered")
          clearTimer = setTimeout(() => {
            bar.hidden = true;
          }, 4000);
      },
    });
  }
  function assertCurrent(dialog: HTMLDialogElement) {
    if (stale) throw new Error(bar.textContent || t("managementChanged"));
    if (signal.aborted || locked || dialog.dataset.changed || !dialog.open)
      throw new Error(t("managementChanged"));
  }
  return { watch, pause, refresh: () => controller?.refresh(), assertCurrent };
}
