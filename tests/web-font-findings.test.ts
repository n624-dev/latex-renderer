import { defined } from "./helpers/assert-defined.js";
import { expect, it } from "vitest";
import { fontFindings } from "../apps/admin-web/src/browser/app/font-findings.js";
import { english } from "../apps/admin-web/src/app-english.js";
import { fontCheckFixture, own, shared } from "./fixtures/fonts.js";

const sample = "A字e\u0301";
const display = (report: unknown) => fontFindings(report, "lualatex", sample);

it("binds conflicts to the item's own positions and keeps markup and private evidence out", () => {
  const report = fontCheckFixture();
  const candidate = defined(report.candidates[0]);
  report.candidates.push({
    ...candidate,
    id: shared.id,
    filename: "Unrelated.otf",
  });
  candidate.face.family = "<img src=x>";
  const html = display(report);
  expect(html).toContain("&lt;img src=x&gt;");
  expect(html).toContain(own.filename);
  expect(html).toContain(english.fontSelected);
  expect(html).toContain(english.fontChoose);
  expect(html).not.toMatch(/<img|private-origin|Unrelated|a{64}|A字/);
  expect(html).toContain("unicode-math");
  expect(html).toContain(english.fontTexAdvice);
  expect(html).toContain("U+5B57");
  expect(html).toContain("U+0065, U+0301");
});

it("keeps missing metrics generic and legacy replies free of inferred guidance", () => {
  const report = fontCheckFixture();
  defined(report.diagnosis).items[2] = { state: "tex_environment" };
  expect(display(report)).toContain(english.fontTexAdvice);
  expect(display(report)).not.toContain("unicode-math");
  expect(display({ ...report, diagnosis: undefined })).toBe(
    `<p>${english.fontNoDiagnosis}</p>`,
  );
  expect(
    display({
      ...report,
      unavailable: [own.id],
      selectionIssues: [{ id: own.id, reason: "disabled" }],
    }),
  ).toContain(english.disabled);
});

it("rejects mismatched, unsolicited and malformed evidence", () => {
  const report = fontCheckFixture();
  expect(() => fontFindings(report, "xelatex", sample)).toThrow();
  expect(() => fontFindings(report, "lualatex", "")).toThrow();
  expect(() => fontFindings(report, "lualatex", "abc")).toThrow();
  expect(() => display({ ...report, candidates: [] })).toThrow();
  const finding = defined(defined(report.diagnosis).items[2]);
  for (const guidance of [
    { action: "select", candidate: 0 },
    { action: "acquire" },
    { action: "tex_environment", packageId: "../private" },
  ]) {
    Object.assign(finding, { guidance });
    expect(() => display(report)).toThrow();
  }
  defined(report.diagnosis).items.pop();
  expect(() => display(report)).toThrow();
});
