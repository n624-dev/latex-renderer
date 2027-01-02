import { fontPhraseHtml } from "../../font-transfer-messages.js";
import type { FontShareTerms } from "@latex-renderer/contracts/font-supply";
import { required } from "../admin/view.js";
import { positionMenu } from "../menus.js";
import { formatBytes } from "../format.js";
import {
  type FontDetail,
  type FontItem,
  type FontPage,
  engineNames,
  fontPageUrl,
  fontsPath,
} from "../font-choice.js";
import { csrfToken, json, type Fetcher } from "./api.js";
import { errorNodes } from "./errors.js";
import { escape, messageHtml as t } from "./html.js";
import { appMessage as msg } from "./messages.js";
import {
  busy,
  date,
  invalidate,
  menu,
  projectDialog,
  rows,
  table,
  watchProjects,
} from "./project-view.js";

import {
  shareFile,
  deletionReason,
  disabledFontStatus,
  fontQuestion,
  displayName,
  variantLabel,
  licenseLabel,
  familyNames,
  familyNamesHtml,
  embeddingTerms,
  type Group,
  familyUrl,
  readFamilies,
  sourceName,
  type Family,
} from "../font-families.js";
import { mountTransfer } from "../font-transfer.js";
type Entry = Family | FontItem;
function groups(item: Entry): Group["families"] {
  if ("families" in item) return item.families;
  const counts = new Map<string, number>();
  for (const { family } of item.faces ?? [])
    counts.set(family, (counts.get(family) ?? 0) + 1);
  if (!counts.size) counts.set(item.family, 1);
  return Array.from(counts, ([name, count]) => ({ name, count, variants: [] }));
}
const names = (item: Entry) =>
  familyNames({ families: groups(item) }).join("\n");
const titles = (item: Entry) => familyNamesHtml({ families: groups(item) });
const known = (value: string | null) =>
  escape(value?.trim() || msg("unknownValue"));
const actions = {
  disable: "fontDisable",
  share: "fontShare",
  delete: "shortRemove",
} as const;
function rowHtml(item: Entry, admin: boolean) {
  const ready = item.state === "ready",
    own = item.scope === "private";
  const blocked = "families" in item && item.deleteBlocked === "in-use";
  const button = (action: keyof typeof actions) =>
    `<button class="item${action === "delete" ? " danger" : ""}" data-action="${action}" ${action === "delete" && blocked ? `disabled aria-describedby="in-use-${escape(item.id)}"` : ""}>${t(actions[action])}</button>`;
  const title = titles(item)
    .map((name) => `<span>${name}</span>`)
    .join("");
  const link = `<button class="btn quiet" data-action="detail" aria-label="${escape(names(item))} (${known(item.version)})">${title}</button>`;
  const controls = own
    ? menu(
        msg("actions") + ": " + names(item),
        (admin && ready ? button("share") : "") +
          (ready ? button("disable") : "") +
          button("delete") +
          (blocked ? deletionReason(item.id) : ""),
      )
    : "";
  return `<td class="main">${ready ? link : `<span class="font-disabled">${link}${disabledFontStatus()}</span>`}</td><td class="named" data-label="${t("fontProvider")}">${escape(sourceName(item.source ?? ""))}</td><td class="named" data-label="${t("fontVersion")}">${known(item.version)}</td><td class="named" data-label="${t("fontLicense")}">${escape(licenseLabel(item.licenseName))}</td><td class="sub named" data-label="${t("engine")}">${escape(engineNames(item, msg))}</td><td class="act">${controls}</td>`;
}
function details(font: FontDetail, item: Entry, heading: HTMLElement) {
  const reason =
    "families" in item && item.deleteBlocked === "in-use"
      ? `<p>${t("fontInUse")}</p>`
      : "";
  const families = [...groups(item)];
  // A detail response describes one file. Keep variants from the other
  // files in the group, and any faces absent from the list snapshot.
  for (const face of font.faces)
    if (!families.some((f) => f.name === face.family))
      families.push({
        name: face.family,
        count: font.faces.filter((f) => f.family === face.family).length,
        variants: [],
      });
  const titleId = (index: number) =>
    index ? heading.id + "-" + String(index) : heading.id;
  const ids = families.map((_, i) => titleId(i));
  if (families[0]) {
    heading.setAttribute("aria-label", displayName(families[0]));
    heading.innerHTML = displayName(families[0], true);
  }
  for (const parent of [
    heading.closest("dialog"),
    heading.closest("[role=region]"),
  ])
    parent?.setAttribute("aria-labelledby", ids.join(" "));
  function styleInfo(label: string, face?: FontDetail["faces"][number]) {
    if (!face) return `<div>${label}</div>`;
    const version =
      face.version && face.version !== item.version
        ? `<p>${t("fontVersion")} ${escape(face.version)}</p>`
        : "";
    const license =
      face.licenseName && face.licenseName !== item.licenseName
        ? `<p>${t("fontLicense")} ${escape(licenseLabel(face.licenseName))}</p>`
        : "";
    const body =
      face.licenseText?.trim() && face.licenseText !== font.licenseText
        ? `<details><summary>${t("fontText")}</summary><pre tabindex="0">${escape(face.licenseText)}</pre></details>`
        : "";
    return `<div>${label}${version}${embeddingTerms(face.fsType)}${license}${body}</div>`;
  }
  const faces = families
    .map((family, i) => {
      const remaining = font.faces.filter(
        (face) => face.family === family.name,
      );
      const styles = family.variants.map((v) => {
        const match = remaining.findIndex(
          (face) =>
            face.style === v.style &&
            (!face.weight || face.weight === v.weight) &&
            (!face.slant || face.slant === v.slant),
        );
        return styleInfo(
          variantLabel(v),
          match >= 0 ? remaining.splice(match, 1)[0] : undefined,
        );
      });
      for (const face of remaining) {
        const label = face.weight
          ? variantLabel({
              style: face.style,
              weight: face.weight,
              slant: face.slant ?? "upright",
            })
          : escape(face.style);
        styles.push(styleInfo(label, face));
      }
      return `<li>${i ? `<h3 id="${escape(titleId(i))}" aria-label="${escape(displayName(family))}">${displayName(family, true)}</h3>` : ""}${styles.join("")}</li>`;
    })
    .join("");
  const postScriptNames = font.faces
    .map((face) => face.postScriptName)
    .filter(Boolean)
    .join("\n");
  heading.insertAdjacentHTML(
    "afterend",
    `<ul class="font-faces">${faces}</ul>`,
  );
  return `${reason}<dl class="kv"><dt>${t("file")}</dt><dd>${escape(font.filename)}</dd>
  <dt>${t("fontVersion")}</dt><dd>${known(item.version)}</dd>
  <dt>${t("storageSize")}</dt><dd>${formatBytes(item.size)}</dd>
  <dt>${t("fontDate")}</dt><dd><time>${escape(date(font.createdAt))}</time></dd>
  <dt>${t("engine")}</dt><dd>${escape(engineNames(font, msg))}</dd>
  <dt>${t("fontLicense")}</dt><dd>${escape(licenseLabel(item.licenseName))}</dd></dl>
  ${font.licenseText && font.licenseText.trim() ? `<div><h3>${t("fontText")}</h3><pre tabindex="0">${escape(font.licenseText)}</pre></div>` : ""}
  ${postScriptNames ? `<details><summary>${t("fontPostScript")}</summary><pre tabindex="0">${escape(postScriptNames)}</pre></details>` : ""}`;
}
function loadShareTerms(
  dialog: HTMLDialogElement,
  item: Entry,
  fetcher: Fetcher,
  url: string,
) {
  const submit = required(
    dialog.querySelector<HTMLButtonElement>("[type=submit]"),
    "submit",
  );
  const info = required(
    dialog.querySelector<HTMLElement>("[role=status]"),
    "terms",
  );
  submit.disabled = true;
  void json(fetcher, url)
    .then((value) => {
      if (!dialog.open || dialog.dataset.changed || submit.dataset.access)
        return;
      const font = value as FontDetail & { shareTerms?: FontShareTerms[] };
      if (
        font.id !== item.id ||
        font.scope !== "private" ||
        font.state !== "ready" ||
        ("families" in item
          ? font.shareTerms?.length !== item.fileCount ||
            !item.names.every((name) =>
              font.shareTerms?.some((file) =>
                file.faces.some((face) => face.family === name),
              ),
            )
          : font.filename !== item.filename || font.version !== item.version) ||
        !font.shareTerms?.some((file) => file.filename === font.filename) ||
        font.shareTerms.some(
          (file) =>
            !file.filename ||
            !file.faces.length ||
            file.faces.some((face) => !Number.isInteger(face.fsType)),
        )
      ) {
        invalidate(dialog, msg("fontUnavailable"));
        info.replaceChildren();
        return;
      }
      info.innerHTML =
        font.shareTerms.map(shareFile).join("") +
        `<label class="check"><input required type="checkbox"><span>${t("fontRights")}</span></label>`;
      info.removeAttribute("role");
      submit.disabled = false;
    })
    .catch((error: unknown) => info.replaceChildren(...errorNodes(error)));
}
export function installFonts(fetcher: Fetcher, admin: boolean) {
  const container = required(
    document.querySelector<HTMLElement>("#app-fonts"),
    "fonts",
  );
  const personal = document.createElement("section"),
    shared = document.createElement("section");
  container.replaceChildren(personal, shared);
  const usage = required(
    document.querySelector<HTMLElement>("#font-usage"),
    "usage",
  );
  const lifetime = new AbortController();
  window.addEventListener(
    "pagehide",
    (event) => {
      if (!event.persisted) lifetime.abort();
    },
    { once: true },
  );
  const controllers = new Map<HTMLElement, ReturnType<typeof watchProjects>>();
  const refresh = () => {
    for (const c of controllers.values()) c.refresh();
  };
  const update = mountTransfer(
    required(document.querySelector<HTMLElement>("#font-intake"), "intake"),
    "private",
    fetcher,
    () => csrfToken,
    (receipt) => {
      refresh();
      if (receipt) void locate(receipt.id, receipt.checked);
    },
    lifetime.signal,
  );
  const focus = () => {
    container.tabIndex = -1;
    container.focus();
  };
  async function locate(id: string, checked: (found: boolean) => void) {
    let cursor = "";
    const history: string[] = [];
    try {
      for (;;) {
        const result = readFamilies(
          await json(fetcher, familyUrl("private", cursor), {
            headers: { "X-Background-Refresh": "1" },
          }),
          "private",
        );
        if (result.items.some((item) => item.id === id)) {
          show(personal, false, cursor, history);
          return checked(true);
        }
        if (!result.nextCursor || history.includes(result.nextCursor))
          return checked(false);
        history.push(cursor);
        cursor = result.nextCursor;
      }
    } catch {
      checked(false);
      refresh();
    }
  }
  function show(
    root: HTMLElement,
    isShared: boolean,
    initial = "",
    previous: string[] = [],
  ) {
    let dialog: HTMLDialogElement | undefined;
    let pending: Entry | undefined;
    function changed() {
      pending = undefined;
      document
        .querySelector("#app-status")
        ?.replaceChildren(msg("projectSaved"));
      refresh();
    }
    function page(cursor: string, moveFocus = false) {
      let capabilities: ReturnType<typeof readFamilies> | undefined;
      controllers.get(root)?.stop();
      if (!isShared && moveFocus) update({ providers: [], local: false });
      const view = document.createElement("div");
      view.innerHTML =
        `<h2>${t(isShared ? "fontEveryone" : "fontMine")}</h2>` +
        (!admin && !isShared
          ? `<p id="font-weekly-owners" class="small muted">${fontPhraseHtml(msg("fontPersonalUpdates"))}</p>`
          : "") +
        table(
          "stack",
          [
            t("name"),
            t("fontProvider"),
            t("fontVersion"),
            t("fontLicense"),
            t("engine"),
            `<span class="sr">${t("actions")}</span>`,
          ],
          isShared ? "shared-list" : "font-list",
        ) +
        `<p hidden>${t("fontEmpty")}</p><div class="pager"><button class="btn">${t("previousPage")}</button><button class="btn">${t("nextPage")}</button></div>`;
      const body = required(view.querySelector("tbody"), "tbody"),
        empty = required(
          view.querySelector<HTMLParagraphElement>("p[hidden]"),
          "p",
        ),
        back = required(
          view.querySelector<HTMLButtonElement>(".pager button"),
          "back",
        ),
        next = required(
          view.querySelector<HTMLButtonElement>(".pager button:last-child"),
          "next",
        );
      back.hidden = !previous.length;
      function turn(target: string) {
        back.disabled = next.disabled = true;
        page(target, true);
      }
      back.onclick = () => turn(previous.pop() ?? "");
      const entries = rows<Entry>(
        body,
        (item) => rowHtml(item, admin),
        (row, item, previous) => {
          // Preserve the menu trigger, including while a confirmation is open.
          if (
            "families" in item &&
            "families" in previous &&
            item.deleteBlocked !== previous.deleteBlocked
          ) {
            const { deleteBlocked, ...rest } = item;
            const { deleteBlocked: oldBlock, ...oldRest } = previous;
            const onlyBlockChanged =
              JSON.stringify(rest) === JSON.stringify(oldRest);
            const remove = row.querySelector<HTMLButtonElement>(
              "[data-action=delete]",
            );
            if (remove && (deleteBlocked || onlyBlockChanged)) {
              const menu =
                remove.closest<HTMLDetailsElement>("details.menu[open]");
              if (deleteBlocked && !remove.disabled) {
                if (document.activeElement === remove)
                  menu?.querySelector("summary")?.focus();
                remove.disabled = true;
                remove.setAttribute("aria-describedby", "in-use-" + item.id);
                remove.insertAdjacentHTML("afterend", deletionReason(item.id));
              } else if (oldBlock && !deleteBlocked) {
                remove.disabled = false;
                remove.removeAttribute("aria-describedby");
                row.querySelector(".menu .reason")?.remove();
              }
              if (menu) positionMenu(menu);
              if (onlyBlockChanged) return true;
            }
          }
          if (
            busy(row) &&
            !row.querySelector("details:not([open]) > summary:focus")
          )
            return false;
          const refocus = !!row.querySelector("summary:focus");
          row.innerHTML = rowHtml(item, admin);
          for (const cell of row.cells) cell.setAttribute("role", "cell");
          if (refocus) row.querySelector("summary")?.focus();
          return true;
        },
      );
      body.onclick = (event) => {
        const button = (event.target as Element).closest<HTMLButtonElement>(
          "button[data-action]",
        );
        const item = entries.current.get(
          button?.closest("tr")?.dataset.id ?? "",
        );
        if (!button || button.disabled || !item) return;
        const action = button.dataset.action,
          url = fontsPath + "/" + encodeURIComponent(item.id);
        pending = undefined;
        if (action === "detail") {
          const view = projectDialog(
            names(item),
            `<div role="status">${t("loading")}</div>`,
          );
          view.classList.add("font-detail");
          required(view.querySelector("button"), "close").textContent =
            msg("fontClose");
          const info = required(
            view.querySelector<HTMLElement>("[role=status]"),
            "info",
          );
          info.className = "stack";
          // Scroll the heading and details together, leaving the close button in the form footer.
          const heading = required(view.querySelector("h2"), "heading");
          heading.innerHTML = titles(item).join("\n");
          const scrollArea = document.createElement("div");
          scrollArea.className = "font-detail-body stack";
          scrollArea.tabIndex = 0;
          scrollArea.setAttribute("role", "region");
          scrollArea.setAttribute("aria-labelledby", heading.id);
          heading.before(scrollArea);
          const headingGroup = document.createElement("div");
          headingGroup.className = "dialog-heading";
          headingGroup.append(heading);
          scrollArea.append(headingGroup, info);
          void json(fetcher, url)
            .then((value) => {
              if ((value as FontDetail).id !== item.id)
                throw new Error(msg("fontUnavailable"));
              info.removeAttribute("role");
              info.innerHTML = details(value as FontDetail, item, heading);
            })
            .catch((error: unknown) =>
              info.replaceChildren(...errorNodes(error)),
            );
          return;
        }
        if (action !== "delete" && action !== "share" && action !== "disable")
          return;
        if (item.scope !== "private" || (action === "share" && !admin)) return;
        if (action === "delete" && "families" in item && item.deleteBlocked)
          return;
        pending = item;
        const label = msg(actions[action]);
        dialog = projectDialog(
          fontQuestion(action),
          `${action === "share" ? "" : `<p><strong>${titles(item).join("<br>")}</strong></p>`}<dl class="kv"><dt>${t("fontVersion")}</dt><dd>${known(item.version)}</dd></dl>${action === "share" ? `<p>${t("fontShareAccess")}</p><div class="stack" role="status">${t("loading")}</div>` : `<p>${t(action === "disable" ? "fontDisableNote" : "permanent")}</p>`}`,
          label,
          async () => {
            try {
              const reply = await json(
                fetcher,
                url + (action === "delete" ? "" : "/" + action),
                {
                  method: action === "delete" ? "DELETE" : "POST",
                },
              );
              const receipt = reply as { id?: string; action?: string };
              if (receipt.id !== item.id || receipt.action !== action)
                throw new Error(msg("fontUnavailable"));
              changed();
            } catch (error) {
              refresh();
              throw error;
            }
          },
          { danger: action !== "share" },
        );
        if (action === "share") loadShareTerms(dialog, item, fetcher, url);
      };
      controllers.set(
        root,
        watchProjects(
          root,
          [
            {
              url: isShared
                ? fontPageUrl(cursor)
                : familyUrl("private", cursor),
              ...(isShared
                ? {}
                : {
                    failed() {
                      update({ providers: [], local: false });
                      if (dialog?.open)
                        invalidate(dialog, msg("fontUnavailable"));
                    },
                  }),
              unchanged() {
                if (capabilities) update(capabilities);
              },
              change(raw) {
                const data = isShared
                  ? (raw as FontPage)
                  : readFamilies(raw, "private");
                if (!isShared && "local" in data) {
                  capabilities = data;
                  update(data);
                }
                const nextCursor = data.nextCursor;
                const items: Entry[] = data.items.filter(
                  (item) => item.scope === (isShared ? "shared" : "private"),
                );
                root.hidden =
                  isShared && !items.length && !nextCursor && !previous.length;

                if (!view.isConnected) {
                  root.replaceChildren(view);
                  if (moveFocus) focus();
                }
                const target = pending;
                if (
                  target &&
                  dialog?.open &&
                  !items.some(
                    (item) =>
                      item.id === target.id &&
                      item.scope === target.scope &&
                      item.state === target.state &&
                      (!("families" in target) ||
                        ("families" in item &&
                          item.deleteBlocked === target.deleteBlocked)) &&
                      names(item) === names(target) &&
                      item.version === target.version,
                  )
                )
                  invalidate(dialog, msg("fontUnavailable"));
                next.hidden = !nextCursor;
                next.onclick = () => {
                  if (nextCursor) {
                    previous.push(cursor);
                    turn(nextCursor);
                  }
                };
                empty.hidden = !!items.length;
                required(view.querySelector("table"), "table").hidden =
                  !items.length;
                // A new ID can land anywhere in the page. A displaced row is still on the next page.
                const ids = items.map((item) => item.id);
                if (
                  [...entries.current.keys()].some(
                    (id, index) => ids[index] !== id,
                  ) ||
                  entries.current.size !== items.length
                ) {
                  if (busy(body)) {
                    const focused = body.querySelector("summary:focus");
                    if (!focused || body.querySelector("details[open]"))
                      return false;
                    focus();
                  }
                  entries.current.clear();
                  body.replaceChildren();
                }
                return entries.apply(items, true);
              },
            },
          ],
          fetcher,
        ),
      );
    }
    page(initial);
  }
  show(personal, false);
  show(shared, true);
  const quota = watchProjects(
    usage,
    [
      {
        url: "/app/api/v1/storage-usage?pageSize=1",
        change(raw) {
          const { quotaUsedBytes: used, quotaBytes: limit } = raw as {
            quotaUsedBytes: number;
            quotaBytes: number;
          };
          if (!Number.isSafeInteger(used) || !Number.isSafeInteger(limit))
            throw new Error();
          usage.innerHTML =
            "<span>" +
            fontPhraseHtml(
              msg("storageUsed", {
                used: formatBytes(used),
                limit: formatBytes(limit),
              }),
            ) +
            "</span><span>" +
            t("storageLeft", {
              size: formatBytes(Math.max(0, limit - used)),
            }) +
            "</span>";
        },
      },
    ],
    fetcher,
  );
  controllers.set(usage, quota);
}
