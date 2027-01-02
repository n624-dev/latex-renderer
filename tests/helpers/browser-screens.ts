import { familyFixture } from "../fixtures/fonts.js";
import type { Browser, Page } from "playwright";
import { beforeAll } from "vitest";
import { startEditorBrowserFixture } from "../fixtures/editor-browser-server.mjs";
import type { AccessibilityException } from "./accessibility.js";
import {
  launchTestBrowser,
  newTestPage,
  routeConnectionCheck,
} from "./browser-engine.js";
import {
  answers,
  requestAnswers,
  editorJob,
  failedPreview,
  jobId,
  projectId,
  selectedFinalVersion,
  sourceId,
} from "../fixtures/accessibility-answers.js";
export { openGatewayScreen } from "./gateway-screen.js";
export { openClientSetupScreen } from "./client-screen.js";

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

export const widths = { narrow: 390, wide: 1440 };
export const height = 900;
const editorPath = `/app/projects/${projectId}/edit/`;
const fonts = { path: "/app/fonts/", ready: "#font-list [data-action=detail]" };
const openDialog = (name: string) => async (page: Page) => {
  await page.locator("#editor-more summary").click();
  await page.locator(`[data-editor-dialog="${name}"]`).click();
  await page.locator(`#${name}[open]`).waitFor();
};

const keyDialog = (
  action: "issue" | "detail" | "rotate" | "revoke",
): Screen => ({
  path: "/admin/api-keys/",
  ready: "#key-create",
  prepare: async (page) => {
    if (action === "issue") await page.locator("#key-create").click();
    else {
      const menu = page.locator("#content .row-options").first();
      await menu.locator("summary").click();
      await menu.locator(`[data-k-${action}]`).click();
    }
    await page.locator("dialog[open]").waitFor();
  },
});
/**
 * To add a screen, add an entry here and its API answers to
 * `tests/fixtures/accessibility-answers.ts`. A request to an API path without
 * an answer fails the test and names the path.
 */
export const screens: Record<string, Screen> = {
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
  "login: request": {
    path: "/login/?request=1",
    ready: "#external-login",
    answers: requestAnswers,
  },
  "login: waiting": {
    path: "/login/?request=1",
    ready: '[data-request-state="waiting"]',
    answers: { "/auth/request": { state: "waiting" } },
  },
  "login: full": {
    path: "/login/?request=1",
    ready: '[data-request-state="full"]',
    answers: { "/auth/request": { state: "full" } },
  },
  "login: declined": {
    path: "/login/?request=1",
    ready: '[data-request-state="cooldown"]',
    answers: {
      "/auth/request": { state: "cooldown", retryAt: "2027-01-02T09:00:00Z" },
    },
  },
  "admin: external registration": {
    path: "/admin/users/",
    ready: "#user-create",
    answers: { "/auth/config": { backend: "cloudflare-access", methods: [] } },
    prepare: async (page) => {
      await page.locator("#user-create").click();
      await page.locator("dialog[open] summary").click();
      await page.locator('dialog [name="subject"]:enabled').waitFor();
    },
  },
  "admin: link request": {
    path: "/admin/users/",
    ready: "[data-review]",
    answers: requestAnswers,
    prepare: async (page) => {
      await page.locator("[data-review]").click();
      await page.locator('dialog [name="existing"]').check();
      await page
        .locator('dialog select[name="userId"]')
        .selectOption({ label: "Owner" });
      await page.locator('dialog [name="confirmLink"]').waitFor();
    },
  },
  "admin: approve": {
    path: "/admin/users/",
    ready: "[data-review]",
    answers: requestAnswers,
    prepare: async (page) => {
      await page.locator("[data-review]").click();
      await page.locator('dialog[open] [name="role"]').waitFor();
    },
  },
  "app: convert": { path: "/app/", ready: "#app-recent-jobs table" },
  "app: account menu": {
    path: "/app/",
    ready: ".top .menu:has([data-account]:not([hidden])) > summary",
    answers: { "/oauth/relay": true },
    prepare: async (page) => {
      await page.locator(".top .menu > summary").first().click();
      await page.locator('.top a[href="/oauth/relay"]').waitFor();
    },
  },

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
      const rows = page.locator("#app-entrypoints .document-row");
      for (const name of ["report.tex", "slides.tex"]) {
        await rows.getByRole("checkbox", { name, exact: true }).check();
      }
      await page.locator("#app-render-start:enabled").waitFor();
    },
  },
  "app: history": { path: "/app/history/", ready: "#app-history table" },
  "app: job": {
    path: `/app/jobs/${jobId}/`,
    ready: "#app-job-detail .job-technical",
  },
  "app: source": {
    path: `/app/sources/${sourceId}/`,
    ready: "#app-source-jobs[data-source-ready] [data-bundle]",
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
  "app: storage": { path: "/app/storage/", ready: "#storage-projects tr" },
  "app: inputs": { path: "/app/storage/?inputs=true", ready: "#inputs tr" },
  "app: revision cleanup": {
    path: `/app/projects/${projectId}/storage/`,
    ready: "#storage-rows tr",
  },
  "app: fonts": fonts,
  "app: upload font": {
    ...fonts,
    prepare: async (page) => {
      await page.locator("#font-upload").click();
      await page.locator("dialog[open] input[type=file]").waitFor();
    },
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
  "admin: issue API key": keyDialog("issue"),
  "admin: API key details": keyDialog("detail"),
  "admin: rotate API key": keyDialog("rotate"),
  "admin: revoke API key": keyDialog("revoke"),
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
    ready: "#content:has(#source-meta) table[data-daily] tbody tr",
  },
  "admin: TeX environment": {
    path: "/admin/tex-environment/",
    ready: "#tex-operation article",
  },
  "admin: updates": {
    path: "/admin/updates/",
    ready: "#update-operation article",
  },
  "admin: fonts": {
    path: "/admin/fonts/",
    ready: "#font-shared .row-options > summary",
  },
  "admin: system": { path: "/admin/system/", ready: "[data-maint]" },
  "admin: settings": { path: "/admin/settings/", ready: "#content table" },
  "admin: backups": { path: "/admin/backups/", ready: "#retention-summary" },
  "admin: notifications": {
    path: "/admin/notifications/",
    ready: "#content [data-seen]",
  },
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
  "app: render options": {
    path: "/app/",
    answers: {
      "/app/api/v1/me": { userId: "user_owner", role: "owner", isAdmin: true },
    },
    ready: "#app-files",
    prepare: async (page) => {
      await page.locator("#app-files").setInputFiles(
        ["a.tex", "b.tex"].map((name) => ({
          name,
          mimeType: "application/x-tex",
          buffer: Buffer.from("Fixture"),
        })),
      );
      await page.locator("#app-render-options > summary").click();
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
    ready: "#editor-source .cm-content",
    prepare: async (page) => {
      await page.locator("#editor-file-menu summary").click();
      await page.locator("#editor-search").click();
      await page.locator(".cm-search").waitFor();
    },
  },
  "editor: conflict": {
    path: editorPath,
    ready: "#editor-source .cm-content",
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

// The first entry for a URL shows its default state. Dialogs and alternate
// states have their own accessibility checks.
export const routes = Object.values(screens).filter(
  (screen, index, all) =>
    all.findIndex((other) => other.path === screen.path) === index,
);

export function useScreenFixture() {
  let browser: Browser;
  let fixture: Awaited<ReturnType<typeof startEditorBrowserFixture>>;
  beforeAll(async () => {
    fixture = await startEditorBrowserFixture();
    fixture.state.job = editorJob;
    return () => fixture.close();
  });
  beforeAll(async () => {
    browser = await launchTestBrowser();
    return () => browser.close();
  });
  return (
    extraAnswers?: Screen["answers"],
    locale?: string,
    timezoneId?: string,
  ) => openPage(browser, fixture.origin, extraAnswers, locale, timezoneId);
}

async function openPage(
  browser: Browser,
  origin: string,
  extraAnswers: Screen["answers"] = {},
  locale = "en-US",
  timezoneId?: string,
) {
  const page = await newTestPage(browser, {
    locale,
    ...(timezoneId && { timezoneId }),
  });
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
      const body =
        pathname === "/app/api/v1/fonts/families" &&
        !Object.hasOwn(extraAnswers, pathname) &&
        new URL(route.request().url()).searchParams.get("scope") === "shared"
          ? familyFixture("shared")
          : known[pathname];
      return route.fulfill(
        typeof body === "string"
          ? { contentType: "text/plain", body }
          : { json: body },
      );
    },
  );
  const connectionChecks = await routeConnectionCheck(
    page,
    origin,
    known["/oauth/relay"] === true,
  );
  return { page, errors, origin, connectionChecks };
}

export async function openScreen(
  open: ReturnType<typeof useScreenFixture>,
  name: string,
  locale?: string,
) {
  const screen = screens[name];
  if (!screen) throw new Error(`Unknown screen ${name}`);
  const result = await open(screen.answers, locale);
  try {
    const url = new URL(screen.path, result.origin);
    if (locale)
      url.searchParams.set(
        "locale",
        locale === "zh-CN" ? locale : (locale.split("-")[0] ?? locale),
      );
    await result.page.goto(url.href);
    await result.page.locator(screen.ready).first().waitFor();
    await screen.prepare?.(result.page);
    return result;
  } catch (error) {
    await result.page.close();
    throw error;
  }
}
