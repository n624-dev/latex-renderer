import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { it, expect } from "vitest";
import { dateHtml } from "../apps/admin-web/src/browser/format.js";
import {
  displayLocales,
  displayTime,
  dateZone,
  localInputValue,
  timeZoneLabel,
} from "../packages/shared/src/locale.js";

const instant = "2026-12-30T17:34:56Z";
it.each(displayLocales)(
  "preserves log seconds and the repeated-hour mark inside translated prose in %s",
  (locale) => {
    const text = displayTime(
      "2026-11-01T05:30:56Z",
      locale,
      "America/New_York",
      "second",
    );
    if (!text) throw new Error("Missing date");
    expect(text).toContain("56");
    expect(text.endsWith(" ②")).toBe(true);
    expect(dateHtml(text, (date) => "<&" + date + ".")).toBe(
      `&lt;&amp;<time data-readout>${text}</time>.`,
    );
  },
);
it.each([
  ["Asia/Tokyo", "JST (GMT+9)"],
  ["Asia/Seoul", "KST (GMT+9)"],
  ["Asia/Jayapura", "GMT+9"],
  ["Asia/Yakutsk", "GMT+9"],
  ["Etc/GMT-9", "GMT+9"],
  ["+09:00", "GMT+9"],
] as const)("labels fixed and regional +9 in %s", (zone, label) => {
  expect(displayTime(instant, "ja", zone)).toBe("2026/12/31 02:34");
  expect(displayTime(instant, "ja", zone, "second")).toBe(
    "2026/12/31 02:34:56",
  );
  expect(dateZone("ja", zone)).toBe("日時は" + label);
  expect(dateZone("ko", zone)).toBe("시간대 " + label);
  for (const locale of displayLocales) {
    expect(timeZoneLabel(locale, new Date(instant), zone)).toBe(label);
  }
});
it("preserves the local calendar, input value and locale ordering", () => {
  expect(displayTime(instant, "en", "UTC")?.replace(/\s/g, " ")).toBe(
    "12/30/2026, 05:34 PM",
  );
  expect(displayTime("2026-12-31", "ja", "America/New_York", "day")).toBe(
    "2026/12/31",
  );
  expect(localInputValue(new Date(2026, 11, 31, 2, 34, 56))).toBe(
    "2026-12-31T02:34",
  );
  for (const lang of displayLocales) {
    expect(dateZone(lang, "UTC")).toMatch(/^[^{}]+UTC$/);
    expect(displayTime(instant, lang, "UTC")).toContain("2026");
    expect(displayTime(instant, lang, "UTC")).not.toMatch(/UTC|GMT|:56/);
  }
});
it("distinguishes the repeated hour and preserves regional offset names", () => {
  const zone = "America/New_York";
  expect(dateZone("en", zone)).toBe("Times in ① EST (GMT-5), ② EDT (GMT-4)");
  expect(displayTime("2026-11-01T05:30Z", "ja", zone)).toBe(
    "2026/11/01 01:30 ②",
  );
  expect(displayTime("2026-11-01T06:30Z", "ja", zone)).toBe(
    "2026/11/01 01:30 ①",
  );
  expect(timeZoneLabel("de", new Date("2026-07-15"), "Europe/Berlin")).toBe(
    "MESZ (GMT+2)",
  );
});

// Exclude wire serialization, duration counters, TeX selectors and raw JSON.
// Include server HTML and scripts outside the admin-web browser entry points.
const inlineDates = [
  /\$\{[\w.]+(?:At|_at)\}|(?:textContent|innerText|innerHTML)\s*=\s*[\w.]+(?:At|_at)\s*;/,
  /\bDateTimeFormat\b|\btoLocale(?:Date|Time)?String\b|\bto(?:Date|Time|UTC|GMT)String\s*\(/,
  /\bget(?:UTC)?(?:FullYear|Year|Month|Date|Day|Hours|Minutes|Seconds|Milliseconds)\s*\(/,
  /\btoISOString\s*\(\s*\)\s*\.\s*(?:slice|substring|substr|split|replace)\b/,
  /\b(?:iso|timestamp|date|\w+(?:At|_at|Date|Time))\s*\.\s*(?:(?:slice|substring|substr)\(\s*(?:0\s*,\s*(?:10|16|19)|11)\b|split\(["']T["']\))/i,
  /\$\{[^}\n]*\.toISOString\(\)\}|(?:innerText|textContent|innerHTML)\s*=\s*[^;\n]*\.toISOString\(\)/,
  /\$\{(?:year|yyyy|month|mm|day|dd|hours?|hh)\}[-/:.]\$\{/i,
];
it.each([
  "cell.textContent=row.createdAt;",
  "date.toLocaleString()",
  'Intl.DateTimeFormat("ja")',
  "iso.slice(11,16)",
  "d.getUTCHours()",
  'when.toISOString().replace("T"," ")',
  "${year}/${month}/${day}",
  "<time>${d.toISOString()}</time>",
])("flags inline formatting %s", (code) =>
  expect(inlineDates.some((rule) => rule.test(code))).toBe(true),
);
it("keeps handwritten formats out of screen code", () => {
  const files = [
    "packages/client-core/src/personal-fonts.ts",
    ...readdirSync("apps/public-web")
      .filter((name) => /\.(?:[cm]?[jt]sx?|html)$/.test(name))
      .map((name) => join("apps/public-web", name)),
    "deploy/scripts/server-setup-browser.ts",
    "deploy/scripts/server-setup-assets.mjs",
    "apps/public-mcp-gateway/src/browser-consent.ts",
  ];
  for (const directory of [
    "apps/admin-web/src",
    "packages/setup-web/src",
    "apps/remote-mcp/src",
  ]) {
    for (const file of readdirSync(directory, {
      recursive: true,
      encoding: "utf8",
    })) {
      if (
        /\.(?:[cm]?[jt]sx?|html)$/.test(file) &&
        (directory !== "apps/remote-mcp/src" ||
          /consent|browser|page/.test(file))
      )
        files.push(join(directory, file));
    }
  }
  const failures = files.flatMap((path) => {
    const code = readFileSync(path, "utf8");
    return inlineDates.flatMap((rule) => {
      const match = rule.exec(code);
      return match ? [path + " " + match[0]] : [];
    });
  });
  expect(failures).toEqual([]);
});
