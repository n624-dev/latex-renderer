import { loginLink } from "../login-link.js";
import { resumeControls } from "../session-recovery.js";
import { required } from "../admin/view.js";
import {
  startRefresh,
  patchReadout,
  planRows,
  type RefreshSource,
  type RefreshEvent,
} from "@latex-renderer/client-core/browser-refresh";
import { storageDiagnosticsPreference } from "@latex-renderer/contracts/storage-diagnostics";
import { clearCsrfToken, recoverSession, type Fetcher } from "./api.js";
import { openDialog, requestDialogClose } from "../dialogs.js";
import { displayError } from "../errors.js";
import { dateHtml, formatDate } from "../format.js";
import { errorNodes, showInitialLoadError } from "./errors.js";
import { escape, messageHtml as t } from "./html.js";
import { appLanguage, appMessage } from "./messages.js";

export interface Project {
  id: string;
  displayName: string;
  revisionCount: number;
  updatedAt: string;
}
export interface Revision {
  id: string;
  displayName: string;
  revisionNumber: number;
  createdAt: string;
}
export const revisionName = (revision: Revision) =>
  appMessage("revisionRevisionName", {
    revision: revision.revisionNumber,
    name: revision.displayName,
  });
export const date = (value: string) => formatDate(value, appLanguage());
export const menu = (title: string, actions: string) =>
  `<details class="menu"><summary class="btn quiet icon" data-icon="more" aria-label="${escape(title)}"></summary><div>${actions}</div></details>`;
export const table = (
  classes: string,
  headers: string[],
  id: string,
  // Index of the column with right-aligned numbers.
  end = -1,
) =>
  `<table class="list ${classes}" role="table"><thead role="rowgroup"><tr role="row">${headers.map((h, i) => `<th role="columnheader" scope="col"${i === end ? ' class="r"' : ""}>${h}</th>`).join("")}</tr></thead><tbody role="rowgroup" id="${id}"></tbody></table>`;

export function projectDialog(
  title: string,
  content: string,
  action?: string,
  submit?: (form: HTMLFormElement) => Promise<void> | void,
  options: {
    editing?: boolean;
    danger?: boolean;
    trigger?: HTMLElement;
    immediate?: boolean;
  } = {},
) {
  const dialog = document.createElement("dialog");
  const titleId =
    "project-dialog-" + String(document.querySelectorAll("dialog").length);
  dialog.setAttribute("aria-labelledby", titleId);
  dialog.innerHTML = `<form><h2 id="${titleId}">${escape(title)}</h2>${content}<div class="dialog-error" role="alert"></div><div class="foot"><button class="btn" type="button">${t(action ? "projectCancel" : "fontClose")}</button>${action ? `<button class="btn ${options.danger ? "danger solid" : "primary"}" type="submit">${escape(action)}</button>` : ""}</div></form>`;
  required(document.querySelector("main"), "main").append(dialog);
  const form = required(dialog.querySelector("form"), "form"),
    cancel = required(
      form.querySelector<HTMLButtonElement>(".foot > button"),
      "button",
    ),
    confirm = form.querySelector<HTMLButtonElement>("[type=submit]");
  cancel.onclick = () => requestDialogClose(dialog);
  dialog.onclose = () => dialog.remove();
  form.onsubmit = (event) => {
    event.preventDefault();
    if (!submit || !confirm || confirm.disabled) return;
    cancel.disabled = confirm.disabled = true;
    dialog.dataset.busy = "true";
    void Promise.resolve()
      .then(() => submit(form))
      .then(() => dialog.close())
      .catch((error: unknown) => {
        delete dialog.dataset.busy;
        cancel.disabled = false;
        if (
          options.editing &&
          !dialog.dataset.changed &&
          !confirm.dataset.access
        )
          confirm.disabled = false;
        displayError(
          required(form.querySelector(".dialog-error"), ".dialog-error"),
          ...errorNodes(error),
        );
        cancel.focus();
      });
  };
  openDialog(dialog, {
    initial: options.editing ? "input" : "button",
    immediate: options.immediate ?? false,
    ...(options.trigger ? { trigger: options.trigger } : {}),
  });
  return dialog;
}
export function invalidate(
  dialog: HTMLDialogElement | null,
  message = appMessage("cleanupChanged"),
) {
  if (!dialog?.open) return;
  if (dialog.querySelector(".font-check")) {
    dialog.close();
    return;
  }
  dialog.dataset.changed = "true";
  for (const action of dialog.querySelectorAll<HTMLButtonElement>(
    "[type=submit],[data-final-job]",
  ))
    action.disabled = true;
  displayError(
    required(dialog.querySelector(".dialog-error"), ".dialog-error"),
    message,
  );
}

export function watchProjects(
  container: HTMLElement,
  sources: RefreshSource[],
  fetcher: Fetcher,
) {
  const bar = document.createElement("div");
  bar.setAttribute("role", "status");
  required(document.querySelector("main"), "main").prepend(bar);
  let timer: number | undefined;
  let controller: ReturnType<typeof startRefresh>;
  let recovery: ReturnType<typeof recoverSession> | undefined;
  function start() {
    return startRefresh({
      // Keep the live list so later revision pages and open details refresh too.
      sources,
      read: fetcher,
      mode: "list",
      headers: {
        Prefer: storageDiagnosticsPreference,
        "Accept-Language": appLanguage(),
      },
      event,
    });
  }
  function event({ state, status, lastSuccess }: RefreshEvent) {
    if (state === "stale" && lastSuccess) return;
    clearTimeout(timer);
    bar.toggleAttribute("data-dated", state === "offline" && !!lastSuccess);
    if (state === "signed-out" || state === "forbidden") {
      clearCsrfToken();
      const dialog = document.querySelector<HTMLDialogElement>("dialog[open]");
      if (
        dialog &&
        (!dialog.querySelector("input") || dialog.querySelector(".font-check"))
      )
        invalidate(dialog, appMessage("projectSignIn"));
      for (const button of document.querySelectorAll<HTMLButtonElement>(
        "main button:not(dialog button),dialog [type=submit]",
      )) {
        if (!button.disabled) {
          button.dataset.access = "blocked";
          button.disabled = true;
        }
      }
      bar.className = "livebar notice warn";
      const login = document.createElement("a");
      login.href = loginLink(status);
      login.textContent = appMessage("projectSignIn");
      if (
        dialog ||
        container.querySelector("input:checked,.output-retention[open]")
      ) {
        login.target = "_blank";
        login.rel = "noopener";
        dialog?.querySelector(".dialog-error")?.append(login.cloneNode(true));
        if (state === "signed-out")
          recovery = recoverSession(() => {
            bar.replaceChildren();
            bar.className = "";
            dialog?.querySelector(".dialog-error a")?.remove();
            resumeControls();
            controller = start();
          });
      }
      bar.replaceChildren(login);
      return;
    }
    if (state === "conflict") {
      bar.className = "livebar notice warn";
      bar.textContent = appMessage("cleanupChanged");
      return;
    }
    if (!lastSuccess && state === "stale") {
      showInitialLoadError(container, {
        code: "HTTP_ERROR",
        message: appMessage("theServerReturnedHttpStatus", { status }),
      });
    }
    if (state === "fresh" || state === "recovered") {
      if (
        document
          .querySelector("#app-error code")
          ?.textContent.startsWith("HTTP_ERROR:")
      )
        document.querySelector("#app-error")?.replaceChildren();
      if (state === "fresh") {
        bar.replaceChildren();
        bar.className = "";
        return;
      }
      bar.className = "livebar notice";
      bar.textContent = appMessage("projectRecovered");
      timer = window.setTimeout(() => {
        bar.replaceChildren();
        bar.className = "";
      }, 4000);
    } else {
      bar.className = "livebar stale notice warn";
      bar.textContent = appMessage("offline");
      if (lastSuccess)
        bar.insertAdjacentHTML(
          "beforeend",
          `<br>${dateHtml(formatDate(lastSuccess, appLanguage()), (date) => appMessage("lastRead", { date }))}`,
        );
    }
  }
  controller = start();
  return {
    stop: () => {
      recovery?.stop();
      controller.stop();
      bar.remove();
    },
    refresh: () => controller.refresh(),
  };
}

export function busy(element: Element) {
  return (
    element.contains(document.activeElement) ||
    !!element.querySelector("details[open]") ||
    (!!document.getSelection()?.containsNode(element, true) &&
      !document.getSelection()?.isCollapsed)
  );
}

/** Keep table and control nodes alive when only display values change. */
export function rows<T extends { id: string }>(
  body: HTMLTableSectionElement,
  render: (item: T) => string,
  patch: (row: HTMLTableRowElement, item: T, old: T) => boolean,
) {
  const current = new Map<string, T>();
  const pending = document.createElement("button");
  pending.className = "livebar btn only-btn";
  pending.setAttribute("aria-live", "polite");
  pending.hidden = true;
  body.closest("table")?.after(pending);
  function insert(items: T[], append = false) {
    const fragment = document.createDocumentFragment();
    for (const item of items) {
      if (current.has(item.id)) continue;
      const row = document.createElement("tr");
      row.dataset.id = item.id;
      row.setAttribute("role", "row");
      row.innerHTML = render(item);
      for (const cell of row.cells) cell.setAttribute("role", "cell");
      current.set(item.id, item);
      fragment.append(row);
    }
    if (append) body.append(fragment);
    else body.prepend(fragment);
  }
  function apply(items: T[], complete: boolean, ordered = false) {
    const changes = planRows([...current.keys()], items, {
      atTop: window.scrollY === 0,
      selected:
        !!body.querySelector("input:checked") ||
        !document.getSelection()?.isCollapsed,
      focused: busy(body),
      dialogOpen: !!document.querySelector("dialog[open]"),
    });
    if (!current.size) {
      pending.hidden = true;
      insert(items);
      return true;
    }
    let applied = true;
    const nodes = new Map([...body.rows].map((row) => [row.dataset.id, row]));
    for (const { id, row: item } of changes.existing) {
      const node = required(nodes.get(id), "value");
      if (!item) {
        if (!complete || node.dataset.deleted) continue;
        if (busy(node) || node.querySelector("input:checked")) {
          applied = false;
          continue;
        }
        node.dataset.deleted = "true";
        required(node.cells[0], "node.cells").colSpan = node.cells.length;
        node.replaceChildren(required(node.cells[0], "node.cells"));
        required(node.cells[0], "node.cells").textContent =
          appMessage("deleted");
        continue;
      }
      const previous = required(current.get(id), "value");
      if (JSON.stringify(previous) === JSON.stringify(item)) continue;
      if (patch(node, item, previous)) current.set(id, item);
      else applied = false;
    }
    function reveal(added: T[]) {
      if (!added.length) return;
      insert(added);
      if (!ordered) return;
      // Place only the new rows, keeping existing controls and focus intact.
      const rows = new Map([...body.rows].map((row) => [row.dataset.id, row]));
      const incoming = new Set<string | undefined>(items.map(({ id }) => id));
      const all = [...body.rows];
      const last = all.findLastIndex(
        ({ dataset: { id } }) => incoming.has(id) && nodes.has(id),
      );
      // Rows that only the earlier pages contain stay below this page.
      let before =
        all.slice(last + 1).find((row) => !incoming.has(row.dataset.id)) ??
        null;
      for (const item of [...items].reverse()) {
        const row = rows.get(item.id);
        if (!row) continue;
        if (!nodes.has(item.id)) body.insertBefore(row, before);
        before = row;
      }
    }
    pending.hidden = !changes.pending.length;
    if (!pending.hidden) {
      pending.textContent = appMessage("projectNewRows", {
        count: changes.pending.length,
      });
      pending.onclick = () => {
        reveal(changes.pending);
        pending.hidden = true;
        body.closest("table")?.scrollIntoView();
      };
    }
    reveal(changes.prepend);
    return applied;
  }
  return { current, apply, insert };
}
export function readout(
  root: ParentNode,
  selector: string,
  value: string,
  stamp?: string,
) {
  const el = required(root.querySelector<HTMLElement>(selector), "value");
  return el.textContent === value || patchReadout(el, value, stamp);
}
