import {
  startRefresh,
  type RefreshEvent,
} from "@latex-renderer/client-core/browser-refresh";
import {
  confirmedFontPreferences,
  fontPreferencesSchema,
  fontDeferralLabels,
  fontUpdateViewSchema,
  type FontUpdateView,
} from "@latex-renderer/contracts/font-supply";
import type { AdminMessage } from "../../admin-messages.js";
import { formatBytes, formatDate } from "../format.js";
import { sameIdentity } from "../session-recovery.js";
import { record } from "./response-fields.js";
import { blockDialog, requireElement, type AdminView } from "./view.js";

export function readFontUpdates(value: unknown, previous?: FontUpdateView) {
  const next = fontUpdateViewSchema.parse(value);
  const { usedBytes, limitBytes, remainingBytes } = next.capacity;
  if (remainingBytes !== Math.max(0, limitBytes - usedBytes))
    throw new Error("Invalid account quota");
  let upper = Infinity;
  for (const { id, revision } of next.targets) {
    const prior = previous?.targets.find((target) => target.id === id);
    if (id >= upper || (prior && revision < prior.revision))
      throw new Error("Invalid font update snapshot");
    upper = id;
  }
  return next;
}

function content(
  { adminMessage: t, esc }: AdminView,
  data: FontUpdateView,
  writable: boolean,
) {
  const label = (key: AdminMessage) => esc(t(key));
  const flag = (value: boolean) => label(value ? "enabled" : "disabled");
  const row = (key: AdminMessage, value: string) =>
    `<dt>${label(key)}</dt><dd>${value}</dd>`;
  const revision = (value: number | null) =>
    value === null ? label("none") : `r${value}`;
  const { usedBytes, limitBytes, remainingBytes } = data.capacity;
  const recent = `<p class="small muted">${label("fontRecent")}</p>`;
  const date = (value: string | null) =>
    esc(formatDate(value, document.documentElement.lang));
  const roles = {
    active: "fontActive",
    last_good: "fontLastGood",
    retained: "fontRetained",
    staged: "fontStaged",
  } as const;
  const failures = {
    preparation: "fontPreparation",
    validation: "fontValidation",
    interrupted: "fontInterrupted",
    cancelled: "fontCancelled",
  } as const;
  const retirementRows = (
    status: FontUpdateView["targets"][number]["retirement"],
  ) => {
    if (!status) return "";
    const { lastDeferral } = status;
    return (
      row("fontCollection", label("disabled")) +
      (lastDeferral
        ? row(
            "fontLastDeferral",
            label(fontDeferralLabels[lastDeferral.reason]),
          ) + row("fontCheckedAt", esc(lastDeferral.checkedAt))
        : "")
    );
  };
  const failureReason = (
    op: FontUpdateView["targets"][number]["history"][number],
  ) => {
    if (!op.failure) return "";
    const failure = label(failures[op.failure]);
    return row(
      "reason",
      op.cancellationReason
        ? failure + "<br>" + label("fontStorageChanged")
        : failure,
    );
  };
  return `<p>${label("fontUpdatesOff")}</p>
  <dl class="kv">${row("fontCapacity", [usedBytes, limitBytes, remainingBytes].map(formatBytes).join(" / "))}</dl>
  <p class="small muted">${label("fontHolds")}</p>
  ${data.truncated ? `<p class="small muted">${label("target")} (${data.targets.length}+) ${label("fontRecent")}</p>` : ""}
  ${
    data.targets
      .map(
        ({
          id,
          provider,
          revision: version,
          configured,
          activeRevision,
          lastGoodRevision,
          retirement,
          history,
          historyTruncated,
        }) =>
          `<h3>${label("target")} #${id} ${esc(provider)} r${version}</h3>
    <dl class="kv">${row("fontActive", revision(activeRevision))}${row("fontLastGood", revision(lastGoodRevision))}${retirementRows(retirement)}</dl>
    <h4>${label("fontSaved")}</h4>
    <dl class="kv">${row("status", flag(configured.enabled))}${row("fontWeekly", flag(configured.normalUpdates))}${row("securityTexUpdates", flag(configured.securityUpdates))}${row("fontPinned", flag(configured.pinned))}</dl>
    <button type="button" class="btn quiet" data-font-edit="${id}" aria-label="${esc(t("editSetting", { setting: t("target") + " #" + String(id) }))}"${writable ? "" : " disabled"}>${label("edit")}</button>
    <details class="after-block" id="font-history-${id}"><summary>${label("texHistory")} (${history.length}${historyTruncated ? "+" : ""})</summary>
    ${historyTruncated ? recent : ""}
    ${
      history
        .map(
          (op) => `<dl class="kv">
      ${row("type", label(op.type === "apply" ? "texUpdateManual" : "applyAutomatically"))}
      ${row("status", label(op.status))}
      ${op.role ? row("role", label(op.retired ? "fontRetired" : roles[op.role])) : ""}
      ${failureReason(op)}
      ${row("started", date(op.startedAt))}${row("finished", date(op.finishedAt))}
    </dl>`,
        )
        .join("") || label("none")
    }</details>`,
      )
      .join("") || `<dl class="kv">${row("target", label("none"))}</dl>`
  }`;
}

// Keep a failed account read independent of system controls and their dialogs.
export function watchFontUpdates(
  view: AdminView,
  signal: AbortSignal,
  canWrite: () => boolean,
) {
  const { out, me, adminMessage: t, esc } = view;
  if (!me.userId || signal.aborted) return;
  const owner = { role: me.role, userId: me.userId };
  const expected = `${owner.role}:${encodeURIComponent(owner.userId)}`;
  const section = document.createElement("section");
  section.className = "sec";
  section.id = "font-updates";
  section.innerHTML = `<div class="sec-head"><h2>${esc(t("fontUpdates"))}</h2><div class="actions"><a href="/admin/notifications/">${esc(t("notifications"))}</a></div></div>`;
  const body = document.createElement("div");
  body.textContent = t("loading");
  const notice = document.createElement("p");
  notice.setAttribute("role", "status");
  notice.hidden = true;
  notice.tabIndex = -1;
  section.append(notice, body);
  requireElement(out, "#operate").after(section);
  let latest: FontUpdateView | undefined;
  let displayed: FontUpdateView | undefined;
  type Target = FontUpdateView["targets"][number];
  let editor: { dialog: HTMLDialogElement; target: Target } | undefined;
  let openHistory: string[] = [];
  let saving = false;
  let stopped = false;
  const isStopped = () => stopped;
  let result:
    | {
        id: number;
        message: "fontStored" | "fontConflict" | "fontUnconfirmed";
        saved?: ReturnType<typeof confirmedFontPreferences>;
      }
    | undefined;

  function current(target: Target) {
    const row = latest?.targets.find((item) => item.id === target.id);
    return (
      row?.revision === target.revision &&
      row.provider === target.provider &&
      JSON.stringify(row.configured) === JSON.stringify(target.configured)
    );
  }
  function showNotice(message: AdminMessage) {
    notice.textContent = t(message);
    notice.hidden = false;
  }
  function display() {
    if (!sameIdentity(owner, me)) return stop();
    if (!latest || saving) return;
    if (editor?.dialog.open) {
      if (!current(editor.target))
        blockDialog(editor.dialog, t("fontConflict"));
      return false;
    }
    if (latest === displayed) return;
    const saved = result?.saved;
    const row = latest.targets.find((item) => item.id === result?.id);
    if (
      saved &&
      row &&
      (row.revision < saved.revision ||
        (row.revision === saved.revision &&
          JSON.stringify(row.configured) !== JSON.stringify(saved.configured)))
    )
      throw new Error("Inconsistent font preference read");
    const selection = document.getSelection();
    if (
      body.contains(document.activeElement) ||
      (selection &&
        !selection.isCollapsed &&
        selection.containsNode(body, true))
    )
      return false;
    if (displayed) rememberHistory();
    body.innerHTML = content(view, latest, canWrite());
    if (result) {
      showNotice(result.saved && !row ? "fontUnconfirmed" : result.message);
      result = undefined;
    }
    for (const target of latest.targets) {
      const button = requireElement<HTMLButtonElement>(
        body,
        `[data-font-edit="${target.id}"]`,
      );
      button.onclick = () => edit(target);
    }
    for (const id of openHistory)
      body.querySelector("#" + id)?.setAttribute("open", "");
    displayed = latest;
    return true;
  }
  function rememberHistory() {
    openHistory = [...body.querySelectorAll("details[open]")].map(
      (node) => node.id,
    );
  }
  function edit(target: Target) {
    if (!sameIdentity(owner, me)) return stop();
    if (
      stopped ||
      saving ||
      editor?.dialog.open ||
      !canWrite() ||
      !displayed?.targets.includes(target)
    )
      return;
    if (!current(target)) {
      showNotice("fontConflict");
      notice.focus();
      reader.refresh();
      return;
    }
    notice.hidden = true;
    const { id, provider, revision, configured } = target;
    const check = (
      key: "enabled" | "normalUpdates" | "securityUpdates",
      label: AdminMessage,
    ) =>
      `<label class="wide check"><input type="checkbox" name="${key}"${configured[key] ? " checked" : ""}${key === "enabled" ? " autofocus" : ""}><span>${esc(t(label))}</span></label>`;
    const dialog = view.formDialog({
      afterSuccess() {
        // Keep focus on a stable node while the old target list is replaced.
        if (!stopped && result) notice.focus();
      },
      title: t("fontPreferences"),
      description: `${t("target")} #${id} ${provider} r${revision}`,
      fields: `<p class="wide">${esc(t("fontUpdatesOff"))}</p>
        ${check("enabled", "fontEnableTarget")}
        ${check("normalUpdates", "fontWeekly")}
        ${check("securityUpdates", "securityTexUpdates")}
        <dl class="kv wide"><dt>${esc(t("fontPinned"))}</dt><dd>${esc(t(configured.pinned ? "enabled" : "disabled"))}</dd></dl>
        <label class="wide">${esc(t("reasonForThisActionSavedIn"))}<input name="reason" title="${esc(t("fontReason"))}" required maxlength="500" pattern=".*\\S.*" autocomplete="off"><small>${esc(t("doNotEnterSecretsOrApi"))}</small></label>`,
      reload: false,
      async onSubmit(form, active) {
        if (!sameIdentity(owner, me)) return stop();
        if (
          stopped ||
          saving ||
          !active.open ||
          active !== editor?.dialog ||
          !canWrite() ||
          !current(target) ||
          active.dataset.changed ||
          active.dataset.stale
        ) {
          blockDialog(active, t("fontConflict"));
          throw new Error(t("fontConflict"));
        }
        const input = fontPreferencesSchema.safeParse({
          id,
          expectedRevision: revision,
          enabled: form.has("enabled"),
          normalUpdates: form.has("normalUpdates"),
          securityUpdates: form.has("securityUpdates"),
          reason: form.get("reason"),
        });
        if (!input.success) throw new Error(t("fontReason"));
        saving = true;
        for (const field of active.querySelectorAll("input"))
          field.disabled = true;
        const payload = view.jsonBody(input.data);
        try {
          const value = await view.request("/system/font-updates", {
            method: "PATCH",
            ...payload,
            headers: { ...payload.headers, "X-Expected-Admin-Actor": expected },
            signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
            redirect: "error",
            expectedStatus: 200,
          });
          if (isStopped()) return;
          const saved = confirmedFontPreferences(value, input.data);
          result =
            saved && saved.configured.pinned === configured.pinned
              ? { id, message: "fontStored", saved }
              : { id, message: "fontUnconfirmed" };
        } catch (error) {
          if (record(error) && (error.status === 401 || error.status === 403))
            return stop();
          const conflict =
            record(error) &&
            error.status === 409 &&
            error.code === "FONT_PREFERENCES_CONFLICT";
          result = {
            id,
            message: conflict ? "fontConflict" : "fontUnconfirmed",
          };
        } finally {
          saving = false;
          if (!isStopped() && sameIdentity(owner, me)) {
            // Discard pre-write reads and validators, even if the reply was lost.
            reader.stop();
            rememberHistory();
            displayed = undefined;
            body.replaceChildren();
            showNotice("loading");
            editor = undefined;
            reader = watch();
          } else stop();
        }
      },
    });
    dialog.dataset.fontEditor = "";
    editor = { dialog, target };
    dialog.addEventListener(
      "close",
      () => {
        if (editor?.dialog !== dialog) return;
        editor = undefined;
        if (!saving && !current(target)) {
          showNotice("fontConflict");
          notice.focus();
        }
        if (!saving) reader.refresh();
      },
      { once: true },
    );
  }
  function clear() {
    openHistory = [];
    if (editor) {
      editor.dialog.close();
      editor.dialog.replaceChildren();
    }
    editor = undefined;
    notice.hidden = true;
    notice.textContent = "";
    displayed = undefined;
    body.textContent = t("unavailable");
  }
  function stop() {
    stopped = true;
    result = undefined;
    reader.stop();
    latest = undefined;
    clear();
  }
  function connection(state: RefreshEvent["state"]) {
    if (state === "signed-out" || state === "forbidden") stop();
  }
  function watch() {
    return startRefresh({
      mode: "overview",
      onFocus: true,
      headers: {
        Accept: "application/json",
        "Accept-Language": document.documentElement.lang || "en",
      },
      sources: [
        {
          url: "/admin/api/v1/system/font-updates",
          read(url, init) {
            const headers = new Headers(init.headers);
            headers.set("X-Expected-Admin-Actor", expected);
            return fetch(url, { ...init, headers });
          },
          change(value) {
            latest = readFontUpdates(value, latest);
          },
        },
        {
          // Also catch a session switch after the bound read, including a 304.
          url: "/admin/api/v1/me",
          change(identity) {
            if (!sameIdentity(owner, identity)) return stop();
            return display();
          },
          unchanged: display,
        },
      ],
      event({ state }) {
        connection(state);
        if (state !== "fresh" && state !== "recovered") clear();
      },
    });
  }
  let reader = watch();
  signal.addEventListener("abort", stop, { once: true });
  return connection;
}
