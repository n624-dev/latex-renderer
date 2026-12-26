import { it, expect } from "vitest";
import {
  useScreenFixture,
  widths,
  height,
} from "../helpers/browser-screens.js";
import { requestAnswers } from "../fixtures/accessibility-answers.js";
const open = useScreenFixture();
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
      const notice = page.locator("#login-message");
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
        "Provider",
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
      expect(await dialog.locator("dl dd").allTextContents()).toEqual(
        cells.slice(0, 3),
      );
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
    await page.route(
      (url) =>
        url.pathname === "/admin/api/v1/users" &&
        url.searchParams.has("pageSize"),
      (route) => {
        const params = new URL(route.request().url()).searchParams;
        queries.push(params.get("query") ?? "");
        const next = params.get("cursor") === "more";
        const searching = params.has("query");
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
    const options = select.locator('option:not([value=""])');
    await expect
      .poll(() => options.allTextContents())
      .toEqual(["Taylor (person@example.test)"]);
    expect(await select.inputValue()).toBe("");
    expect(await dialog.locator('[name="role"]').isDisabled()).toBe(true);
    const submit = dialog.locator('button[type="submit"]');
    await submit.press("Enter");
    expect(sent).toEqual([]);
    await select.selectOption("same");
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
    expect(
      await query.evaluate((el) => {
        const search = document.querySelector("[data-link-search]");
        return (
          !!search &&
          search.getBoundingClientRect().top -
            el.getBoundingClientRect().bottom >=
            7
        );
      }),
    ).toBe(true);
    await confirm.press("Space");
    await query.fill("Robin");
    await query.press("Enter");
    await dialog.getByText("No eligible users on this page.").waitFor();
    expect(await select.inputValue()).toBe("");
    expect(await confirm.isChecked()).toBe(false);
    await dialog.locator("[data-link-next]").press("Enter");
    await expect
      .poll(() => options.allTextContents())
      .toEqual(["Robin (second@example.test)"]);
    expect(queries).toEqual(["", "Robin", "Robin"]);
    expect(await select.inputValue()).toBe("");
    await select.selectOption("second");
    await dialog
      .getByText(
        "Link this sign-in to Robin (second@example.test) and grant it all the rights of that account.",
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
      await page
        .locator('dialog [name="existing"], dialog [name="userId"]')
        .count(),
    ).toBe(0);
  } finally {
    await page.close();
  }
});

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
