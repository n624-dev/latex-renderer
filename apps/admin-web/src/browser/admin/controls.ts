import { retentionAudit } from "../../../../../packages/server-setup-core/src/retention-options.mjs";
import { keyPermissions } from "../../key-permissions.js";
import { siteCopy } from "../site-copy.js";
import { openDialog, requestDialogClose } from "../dialogs.js";
import { formatDate, formatBytes } from "../format.js";
import { readPage, type UserRow } from "./list-responses.js";
import type { AdminInput } from "./view.js";
import {
  requireElement,
  retentionSettingLabel,
  showActionError,
  stopDaily,
} from "./view.js";

interface ControlsInput extends Pick<
  AdminInput,
  "adminMessage" | "err" | "ok" | "request"
> {
  refreshPage: () => Promise<void>;
}

interface PagedChoices<Item> {
  endpoint: string;
  isItem: (item: unknown) => item is Item;
  initialCursor: string | null | undefined;
  prefix: string;
  select: HTMLSelectElement;
  label: (item: Item, page: readonly Item[]) => string;
  emptyLabel: string;
  include?: (item: Item) => boolean;
  clearOnLoad?: boolean;
  includeInactive?: boolean;
}

interface ManagerWatch<Operation> {
  signal: AbortSignal;
  read: (id: string, signal: AbortSignal) => Promise<Operation | null>;
  target: Element;
  pending: (operation: Operation) => boolean;
  render: (operation: Operation, reconnecting?: boolean) => void;
  finish: (operation: Operation) => Promise<void>;
  reconnectMessage: string;
  maxFailures: number;
}

interface DialogOptions<Result> {
  title: string;
  description?: string | undefined;
  fields: string;
  submitLabel?: string;
  danger?: boolean;
  successMessage?: string;
  onSubmit: (form: FormData, dialog: HTMLDialogElement) => Promise<Result>;
  onError?: (form: HTMLFormElement, error: unknown) => boolean;
  afterSuccess?: ((result: Result) => void) | undefined;
  wide?: boolean;
  reload?: boolean;
}

interface ConfirmOptions<Result> extends Omit<
  DialogOptions<Result>,
  "fields" | "wide"
> {
  summary?: string;
  reason?: boolean;
}

export function createControls({
  adminMessage,
  err,
  ok,
  request,
  refreshPage,
}: ControlsInput) {
  let activeDialog: HTMLDialogElement | null = null;
  const htmlEntities: Readonly<Record<string, string>> = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  };
  function textValue(value: unknown): string {
    // Details and table cells retain the same string conversion for arbitrary values.
    // eslint-disable-next-line @typescript-eslint/no-base-to-string
    return String(value ?? "");
  }
  const esc = (v: unknown) =>
    textValue(v).replace(/[&<>"']/g, (c) => htmlEntities[c] ?? c);
  function tableValue(v: unknown, kind?: "date") {
    if (kind === "date") return `<time>${esc(v)}</time>`;
    const value = textValue(v);
    return /^(?:[a-z]+_[a-f0-9]{32}|[a-f0-9]{64}|[a-f0-9-]{36})$/.test(value)
      ? '<details class="identifier"><summary>' +
          esc(value.slice(0, 10) + "…" + value.slice(-4)) +
          "</summary><code>" +
          esc(value) +
          "</code></details>"
      : esc(value);
  }
  const fmt = (value: string | null | undefined) =>
    formatDate(value, document.documentElement.lang || "en");
  const bytes = formatBytes;
  function section(title: string, body: string) {
    return (
      "<section>" +
      (title ? "<h2>" + esc(title) + "</h2>" : "") +
      body +
      "</section>"
    );
  }
  function nextPage(cursor: string | null | undefined, summary = "") {
    if (!cursor && !summary) return "";
    if (!cursor) return '<div class="pager">' + summary + "</div>";
    const query = new URLSearchParams(location.search);
    query.set("cursor", cursor);
    return (
      '<div class="pager">' +
      summary +
      '<a class="button secondary" href="' +
      esc(location.pathname + "?" + query.toString()) +
      '">' +
      esc(adminMessage("nextPage")) +
      "</a></div>"
    );
  }
  function table<Item extends object>(
    items: readonly Item[],
    cols: ReadonlyArray<
      readonly [string, keyof Item | ((item: Item) => unknown), "date"?]
    >,
    actions: "" | ((item: Item) => string) = "",
    select = false,
  ) {
    if (!items.length)
      return '<p class="empty">' + esc(adminMessage("noData")) + "</p>";
    return (
      '<div class="table-wrap"><table role="table" class="responsive-table"><thead role="rowgroup"><tr role="row">' +
      (select
        ? '<th role="columnheader">' + esc(adminMessage("select")) + "</th>"
        : "") +
      cols
        .map((c) => '<th role="columnheader">' + esc(c[0]) + "</th>")
        .join("") +
      (actions
        ? '<th role="columnheader">' + esc(adminMessage("actions")) + "</th>"
        : "") +
      '</tr></thead><tbody role="rowgroup">' +
      items
        .map((x) => {
          const id = select ? (x as { id: string }).id : "";
          return (
            '<tr role="row">' +
            (select
              ? '<td role="cell" data-label="' +
                esc(adminMessage("select")) +
                '"><label class="check"><input type="checkbox" data-select="' +
                esc(id) +
                '" aria-label="' +
                esc(adminMessage("selectRow", { id })) +
                '"></label></td>'
              : "") +
            cols
              .map(
                (c) =>
                  '<td role="cell" data-label="' +
                  esc(c[0]) +
                  '">' +
                  tableValue(
                    typeof c[1] === "function" ? c[1](x) : x[c[1]],
                    c[2],
                  ) +
                  "</td>",
              )
              .join("") +
            (actions
              ? '<td role="cell" data-label="' +
                esc(adminMessage("actions")) +
                '" class="actions-cell"><div class="actions-group">' +
                actions(x) +
                "</div></td>"
              : "") +
            "</tr>"
          );
        })
        .join("") +
      "</tbody></table></div>"
    );
  }
  function adminAction<Args extends [] | [Event]>(
    fn: (...args: Args) => unknown,
  ) {
    let pending = false;
    return async (...args: Args) => {
      args[0]?.preventDefault();
      if (pending) return;
      pending = true;
      // The page behind an open modal dialog cannot be read or reached.
      const target = args[0]?.target;
      const dialog =
        target && target instanceof Element
          ? target.closest<HTMLDialogElement>("dialog[open]")
          : null;
      const localError = dialog?.querySelector<HTMLElement>(".dialog-error");
      if (localError) localError.textContent = "";
      try {
        await fn(...args);
      } catch (error) {
        showActionError(dialog?.open && localError ? localError : err, error);
      } finally {
        pending = false;
      }
    };
  }
  let trigger: HTMLElement | undefined;
  const delegated = new Map<string, AbortController>();
  function bindAction(selector: string, fn: (button: HTMLElement) => unknown) {
    if (
      !document.querySelector("table[data-daily], #job-actions, #source-meta")
    ) {
      for (const button of document.querySelectorAll<HTMLElement>(selector)) {
        const action = adminAction<[Event]>(() => fn(button));
        button.addEventListener("click", (event) => {
          void action(event);
        });
      }
      return;
    }
    delegated.get(selector)?.abort();
    const controller = new AbortController();
    delegated.set(selector, controller);
    const pending = new WeakSet<HTMLElement>();
    document.addEventListener(
      "click",
      (event) => {
        const button =
          event.target instanceof Element
            ? event.target.closest<HTMLElement>(selector)
            : null;
        if (!button || pending.has(button)) return;
        pending.add(button);
        trigger = button;
        void adminAction<[Event]>(() => fn(button))(event).finally(() => {
          pending.delete(button);
          if (trigger === button) trigger = undefined;
        });
      },
      { signal: controller.signal },
    );
  }
  function bindPagedChoices<Item extends { id: string; status: string }>(
    dialog: HTMLDialogElement,
    {
      endpoint,
      isItem,
      initialCursor,
      prefix,
      select,
      label,
      emptyLabel,
      include,
      clearOnLoad,
      includeInactive,
    }: PagedChoices<Item>,
  ) {
    const search = requireElement<HTMLButtonElement>(
      dialog,
      "[data-" + prefix + "-search]",
    );
    const next = requireElement<HTMLButtonElement>(
      dialog,
      "[data-" + prefix + "-next]",
    );
    const query = requireElement<HTMLInputElement>(
      dialog,
      "[data-" + prefix + "-query]",
    );
    const status = requireElement<HTMLElement>(
      dialog,
      "[data-" + prefix + "-error]",
    );
    const controller = new AbortController();
    dialog.addEventListener("close", () => controller.abort(), { once: true });
    let cursor = initialCursor || null,
      currentQuery = "",
      loading = false;
    next.hidden = next.disabled = !cursor;

    const isOpen = () => dialog.open;
    const load = async (reset: boolean) => {
      if (loading || !isOpen() || dialog.dataset.busy === "true") return;
      loading = true;
      search.disabled = true;
      next.disabled = true;
      status.textContent = "";
      if (clearOnLoad) {
        select.replaceChildren(new Option(adminMessage("selectAnOption"), ""));
        select.dispatchEvent(new Event("change"));
      }
      const selected = select.selectedOptions[0],
        value = select.value;
      const parameters = new URLSearchParams({ pageSize: "50" });
      const requestedQuery = reset ? query.value.trim() : currentQuery;
      if (requestedQuery) parameters.set("query", requestedQuery);
      if (!reset && cursor) parameters.set("cursor", cursor);
      try {
        const page = readPage(
          await request(endpoint + "?" + parameters.toString(), {
            signal: controller.signal,
          }),
          isItem,
          adminMessage("theServerReturnedAnInvalidResponse"),
        );
        if (!isOpen()) return;
        const accounts = page.items.filter(
          (item) =>
            (includeInactive || item.status === "active") &&
            (!include || include(item)),
        );
        const selectedItem = page.items.find((item) => item.id === value);
        const options = accounts.map(
          (item) => new Option(label(item, accounts), item.id),
        );
        if (value && !selectedItem && selected)
          options.push(selected.cloneNode(true) as HTMLOptionElement);
        select.replaceChildren(
          new Option(adminMessage("selectAnOption"), ""),
          ...options,
        );
        select.value =
          selectedItem && !accounts.includes(selectedItem) ? "" : value;
        cursor = page.nextCursor || null;
        currentQuery = requestedQuery;
        if (!accounts.length) status.textContent = emptyLabel;
      } catch (error) {
        if (isOpen())
          status.textContent =
            error instanceof Error ? error.message : String(error);
      } finally {
        loading = false;
        if (isOpen()) {
          search.disabled = false;
          next.hidden = next.disabled = !cursor;
        }
      }
    };
    search.onclick = () => {
      void load(true);
    };
    next.onclick = () => {
      void load(false);
    };
    query.onkeydown = (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        void load(true);
      }
    };
    return () => loading;
  }
  let managerWatch: AbortController | undefined;
  function stopManagerWatch() {
    stopDaily();
    managerWatch?.abort();
    managerWatch = undefined;
  }
  function beginManagerWatch() {
    stopManagerWatch();
    managerWatch = new AbortController();
    return managerWatch.signal;
  }
  function waitForManagerPoll(milliseconds: number, signal: AbortSignal) {
    return new Promise<void>((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, milliseconds);
      signal.addEventListener("abort", done, { once: true });
    });
  }
  async function watchManagerOperation<Operation extends { id: string }>(
    operation: Operation,
    {
      signal,
      read,
      target,
      pending,
      render,
      finish,
      reconnectMessage,
      maxFailures,
    }: ManagerWatch<Operation>,
  ) {
    let failures = 0;
    const watching = () => !signal.aborted && target.isConnected;
    while (watching()) {
      render(operation);
      if (!pending(operation)) {
        await finish(operation);
        return;
      }
      await waitForManagerPoll(1500, signal);
      if (!watching()) return;
      try {
        const next = await read(operation.id, signal);
        if (next?.id !== operation.id)
          throw new Error(adminMessage("theServerReturnedAnInvalidResponse"));
        operation = next;
        failures = 0;
      } catch {
        if (!watching()) return;
        render(operation, true);
        if (++failures >= maxFailures) {
          err.textContent = reconnectMessage;
          return;
        }
        await waitForManagerPoll(1000, signal);
      }
    }
  }
  function jsonBody(value: unknown) {
    return {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(value),
    };
  }
  function closeAdminDialog(dialog = activeDialog) {
    if (!dialog) return;
    clearIssuedCredential(dialog);
    if (activeDialog === dialog) activeDialog = null;
    if (dialog.open) dialog.close();
    else dialog.remove();
  }
  function dialogTitle(title: string) {
    // Break Japanese action titles at the particle, keeping the noun intact.
    if (
      document.documentElement.lang === "ja" &&
      ["accounts", "users", "settings", "keys"].includes(
        document.body.dataset.page ?? "",
      )
    ) {
      if (title === adminMessage("confirmHostDefault")) return esc(title);
      // The full setting name is too long to keep together on a phone.
      if (title.startsWith(adminMessage("oneOffSourceRetention"))) {
        const noun = title.indexOf(adminMessage("inputFiles"));
        if (noun > 0)
          return esc(title.slice(0, noun)) + "<wbr>" + esc(title.slice(noun));
      }
      const subject = title.match(/^.+?[にを](?=.)/u)?.[0];
      const prefix =
        subject ??
        [adminMessage("serviceAccount"), adminMessage("hostDefault")].find(
          (word) => title.startsWith(word),
        );
      if (prefix && title.length > prefix.length)
        return esc(prefix) + "<wbr>" + esc(title.slice(prefix.length));
    }
    return esc(title);
  }
  function openAdminDialog(
    title: string,
    body: string,
    { description = "", wide = false } = {},
  ) {
    closeAdminDialog();
    const d = document.createElement("dialog"),
      heading = "dialog-title-" + crypto.randomUUID(),
      markup =
        '<div class="dialog-heading"><h2 id="' +
        heading +
        '">' +
        dialogTitle(title) +
        ('</h2><button type="button" class="quiet icon dialog-close" data-icon="close" aria-label="' +
          esc(adminMessage("close")) +
          '"></button></div>') +
        (description
          ? '<p class="dialog-description">' + esc(description) + "</p>"
          : "") +
        body;
    d.className = "admin-dialog" + (wide ? " wide" : "");
    d.setAttribute("aria-labelledby", heading);
    // Parse in the dialog's own document so mixed-direction text participates
    // in bidi layout from the first reflow, before showModal moves focus.
    d.innerHTML = markup;
    const credential = Boolean(d.querySelector("[data-issued-credential]"));
    requireElement<HTMLButtonElement>(d, ".dialog-close").onclick = () =>
      credential ? closeAdminDialog(d) : requestDialogClose(d);
    d.addEventListener(
      "close",
      () => {
        if (activeDialog === d) activeDialog = null;
        d.remove();
      },
      { once: true },
    );
    document.body.append(d);
    activeDialog = d;
    const row = trigger?.closest<HTMLElement>("[data-row]")?.dataset.row;
    if (row) d.dataset.row = row;
    const restore = openDialog(d, {
      ...(trigger?.isConnected ? { trigger } : {}),
      locked: credential,
      initial: credential
        ? "#copy-issued"
        : d.querySelector("button[type=submit].danger")
          ? "[data-dialog-cancel]"
          : d.querySelector(".request-info")
            ? ".dialog-close"
            : "[autofocus]",
    });
    return { dialog: d, restore };
  }
  function formDialog<Result>({
    title,
    description = "",
    fields,
    submitLabel = adminMessage("save"),
    danger = false,
    successMessage = "",
    onSubmit,
    onError,
    afterSuccess,
    wide = false,
    reload = true,
  }: DialogOptions<Result>) {
    const formHtml = (content: string) => `<form class="dialog-form">
    <div class="stack dialog-fields">${content}</div>
    <div class="dialog-error" role="alert"></div>
    <div class="dialog-actions">
      <button type="button" class="secondary" data-dialog-cancel>${esc(adminMessage("cancel"))}</button>
      <button type="submit"${danger ? ' class="danger solid"' : ' class="primary"'}>${esc(submitLabel)}</button>
    </div>
  </form>`;
    const { dialog, restore } = openAdminDialog(title, formHtml(fields), {
      description,
      wide,
    });
    for (const cancel of dialog.querySelectorAll<HTMLButtonElement>(
      "[data-dialog-cancel]",
    ))
      cancel.onclick = () => requestDialogClose(dialog);
    dialog.onsubmit = async (event) => {
      event.preventDefault();
      const form = event.target;
      if (
        !(form instanceof HTMLFormElement) ||
        form.closest("details:not([open])")
      )
        return;
      const localError = requireElement<HTMLElement>(form, ".dialog-error");
      if (
        dialog.hasAttribute("data-paused") ||
        dialog.dataset.busy === "true" ||
        dialog.dataset.blocked === "true"
      )
        return;
      localError.textContent = "";
      dialog.dataset.busy = "true";
      const buttons =
        dialog.querySelectorAll<HTMLButtonElement>("button:enabled");
      for (const button of buttons) button.disabled = true;
      try {
        const value = await onSubmit(new FormData(form), dialog);
        if (!dialog.open || activeDialog !== dialog) return;
        closeAdminDialog(dialog);
        if (reload) {
          await refreshPage();
          if (document.activeElement === document.body) restore();
        }
        if (successMessage) ok.textContent = successMessage;
        afterSuccess?.(value);
      } catch (error) {
        dialog.dataset.busy = "false";
        if (dialog.dataset.blocked || onError?.(form, error))
          localError.replaceChildren();
        else showActionError(localError, error);
        for (const button of buttons)
          button.disabled =
            button.type === "submit" &&
            Boolean(
              dialog.dataset.blocked ||
              dialog.dataset.changed ||
              dialog.dataset.stale ||
              button.hasAttribute("data-invalid"),
            );
      }
    };
    return dialog;
  }
  function confirmDialog<Result>({
    title,
    description = "",
    summary = "",
    submitLabel = adminMessage("run"),
    danger = false,
    successMessage = "",
    reason = false,
    onSubmit,
    afterSuccess,
    reload = true,
  }: ConfirmOptions<Result>) {
    return formDialog({
      title,
      description,
      fields:
        '<div class="wide dialog-summary">' +
        summary +
        "</div>" +
        (reason
          ? '<label class="wide">' +
            esc(adminMessage("reasonForThisActionSavedIn")) +
            '<textarea name="reason" required minlength="1" maxlength="500" autofocus></textarea><small>' +
            esc(adminMessage("doNotEnterSecretsOrApi")) +
            "</small></label>"
          : ""),
      submitLabel,
      danger,
      successMessage,
      onSubmit,
      afterSuccess,
      reload,
    });
  }
  const displayLabels: Readonly<Record<string, string>> = {
    user: adminMessage("user"),
    admin: adminMessage("administrator"),
    owner: adminMessage("owner"),
    active: adminMessage("enabled"),
    disabled: adminMessage("disabled"),
    password: adminMessage("password"),
    oidc: "OpenID Connect",
    cloudflare_access: "Cloudflare Access",
    success: adminMessage("succeeded"),
    failure: adminMessage("failed"),
    failed: adminMessage("failed"),
    requested: adminMessage("requested"),
    rejected: adminMessage("rejected"),
    normal: adminMessage("normalOperation"),
    "read-only": adminMessage("readOnly"),
    lockdown: adminMessage("emergencyLockdown"),
    running: adminMessage("running"),
    paused: adminMessage("paused"),
    draining: adminMessage("waitingForRunningJobsToFinish"),
    "cloudflare-access": "Cloudflare Access",
    generic: adminMessage("generalPurposeCli"),
    ci: "CI",
    mcp: "MCP",
    codex: "Codex",
    "claude-code": "Claude Code",
  };
  function displayLabel<T extends string | number | boolean>(v: T): string | T {
    const key = String(v);
    return Object.hasOwn(displayLabels, key) ? (displayLabels[key] ?? v) : v;
  }
  function linkageLabel(user: Pick<UserRow, "credential" | "identities">) {
    return (
      [
        ...new Set([
          ...(user.credential ? ["password"] : []),
          ...(user.identities ?? []).map((x) => x.provider),
        ]),
      ]
        .map(displayLabel)
        .join(", ") || adminMessage("notSet")
    );
  }
  function userDetails(user: UserRow) {
    return {
      display_name: user.display_name,
      email: user.email || adminMessage("emailNotSet"),
      role: user.role,
      status: user.status,
      authentication: linkageLabel(user),
      identities: user.identities ?? [],
      login_name: user.credential?.login_name ?? null,
      last_login_at: user.last_login_at ?? adminMessage("none"),
      id: user.id,
    };
  }
  type DetailValue = string | number | boolean | readonly unknown[];
  // List entries show the fields that identify an item; the JSON section keeps every field.
  function detailListItem(item: unknown) {
    if (!item || typeof item !== "object")
      return esc(displayLabel(textValue(item)));
    const record = item as Record<string, unknown>,
      parts = ["name", "prefix", "provider", "issuer"].flatMap((key) => {
        const part = record[key];
        return typeof part === "string" && part
          ? [
              `<span>${esc(key === "provider" ? displayLabel(part) : part)}</span>`,
            ]
          : [];
      });
    if (typeof record.subject === "string" && record.subject)
      parts.push(
        `<span><span class="muted">${esc(adminMessage("signInSourceId"))}</span> <bdi dir="ltr">${esc(record.subject)}</bdi></span>`,
      );
    if (typeof record.revoked_at === "string" && record.revoked_at)
      parts.push(`<span>${esc(adminMessage("revokedState"))}</span>`);
    return parts.length ? parts.join("") : esc(textValue(record.id) || "—");
  }
  function detailValue(item: DetailValue) {
    if (!Array.isArray(item))
      return esc(displayLabel(item as string | number | boolean));
    return item.length
      ? '<ul class="detail-list attributes">' +
          item
            .map((entry) => "<li>" + detailListItem(entry) + "</li>")
            .join("") +
          "</ul>"
      : esc(adminMessage("none"));
  }
  function details(
    value: unknown,
    title = adminMessage("details"),
    summaryHtml?: string,
    setting?: string,
  ) {
    const audit = retentionAudit(value, adminMessage);
    if (audit && value && typeof value === "object") {
      value = {
        ...value,
        ...("metadata" in value && { metadata: audit.data }),
        ...("metadata_json" in value && {
          metadata_json: JSON.stringify(audit.data),
        }),
      };
    }
    const labels: Readonly<Record<string, string>> = {
        id: adminMessage("identifier"),
        kind: adminMessage("keyType"),
        scopes: adminMessage("keyPermissions"),
        owner: adminMessage("owner"),
        serviceAccount: adminMessage("serviceAccount"),
        display_name: adminMessage("displayName"),
        name: adminMessage("name"),
        email: adminMessage("email"),
        role: adminMessage("role"),
        status: adminMessage("status"),
        authentication: adminMessage("authentication"),
        identities: adminMessage("loginMethods"),
        login_name: adminMessage("loginName"),
        last_login_at: adminMessage("lastSignIn"),
        apiKeys: adminMessage("apiKeys"),
        client_type: adminMessage("type"),
        owner_user_id: adminMessage("ownerId"),
        service_account_id: adminMessage("serviceAccountId"),
        prefix: adminMessage("keyPrefix"),
        sourceRef: adminMessage("inputFileReference"),
        expiresAt: adminMessage("expires"),
        openedAt: adminMessage("started"),
        seenAt: adminMessage("notificationSeen"),
        closedAt: adminMessage("finished"),
        nextBackupAt: adminMessage("nextAutomaticBackup"),
        completed_at: adminMessage("finished"),
        expires_at: adminMessage("expires"),
        created_at: adminMessage("created"),
        last_used_at: adminMessage("lastUsed"),
        revoked_at: adminMessage("revoked"),
        entrypoint: adminMessage("targetFile"),
        actor_type: adminMessage("actor"),
        target_type: adminMessage("target"),
        actor_id: adminMessage("actor") + " ID",
        target_id: adminMessage("target") + " ID",
        action: adminMessage("auditEvent"),
        result: adminMessage("result"),
        reason: adminMessage("reason"),
        oldValue: adminMessage("oldValue"),
        newValue: adminMessage("newValue"),
      },
      hasScopes = value && typeof value === "object" && "scopes" in value,
      hasOwner = value && typeof value === "object" && "owner" in value,
      hasAccount =
        value && typeof value === "object" && "serviceAccount" in value,
      // Preserve identifiers in the full JSON for diagnostics.
      hideId =
        value &&
        typeof value === "object" &&
        ("cause" in value || "apiKeys" in value || "scopes" in value),
      hasIdentities =
        value && typeof value === "object" && "identities" in value,
      hasPassword =
        value &&
        typeof value === "object" &&
        "login_name" in value &&
        typeof value.login_name === "string",
      entries =
        value && typeof value === "object" && !Array.isArray(value)
          ? Object.entries(value as Record<string, unknown>)
              .map(([key, item]): [string, unknown] => {
                if (key === "kind" && hasScopes) {
                  if (item === "render")
                    return [key, adminMessage("renderingKey")];
                  if (item === "admin")
                    return [key, adminMessage("auditAdminKey")];
                }
                if (key === "scopes" && Array.isArray(item)) {
                  const { renderScopes, adminScopes } =
                    keyPermissions(adminMessage);
                  const grants = [...renderScopes, ...adminScopes];
                  return [
                    key,
                    item.map(
                      (scope: unknown) =>
                        grants.find(([id]) => scope === id)?.[1] ?? scope,
                    ),
                  ];
                }
                if (key === "identities" && Array.isArray(item) && hasPassword)
                  return [key, ["password", ...(item as unknown[])]];
                return [key, item];
              })
              .filter((entry): entry is [string, DetailValue] => {
                const [key, item] = entry;
                return (
                  !(key === "owner_user_id" && hasOwner) &&
                  !(key === "service_account_id" && hasAccount) &&
                  !(key === "id" && hideId) &&
                  !(
                    hasIdentities &&
                    (key === "authentication" || key === "id")
                  ) &&
                  Boolean(labels[key] || /[^a-zA-Z0-9_]/.test(key)) &&
                  (typeof item === "string" ||
                    typeof item === "number" ||
                    typeof item === "boolean" ||
                    Array.isArray(item))
                );
              })
          : [],
      record = value as {
        action?: string;
        completion?: { created_at?: unknown };
        metadata_json?: string;
        metadata?: unknown;
      } | null;
    if (
      record &&
      (audit ||
        record.action === "system.config_updated" ||
        record.action === "system.config.reset")
    ) {
      try {
        const metadata: unknown =
          record.metadata ?? JSON.parse(record.metadata_json ?? "{}");
        if (metadata && typeof metadata === "object") {
          const target = entries.find(([key]) => key === "target_type");
          if (setting && target) target[1] = setting;
          if (audit)
            for (const change of audit.transitions) {
              const name =
                retentionSettingLabel(change.name, adminMessage) ?? change.name;
              if (change.before)
                entries.push([
                  `${name} — ${adminMessage("oldValue")}`,
                  change.before,
                ]);
              entries.push([
                `${name} — ${adminMessage("newValue")}`,
                change.after,
              ]);
            }
          for (const key of audit
            ? ["reason"]
            : ["oldValue", "newValue", "reason"]) {
            const item = (metadata as Record<string, unknown>)[key];
            if (typeof item === "number" || typeof item === "string")
              entries.push([key, item]);
          }
        }
      } catch {
        // The original record remains available for older log formats.
      }
    }
    const auditPage = document.body.dataset.page === "audit";
    if (auditPage && typeof record?.completion?.created_at === "string")
      entries.push(["completed_at", record.completion.created_at]);
    const summary = entries.length
        ? '<dl class="details">' +
          entries
            .map(
              ([key, item]) =>
                "<dt>" +
                esc(labels[key] || key) +
                "</dt><dd>" +
                (typeof item === "string" &&
                /(?:_at|At)$/.test(key) &&
                Number.isFinite(Date.parse(item))
                  ? `<time>${esc(formatDate(item, document.documentElement.lang || "en", auditPage && (key === "created_at" || key === "completed_at") ? "log" : "minute"))}</time>`
                  : detailValue(item)) +
                "</dd>",
            )
            .join("") +
          "</dl>"
        : "<p>" + esc(adminMessage("openDetailedDataToSeeEvery")) + "</p>",
      { dialog: d } = openAdminDialog(
        title,
        (summaryHtml ?? summary) +
          ("<details><summary>" +
            esc(adminMessage("detailedDataJson")) +
            '</summary><pre class="dialog-json" tabindex="0" role="region" aria-label="' +
            esc(adminMessage("detailedDataJson")) +
            '"></pre></details><div class="dialog-actions"><button type="button" data-detail-copy>' +
            esc(adminMessage("copyAllFields")) +
            "</button></div>"),
        { wide: true },
      ),
      raw = JSON.stringify(value, null, 2);
    requireElement<HTMLPreElement>(d, "pre").textContent = raw;
    requireElement<HTMLButtonElement>(d, "[data-detail-copy]").onclick = () =>
      void (async () => {
        const status =
          d.querySelector("[role=status]") ?? document.createElement("p");
        status.setAttribute("role", "status");
        d.append(status);
        try {
          await navigator.clipboard.writeText(raw);
          status.textContent = siteCopy()(
            "copied",
            adminMessage("targetIdCopied"),
          );
        } catch {
          status.textContent = adminMessage("copyFailedSelectTheTextIn");
          requireElement<HTMLDetailsElement>(d, "details").open = true;
          const pre = requireElement<HTMLElement>(d, "pre");
          pre.focus();
          document.getSelection()?.selectAllChildren(pre);
        }
      })();
    return d;
  }
  function clearIssuedCredential(dialog: HTMLDialogElement | null) {
    const value = dialog?.querySelector("[data-issued-credential]");
    if (value) value.textContent = "";
  }
  function credentialDialog(
    value: string,
    title = adminMessage("apiKeyIssued"),
  ) {
    const { dialog: d } = openAdminDialog(
      title,
      '<div class="credential key"><code data-issued-credential></code></div><div class="dialog-error" role="alert"></div><div class="dialog-actions"><button type="button" id="copy-issued" class="primary">' +
        esc(adminMessage("copyCredential")) +
        '</button><button type="button" class="secondary" id="dismiss-issued">' +
        esc(adminMessage("close")) +
        "</button></div>",
      { description: adminMessage("thisValueIsShownOnlyOnce"), wide: true },
    );
    const code = requireElement<HTMLElement>(d, "[data-issued-credential]"),
      localError = requireElement<HTMLElement>(d, ".dialog-error");
    code.textContent = value;
    const copied = document.createElement("p");
    copied.setAttribute("role", "status");
    localError.after(copied);
    d.addEventListener("close", () => clearIssuedCredential(d), { once: true });
    requireElement<HTMLButtonElement>(d, "#copy-issued").onclick = async () => {
      if (!code.textContent) return;
      try {
        await navigator.clipboard.writeText(code.textContent);
        if (!d.open) return;
        localError.textContent = "";
        copied.textContent = adminMessage("apiKeyCopiedStoreItSecurely");
      } catch {
        if (!d.open) return;
        copied.textContent = "";
        code.tabIndex = -1;
        code.focus();
        window.getSelection()?.selectAllChildren(code);
        showActionError(localError, adminMessage("copyFailedSelectTheTextIn"));
      }
    };
    requireElement<HTMLButtonElement>(d, "#dismiss-issued").onclick = () =>
      closeAdminDialog(d);
  }

  return {
    bindAction,
    bindPagedChoices,
    confirmDialog,
    details,
    displayLabel,
    esc,
    fmt,
    formDialog,
    jsonBody,
    linkageLabel,
    nextPage,
    openAdminDialog,
    section,
    table,
    userDetails,
    bytes,
    credentialDialog,
    adminAction,
    beginManagerWatch,
    stopManagerWatch,
    watchManagerOperation,
    closeAdminDialog,
  };
}
