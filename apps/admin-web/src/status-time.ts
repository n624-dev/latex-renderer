// Browsers disagree on these names, or give only the offset.
const zoneNames = new Map([
  ["Asia/Tokyo", "JST"],
  ["Asia/Seoul", "KST"],
]);

/** Names a time zone with its offset, such as `JST (GMT+9)`. Zones without a
 * common short name show the offset alone. */
export function timeZoneLabel(
  locale: string,
  date = new Date(),
  timeZone?: string,
): string {
  const part = (language: string, timeZoneName: "short" | "shortOffset") =>
    new Intl.DateTimeFormat(language, {
      ...(timeZone === undefined ? {} : { timeZone }),
      timeZoneName,
    })
      .formatToParts(date)
      .find(({ type }) => type === "timeZoneName")?.value ?? "";
  const zone = new Intl.DateTimeFormat(locale, {
    ...(timeZone === undefined ? {} : { timeZone }),
  }).resolvedOptions().timeZone;
  // English regions name the zones that they use themselves.
  const name =
    zoneNames.get(zone) ??
    [locale, "en-US", "en-GB", "en-AU", "en-IN"]
      .map((language) => part(language, "short"))
      .find((value) => value && !/\d/.test(value));
  const offset = part("en", "shortOffset");
  if (!name) return offset;
  return /^(?:GMT|UTC)$/.test(name) ? name : `${name} (${offset})`;
}

/** Formats a check time with its time zone, so a reader never has to guess
 * which zone a status time is in. The server renders UTC; the browser shows
 * the same instant again in the reader's own zone. Returns undefined for an
 * unreadable value or an unsupported locale or zone. */
export function formatStatusTime(
  value: string,
  locale: string,
  timeZone?: string,
  precision: "minute" | "second" = "second",
): string | undefined {
  const instant = new Date(value);
  if (Number.isNaN(instant.getTime())) return undefined;
  try {
    const label = timeZoneLabel(locale, instant, timeZone);
    return new Intl.DateTimeFormat(locale, {
      ...(timeZone === undefined ? {} : { timeZone }),
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "numeric",
      ...(precision === "second" && { second: "numeric" }),
      timeZoneName: "short",
    })
      .formatToParts(instant)
      .map(({ type, value }) => (type === "timeZoneName" ? label : value))
      .join("");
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
