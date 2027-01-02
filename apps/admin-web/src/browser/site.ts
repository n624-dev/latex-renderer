import { browserFetch } from "./request-error.js";
import { installSessionHistory } from "./login-link.js";
import { installSignOut } from "./sign-out.js";
import { installPublicStatus } from "./public-status.js";
import { installMenus } from "./menus.js";
import { loadAdminAccount } from "./account.js";
import { protectCachedPage, watchPendingScripts } from "./session-gate.js";
import {
  matchDisplayLocale,
  resolveDisplayLocale,
} from "@latex-renderer/shared/locale";
import { siteCopy } from "./site-copy.js";
import { watchDateLegend } from "./date-legend.js";
import { localizeStatusTimes } from "../status-time.js";

type SiteCopy = ReturnType<typeof siteCopy>;
type Theme = "system" | "light" | "dark";

const themeKey = "latex-renderer-theme";
const localeCookie = "latex_renderer_locale";

function navigateToPreferredLocale(): boolean {
  const entry = document.querySelector<HTMLMetaElement>(
    'meta[name="public-locale-entry"]',
  )?.content;
  if (entry !== location.pathname) return false;
  const saved = document.cookie
    .split("; ")
    .find((cookie) => cookie.startsWith(localeCookie + "="))
    ?.split("=")[1];
  const selected =
    new URL(location.href).searchParams.get("locale") || undefined;
  const locale = resolveDisplayLocale({
    selected,
    saved,
    preferred: navigator.languages,
  });
  if (locale === document.documentElement.lang) return false;
  location.replace("/" + locale + entry + location.hash);
  return true;
}

function preferredTheme(): Theme {
  try {
    const stored = localStorage.getItem(themeKey);
    if (stored === "light" || stored === "dark") return stored;
  } catch {
    // Storage can be disabled in an embedded browser.
  }
  return "system";
}

function applyTheme(theme: Theme): void {
  if (theme === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  document.documentElement.dataset.themePreference = theme;
}

function installTheme(initial: Theme, text: SiteCopy): void {
  const buttons = document.querySelectorAll<HTMLButtonElement>(
    "[data-theme-toggle], [data-theme-set]",
  );
  let theme = initial;
  const sync = () => {
    const label =
      theme === "light"
        ? text("themeLight", "ライト")
        : theme === "dark"
          ? text("themeDark", "ダーク")
          : text("themeSystem", "システム");
    for (const button of buttons) {
      if (button.dataset.themeSet) {
        button.setAttribute(
          "aria-pressed",
          String(theme === button.dataset.themeSet),
        );
        continue;
      }
      button.textContent = text("themeLabel", "表示: {theme}").replace(
        "{theme}",
        label,
      );
      button.setAttribute(
        "aria-label",
        text("themeAria", "表示テーマを変更。現在は{theme}").replace(
          "{theme}",
          label,
        ),
      );
    }
  };
  sync();
  for (const button of buttons) {
    button.addEventListener("click", () => {
      const choice = button.dataset.themeSet;
      theme =
        choice === "light" || choice === "dark" || choice === "system"
          ? choice
          : theme === "system"
            ? "light"
            : theme === "light"
              ? "dark"
              : "system";
      try {
        localStorage.setItem(themeKey, theme);
      } catch {
        // The theme still applies to the current page.
      }
      applyTheme(theme);
      sync();
    });
  }
}

function revealFragment(): void {
  let id: string;
  try {
    id = decodeURIComponent(location.hash.slice(1));
  } catch {
    return;
  }
  const target = id && document.getElementById(id);
  if (!target) return;
  for (
    let parent = target.parentElement;
    parent;
    parent = parent.parentElement
  ) {
    if (parent instanceof HTMLDetailsElement) parent.open = true;
  }
  target.scrollIntoView({ block: "start" });
}

function installLogout(text: SiteCopy): void {
  const output = document.querySelector<HTMLElement>("#session-error");
  for (const button of document.querySelectorAll<HTMLButtonElement>(
    "[data-session-logout]",
  ))
    installSignOut(button, output, (error) => {
      if (output)
        output.textContent =
          error instanceof Error
            ? error.message
            : text("signOutError", "ログアウトできませんでした。");
    });
}

function installCodeCopy(text: SiteCopy): void {
  for (const link of document.querySelectorAll(
    "main :is(p,li,dd,td) > a:not([class])",
  )) {
    if (
      [...(link.parentElement?.childNodes ?? [])].some(
        (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
      )
    )
      link.classList.add("inline-link");
  }
  for (const table of document.querySelectorAll<HTMLElement>(
    ".docs-content .table-wrap",
  )) {
    const grid = table.querySelector("table");
    const headings = grid?.tHead?.rows[0]?.cells;
    if (
      grid &&
      headings &&
      headings.length >= 3 &&
      !grid.classList.contains("responsive-table")
    ) {
      grid.classList.add("responsive-table");
      for (const body of grid.tBodies)
        for (const row of body.rows)
          for (const cell of row.cells)
            cell.dataset.label =
              headings[cell.cellIndex]?.textContent.trim() ?? "";
    }
    table.tabIndex = 0;
    table.setAttribute("role", "region");
    table.setAttribute("aria-label", text("table", "表"));
  }
  // Recheck after font loading, resizing or opening a collapsed guide section.
  const inlineCode = document.querySelectorAll<HTMLElement>(
    ".docs-main :not(pre) > code",
  );
  if (inlineCode.length) {
    const observer = new ResizeObserver((entries) => {
      for (const { target } of entries) {
        if (target.scrollWidth > target.clientWidth)
          target.setAttribute("tabindex", "0");
        else target.removeAttribute("tabindex");
      }
    });
    for (const code of inlineCode) observer.observe(code);
  }
  for (const pre of document.querySelectorAll<HTMLElement>(
    ".docs-content pre",
  )) {
    if (!pre.hasAttribute("tabindex")) {
      pre.tabIndex = 0;
      pre.setAttribute("role", "region");
      pre.setAttribute("aria-label", text("codeExample", "コード例"));
    }
    const block = document.createElement("div");
    block.className = "code-block";
    const toolbar = document.createElement("div");
    toolbar.className = "code-toolbar";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "code-copy";
    button.setAttribute("aria-live", "polite");
    const copy = text("copy", "コピー");
    button.textContent = copy;
    let restore: number | undefined;
    button.addEventListener("click", () => {
      void (async () => {
        try {
          await navigator.clipboard.writeText(
            pre.querySelector("code")?.textContent ?? "",
          );
          button.textContent = text("copied", "コピー済み");
        } catch {
          button.textContent = text("copyError", "コピーできませんでした");
        }
        window.clearTimeout(restore);
        restore = window.setTimeout(() => {
          button.textContent = copy;
        }, 1500);
      })();
    });
    pre.before(block);
    toolbar.append(button);
    block.append(toolbar, pre);
  }
}

const normalize = (value: string) =>
  value
    .normalize("NFKC")
    .trim()
    .toLocaleLowerCase(document.documentElement.lang || "en");

function installOperationSearch() {
  const section = document.getElementById("api-operations");
  const field = section?.querySelector<HTMLInputElement>("input");
  const count = section?.querySelector("output");
  if (!section || !field || !count) return;
  const groups = Array.from(section.querySelectorAll("details"));
  const index = groups.map((group) => {
    const name = group.querySelector("summary")?.textContent ?? "";
    const rows = Array.from(
      group.querySelectorAll<HTMLTableRowElement>("tbody tr"),
      (row) => ({
        row,
        content: normalize(
          [name, ...Array.from(row.cells, (cell) => cell.textContent)].join(
            " ",
          ),
        ),
      }),
    );
    return { group, rows };
  });
  const filter = () => {
    const query = normalize(field.value);
    let total = 0;
    for (const { group, rows } of index) {
      let matches = 0;
      for (const { row, content } of rows) {
        row.hidden = !content.includes(query);
        if (!row.hidden) matches++;
      }
      group.hidden = !matches;
      group.open = !!query && !!matches;
      total += matches;
    }
    count.value = query ? `${count.dataset.label ?? ""} ${total}` : "";
  };
  field.addEventListener("input", filter);
  section.querySelector(".filter")?.removeAttribute("hidden");
  if (field.value) filter();
  let closed: HTMLDetailsElement[] = [];
  window.addEventListener("beforeprint", () => {
    closed = groups.filter((group) => !group.open);
    for (const group of closed) group.open = true;
  });
  window.addEventListener("afterprint", () => {
    for (const group of closed) group.open = false;
  });
}

interface SearchArticle {
  title: string;
  description: string;
  category: string;
  url: string;
  headings: { text: string }[];
  text: string;
}

// Some browsers discard fetch responses on navigation. Keep just the last
// immutable public index in this tab, never the query or the search results.
async function loadSearchArticles(path: string): Promise<SearchArticle[]> {
  const versioned =
    /^\/(?:[a-zA-Z-]+\/)?assets\/[a-f0-9]{24}\/docs-search\.json$/.test(path);
  const key = "latex-renderer.docs-index";
  const prefix = path + "\n";
  if (versioned) {
    try {
      const saved = sessionStorage.getItem(key);
      if (saved?.startsWith(prefix)) {
        const articles: unknown = JSON.parse(saved.slice(prefix.length));
        if (Array.isArray(articles)) return articles as SearchArticle[];
      }
    } catch {
      // Storage may be disabled or the previous entry unreadable.
    }
  }
  const response = await browserFetch(
    path,
    versioned ? { cache: "force-cache" } : undefined,
  );
  if (!response.ok) throw new Error("Search index unavailable");
  const body = await response.text();
  const articles = JSON.parse(body) as SearchArticle[];
  if (
    versioned &&
    response.status === 200 &&
    !response.redirected &&
    response.headers.get("Cache-Control") ===
      "public, max-age=31536000, immutable" &&
    Array.isArray(articles)
  ) {
    try {
      sessionStorage.setItem(key, prefix + body);
    } catch {
      // The HTTP cache still works when tab storage is unavailable or full.
    }
  }
  return articles;
}

function installDocsSearch(text: SiteCopy): void {
  const search = document.querySelector<HTMLInputElement>("#docs-search");
  const results = document.querySelector("#docs-search-results");
  const status = document.querySelector("#docs-search-status");
  if (!search || !results || !status) return;
  // Searches run while typing, so each article is normalized only once.
  const prepare = (item: SearchArticle) => {
    const title = normalize(item.title);
    const headings = normalize(
      item.headings.map((heading) => heading.text).join(" "),
    );
    const content = normalize(
      [title, item.description, item.category, headings, item.text].join(" "),
    );
    return { item, title, headings, content };
  };
  let indexPromise: Promise<ReturnType<typeof prepare>[]> | undefined;
  let searchGeneration = 0;
  let timer: number | undefined;
  const loadIndex = () =>
    (indexPromise ??= loadSearchArticles(
      search.dataset.indexUrl || "/assets/docs-search.json",
    )
      .then((articles) => {
        return articles
          .filter(
            ({ url }) =>
              url.startsWith("/") &&
              !url.startsWith("//") &&
              !url.includes("\\"),
          )
          .map(prepare);
      })
      .catch((error: unknown) => {
        indexPromise = undefined;
        throw error;
      }));
  const run = async (query: string, generation: number, composing: boolean) => {
    const words = query.split(/\s+/);
    try {
      const index = await loadIndex();
      if (generation !== searchGeneration) return;
      const matches = index
        .filter(({ content }) => words.every((word) => content.includes(word)))
        .map((entry) => ({
          item: entry.item,
          rank: words.every((word) => entry.title.includes(word))
            ? 2
            : words.every((word) => entry.headings.includes(word))
              ? 1
              : 0,
        }))
        .sort((left, right) => right.rank - left.rank)
        .slice(0, 8);
      const list = document.createElement("ul");
      for (const { item } of matches) {
        const entry = document.createElement("li");
        const link = document.createElement("a");
        link.href = item.url;
        link.textContent = item.title + " — " + item.description;
        entry.append(link);
        list.append(entry);
      }
      results.replaceChildren(...(matches.length > 0 ? [list] : []));
      // An unconfirmed IME text updates the list but is not announced.
      if (composing) return;
      status.textContent =
        matches.length > 0
          ? text("searchCount", "{count}件のページを表示しています").replace(
              "{count}",
              String(matches.length),
            )
          : text("noMatches", "一致するページはありません。");
    } catch {
      if (generation !== searchGeneration) return;
      results.replaceChildren();
      status.textContent = text(
        "searchError",
        "ガイド内の検索に失敗しました。入力し直すと再試行できます。",
      );
    }
  };
  const schedule = (composing: boolean) => {
    // A newer input also invalidates a search which still waits for the index.
    const generation = ++searchGeneration;
    window.clearTimeout(timer);
    const query = normalize(search.value);
    if (composing || query.length < 2) status.textContent = "";
    if (query.length < 2) {
      results.replaceChildren();
      return;
    }
    timer = window.setTimeout(
      () => void run(query, generation, composing),
      150,
    );
  };
  search.addEventListener("input", (event) => {
    schedule(event instanceof InputEvent && event.isComposing);
  });
  search.addEventListener("compositionend", () => {
    schedule(false);
  });
}

if (!navigateToPreferredLocale()) {
  installSessionHistory();
  const theme = preferredTheme();
  applyTheme(theme);
  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", initialize);
  else initialize();

  function initialize() {
    const pending = document.querySelector<HTMLElement>("#session-pending");
    if (pending && !pending.dataset.sessionState) watchPendingScripts(pending);
    const text = siteCopy();
    for (const link of document.querySelectorAll<HTMLAnchorElement>(
      ".language-picker a[lang]",
    )) {
      link.addEventListener("click", () => {
        if (matchDisplayLocale(link.lang) !== link.lang) return;
        const secure = location.protocol === "https:" ? "; Secure" : "";
        document.cookie =
          localeCookie +
          "=" +
          link.lang +
          "; Path=/; Max-Age=31536000; SameSite=Lax" +
          secure;
      });
    }
    // The server renders check times in UTC; show the reader's own zone.
    localizeStatusTimes(
      {
        querySelectorAll: (selector) =>
          document.querySelectorAll<HTMLTimeElement>(selector),
      },
      document.documentElement.lang || "en",
    );
    const datedPage = document.querySelector<HTMLElement>(
      'body[data-page] main, body[data-app-page]:not([data-app-page="editor"]) main, main:has([data-local-time]), .login-panel',
    );
    if (datedPage) watchDateLegend(datedPage);
    revealFragment();
    window.addEventListener("hashchange", revealFragment);
    const docsMenu = document.querySelector<HTMLDetailsElement>(".docs-menu");
    if (docsMenu) {
      const narrow = window.matchMedia("(max-width: 820px)");
      const sidebar = docsMenu.closest(".docs-sidebar"),
        layout = sidebar?.parentElement;
      const phone = document.querySelector(".top .phone");
      const sync = () => {
        if (sidebar && layout && phone) {
          if (narrow.matches) phone.after(sidebar);
          else layout.prepend(sidebar);
        }
        docsMenu.open = !narrow.matches;
      };
      sync();
      narrow.addEventListener("change", sync);
    }
    installMenus();
    installPublicStatus();
    installTheme(theme, text);
    installLogout(text);
    installCodeCopy(text);
    installDocsSearch(text);
    installOperationSearch();
  }
  if (document.currentScript?.hasAttribute("data-admin-guide")) {
    document.addEventListener("DOMContentLoaded", () => {
      const guide = document.querySelector<HTMLElement>("[data-admin-session]");
      protectCachedPage();
      // The guide does not require a session. On failure use the guest menu.
      void loadAdminAccount().finally(() => {
        if (guide) guide.dataset.adminSession = "ready";
        delete document.documentElement.dataset.guidePending;
      });
    });
    // Only a running script may hide the public navigation.
    document.documentElement.dataset.guidePending = "";
  }
  if (document.currentScript?.hasAttribute("data-session-site")) {
    document.currentScript.removeAttribute("data-session-site");
    // A missing or rejected module cannot report its own startup failure.
    window.addEventListener(
      "load",
      () => {
        const pending = document.querySelector<HTMLElement>("#session-pending");
        if (pending && !pending.dataset.sessionState)
          pending.dataset.sessionState = "failed";
      },
      { once: true },
    );
  }
}
