import { expect } from "vitest";
import type { Page } from "playwright";
import { browserSettings } from "./browser-engine.js";

// DOMRect coordinates can carry floating-point noise when subtracted.
// Keep precision finer than a browser layout unit (1/64 or 1/60 CSS px).
export function cssPixels(value: number) {
  return Math.round(value * 1000) / 1000;
}

export async function checkLayout(page: Page) {
  // Firefox never settles this promise in a page without JavaScript.
  if (!(await page.evaluate(() => document.fonts.status === "loaded")))
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
  const issues = await page.evaluate((touch) => {
    const found: string[] = [];
    const root = document.documentElement;
    if (root.scrollWidth > root.clientWidth)
      found.push(`page width ${root.scrollWidth} > ${root.clientWidth}`);
    const visible = (selector: string) =>
      [...document.querySelectorAll<HTMLElement>(selector)].filter(
        (el) =>
          el.getClientRects().length &&
          getComputedStyle(el).visibility === "visible",
      );
    const report = (el: Element, reason: string) =>
      found.push(`${reason} in ${el.outerHTML.slice(0, 120)}`);
    const right = (el: Element) => {
      const style = getComputedStyle(el);
      return (
        el.getBoundingClientRect().right -
        parseFloat(style.paddingRight) -
        parseFloat(style.borderRightWidth)
      );
    };
    for (const row of visible(
      "main .head, main .sec-head, main table.list, main .pager, .editor-header, .login-panel h1, .docs-main h1",
    )) {
      const parent = row.parentElement;
      const box = row.getBoundingClientRect();
      if (!parent || !box.width) continue;
      // Side-by-side columns each have their own edge.
      if (
        getComputedStyle(parent).display === "block" &&
        Math.abs(right(parent) - box.right) > 2
      )
        report(row, `right edge ${box.right} expected ${right(parent)}`);
      const title = row.querySelector("h1,h2");
      const peer =
        row.querySelector(":scope > .actions") ??
        row.querySelector(":scope > .btn, :scope > a");
      if (!title || !peer || !title.getClientRects().length) continue;
      const a = title.getBoundingClientRect(),
        b = peer.getBoundingClientRect();
      // Wrapped actions start a new row on a phone.
      if (!b.width || !b.height || b.top >= a.bottom) continue;
      if (b.left < a.right - 1) report(peer, "overlaps the title");
      const style = getComputedStyle(title);
      const line =
        a.top + parseFloat(style.paddingTop) + parseFloat(style.lineHeight) / 2;
      const first = peer.matches(".actions")
        ? [...peer.children].find((c) => c.getBoundingClientRect().height > 0)
        : peer;
      if (!first) continue;
      const action = first.getBoundingClientRect();
      if (Math.abs(line - action.top - action.height / 2) > 3)
        report(title, "first line and action are not centred");
      if (
        Math.abs(
          right(row) - b.right - parseFloat(getComputedStyle(peer).marginRight),
        ) > 2
      )
        report(peer, "action misses right edge");
    }
    if (touch || innerWidth <= 720) {
      // The phone stylesheet stretches a title link over its whole row.
      if (innerWidth <= 720)
        for (const link of visible(".list .main a, .list .main label")) {
          const row = link.closest("tr");
          if (
            !row ||
            row.getBoundingClientRect().height < 44 ||
            getComputedStyle(link, "::after").position !== "absolute"
          )
            report(link, "small row target");
        }
      for (const el of visible(
        "button, .btn, .button, summary, select, textarea, input:not([type=hidden],[type=file],[type=checkbox],[type=radio]), label.check, .group a, .tabs a, .auth .links a, .brand, .item, .crumb, .sec-head > a, .sec-head .actions > a, #storage-rows input",
      )) {
        const box = el.getBoundingClientRect();
        if (box.width < 43.99 || box.height < 43.99)
          report(el, `target ${box.width} × ${box.height}`);
      }
    }
    return found;
  }, browserSettings().hasTouch);
  expect(
    issues,
    `${page.url()} at ${page.viewportSize()?.width ?? 0}px`,
  ).toEqual([]);
}

export async function checkConsentLayout(page: Page) {
  for (const width of [320, 1200]) {
    await page.setViewportSize({ width, height: 800 });
    await checkLayout(page);
  }
}

export async function checkMenu(page: Page) {
  const toggle = page.locator(".top .menu > summary, #editor-more > summary");
  await toggle.press("Enter");
  const open = page.locator(".top .menu[open], #editor-more[open]");
  await open.waitFor();
  await page.keyboard.press("Tab");
  expect(await open.locator(":focus").count()).toBe(1);
  await checkLayout(page);
  await page.keyboard.press("Escape");
  await open.waitFor({ state: "hidden" });
  expect(
    await toggle.evaluate(
      (el) =>
        el === document.activeElement &&
        getComputedStyle(el).outlineStyle !== "none",
    ),
  ).toBe(true);
}
