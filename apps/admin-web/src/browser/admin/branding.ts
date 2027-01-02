import { record } from "./response-fields.js";
import {
  blockDialog,
  formText,
  requireElement,
  type AdminView,
} from "./view.js";

// Locale synchronization can redirect and replace the history entry before
// settings render. Carry only the name across that navigation, once per tab.
const draftKey = "admin-brand-name";

function rememberDraft(userId: string, brandDraft: string) {
  const draft = { userId, brandDraft };
  try {
    sessionStorage.setItem(draftKey, JSON.stringify(draft));
  } catch {
    // Keep the same-entry recovery path when storage is blocked or full.
    const previous: unknown = history.state;
    history.replaceState({ ...draft, previous }, "");
  }
}

function takeDraft(userId: string) {
  let draft: unknown;
  const state: unknown = history.state;
  if (record(state) && typeof state.brandDraft === "string") {
    history.replaceState(state.previous, "");
    draft = state;
  } else {
    try {
      const saved = sessionStorage.getItem(draftKey);
      if (!saved) return;
      sessionStorage.removeItem(draftKey);
      draft = JSON.parse(saved);
    } catch {
      return;
    }
  }
  if (
    record(draft) &&
    draft.userId === userId &&
    typeof draft.brandDraft === "string"
  )
    return draft.brandDraft;
}

// Only the converted PNG crosses the network. The Worker validates it again.
async function convertIcon(file: File, current: () => boolean) {
  const header = new DataView(await file.slice(0, 12).arrayBuffer());
  if (!current()) return;
  const type =
    header.getUint32(0) === 0x89504e47 && header.getUint32(4) === 0x0d0a1a0a
      ? "image/png"
      : header.getUint16(0) === 0xffd8 && header.getUint8(2) === 0xff
        ? "image/jpeg"
        : header.getUint32(0) === 0x52494646 &&
            header.getUint32(8) === 0x57454250
          ? "image/webp"
          : undefined;
  if (!type) return;
  const url = URL.createObjectURL(file.slice(0, file.size, type));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    if (!current()) return;
    const w = image.naturalWidth,
      h = image.naturalHeight;
    if (!w || !h) return;
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) return;
    const longest = Math.max(w, h);
    // Start at the largest delivered size. Noisy images need a smaller tile.
    for (
      let size = Math.max(16, Math.min(180, longest));
      size >= 16;
      size = Math.floor(size * 0.8)
    ) {
      canvas.width = canvas.height = size;
      const width = Math.max(1, Math.round((size * w) / longest));
      const height = Math.max(1, Math.round((size * h) / longest));
      context.drawImage(
        image,
        Math.floor((size - width) / 2),
        Math.floor((size - height) / 2),
        width,
        height,
      );
      const png = canvas.toDataURL("image/png");
      if (!png.startsWith("data:image/png;base64,")) return;
      const encoded = png.slice(png.indexOf(",") + 1);
      if (atob(encoded).length > 45056) continue;
      const pixels = context.getImageData(0, 0, size, size).data;
      for (let i = 3; i < pixels.length; i += 4)
        if (pixels[i] !== 0) return encoded;
      // Distinguish transparency from a browser blocking pixel readback.
      context.fillRect(0, 0, 1, 1);
      return context.getImageData(0, 0, 1, 1).data[3] === 255
        ? null
        : undefined;
    }
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function brandingPanel(view: AdminView) {
  const { esc, adminMessage: t } = view;
  const name = requireElement<HTMLMetaElement>(
    document,
    'meta[name="server-name"]',
  ).content;
  const standard = requireElement<HTMLMetaElement>(
    document,
    'meta[name="standard-name"]',
  ).content;
  const icon = requireElement<HTMLLinkElement>(
    document,
    'link[rel="icon"]',
  ).href;
  const custom = icon.endsWith(".png");
  const preview = `<div class="actions brand-preview"><img width="32" height="32" src="${esc(icon)}" alt=""><bdi>${esc(name)}</bdi></div>`;
  const html = `<section class="sec"><h2>${esc(t("serverBrand"))}</h2>${preview}<div class="actions"><button class="btn" data-brand="edit">${esc(t("edit"))}</button>${custom || name !== standard ? `<button class="btn quiet" data-brand="reset">${esc(t("brandReset"))}</button>` : ""}</div></section>`;
  const save = async (value: object, dialog: HTMLDialogElement) => {
    try {
      return await view.request("/system/branding", {
        method: "POST",
        ...view.jsonBody(value),
      });
    } catch (error) {
      if (error instanceof Error && "code" in error) {
        if (error.code === "BRANDING_CONFLICT") {
          blockDialog(dialog, t("brandConflict"));
          const reload = document.createElement("button");
          reload.type = "button";
          reload.className = "secondary";
          reload.textContent = t("brandReload");
          reload.onclick = () => {
            const field =
              dialog.querySelector<HTMLInputElement>("input[name=name]");
            if (field && view.me.userId)
              rememberDraft(view.me.userId, field.value);
            location.reload();
          };
          requireElement(dialog, ".dialog-actions").prepend(reload);
        }
      }
      throw error;
    }
  };
  const afterSuccess = () => location.reload();
  function open(action: string, draft?: string) {
    if (action === "reset") {
      view.confirmDialog({
        title: t("brandReset"),
        description: standard,
        reason: true,
        submitLabel: t("brandReset"),
        reload: false,
        afterSuccess,
        onSubmit: (form, currentDialog) =>
          save({ reset: true, reason: form.get("reason") }, currentDialog),
      });
      return;
    }

    let prepared: { file: File; data: string } | undefined;
    let generation = 0;
    let submitted: File | undefined;
    const dialog: HTMLDialogElement = view.formDialog({
      title: t("serverBrand"),
      reload: false,
      afterSuccess,
      fields: `${draft === undefined ? "" : `<div class="wide">${esc(t("currentValue"))}${preview}</div>`}<label class="wide">${esc(t("serverName"))}<input name="name" dir="auto" required autofocus value="${esc(name)}" aria-describedby="brand-name-error"><small id="brand-name-error" role="alert"></small></label>
 <div class="wide stack brand-file"><label>${esc(t("brandIcon"))}<input type="file" accept="image/png,image/jpeg,image/webp" aria-describedby="brand-icon-error"></label><div id="brand-icon-error" role="alert" aria-atomic="true"></div></div>
 ${custom ? `<label class="check wide"><input type="checkbox" name="remove">${esc(t("standardIcon"))}</label>` : ""}
 <div class="wide" data-brand-preview>${preview}</div>
 <label class="wide"><span class="brand-reason">${esc(t("reasonForThisActionSavedIn"))}</span><input name="reason" required maxlength="500"><small>${esc(t("doNotEnterSecretsOrApi"))}</small></label>`,
      onError: (_, error) => {
        if (!submitted || !(error instanceof Error) || !("code" in error))
          return false;
        if (
          error.code !== "INVALID_REQUEST" &&
          error.code !== "WORKER_UNAVAILABLE"
        )
          return false;
        if (selectedFile() !== submitted) return true;
        if (error.code === "WORKER_UNAVAILABLE")
          feedback.textContent = t("brandUnavailable");
        else rejectIcon(t("brandOther"));
        return true;
      },
      onSubmit: (form, currentDialog) => {
        submitted = undefined;
        const value = formText(form, "name");
        if (!field.validity.valid) throw new Error(t("brandNameHelp"));
        submitted = selectedFile();
        if (submitted !== prepared?.file) throw new Error(t("brandOther"));
        return save(
          {
            name: value,
            icon: form.has("remove") ? null : prepared?.data,
            reason: form.get("reason"),
          },
          currentDialog,
        );
      },
    });
    const field = requireElement<HTMLInputElement>(
      dialog,
      'input[name="name"]',
    );
    const file = requireElement<HTMLInputElement>(dialog, 'input[type="file"]');
    const selectedFile = () => file.files?.[0];
    const feedback = requireElement(dialog, "#brand-icon-error");
    const submit = requireElement<HTMLButtonElement>(
      dialog,
      "button[type=submit]",
    );
    const remove = dialog.querySelector<HTMLInputElement>(
      'input[name="remove"]',
    );
    const image = requireElement<HTMLImageElement>(
      dialog,
      "[data-brand-preview] img",
    );
    const nameError = requireElement(dialog, "#brand-name-error");
    function updateName() {
      const invalid =
        !field.value.trim() ||
        Array.from(field.value).length > 48 ||
        /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(field.value) ||
        !/[\p{L}\p{N}\p{S}\p{P}]/u.test(field.value);
      nameError.textContent = invalid ? t("brandNameHelp") : "";
      field.setCustomValidity(nameError.textContent);
      field.setAttribute("aria-invalid", String(invalid));
      updateSubmit();
      requireElement(dialog, "[data-brand-preview] bdi").textContent =
        field.value;
    }
    field.oninput = updateName;
    if (draft !== undefined) {
      field.value = draft;
      updateName();
    }
    function selectionState(message = "") {
      feedback.textContent = message;
      file.setCustomValidity(message);
      file.setAttribute("aria-invalid", String(Boolean(message)));
      updateSubmit();
    }
    function updateSubmit() {
      const pendingOrInvalid =
        !field.validity.valid || selectedFile() !== prepared?.file;
      submit.toggleAttribute("data-invalid", pendingOrInvalid);
      submit.disabled =
        pendingOrInvalid ||
        dialog.dataset.busy === "true" ||
        dialog.matches(
          "[data-blocked],[data-paused],[data-stale],[data-changed]",
        );
    }
    function rejectIcon(message: string) {
      prepared = undefined;
      image.src = icon;
      selectionState(message);
    }
    if (remove)
      remove.onchange = () => {
        file.value = "";
        generation++;
        prepared = undefined;
        selectionState();
        image.src = remove.checked ? "/favicon.svg" : icon;
      };
    file.onchange = () => {
      void previewFile();
    };
    async function previewFile() {
      const version = ++generation;
      prepared = undefined;
      if (remove) remove.checked = false;
      image.src = icon;
      selectionState();
      const selected = selectedFile();
      if (!selected) return;
      const current = () =>
        dialog.open && version === generation && selectedFile() === selected;
      try {
        const encoded = await convertIcon(selected, current);
        if (!current()) return;
        if (encoded === null) return rejectIcon(t("brandVisible"));
        if (!encoded) return rejectIcon(t("brandRead"));
        prepared = { file: selected, data: encoded };
        image.src = "data:image/png;base64," + encoded;
        selectionState();
      } catch {
        if (current()) rejectIcon(t("brandRead"));
      }
    }
  }
  function restore() {
    if (typeof window === "undefined" || !view.me.userId) return;
    const draft = takeDraft(view.me.userId);
    if (draft !== undefined) open("edit", draft);
  }
  return { html, open, restore };
}
