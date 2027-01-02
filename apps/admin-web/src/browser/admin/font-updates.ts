import { fontPhraseHtml } from "../../font-transfer-messages.js";
import {
  startRefresh,
  type RefreshEvent,
} from "@latex-renderer/client-core/browser-refresh";
import {
  fontUpdateViewLimit,
  fontUpdateViewSchema,
  fontDeferralLabels,
  type FontUpdateView,
} from "@latex-renderer/contracts/font-supply";
import type { AdminMessage } from "../../admin-messages.js";
import { mountTransfer } from "../font-transfer.js";
import {
  variants,
  licenseLabel,
  deletionReason,
  disabledFontStatus,
  displayName,
  variantList,
  fontQuestion,
  readFamilies,
  familyUrl,
  sourceName,
  type Family,
  type Families,
} from "../font-families.js";
import { appMessage as msg, appLanguage } from "../app/messages.js";
import { messageHtml as t, escape } from "../app/html.js";
import { updatePanel, invalidateDialog } from "./management-refresh.js";
import { formatBytes, formatDate } from "../format.js";
import { statusBadge } from "../status.js";
import { sameIdentity } from "../session-recovery.js";

import {
  menuButton,
  rowMenu,
  blockDialog,
  requireElement,
  type AdminView,
} from "./view.js";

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

type FontTarget = FontUpdateView["targets"][number];

// The family list deliberately has no target IDs. Never infer an association
// from a provider, display name, date or the position in either page.
export function partitionFontHistory(items: Family[], targets: FontTarget[]) {
  const matched = new Map<string, FontTarget>();
  const other = targets.filter((target) => {
    const id = target.sharedFontId;
    if (
      !id ||
      target.activeRevision === null ||
      targets.filter((t) => t.sharedFontId === id).length !== 1
    )
      return true;
    const candidates = items.filter((item) => item.id === id);
    const family = candidates.length === 1 ? candidates[0] : undefined;
    if (
      !family ||
      family.scope !== "shared" ||
      family.source !== target.provider ||
      manual(family) ||
      family.last === undefined
    )
      return true;
    matched.set(id, target);
    return false;
  });
  return { matched, other };
}

export function targetContent(
  view: Pick<AdminView, "adminMessage" | "esc">,
  target: FontTarget,
  standalone: boolean,
) {
  const { adminMessage: t, esc } = view;
  const label = (key: AdminMessage) => esc(t(key));
  const row = (key: AdminMessage, value: string) =>
    `<dt>${label(key)}</dt><dd>${value}</dd>`;
  const date = (value: string) =>
    `<time class="nowrap" datetime="${esc(value)}">${esc(formatDate(value, appLanguage(), "log"))}</time>`;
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
  const { id, history, historyTruncated } = target;
  // The fixed collection flag is not a check of the host's activity.
  const check = target.retirement?.lastDeferral;
  const columns = ["date", "type", "result", "fontContent"] as const;
  const rows = history
    .map((op) => {
      const notes = [
        op.role && label(op.retired ? "fontRetired" : roles[op.role]),
        op.failure && label(failures[op.failure]),
        op.cancellationReason && label("fontStorageChanged"),
      ]
        .filter(Boolean)
        .join("<br>");
      const stamp = (key: "started" | "finished", value: string) =>
        `<div><span class="muted">${label(key)}</span> ${date(value)}</div>`;
      return `<div role="row">
      <div role="cell">${stamp("started", op.startedAt)}${op.finishedAt ? stamp("finished", op.finishedAt) : ""}</div>
      <div role="cell" data-label="${label("type")}">${label(op.type === "apply" ? "texUpdateManual" : "applyAutomatically")}</div>
      <div role="cell" data-label="${label("result")}">${statusBadge(op.status, t(op.status))}</div>
      <div role="cell">${notes || "—"}</div>
    </div>`;
    })
    .join("");
  const limit =
    historyTruncated && history.length === fontUpdateViewLimit
      ? esc(t("fontHistoryLimit", { count: fontUpdateViewLimit }))
      : history.length;
  return `<div class="font-settings">
    ${standalone ? `<h3>${esc(sourceName(target.provider))}</h3>` : ""}
    ${
      check
        ? `<div class="font-removal"><h4>${label("fontCollection")}</h4><dl class="kv">
      ${row("fontLastDeferral", fontPhraseHtml(t(fontDeferralLabels[check.reason])))}
      ${row("checkedAt", `<time datetime="${esc(check.checkedAt)}">${esc(formatDate(check.checkedAt, appLanguage()))}</time>`)}
    </dl><p>${label("fontRemovalRetry")}</p></div>`
        : ""
    }
    <details id="font-history-${id}"><summary><span>${label("texHistory")} (${limit})</span></summary>
      ${
        rows
          ? `<div class="font-history" role="table" aria-label="${label("texHistory")}">
        <div role="row">${columns.map((key) => `<div role="columnheader">${label(key)}</div>`).join("")}</div>${rows}
      </div>`
          : "—"
      }
    </details></div>`;
}

function updateResult(view: AdminView, item: Family) {
  if (manual(item)) return null;
  const last = item.last;
  if (!last) return last === null ? "—" : t("unknownValue");
  switch (last.status) {
    case "failed":
      return statusBadge("failed", msg("failed"));
    case "succeeded":
      return statusBadge("succeeded", msg("succeeded"));
    case "running":
      return statusBadge("running", view.adminMessage("running"));
    default:
      return t("unknownValue");
  }
}
function failureRow(item: Family) {
  const last = item.last;
  if (manual(item) || last?.status !== "failed") return "";
  const reason =
    last.error === "validation"
      ? "fontCheckFailed"
      : last.error === "preparation"
        ? "fontPrepareFailed"
        : last.error === "interrupted"
          ? "fontStopped"
          : last.error === "cancelled"
            ? "fontCancelledUpdate"
            : "unknownValue";
  // Balanced wrapping can put the Japanese long vowel mark at the start of a line.
  const message =
    reason === "fontCheckFailed" && appLanguage() === "ja"
      ? t(reason)
          .split(/(?<=。)/u)
          .map(
            (sentence) =>
              `<span class="font-sentence">${sentence.replace(t("fontVersion"), '<span class="nowrap">$&</span>')}</span>`,
          )
          .join("")
      : t(reason);
  return `<tr role="row" class="font-failure" id="failure-${item.id}"><td role="cell" colspan="4">${message}</td></tr>`;
}
function manual(item: Family) {
  return item.source === "manual" || item.automaticReason === "manual";
}
function groupName(
  item: Family,
  update?: { reason: string; expandable: boolean },
) {
  const single = item.names.length === 1 ? item.families[0] : undefined;
  const badge = item.state === "disabled" ? disabledFontStatus() : "";
  const heading = (title: string, label: string) => {
    const caption = badge
      ? `<span class="font-disabled"><span>${title}</span>${badge}</span>`
      : title;
    const content = update
      ? update.reason
        ? `<small>${update.reason}</small>`
        : ""
      : single
        ? variantList(single)
        : variants(item);
    if (update && !content && !update.expandable)
      return `<div class="font-name">${caption}</div>`;
    const accessible = label + (badge ? " " + t("disabled") : "");
    return `<details><summary aria-label="${accessible}">${caption}</summary>${content}</details>`;
  };
  if (single)
    return heading(displayName(single, true), escape(displayName(single)));
  const name = item.names[0] ?? "";
  const count = item.names.length - 1;
  const label = t("fontGroup", { name, count });
  // Keep the translated separator inside the unbroken phrase. WebKit drops
  // collapsible spaces at soft line breaks when reading innerText.
  const title = t("fontGroup", { count })
    .split("{name}")
    .map((part) => {
      if (!part) return "";
      const phrase = part.replace(
        /\S(?:.*\S)?/u,
        '<span class="font-count">$&</span>',
      );
      return `<span class="font-group-more">${phrase}</span>`;
    })
    .join(`<span>${escape(name)}</span>`);
  return heading(title, label);
}
function automatic(item: Family) {
  if (manual(item)) return t("fontNotApplicable");
  if (item.automaticActive === true) return t("fontAutoOn");
  if (item.automaticActive === false) return t("fontAutoOff");
  return t("unknownValue");
}
function updateReason(item: Family, pauseNotice: string) {
  if (manual(item)) return "";
  if (item.automaticActive !== false) return "";
  switch (item.automaticReason) {
    case "denied":
      return t("fontNoPermission");
    case "unavailable":
      return item.source === "fontsource" && pauseNotice
        ? pauseNotice
        : t("fontUpdatesUnavailable");
    default:
      return "";
  }
}
function actions(view: AdminView, item: Family) {
  const disable =
    item.state === "ready"
      ? menuButton(
          "disable",
          item.id,
          msg("fontDisable"),
          false,
          `id="disable-${item.id}"`,
        )
      : "";
  const reasonId = "in-use-" + item.id;
  const remove = menuButton(
    "remove",
    item.id,
    msg("shortRemove"),
    true,
    `id="remove-${item.id}"` +
      (item.deleteBlocked ? ` disabled aria-describedby="${reasonId}"` : ""),
  );
  const reason = item.deleteBlocked ? deletionReason(item.id) : "";
  return rowMenu(
    view.adminMessage,
    item.names.join(appLanguage() === "ja" ? "、" : ", "),
    disable + remove + reason,
  );
}
function fontTable(
  items: Family[],
  prefix: "group" | "update",
  columns: [string, string, (item: Family) => string | null][],
  history?: (item: Family) => string,
) {
  if (!items.length) return `<p>${t("fontEmpty")}</p>`;
  const headings = columns
    .map(
      ([name, style]) =>
        `<th scope="col" role="columnheader" class="${style === "act" ? "r" : ""}">${escape(name)}</th>`,
    )
    .join("");
  const rows = items
    .map((item) => {
      const cells = columns
        .map(([name, style, render]) => {
          const value = render(item);
          return `<td role="cell" class="${style}${value === null ? " absent" : ""}" data-label="${escape(name)}">${value ?? "—"}</td>`;
        })
        .join("");
      return `<tr role="row" id="${prefix}-${item.id}">${cells}</tr>${prefix === "update" ? failureRow(item) : ""}${history?.(item) ?? ""}`;
    })
    .join("");
  return `<table role="table" class="list stack font-table"><thead role="rowgroup"><tr role="row">${headings}</tr></thead><tbody role="rowgroup">${rows}</tbody></table>`;
}
export function watchFontUpdates(
  view: AdminView,
  signal: AbortSignal,
  canWrite: () => boolean,
  onActorChange: () => void,
  csrf: () => string,
) {
  const { out, me } = view;
  if (!me.userId || signal.aborted) return;
  const owner = { userId: me.userId, role: me.role };
  const lifetime = new AbortController();
  const section = document.createElement("section");
  section.className = "sec";
  section.id = "font-shared";
  section.innerHTML = `<div class="sec-head"><h2>${t("fontEveryone")}</h2></div><div id="font-intake"></div><div data-fonts>${t("loading")}</div><div class="pager"><button class="btn" hidden>${t("previousPage")}</button><button class="btn" hidden>${t("nextPage")}</button></div>`;
  const updates = document.createElement("section");
  updates.id = "font-updates";
  updates.className = "sec";
  updates.innerHTML = `<div class="sec-head"><h2>${t("fontAuto")}</h2></div><div data-results></div><div data-history-status></div><details id="font-log" hidden><summary><span>${fontPhraseHtml(view.adminMessage("fontOtherUpdates"))}</span></summary><div></div></details>`;
  out.append(section, updates);
  const list = requireElement<HTMLElement>(section, "[data-fonts]"),
    results = requireElement<HTMLElement>(updates, "[data-results]"),
    log = requireElement<HTMLDetailsElement>(updates, "details");
  const back = requireElement<HTMLButtonElement>(section, ".pager button"),
    next = requireElement<HTMLButtonElement>(
      section,
      ".pager button:last-child",
    );
  const history: string[] = [];
  let cursor = "",
    latest: Families | undefined,
    reader: ReturnType<typeof startRefresh> | undefined;
  let activeDialog: HTMLDialogElement | undefined;
  let target: Family | undefined,
    seeking: { id: string; checked: (found: boolean) => void } | undefined;
  const current = () => !lifetime.signal.aborted && sameIdentity(owner, me);
  const writable = () =>
    current() && canWrite() && !out.classList.contains("outdated");
  const intake = mountTransfer(
    requireElement<HTMLElement>(section, "#font-intake"),
    "shared",
    fetch,
    () => (writable() ? csrf() : ""),
    (id) => {
      if (!id) return reader?.refresh();
      seeking = id;
      history.length = 0;
      watch("");
    },
    lifetime.signal,
  );
  function controls() {
    const writableNow = writable() && !!latest;
    intake(writableNow && latest ? latest : { providers: [], local: false });
    for (const button of list.querySelectorAll<HTMLButtonElement>(
      "[data-remove],[data-disable]",
    ))
      button.disabled =
        !writableNow ||
        !latest?.items.some(
          (item) =>
            item.id === (button.dataset.remove ?? button.dataset.disable) &&
            (!button.dataset.disable || item.state === "ready") &&
            (!button.dataset.remove || !item.deleteBlocked),
        );
  }
  function stop() {
    if (lifetime.signal.aborted) return;
    lifetime.abort();
    reader?.stop();
    latest = undefined;
    invalidateDialog(view);
    activeDialog?.close();
    activeDialog?.replaceChildren();
    section.replaceChildren(msg("fontUnavailable"));
    const note = document.createElement("p");
    note.textContent = view.adminMessage("unavailable");
    updates.replaceChildren(note);
  }
  function connection(state: RefreshEvent["state"]) {
    if (state === "signed-out" || state === "forbidden") {
      onActorChange();
      stop();
    } else controls();
  }
  signal.addEventListener("abort", stop, { once: true });
  let pauseNotice = "";
  function setFontsourcePaused(value: boolean) {
    const notice = value ? escape(view.adminMessage("fontsourcePaused")) : "";
    if (notice === pauseNotice) return;
    pauseNotice = notice;
    if (latest) displayResults(latest);
  }
  const body = requireElement<HTMLElement>(log, "div");
  const historyStatus = requireElement<HTMLElement>(
    updates,
    "[data-history-status]",
  );
  historyStatus.className = "small muted";
  let linked = /^#font-(target|history)-\d+$/.test(location.hash)
    ? location.hash.replace("#font-target-", "#font-history-")
    : "";
  let previous: FontUpdateView | undefined,
    displayed: FontUpdateView | undefined;
  let otherIds = "";
  let familyReadFailed = false;
  function showOther(targets: FontTarget[]) {
    const ids = targets.map((target) => target.id).join(",");
    const html = targets
      .map((target) => targetContent(view, target, true))
      .join("");
    if (otherIds !== ids) {
      // A page change can move a target to or from a shared row. Preserve
      // disclosures by target, never by their former position.
      const expanded = [...body.querySelectorAll("details[open]")].map(
        (node) => node.id,
      );
      otherIds = ids;
      body.innerHTML = html;
      for (const id of expanded)
        body.querySelector("#" + id)?.setAttribute("open", "");
    } else updatePanel(body, html);
    log.hidden = !targets.length;
  }
  function displayResults(data: Families) {
    const { matched, other } = partitionFontHistory(
      data.items,
      displayed?.targets ?? [],
    );
    for (const record of results.querySelectorAll(".font-record")) {
      if (!matched.has(record.id.slice("record-".length))) record.remove();
    }
    const applied = updatePanel(
      results,
      fontTable(
        data.items,
        "update",
        [
          [
            msg("name"),
            "main",
            (item) =>
              groupName(item, {
                reason: updateReason(item, pauseNotice),
                expandable: manual(item) || matched.has(item.id),
              }),
          ],
          [msg("fontAuto"), "named font-auto", automatic],
          [
            msg("result"),
            "named font-result-state",
            (item) => updateResult(view, item),
          ],
          [
            msg("fontCheckedAt"),
            "named font-checked",
            (item) =>
              manual(item)
                ? null
                : item.last
                  ? `<time>${escape(formatDate(item.last.at, appLanguage()))}</time>`
                  : item.last === null
                    ? "—"
                    : t("unknownValue"),
          ],
        ],
        (item) => {
          const target = matched.get(item.id);
          if (manual(item))
            return `<tr role="row" class="font-manual"><td role="cell" colspan="4"><small>${t("fontManual")}</small></td></tr>`;
          return target
            ? `<tr role="row" class="font-record" id="record-${item.id}"><td role="cell" colspan="4">${targetContent(view, target, false)}</td></tr>`
            : "";
        },
      ),
    );
    showOther(other);
    if (!applied) return false;
    if (linked && displayed) {
      const node = updates.querySelector<HTMLDetailsElement>(linked);
      if (node) {
        if (log.contains(node)) log.open = true;
        else {
          const row = node.closest(".font-record");
          const name =
            row &&
            results.querySelector<HTMLDetailsElement>(
              "#update-" + row.id.slice("record-".length) + " .main > details",
            );
          if (name) name.open = true;
        }
        node.open = true;
        node.scrollIntoView();
      }
      linked = "";
    }
    return true;
  }
  function display(data: Families) {
    if (!current()) return stop();
    familyReadFailed = false;
    latest = data;
    const pending = target;
    if (
      pending &&
      !data.items.some(
        (item) =>
          item.id === pending.id &&
          item.state === pending.state &&
          item.deleteBlocked === pending.deleteBlocked &&
          item.version === pending.version &&
          item.names.join("\n") === pending.names.join("\n"),
      )
    )
      invalidateDialog(view);
    const known = (value: string | null) =>
      escape(value?.trim() || msg("unknownValue"));
    const applied = updatePanel(
      list,
      fontTable(data.items, "group", [
        [msg("name"), "main", (item) => groupName(item)],
        [
          msg("fontProvider"),
          "named",
          (item) => escape(sourceName(item.source)),
        ],
        [
          msg("fontVersion"),
          "named",
          (item) => `<span class="font-version">${known(item.version)}</span>`,
        ],
        [
          msg("fontLicense"),
          "named",
          (item) => `<span>${escape(licenseLabel(item.licenseName))}</span>`,
        ],
        [
          msg("fontDate"),
          "named",
          (item) =>
            `<time>${escape(formatDate(item.createdAt, appLanguage()))}</time>`,
        ],
        [
          msg("storageSize"),
          "named",
          (item) => `<span class="nowrap">${formatBytes(item.size)}</span>`,
        ],
        [msg("actions"), "act", (item) => actions(view, item)],
      ]),
    );
    const updated = displayResults(data);
    back.hidden = !history.length;
    next.hidden = !data.nextCursor;
    back.disabled = next.disabled = false;
    controls();
    if (
      seeking &&
      data.nextCursor &&
      !data.items.some((f) => f.id === seeking?.id) &&
      !history.includes(data.nextCursor)
    ) {
      const following = data.nextCursor;
      history.push(cursor);
      queueMicrotask(() => watch(following));
    } else if (seeking) {
      seeking.checked(data.items.some((f) => f.id === seeking?.id));
      seeking = undefined;
    }
    return applied && updated;
  }
  function watch(page: string) {
    if (!current()) return;
    reader?.stop();
    if (page !== cursor) {
      list.replaceChildren();
      results.replaceChildren();
    }
    cursor = page;
    latest = undefined;
    controls();
    next.disabled = back.disabled = true;
    let candidate: Families | undefined;
    const verify = () => (candidate ? display(candidate) : true);
    reader = startRefresh({
      mode: "list",
      onFocus: true,
      headers: { Accept: "application/json" },
      sources: [
        {
          url: familyUrl("shared", page),
          change(raw) {
            candidate = readFamilies(raw, "shared");
          },
        },
        {
          url: "/admin/api/v1/me",
          change(value) {
            if (!sameIdentity(owner, value)) {
              onActorChange();
              return stop();
            }
            return verify();
          },
          unchanged: verify,
        },
      ],
      event({ state }) {
        connection(state);
        if (
          (state === "stale" || state === "offline" || state === "conflict") &&
          current()
        ) {
          seeking?.checked(false);
          seeking = undefined;
          latest = undefined;
          controls();
          familyReadFailed = true;
          list.textContent = msg("fontLoadError");
          results.replaceChildren();
          showOther(displayed?.targets ?? []);
          if (activeDialog?.open) invalidateDialog(view);
        }
      },
    });
  }
  back.onclick = () => watch(history.pop() ?? "");
  next.onclick = () => {
    if (latest?.nextCursor) {
      history.push(cursor);
      watch(latest.nextCursor);
    }
  };
  list.onclick = (event) => {
    const button = (event.target as Element).closest<HTMLButtonElement>(
      "[data-remove],[data-disable]",
    );
    if (!button || button.disabled) return;
    const action = button.dataset.remove ? "delete" : "disable";
    const id = button.dataset.remove ?? button.dataset.disable;
    const label = msg(action === "delete" ? "shortRemove" : "fontDisable");
    const item = latest?.items.find((f) => f.id === id);
    if (!item || !writable() || (action === "delete" && item.deleteBlocked))
      return;
    target = item;
    const dialog = view.confirmDialog({
      title: fontQuestion(action),
      summary: `<strong>${escape(item.names.join(appLanguage() === "ja" ? "、" : ", "))}</strong><p>${t(action === "disable" ? "fontDisableNote" : "permanent")}</p>`,
      danger: true,
      submitLabel: label,
      reload: false,
      async onSubmit(_, box) {
        if (
          box.dataset.changed ||
          box.dataset.stale ||
          !writable() ||
          target !== item ||
          !latest?.items.some(
            (f) =>
              f.id === item.id &&
              (action !== "delete" || !f.deleteBlocked) &&
              f.state === item.state &&
              f.version === item.version &&
              f.names.join("\n") === item.names.join("\n"),
          ) ||
          !csrf()
        )
          throw new Error(msg("fontUnavailable"));
        try {
          const reply = await fetch(
            "/app/api/v1/fonts/" +
              item.id +
              (action === "disable" ? "/disable" : ""),
            {
              method: action === "delete" ? "DELETE" : "POST",
              credentials: "same-origin",
              redirect: "error",
              headers: { "X-CSRF-Token": csrf() },
              signal: AbortSignal.any([
                lifetime.signal,
                AbortSignal.timeout(30000),
              ]),
            },
          );
          const value = (await reply.json()) as {
            id?: string;
            action?: string;
            error?: { code?: string };
          };
          if (
            !current() ||
            !reply.ok ||
            value.id !== item.id ||
            value.action !== action
          ) {
            const message =
              reply.status === 403
                ? msg("fontFetchDenied")
                : value.error?.code === "FONT_IN_USE"
                  ? msg("fontPins")
                  : msg("fontUnavailable");
            blockDialog(box, message);
            throw new Error(message);
          }
        } catch (error) {
          if (!box.dataset.blocked) {
            blockDialog(box, msg("fontUnavailable"));
            throw new Error(msg("fontUnavailable"), { cause: error });
          }
          throw error;
        } finally {
          reader?.refresh();
        }
      },
    });
    activeDialog = dialog;
    dialog.addEventListener(
      "close",
      () => {
        if (activeDialog === dialog) {
          target = undefined;
          activeDialog = undefined;
        }
      },
      { once: true },
    );
  };
  function unavailable() {
    displayed = undefined;
    showOther([]);
    results.querySelectorAll(".font-record").forEach((row) => row.remove());
    historyStatus.textContent = view.adminMessage("unavailable");
  }
  function showHistory() {
    if (!current() || !previous || previous === displayed) return;
    const selection = document.getSelection();
    if (
      updates.querySelector(".font-settings:focus-within") ||
      (selection &&
        !selection.isCollapsed &&
        selection.containsNode(updates, true))
    )
      return false;
    displayed = previous;
    historyStatus.textContent =
      displayed.truncated && displayed.targets.length === fontUpdateViewLimit
        ? view.adminMessage("fontRecentTargets", { count: fontUpdateViewLimit })
        : "";
    if (latest) return displayResults(latest);
    if (familyReadFailed) showOther(displayed.targets);
    return true;
  }
  watch("");
  const historyReader = startRefresh({
    mode: "overview",
    onFocus: true,
    headers: { Accept: "application/json", "Accept-Language": appLanguage() },
    sources: [
      {
        url: "/admin/api/v1/system/font-updates",
        read(url, init) {
          const headers = new Headers(init.headers);
          headers.set("X-Font-Family-Links", "1");
          headers.set(
            "X-Expected-Admin-Actor",
            owner.role + ":" + encodeURIComponent(owner.userId),
          );
          return fetch(url, { ...init, headers });
        },
        change(value) {
          previous = readFontUpdates(value, previous);
        },
      },
      {
        url: "/admin/api/v1/me",
        change(value) {
          if (!sameIdentity(owner, value)) {
            onActorChange();
            return stop();
          }
          return showHistory();
        },
        unchanged: showHistory,
      },
    ],
    event({ state }) {
      if (state === "forbidden" || state === "signed-out") connection(state);
      else if (state !== "fresh" && state !== "recovered") unavailable();
    },
  });
  lifetime.signal.addEventListener("abort", () => historyReader.stop(), {
    once: true,
  });
  return {
    connection,
    controls,
    setFontsourcePaused,
    refresh: () => reader?.refresh(),
  };
}
