import {
  checkLayout,
  checkScreenSpacing,
  checkTextReflow,
} from "../helpers/browser-layout.js";
import { startServerSetupWeb } from "../../deploy/scripts/server-setup-web.mjs";
import { importServerSetupReview } from "../../packages/server-setup-core/src/index.mjs";
import { createHash } from "node:crypto";
import type { Browser, Page, Route } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  answers,
  projectId,
  jobId,
} from "../fixtures/accessibility-answers.js";
import { openAdminPage, origin } from "../helpers/admin-page.js";
import {
  browserSettings,
  launchTestBrowser,
  newTestPage,
} from "../helpers/browser-engine.js";
import { routeWebFonts } from "../helpers/browser-web-fonts.js";

function logPng(name: string, png: Buffer) {
  const chunks = png.toString("base64").match(/.{1,768}/g);
  if (!chunks) throw new Error("Empty screenshot");
  const digest = createHash("sha256").update(png).digest("hex");
  // Bound each console event and make missing or reordered lines detectable.
  const lines = chunks.map(
    (chunk, i) => `PNG ${name} ${i + 1}/${chunks.length} ${chunk}`,
  );
  for (let i = 0; i < lines.length; i += 4)
    console.log(lines.slice(i, i + 4).join("\n"));
  console.log(`PNG-SHA256 ${name} ${png.length} ${chunks.length} ${digest}`);
}
async function snapshot(
  page: Page,
  name: string,
  width: number,
  section?: [string, string],
) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    if (
      /fixture-csrf|test-(?:upload|job)-ticket|Bearer (?!%s)/i.test(
        document.body.innerText,
      )
    )
      throw new Error("Unexpected credential text in capture");
    window.scrollTo({ left: 0, top: 0, behavior: "instant" });
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => resolve()),
    );
  });
  expect(await page.evaluate(() => window.innerWidth)).toBe(width);
  let clip;
  if (section) {
    const boundsFor = async (selector: string) => {
      const node = page.locator(selector);
      await node.waitFor();
      const bounds = await node.boundingBox();
      if (!bounds) throw new Error("Missing capture section " + selector);
      return bounds;
    };
    const first = await boundsFor(section[0]);
    const last =
      section[0] === section[1] ? first : await boundsFor(section[1]);
    const y = Math.floor(first.y);
    const height = Math.ceil(last.y + last.height) - y;
    expect(height).toBeGreaterThan(0);
    clip = { x: 0, y, width, height };
  }
  const png = await page.screenshot({
    ...(clip && { clip }),
    type: "png",
    fullPage: true,
    animations: "disabled",
  });
  expect(png.readUInt32BE(16)).toBe(width);
  if (clip) expect(png.readUInt32BE(20)).toBe(clip.height);
  logPng(name + ".png", png);
}

const api = "/admin/api/v1/";
const owner = (
  answers[api + "users"] as { items: [{ id: string; display_name: string }] }
).items[0];
const userId = owner.id;
const now = Date.parse("2026-12-31T01:01:30.000Z");
let browser: Browser;
describe.skipIf(browserSettings().engine !== "chromium")(
  "changed screens",
  () => {
    beforeAll(async () => {
      browser = await launchTestBrowser();
    });
    afterAll(async () => {
      await browser.close();
    });
    function capture(
      screen: string,
      {
        path,
        ready,
        data = {},
        prepare,
        section,
        ja = false,
      }: {
        path: string;
        ready: string;
        data?: Record<string, unknown>;
        prepare?: (page: Page) => Promise<void>;
        section?: [string, string];
        ja?: boolean;
      },
    ) {
      const known: Record<string, unknown> = {
        ...answers,
        "/app/api/v1/me": { isAdmin: false },
        ...data,
      };
      // These lists have only one page. The accessibility fixtures also exercise pagination.
      for (const key of [
        "/admin/api/v1/users",
        "/admin/api/v1/service-accounts",
        "/admin/api/v1/jobs",
        "/app/api/v1/jobs",
        "/app/api/v1/projects",
      ]) {
        known[key] = {
          ...(known[key] as object),
          hasMore: false,
          nextCursor: null,
        };
      }
      const project = "/app/api/v1/projects/" + projectId;
      known[project] = {
        ...(known[project] as object),
        revisionCount: 1,
        revisionsHasMore: false,
        revisionsNextCursor: null,
      };
      function reply(route: Route, key: string) {
        return Object.hasOwn(known, key)
          ? typeof known[key] === "string"
            ? route.fulfill({ body: known[key] })
            : route.fulfill({ json: known[key] })
          : route.fulfill({ status: 404, json: {} });
      }
      for (const locale of ["ja", "en"] as const) {
        if (ja && locale !== "ja") continue;
        for (const width of [1280, 390, 320]) {
          const name = `${screen}-${locale}-${width}`;
          it(name, async () => {
            const zone = locale === "ja" ? "Asia/Tokyo" : "UTC";
            const page = await openAdminPage(browser, locale, reply, {
              locale,
              timezoneId: zone,
              viewport: { width, height: 850 },
              serviceWorkers: "block",
            });
            try {
              await page.context().route("**/*", (route) => route.abort());
              await routeWebFonts(page, origin);
              await page
                .context()
                .routeWebSocket("**/*", (socket) => socket.close());
              await page.route(
                (url) =>
                  url.origin === origin &&
                  (url.pathname === "/auth/config" ||
                    /^\/(app\/)?api\//.test(url.pathname)),
                (route) =>
                  reply(route, new URL(route.request().url()).pathname),
              );
              await page.clock.setFixedTime(now);
              // Keep the same displayed owner across list, detail and approval screens.
              const me = "/admin/api/v1/me";
              if (path.startsWith("/admin/"))
                await page.route(origin + me, (route) =>
                  route.fulfill({
                    json: { ...(known[me] as object), displayLocale: locale },
                  }),
                );

              await page.goto(
                origin +
                  path.replace("{locale}", locale) +
                  (path.includes("?") ? "&" : "?") +
                  "locale=" +
                  locale,
              );
              await page.locator(ready).first().waitFor();

              await prepare?.(page);
              expect(await page.locator("html").getAttribute("lang")).toBe(
                locale,
              );
              const dialog = page.locator("dialog[open]");
              if (await dialog.count()) {
                await page.evaluate(() =>
                  document.fonts.ready.then(() => undefined),
                );
                const height = await dialog.evaluate(
                  (el) => el.scrollHeight + 400,
                );
                await page.setViewportSize({
                  width,
                  height: Math.max(1600, height),
                });
                await dialog.evaluate((el) => {
                  el.scrollTop = 0;
                });
                await checkTextReflow(dialog);
              }
              await page.mouse.move(0, 0);
              await snapshot(page, name, width, section);
              await checkScreenSpacing(page);
              if (width === 320) await checkLayout(page);
            } finally {
              await page.context().close();
            }
          });
        }
      }
    }
    for (const method of ["choose", "password", "external", "manual"]) {
      capture("create-" + method, {
        path: "/admin/users/",
        ready: "#user-create",
        data: { [api + "users/requests"]: { items: [], nextCursor: null } },
        async prepare(page) {
          await page.locator("#user-create").click();
          const dialog = page.locator("dialog[open]");
          if (method !== "choose")
            await dialog
              .locator("select[name=authenticationType]")
              .selectOption(method === "manual" ? "external" : method);
          if (method === "manual") await dialog.locator("summary").click();
          if (method === "manual" || method === "password")
            await dialog.locator("[type=submit]:enabled").waitFor();
          expect(await dialog.locator("button[type=submit]").count()).toBe(1);
        },
      });
    }
    for (const status of ["active", "disabled"]) {
      const accounts = api + "service-accounts";
      const list = answers[accounts] as { items: object[] };
      capture("service-account-" + status, {
        data: {
          [accounts]: {
            ...list,
            items: list.items.map((item) => ({ ...item, status })),
          },
        },
        path: "/admin/service-accounts/",
        ready: ".row-options summary",
        async prepare(page) {
          await page.locator(".row-options summary").first().click();
          await page.locator("[data-a-status]").first().click();
          await page.locator("dialog[open] .dialog-summary").waitFor();
        },
      });
    }
    const key = "source_retention_hours";
    const config = api + "system/config";
    const settings = answers[config] as { effective: { key: string }[] };

    for (const view of ["settings", "input", "user", "scope", "outputs"]) {
      const user = view === "user";
      const count = 1,
        expiresNow = 1,
        entries = [
          {
            id: jobId,
            userId,
            bytes: 1024,
            reasons: [],
            currentExpiresAt: "2030-01-01T00:00:00Z",
            proposedExpiresAt: "2026-01-01T00:00:00Z",
          },
        ];
      capture("retention-" + view, {
        path: user ? "/admin/users/" : "/admin/settings/",
        ready: user ? "[data-row] .row-options summary" : "[data-retention]",
        data: {
          [config]: {
            ...settings,
            effective: settings.effective.map((entry) =>
              entry.key === key
                ? {
                    ...entry,
                    minimum: 1,
                    maximum: 876000,
                    appliesToNewJobs: true,
                  }
                : entry,
            ),
          },
          [config + "/preview"]: {
            currentValue: 168,
            proposedValue: 336,
            existingItemsChanged: 0,
            sharedSourceDeadlineMayExtend: true,
          },
          [api + "users/" + userId]: {
            ...owner,
            limits: [
              {
                key: "max_user_active_jobs",
                value: 3,
                hostValue: 20,
                override: 3,
                minimum: 1,
                maximum: 1000,
                source: "user",
                used: 0,
              },
            ],
            retention: [
              {
                key,
                value: 72,
                hostValue: 168,
                override: 72,
                minimum: 1,
                maximum: 168,
                unit: "hours",
                source: "user",
              },
            ],
          },
          [api + "system/retention"]: {
            planHash: "a".repeat(64),
            expiresAt: "2028-12-21T09:15:00Z",
            changed: count,
            expiresNow,
            estimatedReleaseBytes: 1024 * expiresNow,
            applied: false,
            nextCursor: null,
            entries,
          },
        },

        async prepare(page) {
          const dialog = page.locator("dialog[open]");
          if (user) {
            await page
              .locator("[data-row] .row-options summary")
              .first()
              .click();
            await page.locator("[data-u-limits]").first().click();
            await dialog.locator("[data-limit-edit=" + key + "]").click();
          } else if (view === "input")
            await page.locator("[data-config=" + key + "]").click();
          else if (view !== "settings") {
            await page.locator("[data-retention]").click();
            await dialog.locator("[name=scope]").selectOption("user");
            await dialog.locator("[name=userId]").selectOption(userId);
            if (view === "outputs") {
              await dialog.locator("[type=submit]").click();
              await dialog.locator(".retention-review").waitFor();
            }
          }
        },
      });
    }
    for (const country of [true, false]) {
      const state = api + "tex-environment/state";
      const languages = api + "tex-environment/languages";
      capture(country ? "tex-country" : "tex-options", {
        ja: !country,
        path: "/admin/tex-environment/",
        ready: "#tex-image-form details summary",
        data: {
          [state]: {
            ...(answers[state] as object),
            lastApplyError: null,
            lastOperationId: null,
          },
          [languages]: {
            ...(answers[languages] as object),
            countryOverride: "JP",
            effectiveCountry: "JP",
          },
        },
        async prepare(page) {
          if (country) {
            await page.locator("#tex-image-form details summary").click();
            await page.locator("#tex-country").click();
            await page.locator("#tex-country-clear").waitFor();
          } else await page.locator("#tex-rebuild-missing").waitFor();
        },
      });
    }
    const at = (seconds: number) =>
      new Date(
        Date.parse("2026-12-24T01:00:00.000Z") + seconds * 1000,
      ).toISOString();

    for (const screen of ["tex-environment", "updates"]) {
      const tex = screen.startsWith("tex-");
      const name = tex ? "tex-environment" : "updates";
      const endpoint = api + name;
      const ids = tex
        ? ["check", "pull", "build", "verify", "switch", "health"]
        : [
            "check",
            "download",
            "verify",
            "build",
            "backup",
            "preflight",
            "switch",
            "health",
            "finalize",
            "updater-wait",
            "updater-switch",
            "updater-check",
          ];
      const steps = ids.map((id, index) => {
        if (tex && index > 0 && index < 4) return { id, status: "skipped" };
        if (index > 1 && !tex) return { id, status: "planned" };
        if (id === "download")
          return {
            id,
            status: "running",
            startedAt: at(10),
            receivedBytes: 20 * 1048576,
            totalBytes: 80 * 1048576,
          };
        if (id === "health")
          return { id, status: "running", startedAt: at(index * 10) };
        return {
          id,
          status: "succeeded",
          startedAt: at(index * 10),
          finishedAt: at(index * 10 + 10),
        };
      });
      const operation = {
        id: "op-1",
        type: "apply",
        status: "running",
        startedAt: at(0),
        log: "Working",
        progress: {
          steps,
          observedAt: at(tex ? 90 : 20),
          ...(!tex && { fromVersion: "1.8.0", toVersion: "1.9.0" }),
        },
      };
      const advisory = {
        id: "LR-1",
        cves: ["CVE-2025-12345"],
        severity: "HIGH",
        fixedDigest: "sha256:" + "2".repeat(64),
      };
      capture(screen, {
        ja: true,
        path: "/admin/" + name + "/",
        ready: tex
          ? "#tex-operation [data-status=skipped]"
          : "#update-operation progress",
        data: {
          [endpoint + "/state"]: {
            ...(answers[endpoint + "/state"] as object),
            activeOperationId: operation.id,
            lastOperationId: operation.id,
            ...(!tex && {
              installed: { version: "1.8.0", releaseId: "v1.8.0-0123456789ab" },
              updater: { status: "ready" },
              toolchain: {
                node: { version: "26.13.0", compatible: true },
                corepack: { version: "0.36.0" },
                apt: {
                  status: "available",
                  nodeVersion: "26.14.0",
                  corepackVersion: "0.36.0",
                },
                update: {
                  status: "failed",
                  checkedAt: "2026-12-03T12:00:00.000Z",
                },
              },
              previousReleaseId: "v1.7.3-rc.2-0123456789ab",
            }),
            ...(tex && {
              previous: {
                baseDigest: advisory.fixedDigest,
                snapshotDate: "2026-12-01",
              },
              lastApplyError: null,
              updatePolicy: {
                effectiveNormalAutoUpdateMode: "weekly",
                securityAutoUpdateEnabled: true,
                securityAutoUpdateStatus: "awaiting-trusted-evidence",
                lastSecurityCheckStatus: "affected",
                securityCheckedAt: "2026-12-03T12:00:00.000Z",
              },
              runningAffectedImage: {
                advisoryIds: [advisory.id],
                cves: advisory.cves,
                advisories: [advisory],
                retryAt: "2026-12-31T12:00:00.000Z",
              },
            }),
          },
          [endpoint + "/operations/" + operation.id]: operation,
        },
      });
    }
    const createdAt = "2026-12-23T09:00:43.000Z";
    const job = {
      id: jobId,
      createdAt,
      updatedAt: createdAt,
      status: "succeeded",
      engine: "lualatex",
      entrypoint: "main.tex",
      hasOutputs: true,
      projectId,
      projectName: "Report",
    };
    const pdf = "/api/v1/jobs/" + jobId;
    capture("app-pdf-comparison", {
      path: "/app/jobs/" + jobId + "/",
      ready: ".pdf-comparison summary",
      section: [".pdf-comparison", ".pdf-comparison"],
      data: {
        ["/app" + pdf]: job,
        [pdf]: {
          ...job,
          errorCode: null,
          errorMessage: null,
          retentionExpiresAt: null,
          previews: [],
          artifacts: [
            {
              type: "pdf",
              relativePath: "result.pdf",
              size: 15,
              sha256: "7".repeat(64),
              createdAt,
              downloadUrl: pdf + "/artifacts/result.pdf",
            },
          ],
        },
        "/app/api/v1/jobs": {
          items: ["4", "5", "6"].map((digit) => ({
            ...job,
            id: "job_" + digit.repeat(32),
            engine: digit === "5" ? "xelatex" : "lualatex",
            entrypoint: digit === "6" ? "notes.tex" : "main.tex",
          })),
        },
      },
      async prepare(page) {
        await page.locator(".pdf-comparison summary").click();
        await page
          .locator(".pdf-comparison select:enabled")
          .selectOption("job_" + "4".repeat(32));
        expect(
          await page.locator(".pdf-comparison option:checked").textContent(),
        ).toMatch(/:43.*main\.tex.*LuaLaTeX/);
      },
    });
    const model = () =>
      importServerSetupReview(
        [
          "DEPLOYMENT_MODE=standalone",
          "AUTH_MODE=password",
          "PUBLIC_ORIGIN=https://renderer.example.test",
          "RENDERER_PUBLIC_URL=https://renderer.example.test",
          "DATABASE_PATH=/var/lib/latex-renderer/renderer.sqlite3",
          "STORAGE_ROOT=/var/lib/latex-renderer/storage",
          `RENDERER_IMAGE=sha256:${"a".repeat(64)}`,
          "",
        ].join("\n"),
      );

    for (const locale of ["ja", "en"] as const)
      for (const width of [1280, 390, 320]) {
        const name = `setup-runtime-${locale}-${width}`;
        it(name, async () => {
          const web = await startServerSetupWeb({
            current: model,
            preview: (review) => ({ review }),
            apply: () => {
              throw new Error("Read only");
            },
          });
          const page = await newTestPage(browser, {
            locale,
            viewport: { width, height: 900 },
            serviceWorkers: "block",
          });
          try {
            await page
              .context()
              .route("**/*", (route) =>
                new URL(route.request().url()).origin === web.origin
                  ? route.continue()
                  : route.abort(),
              );
            await page
              .context()
              .routeWebSocket("**/*", (socket) => socket.close());
            await page.goto(web.bootstrapUrl);
            await page.locator("#open-runtime").click();
            await page.locator("#runtime-settings").waitFor();
            if ((await page.locator("html").getAttribute("lang")) !== locale) {
              await page.locator("header summary").click();
              await page.locator("header select").selectOption(locale);
              await page.locator("header summary").click();
            }
            await page
              .getByRole("spinbutton", {
                name: locale === "ja" ? "受付待ちの上限" : "Pending job limit",
                exact: true,
              })
              .waitFor();
            await snapshot(page, name, width, [
              "#runtime-settings",
              "#runtime-settings",
            ]);
          } finally {
            await page.context().close();
            web.close();
            await web.closed;
          }
        });
      }
  },
);
