import { adminPageRoutes } from "../../apps/admin-web/src/browser-pages.js";
import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { staticContentSecurityPolicy } from "../../apps/admin-web/src/content-security-policy.js";
import { startEditorBrowserFixture } from "../fixtures/editor-browser-server.mjs";
import {
  accessibilityViolations,
  type AccessibilityException,
} from "../helpers/accessibility.js";
import {
  answers,
  editorJob,
  failedPreview,
  jobId,
  projectId,
  selectedFinalVersion,
  sourceId,
} from "../fixtures/accessibility-answers.js";
import {
  browserSettings,
  launchTestBrowser,
  newTestPage,
} from "../helpers/browser-engine.js";

interface Screen {
  path: string;
  /** An element which exists only when the final content is shown. */
  ready: string;
  /** Bring the page into another state, such as an open dialog. */
  prepare?: (page: Page) => Promise<void>;
  /** API answers which only this screen needs. */
  answers?: Record<string, unknown>;
  exceptions?: readonly AccessibilityException[];
}

const widths = { narrow: 390, wide: 1440 };
const height = 900;
// WebKit is slower. There, two views cover each width and each theme once.
const views = (
  [
    ["narrow", "light"],
    ["wide", "dark"],
    ["wide", "light"],
    ["narrow", "dark"],
  ] as const
).slice(0, browserSettings().engine === "webkit" ? 2 : 4);
const editorPath = `/app/projects/${projectId}/edit/`;
const openDialog = (name: string) => async (page: Page) => {
  await page.locator("#editor-more summary").click();
  await page.locator(`[data-editor-dialog="${name}"]`).click();
  await page.locator(`#${name}[open]`).waitFor();
};

/**
 * To add a screen, add an entry here and its API answers to
 * `tests/fixtures/accessibility-answers.ts`. A request to an API path without
 * an answer fails the test and names the path.
 */
const screens: Record<string, Screen> = {
  home: { path: "/en/", ready: ".hero h1" },
  docs: { path: "/en/docs/", ready: "main h1" },
  "docs article": { path: "/en/docs/api/", ready: "main h1" },
  downloads: { path: "/en/downloads/", ready: "main h1" },
  status: { path: "/status/?locale=en", ready: "[data-rendering-status]" },
  "missing page": { path: "/en/missing/", ready: ".back-home a" },
  "expired login": {
    path: "/login/?reason=expired&return_to=%2Fapp%2F",
    ready: "#login-expired:not([hidden])",
  },
  login: { path: "/login/", ready: "#password-login" },
  "app: convert": { path: "/app/", ready: "#app-recent-jobs table" },
  "app: convert several files": {
    path: "/app/",
    ready: "#app-recent-jobs table",
    prepare: async (page) => {
      const file = (name: string) => ({
        name,
        mimeType: "application/x-tex",
        buffer: Buffer.from("\\documentclass{article}"),
      });
      await page
        .locator("#app-files")
        .setInputFiles([file("report.tex"), file("slides.tex")]);
      await page.locator('#app-file-mode input[value="together"]').check();
      await page.locator("#app-selection-files .files").waitFor();
      await page.locator("#app-entrypoints input").first().waitFor();
    },
  },
  "app: history": { path: "/app/history/", ready: "#app-history table" },
  "app: job": {
    path: `/app/jobs/${jobId}/`,
    ready: "#app-job-detail .job-technical",
  },
  "app: source": {
    path: `/app/sources/${sourceId}/`,
    ready: "#app-source-detail table",
  },
  "app: projects": { path: "/app/projects/", ready: "#app-projects tbody tr" },
  "app: project": {
    path: `/app/projects/${projectId}/`,
    ready: "#revisions summary",
  },
  "app: project with a final version": {
    path: `/app/projects/${projectId}/`,
    answers: selectedFinalVersion,
    ready: ".fin summary",
  },
  "app: environment": {
    path: "/app/environment/",
    ready: "#app-environment-summary table",
  },
  "admin: dashboard": { path: "/admin/", ready: "#dashboard-status" },
  "admin: users": { path: "/admin/users/", ready: "#content table" },
  "admin: service accounts": {
    path: "/admin/service-accounts/",
    ready: "#content table",
  },
  "admin: new service account": {
    path: "/admin/service-accounts/",
    ready: "#content table",
    prepare: async (page) => {
      await page.locator("#account-create").click();
      await page.locator("dialog[open]").waitFor();
    },
  },
  "admin: API keys": { path: "/admin/api-keys/", ready: "#content table" },
  "admin: jobs": { path: "/admin/jobs/", ready: "#content table" },
  "admin: job": {
    path: `/admin/jobs/?job=${jobId}`,
    ready: "#errors-view .issue",
    prepare: async (page) => {
      if (await page.locator("#log-panel:not([open])").count())
        await page.locator("#log-panel > summary").click();
      await page.locator("#log-view", { hasText: "A long line" }).waitFor();
    },
  },
  "admin: sources": { path: "/admin/sources/", ready: "#content table" },
  "admin: source": {
    path: `/admin/sources/?source=${sourceId}`,
    ready: "#source-meta",
  },
  "admin: TeX environment": {
    path: "/admin/tex-environment/",
    ready: "#tex-operation article",
  },
  "admin: updates": {
    path: "/admin/updates/",
    ready: "#update-operation article",
  },
  "admin: system": { path: "/admin/system/", ready: "[data-maint]" },
  "admin: settings": { path: "/admin/settings/", ready: "#content table" },
  "admin: backups": { path: "/admin/backups/", ready: "#retention-summary" },
  "admin: audit log": {
    path: "/admin/audit-logs/",
    ready: "#audit-table table",
  },
  "admin: audit log details": {
    path: "/admin/audit-logs/",
    ready: "#audit-table table",
    prepare: async (page) => {
      await page.locator("#audit-table summary").first().click();
      await page.locator("[data-log]").first().click();
      await page.locator("dialog[open] details > summary").click();
    },
  },
  "admin: render": {
    path: "/admin/render/",
    ready: "#project-files",
    prepare: async (page) => {
      await page.locator("#project-files").setInputFiles({
        name: "main.tex",
        mimeType: "application/x-tex",
        buffer: Buffer.from(
          "\\documentclass{article}\\begin{document}\\end{document}",
        ),
      });
      await page.locator("#render-summary").waitFor();
      await page.locator("#render-target:not([disabled])").waitFor();
    },
  },
  "admin: API docs": {
    path: "/admin/docs/",
    ready: "main h1",
    prepare: (page) => page.locator(".top .menu > summary").click(),
  },
  editor: { path: editorPath, ready: "#editor-canvas" },
  "editor: preview": {
    path: editorPath,
    ready: "#editor-canvas",
    prepare: async (page) => {
      // Only a narrow window has this tab.
      await page.setViewportSize({ width: widths.narrow, height });
      await page.locator('#editor-panels [data-panel="preview"]').click();
    },
  },
  "editor: errors": {
    path: editorPath,
    answers: failedPreview,
    ready: "#editor-error-list li",
    prepare: async (page) => {
      await page.setViewportSize({ width: widths.narrow, height });
      await page.locator("#editor-error-tab").click();
      await page.locator("#editor-error-list li").waitFor();
    },
  },
  "editor: files": {
    path: editorPath,
    ready: "#editor-canvas",
    prepare: async (page) => {
      await page.locator("#editor-file-menu summary").click();
    },
  },
  "editor: search": {
    path: editorPath,
    ready: "#editor-canvas",
    prepare: async (page) => {
      await page.locator("#editor-file-menu summary").click();
      await page.locator("#editor-search").click();
      await page.locator(".cm-search").waitFor();
    },
  },
  "editor: conflict": {
    path: editorPath,
    ready: "#editor-canvas",
    prepare: (page) =>
      page.locator("#editor-conflict-dialog").evaluate((dialog) => {
        for (const text of dialog.querySelectorAll("pre"))
          text.textContent = "A line of the document.\n".repeat(200);
        for (const item of dialog.querySelectorAll<HTMLElement>("[hidden]"))
          item.hidden = false;
        (dialog as HTMLDialogElement).showModal();
      }),
  },
  "editor: settings": {
    path: editorPath,
    ready: "#editor-canvas",
    prepare: openDialog("editor-settings-dialog"),
  },
};

let browser: Browser | undefined;
let fixture: Awaited<ReturnType<typeof startEditorBrowserFixture>> | undefined;
beforeAll(async () => {
  fixture = await startEditorBrowserFixture();
  // The editor starts with the finished compilation of its document.
  fixture.state.job = editorJob;
  browser = await launchTestBrowser();
});
afterAll(async () => {
  await browser?.close();
  await fixture?.close();
});

async function openPage(extraAnswers: Screen["answers"] = {}) {
  if (!browser || !fixture) throw new Error("Web fixture did not start");
  const { origin } = fixture;
  const page = await newTestPage(browser, { locale: "en-US" });
  page.setDefaultTimeout(8_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const known: Record<string, unknown> = { ...answers, ...extraAnswers };
  const answered = (path: string) => Object.hasOwn(known, path);
  // The fixture server answers for the editor's document and its result.
  const byServer = (path: string) =>
    path.startsWith(`/app/api/v1/projects/${projectId}/draft`) ||
    path.startsWith(`/app/api/v1/jobs/${editorJob.jobId}/`);
  await page.route(
    ({ pathname }) =>
      answered(pathname) ||
      (/^(\/app|\/admin)?\/api\//.test(pathname) && !byServer(pathname)),
    (route) => {
      const { pathname } = new URL(route.request().url());
      if (!answered(pathname)) {
        errors.push(`No answer for ${pathname}`);
        return route.fulfill({ status: 404, json: {} });
      }
      const body = known[pathname];
      return route.fulfill(
        typeof body === "string"
          ? { contentType: "text/plain", body }
          : { json: body },
      );
    },
  );
  return { page, errors, origin };
}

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
          const unclear = await page
            .locator("a[href], button:enabled")
            .evaluateAll((elements) => {
              const palette = getComputedStyle(document.documentElement);
              const probe = document.createElement("span");
              document.body.append(probe);
              const cues = ["--accent", "--accent-hover", "--danger"].map(
                (key) => {
                  probe.style.color = palette.getPropertyValue(key);
                  return getComputedStyle(probe).color;
                },
              );
              probe.remove();
              return elements
                .filter((element) => {
                  if (
                    !element.getClientRects().length ||
                    element.closest(
                      ".cm-editor, .seg, .menu > div, .brand, [aria-current]",
                    )
                  )
                    return false;
                  const s = getComputedStyle(element);
                  return !(
                    s.textDecorationLine.includes("underline") ||
                    cues.includes(s.color) ||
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
          for (const item of await accessibilityViolations(page, exceptions))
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
