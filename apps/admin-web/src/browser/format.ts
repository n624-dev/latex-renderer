import { escape } from "./html.js";

export {
  formatDate,
  timeZoneLabel,
  dateZone,
  localInputValue,
  inputZoneMark,
  formatBytes,
} from "@latex-renderer/shared/locale";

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

export function archiveTime(name: string) {
  const match =
    /^latex-renderer-(\d{4}-\d\d-\d\dT\d\d)-(\d\d)-(\d\d\.\d{3}Z)\.tar\.age$/.exec(
      name,
    );
  if (!match) return;
  const value = `${match[1]}:${match[2]}:${match[3]}`;
  if (
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value
  )
    return value;
}

/** Only the formatter's exact output is atomic. Keep translated text and
 * punctuation outside it, including in languages without surrounding spaces. */
export function dateHtml(
  date: string,
  render: (value: string) => string = (value) => value,
) {
  const message = render(date);
  if (!date || date === "—") return escape(message);
  return message
    .split(date)
    .map(escape)
    .join(`<time data-readout>${escape(date)}</time>`);
}
