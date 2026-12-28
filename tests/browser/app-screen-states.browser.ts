import type { Browser, Locator, Page, Request } from "playwright";
import { operationMessages } from "../../packages/shared/src/ai-messages.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createWebApp } from "../../apps/admin-web/src/app.js";
import {
  appCatalog,
  type AppMessage,
} from "../../apps/admin-web/src/app-messages.js";
import {
  displayLocales,
  type DisplayLocale,
} from "../../packages/shared/src/locale.js";
import {
  holdResponse,
  launchTestBrowser,
  newTestPage,
  routeConnectionCheck,
  triggerRefreshAndWaitForBody,
} from "../helpers/browser-engine.js";

const origin = "http://127.0.0.1:43172";
const projectId = `project_${"a".repeat(32)}`;
const projectName = "Test <Project>";
const environment = {
  texliveVersion: "2026",
  engines: ["lualatex"],
  engineOutputs: [
    { engine: "lualatex", pdf: true, svg: false, placement: false },
  ],
  shellEscape: false,
  networkAccess: true,
};
const environmentSearches = [
  { kind: "package", names: ["pgf", "pgfplots"], status: 503 },
  {
    kind: "font",
    names: ["Harano Aji Gothic", "Harano Aji Mincho"],
    status: 502,
  },
] as const;
const emptyPage = { items: [], hasMore: false, nextCursor: null };
const collectionScreens = [
  {
    path: "/app/history/",
    api: "/app/api/v1/jobs",
    selector: "#app-history",
    empty: "noConversionHistory",
    data: emptyPage,
  },
  {
    path: "/app/projects/",
    api: "/app/api/v1/projects",
    selector: "#app-projects",
    empty: "noProjectsYet",
    data: emptyPage,
  },
  {
    path: `/app/projects/${projectId}/`,
    api: `/app/api/v1/projects/${projectId}`,
    selector: "#app-project-detail",
    empty: "noRevisionsYet",
    data: {
      displayName: projectName,
      revisions: [],
      revisionsHasMore: false,
      revisionsNextCursor: null,
    },
  },
] as const;

let browser: Browser | undefined;
const bytes = new Uint8Array();
const app = createWebApp({
  version: "1.0.0",
  archiveName: "test.zip",
  manifest: bytes,
  installer: bytes,
  uninstaller: bytes,
  commonInstaller: bytes,
  commonUninstaller: bytes,
  archive: bytes,
  gatewayOpenApi: bytes,
  rendererOpenApi: bytes,
  adminOpenApi: bytes,
});

beforeAll(async () => {
  browser = await launchTestBrowser();
});
afterAll(async () => {
  await browser?.close();
});

async function openPage(locale: DisplayLocale) {
  if (!browser) throw new Error("Browser not started");
  const page = await newTestPage(browser, {
    viewport: { width: 320, height: 800 },
  });
  page.setDefaultTimeout(5000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route(`${origin}/**`, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/auth/session")
      return route.fulfill({ json: { csrfToken: "test-csrf" } });
    if (path === "/app/api/v1/me")
      return route.fulfill({ json: { isAdmin: false } });
    if (path === `/app/api/v1/projects/${projectId}/final-version`)
      return route.fulfill({
        json: { projectId, selectionRevision: null, finalVersion: null },
      });
    if (path.startsWith("/app/api/")) {
      errors.push(`Unexpected API request: ${request.method()} ${path}`);
      return route.fulfill({ status: 404 });
    }
    // WebKit's intercepted navigations may omit the browser's language header.
    const headers = new Headers(await request.allHeaders());
    headers.set("Accept-Language", locale);
    const response = await app.request(request.url(), {
      headers,
      redirect: "manual",
    });
    return route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: Buffer.from(await response.arrayBuffer()),
    });
  });
  await routeConnectionCheck(page, origin);
  return { page, errors };
}

function distinctMessage(locale: DisplayLocale, key: AppMessage) {
  const value = appCatalog(locale)[key];
  if (locale !== "en")
    expect(value, `${locale} ${key}`).not.toBe(appCatalog("en")[key]);
  return value;
}

async function submitSearch(
  input: Locator,
  button: Locator,
  kind: "package" | "font",
  query: string,
) {
  const page = input.page();
  await input.fill(query);
  expect(await input.inputValue()).toBe(query);
  // The table and notices above the form can wrap differently after a font swap.
  const events = await button.evaluateHandle(
    async (node: HTMLButtonElement) => {
      await document.fonts.ready;
      const seen = {
        pressed: false,
        released: false,
        clicked: false,
        submitted: false,
      };
      node.addEventListener("pointerdown", () => {
        seen.pressed = true;
      });
      node.addEventListener("pointerup", () => {
        seen.released = true;
      });
      node.addEventListener(
        "click",
        () => {
          seen.clicked = true;
        },
        { once: true },
      );
      node.form?.addEventListener(
        "submit",
        (event) => {
          seen.submitted = event.submitter === node && event.defaultPrevented;
        },
        { once: true },
      );
      return seen;
    },
  );
  const prefix = `${origin}/app/api/v1/environment/`;
  const requests: string[] = [];
  const record = (request: Request) => {
    if (request.url().startsWith(prefix)) requests.push(request.url());
  };
  page.on("request", record);
  try {
    await button.click();
    await expect
      .poll(async () => (await events.jsonValue()).released)
      .toBe(true);
    // Firefox automation sometimes delivers only the release of a click. Press
    // again only then: a press that reached the button must submit the form.
    if (!(await events.jsonValue()).pressed) await button.click();
    // Distinguish a missed click from a rejected submit or a wrong request.
    await expect
      .poll(async () => ({ ...(await events.jsonValue()), requests }))
      .toEqual({
        pressed: true,
        released: true,
        clicked: true,
        submitted: true,
        requests: [
          `${prefix}${kind}s/search?query=${encodeURIComponent(query)}`,
        ],
      });
  } finally {
    page.off("request", record);
    await events.dispose();
  }
}

async function expectHttpError(
  page: Page,
  locale: DisplayLocale,
  status = 503,
) {
  const alert = page.getByRole("alert");
  const message = distinctMessage(locale, "couldNotCompleteTheOperationPlease");
  await expect
    .poll(() =>
      alert.evaluate(
        (node) =>
          node.querySelector(".notice > div")?.firstChild?.textContent ??
          node.firstChild?.textContent,
      ),
    )
    .toBe(message);
  const diagnostic = distinctMessage(
    locale,
    "theServerReturnedHttpStatus",
  ).replace("{status}", String(status));
  const code = alert.locator("code");
  await expect.poll(() => code.textContent()).toBe(`HTTP_ERROR: ${diagnostic}`);
  await alert
    .getByText(distinctMessage(locale, "showTechnicalDetails"), { exact: true })
    .click();
  await code.waitFor();
}

async function expectPageFits(page: Page, controls: Locator[]) {
  const width = await page.evaluate(() => innerWidth);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(width);
  for (const control of controls) {
    // A menu moves into view on the toggle event, just after it opens.
    await expect
      .poll(async () => (await control.boundingBox())?.x)
      .toBeGreaterThanOrEqual(0);
    const box = await control.boundingBox();
    if (!box) throw new Error("A control has no visible bounds");
    expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
  }
}

describe("Localized user Web states", () => {
  it("clears the active loading status when account startup fails", async () => {
    const locale = "de";
    const { page, errors } = await openPage(locale);
    const screens = [
      ...collectionScreens,
      { path: "/app/environment/", selector: "#app-environment-summary" },
    ];
    try {
      for (const { path, selector } of screens) {
        const ready = holdResponse();
        await page.route(
          `${origin}/app/api/v1/me`,
          async (route) => {
            await ready.wait;
            await route.fulfill({ status: 503 });
          },
          { times: 1 },
        );
        const panel = page.locator(selector);
        try {
          await page.goto(origin + path);
          expect(await panel.getByRole("status").innerText()).toBe(
            distinctMessage(locale, "loading"),
          );
        } finally {
          ready.release();
        }
        await expectHttpError(page, locale);
        expect(await panel.locator("[data-app-loading]").count(), path).toBe(0);
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it.each(["de", "ja"] as const)(
    "%s shows list loading, empty, and failed states and confirms project deletion",
    async (locale) => {
      const { page, errors } = await openPage(locale);
      const messages = appCatalog(locale);
      try {
        for (const screen of collectionScreens) {
          const ready = holdResponse();
          let fail = false;
          await page.route(
            (url) => url.pathname === screen.api,
            async (route) => {
              expect(route.request().method()).toBe("GET");
              expect(route.request().headers()["accept-language"]).toBe(locale);
              await ready.wait;
              if (fail) await route.fulfill({ status: 503 });
              else await route.fulfill({ json: screen.data });
            },
          );
          const panel = page.locator(screen.selector);
          const loading = panel.getByRole("status");
          try {
            await page.goto(origin + screen.path);
            expect(await page.locator("html").getAttribute("lang")).toBe(
              locale,
            );
            const menu = page.locator(".top .menu > summary");
            await menu.press("Enter");
            await page
              .getByRole("navigation", {
                name: messages.applicationNavigation,
                exact: true,
              })
              .waitFor();
            await menu.press("Escape");
            expect(await loading.innerText()).toBe(
              distinctMessage(locale, "loading"),
            );
          } finally {
            ready.release();
          }
          await panel
            .getByText(distinctMessage(locale, screen.empty), { exact: true })
            .waitFor();
          expect(await loading.count()).toBe(0);
          if (screen.empty === "noRevisionsYet") {
            await panel
              .getByRole("heading", { name: projectName, exact: true })
              .waitFor();
            const more = panel.locator(".head summary");
            await more.click();
            const remove = panel.getByRole("button", {
              name: messages.deleteProject,
            });
            await expectPageFits(page, [remove]);
            await remove.click();
            const dialog = page.locator("dialog[open]");
            const paragraphs = distinctMessage(
              locale,
              "removeThisProjectFromYourList",
            ).split("\n\n");
            expect(paragraphs).toHaveLength(2);
            const explanation = dialog.locator("form > p + p");
            await explanation.first().waitFor();
            expect(await explanation.allTextContents()).toEqual(paragraphs);
            expect(await explanation.locator("*").count()).toBe(0);
            for (const paragraph of paragraphs)
              await dialog.getByText(paragraph, { exact: true }).waitFor();
            expect(await dialog.innerText()).toContain(
              operationMessages[locale].revisionZip,
            );
            expect(await dialog.locator("button:focus").innerText()).toBe(
              messages.projectCancel,
            );
            await page.keyboard.press("Escape");
            await expect
              .poll(() => more.evaluate((el) => el === document.activeElement))
              .toBe(true);
          }
          fail = true;
          await page.reload();
          await expectHttpError(page, locale);
          expect(await panel.innerText()).toBe("");
          await expectPageFits(page, [page.locator("#app-error summary")]);
        }
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    },
  );

  it.each(["de", "ja"] as const)(
    "%s renders environment capabilities and package and font search states",
    async (locale) => {
      const { page, errors } = await openPage(locale);
      const messages = appCatalog(locale);
      const ready = holdResponse();
      try {
        let fail = false,
          shellEscape = false;
        await page.route(`${origin}/app/api/v1/environment`, async (route) => {
          await ready.wait;
          if (fail) await route.fulfill({ status: 503 });
          else await route.fulfill({ json: { ...environment, shellEscape } });
        });
        for (const { kind, names, status } of environmentSearches) {
          await page.route(
            (url) => url.pathname === `/app/api/v1/environment/${kind}s/search`,
            async (route) => {
              const query = new URL(route.request().url()).searchParams.get(
                "query",
              );
              if (query === "unavailable") return route.fulfill({ status });
              return route.fulfill({
                json: {
                  matches:
                    query === "matches" || query === "legacy" ? names : [],
                  ...(query === "legacy" && { state: "not_checked" }),
                },
              });
            },
          );
        }
        await page.goto(`${origin}/app/environment/`);
        expect(await page.locator("html").getAttribute("lang")).toBe(locale);
        const summary = page.locator("#app-environment-summary");
        expect(await summary.getByRole("status").innerText()).toBe(
          distinctMessage(locale, "loading"),
        );
        ready.release();
        const table = summary.getByRole("table", {
          name: distinctMessage(locale, "verificationByEngine"),
        });
        await table.waitFor();
        const row = table.getByRole("row").filter({
          has: page.getByRole("rowheader", { name: "LuaLaTeX", exact: true }),
        });
        expect(await row.locator("td .state").allTextContents()).toEqual([
          messages.verified,
          messages.unverified,
          messages.unverified,
        ]);
        const limits = page.locator("#app-limits dd");
        expect(await limits.allTextContents()).toEqual([
          "2026",
          messages.shellEscapeDisabled + messages.shellEscapePackages,
          messages.enabled,
        ]);
        if (locale === "ja")
          expect(messages.shellEscapeDisabled).toBe("無効（安全のため）");
        expect(await limits.nth(1).locator(".small.muted").innerText()).toBe(
          locale === "ja"
            ? "外部プログラムを実行する機能は使えません。"
            : "Paketfunktionen, die externe Programme starten, sind nicht verfügbar.",
        );
        expect(await limits.nth(1).innerText()).not.toContain("\\write18");
        shellEscape = true;
        await page.reload();
        await limits.nth(1).waitFor();
        expect(await limits.nth(1).textContent()).toBe(messages.enabled);

        for (const { kind, names, status } of environmentSearches) {
          const form = page.locator("#app-environment-search");
          await form.locator("select").selectOption(kind + "s");
          const search = form.getByRole("searchbox", {
            name: messages.name,
            exact: true,
          });
          const button = form.getByRole("button", {
            name: messages.search,
            exact: true,
          });
          const result = page.locator("#app-environment-results");
          const submit = (query: string) =>
            submitSearch(search, button, kind, query);
          await submit("legacy");
          await expect
            .poll(() => result.textContent())
            .toContain(messages.inventoryUnavailable);
          expect(await result.locator("li").allTextContents()).toEqual(names);
          await submit("no matches");
          await expect
            .poll(() => result.textContent())
            .toContain(messages.fileMissing.replace("{file}", "no matches"));
          await submit("matches");
          await expect
            .poll(() => result.locator("li").allTextContents())
            .toEqual(names);
          await submit("unavailable");
          await expectHttpError(page, locale, status);
          expect(await result.textContent()).toBe("");
          await page.locator("#app-error summary").click();
          await expectPageFits(page, [search, button]);
        }
        fail = true;
        await page.reload();
        await expectHttpError(page, locale);
        expect(await summary.innerText()).toBe("");
        // A successful search must not hide that the environment is missing.
        const form = page.locator("#app-environment-search");
        await form.locator("select").selectOption("packages");
        await submitSearch(
          form.getByRole("searchbox"),
          form.locator("button[type=submit]"),
          "package",
          "matches",
        );
        await page.locator("#app-environment-results li").first().waitFor();
        expect(await page.locator("#app-error code").count()).toBe(1);
        expect(errors).toEqual([]);
      } finally {
        ready.release();
        await page.close();
      }
    },
  );

  it.each(displayLocales)(
    "shows the full search choices on desktop and mobile in %s",
    async (locale) => {
      const { page, errors } = await openPage(locale);
      try {
        await page.route(origin + "/app/api/v1/environment", (route) =>
          route.fulfill({ json: environment }),
        );
        await page.goto(origin + "/app/environment/");
        const form = page.locator("#app-environment-search");
        const select = form.locator("select");
        for (const width of [1280, 721, 320]) {
          await page.setViewportSize({ width, height: 800 });
          for (const value of ["packages", "fonts"]) {
            await select.selectOption(value);
            const fits = await select.evaluate(
              async (node: HTMLSelectElement) => {
                await document.fonts.ready;
                const style = getComputedStyle(node);
                // Native selects can report clientWidth even when the text is clipped.
                const probe = document.createElement("span");
                Object.assign(probe.style, {
                  position: "absolute",
                  visibility: "hidden",
                  whiteSpace: "nowrap",
                  fontSize: style.fontSize,
                  fontWeight: style.fontWeight,
                  fontFamily: style.fontFamily,
                  letterSpacing: style.letterSpacing,
                });
                probe.textContent = node.selectedOptions[0]?.text ?? "";
                document.body.append(probe);
                const available =
                  node.clientWidth -
                  parseFloat(style.paddingLeft) -
                  parseFloat(style.paddingRight);
                const measured = probe.scrollWidth;
                probe.remove();
                const fits =
                  measured <= Math.ceil(available) &&
                  node.scrollWidth <= node.clientWidth &&
                  document.documentElement.scrollWidth <= window.innerWidth;
                return fits;
              },
            );
            expect(fits, locale + " " + String(width) + " " + value).toBe(true);
          }
        }
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    },
  );

  it.each(["ja", "de", "es"] as const)(
    "fits both search choices at 320px and explains loadable names in %s",
    async (locale) => {
      const { page, errors } = await openPage(locale);
      const labels = appCatalog(locale);
      const provides = "one two three four five six seven eight nine ten".split(
        " ",
      );
      try {
        await page.setViewportSize({ width: 320, height: 800 });
        await page.route(origin + "/app/api/v1/environment", (route) =>
          route.fulfill({ json: environment }),
        );
        await page.route("**/environment/packages/search?*", (route) => {
          const params = new URL(route.request().url()).searchParams;
          const name = params.get("query");
          if (name === "bundle")
            return route.fulfill({
              json: {
                matches: [],
                check: {
                  name,
                  available: false,
                  reason: "distribution_only",
                  provides,
                  providesTruncated: true,
                },
              },
            });
          if (name === "part")
            return route.fulfill({
              json: params.has("cursor")
                ? { matches: ["partB"] }
                : { matches: ["partA"], nextCursor: "1" },
            });
          if (name === "TikZ")
            return route.fulfill({
              json: { matches: [], suggestedName: "tikz" },
            });
          if (name === "minted" || name === "pythontex")
            return route.fulfill({
              json: {
                matches: [name],
                check: {
                  name,
                  available: true,
                  kind: "package",
                  externalProcessing: {
                    state: "depends_on_use",
                    requires:
                      name === "minted" ? "shell_escape" : "separate_program",
                  },
                },
              },
            });
          const isClass = name?.startsWith("article.");
          const wrong = name === "article.sty" || name === "tikz.cls";
          return route.fulfill({
            json: {
              matches: [isClass ? "article" : "tikz"],
              check: {
                name,
                available: !wrong,
                ...(wrong ? { reason: "wrong_kind" } : {}),
                kind: isClass ? "class" : "package",
              },
            },
          });
        });
        await page.goto(origin + "/app/environment/");
        const form = page.locator("#app-environment-search"),
          select = form.locator("select"),
          input = form.getByRole("searchbox"),
          result = page.locator("#app-environment-results");
        await expectPageFits(page, [select, input, form.getByRole("button")]);
        expect(await select.locator("option").allTextContents()).toEqual([
          labels.packages,
          labels.fonts,
        ]);
        expect((await select.boundingBox())?.width).toBe(
          (await input.boundingBox())?.width,
        );
        const search = async (name: string) => {
          await input.fill(name);
          expect(await result.textContent()).toBe("");
          await form.getByRole("button").click();
        };
        await search("article.cls");
        await result
          .getByText(labels.classAvailable.replace("{name}", "article"))
          .waitFor();
        expect(await result.locator("code").textContent()).toBe(
          "\\documentclass{article}",
        );
        await search("tikz");
        await result
          .getByText(labels.packageAvailable.replace("{name}", "tikz"))
          .waitFor();
        expect(await result.locator("code").textContent()).toBe(
          "\\usepackage{tikz}",
        );
        await search("article.sty");
        await result
          .getByText(
            labels.wrongKindClass
              .replace("{file}", "article.sty")
              .replace("{name}", "article"),
          )
          .waitFor();
        expect(await result.locator("code").textContent()).toBe(
          "\\documentclass{article}",
        );
        await search("tikz.cls");
        await result
          .getByText(
            labels.wrongKindPackage
              .replace("{file}", "tikz.cls")
              .replace("{name}", "tikz"),
          )
          .waitFor();
        expect(await result.locator("code").textContent()).toBe(
          "\\usepackage{tikz}",
        );
        for (const [name, warning] of [
          ["minted", labels.packageShell],
          ["pythontex", labels.packageProgram],
        ] as const) {
          await search(name);
          expect(await result.locator(".notice.warning").innerText()).toBe(
            warning,
          );
          expect(await result.locator("strong").innerText()).toBe(
            labels.packageInstalled.replace("{name}", name),
          );
          expect(await result.innerText()).not.toContain(
            labels.packageAvailable.replace("{name}", name),
          );
          expect(await result.locator("code").textContent()).toBe(
            `\\usepackage{${name}}`,
          );
        }
        if (locale === "es") {
          await search("TikZ");
          await result
            .getByText("TikZ no está disponible. Use tikz.")
            .waitFor();
          expect(labels.searchHint).toBe("Pruebe con parte del nombre.");
        }
        await search("bundle");
        await result
          .getByText(labels.distributionOnly.replace("{name}", "bundle"))
          .waitFor();
        const bundle = await result.innerText();
        expect(bundle).toContain(labels.loadableNames);
        expect(bundle).toContain(provides.join(", "));
        expect(bundle).toContain(labels.loadableNamesTruncated);
        expect(bundle).toContain("10");
        expect(bundle).toContain(labels.searchHint);
        expect(bundle).not.toContain(labels.partialMatches);
        expect(await result.getByRole("button").count()).toBe(0);
        await search("part");
        await result.getByText(labels.partialMatches).waitFor();
        expect(await result.innerText()).not.toContain(
          labels.loadableNamesTruncated,
        );
        await result.getByRole("button", { name: labels.moreResults }).click();
        await result.getByText("partB").waitFor();
        expect(await result.locator("li").allTextContents()).toEqual([
          "partA",
          "partB",
        ]);
        expect(await result.innerText()).not.toContain(labels.partialMatches);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    },
  );

  it("keeps the search button in place when the environment changes during a click", async () => {
    const { page, errors } = await openPage("de");
    const path = "/app/api/v1/environment";
    let engines = environment.engines;
    try {
      await page.route(origin + path, (route) =>
        route.fulfill({ json: { ...environment, engines } }),
      );
      await page.route(origin + path + "/packages/search?query=TikZ", (route) =>
        route.fulfill({ json: { matches: ["tikz"], suggestedName: "tikz" } }),
      );
      await page.goto(origin + "/app/environment/");
      const rows = page.locator("#app-environment-summary tbody tr");
      await rows.first().waitFor();
      const form = page.locator("#app-environment-search");
      await form.getByRole("searchbox").fill("TikZ");
      await page.evaluate(async () => {
        await document.fonts.ready;
      });
      await form.getByRole("button").hover();
      await page.mouse.down();
      try {
        engines = [...environment.engines, "xelatex", "pdflatex"];
        await triggerRefreshAndWaitForBody(page, path, "visibilitychange");
        expect(await rows.count()).toBe(1);
      } finally {
        await page.mouse.up();
      }
      const result = page.locator("#app-environment-results");
      await expect
        .poll(() => result.textContent())
        .toBe("TikZ ist nicht verfügbar. Verwenden Sie tikz.");
      expect(
        await page.locator("#app-environment-results p").textContent(),
      ).toContain("TikZ ist nicht verfügbar. Verwenden Sie tikz.");
      await expect.poll(() => rows.count()).toBe(engines.length);
      expect(await result.locator("li").count()).toBe(0);
      await page.route(
        origin + path + "/packages/search?query=article.cls",
        (route) =>
          route.fulfill({
            json: {
              matches: ["article"],
              check: {
                name: "article.cls",
                available: true,
                state: "installed",
                kind: "class",
              },
            },
          }),
      );
      await form.getByRole("searchbox").fill("article.cls");
      await form.getByRole("button").click();
      await expect
        .poll(() => page.locator("#app-environment-results p").textContent())
        .toContain("\\documentclass");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it.each([200, 503])(
    "keeps the latest search result after an older search returns HTTP %s",
    async (status) => {
      const locale = "de";
      const { page, errors } = await openPage(locale);
      const older = holdResponse();
      const font = holdResponse();
      const searchPath = "/app/api/v1/environment/packages/search";
      const fontSearchPath = `${origin}/app/api/v1/environment/fonts/search?query=Harano`;
      try {
        await page.addInitScript(() => {
          const fetchResponse = window.fetch.bind(window);
          window.fetch = async (input, init) => {
            const response = await fetchResponse(input, init);
            const query = new URL(response.url).searchParams.get("query");
            if (query === "previous" || query === "older") {
              const read = response.json.bind(response);
              response.json = async () => {
                try {
                  return (await read()) as unknown;
                } finally {
                  // Wait for the app's promise handlers to run after the body is read.
                  requestAnimationFrame(() => {
                    document.body.dataset.searchSettled = query;
                  });
                }
              };
            }
            return response;
          };
        });
        await page.route(`${origin}/app/api/v1/environment`, (route) =>
          route.fulfill({ json: environment }),
        );
        await page.route(
          (url) => url.pathname === searchPath,
          async (route) => {
            const query = new URL(route.request().url()).searchParams.get(
              "query",
            );
            if (query === "older") await older.wait;
            await route.fulfill({
              status: query === "older" ? status : 200,
              json: { matches: [`${query ?? "unknown"}-package`] },
            });
          },
        );
        await page.route(fontSearchPath, async (route) => {
          await font.wait;
          await route.fulfill({ json: { matches: ["Harano Aji Gothic"] } });
        });
        await page.goto(`${origin}/app/environment/`);
        await page.getByRole("table").waitFor();
        const form = page.locator("#app-environment-search");
        const input = form.getByRole("searchbox");
        const button = form.getByRole("button");
        const result = page.locator("#app-environment-results li");
        await submitSearch(input, button, "package", "previous");
        await page.locator('body[data-search-settled="previous"]').waitFor();
        expect(await result.allTextContents()).toEqual(["previous-package"]);

        await submitSearch(input, button, "package", "older");
        expect(await result.count()).toBe(0);

        await form.locator("select").selectOption("fonts");
        await submitSearch(input, button, "font", "Harano");
        await form.locator("select").selectOption("packages");
        await submitSearch(input, button, "package", "latest");
        await expect.poll(() => result.textContent()).toBe("latest-package");
        older.release();
        await page.locator('body[data-search-settled="older"]').waitFor();
        expect(await result.textContent()).toBe("latest-package");
        expect(await input.inputValue()).toBe("latest");
        expect(await page.getByRole("alert").textContent()).toBe("");
        font.release();
        await form.locator("select").selectOption("fonts");
        await submitSearch(input, button, "font", "Harano");
        await expect.poll(() => result.textContent()).toBe("Harano Aji Gothic");
        expect(errors).toEqual([]);
      } finally {
        older.release();
        font.release();
        await page.close();
      }
    },
  );

  it.each(["light", "dark"] as const)(
    "keeps German environment controls and its error readable at 200%% in %s mode",
    async (colorScheme) => {
      const locale = "de";
      const { page, errors } = await openPage(locale);
      const messages = appCatalog(locale);
      try {
        await page.emulateMedia({ colorScheme });
        await page.route(`${origin}/app/api/v1/environment`, (route) =>
          route.fulfill({ json: environment }),
        );
        await page.route(
          `${origin}/app/api/v1/environment/fonts/search?*`,
          (route) => route.fulfill({ status: 503 }),
        );
        await page.goto(`${origin}/app/environment/`);
        const table = page.getByRole("table", {
          name: messages.verificationByEngine,
        });
        await table.waitFor();
        await page.setViewportSize({ width: 640, height: 900 });
        await page.evaluate(() => {
          document.documentElement.style.zoom = "2";
        });
        expect(
          await page.evaluate(
            () => matchMedia("(prefers-color-scheme: dark)").matches,
          ),
        ).toBe(colorScheme === "dark");
        const font = page.locator("#app-environment-search");
        await font.locator("select").selectOption("fonts");
        const search = font.getByRole("searchbox", {
          name: messages.name,
          exact: true,
        });
        const button = font.getByRole("button", {
          name: messages.search,
          exact: true,
        });
        await submitSearch(search, button, "font", "Harano Aji");
        await expectHttpError(page, locale);
        await expectPageFits(page, [
          search,
          button,
          page.locator("#app-error summary"),
          page.locator("#app-error code"),
        ]);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    },
  );
});

async function captureScreen(page:import("playwright").Page, name:string, lang:string, variant:string){
  expect(await page.locator("html").getAttribute("lang")).toBe(lang);
  await page.evaluate(async()=>{await document.fonts.ready;});
  await page.screenshot({path:"shots/new/"+name+"-"+lang+"_"+variant+".jpg",fullPage:name!=="delete", type:"jpeg",quality:95,animations:"disabled",caret:"hide"});
}

for (const [variant,width,height,colorScheme] of [["pc",1280,900,"light"],["pc-dark",1280,900,"dark"],["phone",390,844,"light"],["phone-dark",390,844,"dark"]] as const) {
  it.each(["ja","de"] as const)("captures approved screens delete "+variant+" %s", async(locale)=>{

    const {page}=await openPage(locale);
    try {
      await page.emulateMedia({colorScheme});
      await page.setViewportSize({width,height});
      const screen=collectionScreens.find(item=>item.empty==="noRevisionsYet")!;
      await page.route(url=>url.pathname===screen.api,route=>route.fulfill({json:screen.data}));
      await page.goto(origin+screen.path);
      const panel=page.locator(screen.selector);
      await panel.locator(".head summary").click();
      await panel.getByRole("button",{name:appCatalog(locale).deleteProject}).click();
      await page.locator("dialog[open]").waitFor();
      await captureScreen(page,"delete",locale,variant);
    }finally{await page.close();}

  },60000);
}
