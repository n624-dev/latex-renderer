import { expect, it } from "vitest";
import { answers } from "../fixtures/accessibility-answers.js";
import {
  checkLayout,
  checkMenu,
  checkValueColumn,
} from "../helpers/browser-layout.js";
import {
  routes,
  screens,
  useScreenFixture,
  widths,
  height,
} from "../helpers/browser-screens.js";

const openPage = useScreenFixture();

for (const locale of ["de", "ja"] as const) {
  it.each(routes)(
    `checks ${locale} titles, edges, targets and keyboard navigation on $path`,
    async ({ path, ready }) => {
      const suffix =
        locale === "de" ? "Dokumentenzusammenstellung" : "変換する文書の名前";
      const account = path.startsWith("/admin/")
        ? "/admin/api/v1/me"
        : "/app/api/v1/me";
      const { page, errors, origin } = await openPage(
        {
          [account]: {
            ...(answers[account] as object),
            displayName: suffix.repeat(5),
          },
        },
        locale,
      );
      try {
        const url = new URL(path.replace(/^\/en\//, `/${locale}/`), origin);
        url.searchParams.set("locale", locale);
        await page.goto(url.href);
        await page.locator(ready).first().waitFor();
        expect(await page.locator("html").getAttribute("lang")).toBe(locale);
        const title = page.locator("main h1:visible").first();
        await title.waitFor();
        expect((await title.innerText()).trim()).not.toBe("");
        const colors = new Set<string>();
        for (const [width, colorScheme] of [
          [widths.wide, "light"],
          [widths.narrow, "dark"],
        ] as const) {
          await page.setViewportSize({ width, height });
          await page.emulateMedia({ colorScheme });
          colors.add(
            await page.evaluate(
              () => getComputedStyle(document.body).backgroundColor,
            ),
          );
          await checkLayout(page);
          await checkMenu(page);
        }
        expect(colors.size).toBe(2);
        if (path === "/app/") {
          const batch = screens["app: convert several files"];
          if (!batch?.prepare)
            throw new Error("Missing batch selection fixture");
          await batch.prepare(page);
          // Check the selection controls at phone width before extending the title.
          await checkLayout(page);
        }
        if (path.startsWith("/admin/") || path.startsWith("/app/")) {
          for (const width of [1920, 2560]) {
            await page.setViewportSize({ width, height });
            await checkLayout(page);
            const health = page.locator(
              "#overview table.health:visible tr > :first-child",
            );
            if (await health.count()) await checkValueColumn(health);
            for (const table of await page
              .locator(
                "#overview table.list:not(.stack, .health):visible, table.engine-table:visible, table:has(#storage-projects):visible",
              )
              .all()) {
              await checkValueColumn(table.locator("tr > :first-child"));
            }
            for (const labels of [
              ".operation-progress .step-label",
              ".operation-progress .step-state",
              "#app-storage .usage dt",
              "#retention-summary .attributes li > :first-child",
            ]) {
              const visible = page.locator(labels + ":visible");
              if (await visible.count()) await checkValueColumn(visible);
            }
          }
        }
        // Exercise an unbroken document name even on pages with only short fixture data.
        await title.evaluate(
          (el, text) => el.append(" " + text.repeat(8)),
          suffix,
        );
        for (const width of [widths.narrow, widths.wide]) {
          await page.setViewportSize({ width, height });
          await checkLayout(page);
        }
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    },
  );
}
