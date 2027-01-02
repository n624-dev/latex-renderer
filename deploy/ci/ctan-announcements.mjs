import { spawnSync } from "node:child_process";
import { fileURLToPath, URL } from "node:url";
import { readCtanAtom, timestamp } from "./public-feed.mjs";

const reader = fileURLToPath(
  new URL("./ctan-announcements.py", import.meta.url),
);
const week = 7 * 86400000;

function validId(id) {
  return !(
    typeof id !== "string" ||
    id.length > 384 ||
    !/^[A-Za-z0-9][A-Za-z0-9_+.-]{0,127}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,3}$/.test(
      id,
    ) ||
    id.includes("..") ||
    id.includes(".@") ||
    id
      .split("@")[1]
      .split(".")
      .some((part) => part.startsWith("-") || part.endsWith("-"))
  );
}

function reference(id) {
  return "https://ctan.org/ctan-ann/id/" + id.replace("@", "%40");
}

function freshness(leads, now) {
  // CTAN generates the feed timestamp on request, even for old postings.
  const newest = Math.max(...leads.map(({ updated }) => Date.parse(updated)));
  return now - newest > week ? "stale" : "ok";
}

export async function collectCtanAnnouncements() {
  const response = await readCtanAtom();
  const now = Date.now();
  const base = {
    source: "ctan",
    checkedAt: new Date(now).toISOString(),
    coverage: "incomplete",
    leads: [],
  };
  const invalid = { ...base, status: "invalid" };
  const unavailable = { ...base, status: "unavailable" };
  if (response.status !== "ok")
    return response.status === "invalid" ? invalid : unavailable;

  try {
    const result = spawnSync("/usr/bin/python3", ["-I", "-B", "-S", reader], {
      input: response.data,
      cwd: "/",
      env: {},
      timeout: 3000,
      killSignal: "SIGKILL",
      maxBuffer: 32768,
    });
    if (result.error || result.signal) return unavailable;
    if (result.status !== 0 || result.stderr.length) return invalid;
    const [generated, rows] = JSON.parse(result.stdout.toString("utf8"));
    const generatedAt = timestamp(generated, now);
    if (!generatedAt) return invalid;
    const unique = new Map();
    for (const [id, value] of rows) {
      const updated = timestamp(value, Date.parse(generatedAt));
      if (
        !validId(id) ||
        !updated ||
        (unique.has(id) && unique.get(id).value !== value)
      )
        return invalid;
      unique.set(id, { value, updated });
    }
    const leads = [...unique.keys()].sort().map((id) => ({
      id,
      updated: unique.get(id).updated,
      reference: reference(id),
    }));
    return { ...base, status: freshness(leads, now), leads };
  } catch {
    return invalid;
  }
}

// Rebuild the daily projection even for injected collectors. No feed text,
// response metadata or unexpected fields may flow into the report.
export async function reviewCtanAnnouncements(
  collect = collectCtanAnnouncements,
) {
  const result = await collect();
  const invalid = { status: "invalid", coverage: "incomplete", leads: [] };
  const checkedAt = result?.checkedAt;
  if (
    result?.source !== "ctan" ||
    result.coverage !== "incomplete" ||
    typeof checkedAt !== "string" ||
    checkedAt.length !== 24 ||
    timestamp(checkedAt) !== checkedAt ||
    !Array.isArray(result.leads) ||
    result.leads.length > 64
  )
    return invalid;
  const { status } = result;
  if (status === "unavailable" && !result.leads.length)
    return { ...invalid, status };
  if (!["ok", "stale"].includes(status) || !result.leads.length) return invalid;

  const leads = [];
  const now = Date.parse(checkedAt);
  let previous = "";
  for (const row of result.leads) {
    const id = row?.id;
    const updated = row?.updated;
    if (
      !validId(id) ||
      id <= previous ||
      row.reference !== reference(id) ||
      typeof updated !== "string" ||
      updated.length !== 24 ||
      updated.startsWith("0") ||
      timestamp(updated, now) !== updated
    )
      return invalid;
    previous = id;
    leads.push({ id, updated, reference: reference(id) });
  }
  if (freshness(leads, now) !== status) return invalid;
  return { status, coverage: "incomplete", leads };
}
