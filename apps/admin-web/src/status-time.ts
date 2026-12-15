/** Formats a check time with its time zone, so a reader never has to guess
 * which zone a status time is in. The server renders UTC; the browser shows
 * the same instant again in the reader's own zone. An unreadable value is
 * returned unchanged rather than formatted as an invalid date. */
export function formatStatusTime(
  value: string,
  locale: string,
  timeZone?: string,
): string {
  const instant = new Date(value);
  if (Number.isNaN(instant.getTime())) return value;
  try {
    return instant.toLocaleString(locale, {
      ...(timeZone === undefined ? {} : { timeZone }),
      timeZoneName: "short",
    });
  } catch {
    // An unsupported locale or zone keeps the server's UTC rendering.
    return instant.toLocaleString("en", { timeZone: "UTC", timeZoneName: "short" });
  }
}
