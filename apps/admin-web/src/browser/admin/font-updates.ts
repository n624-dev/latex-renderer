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
function targetDetails(
  { adminMessage: t, esc }: AdminView,
  target: FontTarget,
) {
  const revision = (value: number | null) =>
    value === null ? esc(t("none")) : `r${value}`;
  return `<details class="wide" id="font-target-${target.id}"><summary>${esc(t("versionDetails"))}</summary><dl class="kv">
 <dt>${esc(t("version"))}</dt><dd>${revision(target.revision)}</dd>
 <dt>${esc(t("fontActive"))}</dt><dd>${revision(target.activeRevision)}</dd>
 <dt>${esc(t("fontLastGood"))}</dt><dd>${revision(target.lastGoodRevision)}</dd></dl></details>`;
}

function content(view: AdminView, data: FontUpdateView) {
  const { adminMessage: t, esc } = view;
  const label = (key: AdminMessage) => esc(t(key));
  const row = (key: AdminMessage, value: string) =>
    `<dt>${label(key)}</dt><dd>${value}</dd>`;

  const limit = { count: fontUpdateViewLimit };
  const date = (value: string | null) =>
    `<span class="nowrap">${esc(formatDate(value, document.documentElement.lang, "log"))}</span>`;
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
  function retirementDetails(status: FontTarget["retirement"]) {
    // The legacy collection flag is constant. Only the recorded check describes this target.
    const check = status?.lastDeferral;
    if (!check) return "";
    return `<h4 class="after-block">${label("fontCollection")}</h4><dl class="kv">
      ${row("fontLastDeferral", label(fontDeferralLabels[check.reason]))}
      ${row("checkedAt", `<time datetime="${esc(check.checkedAt)}">${esc(formatDate(check.checkedAt, document.documentElement.lang))}</time>`)}
    </dl>`;
  }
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
  return `${data.truncated ? `<p class="small muted">${esc(t("fontRecentTargets", limit))}</p>` : ""}
  ${
    data.targets
      .map((target) => {
        const { id, retirement, history, historyTruncated } = target;
        return `<div class="font-settings"><div><h3>${esc(sourceName(target.provider))}</h3>
    ${targetDetails(view, target)}
    ${retirementDetails(retirement)}
    </div><details class="after-block" id="font-history-${id}"><summary>${label("texHistory")} (${historyTruncated ? esc(t("fontHistoryLimit", limit)) : history.length})</summary>
    <div class="font-history">${
      history
        .map(
          (op) => `<dl class="kv" data-dated>
      ${row("type", label(op.type === "apply" ? "texUpdateManual" : "applyAutomatically"))}
      ${row("status", label(op.status))}
      ${op.role ? row("fontVersionState", label(op.retired ? "fontRetired" : roles[op.role])) : ""}
      ${failureReason(op)}
      ${row("started", date(op.startedAt))}${row("finished", date(op.finishedAt))}
    </dl>`,
        )
        .join("") || label("none")
    }</div></details></div>`;
      })
      .join("") || `<dl class="kv">${row("target", label("none"))}</dl>`
  }`;
}

function updateResult(view: AdminView, item: Family) {
  if (manual(item)) return null;
  const last = item.last;
  if (!last)
    return last === null
      ? escape(view.adminMessage("none"))
      : t("unknownValue");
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
  return `<tr role="row" class="font-failure" id="failure-${item.id}"><td role="cell" colspan="4">${t(reason)}</td></tr>`;
}
function manual(item: Family) {
  return item.source === "manual" || item.automaticReason === "manual";
}
function groupName(item: Family, note = "") {
  if (item.names.length === 1) return variants(item, note);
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
  return `<details><summary aria-label="${label}">${title}</summary>${note}${variants(item)}</details>`;
}
function automatic(item: Family) {
  if (manual(item)) return t("fontNotApplicable");
  if (item.automaticActive === true) return t("fontAutoOn");
  if (item.automaticActive === false) return t("fontAutoOff");
  return t("unknownValue");
}
function updateReason(item: Family, pauseNotice: string) {
  if (manual(item)) return t("fontManual");
  if (item.automaticActive !== false) return "";
  switch (item.automaticReason) {
    case "denied":
      return t("fontNoPermission");
    case "disabled":
      return t("fontUpdatesDisabled");
    case "unavailable":
      return item.source === "fontsource" && pauseNotice
        ? pauseNotice
        : t("fontUpdatesUnavailable");
    default:
      return "";
  }
}
function updateName(item: Family, pauseNotice: string) {
  const reason = updateReason(item, pauseNotice);
  return groupName(item, reason ? `<small>${reason}</small>` : "");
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
      return `<tr role="row" id="${prefix}-${item.id}">${cells}</tr>${prefix === "update" ? failureRow(item) : ""}`;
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
  updates.innerHTML = `<div class="sec-head"><h2>${t("fontAuto")}</h2></div><div data-results></div><details id="font-log"><summary>${escape(view.adminMessage("fontUpdates"))}</summary><div></div></details>`;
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
  function displayResults(data: Families) {
    return updatePanel(
      results,
      fontTable(data.items, "update", [
        [msg("name"), "main", (item) => updateName(item, pauseNotice)],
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
                  ? escape(view.adminMessage("none"))
                  : t("unknownValue"),
        ],
      ]),
    );
  }
  function display(data: Families) {
    if (!current()) return stop();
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
        [
          msg("name"),
          "main",
          (item) =>
            groupName(item) +
            (item.state === "disabled"
              ? `<strong>${t("disabled")}</strong>`
              : ""),
        ],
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
          list.textContent = msg("fontLoadError");
          results.replaceChildren();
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
  watch("");
  // Read account history only inside the log, including links from older releases.
  const body = requireElement<HTMLElement>(log, "div");
  let linked = /^#font-(target|history)-\d+$/.test(location.hash);
  let previous: FontUpdateView | undefined,
    displayed: FontUpdateView | undefined;
  let historyReader: ReturnType<typeof startRefresh> | undefined;
  const unavailable = () => {
    displayed = undefined;
    const note = document.createElement("p");
    note.textContent = view.adminMessage("unavailable");
    body.replaceChildren(note);
  };
  function showHistory() {
    if (!current() || !log.open || !previous || previous === displayed) return;
    const selection = document.getSelection();
    if (
      body.contains(document.activeElement) ||
      (selection &&
        !selection.isCollapsed &&
        selection.containsNode(body, true))
    )
      return false;
    const expanded = [...body.querySelectorAll("details[open]")].map(
      (node) => node.id,
    );
    body.innerHTML = content(view, previous);
    for (const id of expanded)
      body.querySelector("#" + id)?.setAttribute("open", "");
    if (linked) {
      const node = body.querySelector<HTMLDetailsElement>(location.hash);
      if (node) {
        node.open = true;
        node.scrollIntoView();
      }
      linked = false;
    }
    displayed = previous;
  }
  lifetime.signal.addEventListener("abort", () => historyReader?.stop(), {
    once: true,
  });
  log.ontoggle = () => {
    historyReader?.stop();
    displayed = undefined;
    body.replaceChildren();
    if (!log.open || !current()) return;
    body.textContent = msg("loading");
    historyReader = startRefresh({
      mode: "overview",
      onFocus: true,
      headers: { Accept: "application/json", "Accept-Language": appLanguage() },
      sources: [
        {
          url: "/admin/api/v1/system/font-updates",
          read(url, init) {
            const headers = new Headers(init.headers);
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
  };
  if (linked) log.open = true;
  return {
    connection,
    controls,
    setFontsourcePaused,
    refresh: () => reader?.refresh(),
  };
}
