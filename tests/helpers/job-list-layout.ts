import type { Locator } from "playwright";
import { expect } from "vitest";
import { displayTime } from "../../packages/shared/src/locale.js";
import {
  checkSingleLine,
  checkTextReflow,
  cssPixels,
} from "./browser-layout.js";

export const longDocument = "Integration".repeat(12) + ".tex";

export async function checkJobListLayout(
  rows: Locator,
  locale: "en" | "ja",
  view: "jobs" | "overview" | "recent" | "history" | "source",
) {
  const page = rows.page();
  const zone = await page.evaluate(
    () => Intl.DateTimeFormat().resolvedOptions().timeZone,
  );
  const date = displayTime("2026-01-01T00:00:00Z", locale, zone);
  const actions = view === "jobs" || view === "history";
  const admin = view === "jobs" || view === "overview";
  await rows.nth(1).waitFor();
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    const short = rows.first();
    const long = rows.nth(1);
    await checkTextReflow(long.locator(".main"));
    if (view !== "source") await checkSingleLine(short.locator(".main a"));
    for (const row of [short, long]) {
      const when = row.locator(".when");
      await checkSingleLine(when);
      await checkTextReflow(when);
      expect((await when.innerText()).replace(/\s/g, " ")).toBe(
        date?.replace(/\s/g, " "),
      );
    }
    const measure = (row: Locator) =>
      row.evaluate((tr) => {
        const box = (selector: string) => {
          const node = tr.querySelector(selector);
          if (!node) throw new Error("Missing " + selector);
          const { left, right, top, bottom, width, height } =
            node.getBoundingClientRect();
          return { left, right, top, bottom, width, height };
        };
        return {
          rowWidth: tr.getBoundingClientRect().width,
          title: box(".main"),
          date: box(".when"),
          controls: [".act summary", ".pick label"]
            .filter((selector) => tr.querySelector(selector))
            .map(box),
          text: tr.querySelector(".main a")?.firstChild?.textContent,
        };
      });
    const first = await measure(short);
    const last = await measure(long);
    expect(first.text).toBe("main.tex");
    expect(last.text).toBe(longDocument);
    expect(last.title.left).toBe(first.title.left);
    if (width === 1280) {
      expect(last.date.left).toBe(first.date.left);
      expect(last.date.left).toBeGreaterThanOrEqual(last.title.right);
      expect(last.title.top).toBe(last.date.top);
      continue;
    }
    expect(cssPixels(last.date.top - last.title.bottom)).toBeGreaterThanOrEqual(
      0,
    );
    const reserved = (actions ? 36 : 0) + (view === "jobs" ? 44 + 10 : 0);
    expect(last.title.width).toBeGreaterThanOrEqual(
      last.rowWidth - reserved - 1,
    );
    if (admin && width === 320)
      expect(
        cssPixels(first.date.top - first.title.bottom),
      ).toBeGreaterThanOrEqual(0);
    else {
      expect(first.date.top).toBeLessThan(first.title.bottom);
      expect(first.date.left).toBeGreaterThanOrEqual(first.title.right);
    }
    expect(last.controls).toHaveLength(view === "jobs" ? 2 : actions ? 1 : 0);
    for (const [index, control] of last.controls.entries()) {
      expect(control.left).toBe(first.controls[index]?.left);
      expect(control.top).toBeLessThan(last.title.top + 24);
      expect(control.bottom).toBeGreaterThan(last.title.top);
      expect(control.width).toBeGreaterThanOrEqual(44);
      expect(control.height).toBeGreaterThanOrEqual(44);
      if (index === 0)
        expect(control.left).toBeGreaterThanOrEqual(last.title.right);
      else expect(control.right).toBeLessThanOrEqual(last.title.left);
    }
  }
}
