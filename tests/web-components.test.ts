import { it, expect } from "vitest";
import {
  formatBytes,
  formatEngine,
  formatDate,
  timeZoneLabel,
} from "../apps/admin-web/src/browser/format.js";
import {
  statusBadge,
  statusIcon,
} from "../apps/admin-web/src/browser/status.js";
import {
  texErrorContext,
  texErrorHtml,
  texErrorKey,
} from "../apps/admin-web/src/browser/errors.js";
it("finds the explanation of an error in a generated file", () => {
  const note = " This file is generated from refs.bib. Correct the text there.";
  expect(texErrorKey("Missing $ inserted." + note)).toBe("Missing $ inserted.");
  expect(texErrorKey("Undefined control sequence. \\broken" + note)).toBe(
    "Undefined control sequence.",
  );
});
it("distinguishes zero from unavailable sizes and preserves unknown engines", () => {
  expect(formatBytes(null)).toBe("—");
  expect(formatBytes(0)).toBe("0 B");
  expect(formatBytes(475 * 1024)).toBe("475 KiB");
  expect(formatBytes(4.6 * 1024 ** 3)).toBe("4.6 GiB");
  expect(formatEngine("pdflatex")).toBe("pdfLaTeX");
  expect(formatEngine("custom")).toBe("custom");
});
it("uses local minutes in lists and details, with seconds only in logs", () => {
  const iso = "2026-12-25T04:32:11Z";
  expect(formatDate(iso, "ja")).toMatch(
    /^2026\/12\/2[45] \d{2}:\d{2}(?: [①②])?$/,
  );
  expect(formatDate(iso, "ja", "log")).toBe(
    formatDate(iso, "ja").replace(/(:\d{2})/, "$1:11"),
  );
  expect(formatDate(iso, "ja")).not.toContain(":11");
  expect(formatDate("invalid", "ja")).toBe("—");
});
it.each([
  ["Asia/Tokyo", "JST (GMT+9)", "JST (GMT+9)"],
  ["Asia/Seoul", "KST (GMT+9)", "KST (GMT+9)"],
  ["America/New_York", "EST (GMT-5)", "EDT (GMT-4)"],
  ["Europe/London", "GMT", "BST (GMT+1)"],
  ["America/Sao_Paulo", "GMT-3", "GMT-3"],
  ["UTC", "UTC", "UTC"],
])("names %s with its offset in every language", (zone, winter, summer) => {
  for (const locale of ["ja", "en", "ko", "zh-CN"]) {
    expect(timeZoneLabel(locale, new Date("2026-12-26T00:00:00Z"), zone)).toBe(
      winter,
    );
    expect(timeZoneLabel(locale, new Date("2026-07-01T00:00:00Z"), zone)).toBe(
      summer,
    );
  }
});
it("keeps labels and unexpected statuses out of markup", () => {
  expect(statusBadge('"><svg>', "<b>")).toContain("&lt;b&gt;");
  expect(statusBadge('"><svg>', "<b>")).not.toContain("<svg>");
  expect(statusIcon("partial")).not.toBe(statusIcon("succeeded"));
});
it("shows only the aligned, escaped TeX context next to a diagnostic", () => {
  const line = "l.84 <a> \\bad";
  const log = [
    "l.2 unrelated",
    "! undefined",
    line,
    " ".repeat(line.length) + "<img>",
  ].join("\r\n");
  expect(texErrorContext(log, 1)).toEqual({ read: "<a> \\bad", rest: "<img>" });
  expect(texErrorHtml(log, 1)).toContain("&lt;a&gt; <mark>\\bad</mark>");
  expect(texErrorHtml(log, 1)).not.toContain("<img>");
  expect(texErrorContext("! error\nl.84 text\nunrelated", 1)?.rest).toBe("");
  expect(texErrorHtml("\n".repeat(12) + log, 0)).toBe("");
  expect(texErrorHtml("! error", 0)).toBe("");
});
