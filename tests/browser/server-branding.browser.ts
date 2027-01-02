import { join } from "node:path";
import { adminLabels } from "../../apps/admin-web/src/admin-messages.js";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Browser } from "playwright";
import {
  standardName,
  publicBrand,
  iconUrl,
  type StoredBrand,
} from "@latex-renderer/shared";

import { resolveRuntimeSetting } from "../../packages/server-setup-core/src/runtime-settings.mjs";
import { launchTestBrowser } from "../helpers/browser-engine.js";
import { openAdminPage, origin } from "../helpers/admin-page.js";
import { schoolIcon, readFixtureIcon } from "../fixtures/server-icon.js";

let browser: Browser | undefined;
beforeAll(async () => {
  browser = await launchTestBrowser();
});
afterAll(async () => {
  await browser?.close();
});
for (const locale of ["ja", "en"] as const)
  for (const width of [1280, 390, 320]) {
    it(`previews, saves and resets the server identity in ${locale} at ${width}px`, async () => {
      const t = adminLabels(locale);
      const capture = process.env.BRANDING_SCREENS;
      const school =
        locale === "ja"
          ? "青空学園 数学研究室"
          : "Blue Sky School of Mathematics";
      let stored: StoredBrand = { name: standardName };
      const page = await openAdminPage(
        browser,
        locale,
        (route, path) => {
          if (path.endsWith("/system/config"))
            return route.fulfill({
              json: {
                items: [],
                effective: [
                  resolveRuntimeSetting(
                    "max_queue_length",
                    { maxQueueLength: 32, maxUserStorageBytes: 1073741824 },
                    undefined,
                  ),
                ],
              },
            });
          if (path.endsWith("/system/branding"))
            return (async () => {
              const body = route.request().postDataJSON() as {
                name: string;
                reason: string;
                icon: string;
                reset?: boolean;
              };
              expect(body.reason).toBe("School");
              if (body.reset) stored = { name: standardName };
              else {
                const bytes = Buffer.from(body.icon, "base64");
                expect(bytes.length).toBeLessThanOrEqual(45056);
                expect(bytes.readUInt32BE(16)).toBe(bytes.readUInt32BE(20));
                expect(body.icon).not.toBe(
                  schoolIcon(64, 255, "wide").toString("base64"),
                );
                stored = {
                  name: body.name,
                  images: await readFixtureIcon(body.icon),
                };
              }
              await route.fulfill({ json: publicBrand(stored) });
            })();
        },
        { viewport: { width, height: 850 } },
        () => publicBrand(stored),
      );
      try {
        await page.route(origin + "/auth/config", (route) =>
          route.fulfill({
            json: {
              backend: "native",
              methods: [{ id: "password" }],
              publicOrigin: origin,
            },
          }),
        );
        await page.route(origin + "/auth/branding/*", (route) => {
          const bytes =
            stored.images &&
            Object.values(stored.images).find(
              (x) => origin + iconUrl(x) === route.request().url(),
            );
          return bytes
            ? route.fulfill({
                body: Buffer.from(bytes, "base64"),
                contentType: "image/png",
              })
            : route.fulfill({ status: 404 });
        });
        const settings = origin + "/admin/settings/?locale=" + locale;
        const shot = async (key: string) => {
          await page.evaluate(async () => {
            await document.fonts.ready;
            await Promise.all(
              Array.from(document.images, (img) => img.decode()),
            );
          });
          expect(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth,
            ),
          ).toBe(true);
          if (capture)
            await page.screenshot({
              path: join(capture, `${key}-${locale}-${width}.png`),
              fullPage: true,
              animations: "disabled",
            });
        };
        for (const mode of ["standard", "school"]) {
          await page.goto(origin + "/login/?locale=" + locale);
          await page.locator("#password-login").waitFor();
          expect(await page.title()).toContain(stored.name);
          expect(await page.locator(".brand").innerText()).toContain(
            stored.name,
          );
          const header = page.locator(".top");
          expect(
            await header.evaluate((top) => {
              const name = top.querySelector(".brand");
              const trigger = top.querySelector("summary");
              if (!name || !trigger) throw new Error("Missing header controls");
              return (
                name.getBoundingClientRect().right <=
                  trigger.getBoundingClientRect().left &&
                name.getBoundingClientRect().height <= 44 &&
                trigger.getBoundingClientRect().height <= 44
              );
            }),
          ).toBe(true);
          await shot(mode + "-login");
          await page.goto(origin + "/login/recovery/?locale=" + locale);
          await page.locator("#pairing").waitFor();
          await shot(mode + "-recovery");
          await page
            .locator(".language-picker > summary.btn.quiet")
            .press("Enter");
          expect(
            await page
              .locator(".language-picker a[aria-current=true]")
              .getAttribute("lang"),
          ).toBe(locale);
          await page.goto(settings);
          await page.locator("[data-brand=edit]").waitFor();
          for (const theme of ["light", "dark"] as const) {
            await page.emulateMedia({ colorScheme: theme });
            await shot(mode + "-settings-" + theme);
            if (capture)
              await page.locator(".top .brand img").screenshot({
                path: join(
                  capture,
                  `${mode}-icon-${theme}-${locale}-${width}.png`,
                ),
              });
          }
          await page.emulateMedia({ colorScheme: "light" });
          const action = mode === "standard" ? "edit" : "reset";
          if (mode === "school") {
            await page.locator("[data-brand=edit]").click();
            const edit = page.locator("dialog.admin-dialog[open]");
            const cancel = edit.locator("[data-dialog-cancel]");
            const question = page.getByRole("dialog", {
              name:
                locale === "ja"
                  ? "変更を破棄しますか？"
                  : "Discard your changes?",
              exact: true,
            });
            const input = edit.locator("input[type=file]");
            const alert = edit.locator("#brand-icon-error");
            const button = edit.locator("[type=submit]");
            const preview = edit.locator(".brand-preview img");
            const saved = await preview.getAttribute("src");
            const choose = (buffer: Buffer) =>
              input.setInputFiles({
                name: "example.png",
                mimeType: "image/png",
                buffer,
              });
            expect(await input.getAttribute("aria-describedby")).toBe(
              "brand-icon-error",
            );
            expect(await alert.getAttribute("role")).toBe("alert");
            await edit.locator("[name=reason]").fill("School");
            const longName =
              locale === "ja"
                ? "青空学園附属高等学校数学研究部と情報科学研究部の共同教材作成用文書変換サーバー"
                : "Blue Sky School of Mathematical Sciences";
            await edit.locator("[name=name]").fill(longName);
            expect(await edit.locator(".brand-preview bdi").textContent()).toBe(
              longName,
            );
            expect(
              await edit.getByText(t("brandIcon"), { exact: true }).isVisible(),
            ).toBe(true);
            expect(await input.getAttribute("accept")).toBe(
              "image/png,image/jpeg,image/webp",
            );
            const nameError = edit.locator("#brand-name-error");
            expect(await nameError.textContent()).toBe("");
            await edit.locator("[name=name]").fill("A".repeat(49));
            expect(await nameError.textContent()).toBe(t("brandNameHelp"));
            expect(await button.isDisabled()).toBe(true);
            await edit.locator("[name=name]").fill(longName);
            expect(await nameError.textContent()).toBe("");
            // Finish a superseded decode after a new choice has already failed.
            await page.evaluate(() => {
              const original = Object.getOwnPropertyDescriptor(
                HTMLImageElement.prototype,
                "decode",
              );
              if (!original) throw new Error("Missing image decoder");
              HTMLImageElement.prototype.decode = async function () {
                Object.defineProperty(
                  HTMLImageElement.prototype,
                  "decode",
                  original,
                );
                await this.decode();
                document.body.dataset.decoding = "true";
                await new Promise<void>((resolve) =>
                  window.addEventListener("finish-decode", () => resolve(), {
                    once: true,
                  }),
                );
              };
            });
            await choose(schoolIcon());
            await page.waitForFunction(
              () => document.body.dataset.decoding === "true",
            );
            expect(await button.isDisabled()).toBe(true);
            await choose(Buffer.alloc(32));
            await expect.poll(() => alert.textContent()).toBe(t("brandRead"));
            await page.evaluate(() =>
              window.dispatchEvent(new Event("finish-decode")),
            );
            expect(await preview.getAttribute("src")).toBe(saved);
            expect(await alert.textContent()).toBe(t("brandRead"));
            expect(await button.isDisabled()).toBe(true);
            for (const shape of ["wide", "tall"] as const) {
              await choose(schoolIcon(64, 255, shape));
              await edit.locator('img[src^="data:"]').waitFor();
              expect(await button.isEnabled()).toBe(true);
              expect(await alert.textContent()).toBe("");
              const alpha = await preview.evaluate(
                async (img: HTMLImageElement) => {
                  await img.decode();
                  const canvas = document.createElement("canvas");
                  canvas.width = canvas.height = 64;
                  const ctx = canvas.getContext("2d");
                  if (!ctx) throw new Error("Missing canvas");
                  ctx.drawImage(img, 0, 0);
                  const at = (x: number, y: number) =>
                    ctx.getImageData(x, y, 1, 1).data[3];
                  return [
                    img.naturalWidth,
                    img.naturalHeight,
                    at(32, 32),
                    at(0, 32),
                    at(32, 0),
                    at(15, 15),
                    at(16, 16),
                  ];
                },
              );
              expect(alpha).toEqual([
                64,
                64,
                255,
                shape === "wide" ? 255 : 0,
                shape === "tall" ? 255 : 0,
                0,
                255,
              ]);
              await shot("converted-" + shape);
              await input.setInputFiles([]);
            }
            const jpeg = await page.evaluate(() => {
              const canvas = document.createElement("canvas");
              canvas.width = 1200;
              canvas.height = 600;
              const ctx = canvas.getContext("2d");
              if (!ctx) throw new Error("Missing canvas");
              const noise = ctx.createImageData(1200, 600);
              for (let i = 0; i < noise.data.length; i++)
                noise.data[i] = i % 4 === 3 ? 255 : (i * 37 + (i >> 7)) % 256;
              ctx.putImageData(noise, 0, 0);
              return canvas.toDataURL("image/jpeg", 0.95);
            });
            const large = Buffer.from(
              jpeg.slice(jpeg.indexOf(",") + 1),
              "base64",
            );
            expect(large.length).toBeGreaterThan(45056);
            // A lossless blue 64 by 32 WebP.
            const webp = Buffer.from(
              "UklGRiIAAABXRUJQVlA4TBUAAAAvP8AHAAcQ0f/+B4CE8P+8GtH/1AcA",
              "base64",
            );
            for (const [format, buffer] of [
              ["jpeg", large],
              ["webp", webp],
            ] as const) {
              await input.setInputFiles({
                name: "crest." + format,
                mimeType: "image/" + format,
                buffer,
              });
              const result = edit.locator('img[src^="data:image/png;base64,"]');
              await result.waitFor();
              const url = await result.getAttribute("src");
              if (!url) throw new Error("Missing converted PNG");
              const encoded = url.slice(url.indexOf(",") + 1);
              expect(Buffer.from(encoded, "base64").length).toBeLessThanOrEqual(
                45056,
              );
              await readFixtureIcon(encoded);
              await input.setInputFiles([]);
            }
            for (const shape of ["transparent", "unknown"] as const) {
              await choose(
                shape === "unknown"
                  ? Buffer.alloc(64)
                  : schoolIcon(64, 255, shape),
              );
              const message =
                shape === "unknown" ? t("brandRead") : t("brandVisible");
              await expect.poll(() => alert.textContent()).toBe(message);
              await edit.locator("[name=reason]").focus();
              expect(await alert.isVisible()).toBe(true);
              expect(await input.getAttribute("aria-invalid")).toBe("true");
              expect(await button.isDisabled()).toBe(true);
              expect(await preview.getAttribute("src")).toBe(saved);
              expect(
                await edit.evaluate(
                  (node) => node.scrollWidth <= node.clientWidth,
                ),
              ).toBe(true);
              await shot("rejected-" + shape);
            }
            await cancel.click();
            await question
              .getByRole("button", {
                name: locale === "ja" ? "編集を続ける" : "Keep editing",
                exact: true,
              })
              .click();
            await question.waitFor({ state: "hidden" });
            expect(await edit.locator("[name=name]").inputValue()).toBe(
              longName,
            );
            expect(await edit.locator("[name=reason]").inputValue()).toBe(
              "School",
            );
            expect(await alert.textContent()).toBe(t("brandRead"));
            expect(await button.isDisabled()).toBe(true);
            await choose(schoolIcon());
            await edit.locator('img[src^="data:"]').waitFor();
            expect(await alert.textContent()).toBe("");
            expect(await input.getAttribute("aria-invalid")).toBe("false");
            expect(await button.isEnabled()).toBe(true);
            await page.route(
              origin + "/admin/api/v1/system/branding",
              (route) =>
                route.fulfill({
                  status: 503,
                  json: {
                    error: {
                      code: "WORKER_UNAVAILABLE",
                      message: "Unavailable",
                    },
                  },
                }),
              { times: 1 },
            );
            await button.click();
            await expect
              .poll(() => alert.textContent())
              .toBe(t("brandUnavailable"));
            expect(await button.isEnabled()).toBe(true);
            expect(await input.getAttribute("aria-invalid")).toBe("false");
            await page.route(
              origin + "/admin/api/v1/system/branding",
              (route) =>
                route.fulfill({
                  status: 400,
                  json: {
                    error: {
                      code: "INVALID_REQUEST",
                      message: "Invalid request",
                    },
                  },
                }),
              { times: 1 },
            );
            await button.click();
            await expect.poll(() => alert.textContent()).toBe(t("brandOther"));
            expect(await button.isDisabled()).toBe(true);
            await edit.locator("[name=remove]").check();
            expect(await alert.textContent()).toBe("");
            expect(await input.inputValue()).toBe("");
            expect(await button.isEnabled()).toBe(true);
            expect(await preview.getAttribute("src")).toBe("/favicon.svg");
            await cancel.click();
            await question
              .getByRole("button", {
                name: locale === "ja" ? "破棄する" : "Discard changes",
                exact: true,
              })
              .click();
            await edit.waitFor({ state: "hidden" });

            // Discard leaves the saved values intact. Clearing a rejected
            // file returns this new draft to its original state.
            await page.locator("[data-brand=edit]").click();
            expect(await edit.locator("[name=name]").inputValue()).toBe(school);
            expect(await edit.locator("[name=reason]").inputValue()).toBe("");
            expect(await edit.locator("[name=remove]").isChecked()).toBe(false);
            expect(await preview.getAttribute("src")).toBe(saved);
            await choose(Buffer.alloc(64));
            await expect.poll(() => alert.textContent()).toBe(t("brandRead"));
            await input.setInputFiles([]);
            expect(await alert.textContent()).toBe("");
            expect(await button.isEnabled()).toBe(true);
            await cancel.click();
            await edit.waitFor({ state: "hidden" });
            expect(await question.count()).toBe(0);
          }
          await page.locator("[data-brand=" + action + "]").click();
          const dialog = page.locator("dialog[open]");
          if (action === "edit") {
            await dialog.locator("input[name=name]").fill(school);
            await dialog.locator("input[type=file]").setInputFiles({
              name: "school.png",
              mimeType: "image/png",
              buffer: schoolIcon(64, 255, "wide"),
            });
            await dialog.locator('img[src^="data:"]').waitFor();
            await shot("preview");
          }
          await dialog.locator("[name=reason]").fill("School");
          await Promise.all([
            page.waitForEvent("load"),
            dialog.locator("[type=submit]").click(),
          ]);
          await page.locator("[data-brand=edit]").waitFor();
          expect(await page.title()).toContain(
            action === "edit" ? school : standardName,
          );
        }
        stored = { name: "م".repeat(48) };
        await page.route("**/app/api/v1/**", (route) =>
          route.fulfill({
            json: route.request().url().endsWith("/me")
              ? { userId: "user_owner", role: "owner", isAdmin: true }
              : { items: [], nextCursor: null },
          }),
        );
        for (const path of ["/login/", "/app/", "/admin/settings/"]) {
          await page.goto(origin + path + "?locale=" + locale);
          const name = page.locator(".top .brand bdi");
          await name.waitFor();
          expect(await name.getAttribute("title")).toBe(stored.name);
          expect(await name.textContent()).toBe(stored.name);
          expect(
            await page
              .locator(".top")
              .getByRole("link", { name: stored.name })
              .count(),
          ).toBe(1);
          expect(
            await name.evaluate((el) => getComputedStyle(el).textOverflow),
          ).toBe("ellipsis");
          expect(
            await name.evaluate((el) => getComputedStyle(el).whiteSpace),
          ).toBe("nowrap");
          expect(
            await page
              .locator(".top")
              .evaluate(
                (el) =>
                  el.scrollWidth <= el.clientWidth &&
                  getComputedStyle(el).flexWrap === "nowrap",
              ),
          ).toBe(true);
          if (width === 320)
            expect(
              await name.evaluate((el) => el.scrollWidth > el.clientWidth),
            ).toBe(true);
        }
        await page.goto(settings);
        await page.locator("[data-brand=edit]").waitFor();
        await shot("long-name");
        const latest = {
          name: "Latest",
          images: await readFixtureIcon(schoolIcon(64, 140).toString("base64")),
        };
        const latestIcon = origin + iconUrl(latest.images.icon);
        let requests = 0;
        await page.route(origin + "/admin/api/v1/system/branding", (route) => {
          requests++;
          expect(route.request().method()).toBe("POST");
          if (requests === 2) {
            expect(stored).toEqual(latest);
            expect(route.request().postDataJSON()).toEqual({
              name: school,
              reason: "Reviewed",
            });
            stored = { ...latest, name: school };
            return route.fulfill({ json: publicBrand(stored) });
          }
          expect(requests).toBe(1);
          const { icon, ...details } = route.request().postDataJSON() as Record<
            string,
            unknown
          >;
          expect(details).toEqual({ name: school, reason: "School" });
          expect(icon).toMatch(/^iVBOR/);
          stored = latest;
          return route.fulfill({
            status: 409,
            json: { error: { code: "BRANDING_CONFLICT", message: "Conflict" } },
          });
        });
        await page.locator("[data-brand=edit]").click();
        const conflict = page.locator("dialog[open]");
        await conflict.locator("input[name=name]").fill(school);
        await conflict.locator("input[type=file]").setInputFiles({
          name: "school.png",
          mimeType: "image/png",
          buffer: schoolIcon(),
        });
        await conflict.locator('img[src^="data:"]').waitFor();
        await conflict.locator("[name=reason]").fill("School");
        const submit = conflict.locator("[type=submit]");
        await submit.click();
        await conflict
          .getByText(
            locale === "ja"
              ? "ほかの管理者が設定を変えました。読み込み直してから、もう一度保存してください。"
              : "Another administrator changed the settings. Reload the page, then save again.",
            { exact: true },
          )
          .waitFor();
        expect(await submit.isDisabled()).toBe(true);
        expect(await conflict.locator("input[name=name]").inputValue()).toBe(
          school,
        );
        await shot("conflict");
        await conflict.locator("input[type=file]").setInputFiles([]);
        expect(await submit.isDisabled()).toBe(true);
        await conflict.locator("input[type=file]").setInputFiles({
          name: "old.png",
          mimeType: "image/png",
          buffer: schoolIcon(),
        });
        await conflict.locator('img[src^="data:"]').waitFor();
        expect(await submit.isDisabled()).toBe(true);
        const navigations: string[] = [];
        page.on("request", (request) => {
          if (request.isNavigationRequest()) navigations.push(request.url());
        });
        // With no locale cookie the first document is English. The admin
        // profile then redirects to Japanese and cleans up the locale URL.
        if (locale === "ja") {
          await page.context().clearCookies({ name: "latex_renderer_locale" });
          await page.route(
            origin + "/admin/settings/",
            (route) =>
              route.fallback({
                headers: {
                  ...route.request().headers(),
                  "accept-language": "en",
                },
              }),
            { times: 1 },
          );
        }
        await Promise.all([
          page.waitForEvent("load"),
          conflict
            .getByRole("button", { name: t("brandReload"), exact: true })
            .click(),
        ]);
        await conflict.waitFor();
        if (locale === "ja") expect(navigations).toContain(settings);
        expect(await page.locator("html").getAttribute("lang")).toBe(locale);
        expect(
          await conflict.locator(".brand-preview bdi").allTextContents(),
        ).toEqual(["Latest", school]);
        expect(
          await conflict
            .locator(".brand-preview img")
            .evaluateAll((images) =>
              images.map((image) => (image as HTMLImageElement).src),
            ),
        ).toEqual([latestIcon, latestIcon]);
        expect(await page.locator(".top .brand bdi").textContent()).toBe(
          "Latest",
        );
        expect(await conflict.locator("input[name=name]").inputValue()).toBe(
          school,
        );
        expect(await conflict.locator("input[type=file]").inputValue()).toBe(
          "",
        );
        expect(await conflict.locator("[name=reason]").inputValue()).toBe("");
        expect(requests).toBe(1);
        await shot("reloaded");
        await conflict.locator("[name=reason]").fill("Reviewed");
        expect(requests).toBe(1);
        expect(stored).toEqual(latest);
        expect(await submit.isEnabled()).toBe(true);
        await Promise.all([page.waitForEvent("load"), submit.click()]);
        await page.locator("[data-brand=edit]").waitFor();
        expect(requests).toBe(2);
        expect(await page.title()).toContain(school);
        expect(await conflict.count()).toBe(0);
        expect(await page.locator(".top .brand img").getAttribute("src")).toBe(
          iconUrl(latest.images.icon),
        );
      } finally {
        await page.close();
      }
    });
  }
