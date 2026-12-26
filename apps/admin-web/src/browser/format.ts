import { formatStatusTime } from "../status-time.js";

export { timeZoneLabel } from "../status-time.js";

export function formatDate(
  value: string | null | undefined,
  locale: string,
  mode: "detail" | "list" = "detail",
) {
  if (!value) return "—";
  if (mode === "detail") return formatStatusTime(value, locale) ?? "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString(locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export { formatBytes } from "@latex-renderer/shared/locale";

const engines = new Map([
  ["lualatex", "LuaLaTeX"],
  ["pdflatex", "pdfLaTeX"],
  ["xelatex", "XeLaTeX"],
  ["platex", "pLaTeX"],
  ["uplatex", "upLaTeX"],
]);
export function formatEngine(name: string) {
  return engines.get(name) ?? name;
}
