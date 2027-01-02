import { requireElement } from "./admin/view.js";
import type {
  FontShareTerms,
  FontProvider,
} from "@latex-renderer/contracts/font-supply";
import type { AppMessage } from "../app-messages.js";
import { fontTransferMessages } from "../font-transfer-messages.js";
import { openDialog, requestDialogClose } from "./dialogs.js";
import { sha256Hex, formatBytes } from "./render/bytes.js";
import { escape, messageHtml as t } from "./app/html.js";
import { appLanguage, appMessage as msg } from "./app/messages.js";
import {
  providers,
  licenseLabel,
  fontQuestion,
  shareFile,
  variants,
  type Families,
  type Group,
} from "./font-families.js";
import { fontsPath } from "./font-choice.js";
import type { Fetcher } from "./app/api.js";

const subsetScripts: Readonly<Record<string, string>> = {
  latin: "Latn",
  cyrillic: "Cyrl",
  greek: "Grek",
  arabic: "Arab",
  hebrew: "Hebr",
  devanagari: "Deva",
  bengali: "Beng",
  gujarati: "Gujr",
  gurmukhi: "Guru",
  kannada: "Knda",
  malayalam: "Mlym",
  tamil: "Taml",
  telugu: "Telu",
  oriya: "Orya",
  sinhala: "Sinh",
  thai: "Thai",
  khmer: "Khmr",
  lao: "Laoo",
  myanmar: "Mymr",
  tibetan: "Tibt",
  armenian: "Armn",
  georgian: "Geor",
  ethiopic: "Ethi",
  math: "Zmth",
  symbols: "Zsym",
};
const subsetLanguages: Readonly<Record<string, string>> = {
  japanese: "ja",
  korean: "ko",
  vietnamese: "vi",
  "chinese-simplified": "zh-Hans",
  "chinese-traditional": "zh-Hant",
  "chinese-hongkong": "zh-HK",
};

function subsetLabels() {
  const locale = appLanguage();
  const scripts = new Intl.DisplayNames(locale, {
    type: "script",
    fallback: "none",
  });
  const languages = new Intl.DisplayNames(locale, {
    type: "language",
    fallback: "none",
  });
  return (code: string) => {
    const language =
      Object.hasOwn(subsetLanguages, code) && subsetLanguages[code];
    if (language) return languages.of(language) ?? code;
    const base = code.replace(/^(latin|greek|cyrillic)-ext$/, "$1");
    const script = Object.hasOwn(subsetScripts, base) && subsetScripts[base];
    if (!script) return code;
    const name = scripts.of(script);
    if (!name) return code;
    return base === code ? name : msg("fontExtendedSubset", { script: name });
  };
}

const endpoint = fontsPath + "/transfers";
interface Transfer {
  transferId: string;
  state:
    | "waiting"
    | "fetching"
    | "upload"
    | "inspecting"
    | "choose"
    | "confirm"
    | "registering"
    | "cancelling"
    | "cancelled"
    | "added"
    | "failed"
    | "empty";
  candidates?: {
    name: string;
    variantCount?: number;
    license?: string;
    release?: string;
    latest?: boolean;
    subsets?: string[];
  }[];
  total?: number;
  choices?: Group[];
  sharing?: {
    names: string[];
    shareTerms: FontShareTerms[];
    fsTypes: number[];
  };
  fontId?: string;
  error?: string;
  limit?: { unit: "files" | "faces" | "bytes"; count: number; limit: number };
}
function fields(source: FontProvider) {
  const repo = source === "github-releases";
  const label = repo
    ? "fontRepo"
    : source === "debian-main"
      ? "fontPackage"
      : "name";
  return `<label class="field"><span>${t(label)}</span><input required name="query" type="search" maxlength="${repo ? 140 : 200}" ${repo ? 'placeholder="owner/repository"' : ""}></label>`;
}
function failure({ error, limit }: Pick<Transfer, "error" | "limit">) {
  if (limit) {
    const value = (n: number) =>
      limit.unit === "bytes" ? formatBytes(n) : String(n);
    return (
      msg("fontFetchSize") +
      " " +
      msg(
        limit.unit === "files"
          ? "fontFiles"
          : limit.unit === "faces"
            ? "fontFaces"
            : "storageSize",
      ) +
      " " +
      msg("countTotal", {
        count: value(limit.count),
        total: value(limit.limit),
      })
    );
  }
  const messages: Record<string, string> = {
    ...fontTransferMessages(msg),
    FONT_CONFLICT: msg("fontConflict"),
    USER_STORAGE_QUOTA: msg("storageQuotaReachedDeleteUnneededJobs"),
    STORAGE_PRESSURE: msg("fontDiskFull"),
    RATE_LIMITED: msg("fontFetchBusy"),
    INVALID_REQUEST: msg("fontInputs"),
    FONT_TOO_LARGE: msg("fontFetchSize"),
    REQUEST_TOO_LARGE: msg("fontFetchSize"),
  };
  return error && Object.hasOwn(messages, error)
    ? (messages[error] ?? msg("fontUncertain"))
    : msg("fontUncertain");
}

export function mountTransfer(
  root: HTMLElement,
  scope: "private" | "shared",
  fetcher: Fetcher,
  csrf: () => string,
  refresh: (receipt?: {
    id: string;
    checked: (found: boolean) => void;
  }) => void,
  signal: AbortSignal,
) {
  root.innerHTML = `<div class="actions"><button class="btn primary" id="font-search" hidden></button><button id="font-upload" class="btn" hidden>${t("fontFromFiles")}</button></div>`;
  const separator = appLanguage() === "ja" ? "、" : ", ";
  const panel = document.createElement("div");
  panel.className = "stack";
  panel.dataset.transfer = "";
  panel.innerHTML = `<strong data-target aria-live="polite"></strong><p role="status" tabindex="-1"></p><div data-options></div><div class="foot"><button class="btn" data-cancel>${t("dialogCancel")}</button><button class="btn" data-recheck hidden>${t("fontRecheck")}</button></div>`;
  const search = requireElement<HTMLButtonElement>(root, "#font-search"),
    upload = requireElement<HTMLButtonElement>(root, "#font-upload"),
    footer = requireElement<HTMLElement>(panel, ".foot"),
    cancel = requireElement<HTMLButtonElement>(panel, "[data-cancel]"),
    retry = requireElement<HTMLButtonElement>(panel, "[data-recheck]"),
    target = requireElement<HTMLElement>(panel, "[data-target]"),
    status = requireElement<HTMLElement>(panel, "[role=status]"),
    options = requireElement<HTMLElement>(panel, "[data-options]");
  let allowed: FontProvider[] = [],
    local = false,
    dialog: HTMLDialogElement | undefined;
  let source = "",
    id = "",
    active = false,
    unconfirmed = false,
    timer = 0,
    generation = 0,
    retryAt = 0,
    uploaded = false,
    files: File[] = [],
    shown = "",
    query = "",
    offset = 0,
    nextOffset: number | undefined;
  const resume = document.createElement("button");
  resume.className = "btn";
  resume.textContent = msg("fontRecheck");
  resume.hidden = true;
  root.append(resume);
  resume.onclick = () => {
    if (!unconfirmed || !dialog || dialog.open || signal.aborted) return;
    root.append(dialog);
    openDialog(dialog, { initial: "[data-recheck]", immediate: true });
    update();
  };
  const canUpload = () => local && !signal.aborted;
  function permitted() {
    return (
      !dialog?.dataset.changed &&
      (source === "local" ? local : allowed.some((p) => p === source))
    );
  }
  function update(data?: Pick<Families, "providers" | "local">) {
    if (data) {
      if (
        dialog?.querySelector("form") &&
        (local !== data.local || allowed.join() !== data.providers.join())
      )
        dialog.close();
      allowed = data.providers;
      local = data.local;
      if (active && !permitted()) {
        target.textContent = "";
        clear();
        status.textContent = msg("fontFetchDenied");
        nextOffset = undefined;
      }
    }
    if (!dialog?.open) {
      search.hidden = !allowed.length;
      upload.hidden = !local;
    }
    resume.hidden = !unconfirmed || !!dialog?.open;
    search.textContent = msg("fontFind");
    const busy = active || unconfirmed || Date.now() < retryAt;
    search.disabled = busy || !!search.dataset.access;
    upload.disabled = busy || !!upload.dataset.access;
  }
  const clear = () => {
    shown = "";
    const share = panel.querySelector("[data-share]");
    if (share && dialog)
      requireElement(dialog, "h2").textContent =
        source === "local" ? upload.textContent : search.textContent;
    share?.remove();
    options.replaceChildren();
  };
  function finish(text: string, fontId?: string) {
    generation++;
    clearTimeout(timer);
    active = false;
    id = "";
    files = [];
    clear();
    retry.hidden = true;
    cancel.hidden = cancel.disabled = false;
    cancel.textContent = msg("fontClose");
    if (dialog) dialog.dataset.busy = "false";
    status.textContent = text;
    status.focus();
    update();
    if (retryAt > Date.now())
      timer = window.setTimeout(() => update(), retryAt - Date.now());
    if (!fontId) return refresh();
    const ticket = generation;
    unconfirmed = true;
    update();
    const receipt = {
      id: fontId,
      checked(found: boolean) {
        if (stopped(ticket)) return;
        status.textContent = msg(found ? "fontDone" : "fontUncertain");
        unconfirmed = !found;
        retry.hidden = found;
        update();
      },
    };
    retry.onclick = () => {
      retry.hidden = true;
      refresh(receipt);
    };
    refresh(receipt);
  }
  function schedule() {
    clearTimeout(timer);
    timer = window.setTimeout(
      () => void send("GET"),
      Math.max(1000, retryAt - Date.now()),
    );
  }
  function draw(value: Transfer) {
    const { state, sharing, candidates, choices } = value;
    const key = JSON.stringify(value);
    if (key === shown) return;
    clear();
    shown = key;
    const selectGroup = (names: string[], index: number) => {
      target.textContent = names.join("\n");
      void send("POST", "/selection", { index });
    };
    const button = (
      label: string,
      click: () => void,
      parent: HTMLElement = options,
    ) => {
      const node = document.createElement("button");
      node.className = "btn";
      node.textContent = label;
      node.onclick = () => {
        if (node.isConnected && permitted()) click();
      };
      parent.append(node);
      return node;
    };
    cancel.textContent = msg(
      state === "choose" || state === "confirm" ? "dialogCancel" : "fontStop",
    );
    if ((state === "choose" || state === "confirm") && !permitted()) {
      status.textContent = msg("fontFetchDenied");
      return;
    }
    if (state === "choose" && candidates?.length) {
      target.textContent = "";
      const subsetLabel = source === "fontsource" ? subsetLabels() : undefined;
      const releases = new Map<string, HTMLElement[]>();
      candidates.forEach(
        ({ name, license, variantCount, release, subsets }, index) => {
          const row = document.createElement("div");
          row.className = "font-result";
          const info = document.createElement("div");
          const count =
            variantCount === undefined
              ? ""
              : `<span class="font-count">${t("fontCount", { count: variantCount })}</span>`;
          const terms = license
            ? `<span>${escape(licenseLabel(license))}</span>`
            : "";
          info.innerHTML = `<strong>${escape(name)}</strong>${count || terms ? `<div class="font-meta">${count}${terms}</div>` : ""}`;
          row.append(info);
          if (source === "github-releases" && release) {
            const assets = releases.get(release) ?? [];
            assets.push(row);
            releases.set(release, assets);
          }
          let subset: HTMLSelectElement | undefined;
          if (subsetLabel) {
            const label = document.createElement("label");
            label.className = "field";
            subset = document.createElement("select");
            subset.name = "subset";
            for (const code of subsets ?? [])
              subset.add(new Option(subsetLabel(code), code));
            label.append(msg("fontSubset"), subset);
            info.append(label);
          }
          const add = button(
            msg("fontAdd"),
            () => {
              if (subset) {
                if (!subset.value) return;
                target.textContent =
                  name +
                  " (" +
                  (subset.selectedOptions[0]?.label ?? subset.value) +
                  ")";
                void send("POST", "/selection", {
                  index,
                  subset: subset.value,
                });
              } else selectGroup([name], index);
            },
            row,
          );
          add.disabled = !!subset && !subset.value;
          options.append(row);
        },
      );
      if (releases.size) {
        const label = document.createElement("label");
        label.className = "field";
        const select = document.createElement("select");
        select.name = "release";
        const latest = candidates.find((c) => c.latest)?.release;
        const tags = [...releases.keys()];
        if (latest)
          tags.sort((a, b) => Number(b === latest) - Number(a === latest));
        for (const tag of tags) select.add(new Option(tag, tag));
        const change = () => {
          for (const [tag, rows] of releases)
            for (const row of rows) row.hidden = tag !== select.value;
          status.textContent = msg("fontResults", {
            count: options.querySelectorAll(".font-result:not([hidden])")
              .length,
          });
        };
        select.onchange = change;
        change();
        label.append(msg("fontVersion"), select);
        options.prepend(label);
      } else {
        status.textContent = msg("fontResults", {
          count:
            source === "github-releases"
              ? candidates.length
              : (value.total ?? candidates.length),
        });
      }
      const move = (n: number) => {
        nextOffset = n;
        void send("DELETE");
      };
      if (offset)
        button(msg("previousPage"), () => move(Math.max(0, offset - 64)));
      const next = offset + candidates.length;
      if (next < (value.total ?? 0) && next <= 10000)
        button(msg("nextPage"), () => move(next));
    } else if (state === "choose" && choices?.length) {
      status.textContent = msg("fontSelectGroup");
      choices.forEach((group, index) => {
        const row = document.createElement("section");
        row.className = "font-result";
        row.innerHTML = `<div>${variants(group)}</div>`;
        if (group.names.length > 1)
          requireElement<HTMLElement>(row, "div").insertAdjacentHTML(
            "beforeend",
            `<p>${t("fontTogether", { names: group.names.slice(1).join(separator) })}</p>`,
          );
        button(msg("fontAdd"), () => selectGroup(group.names, index), row);
        options.append(row);
      });
    } else if (
      state === "confirm" &&
      scope === "shared" &&
      sharing?.names.length &&
      sharing.shareTerms.length &&
      sharing.shareTerms.every(
        (file) =>
          file.filename &&
          file.faces.length &&
          file.faces.every(
            (face) =>
              Number.isInteger(face.fsType) &&
              sharing.fsTypes.includes(face.fsType),
          ),
      ) &&
      sharing.names.every((name) =>
        sharing.shareTerms.some((file) =>
          file.faces.some((face) => face.family === name),
        ),
      ) &&
      sharing.fsTypes.every((flag) =>
        sharing.shareTerms.some((file) =>
          file.faces.some((face) => face.fsType === flag),
        ),
      )
    ) {
      target.textContent = "";
      status.textContent = "";
      options.innerHTML = `<p>${t("fontShareAccess")}</p>${sharing.shareTerms.map(shareFile).join("")}`;
      if (dialog)
        requireElement(dialog, "h2").textContent = fontQuestion("share");
      const share = button(
        msg("fontShare"),
        () => {
          target.textContent = sharing.names.join("\n");
          void send("POST", "/selection", { confirm: true });
        },
        footer,
      );
      share.dataset.share = "";
      share.classList.add("primary");
    } else {
      const labels: Partial<Record<Transfer["state"], AppMessage>> = {
        waiting: "fontFetchWaiting",
        upload: "uploading",
        fetching: "fontGetting",
        inspecting: "fontInspecting",
        registering: "fontAdding",
        cancelling: "fontCancelling",
      };
      status.textContent = msg(labels[state] ?? "fontUncertain");
    }
  }
  const stopped = (ticket: number) => signal.aborted || ticket !== generation;
  async function send(
    method: "POST" | "GET" | "DELETE",
    suffix = "",
    body?: object,
  ) {
    if (signal.aborted) return;
    const ticket = ++generation;
    clearTimeout(timer);
    retry.hidden = true;
    if (method !== "GET") {
      clear();
      status.textContent = msg(
        method === "DELETE"
          ? "fontCancelling"
          : suffix === "/files"
            ? "uploading"
            : !id && source !== "local"
              ? "fontGetting"
              : "fontAdding",
      );
      status.focus();
      cancel.textContent = msg("fontStop");
      cancel.disabled = !id || method === "DELETE";
    }
    try {
      const headers = new Headers({ Accept: "application/json" });
      if (method === "GET") headers.set("X-Background-Refresh", "1");
      else {
        const token = csrf();
        if (!token) return finish(msg("fontFetchDenied"));
        headers.set("X-CSRF-Token", token);
        if (body)
          headers.set(
            "Content-Type",
            body instanceof Blob
              ? "application/octet-stream"
              : "application/json",
          );
      }
      const response = await fetcher(
        endpoint + (id ? "/" + encodeURIComponent(id) : "") + suffix,
        {
          method,
          headers,
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",
          signal: AbortSignal.any([
            signal,
            AbortSignal.timeout(suffix === "/files" ? 90000 : 30000),
          ]),
          ...(body && {
            body: body instanceof Blob ? body : JSON.stringify(body),
          }),
        },
      );
      if (stopped(ticket)) return;
      const wait = response.headers.get("Retry-After");
      if (wait)
        retryAt = /^\d+$/.test(wait)
          ? Date.now() + Number(wait) * 1000
          : Date.parse(wait) || 0;
      const raw: unknown = await response.json().catch(() => null);
      if (stopped(ticket)) return;
      if (!response.ok) {
        const code = (raw as { error?: { code?: string } } | null)?.error?.code;
        if (!id && response.status === 429) return finish(msg("fontFetchBusy"));
        if (!id && response.status === 400) return finish(msg("fontInputs"));
        if (response.status === 403 || response.status === 401) {
          update({ providers: [], local: false });
          return finish(msg("fontFetchDenied"));
        }
        if (id && response.status === 429) {
          status.textContent = msg("fontFetchBusy");
          clear();
          cancel.disabled = false;
          return schedule();
        }
        if (!id || response.status === 404 || code === "FONT_FETCH_MISSING") {
          if (!code || response.status >= 500 || id) return uncertain();
          return finish(failure({ error: code }));
        }

        throw new Error();
      }
      const result = raw as Transfer | null;
      if (
        !result ||
        typeof result.transferId !== "string" ||
        !/^[-a-zA-Z0-9_]+$/.test(result.transferId) ||
        (id && id !== result.transferId)
      )
        throw new Error();
      id = result.transferId;
      cancel.hidden = result.state === "cancelling";
      cancel.disabled = false;
      if (result.state === "added")
        return result.fontId && /^font_[a-f0-9]{32}$/.test(result.fontId)
          ? finish(msg("loading"), result.fontId)
          : uncertain();
      if (result.state === "failed") {
        if (result.error === "FONT_FETCH_DENIED")
          update({ providers: [], local: false });
        return finish(failure(result));
      }
      if (result.state === "empty") return finish(msg("fontFetchMissing"));
      if (result.state === "cancelled") {
        if (nextOffset !== undefined) {
          const next = nextOffset;
          id = "";
          return start({ source, query, offset: next });
        }
        return finish(msg("canceled"));
      }
      if (
        result.state === "upload" &&
        !uploaded &&
        files.length &&
        permitted()
      ) {
        uploaded = true;
        const bytes = new Blob(files);
        files = [];
        void send("POST", "/files", bytes);
        return;
      }
      draw(result);
      schedule();
    } catch {
      if (stopped(ticket)) return;
      if (!id) return uncertain();
      if (method === "DELETE") nextOffset = undefined;
      clear();
      status.textContent = msg("fontUncertain");
      cancel.disabled = false;
      refresh();
      schedule();
    }
  }
  function uncertain() {
    unconfirmed = true;
    finish(msg("fontUncertain"));
    retry.hidden = false;
    retry.onclick = () => location.reload();
  }
  function start(request: Record<string, unknown>) {
    source = typeof request.source === "string" ? request.source : "";
    nextOffset = undefined;
    offset = Number(request.offset ?? 0);
    query = typeof request.query === "string" ? request.query : "";
    dialog?.querySelector("form")?.remove();
    if (dialog) {
      dialog.dataset.busy = "true";
      dialog.append(panel);
    }
    target.textContent =
      source === "local"
        ? files.map((file) => file.name).join(separator)
        : query;
    cancel.hidden = false;
    uploaded = false;
    active = true;
    update();
    void send("POST", "", { scope, request });
  }
  cancel.onclick = () => {
    if (!active) return dialog?.close();
    if (!id || cancel.disabled) return;
    nextOffset = undefined;
    void send("DELETE");
  };

  function open(localFiles: boolean) {
    if (
      active ||
      unconfirmed ||
      dialog?.open ||
      signal.aborted ||
      Date.now() < retryAt
    )
      return;
    const box = document.createElement("dialog");
    dialog = box;
    box.className = "font-entry";
    box.setAttribute("aria-labelledby", "font-entry-title");
    box.innerHTML = `<h2 id="font-entry-title">${escape(localFiles ? upload.textContent : search.textContent)}</h2><div class="dialog-error" role="alert"></div><form autocomplete="off">
 ${localFiles ? `<label class="field"><span>${t("file")}</span><span class="font-picker"><span class="btn">${t("selectFiles")}</span><input required multiple type="file" accept=".ttf,.otf,.ttc,.otc" name="file"></span><span data-files></span><small>${document.documentElement.lang === "ja" ? "TTF、OTF、TTC、OTC" : "TTF, OTF, TTC, OTC"}</small><small>${t("fontBatchLimit")}</small></label>` : `<label class="field"><span>${t("fontProvider")}</span><select name="source">${allowed.map((p) => `<option value="${p}">${providers[p]}</option>`).join("")}</select></label><div class="stack"></div>`}
 <p role="alert"></p><div class="foot"><button class="btn" type="button">${t("dialogCancel")}</button><button class="btn primary" type="submit">${t("fontAdd")}</button></div></form>`;
    root.append(box);
    const form = requireElement<HTMLFormElement>(box, "form"),
      submit = requireElement<HTMLButtonElement>(form, "[type=submit]"),
      error = requireElement<HTMLElement>(form, "p");
    const picker = form.querySelector<HTMLInputElement>("input[type=file]");
    if (picker)
      picker.onchange = () => {
        error.textContent = "";
        requireElement<HTMLElement>(form, "[data-files]").textContent =
          Array.from(picker.files ?? [], (file) => file.name).join(separator);
      };
    const select = form.querySelector("select");
    if (select) {
      const change = () => {
        requireElement<HTMLElement>(form, ".stack").innerHTML = fields(
          select.value as FontProvider,
        );
        const query = requireElement<HTMLInputElement>(form, "[name=query]");
        query.onkeydown = (event) => {
          // Search inputs can clear the value before the dialog checks for edits.
          if (
            event.key !== "Escape" ||
            event.isComposing ||
            event.defaultPrevented
          )
            return;
          event.preventDefault();
          requestDialogClose(box);
        };
        submit.textContent = msg("search");
        error.textContent = "";
      };
      select.onchange = change;
      change();
    }
    requireElement<HTMLButtonElement>(form, "button").onclick = () =>
      requestDialogClose(box);
    box.onclose = () => {
      box.remove();
      if (dialog === box) {
        if (!unconfirmed) dialog = undefined;
        update();
      }
    };
    form.onsubmit = (event) => {
      event.preventDefault();
      if (
        submit.disabled ||
        active ||
        !box.open ||
        box.dataset.changed ||
        !form.isConnected
      )
        return;
      const data = new FormData(form);
      if (select) {
        const provider = select.value;
        const query = requireElement<HTMLInputElement>(
          form,
          "[name=query]",
        ).value.trim();
        if (!allowed.some((p) => p === provider)) return;
        if (
          !query ||
          (provider === "github-releases" &&
            !/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/.test(
              query,
            ))
        ) {
          error.textContent = msg("fontInputs");
          return;
        }
        start({ source: provider, query, offset: 0 });
        return;
      }
      const selected = data.getAll("file") as File[];
      if (!canUpload() || !selected.length) return;
      if (
        selected.length > 64 ||
        selected.some((f) => f.size > 32 * 1024 ** 2) ||
        selected.reduce((sum, f) => sum + f.size, 0) > 64 * 1024 ** 2
      ) {
        error.textContent = msg("fontFileLimit");
        return;
      }
      const invalid = selected.find(
        (f) =>
          !f.size ||
          f.name.length > 128 ||
          !/^[a-z0-9][a-z0-9_.-]*\.(ttf|otf|ttc|otc)$/i.test(f.name),
      );
      if (invalid) {
        error.textContent =
          msg("filePathUnavailable", { name: invalid.name }) +
          " (A–Z a–z 0–9 . _ -)";
        return;
      }
      submit.disabled = true;
      requireElement<HTMLInputElement>(form, "input").disabled = true;
      void (async () => {
        const metadata = [];
        for (const file of selected) {
          if (!box.open) return;
          metadata.push({
            filename: file.name,
            size: file.size,
            sha256: await sha256Hex(new Uint8Array(await file.arrayBuffer())),
          });
        }
        if (
          !box.open ||
          !canUpload() ||
          box.dataset.changed ||
          submit.dataset.access
        )
          return;
        files = selected;
        start({ source: "local", files: metadata });
      })().catch(() => {
        submit.disabled = false;
        requireElement<HTMLInputElement>(form, "input").disabled = false;
        error.textContent = msg("fontInvalid");
      });
    };
    openDialog(box, { initial: "input" });
  }
  upload.onclick = () => open(true);
  search.onclick = () => open(false);
  signal.addEventListener(
    "abort",
    () => {
      clearTimeout(timer);
      dialog?.close();
      files = [];
    },
    { once: true },
  );
  return update;
}
