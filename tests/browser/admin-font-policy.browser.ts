import { initialFontPolicy as initial } from "../helpers/font-update-view.js";
import { expect, it } from "vitest";
import type { Page } from "playwright";
import { adminCatalog } from "../../apps/admin-web/src/admin-messages.js";
import {
  holdResponse,
  triggerRefreshAndWaitForBody,
} from "../helpers/browser-engine.js";
import { useScreenFixture } from "../helpers/browser-screens.js";
import { checkTextReflow } from "../helpers/browser-layout.js";

const open = useScreenFixture();
const endpoint = "/admin/api/v1/system/font-fetch-policy";
const labels = adminCatalog("en");
const sources = ["google-fonts", "github-releases", "fontsource"];
const protectedPage = (page: Page) =>
  page.evaluate(
    () =>
      !window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
  );

for (const locale of ["ja", "en"] as const)
  for (const width of [320, 390, 1280, 1920])
    it(`saves the three available sources together in ${locale} at ${width}px`, async ({
      annotate,
    }) => {
      const { page, origin, errors } = await open(
        { "/admin/api/v1/me": { role: "admin", userId: "user_admin" } },
        locale,
      );
      const barrier = holdResponse();
      try {
        const t = adminCatalog(locale);
        await page.setViewportSize({ width, height: 900 });
        const actors: string[] = [];
        const writes: unknown[] = [];
        page.on("request", (req) => {
          if (
            req.method() !== "GET" &&
            req.url().startsWith(origin + "/admin/api/")
          )
            writes.push(new URL(req.url()).pathname);
        });
        let csrf: string | undefined;
        let body: unknown;
        await page.route("**" + endpoint, async (route) => {
          const req = route.request();
          actors.push(req.headers()["x-expected-admin-actor"] ?? "");
          if (req.method() === "GET")
            return route.fulfill({
              json: { ...initial, providers: ["google-fonts", "debian-main"] },
            });
          csrf = req.headers()["x-csrf-token"];
          body = req.postDataJSON();
          await barrier.wait;
          return route.fulfill({
            json: {
              ...initial,
              enabled: true,
              providers: sources,
              allowUsers: true,
              revision: 1,
            },
          });
        });
        await page.goto(origin + "/admin/fonts/?locale=" + locale);
        const form = page.getByRole("form", { name: t.fontFetchHeading });
        const enabled = form.getByLabel(t.fontFetchEnable, { exact: true });
        const users = form.getByLabel(t.fontFetchUsers, { exact: true });
        const save = form.getByRole("button");
        await enabled.waitFor();
        // Firefox crashed evaluating the collection of checked inputs. Read
        // each control through Playwright, including disabled selections.
        expect(await form.locator("input").count()).toBe(5);
        expect(await form.getByLabel("Debian").count()).toBe(0);
        expect(await form.innerText()).toContain(t.fontWeeklyOwners);
        expect(await enabled.isChecked()).toBe(false);
        expect(await users.isChecked()).toBe(false);
        for (const source of sources) {
          const choice = form.locator(
            `input[name="providers"][value="${source}"]`,
          );
          expect(await choice.isChecked()).toBe(source === "google-fonts");
          expect(await choice.isDisabled()).toBe(true);
        }
        expect(await users.isDisabled()).toBe(true);
        expect(await save.isDisabled()).toBe(true);
        await enabled.press("Space");
        expect(await save.isEnabled()).toBe(true);
        await enabled.press("Space");
        expect(await protectedPage(page)).toBe(false);
        await enabled.press("Space");
        const google = form.getByLabel("Google Fonts");
        await google.uncheck();
        expect(await save.isDisabled()).toBe(true);
        expect(await form.innerText()).toContain(t.fontFetchChoose);
        await google.check();
        for (const name of ["GitHub Releases", "Fontsource"])
          await form.getByLabel(name, { exact: true }).check();
        await users.check();
        expect(await form.innerText()).toContain(t.fontFetchDirty);
        expect(await protectedPage(page)).toBe(true);
        await checkTextReflow(form);
        // Firefox also crashes on evaluateAll for this form's provider inputs.
        // Keep the layout check, measuring one visible checkbox at a time.
        const tops = new Set<number>();
        for (const source of sources) {
          const box = await form
            .locator(`input[name="providers"][value="${source}"]`)
            .boundingBox();
          if (!box) throw new Error("Missing provider checkbox: " + source);
          tops.add(box.y);
        }
        expect(tops.size).toBe(width <= 390 ? 3 : 1);
        if (process.env.CI)
          await annotate(`font-policy-${locale}-${width}.png`, {
            body: await page.screenshot({ fullPage: true }),
            contentType: "image/png",
          });
        await save.click();
        await form.getByText(t.fontFetchSaving).waitFor();
        expect(await form.locator("input:enabled,button:enabled").count()).toBe(
          0,
        );
        await form.evaluate((node) =>
          (node as HTMLFormElement).requestSubmit(),
        );
        expect(await protectedPage(page)).toBe(true);
        barrier.release();
        await form.getByText(t.fontFetchSaved).waitFor();
        expect(actors).toEqual(["admin:user_admin", "admin:user_admin"]);
        expect(csrf).toBe("fixture-csrf");
        expect(body).toEqual({
          enabled: true,
          providers: sources,
          allowUsers: true,
          expectedRevision: 0,
        });
        expect(writes).toEqual([endpoint]);
        expect(await protectedPage(page)).toBe(false);
        expect(await save.isDisabled()).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        barrier.release();
        await page.close();
      }
    });

it("requires an explicit new source when only a hidden legacy selection remains", async () => {
  const { page, origin, errors } = await open({}, "en");
  try {
    await page.route("**" + endpoint, (route) =>
      route.fulfill({
        json: {
          ...initial,
          revision: 4,
          enabled: true,
          providers: ["debian-main"],
        },
      }),
    );
    await page.goto(origin + "/admin/fonts/?locale=en");
    const form = page.locator("#font-fetch-policy form");
    const enabled = form.locator("[name=enabled]");
    await enabled.waitFor();
    expect(await enabled.isChecked()).toBe(false);
    expect(await form.locator("input:checked").count()).toBe(0);
    expect(await protectedPage(page)).toBe(false);
    await enabled.check();
    expect(await form.innerText()).toContain(labels.fontFetchChoose);
    expect(await form.locator("button").isDisabled()).toBe(true);
    await form.getByLabel("Google Fonts").check();
    expect(await form.locator("button").isEnabled()).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

for (const result of ["conflict", "invalid", "denied"])
  it(`reloads without repeating the write after a ${result} reply`, async () => {
    const { page, origin, errors } = await open({}, "en");
    try {
      const methods: string[] = [];
      await page.route("**" + endpoint, (route) => {
        const method = route.request().method();
        methods.push(method);
        if (method === "GET")
          return route.fulfill({
            json:
              methods.length === 1
                ? initial
                : {
                    ...initial,
                    revision: 5,
                    enabled: true,
                    providers: ["github-releases", "debian-main"],
                    fontsourcePaused: true,
                  },
          });
        if (result === "invalid") return route.fulfill({ json: initial });
        return route.fulfill({
          status: result === "conflict" ? 409 : 403,
          json: {
            error: {
              code:
                result === "conflict"
                  ? "FONT_FETCH_POLICY_CONFLICT"
                  : "ADMIN_FORBIDDEN",
            },
          },
        });
      });
      await page.goto(origin + "/admin/fonts/?locale=en");
      const form = page.locator("#font-fetch-policy form");
      await form.locator("[name=enabled]").check();
      await form.locator("button").click();
      await form
        .getByText(
          result === "conflict"
            ? labels.fontFetchConflict
            : result === "denied"
              ? labels.readOnly
              : labels.fontUnconfirmed,
        )
        .waitFor();
      expect(await form.getByLabel("GitHub Releases").isChecked()).toBe(true);
      expect(await form.getByLabel("Google Fonts").isChecked()).toBe(false);
      expect(await form.locator("button").isDisabled()).toBe(true);
      expect(await form.locator("[name=enabled]").isDisabled()).toBe(
        result === "denied",
      );
      expect(
        await page.locator("#fontsource-review #fontsource-preview").count(),
      ).toBe(1);
      expect(methods).toEqual(["GET", "PATCH", "GET"]);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

it("keeps failed reads separate from the restore check and respects read-only mode", async () => {
  const { page, origin, errors } = await open(
    {
      "/admin/api/v1/system/status": {
        maintenance: "read-only",
        worker: "running",
        writeEnabled: false,
        fontsourcePaused: true,
      },
    },
    "en",
  );
  try {
    let reads = 0;
    await page.route("**" + endpoint, (route) =>
      route.fulfill({
        json:
          ++reads === 1
            ? { ...initial, providers: ["fontsource", "fontsource"] }
            : {
                ...initial,
                enabled: true,
                allowUsers: true,
                providers: ["github-releases"],
              },
      }),
    );
    await page.goto(origin + "/admin/fonts/?locale=en");
    const panel = page.locator("#font-fetch-policy");
    await panel.getByText(labels.fontFetchReadFailed).waitFor();
    expect(await panel.locator("form").isVisible()).toBe(false);
    await panel.getByRole("button", { name: labels.fontFetchRetry }).click();
    await panel.getByText(labels.readOnly).waitFor();
    expect(await panel.getByLabel("GitHub Releases").isChecked()).toBe(true);
    expect(await panel.locator("[name=allowUsers]").isChecked()).toBe(true);
    expect(await panel.locator("form :enabled:is(input,button)").count()).toBe(
      0,
    );
    expect(await page.locator("#fontsource-preview").count()).toBe(0);
    expect(await page.locator("#fontsource-review").innerText()).toContain(
      labels.fontsourcePaused,
    );
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

it("preserves an edit while writes are paused and blocks a different administrator", async () => {
  const status = {
    writeEnabled: true,
    worker: "running",
    maintenance: "normal",
  };
  const identity = { role: "owner", userId: "user_one" };
  const { page, origin, errors } = await open(
    { "/admin/api/v1/system/status": status, "/admin/api/v1/me": identity },
    "en",
  );
  try {
    await page.goto(origin + "/admin/fonts/?locale=en");
    const form = page.locator("#font-fetch-policy form");
    const enabled = form.locator("[name=enabled]");
    const save = form.locator("button");
    await enabled.check();
    await form.getByLabel("GitHub Releases").check();
    status.writeEnabled = false;
    await triggerRefreshAndWaitForBody(
      page,
      "/admin/api/v1/system/status",
      "visibilitychange",
    );
    await expect.poll(() => save.isDisabled()).toBe(true);
    expect(await protectedPage(page)).toBe(true);
    status.writeEnabled = true;
    await triggerRefreshAndWaitForBody(
      page,
      "/admin/api/v1/system/status",
      "visibilitychange",
    );
    await expect.poll(() => save.isEnabled()).toBe(true);
    expect(await form.getByLabel("GitHub Releases").isChecked()).toBe(true);
    identity.userId = "user_two";
    await triggerRefreshAndWaitForBody(
      page,
      "/admin/api/v1/me",
      "visibilitychange",
    );
    await expect.poll(() => enabled.isDisabled()).toBe(true);
    expect(await save.isDisabled()).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

it("turns downloads off without resetting saved choices or lifting a restore pause", async () => {
  const { page, origin, errors } = await open({}, "en");
  try {
    const saved = {
      enabled: true,
      allowUsers: true,
      providers: ["fontsource"],
      revision: 7,
      fontsourcePaused: true,
    };
    let body: unknown;
    await page.route("**" + endpoint, (route) => {
      if (route.request().method() === "GET")
        return route.fulfill({ json: saved });
      body = route.request().postDataJSON();
      return route.fulfill({ json: { ...saved, enabled: false, revision: 8 } });
    });
    await page.goto(origin + "/admin/fonts/?locale=en");
    const form = page.locator("#font-fetch-policy form");
    await form.locator("[name=enabled]").uncheck();
    await form.locator("button").click();
    await form.getByText(labels.fontFetchSaved).waitFor();
    expect(body).toEqual({
      enabled: false,
      allowUsers: true,
      providers: ["fontsource"],
      expectedRevision: 7,
    });
    expect(await form.getByLabel("Fontsource").isChecked()).toBe(true);
    expect(await page.locator("#fontsource-preview").count()).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});
