import { displayTime as formatStatusTime } from "@latex-renderer/shared/locale";
export { formatStatusTime };
interface StatusTimeElement {
  dateTime: string;
  textContent: string | null;
}

/** Shows each server-rendered status time in the reader's own time zone, using
 * the page legend. A time that cannot be formatted keeps the server's UTC text. */
export function localizeStatusTimes(
  root: { querySelectorAll(selector: string): Iterable<StatusTimeElement> },
  locale: string,
  timeZone?: string,
): void {
  for (const time of root.querySelectorAll("time[data-local-time][datetime]")) {
    const text = formatStatusTime(time.dateTime, locale, timeZone);
    if (text !== undefined) time.textContent = text;
  }
}
