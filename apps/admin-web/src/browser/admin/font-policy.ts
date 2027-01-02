import { fontPhraseHtml } from "../../font-transfer-messages.js";
import {
  availableFontPolicy,
  fontFetchPolicyViewSchema,
  saveFontFetchPolicySchema,
  type FontFetchPolicyView,
} from "@latex-renderer/contracts/font-supply";
import { selectableFontProviders } from "@latex-renderer/contracts/font-upload";
import { sameIdentity } from "../session-recovery.js";
import { discardLabels } from "../dialogs.js";
import { record } from "./response-fields.js";
import { requireElement, type AdminView } from "./view.js";

import { providers } from "../font-families.js";
const path = "/system/font-fetch-policy";

export function mountFontPolicy(
  view: AdminView,
  signal: AbortSignal,
  canWrite: () => boolean,
  pause: (paused: boolean) => void,
) {
  const { adminMessage: t, esc, me, out, request } = view;
  if (!me.userId) throw new Error(t("couldNotSignIn"));
  const owner = { role: me.role, userId: me.userId };
  const headers = {
    "X-Expected-Admin-Actor":
      owner.role + ":" + encodeURIComponent(owner.userId),
  };
  const section = document.createElement("section");
  section.id = "font-fetch-policy";
  section.className = "sec";
  section.innerHTML = `<div class="sec-head"><h2 id="font-fetch-heading">${esc(t("fontFetchHeading"))}</h2></div>
  <form aria-labelledby="font-fetch-heading" autocomplete="off" hidden class="stack">
    <label class="check"><input type="checkbox" name="enabled"><span>${esc(t("fontFetchEnable"))}</span></label>
    <fieldset class="langs-set"><legend>${esc(t("fontFetchSources"))}</legend>
      <div class="checks">${Object.entries(providers)
        .filter(([id]) => selectableFontProviders.has(id))
        .map(
          ([id, name]) =>
            `<label class="check"><input type="checkbox" name="providers" value="${id}"><span>${name}</span></label>`,
        )
        .join("")}</div>
    </fieldset>
    <div><label class="check"><input type="checkbox" name="allowUsers" aria-describedby="font-weekly-owners"><span>${esc(t("fontFetchUsers"))}</span></label>
    <p id="font-weekly-owners" class="small muted">${fontPhraseHtml(t("fontWeeklyOwners"))}</p></div>
    <div class="actions"><button class="primary" type="submit" disabled>${esc(t("save"))}</button><span role="status"></span></div>
  </form>
  <div class="actions" data-read><span role="status"></span><button type="button" hidden>${esc(t("fontFetchRetry"))}</button></div>`;
  out.prepend(section);
  const form = requireElement<HTMLFormElement>(section, "form");
  const enabled = requireElement<HTMLInputElement>(form, "[name=enabled]");
  const users = requireElement<HTMLInputElement>(form, "[name=allowUsers]");
  const choices = [
    ...form.querySelectorAll<HTMLInputElement>("[name=providers]"),
  ];
  const save = requireElement<HTMLButtonElement>(form, "button");
  const message = requireElement<HTMLElement>(form, "[role=status]");
  const readout = requireElement<HTMLElement>(section, "[data-read]");
  const retry = requireElement<HTMLButtonElement>(readout, "button");
  const error = requireElement<HTMLElement>(readout, "span");
  let current: FontFetchPolicyView | undefined;
  let denied = false;
  let saving = false;
  let dirty = false;
  let notice = "";
  const active = () => !signal.aborted && sameIdentity(owner, me);
  const selected = () =>
    choices.filter((field) => field.checked).map((field) => field.value);
  function update() {
    if (!current || !active()) return;
    const locked = denied || !canWrite() || out.classList.contains("outdated");
    const list = selected();
    dirty =
      current.enabled !== enabled.checked ||
      current.allowUsers !== users.checked ||
      list.length !== current.providers.length ||
      current.providers.some((id) => !list.includes(id));
    enabled.disabled = locked || saving;
    for (const input of [...choices, users])
      input.disabled = enabled.disabled || !enabled.checked;
    const missing = enabled.checked && !list.length;
    save.disabled = enabled.disabled || !dirty || missing;
    const text = saving
      ? t("fontFetchSaving")
      : locked
        ? t("readOnly")
        : missing
          ? t("fontFetchChoose")
          : dirty
            ? t("fontFetchDirty")
            : notice;
    if (message.textContent !== text) message.textContent = text;
  }
  function display(value: FontFetchPolicyView, text: string) {
    current = availableFontPolicy(value);
    enabled.checked = current.enabled;
    users.checked = value.allowUsers;
    for (const choice of choices)
      choice.checked = value.providers.some((id) => id === choice.value);
    notice = text;
    readout.hidden = true;
    form.hidden = false;
    update();
    pause(value.fontsourcePaused);
  }
  const options = () => ({
    signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    redirect: "error" as const,
    expectedStatus: 200,
    headers,
  });
  async function load(text = "") {
    if (!active()) return;
    current = undefined;
    notice = text;
    form.hidden = true;
    readout.hidden = false;
    retry.hidden = true;
    error.textContent = t("loading");
    try {
      const value = fontFetchPolicyViewSchema.parse(
        await request(path, options()),
      );
      if (active()) display(value, text);
    } catch {
      if (!active()) return;
      error.textContent = t("fontFetchReadFailed");
      retry.hidden = false;
    }
  }
  retry.onclick = () => void load(notice);
  form.onchange = () => {
    notice = "";
    update();
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    void submit();
  };
  async function submit() {
    update();
    if (!current || saving || save.disabled || !active()) return;
    const input = saveFontFetchPolicySchema.safeParse({
      enabled: enabled.checked,
      providers: selected(),
      allowUsers: users.checked,
      expectedRevision: current.revision,
    });
    if (!input.success) {
      message.textContent = t("fontUnconfirmed");
      return;
    }
    saving = true;
    update();
    const payload = view.jsonBody(input.data);
    try {
      const value = fontFetchPolicyViewSchema.parse(
        await request(path, {
          ...options(),
          method: "PATCH",
          ...payload,
          headers: { ...payload.headers, ...headers },
        }),
      );
      if (!active()) return;
      if (
        value.revision !== input.data.expectedRevision + 1 ||
        value.enabled !== input.data.enabled ||
        value.allowUsers !== input.data.allowUsers ||
        value.providers.length !== input.data.providers.length ||
        value.providers.some((id) => !input.data.providers.includes(id))
      )
        throw new Error();
      display(value, t("fontFetchSaved"));
    } catch (reason) {
      if (!active()) return;
      if (record(reason) && (reason.status === 401 || reason.status === 403))
        denied = true;
      const conflict =
        record(reason) &&
        reason.status === 409 &&
        reason.code === "FONT_FETCH_POLICY_CONFLICT";
      await load(conflict ? t("fontFetchConflict") : t("fontUnconfirmed"));
    } finally {
      saving = false;
      update();
    }
  }
  window.addEventListener(
    "beforeunload",
    (event) => {
      if (!dirty && !saving) return;
      event.preventDefault();
    },
    { signal },
  );
  // These controls end the page session before the browser unloads it.
  document.addEventListener(
    "click",
    (event) => {
      if (
        !(event.target instanceof Element) ||
        !event.target.closest("#logout,#refresh")
      )
        return;
      if (
        saving ||
        (dirty &&
          !window.confirm(discardLabels(document.documentElement.lang)[0]))
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    },
    { capture: true, signal },
  );
  signal.addEventListener("abort", () => section.remove(), { once: true });
  void load();
  return {
    update,
    deny() {
      denied = true;
      update();
    },
  };
}
