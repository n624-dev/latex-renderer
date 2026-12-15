/** Formats a check time with its time zone, so a reader never has to guess
 * which zone a status time is in. The server renders UTC; the browser shows
 * the same instant again in the reader's own zone. Returns undefined for an
 * unreadable value or an unsupported locale or zone. */
export function formatStatusTime(
  value: string,
  locale: string,
  timeZone?: string,
): string | undefined {
  const instant = new Date(value);
  if (Number.isNaN(instant.getTime())) return undefined;
  try {
    return instant.toLocaleString(locale, {
      ...(timeZone === undefined ? {} : { timeZone }),
      timeZoneName: "short",
    });
  } catch {
    return undefined;
  }
}

interface StatusTimeElement {
  dateTime: string;
  textContent: string | null;
}

/** Shows each server-rendered status time in the reader's own time zone, with
 * its label. A time that cannot be formatted keeps the server's UTC text. */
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
