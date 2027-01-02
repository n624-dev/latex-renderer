import {
  projectModes,
  retentionOptions,
  retentionCode,
  retentionWord,
} from "../../../../../packages/server-setup-core/src/retention-options.mjs";
import { displayError } from "../errors.js";
import { loginLink } from "../login-link.js";
import {
  sessionRecovery,
  resumeControls,
  type SessionRecovery,
  type Identity,
} from "../session-recovery.js";
import { openDialog } from "../dialogs.js";
import {
  patchReadout,
  planRows,
  startRefresh,
  type RefreshEvent,
  type RefreshOptions,
  type RefreshSource,
} from "@latex-renderer/client-core/browser-refresh";
import { dateHtml, formatDate } from "../format.js";
import { escape } from "../html.js";
import { statusBadge } from "../status.js";
import { siteCopy } from "../site-copy.js";
import type { DisplayLocale } from "@latex-renderer/shared/locale";
import type { AdminMessage } from "../../admin-messages.js";
import type { createControls } from "./controls.js";

export function selectOptions(
  entries: readonly (readonly [string, string, boolean?])[],
  selected?: string,
) {
  return entries
    .map(
      ([value, name, disabled]) =>
        `<option value="${escape(value)}"${disabled ? " disabled" : ""}${selected === value ? " selected" : ""}>${escape(name)}</option>`,
    )
    .join("");
}

export function retentionSettingLabel(
  name: string,
  t: AdminInput["adminMessage"],
) {
  const options = retentionOptions(name);
  if (!options) return;
  return options === projectModes
    ? t("projectOutputMode")
    : t("pinningSetting");
}

export function projectPinningHelp(key: string, t: AdminInput["adminMessage"]) {
  return retentionOptions(key)
    ? `<p id="project-pinning-help" class="wide small muted">${escape(t("projectPinningHelp"))}</p>`
    : "";
}

export function retentionSelect(
  key: string,
  value: number | "off",
  maximum: number,
  t: AdminInput["adminMessage"],
) {
  const options = retentionOptions(key);
  if (!options) return;
  const choices = options.map(
    (word) =>
      [
        word,
        retentionWord(key, word, t) ?? word,
        Number(retentionCode(key, word)) > maximum,
      ] as const,
  );
  return `<select name="value" required autofocus aria-describedby="project-pinning-help">${selectOptions(choices, retentionWord(key, value))}</select>`;
}

export interface AdminRequestOptions extends RequestInit {
  expectedStatus?: number;
  allowUnconfirmedOperationReceipt?: boolean;
  retryInitialRead?: boolean;
  download?: boolean;
}

export interface AdminIdentity {
  role: "admin" | "owner";
  requestCount?: number;
  userId?: string;
  displayName?: string;
  displayLocale?: DisplayLocale | null;
}

export interface AdminInput {
  adminMessage: (
    key: AdminMessage,
    values?: Readonly<Record<string, string | number>>,
  ) => string;
  out: HTMLElement;
  err: HTMLElement;
  ok: HTMLElement;
  me: AdminIdentity;

  request: (
    path: string,
    options?: AdminRequestOptions,
    receiptGuidance?: string,
  ) => Promise<unknown>;
}

export interface AdminView
  extends AdminInput, ReturnType<typeof createControls> {}

// Escape the escape character too, so literal text cannot impersonate a control.
export function identityText(value: string) {
  return value.replace(/[\\\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (character) =>
    character === "\\"
      ? "\\\\"
      : "\\u{" +
        required(character.codePointAt(0), "identity character").toString(16) +
        "}",
  );
}

export function settingInput(
  t: AdminView["adminMessage"],
  unit: string,
  min: number,
  max: number,
) {
  const ja = document.documentElement.lang === "ja";
  const suffix = !unit ? "" : ja ? `（${unit}）` : ` (${unit})`;
  return {
    label: t("newValue") + suffix,
    range: `${min}${ja ? "〜" : " – "}${max}${unit && !ja ? " " : ""}${unit}`,
  };
}

export function required<T>(value: T | null | undefined, name: string): T {
  if (value == null) throw new Error("Missing admin UI " + name);
  return value;
}

// Like querySelector, the selector's element type is supplied by the caller.
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters
export function requireElement<E extends Element>(
  root: ParentNode,
  selector: string,
): E {
  return required(root.querySelector<E>(selector), "element " + selector);
}

export function formText(
  form: FormData,
  name: string,
  fallback?: string,
): string {
  const value = form.get(name);
  // Preserve coercion of missing fields and FormData entries from text controls.
  // eslint-disable-next-line @typescript-eslint/no-base-to-string
  return String(fallback === undefined ? value : value || fallback);
}

type Translate = AdminInput["adminMessage"];
export const listDate = (value: string | null | undefined) =>
  formatDate(value, document.documentElement.lang || "en");
export const shortId = (value: string) =>
  `<code title="${escape(value)}">${escape(value.length > 14 ? value.slice(0, 12) + "…" : value)}</code>`;

export function rowMenu(t: Translate, name: string, actions: string) {
  return `<details class="menu row-options"><summary class="btn quiet icon" data-icon="more" aria-label="${escape(t("actions") + ": " + name)}"></summary><div>${actions}</div></details>`;
}

export function dailyHeader(out: HTMLElement, action = "", detail = false) {
  if (!("ownerDocument" in out)) return;
  const header = requireElement<HTMLElement>(document, "#admin-title");
  header.hidden = detail;
  requireElement<HTMLElement>(header, "#updated").hidden = true;
  requireElement<HTMLElement>(header, "#refresh").hidden = true;
  header.querySelector("[data-primary]")?.remove();
  if (action)
    requireElement(header, ".actions").insertAdjacentHTML("beforeend", action);
}

export function searchForm(
  t: Translate,
  path: string,
  query: string,
  placeholder: string,
  filter = "",
  filtered = !!query.trim(),
) {
  const url = `/admin/${path === "job" ? "jobs" : path === "source" ? "sources" : "users"}/`;
  return `<form class="filter" role="search" id="${path}-filter" action="${url}">${filter}<label class="field q"><span>${escape(t("search"))}</span><input class="input" name="query" type="search" value="${escape(query)}" placeholder="${escape(placeholder)}"></label><div class="actions"><button class="btn" type="submit">${escape(t(filter ? "filter" : "search"))}</button>${filtered ? `<a class="btn quiet secondary" href="${url}">${escape(t("clear2"))}</a>` : ""}</div></form>`;
}

export function showActionError(output: HTMLElement, error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  if (message.trim()) displayError(output, message);
  else output.replaceChildren();
}

export function blockDialog(dialog: HTMLDialogElement, message: string) {
  if (dialog.dataset.blocked) return;
  dialog.dataset.blocked = "true";
  for (const submit of dialog.querySelectorAll<HTMLButtonElement>(
    "button[type=submit]",
  ))
    submit.disabled = true;
  const note = document.createElement("div");
  note.className = "notice warn";
  note.dataset.icon = "warning";
  note.setAttribute("role", "alert");
  note.textContent = message;
  if (dialog.querySelector("[data-alternative]"))
    dialog.querySelector(".dialog-heading")?.after(note);
  else dialog.querySelector(".dialog-actions")?.before(note);
}

export function connectionNotice(
  main: HTMLElement,
  t: (
    key:
      "dailyBack" | "dailyLogin" | "dailyDenied" | "dailyChanged" | "dailyLost",
    values?: Record<string, string>,
  ) => string,
  event: RefreshEvent,
) {
  const { state, lastSuccess } = event;
  const bar =
    document.querySelector<HTMLElement>("[data-connection]") ??
    document.createElement("div");
  const showOnPage = () => {
    const content = main.querySelector("#content");
    if (content) content.before(bar);
    else main.prepend(bar);
  };
  bar.dataset.connection = "";
  bar.removeAttribute("data-dated");
  bar.className = "livebar";
  bar.setAttribute("role", "status");
  const time = lastSuccess
    ? formatDate(lastSuccess, document.documentElement.lang)
    : "—";
  if (state === "fresh") {
    bar.remove();
    return;
  }
  if (state === "recovered") {
    bar.innerHTML = statusBadge("success", t("dailyBack"));
    setTimeout(() => {
      if (bar.dataset.connection === "recovered") bar.remove();
    }, 4000);
  } else if (state === "signed-out" || state === "forbidden") {
    const dialog = document
      .querySelector<HTMLDialogElement>("dialog[open] form")
      ?.closest("dialog");
    const editing = !!dialog || !!main.querySelector("form");
    const message = t(state === "forbidden" ? "dailyDenied" : "dailyLogin");
    bar.innerHTML = `<div class="notice warn" data-icon="warning"><div>${state === "signed-out" ? `<a href="${escape(loginLink())}" ${editing ? 'target="_blank" rel="noopener"' : ""}>${escape(message)}</a>` : escape(message)}</div></div>`;
    for (const button of document.querySelectorAll<HTMLButtonElement>(
      "main button:enabled:not(.quiet, [data-batch-reset], #log-copy),dialog[open] form button:enabled:not([data-dialog-cancel])",
    )) {
      button.dataset.paused = "";
      button.disabled = true;
    }
    if (dialog) {
      dialog.dataset.paused = "";
      dialog.addEventListener(
        "close",
        () => {
          if (dialog.contains(bar) && bar.dataset.connection !== "recovered")
            showOnPage();
        },
        { once: true },
      );
      bar.dataset.connection = state;
      dialog.prepend(bar);
      return;
    }
  } else {
    bar.classList.add("stale");
    if (lastSuccess && state !== "conflict") bar.dataset.dated = "";
    bar.innerHTML = `<div class="notice warn" data-icon="warning"><div>${dateHtml(time, () => t(state === "conflict" ? "dailyChanged" : "dailyLost", { time }))}</div></div>`;
    if (state === "stale") bar.removeAttribute("role");
  }
  bar.dataset.connection = state;
  if (!bar.isConnected) showOnPage();
}

let reading: ReturnType<typeof startRefresh> | undefined;
let recover: SessionRecovery | undefined;
export function registerAdminSession(
  me: Identity,
  renew: (token: string) => void,
) {
  recover = sessionRecovery(me, "/admin/api/v1/me", renew);
  return recover;
}

export function afterSignIn(resume: () => void, denied?: () => void) {
  return recover?.(() => {
    resumeControls();
    document.querySelector("[data-connection]")?.remove();
    resume();
  }, denied);
}
let recovery: ReturnType<typeof afterSignIn>;
export function refreshDaily() {
  reading?.refresh();
}
export function stopDaily() {
  recovery?.stop();
  recovery = undefined;
  reading?.stop();
  reading = undefined;
}
export interface AdminRefreshSource extends RefreshSource {
  /** Return true when an unavailable panel already explains this failure. */
  showInvalid?: () => boolean;
}

// Refresh errors normally become connection notices. Keep a malformed
// answer visible until this reader receives a valid snapshot again.
export function reportInvalidReads(
  out: HTMLElement,
  t: Translate,
  sources: readonly AdminRefreshSource[],
) {
  const invalid = t("theServerReturnedAnInvalidResponse");
  const failures = new Set<RefreshSource>();
  function recovered(source: RefreshSource) {
    if (!failures.delete(source) || failures.size) return;
    const error = out.ownerDocument.getElementById("error");
    if (error?.textContent === invalid) error.textContent = "";
  }
  return sources.map((source) => ({
    ...source,
    failed(error: unknown) {
      if (
        error instanceof SyntaxError ||
        (error instanceof Error && error.message === invalid)
      ) {
        if (source.showInvalid?.()) return;
        failures.add(source);
        out.querySelector("[data-admin-loading]")?.remove();
        const alert = out.ownerDocument.getElementById("error");
        if (alert) displayError(alert, invalid);
      }
      if (source.failed) return source.failed(error);
      throw error;
    },
    change(value: unknown) {
      const result = source.change(value);
      recovered(source);
      return result;
    },
    unchanged() {
      source.unchanged?.();
      recovered(source);
    },
  }));
}
export function watchDaily(
  out: HTMLElement,
  t: Translate,
  options: Pick<RefreshOptions, "mode" | "sources" | "minimumDelay"> & {
    immediate?: boolean;
  },
  onEvent?: (event: RefreshEvent) => void,
) {
  if (!("ownerDocument" in out)) return;
  stopDaily();
  const main = required(out.closest("main"), "main");
  main.querySelector("[data-connection]")?.remove();
  main.querySelector("[data-pending]")?.remove();
  reading = startRefresh({
    ...options,
    sources: reportInvalidReads(out, t, options.sources),
    ...(options.immediate ? {} : { initialSuccess: Date.now() }),
    headers: { "Accept-Language": document.documentElement.lang || "en" },
    event(event) {
      connectionNotice(main, t, event);
      onEvent?.(event);
      if (event.state === "signed-out") {
        recovery = afterSignIn(
          () => {
            watchDaily(out, t, options, onEvent);
            refreshDaily();
            onEvent?.({ ...event, state: "recovered", status: 200 });
          },
          () =>
            connectionNotice(main, t, {
              ...event,
              state: "forbidden",
              status: 403,
            }),
        );
      }
    },
  });
}

export function busyField(node: Element) {
  return (
    node.contains(document.activeElement) ||
    !!node.querySelector("details[open]") ||
    !!document.getSelection()?.containsNode(node, true)
  );
}

type Column<T> = readonly [
  label: string,
  style: string,
  html: (item: T) => string,
  headerClass?: string,
];
export function dailyList<T extends { id: string }>(
  t: Translate,
  items: T[],
  columns: Column<T>[],
  options: {
    classes?: string;
    empty?: string;
    dates?: boolean;
    complete?: boolean;
    newLabel?: AdminMessage;
    afterUpdate?: () => void;
  } = {},
) {
  // Keep up to two default pages. Once the buffer overflows, offer a
  // fresh list instead of presenting a partial set as all the new rows.
  let pending: T[] | undefined = [];
  const row = (item: T) =>
    `<tr role="row" data-row="${escape(item.id)}">${columns
      .map(([label, style, html]) => {
        const value = html(item);
        return `<td role="cell" data-label="${escape(label)}" class="${style}${value === "—" ? " absent" : ""}">${value}</td>`;
      })
      .join("")}</tr>`;
  const html = `<table role="table" class="list stack ${options.classes ?? ""}" data-daily${options.dates === false ? "" : " data-dated"} ${items.length ? "" : "hidden"}><thead role="rowgroup"><tr role="row">${columns.map(([label, style, , headerClass]) => `<th scope="col" role="columnheader" class="${headerClass ?? (style.includes("jid") ? "jid" : style.includes(" r ") ? "r" : "")}">${style === "act" || style === "pick" ? `<span class="sr">${escape(label)}</span>` : escape(label)}</th>`).join("")}</tr></thead><tbody role="rowgroup">${items.map(row).join("")}</tbody></table><p class="empty" data-empty ${items.length ? "hidden" : ""}>${escape(options.empty ?? t("noData"))}</p>`;
  function update(incoming: T[], complete = options.complete) {
    const table = requireElement<HTMLTableElement>(
      document,
      "table[data-daily]",
    );
    const body = required(table.tBodies[0], "table body");
    const dialog = document.querySelector<HTMLDialogElement>("dialog[open]");
    const plan = planRows(
      items.map((item) => item.id),
      incoming,
      {
        atTop: window.scrollY === 0 && pending?.length === 0,
        selected:
          !!body.querySelector(":checked") ||
          !!document.getSelection()?.toString(),
        focused:
          busyField(table) ||
          !!table.closest("main")?.querySelector("form:focus-within"),
        dialogOpen: !!dialog,
      },
    );
    let deferred = false;
    for (const [index, { id, row: next }] of plan.existing.entries()) {
      const previous = required(items[index], "row data");
      const element = required(body.rows[index], "list row");
      // A rolling overview has no membership check. Filtered or paged
      // lists can confirm absence from the result, but not deletion.
      if (!next && complete === undefined) continue;
      if (
        next &&
        !element.hasAttribute("data-removed") &&
        JSON.stringify(previous) === JSON.stringify(next)
      )
        continue;
      if (
        dialog &&
        (dialog.dataset.row === id ||
          dialog.dataset.rows?.split(",").includes(id))
      )
        blockDialog(dialog, t("dailyChanged"));
      if (!next) {
        const field = element.querySelector(".state");
        if (field)
          field.outerHTML = complete
            ? statusBadge("deleted", t("deleted"))
            : statusBadge("warning", t("dailyChanged"));
        element.querySelector(".act")?.replaceChildren();
        element.querySelector(".main a")?.removeAttribute("href");
        element.dataset.removed = "";
        const box = element.querySelector<HTMLInputElement>("[data-select]");
        if (box) {
          box.checked = false;
          box.disabled = true;
        }
        continue;
      }
      let waiting = false;
      for (const [i, [, , render]] of columns.entries()) {
        const cell = required(element.cells[i], "list cell");
        const value = render(next);
        if (!element.hasAttribute("data-removed") && render(previous) === value)
          continue;
        if (cell.classList.contains("pick")) {
          const box = cell.querySelector<HTMLInputElement>("input");
          if (box) box.disabled = false;
          continue;
        }
        if (busyField(cell)) {
          waiting = true;
          continue;
        }
        const fragment = document.createElement("template");
        fragment.innerHTML = value;
        cell.classList.toggle("absent", value === "—");
        if (
          cell.childElementCount === 0 &&
          !fragment.content.childElementCount
        ) {
          if (!patchReadout(cell, fragment.content.textContent)) waiting = true;
        } else cell.replaceChildren(fragment.content);
      }
      if (waiting) deferred = true;
      else {
        items[index] = next;
        delete element.dataset.removed;
      }
    }
    const add = (rows: T[]) => {
      if (!rows.length) return;
      body.insertAdjacentHTML("afterbegin", rows.map(row).join(""));
      items.unshift(...rows);
      table.hidden = false;
      requireElement<HTMLElement>(document, "[data-empty]").hidden = true;
    };
    add(plan.prepend);
    if (pending && plan.pending.length) {
      const latest = new Map(plan.pending.map((item) => [item.id, item]));
      for (const item of pending)
        if (!latest.has(item.id)) latest.set(item.id, item);
      pending = latest.size > 100 ? undefined : [...latest.values()];
    }
    const bar =
      document.querySelector<HTMLElement>("[data-pending]") ??
      document.createElement("div");
    if (pending?.length !== 0) {
      bar.dataset.pending = "";
      bar.className = "livebar only-btn";
      bar.setAttribute("role", "status");
      const button =
        bar.querySelector("button") ?? document.createElement("button");
      button.className = "btn";
      const text = pending
        ? t(options.newLabel ?? "dailyNew", { count: pending.length })
        : t("refresh");
      if (button.textContent !== text) button.textContent = text;
      button.onclick = () => {
        if (!pending) {
          requireElement<HTMLButtonElement>(document, "#refresh").click();
          return;
        }
        add(pending);
        pending = [];
        bar.remove();
        // Rows outside the latest page must not regain stale actions.
        update(incoming, complete);
        table.scrollIntoView();
      };
      if (!button.isConnected) {
        bar.append(button);
        table.closest("main")?.append(bar);
      }
    } else bar.remove();
    options.afterUpdate?.();
    return !deferred;
  }
  return { html, update };
}

export function copyText(
  button: HTMLElement,
  value: string,
  t: Translate,
  {
    feedback,
    source,
  }: {
    feedback?: { status: HTMLElement; input?: HTMLInputElement };
    source?: HTMLElement;
  } = {},
) {
  const site = siteCopy();
  void (async () => {
    try {
      await navigator.clipboard.writeText(value);
      (
        feedback?.status ?? requireElement<HTMLElement>(document, "#success")
      ).textContent = site("copied", t("targetIdCopied"));
    } catch {
      if (feedback) {
        feedback.status.textContent = site(
          "copyError",
          t("copyFailedSelectTheTextIn"),
        );
        feedback.input?.focus();
        feedback.input?.select();
        return;
      }
      const result = source ?? document.createElement("code");
      if (!result.hasAttribute("tabindex")) result.tabIndex = -1;
      const error = requireElement<HTMLElement>(document, "#error");
      error.textContent = t("copyFailedSelectTheTextIn");
      if (!source) {
        result.textContent = value;
        error.append(" ", result);
      }
      result.focus();
      document.getSelection()?.selectAllChildren(result);
    }
    button.closest("details.menu")?.removeAttribute("open");
  })();
}

export function showReference(
  ref: { sourceRef: string; expiresAt: string },
  labels: { title: string; copy: string; close: string; failed: string },
  trigger: HTMLElement,
) {
  const dialog = document.createElement("dialog");
  dialog.setAttribute("aria-label", labels.title);
  dialog.innerHTML = `<h2>${escape(labels.title)}</h2><pre class="key" tabindex="-1"></pre><p><time>${escape(formatDate(ref.expiresAt, document.documentElement.lang))}</time></p><p role="status"></p><div class="dialog-actions"><button>${escape(labels.close)}</button><button class="primary" autofocus>${escape(labels.copy)}</button></div>`;
  const code = requireElement<HTMLElement>(dialog, "pre");
  code.textContent = ref.sourceRef;
  requireElement<HTMLButtonElement>(dialog, "button").onclick = () =>
    dialog.close();
  requireElement<HTMLButtonElement>(dialog, ".primary").onclick = async () => {
    const note = requireElement<HTMLElement>(dialog, "[role=status]");
    try {
      await navigator.clipboard.writeText(code.textContent);
      note.textContent = siteCopy()("copied", labels.copy);
    } catch {
      if (dialog.open) {
        code.focus();
        document.getSelection()?.selectAllChildren(code);
        note.textContent = labels.failed;
      }
    }
  };
  document.body.append(dialog);
  dialog.addEventListener(
    "close",
    () => {
      code.textContent = "";
      dialog.remove();
    },
    { once: true },
  );
  openDialog(dialog, { trigger });
}

export function showRequestCount(count: number) {
  for (const badge of document.querySelectorAll<HTMLElement>(
    "[data-request-count]",
  )) {
    badge.hidden = !count;
    badge.textContent = String(count);
  }
}

export function identityCheck(me: AdminIdentity) {
  const { userId, role } = me;
  return {
    url: "/admin/api/v1/me",
    change(value: unknown) {
      const next = value as Partial<AdminIdentity>;
      showRequestCount(next.requestCount ?? 0);
      if (next.userId !== userId || next.role !== role) {
        stopDaily();
        document.querySelector("[data-primary]")?.remove();
        requireElement<HTMLElement>(document, "#content").replaceChildren();
        requireElement<HTMLButtonElement>(document, "#refresh").click();
      }
    },
  };
}
export function menuButton(
  attribute: string,
  id: string,
  label: string,
  danger = false,
  extra = "",
) {
  return `<button type="button" class="item${danger ? " danger" : ""}" data-${attribute}="${escape(id)}" ${extra}>${escape(label)}</button>`;
}
