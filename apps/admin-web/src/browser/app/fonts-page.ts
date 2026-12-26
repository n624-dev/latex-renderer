import { formText, required } from "../admin/view.js";
import { formatBytes } from "../format.js";
import {
  type FontDetail,
  type FontItem,
  type FontPage,
  faceNames,
  engineNames,
  fontPageUrl,
  fontsPath,
} from "../font-choice.js";
import { json, type Fetcher } from "./api.js";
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

const formats = "TTF, OTF, TTC, OTC";
const limit = (bytes: string) => t("uploadLimit", { limit: bytes });
const uploadForm = () => `
<label class="field"><span>${t("file")}</span><input required type="file" accept=".ttf,.otf,.ttc,.otc" name="file"><small>${formats}</small><small>${limit("32 MiB")}</small></label>
<label class="field"><span>${t("fontVersion")}</span><input required name="version"><small>UTF-8 ${limit("256 B")}</small></label>
<label class="field"><span>${t("fontLicense")}</span><input required name="licenseName"><small>UTF-8 ${limit("256 B")}</small></label>
<label class="field"><span>${t("fontText")}</span><textarea required name="licenseText"></textarea><small>UTF-8 ${limit("64 KiB")}</small></label><p role="status"></p>`;
function uploadBody(form: HTMLFormElement) {
  const data = new FormData(form),
    file = data.get("file");
  if (!(file instanceof File) || !file.size)
    throw new Error(msg("fontInvalid"));
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,119}\.(ttf|otf|ttc|otc)$/i.test(file.name))
    throw new Error(
      msg("filePathUnavailable", { name: file.name }) +
        " (A–Z a–z 0–9 . _ -, " +
        formats +
        ")",
    );
  if (file.size > 32 * 1024 ** 2)
    throw new Error(msg("uploadLimit", { limit: "32 MiB" }));
  function field(key: string, label: string, max = 256) {
    const value = formText(data, key, "");
    if (
      !value.trim() ||
      value.includes("\0") ||
      new TextEncoder().encode(value).length > max
    )
      throw new Error(
        label + " (UTF-8): " + msg("uploadLimit", { limit: formatBytes(max) }),
      );
    return value;
  }
  const header = {
    filename: file.name,
    version: field("version", msg("fontVersion")),
    licenseName: field("licenseName", msg("fontLicense")),
    licenseText: field("licenseText", msg("fontText"), 65536),
  };
  return new Blob([JSON.stringify(header), "\n", file]);
}
const actions = {
  disable: "fontDisable",
  share: "fontShare",
  delete: "shortRemove",
} as const;
function rowHtml(item: FontItem, admin: boolean) {
  const ready = item.state === "ready",
    own = item.scope === "private";
  const button = (action: keyof typeof actions) =>
    `<button class="item${action === "delete" ? " danger" : ""}" data-action="${action}">${t(actions[action])}</button>`;
  const controls =
    own || admin
      ? menu(
          msg("actions") + ": " + item.filename + " (" + item.version + ")",
          (admin && own && ready ? button("share") : "") +
            (ready ? button("disable") : "") +
            button("delete"),
        )
      : "";
  return `<td class="main"><button class="btn quiet wide" data-action="detail" aria-label="${escape(faceNames(item))} (${escape(item.filename)}, ${escape(item.version)})">${escape(faceNames(item))}</button><small>${escape(item.filename)}</small></td><td>${t(own ? "fontPrivate" : "fontShared")}${ready ? "" : "<br>" + t("disabled")}</td><td>${escape(item.version)}</td><td>${escape(item.licenseName)}</td><td class="sub">${escape(engineNames(item, msg))}</td><td class="act">${controls}</td>`;
}
function details(font: FontDetail) {
  return `<dl class="kv"><dt>${t("file")}</dt><dd>${escape(font.filename)}</dd>
  <dt>${t("fontVersion")}</dt><dd>${escape(font.version)}</dd>
  <dt>${t("storageSize")}</dt><dd>${formatBytes(font.size)}</dd>
  <dt>${t("createdTime")}</dt><dd>${escape(date(font.createdAt))}</dd>
  <dt>${t("engine")}</dt><dd>${escape(engineNames(font, msg))}</dd></dl>
 <ul class="attributes">${font.faces.map((face) => `<li><span>#${face.index}</span><span>${escape(face.family)} ${escape(face.style)}</span><span>${escape(face.postScriptName)}</span><span>${escape(face.version)}</span></li>`).join("")}</ul>
 <div><h3>${escape(font.licenseName)}</h3><pre tabindex="0">${escape(font.licenseText)}</pre></div>
 <details><summary>${t("technicalInfo")}</summary><pre tabindex="0">${escape(JSON.stringify({ ...font, licenseText: undefined }, null, 2))}</pre></details>`;
}
export function installFonts(fetcher: Fetcher, admin: boolean) {
  const root = required(
      document.querySelector<HTMLElement>("#app-fonts"),
      "fonts",
    ),
    upload = required(
      document.querySelector<HTMLButtonElement>("#font-upload"),
      "upload",
    );
  let controller: ReturnType<typeof watchProjects> | undefined;
  const previous: string[] = [];
  let dialog: HTMLDialogElement | undefined;
  let pending: FontItem | undefined;
  function changed() {
    pending = undefined;
    document.querySelector("#app-status")?.replaceChildren(msg("projectSaved"));
    controller?.refresh();
  }
  upload.disabled = false;
  upload.onclick = () => {
    pending = undefined;
    dialog = projectDialog(
      msg("fontUpload"),
      uploadForm(),
      msg("fontUpload"),
      async (form) => {
        const body = uploadBody(form);
        const progress = required(
          form.querySelector("[role=status]"),
          "status",
        );
        progress.textContent = msg("uploading");
        const fields = form.querySelectorAll<
          HTMLInputElement | HTMLTextAreaElement
        >("input,textarea");
        for (const field of fields) field.disabled = true;
        try {
          const value = (await json(fetcher, fontsPath, {
            method: "POST",
            headers: { "Content-Type": "application/octet-stream" },
            body,
          })) as FontDetail;
          changed();
          document
            .querySelector("#app-status")
            ?.replaceChildren(
              msg("projectSaved") +
                " (" +
                value.filename +
                ", " +
                value.version +
                ")",
            );
        } finally {
          progress.textContent = "";
          for (const field of fields) field.disabled = false;
        }
      },
      { editing: true },
    );
  };
  function page(cursor: string, moveFocus = false) {
    controller?.stop();
    const view = document.createElement("div");
    view.innerHTML =
      table(
        "stack",
        [
          t("name"),
          t("status"),
          t("fontVersion"),
          t("fontLicense"),
          t("engine"),
          `<span class="sr">${t("actions")}</span>`,
        ],
        "font-list",
      ) +
      `<p hidden>${t("fontEmpty")}</p><div class="pager"><button class="btn">${t("previousPage")}</button><button class="btn">${t("nextPage")}</button></div>`;
    const body = required(view.querySelector("tbody"), "tbody"),
      empty = required(view.querySelector("p"), "p"),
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
    const entries = rows<FontItem>(
      body,
      (item) => rowHtml(item, admin),
      (row, item) => {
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
      const item = entries.current.get(button?.closest("tr")?.dataset.id ?? "");
      if (!button || !item) return;
      const action = button.dataset.action,
        url = fontsPath + "/" + encodeURIComponent(item.id);
      pending = undefined;
      if (action === "detail") {
        const view = projectDialog(
          faceNames(item),
          `<div role="status">${t("loading")}</div>`,
        );
        const info = required(
          view.querySelector<HTMLElement>("[role=status]"),
          "info",
        );
        info.className = "stack";
        void json(fetcher, url)
          .then((value) => {
            info.removeAttribute("role");
            info.innerHTML = details(value as FontDetail);
          })
          .catch((error: unknown) =>
            info.replaceChildren(...errorNodes(error)),
          );
        return;
      }
      if (action !== "delete" && action !== "share" && action !== "disable")
        return;
      pending = item;
      const label = msg(actions[action]);
      dialog = projectDialog(
        msg("projectQuestion", { action: label }),
        `<p><strong>${escape(faceNames(item))}</strong></p><dl class="kv"><dt>${t("file")}</dt><dd>${escape(item.filename)}</dd><dt>${t("fontVersion")}</dt><dd>${escape(item.version)}</dd></dl>${action === "share" ? `<label class="check"><input required type="checkbox"><span>${t("fontRights")}</span></label>` : `<p>${t("fontPins")}</p>`}`,
        label,
        async () => {
          await json(fetcher, url + (action === "delete" ? "" : "/" + action), {
            method: action === "delete" ? "DELETE" : "POST",
          });
          changed();
        },
        { danger: action !== "share" },
      );
    };
    controller = watchProjects(
      root,
      [
        {
          url: fontPageUrl(cursor),
          change(raw) {
            const { items, nextCursor } = raw as FontPage;
            if (!Array.isArray(items)) throw new Error();
            if (!view.isConnected) {
              root.replaceChildren(view);
              if (moveFocus) upload.focus();
            }
            const target = pending;
            if (
              target &&
              dialog?.open &&
              !items.some(
                (item) =>
                  item.id === target.id &&
                  item.scope === target.scope &&
                  item.state === target.state,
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
                upload.focus();
              }
              entries.current.clear();
              body.replaceChildren();
            }
            return entries.apply(items, true);
          },
        },
      ],
      fetcher,
    );
  }
  page("");
}
