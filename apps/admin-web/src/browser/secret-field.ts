import { siteCopy } from "./site-copy.js";

type Secret = HTMLInputElement | HTMLTextAreaElement;

// Keep the original control, including its undo history and autofill metadata.
export function installSecretField(
  input: Secret,
  names: () => readonly [string, string],
  decorate?: (button: HTMLElement, icon: string) => void,
) {
  const box = document.createElement("div");
  box.className = "secret-field";
  const button = document.createElement("button");
  button.type = "button";
  button.className = "quiet icon";
  button.setAttribute("aria-controls", input.id);
  let visible = false;
  function paint() {
    button.setAttribute("aria-label", names()[visible ? 1 : 0]);
    const icon = visible ? "eyeOff" : "eye";
    if (decorate) {
      button.replaceChildren();
      decorate(button, icon);
    } else button.dataset.icon = icon;
  }
  function reveal(show: boolean) {
    if (visible === show) return;
    if (input instanceof HTMLInputElement) {
      const { selectionStart, selectionEnd, selectionDirection, scrollLeft } =
        input;
      input.type = show ? "text" : "password";
      if (selectionStart !== null && selectionEnd !== null)
        input.setSelectionRange(
          selectionStart,
          selectionEnd,
          selectionDirection ?? "none",
        );
      input.scrollLeft = scrollLeft;
    } else input.classList.toggle("masked-key", !show);
    visible = show;
    paint();
  }
  const hide = () => reveal(false);
  button.addEventListener("pointerdown", (event) => {
    if (document.activeElement === input) event.preventDefault();
  });
  button.addEventListener("click", () => reveal(!visible));

  const lifetime = new AbortController();
  const { signal } = lifetime;
  window.addEventListener("pagehide", hide, { signal });
  window.addEventListener("blur", hide, { signal });
  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.hidden) hide();
    },
    { signal },
  );
  const dialog = input.closest("dialog");
  const root = dialog ?? input.form;
  root?.addEventListener("submit", hide, true);
  root?.addEventListener("reset", hide, true);
  root?.addEventListener("invalid", hide, true);
  dialog?.addEventListener(
    "close",
    () => {
      hide();
      input.value = "";
      lifetime.abort();
    },
    { once: true },
  );
  paint();
  input.before(box);
  box.append(input, button);
  return { hide, paint, show: () => reveal(true) };
}

export function installPasswordField(input: HTMLInputElement) {
  const text = siteCopy();
  return installSecretField(input, () => [
    text("showPassword", "パスワードを表示"),
    text("hidePassword", "パスワードを隠す"),
  ]);
}
