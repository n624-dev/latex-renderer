import { displayError } from "../errors.js";
import { loginLink } from "../login-link.js";
import {
  patchReadout,
  startRefresh,
  type RefreshEvent,
  type RefreshMode,
} from "@latex-renderer/client-core/browser-refresh";
import { storageDiagnosticsPreference } from "@latex-renderer/contracts/storage-diagnostics";
import { dateHtml, formatDate } from "../format.js";
import {
  reportInvalidReads,
  afterSignIn,
  type AdminRefreshSource,
  type AdminView,
} from "./view.js";

export const adminSource = (
  path: string,
  change: AdminRefreshSource["change"],
  showInvalid?: () => boolean,
): AdminRefreshSource => ({
  url: "/admin/api/v1" + path,
  change,
  ...(showInvalid && { showInvalid }),
});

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
  const error = dialog.querySelector<HTMLElement>(".dialog-error");
  if (error) displayError(error, view.adminMessage("managementChanged"));
}

// A failed read is temporary. Only restore a submit button we disabled,
// and never clear a separate warning about a changed target.
function dialogConnection(message?: string, stamp = "") {
  const dialog = document.querySelector<HTMLDialogElement>(
    "dialog.admin-dialog[open]",
  );
  const submit = dialog?.querySelector<HTMLButtonElement>(
    "button[type=submit]",
  );
  const error = dialog?.querySelector<HTMLElement>(".dialog-error");
  if (!dialog || !submit || !error) return;
  error.toggleAttribute("data-dated", !!stamp && !dialog.dataset.changed);
  if (message) {
    dialog.dataset.stale ??=
      submit.disabled &&
      !submit.hasAttribute("data-invalid") &&
      dialog.dataset.busy !== "true"
        ? "disabled"
        : "true";
    submit.disabled = true;
    if (!dialog.dataset.changed) {
      const content = document.createElement("template");
      content.innerHTML = dateHtml(stamp, () => message);
      displayError(error, content.content);
    }
  } else if (dialog.dataset.stale) {
    const disabled = dialog.dataset.stale === "disabled";
    delete dialog.dataset.stale;
    if (!dialog.dataset.changed) {
      error.textContent = "";
      submit.disabled =
        disabled ||
        submit.hasAttribute("data-invalid") ||
        dialog.dataset.busy === "true" ||
        dialog.dataset.blocked === "true";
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
  // A caret left by a click can intersect a notice even after focus moves.
  // Protect actual selections, focus and open disclosures on every removal.
  function inUse(node: Node) {
    return (
      (selection &&
        !selection.isCollapsed &&
        selection.containsNode(node, true)) ||
      node.contains(document.activeElement) ||
      (node instanceof Element &&
        (node.matches("details[open]") ||
          node.querySelector("details[open]") !== null))
    );
  }
  function patch(current: Node, next: Node) {
    if (current.isEqualNode(next)) return;
    if (
      current instanceof HTMLElement &&
      next instanceof HTMLElement &&
      current.tagName === next.tagName &&
      current.id === next.id
    ) {
      // Hiding a wrapper would lose focus before the child removal guard runs.
      if (next.hidden && !current.hidden && inUse(current)) {
        applied = false;
        return;
      }
      for (const key of current.getAttributeNames()) {
        if (key !== "open" && !next.hasAttribute(key))
          current.removeAttribute(key);
      }
      const expand =
        next.hasAttribute("data-service-list") ||
        (next.hasAttribute("data-confirmation-required") &&
          !current.hasAttribute("data-confirmation-required"));
      for (const attr of next.attributes) {
        // Incoming warnings can expand a disclosure. Missing open attributes
        // never collapse a disclosure the reader opened.
        if (
          (attr.name !== "open" || expand) &&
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
    if (inUse(current)) {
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
        !inUse(old)
      ) {
        old.remove();
        patch(following, node);
        continue;
      }
      if (!old) current.appendChild(node);
      else patch(old, node);
    }
    for (const node of [...current.childNodes].slice(incoming.length)) {
      if (inUse(node)) applied = false;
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
  out.before(bar);
  let controller: ReturnType<typeof startRefresh> | undefined;
  let clearTimer: ReturnType<typeof setTimeout> | undefined;
  let locked = false;
  let verifying = false;
  const paused = new Set<HTMLButtonElement>();
  function pauseControls() {
    for (const button of document.querySelectorAll<HTMLButtonElement>(
      "#content button:enabled,dialog.admin-dialog button:enabled:not(.dialog-close,[data-dialog-cancel])",
    )) {
      paused.add(button);
      button.disabled = true;
    }
  }
  function restoreControls() {
    for (const button of paused)
      if (
        button.isConnected &&
        !button.hasAttribute("data-invalid") &&
        (!button.closest("[data-blocked]") ||
          button.matches("button[type=button][data-retention-review]")) &&
        !button.matches("dialog[data-changed] button[type=submit]")
      )
        button.disabled = false;
    paused.clear();
  }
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
      ((locked || verifying) &&
        e.target.closest("#content,dialog.admin-dialog,#admin-title")) ||
      (stale &&
        (e.target.closest("dialog.admin-dialog") ||
          (button?.closest("#content") &&
            button.matches(
              "[data-config],[data-font-edit],[data-retention],[data-maint],[data-worker],#fontsource-preview,#ticket-revoke,[data-backup],#retention-edit,[data-tex-action],#tex-country,[data-update-action]",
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
    sources: AdminRefreshSource[],
    onConnection?: (state: RefreshEvent["state"]) => void,
    initialSuccess?: number,
    timeoutMs = 30_000,
  ) {
    if (signal.aborted || locked) return;
    pause();
    const checked = reportInvalidReads(out, t, sources);
    const unread = new Set(checked);

    controller = startRefresh({
      mode,
      timeoutMs,
      sources: checked.map((source) => ({
        ...source,
        change(value) {
          const before = controller;
          // Apply the new control state synchronously, then keep it paused
          // between reads until all targets have been checked.
          if (verifying) restoreControls();
          let result: unknown;
          try {
            result = source.change(value);
            unread.delete(source);
            if (verifying && !unread.size && before === controller) {
              verifying = false;
              stale = false;
              dialogConnection();
              out.classList.remove("outdated");
              bar.hidden = true;
            }
          } finally {
            if (verifying) pauseControls();
          }
          // A completed operation can switch from progress to state reads
          // before the old controller can announce its recovery.
          if (
            stale &&
            before !== controller &&
            !signal.aborted &&
            !locked &&
            !verifying
          ) {
            stale = false;
            dialogConnection();
            out.classList.remove("outdated");
            bar.hidden = true;
          }
          return result;
        },
      })),
      ...(initialSuccess === undefined || verifying ? {} : { initialSuccess }),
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
        out.classList.toggle("outdated", lost || locked || verifying);
        const last = lastSuccess
          ? formatDate(lastSuccess, document.documentElement.lang)
          : "—";
        const healthy = out.querySelector<HTMLElement>("[data-healthy]");
        const warning =
          state === "conflict"
            ? t("managementChanged")
            : t("managementOffline", { time: last });
        const dated = !!lastSuccess && state !== "conflict";
        dialogConnection(
          lost || locked || verifying ? warning : undefined,
          dated && (lost || locked || verifying) ? last : "",
        );
        bar.toggleAttribute("data-dated", dated && lost);
        healthy?.toggleAttribute(
          "data-dated",
          !!lastSuccess && (lost || locked),
        );
        if (healthy)
          healthy.innerHTML = dateHtml(last, () =>
            lost || locked
              ? t("managementLastHealthy", { time: last })
              : t("healthy"),
          );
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
          pauseControls();
          if (signedOut)
            recovery = afterSignIn(() => {
              locked = false;
              verifying = true;
              bar.hidden = true;
              out.before(bar);
              watch(mode, sources, onConnection, undefined, timeoutMs);
            });
          if (dialog) {
            dialog.prepend(bar);
            dialog.addEventListener("close", () => out.before(bar), {
              once: true,
              signal,
            });
          }
          return;
        }
        bar.innerHTML = `<span>${dateHtml(last, () => (state === "recovered" ? t("managementRecovered") : warning))}</span>`;
        if (state === "recovered")
          clearTimer = setTimeout(() => {
            bar.hidden = true;
          }, 4000);
      },
    });
  }
  function assertCurrent(dialog: HTMLDialogElement) {
    if (stale) throw new Error(bar.textContent || t("managementChanged"));
    if (
      signal.aborted ||
      locked ||
      verifying ||
      dialog.dataset.changed ||
      !dialog.open
    )
      throw new Error(t("managementChanged"));
  }
  return { watch, pause, refresh: () => controller?.refresh(), assertCurrent };
}
