import { formatStatusTime } from "../status-time.js";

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

export function timeZoneLabel(locale: string, date = new Date()) {
  return (
    new Intl.DateTimeFormat(locale, { timeZoneName: "short" })
      .formatToParts(date)
      .find((p) => p.type === "timeZoneName")?.value ?? ""
  );
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return "—";
  const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
  let index = 0;
  while (bytes >= 1024 && index < units.length - 1) {
    bytes /= 1024;
    index++;
  }
  return `${Number(bytes.toFixed(index === 0 || bytes >= 100 ? 0 : 1))} ${units[index]}`;
}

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
