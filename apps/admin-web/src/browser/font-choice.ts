import type {
  fontDetailSchema,
  fontSummarySchema,
} from "@latex-renderer/contracts";
import { formatEngine, formatBytes } from "./format.js";
import { escape } from "./html.js";

export type FontDetail = ReturnType<typeof fontDetailSchema.parse>;
export type FontItem = ReturnType<typeof fontSummarySchema.parse> & {
  faces?: Pick<FontDetail["faces"][number], "family" | "style">[];
  engines?: string[] | undefined;
};
export type FontPage = { items: FontItem[]; nextCursor: string | null };
export const fontsPath = "/app/api/v1/fonts";
export const fontPageUrl = (cursor = "") =>
  fontsPath +
  "?includeFaces=true" +
  (cursor ? "&cursor=" + encodeURIComponent(cursor) : "");
export function faceNames(font: Pick<FontItem, "faces" | "family">) {
  return (
    font.faces?.map((face) => face.family + " " + face.style).join(", ") ||
    font.family
  );
}
type Translate = (
  key:
    | "extraFonts"
    | "fontRequirement"
    | "fontEmpty"
    | "fontUnavailable"
    | "fontUnknown"
    | "fontMore"
    | "fontLoadError"
    | "fontPrivate"
    | "fontShared"
    | "fontConflict",
) => string;
export const engineNames = (font: Pick<FontItem, "engines">, t: Translate) =>
  font.engines === undefined
    ? t("fontUnknown")
    : font.engines.map(formatEngine).join(" / ") || t("fontUnavailable");

export function fontChoice(
  root: HTMLDetailsElement,
  engine: HTMLSelectElement,
  read: (url: string) => Promise<unknown>,
  t: Translate,
  inherited?: () => Promise<{
    fontIds: string[];
    fontEngines?: Record<string, string[]>;
  }>,
) {
  const panel = document.createElement("div");
  panel.className = "stack";
  panel.innerHTML = `<p class="muted small">${escape(t("fontRequirement"))}</p><div class="font-options"></div><p role="status"></p><button class="btn" type="button" hidden>${escape(t("fontMore"))}</button><a class="link" href="/app/fonts/" target="_blank" rel="noopener">${escape(t("extraFonts"))}</a>`;
  root.append(panel);
  const list = panel.querySelector("div") as HTMLDivElement,
    status = panel.querySelector("[role=status]") as HTMLElement,
    more = panel.querySelector("button") as HTMLButtonElement;
  const items = new Map<string, FontItem>(),
    inputs = new Map<string, HTMLInputElement>();
  let original: string[] = [],
    inheritedEngines: Record<string, string[]> = {},
    cursor = "",
    started = false,
    failed = false;
  function checked() {
    return [...inputs].filter(([, input]) => input.checked).map(([id]) => id);
  }
  function compatible(item: FontItem) {
    return (
      item.state === "ready" &&
      (item.engines ?? ["lualatex", "xelatex"]).includes(engine.value)
    );
  }
  function changed(ids: string[]) {
    return (
      ids.length !== original.length || ids.some((id) => !original.includes(id))
    );
  }
  function problem(ids: string[]) {
    if (!ids.length) return "";
    if (!["lualatex", "xelatex"].includes(engine.value))
      return t("fontRequirement");
    const unchanged = !changed(ids);
    let size = 0;
    const names = new Set<string>();
    for (const id of ids) {
      const item = items.get(id);
      if (unchanged) {
        const engines = item?.engines ?? inheritedEngines[id];
        if (engines && !engines.includes(engine.value))
          return t("fontUnavailable") + ": " + t("fontRequirement");
        continue;
      }
      if (!item || !compatible(item))
        return t("fontUnavailable") + ": " + t("fontRequirement");
      const filename = item.filename.toLowerCase();
      if (names.has(filename)) return t("fontConflict");
      names.add(filename);
      size += item.size;
    }
    return ids.length > 16 || size > 64 * 1024 ** 2 ? t("fontRequirement") : "";
  }
  function update() {
    const ids = checked();
    for (const [id, input] of inputs) {
      const item = items.get(id);
      input.disabled = !input.checked && (!item || !compatible(item));
    }
    status.textContent =
      problem(ids) ||
      (failed
        ? t("fontLoadError")
        : started && !inputs.size && !more.disabled && !cursor
          ? t("fontEmpty")
          : "");
    const summary = root.querySelector("summary");
    if (summary && panel.parentNode)
      summary.textContent =
        t("extraFonts") + (ids.length ? ` (${ids.length})` : "");
  }
  function add(id: string, item?: FontItem) {
    if (item) items.set(id, item);
    const label = document.createElement("label");
    label.className = "check";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.value = id;
    input.checked = inputs.get(id)?.checked ?? original.includes(id);
    input.onchange = update;
    const span = document.createElement("span");
    span.textContent = item ? faceNames(item) : id;
    label.append(input, span);
    const note = (parent: HTMLElement, value: string) => {
      const text = document.createElement("small");
      text.textContent = value;
      parent.append(text);
    };
    if (item) {
      note(span, item.filename);
      const version = document.createElement("span");
      version.textContent = item.version;
      note(version, item.licenseName);
      const scope = document.createElement("span");
      scope.textContent = t(
        item.scope === "private" ? "fontPrivate" : "fontShared",
      );
      note(
        scope,
        item.state === "ready" ? engineNames(item, t) : t("fontUnavailable"),
      );
      label.append(version, scope);
      note(label, formatBytes(item.size));
    } else note(span, t("fontUnavailable"));
    const previous = inputs.get(id);
    if (previous) previous.parentElement?.replaceWith(label);
    else list.append(label);
    inputs.set(id, input);
  }
  let pending: Promise<void> | undefined;
  function load() {
    return (pending ??= loadPage().finally(() => {
      pending = undefined;
    }));
  }
  async function loadPage() {
    more.disabled = true;
    panel.setAttribute("aria-busy", "true");
    try {
      if (!started) {
        const pinned = await inherited?.();
        original = pinned?.fontIds ?? [];
        inheritedEngines = pinned?.fontEngines ?? {};
        started = true;
        for (const id of original) add(id);
        if (!root.open && pinned?.fontEngines) return;
      }
      const page = (await read(fontPageUrl(cursor))) as FontPage;
      if (!panel.parentNode) return;
      for (const item of page.items)
        if (item.state === "ready" || original.includes(item.id))
          add(item.id, item);
      update();
      if (!cursor) {
        await Promise.all(
          original
            .filter((id) => !items.has(id))
            .map(async (id) => {
              try {
                const detail = (await read(
                  fontsPath + "/" + encodeURIComponent(id),
                )) as FontDetail;
                add(id, { ...detail, family: detail.faces[0]?.family ?? "" });
              } catch {
                /* A disabled shared version may only be visible by ID. */
              }
            }),
        );
      }
      cursor = page.nextCursor ?? "";
      more.hidden = !cursor;
      failed = false;
    } catch {
      failed = true;
      more.hidden = false;
    } finally {
      more.disabled = false;
      panel.removeAttribute("aria-busy");
      update();
    }
  }
  more.onclick = () => void load();
  root.ontoggle = () => {
    if (root.open && (!started || (!items.size && !cursor)) && !more.disabled)
      void load();
  };
  engine.addEventListener("change", update);
  return {
    async prepareSelection() {
      if (!started || pending) await load();
      if (!started) {
        root.open = true;
        return false;
      }
      return true;
    },
    selection() {
      const ids = checked();
      if (problem(ids)) {
        root.open = true;
        update();
        status.tabIndex = -1;
        status.focus();
        return null;
      }
      return changed(ids) ? { fontIds: ids } : {};
    },
    dispose() {
      engine.removeEventListener("change", update);
      root.ontoggle = null;
      panel.remove();
    },
  };
}
