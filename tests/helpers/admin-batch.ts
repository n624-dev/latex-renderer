import type { Browser, Route } from "playwright";
import { openAdminPage, origin } from "./admin-page.js";

export const expiresAt = "2099-01-01T00:00:00Z";
export async function openAdminBatch(
  browser: Browser,
  renew: (route: Route) => Promise<void>,
  count = 1,
) {
  let created = 0;
  const page = await openAdminPage(browser, "en", (route, path) => {
    if (path.endsWith("/render-targets"))
      return route.fulfill({
        json: {
          items: [
            {
              apiKeyId: "target",
              apiKeyName: "Key",
              serviceAccountId: "account",
              serviceAccountName: "Account",
              userId: "owner",
              userLabel: "Owner",
            },
          ],
        },
      });
    if (path.endsWith("/source-tickets"))
      return route.fulfill({
        json: {
          sourceId: "source_" + "a".repeat(32),
          uploadRequired: false,
          expiresAt,
        },
      });
    if (path.endsWith("/render-tickets"))
      return route.fulfill({
        json: {
          jobId: "job_" + String(++created).padStart(32, "0"),
          jobTicket: "initial-job-ticket",
          expiresAt,
        },
      });
    if (path.endsWith("/access-ticket")) return renew(route);
  });
  await page.route(origin + "/auth/config", (route) =>
    route.fulfill({ json: { mode: "password" } }),
  );
  await page.route(origin + "/app/api/v1/environment", (route) =>
    route.fulfill({ json: { engines: ["lualatex"] } }),
  );
  await page.route("**/app/api/v1/me", (route) =>
    route.fulfill({
      json: { role: "owner", userId: "user_owner", isAdmin: true },
    }),
  );
  await page.route(/\/app\/api\/v1\/(jobs|projects)\?/, (route) =>
    route.fulfill({ json: { items: [], hasMore: false, nextCursor: null } }),
  );
  await page.goto(origin + "/app/?locale=en");
  await page
    .locator("#render-target option[value=target]")
    .waitFor({ state: "attached" });
  await page.locator("#app-files").setInputFiles(
    Array.from({ length: count }, (_, i) => ({
      name: `${i}.tex`,
      mimeType: "text/plain",
      buffer: Buffer.from(`Fixture ${i}`),
    })),
  );
  await page.locator("#app-render-options > summary").click();
  await page.locator("#render-target").selectOption("target");
  return { page, created: () => created };
}
export function batchStatus(
  route: Route,
  status: string,
  errorCode: string | null = null,
) {
  return route.fulfill({
    json: {
      id: new URL(route.request().url()).pathname.split("/").at(-1),
      status,
      errorCode,
      errorMessage: null,
      retentionExpiresAt: null,
      artifacts: [],
      previews: [],
    },
  });
}
