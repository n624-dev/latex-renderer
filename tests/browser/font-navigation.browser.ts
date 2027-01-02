// On a built CI worker run pnpm test:browser:built tests/browser/font-navigation.browser.ts
// with CI=true. Export the annotated PNGs to notes/screens/font-pages/.
// Compare the menus, quota, open history and dialogs in both languages.
import { expect, it } from "vitest";
import { displayLocales } from "../../packages/shared/src/locale.js";
import { useScreenFixture } from "../helpers/browser-screens.js";
import { runningHealth } from "../helpers/admin-health.js";
import { checkSingleLine, checkTextReflow } from "../helpers/browser-layout.js";
import { adminCatalog } from "../../apps/admin-web/src/admin-messages.js";
import { appCatalog } from "../../apps/admin-web/src/app-messages.js";

const open = useScreenFixture();

for (const locale of displayLocales)
  for (const width of locale === "ja" || locale === "en"
    ? [320, 390, 1280, 1920]
    : [390])
    it(`opens the font pages by keyboard in ${locale} at ${width}px`, async ({
      annotate,
    }) => {
      const { page, origin, errors } = await open(
        { "/app/api/v1/me": { isAdmin: false, userId: "regular" } },
        locale,
      );
      const phone = width < 1200;
      const capture = async (name: string) => {
        await page.evaluate(async () => {
          await document.fonts.ready;
        });
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
        if (process.env.CI && (locale === "ja" || locale === "en"))
          await annotate(`${name}-${locale}-${width}.png`, {
            body: await page.screenshot({ fullPage: true }),
            contentType: "image/png",
          });
      };
      try {
        await page.setViewportSize({ width, height: phone ? 844 : 960 });
        const requests: string[] = [];
        const writes: string[] = [];
        page.on("request", (request) => {
          const path = new URL(request.url()).pathname;
          requests.push(path);
          if (
            request.method() !== "GET" &&
            (path === "/admin/api/v1/system/font-fetch-policy" ||
              path === "/admin/api/v1/system/font-updates" ||
              path === "/app/api/v1/fonts" ||
              path.startsWith("/app/api/v1/fonts/"))
          )
            writes.push(path);
        });
        for (const area of ["admin", "app"]) {
          const admin = area === "admin";
          const path = admin ? "/admin/system/" : "/app/environment/";
          await page.goto(origin + path + "?locale=" + locale);
          await page
            .locator(admin ? "#overview" : "#app-environment-summary table")
            .waitFor();
          if (admin) {
            expect(
              await page.locator("#font-updates,#fontsource-review").count(),
            ).toBe(0);
            expect(requests).not.toContain("/admin/api/v1/system/font-updates");
            expect(requests).not.toContain(
              "/admin/api/v1/system/font-fetch-policy",
            );
          } else
            expect(
              await page.locator('main a[href="/app/fonts/"]').count(),
            ).toBe(0);
          await capture(admin ? "system" : "environment");
          const nav = phone ? "nav.phone" : admin ? ".side-nav" : ".tabs";
          const destination = "/" + area + "/fonts/";
          const link = page.locator(`${nav} a[href="${destination}"]`);
          if (phone) {
            await page.locator(".top .menu > summary").press("Enter");
            await link.focus();
            await capture(area + "-menu");
          }
          expect(await link.innerText()).toBe(
            admin ? adminCatalog(locale).fonts : appCatalog(locale).fonts,
          );
          await link.press("Enter");
          await page.waitForURL((url) => url.pathname === destination);
          await page
            .locator(
              admin
                ? "#font-shared .row-options > summary"
                : "#font-list [data-action=detail]",
            )
            .first()
            .waitFor();
          expect(await page.locator("html").getAttribute("lang")).toBe(locale);
          expect(await link.getAttribute("aria-current")).toBe("page");
          expect(
            await page
              .locator("main input[type=search], main [role=search]")
              .count(),
          ).toBe(0);
          if (admin) {
            const t = adminCatalog(locale);
            const policy = page.getByRole("form", { name: t.fontFetchHeading });
            await checkTextReflow(policy);
            const checkbox = (name: string) =>
              policy.getByRole("checkbox", { name, exact: true });
            expect(await policy.getByRole("checkbox").count()).toBe(5);
            const enabled = checkbox(t.fontFetchEnable);
            const users = checkbox(t.fontFetchUsers);
            expect(await enabled.getAttribute("name")).toBe("enabled");
            expect(await enabled.isEnabled()).toBe(true);
            expect(await enabled.isChecked()).toBe(false);
            expect(await users.getAttribute("name")).toBe("allowUsers");
            expect(await users.isChecked()).toBe(false);
            expect(await users.isDisabled()).toBe(true);
            for (const [label, value] of [
              ["Google Fonts", "google-fonts"],
              ["GitHub Releases", "github-releases"],
              ["Fontsource", "fontsource"],
            ] as const) {
              const choice = checkbox(label);
              expect(await choice.getAttribute("name")).toBe("providers");
              expect(await choice.getAttribute("value")).toBe(value);
              expect(await choice.isChecked()).toBe(value === "google-fonts");
              expect(await choice.isDisabled()).toBe(true);
            }
            expect(await checkbox("Debian").count()).toBe(0);
            expect(await policy.locator('[value="debian-main"]').count()).toBe(
              0,
            );
          }
          const weekly = page.locator("#font-weekly-owners");
          await checkTextReflow(weekly);
          const preceding = weekly.locator("xpath=preceding-sibling::*[1]");
          if (admin)
            expect(
              await preceding
                .locator("[name=allowUsers]")
                .getAttribute("aria-describedby"),
            ).toBe("font-weekly-owners");
          else
            expect(await preceding.textContent()).toBe(
              appCatalog(locale).fontMine,
            );
          expect(await weekly.textContent()).toBe(
            admin
              ? adminCatalog(locale).fontWeeklyOwners
              : appCatalog(locale).fontPersonalUpdates,
          );
          if (locale === "ja") {
            if (width >= 390) await checkSingleLine(weekly);
            const phrases = weekly.locator(".font-sentence");
            expect(await phrases.count()).toBe(2);
            for (const phrase of await phrases.all())
              await checkSingleLine(phrase);
          }
          if (!admin) {
            const usage = page.locator("#font-usage");
            await usage.locator(":scope > span").first().waitFor();
            await checkTextReflow(usage);
            if (locale === "ja")
              await checkSingleLine(usage.locator(".font-sentence"));
          }
          await capture(area + "-fonts");
          if (admin) {
            const log = page.locator("#font-log > summary");
            await checkTextReflow(log);
            expect(await log.textContent()).toBe(
              adminCatalog(locale).fontOtherUpdates,
            );
            if (locale === "ja")
              await checkSingleLine(
                log.getByText("フォントの更新履歴", { exact: true }),
              );
            await log.press("Enter");
            await page.locator("#font-history-42 summary").press("Enter");
            await page
              .locator("#font-history-42 [role=table]")
              .first()
              .waitFor();
            await capture("font-history");
            await log.press("Enter");
          }
          const trigger = page.locator("#font-upload");
          await trigger.press("Enter");
          const dialog = page.getByRole("dialog", {
            name: appCatalog(locale).fontFromFiles,
            exact: true,
          });
          await dialog.locator("input[type=file]").waitFor();
          expect(await page.locator("dialog[open]").count()).toBe(1);
          expect(await dialog.locator("textarea,[name=version]").count()).toBe(
            0,
          );
          expect(await dialog.innerText()).not.toMatch(/UTF-8|256 B|64 KiB/);
          await checkTextReflow(dialog);
          await capture(area + "-font-dialog");
          await page.keyboard.press("Escape");
          await dialog.waitFor({ state: "detached" });
          await expect.poll(() => page.locator("dialog[open]").count()).toBe(0);
          await expect
            .poll(() =>
              trigger.evaluate((button) => button === document.activeElement),
            )
            .toBe(true);
        }
        expect(writes).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    });

for (const locale of displayLocales)
  it(`flags a Fontsource restore pause alone and links to review in ${locale}`, async ({
    annotate,
  }) => {
    const status = {
      maintenance: "normal",
      worker: "running",
      writeEnabled: true,
      health: runningHealth(),
      fontsourcePaused: false,
    };
    const { page, origin, errors } = await open(
      { "/admin/api/v1/system/status": status },
      locale,
    );
    try {
      const labels = adminCatalog(locale);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(origin + "/admin/system/?locale=" + locale);
      const lead = page.locator("#overview .lead-state");
      await lead.locator("[data-healthy]").waitFor();
      expect(await lead.locator("strong").textContent()).toBe(labels.healthy);
      expect(await lead.innerText()).not.toContain(labels.healthUnreadable);
      expect(await lead.locator("a").count()).toBe(0);
      status.fontsourcePaused = true;
      await page.reload();
      expect(await lead.locator("strong").textContent()).toBe(
        labels.needsAttention,
      );
      expect(await lead.locator("[data-healthy]").count()).toBe(0);
      expect(await lead.locator("p").textContent()).toBe(
        labels.fontsourcePaused + " " + labels.fonts,
      );
      const link = lead.getByRole("link", { name: labels.fonts, exact: true });
      expect(await link.getAttribute("href")).toBe("/admin/fonts/");
      expect(
        await page.locator("#fontsource-review, #fontsource-preview").count(),
      ).toBe(0);
      await checkTextReflow(lead);
      if (process.env.CI && (locale === "ja" || locale === "en"))
        await annotate(`system-font-pause-${locale}-390.png`, {
          body: await page.screenshot({ fullPage: true }),
          contentType: "image/png",
        });
      await link.press("Enter");
      await page.waitForURL((url) => url.pathname === "/admin/fonts/");
      await page.locator("#fontsource-review #fontsource-preview").waitFor();
      // The restore notice can precede the identity check for the shared list.
      const target = page
        .locator("#font-shared .row-options > summary")
        .first();
      await target.press("Enter");
      expect(
        await page.locator("#font-shared [data-remove]").first().isEnabled(),
      ).toBe(true);
      await page.goto(origin + "/admin/?locale=" + locale);
      const dashboard = page.locator("#dashboard-status");
      const alert = dashboard.locator(".alerts");
      expect(await alert.innerText()).toContain(labels.needsAttention);
      expect(await alert.innerText()).toContain(labels.fontsourcePaused);
      expect(await alert.locator("dt").count()).toBe(0);
      expect(await dashboard.innerText()).not.toContain(labels.dailyHealthy);
      expect(await dashboard.locator("button").count()).toBe(0);
      const review = alert.getByRole("link", {
        name: labels.fonts,
        exact: true,
      });
      expect(await review.getAttribute("href")).toBe("/admin/fonts/");
      await checkTextReflow(alert);
      status.fontsourcePaused = false;
      await page.reload();
      await dashboard.getByText(labels.dailyHealthy, { exact: true }).waitFor();
      expect(await alert.count()).toBe(0);
      expect(await dashboard.locator('a[href="/admin/fonts/"]').count()).toBe(
        0,
      );
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

it("opens a saved System history link without reading ticket keys", async () => {
  const { page, origin } = await open();
  try {
    const requests: string[] = [];
    page.on("request", (request) =>
      requests.push(new URL(request.url()).pathname),
    );
    await page.goto(origin + "/admin/system/?from=bookmark#font-history-42", {
      waitUntil: "commit",
    });
    await page.locator("#font-history-42[open] [role=table]").first().waitFor();
    expect(page.url()).toBe(
      origin + "/admin/fonts/?from=bookmark#font-history-42",
    );
    await page.goto(origin + "/admin/fonts/?from=legacy#font-target-42");
    await page.locator("#font-history-42[open] [role=table]").waitFor();
    expect(await page.locator("#font-target-42").count()).toBe(0);
    expect(requests).not.toContain("/admin/api/v1/system/ticket-keys");
  } finally {
    await page.close();
  }
});
