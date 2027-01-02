import { expect } from "vitest";
import type { Locator, Page } from "playwright";
import { browserSettings } from "./browser-engine.js";

/** Check the visible translation surface, including controls inside scrollable panels. */
export async function checkTextReflow(
  panel: Locator,
  { stackedValues = false } = {},
) {
  await panel.waitFor();
  const issues = await panel.evaluate(async (root, stacked) => {
    await document.fonts.ready;
    const width = document.documentElement.clientWidth;
    const failures: string[] = [];
    if (document.documentElement.scrollWidth > width) failures.push("page");
    for (const node of [
      root,
      ...root.querySelectorAll(
        "h2,h3,p,dt,dd,summary,label,button,a,li,.state",
      ),
    ]) {
      const box = node.getBoundingClientRect();
      if (!box.width || !box.height) continue;
      if (
        stacked &&
        node.matches(".kv dt") &&
        node.nextElementSibling &&
        node.nextElementSibling.getBoundingClientRect().top < box.bottom - 1
      )
        failures.push("value beside " + node.textContent);
      if (
        box.left < -1 ||
        box.right > width + 1 ||
        (node.clientWidth && node.scrollWidth > node.clientWidth + 1)
      )
        failures.push(
          `${node.tagName} ${node.getAttribute("class") ?? ""} edges ${box.left}–${box.right}, scroll/client ${node.scrollWidth}/${node.clientWidth}`,
        );
    }
    return failures;
  }, stackedValues);
  expect(
    issues,
    `${panel.page().url()} at ${panel.page().viewportSize()?.width}px`,
  ).toEqual([]);
}

/** Compare the first text lines so wrapping does not mask a raised badge. */
export async function checkStatusAlignment(row: Locator, neighbour: string) {
  const offset = await row.evaluate(async (node, selector) => {
    await document.fonts.ready;
    function middle(query: string) {
      const field = node.querySelector(query);
      if (!field) throw new Error("Missing field " + query);
      const range = document.createRange();
      range.selectNodeContents(field);
      const first = range.getClientRects()[0];
      if (!first) throw new Error("Missing text " + query);
      return (first.top + first.bottom) / 2;
    }
    return Math.abs(middle(":scope > .state > span") - middle(selector));
  }, neighbour);
  expect(offset, row.toString()).toBeLessThanOrEqual(2);
}

/** A connection notice must reserve its own space even on a long page. */
export async function checkInlineNotice(notice: Locator, content: Locator) {
  await checkTextReflow(notice);
  expect(await notice.evaluate((node) => getComputedStyle(node).position)).toBe(
    "static",
  );
  const box = await notice.boundingBox();
  const body = await content.boundingBox();
  if (!box || !body) throw new Error("Missing notice or page content");
  expect(box.y + box.height).toBeLessThanOrEqual(body.y + 0.5);
}

/** Measure the reset text itself. A full-width button can still centre its label. */
export async function checkResetErrorLayout(dialog: Locator) {
  const notice = dialog.locator(
    '.dialog-error > .notice.bad[data-icon="failure"]',
  );
  expect(await notice.isVisible()).toBe(true);
  for (const width of [1280, 390, 320]) {
    await dialog.page().setViewportSize({ width, height: 844 });
    await checkTextReflow(dialog);
    await checkInlineNotice(notice, dialog.locator(".dialog-actions"));
    const layout = await notice.evaluate((box) => {
      const form = box.closest("form");
      const field = form?.querySelector(
        "input[name=value], select[name=country]",
      );
      const reset = form?.querySelector(
        "[data-config-reset], #tex-country-clear",
      );
      const cancel = form?.querySelector("[data-dialog-cancel]");
      const submit = form?.querySelector("button[type=submit]");
      const body = box.firstElementChild;
      if (!field || !reset || !cancel || !submit || !body)
        throw new Error("Missing reset dialog controls or error body");
      const range = document.createRange();
      range.selectNodeContents(reset);
      const label = range.getBoundingClientRect();
      range.selectNodeContents(body);
      const text = range.getBoundingClientRect();
      const input = field.getBoundingClientRect();
      const link = reset.getBoundingClientRect();
      const frame = box.getBoundingClientRect();
      const back = cancel.getBoundingClientRect();
      const action = submit.getBoundingClientRect();
      const stacked = back.bottom < action.top;
      const style = getComputedStyle(box);
      const icon = getComputedStyle(box, "::before");
      // The generated icon has no DOM rectangle. Its flex slot starts at the
      // content edge and the text must leave room for the icon and its gap.
      const x =
        frame.left +
        parseFloat(style.borderLeftWidth) +
        parseFloat(style.paddingLeft);
      const y =
        frame.top +
        parseFloat(style.borderTopWidth) +
        parseFloat(style.paddingTop) +
        parseFloat(icon.marginTop);
      const size = parseFloat(icon.width);
      const firstLine =
        body.getBoundingClientRect().top +
        parseFloat(getComputedStyle(body).lineHeight) / 2;
      return {
        leftOffsets: [link.left, label.left, frame.left].map((left) =>
          Math.abs(left - input.left),
        ),
        rightOffsets: [frame.right, action.right].map((right) =>
          Math.abs(right - input.right),
        ),
        iconVisible:
          icon.maskImage !== "none" &&
          icon.content !== "none" &&
          icon.display !== "none" &&
          icon.visibility === "visible" &&
          Number(icon.opacity) > 0 &&
          size > 0 &&
          parseFloat(icon.height) > 0,
        textInside:
          text.width > 0 &&
          text.top > frame.top &&
          text.bottom < frame.bottom &&
          text.right < frame.right,
        textGap: text.left - x - size,
        columnGap: parseFloat(style.columnGap),
        iconOffset: Math.abs(y + parseFloat(icon.height) / 2 - firstLine),
        verticalGaps: [
          link.top - input.bottom,
          frame.top - link.bottom,
          Math.min(back.top, action.top) - frame.bottom,
        ],
        ordered: stacked
          ? Math.abs(back.right - action.right) <= 1
          : back.right < action.left && Math.abs(back.top - action.top) <= 1,
      };
    });
    expect(
      Math.max(...layout.leftOffsets, ...layout.rightOffsets),
      String(width),
    ).toBeLessThanOrEqual(1);
    expect(layout.iconVisible).toBe(true);
    expect(layout.textInside).toBe(true);
    expect(layout.textGap).toBeGreaterThan(0);
    expect(Math.abs(layout.textGap - layout.columnGap)).toBeLessThanOrEqual(1);
    expect(layout.iconOffset).toBeLessThanOrEqual(2);
    expect(Math.min(...layout.verticalGaps)).toBeGreaterThan(0);
    expect(layout.ordered).toBe(true);
  }
}

export async function checkSingleLine(label: Locator, ending = "") {
  await waitForFonts(label.page());
  const fits = await label.evaluate((node, suffix) => {
    const range = document.createRange();
    if (suffix) {
      // An extension list ends with a text node after the inline file types.
      let last: Node = node;
      while (last.lastChild) last = last.lastChild;
      const text = last.textContent;
      if (last.nodeType !== Node.TEXT_NODE || !text?.endsWith(suffix))
        return false;
      range.setStart(last, text.length - suffix.length);
      range.setEnd(last, text.length);
    } else range.selectNodeContents(node);
    const fragments = Array.from(range.getClientRects());
    // Fallback fonts can produce several overlapping fragments on one line.
    return (
      fragments.length > 0 &&
      Math.max(...fragments.map((rect) => rect.top)) <
        Math.min(...fragments.map((rect) => rect.bottom))
    );
  }, ending);
  expect(fits, label.toString()).toBe(true);
}

// DOMRect coordinates can carry floating-point noise when subtracted.
// Keep precision finer than a browser layout unit (1/64 or 1/60 CSS px).
export function cssPixels(value: number) {
  return Math.round(value * 1000) / 1000;
}

/** Measure rendered neighbours, including the variants reached through screen.prepare. */
export async function checkScreenSpacing(page: Page) {
  const failures = await page.evaluate(() => {
    const issues: string[] = [];
    const visible = (node: Element) => node.getClientRects().length > 0;
    const contentTop = (node: Element) => {
      const style = getComputedStyle(node);
      return (
        node.getBoundingClientRect().top +
        parseFloat(style.borderTopWidth) +
        parseFloat(style.paddingTop)
      );
    };
    // Compare the icon centre to the first line, even when a button makes its row taller.
    const headings =
      ".lead-state[data-icon], .warnline[data-icon], .state.big[data-icon], .alerts li[data-icon], :is(h2,h3)[data-icon], #health [data-icon], #checks [data-icon], #controls .lead[data-icon]";
    for (const row of document.querySelectorAll(headings)) {
      if (!visible(row)) continue;
      const title =
        row.querySelector(
          ":scope > div > :is(strong,h2):not([hidden]), :scope > strong, :scope > span",
        ) ?? row;
      const svg = row.querySelector(":scope > svg.i");
      const icon = getComputedStyle(row, "::before");
      if (!svg && icon.display === "none") continue;
      const middle = svg
        ? svg.getBoundingClientRect().top +
          svg.getBoundingClientRect().height / 2
        : contentTop(row) +
          parseFloat(icon.marginTop) +
          parseFloat(icon.height) / 2;
      const line =
        contentTop(title) + parseFloat(getComputedStyle(title).lineHeight) / 2;
      if (!(Math.abs(middle - line) < 2))
        issues.push(
          `${row.outerHTML.slice(0, 90)} icon offset ${middle - line}px`,
        );
    }
    // Terms use the 0.5rem field gap, other neighbours the 0.75rem section gap.
    // Measure boxes to catch changes in layout and margin collapsing.
    const adjacent = [
      ".dialog-summary > dl + .notice",
      ".dialog-summary > .notice + .kv",
      ".admin-dialog > .details + details",
      "#retention-summary dl + .notice",
      "dialog summary.btn + fieldset",
      "#impact dl + p",
      ".setting > .terms",
      "#tex-history",
      "#tex-fingerprints",
      "#app-file-added:not(:empty)",
      "#app-file-added:not(:empty) + #app-selection-files",
      "#app-render-items [data-resume-batch]",
      ".render-result-card > div > p + .btn",
      ".render-result-card > [data-source]",
      "#controls section > h2 + p",
      "#legacy > p + button",
      "#no-key p + a",
      "#create-source-ref",
    ];
    for (const selector of adjacent) {
      for (const item of document.querySelectorAll(selector)) {
        let before = item.previousElementSibling;
        // The current value is hidden when it matches the input.
        if (item.matches(".terms") && before?.matches(".current-value[hidden]"))
          before = before.previousElementSibling;
        if (!before || !visible(item) || !visible(before)) continue;
        const gap =
          item.getBoundingClientRect().top -
          before.getBoundingClientRect().bottom;
        const minimum = item.matches(".terms") ? 8 : 12;
        if (gap < minimum - 0.5) issues.push(`${selector} gap ${gap}px`);
      }
    }
    const close = document.querySelector("header #close");
    const menu = document.querySelector("header details.menu > summary");
    if (
      innerWidth === 390 &&
      close &&
      menu &&
      visible(close) &&
      visible(menu)
    ) {
      // Long labels, for example in English, may need a second row.
      const header = close.closest("header") ?? close;
      const style = getComputedStyle(header);
      // The product name is plain text beside the controls.
      const widths = [...header.childNodes].flatMap((node) => {
        const range = document.createRange();
        range.selectNode(node);
        const { width } = range.getBoundingClientRect();
        if (!width) return [];
        const margin =
          node instanceof Element
            ? parseFloat(getComputedStyle(node).marginInlineStart) || 0
            : 0;
        return [width + (node === close ? 0 : margin)];
      });
      const fits =
        widths.reduce(
          (sum, width) => sum + width,
          (widths.length - 1) * parseFloat(style.columnGap),
        ) <=
        header.clientWidth -
          parseFloat(style.paddingLeft) -
          parseFloat(style.paddingRight);
      if (
        getComputedStyle(close).fontSize !== getComputedStyle(menu).fontSize ||
        (fits &&
          Math.abs(
            close.getBoundingClientRect().top -
              menu.getBoundingClientRect().top,
          ) > 2)
      )
        issues.push("Setup header controls differ in size or wrap");
    }
    const key = document.querySelector("#controls .secret-field");
    if (key && visible(key)) {
      for (const label of document.querySelectorAll("#controls label[for]")) {
        const input = label.nextElementSibling;
        if (!input || !visible(input)) continue;
        const box = input.getBoundingClientRect();
        const gap = box.top - label.getBoundingClientRect().bottom;
        if (
          Math.abs(gap - 4) > 0.5 ||
          Math.abs(box.width - key.getBoundingClientRect().width) > 1
        )
          issues.push(
            `${label.textContent} gap ${gap}px, width ${box.width}px`,
          );
      }
    }
    return issues;
  });
  expect(failures).toEqual([]);
}

/** Compare the next column with the longest rendered label, excluding grid slack. */
export async function checkValueColumn(labels: Locator) {
  const cells = await labels.evaluateAll(async (nodes) => {
    await document.fonts.ready;
    return nodes.map((node) => {
      const value = node.nextElementSibling;
      if (!value) throw new Error("Missing value for " + node.textContent);
      const range = document.createRange();
      range.selectNodeContents(node);
      const start =
        value.getBoundingClientRect().left +
        parseFloat(getComputedStyle(value).paddingLeft);
      return { end: range.getBoundingClientRect().right, start };
    });
  });
  expect(cells.length).toBeGreaterThan(0);
  const starts = cells.map(({ start }) => start);
  expect(Math.max(...starts) - Math.min(...starts)).toBeLessThan(1);
  const gap = Math.min(...starts) - Math.max(...cells.map(({ end }) => end));
  expect(gap, labels.toString()).toBeGreaterThanOrEqual(0);
  expect(gap, labels.toString()).toBeLessThanOrEqual(36);
}

async function waitForFonts(page: Page) {
  // Firefox can leave fonts.ready pending when page scripts are disabled.
  await expect
    .poll(() =>
      page.evaluate(() => {
        document.documentElement.getBoundingClientRect();
        return document.fonts.status;
      }),
    )
    .toBe("loaded");
}

export async function checkLayout(page: Page) {
  await waitForFonts(page);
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
    const admin = document.querySelector(".admin > main.page");
    if (admin && innerWidth > 1100) {
      const name = document.querySelector(".top [data-name]");
      if (
        !name ||
        Math.abs(name.getBoundingClientRect().right - right(admin)) >= 1
      )
        report(admin, "account name misses the content edge");
    }
    for (const row of visible(
      "main .head, main .sec-head, main table.list, main .pager, .editor-header, .login-panel h1, .docs-main h1",
    )) {
      const parent = row.parentElement;
      const box = row.getBoundingClientRect();
      if (!parent || !box.width) continue;
      // Read-only summaries end at their last value. All other tables,
      // including short ones with actions, still reach the right edge.
      if (
        innerWidth > 720 &&
        row.matches(
          "#overview table.list:not(.stack), table.engine-table, #app-storage table.list:has(thead th:nth-child(3):last-child)",
        )
      ) {
        if (box.right > right(parent) + 2)
          report(row, "summary exceeds parent");
        continue;
      }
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
        "button, .btn, .button, summary, select, textarea, input:not([type=hidden],[type=file],[type=checkbox],[type=radio]), label.check, .group a, .tabs a, .auth .links a, .brand, .item, .crumb, .sec-head > a, .sec-head .actions > a, #storage-rows .ck label",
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

export async function checkOrDivider(divider: Locator, label: string) {
  expect(await divider.innerText()).toBe(label);
  const { offset, lines } = await divider.evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const text = range.getBoundingClientRect();
    const row = node.getBoundingClientRect();
    return {
      offset: Math.abs(text.left + text.width / 2 - row.left - row.width / 2),
      lines: ["::before", "::after"].map((part) => {
        const style = getComputedStyle(node, part);
        return [
          style.content !== "none",
          style.borderTopStyle,
          style.borderTopWidth,
          style.flexGrow,
        ];
      }),
    };
  });
  expect(offset).toBeLessThan(1);
  expect(lines).toEqual([
    [true, "solid", "1px", "1"],
    [true, "solid", "1px", "1"],
  ]);
}

export async function checkConsentLayout(page: Page) {
  for (const width of [320, 390, 1280, 1200]) {
    await page.setViewportSize({ width, height: 800 });
    await checkLayout(page);
    const allow = page.locator("button[value=approve]");
    if (await allow.count()) {
      expect(
        await page
          .locator("h1")
          .evaluate((node) => getComputedStyle(node).fontSize),
      ).toBe(width <= 720 ? "22px" : "24px");
      const deny = page.locator(
        "button[value=deny], form:has(button[value=approve]) > a.btn",
      );
      const first = await allow.boundingBox();
      const second = await deny.boundingBox();
      if (!first || !second) throw new Error("Missing consent actions");
      expect(second.y).toBeGreaterThan(first.y + first.height);
      expect(second.x).toBeCloseTo(first.x, 0);
      expect(second.width).toBeCloseTo(first.width, 0);
      expect(Math.min(first.height, second.height)).toBeGreaterThanOrEqual(44);
      expect(
        await page
          .locator(
            "main dt, .permissions li span, .permissions small, button[value=approve]",
          )
          .evaluateAll((nodes) =>
            nodes
              .map((node) => getComputedStyle(node).fontSize)
              .every((size) => size === "14px"),
          ),
      ).toBe(true);
      // A page with scripting disabled in Firefox can leave the FontFaceSet
      // promise pending even after delivery. Start the same explicit load (a
      // local Inter can take precedence), then poll synchronous browser state.
      expect(
        await allow.evaluate((node) => getComputedStyle(node).fontFamily),
      ).toContain("Inter Web");
      await page.evaluate(() => {
        void document.fonts.load('400 14px "Inter Web"', "Renderer");
      });
      await expect
        .poll(() =>
          page.evaluate(() => ({
            ready: document.fonts.check('400 14px "Inter Web"', "Renderer"),
            // check() alone also succeeds for an undeclared family.
            loaded: [...document.fonts].some(
              (face) =>
                face.family.replaceAll('"', "") === "Inter Web" &&
                face.style === "normal" &&
                face.status === "loaded",
            ),
          })),
        )
        .toEqual({ ready: true, loaded: true });
    }
  }
}

export async function checkActionMenu(menu: Locator) {
  const page = menu.page();
  const toggle = menu.locator(":scope > summary");
  const panel = menu.locator(":scope > div");
  await page.setViewportSize({ width: 390, height: 850 });
  await toggle.press("Enter");
  await panel.waitFor();
  // Resize while open, including the width where the trigger can wrap.
  for (const width of [390, 320, 1280]) {
    await page.setViewportSize({ width, height: 850 });
    await checkTextReflow(panel);
    if (width <= 390) {
      const heights = await menu
        .locator("summary, .item:visible")
        .evaluateAll((nodes) =>
          nodes.map((node) => node.getBoundingClientRect().height),
        );
      expect(heights.length).toBeGreaterThan(1);
      expect(Math.min(...heights)).toBeGreaterThanOrEqual(44);
    }
  }
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "hidden" });
  await page.setViewportSize({ width: 320, height: 850 });
  await toggle.press("Enter");
  await checkTextReflow(panel);
  await page.keyboard.press("Tab");
  expect(await panel.locator(":focus").count()).toBe(1);
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "hidden" });
  expect(await toggle.evaluate((el) => el === document.activeElement)).toBe(
    true,
  );
}

export async function checkMenu(page: Page) {
  const toggle = page.locator(".top .menu > summary, #editor-more > summary");
  await toggle.waitFor();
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
