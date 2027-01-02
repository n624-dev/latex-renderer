import type { Locator } from "playwright";
import { it, expect } from "vitest";
import { displayLocales } from "../../packages/shared/src/locale.js";
import { siteCatalog } from "../../apps/admin-web/src/site-messages.js";
import { adminCatalog } from "../../apps/admin-web/src/admin-messages.js";
import { checkTextReflow } from "../helpers/browser-layout.js";
import {
  useScreenFixture,
  widths,
  height,
} from "../helpers/browser-screens.js";
import { requestAnswers } from "../fixtures/accessibility-answers.js";
const open = useScreenFixture();
const detailPath = "/admin/api/v1/users/requests/request_fixture";
const longIssuer = "https://id.example.test/" + "a".repeat(160);
const shortIssuer = requestAnswers[detailPath].issuer;
const mixedSubject = "אבג\nRole\u202e\\u{a}<x>" + "b".repeat(160);
const visibleSubject = "אבג\\u{a}Role\\u{202e}\\\\u{a}<x>" + "b".repeat(160);

// Resolve the named control once. Firefox crashed when allTextContents
// repeated a role query for descendants of the open dialog.
function childTexts(parent: Locator, selector: string) {
  return parent.evaluate(
    (node, css) =>
      Array.from(node.querySelectorAll(css), (child) => child.textContent),
    selector,
  );
}
const candidateTexts = (select: Locator) =>
  childTexts(select, 'option:not([value=""])');

async function checkLinkSearch(dialog: Locator) {
  const layout = await dialog.evaluate((panel) => {
    const input = panel
      .querySelector("[data-link-query]")
      ?.getBoundingClientRect();
    const button = panel
      .querySelector("[data-link-search]")
      ?.getBoundingClientRect();
    if (!input || !button) throw new Error("Missing link search");
    const bounds = panel.getBoundingClientRect();
    return {
      gap: button.left - input.right,
      offset: Math.abs(button.bottom - input.bottom),
      inputWidth: input.width,
      buttonWidth: button.width,
      inside: input.left >= bounds.left && button.right <= bounds.right,
      overflow: panel.scrollWidth - panel.clientWidth,
    };
  });
  expect(layout.gap).toBeGreaterThanOrEqual(8);
  expect(layout.offset).toBeLessThan(1);
  expect(layout.inputWidth).toBeGreaterThanOrEqual(80);
  expect(layout.buttonWidth).toBeGreaterThanOrEqual(44);
  expect(layout.inside).toBe(true);
  expect(layout.overflow).toBeLessThanOrEqual(1);
}

it.each(displayLocales)(
  "reviews the full sign-in identity and destination in %s",
  async (locale) => {
    const t = adminCatalog(locale);
    const { page, origin, errors } = await open(
      {
        ...requestAnswers,
        [detailPath]: {
          ...requestAnswers[detailPath],
          issuer: longIssuer,
          subject: mixedSubject,
        },
      },
      locale,
    );
    let stage = "loading users";
    let crashStage: string | undefined;
    page.once("crash", () => {
      crashStage = stage;
    });
    try {
      await page.route(
        (url) =>
          url.pathname === "/admin/api/v1/users" &&
          url.searchParams.has("pageSize"),
        (route) =>
          route.fulfill({
            json: {
              items: ["one", "two", "three"].map((id) => ({
                id,
                display_name: "Sam",
                email:
                  id === "three" ? "other@example.test" : "same@example.test",
                role: id === "two" ? "admin" : "user",
                status: "active",
              })),
            },
          }),
      );
      await page.setViewportSize({ width: 320, height: 620 });
      await page.goto(origin + "/admin/users/?locale=" + locale);
      const trigger = page.locator("[data-review]");
      if (locale === "ja" || locale === "en") {
        for (const width of [1280, 390]) {
          await page.setViewportSize({ width, height: 844 });
          await trigger.waitFor();
          const offset = await trigger.evaluate((button) => {
            const target =
              innerWidth > 720
                ? button.closest("table")?.querySelector("thead th:last-child")
                : button.closest("td");
            if (!target) throw new Error("Missing request actions column");
            return (
              button.getBoundingClientRect().left -
              target.getBoundingClientRect().left -
              parseFloat(getComputedStyle(target).paddingLeft)
            );
          });
          expect(Math.abs(offset)).toBeLessThan(1);
        }
        await page.setViewportSize({ width: 320, height: 620 });
      }
      const reject = page.getByRole("button", {
        name: t.declineRequest,
        exact: true,
      });
      await reject.press("Enter");
      const rejection = page.getByRole("dialog", {
        name: t.declineRequestTitle,
        exact: true,
      });
      await rejection
        .getByRole("button", { name: t.declineRequest, exact: true })
        .waitFor();
      await checkTextReflow(rejection);
      await page.keyboard.press("Escape");
      await rejection.waitFor({ state: "detached" });
      const gap = await page
        .locator('[aria-labelledby="pending-title"]')
        .evaluate((section) => {
          const form = document.getElementById("users-filter");
          if (!form) throw new Error("Missing search");
          return (
            form.getBoundingClientRect().top -
            section.getBoundingClientRect().bottom
          );
        });
      expect(gap).toBeGreaterThanOrEqual(16);
      stage = "opening the review dialog";
      await trigger.press("Enter");
      const dialog = page.getByRole("dialog", {
        name: t.approveRequestTitle,
        exact: true,
      });
      await dialog.waitFor();
      stage = "measuring the open dialog";
      if (locale === "ja") {
        const lastLineWidth = await dialog
          .locator("h2")
          .first()
          .evaluate((node) => {
            const range = document.createRange();
            range.selectNodeContents(node);
            const last = Array.from(range.getClientRects()).at(-1);
            return (
              (last?.width ?? 0) /
              Number.parseFloat(getComputedStyle(node).fontSize)
            );
          });
        expect(lastLineWidth).toBeGreaterThan(2);
      }
      const panel = dialog.locator(".request-info");
      await checkTextReflow(panel);
      const labels = [
        t.requestApplicant,
        t.email,
        t.signInSource,
        t.signInSourceId,
        t.requestTime,
      ];
      stage = "reading terms in the named dialog";
      expect(await childTexts(dialog, ".request-info dt")).toEqual(labels);
      stage = "checking identity and focus";
      const values = dialog.locator(".request-info dd");
      expect(await dialog.locator(".dialog-close:focus").count()).toBe(1);
      expect(await dialog.evaluate((node) => node.scrollTop)).toBe(0);
      await checkTextReflow(dialog);
      expect(await values.nth(3).locator("bdi").getAttribute("dir")).toBe(
        "ltr",
      );
      expect(await values.nth(2).locator("bdi").last().textContent()).toBe(
        longIssuer,
      );
      expect(await values.nth(3).locator("bdi").textContent()).toBe(
        visibleSubject,
      );
      for (const index of [2, 3]) {
        expect(await values.nth(index).locator("wbr").count()).toBeGreaterThan(
          0,
        );
        const lines = await values
          .nth(index)
          .locator("bdi")
          .last()
          .evaluate((node) => {
            const range = document.createRange();
            range.selectNodeContents(node);
            return new Set(
              Array.from(range.getClientRects(), (rect) =>
                Math.round(rect.top),
              ),
            ).size;
          });
        expect(lines).toBeGreaterThan(1);
      }
      stage = "checking approval and linking controls";
      await dialog.getByText(t.duplicateEmail, { exact: true }).waitFor();
      await dialog.getByText(t.approvalCreatesAccount).waitFor();
      const role = dialog.getByRole("combobox", { name: t.role, exact: true });
      await role.selectOption("owner");
      await dialog
        .getByText(t.ownersCanPerformAllAdministrativeActions)
        .waitFor();
      await checkTextReflow(dialog);
      const link = dialog.getByRole("checkbox", { name: t.linkExisting });
      await link.press("Space");
      await checkLinkSearch(dialog);
      expect(await dialog.locator("[data-owner-warning]").isHidden()).toBe(
        true,
      );
      expect(await dialog.locator("[data-new-account]").isHidden()).toBe(true);
      const target = dialog.getByRole("combobox", {
        name: t.linkTarget,
        exact: true,
      });
      await target.selectOption("two");
      stage = "reading link candidates";
      expect(await candidateTexts(target)).toEqual([
        "Sam (same@example.test) [one]",
        "Sam (same@example.test) [two]",
        "Sam (other@example.test)",
      ]);
      stage = "checking linked permissions and confirmation";
      expect(await dialog.locator("[data-link-role] dd").innerText()).toBe(
        t.administrator,
      );
      const confirm = dialog.getByRole("checkbox", {
        name: /same@example\.test.*\[two\]/,
      });
      await confirm.press("Space");
      await target.selectOption("one");
      expect(await dialog.locator("[name=confirmLink]").isChecked()).toBe(
        false,
      );
      expect(await dialog.locator("[data-link-role] dd").innerText()).toBe(
        t.user,
      );
      await checkTextReflow(dialog);
      await link.press("Space");
      expect(await role.inputValue()).toBe("owner");
      await dialog.locator("[data-owner-warning]").waitFor();
      await page.keyboard.press("Escape");
      await page
        .locator('dialog[aria-labelledby^="discard-title-"] .danger')
        .press("Enter");
      await dialog.waitFor({ state: "detached" });
      await expect
        .poll(() => trigger.evaluate((node) => node === document.activeElement))
        .toBe(true);
      expect(errors).toEqual([]);
    } catch (error) {
      if (crashStage)
        throw new Error("Page crashed while " + crashStage, { cause: error });
      throw error;
    } finally {
      await page.close();
    }
  },
);

it.each([
  ["long Latin", "a".repeat(180), "a".repeat(180), 320, shortIssuer],
  ["short mixed direction", "אבג user", "אבג user", 320, shortIssuer],
  ["long mixed direction", mixedSubject, visibleSubject, 320, shortIssuer],
  ["long issuer", "P2", "P2", 320, longIssuer],
  ["both long values", mixedSubject, visibleSubject, 1280, longIssuer],
  ["both long values", mixedSubject, visibleSubject, 320, longIssuer],
] as const)(
  "opens and closes a %s identity by keyboard (case %#)",
  async (_, subject, expected, width, issuer) => {
    const { page, origin, errors } = await open({
      ...requestAnswers,
      [detailPath]: { ...requestAnswers[detailPath], issuer, subject },
    });
    try {
      await page.setViewportSize({ width, height: 620 });
      await page.goto(origin + "/admin/users/?locale=en");
      const trigger = page.locator("[data-review]");
      await trigger.press("Enter");
      const dialog = page.getByRole("dialog", {
        name: adminCatalog("en").approveRequestTitle,
        exact: true,
      });
      await dialog.waitFor();
      expect(
        await dialog.locator(".request-info dd").nth(3).textContent(),
      ).toBe(expected);
      expect(
        await dialog
          .locator(".request-info dd")
          .nth(2)
          .locator("bdi")
          .last()
          .textContent(),
      ).toBe(issuer);
      await checkTextReflow(dialog);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      await expect
        .poll(() => trigger.evaluate((el) => el === document.activeElement))
        .toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  },
);

it.each([{ id: "different" }, { issuer: "" }, { subject: null }])(
  "does not offer approval for inconsistent details %j",
  async (change) => {
    const { page, origin } = await open({
      ...requestAnswers,
      [detailPath]: { ...requestAnswers[detailPath], ...change },
    });
    try {
      await page.goto(origin + "/admin/users/");
      await page.locator("[data-review]").press("Enter");
      await expect
        .poll(() => page.locator("#error").innerText())
        .toContain(adminCatalog("en").theServerReturnedAnInvalidResponse);
      expect(await page.locator("dialog[open]").count()).toBe(0);
    } finally {
      await page.close();
    }
  },
);

it.each(Object.values(widths))(
  "requests and reviews access at %i px",
  async (width) => {
    const { page, origin, errors } = await open(requestAnswers);
    try {
      await page.setViewportSize({ width, height });
      let waiting = false;
      await page.route(origin + "/auth/request", (route) => {
        if (route.request().method() === "POST") {
          expect(route.request().postDataJSON()).toEqual({});
          waiting = true;
        }
        return route.fulfill({
          json: { state: waiting ? "waiting" : "available" },
        });
      });
      await page.goto(origin + "/login/?request=1");
      await page
        .getByText(/You’re signed in, but you don’t have access yet/)
        .waitFor();
      const notice = page.locator("#login-message > .notice:only-child");
      const neutral = () =>
        notice.evaluate(
          (el) =>
            getComputedStyle(el).backgroundColor ===
            getComputedStyle(document.querySelector("#login-expired") ?? el)
              .backgroundColor,
        );
      expect(await neutral()).toBe(true);
      await page.getByRole("button", { name: "Request access" }).press("Enter");
      await page.locator('[data-request-state="waiting"]').waitFor();
      expect(await neutral()).toBe(true);
      expect(await page.locator("#login-message").textContent()).toContain(
        "then sign in again",
      );
      await page.reload();
      await page.locator('[data-request-state="waiting"]').waitFor();
      const url =
        origin + "/admin/api/v1/users/requests/request_fixture/approve";
      await page.route(url, (route) =>
        route.fulfill({ json: { id: "user_created" } }),
      );
      await page.goto(origin + "/admin/users/");
      const requests = page.locator('section[aria-labelledby="pending-title"]');
      await requests.locator("[data-review].primary").waitFor();
      expect(
        await requests.getByRole("columnheader").allTextContents(),
      ).toEqual([
        "Display name",
        "Email",
        "Sign-in provider",
        "Requested at",
        "Actions",
      ]);
      const cells = await requests.getByRole("cell").allTextContents();
      expect(cells.slice(0, 3)).toEqual([
        "New applicant",
        "person@example.test",
        "Example",
      ]);
      expect(cells[3]).toContain("2026");
      expect(
        (await requests.getByRole("button").allTextContents()).every(
          (label) => !label.endsWith("…"),
        ),
      ).toBe(true);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      await page.locator("[data-review]").press("Enter");
      await page.getByText("Another user has this email.").waitFor();
      const dialog = page.locator("dialog[open]");
      expect(await childTexts(dialog, ".request-info dd")).toEqual([
        ...cells.slice(0, 2),
        "Example (https://id.example.test)",
        "P2",
        cells[3],
      ]);
      expect(await dialog.innerText()).not.toContain(" · ");
      await dialog.locator('[name="role"]').selectOption("admin");
      const sent = page.waitForRequest(url);
      await dialog
        .getByRole("button", { name: "Approve", exact: true })
        .click();
      expect((await sent).postDataJSON()).toEqual({ role: "admin" });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  },
);

it("shows Cloudflare Access by name and uses labelled rows in every request dialog", async () => {
  const row = {
    ...requestAnswers["/admin/api/v1/users/requests"].items[0],
    provider: "cloudflare-access",
  };
  const { page, origin, errors } = await open({
    ...requestAnswers,
    "/auth/config": { backend: "cloudflare-access", methods: [] },
    "/admin/api/v1/users/requests": { count: 1, items: [row] },
    "/admin/api/v1/users/requests/request_fixture": {
      ...row,
      issuer: "https://example.test",
      subject: "person",
    },
  });
  try {
    await page.setViewportSize({ width: 320, height: 620 });
    await page.goto(origin + "/login/?request=1");
    await page.getByRole("button", { name: "Request access" }).waitFor();
    expect(await page.locator("#login-methods button").count()).toBe(1);
    await page.goto(origin + "/admin/users/");
    await page
      .locator(".responsive-table")
      .getByText("Cloudflare Access")
      .waitFor();
    for (const action of ["reject", "technical", "review"]) {
      await page.locator(`[data-${action}]`).press("Enter");
      const dialog = page.locator("dialog[open]");
      await dialog.waitFor();
      if (action === "technical")
        expect(await dialog.locator("h2").innerText()).toBe(
          "Access request details",
        );
      if (action === "reject") {
        await page
          .getByRole("dialog", {
            name: adminCatalog("en").declineRequestTitle,
            exact: true,
          })
          .waitFor();
        await dialog
          .getByRole("button", {
            name: adminCatalog("en").declineRequest,
            exact: true,
          })
          .waitFor();
      }
      for (const value of [
        "New applicant",
        "person@example.test",
        "Cloudflare Access",
      ])
        await dialog.locator("dd").filter({ hasText: value }).waitFor();
      expect(await dialog.innerText()).not.toContain(" · ");
      expect(
        await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
    }
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

it("requires an explicit eligible account and fresh confirmation across searches and pages", async () => {
  const { page, origin, errors } = await open(requestAnswers);
  try {
    await page.setViewportSize({ width: 320, height: 620 });
    const approve =
      origin + "/admin/api/v1/users/requests/request_fixture/approve";
    const sent: unknown[] = [];
    await page.route(approve, (route) => {
      sent.push(route.request().postDataJSON());
      return route.fulfill({ json: { id: "second" } });
    });
    const candidate = (id: string, name: string, provider?: string) => ({
      id,
      display_name: name,
      email: id === "same" ? "person@example.test" : id + "@example.test",
      role: "user",
      status: id === "disabled" ? "disabled" : "active",
      identities: provider
        ? [{ id, provider, subject: id, issuer: "https://issuer.example" }]
        : [],
    });
    const queries: string[] = [];
    await page.route(origin + "/admin/api/v1/users/second", (route) =>
      route.fulfill({
        json: candidate("second", "Robin", "cloudflare-access"),
      }),
    );
    await page.route(
      (url) =>
        url.pathname === "/admin/api/v1/users" &&
        url.searchParams.has("pageSize"),
      (route) => {
        const params = new URL(route.request().url()).searchParams;
        queries.push(params.get("query") ?? "");
        const next = params.get("cursor") === "more";
        const searching = params.get("query") === "Robin";
        return route.fulfill({
          json: {
            items: [
              candidate("linked", "Already linked", "oidc"),
              candidate("disabled", "Inactive"),
              ...(next
                ? [candidate("second", "Robin", "cloudflare-access")]
                : searching
                  ? []
                  : [candidate("same", "Taylor")]),
            ],
            nextCursor: next ? null : "more",
          },
        });
      },
    );
    await page.goto(origin + "/admin/users/");
    await page.locator("[data-review]").press("Enter");
    const dialog = page.locator("dialog[open]");
    await dialog.locator('[name="existing"]').press("Space");
    const query = dialog.locator("[data-link-query]");
    const select = dialog.locator('select[name="userId"]');
    await expect
      .poll(() => candidateTexts(select))
      .toEqual(["Taylor (person@example.test)"]);
    expect(await select.inputValue()).toBe("");
    expect(await dialog.locator('[name="role"]').isDisabled()).toBe(true);
    const submit = dialog.locator('button[type="submit"]');
    await submit.press("Enter");
    expect(sent).toEqual([]);
    await select.selectOption("same");
    expect(await dialog.locator("[data-link-role] dd").innerText()).toBe(
      adminCatalog("en").user,
    );
    const confirm = dialog.locator('[name="confirmLink"]');
    expect(
      await confirm.evaluate((el) => {
        const box = el.getBoundingClientRect(),
          text = el.nextElementSibling?.getBoundingClientRect();
        return (
          !!text &&
          text.left >= box.right + 7 &&
          Math.abs(text.top - box.top) < 5
        );
      }),
    ).toBe(true);
    for (const width of [widths.wide, widths.narrow, 320]) {
      await page.setViewportSize({ width, height: 620 });
      await checkLinkSearch(dialog);
      await checkTextReflow(dialog);
    }
    await confirm.press("Space");
    await query.fill("Robin");
    await query.press("Enter");
    await dialog.getByText("No eligible users on this page.").waitFor();
    expect(await select.inputValue()).toBe("");
    expect(await confirm.isChecked()).toBe(false);
    expect(await dialog.locator("[data-link-role]").isHidden()).toBe(true);
    await dialog.locator("[data-link-next]").press("Enter");
    await expect
      .poll(() => candidateTexts(select))
      .toEqual(["Robin (second@example.test)"]);
    expect(queries).toEqual(["person@example.test", "Robin", "Robin"]);
    expect(await dialog.locator("[data-link-next]").isHidden()).toBe(true);
    expect(await select.inputValue()).toBe("");
    await select.selectOption("second");
    await dialog
      .getByText(
        "If you approve, this person can sign in as Robin (second@example.test).",
      )
      .waitFor();
    expect(
      await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await submit.press("Enter");
    expect(sent).toEqual([]);
    await confirm.press("Space");
    await submit.press("Enter");
    await expect.poll(() => sent).toEqual([{ userId: "second" }]);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

it.each(["role", "subject"] as const)(
  "blocks a link when the %s changes during review",
  async (field) => {
    const { page, origin, errors } = await open(requestAnswers);
    try {
      const applicant = requestAnswers[detailPath];
      const account = {
        id: "matched",
        display_name: "Taylor",
        email: applicant.email,
        role: "user",
        status: "active",
      };
      let submitted = false;
      await page.route(origin + detailPath + "/approve", (route) => {
        submitted = true;
        return route.fulfill({ json: { id: "matched" } });
      });
      await page.route(
        (url) =>
          url.pathname === "/admin/api/v1/users" &&
          url.searchParams.has("pageSize"),
        (route) => route.fulfill({ json: { items: [account] } }),
      );
      await page.route(origin + "/admin/api/v1/users/matched", (route) =>
        route.fulfill({
          json: { ...account, role: field === "role" ? "owner" : "user" },
        }),
      );
      await page.goto(origin + "/admin/users/?locale=en");
      await page.locator("[data-review]").press("Enter");
      const dialog = page.getByRole("dialog", {
        name: adminCatalog("en").approveRequestTitle,
      });
      await dialog.locator("[name=existing]").press("Space");
      const select = dialog.locator("[name=userId]");
      await expect
        .poll(() => candidateTexts(select))
        .toEqual(["Taylor (person@example.test)"]);
      expect(await select.inputValue()).toBe("");
      expect(await dialog.locator("[data-link-next]").isHidden()).toBe(true);
      await select.selectOption("matched");
      await dialog.locator("[name=confirmLink]").press("Space");
      if (field === "subject")
        await page.route(origin + detailPath, (route) =>
          route.fulfill({ json: { ...applicant, subject: "changed" } }),
        );
      await dialog.locator("button[type=submit]").press("Enter");
      await dialog.getByText(adminCatalog("en").dailyChanged).waitFor();
      expect(await dialog.locator("[name=confirmLink]").isChecked()).toBe(
        false,
      );
      expect(submitted).toBe(false);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  },
);

it("only offers account linking to owners", async () => {
  const { page, origin } = await open({
    ...requestAnswers,
    "/admin/api/v1/me": {
      ...requestAnswers["/admin/api/v1/me"],
      role: "admin",
    },
  });
  try {
    await page.goto(origin + "/admin/users/");
    await page.locator("[data-review]").click();
    await page.locator('dialog [name="role"]').waitFor();
    expect(
      await page.locator('dialog [name="role"] option[value=owner]').count(),
    ).toBe(0);
    expect(
      await page
        .locator('dialog [name="existing"], dialog [name="userId"]')
        .count(),
    ).toBe(0);
  } finally {
    await page.close();
  }
});

it.each(displayLocales)(
  "labels the access request and preserves its language in %s",
  async (locale) => {
    const { page, origin } = await open({
      "/auth/request": { state: "available" },
    });
    try {
      await page.goto(origin + "/login/?request=1&locale=" + locale);
      await page.locator('[data-request-state="available"]').waitFor();
      const copy = siteCatalog(locale);
      expect(await page.locator("h1").innerText()).toBe(copy.requestTitle);
      expect(await page.title()).toContain(copy.requestTitle + " | ");
      expect(copy.requestTitle).not.toBe(copy.signIn);
      if (locale !== "en")
        expect(copy.requestTitle).not.toBe(siteCatalog("en").requestTitle);
      expect(await page.locator("#external-login").innerText()).toBe(
        copy.requestAccess,
      );
      for (const width of [1280, 390, 320]) {
        await page.setViewportSize({ width, height });
        const trigger = page.locator(".top .menu > summary");
        expect(await trigger.locator(":scope > span:visible").innerText()).toBe(
          width === 1280 ? copy.appearanceLanguage : copy.menu,
        );
        await checkTextReflow(page.locator("header.top"));
        await checkTextReflow(page.locator("main"));
        expect(
          await page.locator("#external-login").evaluate((button) => {
            const methods = button.parentElement;
            return (
              methods !== null &&
              button.getBoundingClientRect().width ===
                methods.getBoundingClientRect().width &&
              button.scrollWidth <= button.clientWidth
            );
          }),
        ).toBe(true);
        await trigger.press("Enter");
        const menu = page.locator(".top .menu[open] > div");
        await menu.waitFor();
        expect(await menu.locator("[data-theme-set]:visible").count()).toBe(3);
        const languages = menu.locator(".language-picker > summary");
        await languages.press("Enter");
        expect(await menu.locator(".langlist a:visible").count()).toBe(
          displayLocales.length,
        );
        await checkTextReflow(page.locator("header.top"));
        await checkTextReflow(menu);
        await languages.press("Enter");
        await page.keyboard.press("Escape");
        expect(
          await trigger.evaluate((el) => document.activeElement === el),
        ).toBe(true);
      }
    } finally {
      await page.close();
    }
  },
);

const unavailable =
  "いまは申請を受け付けられません。しばらくしてからもう一度お試しください。";
it.each([
  [
    "available",
    "ログインはできましたが、利用登録がまだありません。申請すると、管理者の承認後に使えるようになります。",
  ],
  [
    "waiting",
    "申請を受け付けました。管理者の承認をお待ちください。承認されたら、もう一度ログインすると使えます。",
  ],
  [
    "cooldown",
    "申請は承認されませんでした。必要な場合は管理者に連絡してください。",
  ],
  ["busy", unavailable],
  ["full", unavailable],
])(
  "explains %s in Japanese and offers the OIDC account chooser",
  async (state, message) => {
    const { page, origin, errors } = await open(
      { "/auth/request": { state } },
      "ja-JP",
    );
    try {
      await page.setViewportSize({ width: 320, height: 600 });
      await page.route(
        (url) => url.pathname === "/auth/oidc/start",
        (route) =>
          route.fulfill({ contentType: "text/html", body: "<p>OK</p>" }),
      );
      await page.goto(
        origin + "/login/?locale=ja&request=1&return_to=%2Fapp%2Fhistory%2F",
      );
      await page.locator(`[data-request-state="${state}"]`).waitFor();
      expect(await page.locator("#login-message").textContent()).toBe(message);
      expect(await page.locator("h1").innerText()).toBe("利用申請");
      const notice = page.locator(
        "#login-message[role=status] > .notice:only-child",
      );
      expect(await notice.getAttribute("data-icon")).toBe(
        state === "available"
          ? "info"
          : state === "waiting"
            ? "waiting"
            : "failure",
      );
      expect(
        await notice.evaluate((node) => getComputedStyle(node).fontSize),
      ).toBe("14px");
      expect(
        await page
          .getByRole("button", { name: "利用を申請", exact: true })
          .count(),
      ).toBe(Number(state === "available"));
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      await page
        .getByRole("button", { name: "別のアカウントでログイン" })
        .press("Enter");
      await page.waitForURL((url) => url.pathname === "/auth/oidc/start");
      const params = new URL(page.url()).searchParams;
      expect(params.get("prompt")).toBe("select_account");
      expect(params.get("return_to")).toBe("/app/history/");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  },
);

it("keeps the sign-in heading when access request lookup fails", async () => {
  const { page, origin } = await open();
  try {
    await page.route(origin + "/auth/request", (route) =>
      route.fulfill({
        status: 403,
        json: { error: { message: "Sign in again." } },
      }),
    );
    await page.goto(origin + "/login/?locale=en&request=1");
    await page.locator("#password-login").waitFor();
    expect(await page.locator("h1").innerText()).toBe("Sign in");
    expect(await page.locator("#login-message[role=alert]").innerText()).toBe(
      "Sign in again.",
    );
    expect(new URL(page.url()).searchParams.has("request")).toBe(false);
  } finally {
    await page.close();
  }
});

it("shows the server retry time in the reader's zone", async () => {
  const { page, origin } = await open(
    { "/auth/request": { state: "cooldown", retryAt: "2027-01-02T15:34:00Z" } },
    "ja-JP",
    "Asia/Tokyo",
  );
  try {
    await page.goto(origin + "/login/?locale=ja&request=1");
    const text = await page
      .locator('[data-request-state="cooldown"]')
      .innerText();
    // The date changes with the zone as well.
    expect(text).toMatch(/2027\/01\/03 0?0:34(?![\d:])/);
    expect(text).toContain("から再申請できます。");
    expect(text).not.toContain("7日後");
    expect(text).not.toMatch(/\d+:\d+:\d+/);
  } finally {
    await page.close();
  }
});
