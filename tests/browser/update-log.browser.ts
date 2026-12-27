import type { Browser, Route } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { openAdminPage, origin } from "../helpers/admin-page.js";
import { launchTestBrowser } from "../helpers/browser-engine.js";
import { adminCatalog } from "../../apps/admin-web/src/admin-messages.js";

let browser: Browser | undefined;
beforeAll(async () => {
  browser = await launchTestBrowser();
});
afterAll(async () => {
  await browser?.close();
});

function defer() {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const updatesPage = (
  locale: "en" | "ja",
  api: (route: Route, path: string) => Promise<void> | undefined,
) => openAdminPage(browser, locale, api);

it("shows rejected policy writes and reloads the confirmed policy and accepted operation ID", async () => {
  const id = "updop_1700000000000_fixture";
  const errors = [
    {
      status: 409,
      code: "UPDATE_OPERATION_ACTIVE",
      message: "Update policy cannot change while an operation is running",
    },
    {
      status: 503,
      code: "UPDATE_STATE_WRITE_FAILED",
      message: "Update Manager could not commit the change",
    },
  ];
  const recovery =
    "Update Manager could not durably record the operation. Restart the Update Manager and inspect the active release before retrying";
  let policyRequests = 0,
    applyRequests = 0,
    persistenceFailed = false;
  const page = await updatesPage("en", (route, path) => {
    switch (path) {
      case "/admin/api/v1/updates/state":
        return route.fulfill({
          json: {
            policy: { channel: "stable", mode: "automatic" },
            activeOperationId: null,
            lastOperationId: persistenceFailed ? id : null,
            persistenceError: persistenceFailed ? recovery : null,
          },
        });
      case "/admin/api/v1/updates/policy": {
        const failure = errors[policyRequests++];
        if (!failure) throw new Error("Unexpected extra policy mutation");
        const { status, code, message } = failure;
        return route.fulfill({ status, json: { error: { code, message } } });
      }
      case "/admin/api/v1/updates/apply":
        applyRequests++;
        return route.fulfill({
          status: 202,
          json: { id, status: "running" },
        });
      case `/admin/api/v1/updates/operations/${id}`:
        return route.fulfill({
          json: { id, status: persistenceFailed ? "unconfirmed" : "running" },
        });
    }
  });
  try {
    await page.goto(`${origin}/admin/updates/?locale=en`);
    await page.locator("#update-policy").click();
    const policy = page.locator("#update-policy-form");
    const mode = policy.locator('select[name="mode"]');
    await mode.waitFor();
    expect(await mode.inputValue()).toBe("automatic");
    for (const { code, message } of errors) {
      await mode.selectOption("notify");
      await policy.locator("textarea").fill("Confirm fixture policy");
      await policy.locator("[type=submit]").click();
      await page.getByText(`[${code}] ${message}`, { exact: true }).waitFor();
      expect(await page.locator("#success").textContent()).toBe("");
    }
    await policy.locator("[data-dialog-cancel]").click();
    await page
      .locator('dialog[aria-labelledby^="discard-title-"] .danger')
      .click();
    await page.locator("#update-apply").click();
    await page.locator("dialog textarea").fill("Fixture deployment");
    await page.locator('dialog button[type="submit"]').click();
    const operation = page.locator(
      `#update-operation [data-operation-id="${id}"]`,
    );
    await operation.waitFor();
    persistenceFailed = true;
    await page.reload();
    await operation.waitFor();
    await operation
      .getByText("Could not verify status", { exact: true })
      .waitFor();
    await page
      .getByText(adminCatalog("en").automaticallyUpdateToTheLatestVersion, {
        exact: true,
      })
      .waitFor();
    await page
      .getByRole("alert")
      .getByText(recovery, { exact: true })
      .waitFor();
    expect(await page.locator("#error").textContent()).toBe("");
    expect([policyRequests, applyRequests]).toEqual([2, 1]);
  } finally {
    await page.close();
  }
});

it("preserves update log disclosure, focus, and scroll across polling and page refresh", async () => {
  const catalog = adminCatalog("ja");
  const longLog = "line\n".repeat(150);
  const note = '<strong id="update-log-marker">Literal log text</strong>';
  let id = "op-1";
  let log = longLog;
  let malformed = false;
  const page = await updatesPage("ja", (route, path) => {
    if (path === "/admin/api/v1/updates/state")
      return route.fulfill({ json: { activeOperationId: id } });
    if (path === `/admin/api/v1/updates/operations/${id}`)
      return route.fulfill({
        json: {
          id,
          status: malformed ? "succeeded" : "running",
          outcome: malformed ? { complete: "false" } : undefined,
          log,
        },
      });
  });
  try {
    const response = await page.goto(`${origin}/admin/updates/?locale=ja`);
    expect(response?.headers()["content-security-policy"]).toContain(
      "script-src 'self'",
    );
    const details = page.locator("#update-operation details");
    const summary = details.locator("summary");
    const pre = details.locator("pre");
    const isOpen = () =>
      details.evaluate((element: HTMLDetailsElement) => element.open);
    const scroll = () => pre.evaluate((element) => element.scrollTop);
    await summary.waitFor();
    expect(await isOpen()).toBe(false);
    await summary.click();
    await summary.focus();
    await pre.evaluate((element) => {
      element.scrollTop = 120;
    });

    malformed = true;
    log = longLog + "Invalid operation reply";
    await page
      .getByText(catalog.reconnectingToAdminApi, { exact: true })
      .waitFor();
    expect(await pre.textContent()).toBe(longLog);
    expect(await page.locator("#success").textContent()).toBe("");

    malformed = false;
    log = longLog + note;
    await pre.filter({ hasText: note }).waitFor();
    expect(await page.locator("#update-log-marker").count()).toBe(0);
    expect(await isOpen()).toBe(true);
    expect(await scroll()).toBe(120);
    expect(
      await summary.evaluate((element) => document.activeElement === element),
    ).toBe(true);

    log = longLog + "Refreshed operation";
    await page.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange")),
    );
    await pre.filter({ hasText: "Refreshed operation" }).waitFor();
    expect(await isOpen()).toBe(true);
    expect(await scroll()).toBe(120);
    await summary.click();

    log = longLog + "Closed operation";
    await pre
      .filter({ hasText: "Closed operation" })
      .waitFor({ state: "attached" });
    expect(await isOpen()).toBe(false);

    id = "op-2";
    await page.reload();
    await page.locator('[data-operation-id="op-2"] summary').waitFor();
    expect(await isOpen()).toBe(false);
  } finally {
    await page.close();
  }
});

it("reports malformed initial state and release metadata", async () => {
  const catalog = adminCatalog("en");
  let validState = false;
  const mutations: string[] = [];
  const page = await updatesPage("en", (route, path) => {
    switch (path) {
      case "/admin/api/v1/updates/state":
        return route.fulfill({
          json: validState
            ? { activeOperationId: null }
            : { activeOperationId: 42 },
        });
      case "/admin/api/v1/updates/check":
        mutations.push(path);
        return route.fulfill({ json: { version: 42 } });
    }
  });
  try {
    await page.goto(`${origin}/admin/updates/?locale=en`);
    const invalid = catalog.theServerReturnedAnInvalidResponse;
    await page.locator("#error").filter({ hasText: invalid }).waitFor();
    expect(await page.locator("#update-check").count()).toBe(0);

    validState = true;
    await page.reload();
    await page.locator("#update-check").click();
    await page.locator("#error").filter({ hasText: invalid }).waitFor();
    expect(await page.locator("#success").textContent()).toBe("");
    expect(mutations).toEqual(["/admin/api/v1/updates/check"]);
  } finally {
    await page.close();
  }
});

it.each([
  { action: "apply", receipt: "missing ID" },
  { action: "apply", receipt: "invalid JSON" },
  { action: "rollback", receipt: "usable ID" },
  { action: "rollback", receipt: "lost response" },
] as const)(
  "only confirms $action from an ID in the reply ($receipt)",
  async ({ action, receipt }) => {
    const catalog = adminCatalog("en");
    const id = "updop_1700000000000_recover";
    const hasId = receipt === "usable ID";
    const previous = receipt === "missing ID" ? "updop_previous" : null;
    const readOperation = defer();
    let submissions = 0;
    let stateReads = 0;
    let operationReads = 0;
    const page = await updatesPage("en", (route, path) => {
      switch (path) {
        case "/admin/api/v1/updates/state":
          stateReads++;
          return route.fulfill({
            json: {
              activeOperationId:
                receipt === "lost response" && submissions && !operationReads
                  ? id
                  : null,
              lastOperationId:
                submissions && (!previous || stateReads > 2) ? id : previous,
              previousReleaseId: "prior-release",
              previousRollbackCompatible: true,
            },
          });
        case "/admin/api/v1/updates/operations/updop_previous":
          return route.fulfill({ json: { id: previous, status: "failed" } });
        case `/admin/api/v1/updates/${action}`:
          submissions++;
          if (receipt === "lost response")
            return route.abort("connectionreset");
          if (receipt === "invalid JSON")
            return route.fulfill({
              status: 202,
              contentType: "application/json",
              body: "{",
            });
          return route.fulfill({
            status: 202,
            json: hasId ? { id, status: false } : { status: "running" },
          });
        case `/admin/api/v1/updates/operations/${id}`:
          operationReads++;
          return readOperation.promise.then(() =>
            route.fulfill({
              json: {
                id,
                status: "succeeded",
                outcome: {
                  application: "succeeded",
                  updater: "succeeded",
                  complete: true,
                },
              },
            }),
          );
      }
    });
    try {
      await page.goto(`${origin}/admin/updates/?locale=en`);
      await page.locator(`#update-${action}`).click();
      await page.locator("dialog textarea").fill("Fixture deployment");
      await page.locator('dialog button[type="submit"]').click();
      await page.locator("dialog").waitFor({ state: "hidden" });
      const warning = page.getByText(
        catalog.updateOperationReceiptUnconfirmed,
        { exact: true },
      );
      await warning.waitFor();
      const apply = page.locator("#update-apply");
      const rollback = page.locator("#update-rollback");
      expect(await page.locator("#success").textContent()).toBe("");
      if (previous) {
        await expect.poll(() => stateReads).toBe(2);
        await page.locator("#update-check:enabled").waitFor();
        expect(await warning.isVisible()).toBe(true);
        // No new operation may ever appear. A fresh idle state allows a retry.
        expect(await apply.isEnabled()).toBe(true);
        expect(await rollback.isEnabled()).toBe(true);
        await page.evaluate(() =>
          document.dispatchEvent(new Event("visibilitychange")),
        );
      }
      await expect.poll(() => operationReads, { timeout: 5_000 }).toBe(1);
      expect(await apply.isDisabled()).toBe(true);
      expect(await rollback.isDisabled()).toBe(true);
      expect(stateReads).toBe(hasId ? 1 : previous ? 3 : 2);
      readOperation.resolve();

      const card = page.locator(`[data-operation-id="${id}"]`);
      await card
        .getByText(catalog.completedSuccessfully, { exact: true })
        .waitFor();
      await page.locator("#update-rollback:enabled").waitFor();
      expect(await apply.isEnabled()).toBe(true);
      // The automatic updater or a different owner can start the next operation.
      expect(await page.locator("#success").textContent()).toBe(
        hasId ? catalog.confirmedThatTheApplicationAndUpdater : "",
      );
      expect(await warning.isVisible()).toBe(!hasId);
      expect(submissions).toBe(1);
      await apply.click();
      await page.locator("dialog textarea").waitFor();
    } finally {
      readOperation.resolve();
      await page.close();
    }
  },
);

it("keeps rollback retryable after definite HTTP errors", async () => {
  const errors = [
    { status: 409, message: "An operation is already running" },
    { status: 503, message: "Update Manager could not commit the operation" },
  ];
  let submissions = 0;
  const page = await updatesPage("en", (route, path) => {
    if (path === "/admin/api/v1/updates/state")
      return route.fulfill({
        json: {
          activeOperationId: null,
          previousReleaseId: "prior-release",
          previousRollbackCompatible: true,
        },
      });
    if (path === "/admin/api/v1/updates/rollback") {
      const failure = errors[submissions++];
      if (!failure) throw new Error("Unexpected extra rollback mutation");
      const { status, message } = failure;
      return route.fulfill({ status, json: { error: { message } } });
    }
  });
  try {
    await page.goto(`${origin}/admin/updates/?locale=en`);
    await page.locator("#update-rollback").click();
    await page.locator("dialog textarea").fill("Fixture rollback");
    const submit = page.locator('dialog[open] button[type="submit"]');
    for (const { message } of errors) {
      await submit.click();
      await page
        .locator("dialog[open] .dialog-error")
        .getByText(message)
        .waitFor();
      expect(await submit.isEnabled()).toBe(true);
      expect(await page.locator("#update-receipt-warning").isVisible()).toBe(
        false,
      );
    }
    expect(submissions).toBe(errors.length);
  } finally {
    await page.close();
  }
});

it("keeps stale update actions disabled through a failed refresh", async () => {
  const refreshStarted = defer();
  const refreshReply = defer();
  let stateReads = 0;
  let rollbackPosts = 0;
  const page = await updatesPage("en", (route, path) => {
    if (path === "/admin/api/v1/updates/rollback") {
      rollbackPosts++;
      return route.fulfill({
        status: 202,
        json: { id: "updop_unexpected", status: "running" },
      });
    }
    if (path !== "/admin/api/v1/updates/state") return;
    stateReads++;
    if (stateReads === 2) {
      refreshStarted.resolve();
      return refreshReply.promise.then(() =>
        route.fulfill({ json: { activeOperationId: 42 } }),
      );
    }
    return route.fulfill({
      json: {
        activeOperationId: null,
        previousReleaseId: stateReads === 1 ? "old-release" : "new-release",
        previousRollbackCompatible: true,
      },
    });
  });
  try {
    await page.goto(`${origin}/admin/updates/?locale=en`);
    await page.locator("#update-rollback:enabled").waitFor();
    const rollback = page.locator("#update-rollback");
    await page.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange")),
    );
    await refreshStarted.promise;
    refreshReply.resolve();
    await page.locator("#content.outdated").waitFor();
    expect(await rollback.isDisabled()).toBe(true);
    expect(await page.locator("#update-apply").isDisabled()).toBe(true);
    expect(await page.locator("#update-check").isDisabled()).toBe(true);
    expect(await page.locator("#update-policy").isDisabled()).toBe(true);
    await rollback.evaluate((button: HTMLButtonElement) => button.click());
    expect(await page.locator("dialog[open]").count()).toBe(0);
    expect(rollbackPosts).toBe(0);

    await page.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange")),
    );
    await rollback.click();
    await page
      .locator("dialog")
      .getByText("new-release", { exact: false })
      .waitFor();
    expect(
      await page.locator("dialog").filter({ hasText: "old-release" }).count(),
    ).toBe(0);
  } finally {
    refreshReply.resolve();
    await page.close();
  }
});

it("rechecks automatic updates before refreshing the candidate list", async () => {
  const catalog = adminCatalog("en");
  let mode = "notify";
  const writes: unknown[] = [];
  const page = await updatesPage("en", (route, path) => {
    if (path.endsWith("/updates/state"))
      return route.fulfill({
        json: { activeOperationId: null, policy: { channel: "stable", mode } },
      });
    if (path.endsWith("/updates/refresh")) {
      writes.push(route.request().postDataJSON());
      return route.fulfill({ json: {} });
    }
  });
  try {
    await page.goto(`${origin}/admin/updates/?locale=en`);
    await page.locator("#update-candidates summary").click();
    await page.locator("#update-refresh").click();
    const dialog = page.locator("dialog[open]");
    const submit = dialog.locator("[type=submit]");
    await dialog.getByText(catalog.updateNotifyOnly).waitFor();
    await dialog.locator("textarea").fill("Check stable releases");
    mode = "automatic";
    await submit.click();
    await dialog.getByText(catalog.updateMayStart).waitFor();
    expect(await submit.textContent()).toBe(catalog.updateFetchRisk);
    expect(writes).toEqual([]);
    await submit.click();
    await dialog.waitFor({ state: "hidden" });
    expect(writes).toEqual([{ reason: "Check stable releases" }]);
  } finally {
    await page.close();
  }
});
