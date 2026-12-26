import { installPasswordField } from "../secret-field.js";
import { copyText, requireElement, type AdminInput } from "./view.js";
import { escape } from "../html.js";

type Translate = AdminInput["adminMessage"];

// Exactly 32 symbols. Each five-bit index has the same probability.
const alphabet = "ACDEFHJKMNPQRTacdefhjkmnpqrt3479";
export function generatePassword(loginName: string): string {
  const login = loginName.toLowerCase();
  let password: string;
  do {
    const bytes = crypto.getRandomValues(new Uint8Array(24));
    password = Array.from(bytes, (byte) => alphabet.charAt(byte & 31)).join("");
  } while (login && password.toLowerCase().includes(login));
  return password;
}

export function passwordField(label: string, t: Translate) {
  return `<div class="field">
    <label for="user-password">${escape(label)}</label>
    <input id="user-password" name="password" type="password" required minlength="12" maxlength="1024"
      autocomplete="new-password" autocapitalize="none" autocorrect="off" spellcheck="false"
      aria-describedby="password-policy password-error">
    <small id="password-policy">${escape(t("passwordPolicy"))}</small>
    <div id="password-error" role="alert"></div>
    <div class="actions" data-password-actions hidden>
      <button type="button" data-generate-password>${escape(t("generatePassword"))}</button>
      <button type="button" data-copy-password hidden>${escape(t("copyCredential"))}</button>
      <span data-copy-result role="status"></span>
    </div>
    <small data-save-password hidden>${escape(t("savePasswordNow"))}</small>
  </div>`;
}

function refused(form: HTMLFormElement, t: Translate) {
  const input = requireElement<HTMLInputElement>(form, "#user-password");
  input.setAttribute("aria-invalid", "true");
  requireElement<HTMLElement>(form, "#password-error").textContent =
    t("passwordRefused");
}

export function passwordError(
  form: HTMLFormElement,
  error: unknown,
  t: Translate,
) {
  if (
    !(
      error instanceof Error &&
      "code" in error &&
      error.code === "PASSWORD_POLICY"
    ) ||
    !form.querySelector("#user-password")
  )
    return false;
  refused(form, t);
  return true;
}

export function bindPassword(dialog: HTMLDialogElement, t: Translate) {
  const input = dialog.querySelector<HTMLInputElement>("#user-password");
  if (!input?.form) return;
  const form = input.form;
  const field = installPasswordField(input);
  const login = requireElement<HTMLInputElement>(form, '[name="loginName"]');
  const actions = requireElement<HTMLElement>(form, "[data-password-actions]");
  const generate = requireElement<HTMLButtonElement>(
    actions,
    "[data-generate-password]",
  );
  const copy = requireElement<HTMLButtonElement>(
    actions,
    "[data-copy-password]",
  );
  const status = requireElement<HTMLElement>(actions, "[data-copy-result]");
  const notice = requireElement<HTMLElement>(form, "[data-save-password]");
  const clearError = () => {
    input.removeAttribute("aria-invalid");
    requireElement<HTMLElement>(form, "#password-error").textContent = "";
  };
  login.addEventListener("input", clearError);
  input.addEventListener("invalid", () => refused(form, t));
  input.addEventListener("input", () => {
    clearError();
    status.textContent = "";
    notice.hidden = copy.hidden = true;
  });
  generate.onclick = () => {
    input.value = generatePassword(login.value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    field.show();
    notice.hidden = copy.hidden = false;
  };
  // Keep focus on Copy even on failure. Focusing the revealed input can read it aloud.
  copy.onclick = () => copyText(copy, input.value, t, { feedback: { status } });
  actions.hidden = false;
}
