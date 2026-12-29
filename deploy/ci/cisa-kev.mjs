import { collectPublicJson } from "./public-feed.mjs";

const source = "cisa-kev";

function validDay(day) {
  return (
    typeof day === "string" &&
    /^\d{4}-\d\d-\d\d$/.test(day) &&
    Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().startsWith(day)
  );
}

function normalize(catalog, now) {
  const { dateReleased, count, vulnerabilities } = catalog ?? {};
  if (
    typeof dateReleased !== "string" ||
    !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?Z$/.test(
      dateReleased,
    ) ||
    !validDay(dateReleased.slice(0, 10)) ||
    Date.parse(dateReleased) > now ||
    !Array.isArray(vulnerabilities) ||
    !vulnerabilities.length ||
    count !== vulnerabilities.length ||
    count > 50_000
  )
    return null;

  const entries = new Map();
  for (const row of vulnerabilities) {
    const { cveID, dateAdded, dueDate } = row ?? {};
    if (
      typeof cveID !== "string" ||
      !/^CVE-\d{4}-\d{4,19}$/.test(cveID) ||
      !validDay(dateAdded) ||
      !validDay(dueDate) ||
      dateAdded > dateReleased.slice(0, 10) ||
      dueDate < dateAdded
    )
      return null;
    // Keep a real row, preferring earliest inclusion then earliest deadline.
    const old = entries.get(cveID);
    if (
      !old ||
      dateAdded < old.dateAdded ||
      (dateAdded === old.dateAdded && dueDate < old.dueDate)
    )
      entries.set(cveID, { cveID, dateAdded, dueDate });
  }
  return {
    dateReleased,
    count: entries.size,
    vulnerabilities: [...entries.keys()].sort().map((id) => entries.get(id)),
  };
}

// Investigation leads only. Never infer image impact or authorize a fix here.
export async function collectCisaKev(previous) {
  const cached =
    previous?.source === source && previous.status === "ok"
      ? normalize(previous, Date.now())
      : null;
  const etag = cached ? previous.etag : null;
  const result = await collectPublicJson(source, etag);
  const now = Date.now();
  const metadata = { source, checkedAt: new Date(now).toISOString() };
  if (result.status === "unchanged" && cached)
    return { ...metadata, status: "ok", etag, revalidated: true, ...cached };
  if (result.status !== "ok") return { ...metadata, ...result };
  const catalog = normalize(result.data, now);
  if (!catalog) return { ...metadata, status: "invalid" };
  return {
    ...metadata,
    status: "ok",
    etag: result.etag,
    revalidated: false,
    ...catalog,
  };
}
