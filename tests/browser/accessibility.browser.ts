import { checkScreenSpacing } from "../helpers/browser-layout.js";
import { createWebApp } from "../../apps/admin-web/src/app.js";
import type { ClientDistribution } from "../../apps/admin-web/src/client-distribution.js";
import {
  jobId,
  projectId,
  sourceId,
} from "../fixtures/accessibility-answers.js";
import { adminPageRoutes } from "../../apps/admin-web/src/browser-pages.js";
import { describe, expect, it } from "vitest";
import { staticContentSecurityPolicy } from "../../apps/admin-web/src/content-security-policy.js";
import { accessibilityViolations } from "../helpers/accessibility.js";
import {
  height,
  widths,
  screens,
  useScreenFixture,
} from "../helpers/browser-screens.js";
import { browserSettings } from "../helpers/browser-engine.js";
// WebKit is slower. There, two views cover each width and each theme once.
const views = (
  [
    ["narrow", "light"],
    ["wide", "dark"],
    ["wide", "light"],
    ["narrow", "dark"],
  ] as const
).slice(0, browserSettings().engine === "webkit" ? 2 : 4);
const openPage = useScreenFixture();

describe("Accessibility", () => {
  it("reports a page with serious violations and accepts only exact exceptions", async () => {
    const { page, origin } = await openPage();
    try {
      await page.route(`${origin}/faulty/`, (route) =>
        route.fulfill({
          contentType: "text/html",
          headers: { "Content-Security-Policy": staticContentSecurityPolicy },
          body: `<!doctype html><html lang="en"><head><title>Faulty</title></head>
<body><main><h1>Faulty</h1><img id="picture" src="data:,"><input id="first"><input id="second">
<p><font id="pale" color="#cccccc">Pale text</font></p></main></body></html>`,
        }),
      );
      await page.goto(`${origin}/faulty/`);
      // A finite animation can stay paused indefinitely. The scan must
      // still report every failure, including the text contrast failure.
      await page.locator("h1").evaluate((heading) => {
        heading.animate({ opacity: [1, 0.9] }, 120).pause();
      });
      await page.waitForFunction(() =>
        document.getAnimations().some((item) => item.playState === "paused"),
      );
      const all = (await accessibilityViolations(page)).join("\n");
      for (const [rule, selector] of [
        ["image-alt (critical)", "#picture"],
        ["label (critical)", "#first"],
        ["label (critical)", "#second"],
        ["color-contrast (serious)", "#pale"],
      ] as const) {
        expect(all).toContain(rule);
        expect(all).toContain(selector);
      }
      expect(all).toContain("https://dequeuniversity.com/rules/axe/");
      const label = (
        await accessibilityViolations(page, [
          { rule: "label", selector: "#first", reason: "Test of an exception" },
          {
            rule: "label",
            selector: "main",
            reason: "Only contains the field",
          },
          { rule: "image-alt", selector: "#second", reason: "Another rule" },
        ])
      ).join("\n");
      expect(label).toContain("#second");
      expect(label).not.toContain("#first");
      expect(label).toContain("#picture");
    } finally {
      await page.close();
    }
  });

  it("covers each administration route", () => {
    const paths = new Set(Object.values(screens).map((screen) => screen.path));
    for (const route of [
      ...Object.keys(adminPageRoutes),
      "/admin/docs/",
      "/admin/render/",
    ])
      expect(paths.has(route), route).toBe(true);
  });
  it("covers each web app route", () => {
    const app = createWebApp({
      archive: new Uint8Array(),
    } as ClientDistribution);
    const paths = new Set(
      Object.values(screens).map(({ path }) =>
        path
          .replace(projectId, ":id")
          .replace(jobId, ":id")
          .replace(sourceId, ":id"),
      ),
    );
    // Canonical pages end in a slash. The other GET routes serve redirects or assets.
    for (const { method, path } of app.routes)
      if (method === "GET" && path.startsWith("/app/") && path.endsWith("/"))
        expect(paths.has(path), path).toBe(true);
  });
  it.each(Object.entries(screens))(
    "%s has no serious violations",
    async (_name, { path, ready, prepare, answers, exceptions }) => {
      const { page, errors, origin } = await openPage(answers);
      try {
        await page.goto(origin + path);
        await page
          .locator(ready)
          .first()
          .waitFor()
          .catch((error: unknown) => {
            throw new Error([...errors, String(error)].join("\n"));
          });
        await prepare?.(page);
        // The check skips closed sections.
        await page.locator("main details").evaluateAll((items) => {
          for (const item of items) (item as HTMLDetailsElement).open = true;
        });
        const found: string[] = [];
        for (const [size, colorScheme] of views) {
          await page.setViewportSize({ width: widths[size], height });
          await page.emulateMedia({ colorScheme });
          await checkScreenSpacing(page);
          const violations = await accessibilityViolations(page, exceptions);
          const unclear = await page
            .locator("a[href], button:enabled")
            .evaluateAll((elements) => {
              return elements
                .filter((element) => {
                  if (
                    !element.getClientRects().length ||
                    element.closest(
                      "nav, .cm-editor, .seg, .menu > div, .brand, [aria-current]",
                    )
                  )
                    return false;
                  const s = getComputedStyle(element);
                  return !(
                    s.textDecorationLine.includes("underline") ||
                    element.querySelector("svg, img") ||
                    element.matches("[data-icon]") ||
                    (parseFloat(s.borderTopWidth) > 0 &&
                      s.borderTopColor !== "rgba(0, 0, 0, 0)") ||
                    (s.backgroundColor !== "rgba(0, 0, 0, 0)" &&
                      s.backgroundColor !==
                        getComputedStyle(document.body).backgroundColor)
                  );
                })
                .map((element) => element.outerHTML.slice(0, 120));
            });
          for (const control of unclear)
            found.push(`[${size}, ${colorScheme}] unclear control ${control}`);
          for (const item of violations)
            found.push(`[${size}, ${colorScheme}] ${item}`);
        }
        expect(found.join("\n\n")).toBe("");
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    },
  );
});
