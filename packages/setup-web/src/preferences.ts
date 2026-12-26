import { displayLocales, installMenus } from "./ui.mjs";

type Messages = Readonly<Record<string, string>>;

// The one-time setup URL cannot be reloaded to change languages. Read the
// public page again without the fragment, then change only its static labels.
export function installPreferences(
  messages: Messages,
  change: (page: Document) => void,
) {
  const header = document.querySelector("header");
  if (!header) return;
  installMenus();
  const labels = (page: Document) => {
    const walker = page.createTreeWalker(page.body, NodeFilter.SHOW_TEXT);
    const result: Text[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.textContent?.trim() && node.parentElement?.tagName !== "SCRIPT")
        result.push(node as Text);
    }
    return result;
  };
  const original = labels(document);
  const menu = document.createElement("details");
  menu.className = "menu";
  const title = document.createElement("summary");
  const box = document.createElement("div");
  const themes = document.createElement("div");
  themes.className = "seg";
  const language = document.createElement("label");
  const name = document.createElement("span");
  const select = document.createElement("select");
  for (const id of displayLocales) {
    const option = new Option(
      new Intl.DisplayNames([id], { type: "language" }).of(id) ?? id,
      id,
    );
    option.lang = id;
    select.add(option);
  }
  const error = document.createElement("p");
  error.role = "status";
  language.append(name, select);
  box.append(themes, language, error);
  menu.append(title, box);
  header.append(menu);
  function paint() {
    title.textContent = messages.appearanceLanguage ?? "";
    name.textContent = messages.language ?? "";
    select.value = document.documentElement.lang;
    for (const control of themes.querySelectorAll("button")) {
      control.textContent = messages[control.name] ?? "";
      control.setAttribute(
        "aria-pressed",
        String(
          control.value ===
            (document.documentElement.dataset.theme ?? "system"),
        ),
      );
    }
  }
  for (const theme of ["System", "Light", "Dark"]) {
    const control = document.createElement("button");
    control.name = "theme" + theme;
    control.type = "button";
    control.value = theme.toLowerCase();
    control.addEventListener("click", () => {
      document.documentElement.dataset.theme = control.value;
      paint();
    });
    themes.append(control);
  }
  paint();
  select.addEventListener("change", () => void changeLocale());
  async function changeLocale() {
    select.disabled = true;
    error.textContent = "";
    try {
      const response = await fetch("/", {
        mode: "same-origin",
        redirect: "error",
        cache: "no-store",
        headers: { "Accept-Language": select.value },
      });
      if (!response.ok) throw new Error();
      const page = new DOMParser().parseFromString(
        await response.text(),
        "text/html",
      );
      const translated = labels(page);
      if (
        page.documentElement.lang !== select.value ||
        translated.length !== original.length
      )
        throw new Error();
      document.documentElement.lang = select.value;
      document.title = page.title;
      original.forEach((node, index) => {
        const other = translated[index];
        if (node.isConnected && other) node.data = other.data;
      });
      change(page);
    } catch {
      error.textContent = messages.operationFailed ?? "";
    } finally {
      select.disabled = false;
      paint();
    }
  }
}
