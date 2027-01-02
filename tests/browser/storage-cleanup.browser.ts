import type { Browser, Page, Request } from "playwright";
import { afterAll, beforeAll, expect, it, onTestFinished } from "vitest";
import { createWebApp } from "../../apps/admin-web/src/app.js";
import type { ClientDistribution } from "../../apps/admin-web/src/client-distribution.js";
import { appCatalog } from "../../apps/admin-web/src/app-messages.js";
import { launchTestBrowser, newTestPage } from "../helpers/browser-engine.js";

const origin = "https://renderer.invalid",
  projectId = "project_" + "a".repeat(32),
  revisionId = "revision_" + "b".repeat(32);
const web = createWebApp({ archive: new Uint8Array() } as ClientDistribution);
const text = appCatalog("en");
let browser: Browser;
beforeAll(async () => {
  browser = await launchTestBrowser();
});
afterAll(async () => {
  await browser.close();
});

const timestamp = "2026-01-01T12:00:00.000Z";
const revision = {
  id: revisionId,
  displayName: "Paper",
  revisionNumber: 1,
  createdAt: timestamp,
  jobs: [],
  originalFilename: "paper.tex",
  jobsNextCursor: null,
};
const project = {
  id: projectId,
  displayName: "Research",
  updatedAt: timestamp,
  revisionCount: 1,
  revisions: [revision],
  revisionsNextCursor: null,
  reservationCount: 1,
};
const entry = {
  revisionId,
  sourceId: "source_" + "c".repeat(32),
  sourceBytes: 2048,
  reasons: [],
};
const usage = {
  activeJobs: { used: 2, limit: 3 },
  quotaBytes: 5000,
  quotaUsedBytes: 4096,
  outputReservationBytes: 1024,
  sourceBytes: 2048,
  outputBytes: 1024,
  reservedOutputBytes: 1024,
  reservationCount: 1,
};
const planHash = "a".repeat(64);
const receipt = {
  removed: [revisionId],
  estimatedSourceBytes: 2048,
  retainedSources: [
    { sourceId: entry.sourceId, reasons: ["backup_protection"] },
  ],
};

async function fixture(
  path: string,
  respond: (request: Request, url: URL) => unknown,
  locale = "en",
) {
  const page = await newTestPage(browser, {
    viewport: { width: 390, height: 800 },
    locale,
  });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  onTestFinished(async () => {
    await page.close();
    expect(errors).toEqual([]);
  });
  await page.route("**/*", async (route) => {
    const request = route.request(),
      url = new URL(request.url()),
      name = url.pathname;
    if (name === "/auth/session")
      return route.fulfill({ json: { csrfToken: "csrf" } });
    if (name === "/app/api/v1/me")
      return route.fulfill({ json: { isAdmin: false } });
    if (name.startsWith("/app/api/")) {
      if (
        request.method() !== "GET" &&
        request.headers()["x-csrf-token"] !== "csrf"
      )
        errors.push("CSRF");
      if (name === "/app/api/v1/storage-usage")
        return route.fulfill({
          json: {
            ...usage,
            ...(url.searchParams.get("inputs") === "true"
              ? {
                  inputs: {
                    items: [
                      {
                        id: entry.sourceId,
                        size: 2048,
                        availability: "ready",
                        createdAt: timestamp,
                        expiresAt: timestamp,
                      },
                    ],
                    nextCursor: null,
                  },
                }
              : {}),
            items: [{ ...project, sourceBytes: 2048 }],
            nextCursor: null,
            unassigned: { count: 0, bytes: 0 },
          },
        });
      if (name.endsWith("/storage-usage"))
        return route.fulfill({
          json: {
            user: usage,
            project: {
              ...usage,
              jobMetadataBytes: 0,
              previewReservationBytes: 0,
            },
            measuredAt: timestamp,
          },
        });
      const data = await respond(request, url);
      if (data === "lost") return route.abort();
      if (data === "changed")
        return route.fulfill({
          status: 409,
          json: {
            error: {
              code: "REVISION_CLEANUP_CHANGED",
              cleanupRetention: {
                retainedRevisions: [{ revisionId, reasons: ["protected"] }],
              },
            },
          },
        });
      if (data === null) return route.fulfill({ status: 204 });
      return route.fulfill({ json: data });
    }
    const response = await web.request(url.href, {
      headers: { "Accept-Language": locale },
    });
    return route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: Buffer.from(await response.arrayBuffer()),
    });
  });
  await page.goto(origin + path);
  return page;
}

async function checkAlignment(page: Page) {
  for (const width of [1280, 320, 390]) {
    await page.setViewportSize({ width, height: 800 });
    const offset = await page
      .locator("#storage-rows tr")
      .first()
      .evaluate((row) => {
        const box = row.querySelector("input")?.getBoundingClientRect();
        const label = row.querySelector(".main label");
        if (!box || !label)
          throw new Error("Missing storage checkbox or label");
        const center =
          label.getBoundingClientRect().top +
          parseFloat(getComputedStyle(label).lineHeight) / 2;
        return Math.abs(box.top + box.height / 2 - center);
      });
    expect(offset, String(width)).toBeLessThanOrEqual(2);
  }
}

function result(name: string) {
  return {
    id: "job_" + name,
    entrypoint: name + ".tex",
    createdAt: timestamp,
    outputBytes: 1024,
    isFinal: false,
    projectId,
    projectName: project.displayName,
  };
}

it.each(["ja", "en"] as const)(
  "separates input expiry and groups deletion details by document in %s",
  async (locale) => {
    const oneOff = {
      ...result("a".repeat(32)),
      entrypoint: "one.tex",
      projectId: null,
      projectName: null,
      sourceExpiresAt: timestamp,
    };
    const saved = { ...result("b".repeat(32)), entrypoint: "two.tex" };
    const page = await fixture(
      "/app/storage/",
      () => ({ items: [oneOff, saved], nextCursor: null }),
      locale,
    );
    const rows = page.locator("#storage-rows tr");
    const expiry = rows.first().locator(".source-expiry");
    await expiry.waitFor();
    expect(await expiry.textContent()).toBeTruthy();
    expect(await rows.last().locator(".source-expiry").textContent()).toBe("");
    await checkAlignment(page);
    await rows.first().locator("input").check();
    await page.locator(".sum button").click();
    const dialog = page.locator("dialog[open]");
    expect(await dialog.locator("h2").textContent()).toBe(
      locale === "en"
        ? "Delete 1 conversion result?"
        : "1件の変換結果を削除しますか？",
    );
    expect(await dialog.locator("[type=submit]").textContent()).toBe(
      locale === "en" ? "Delete 1 result" : "1件の変換結果を削除",
    );
    await page.keyboard.press("Escape");
    await page.locator("dialog").waitFor({ state: "detached" });
    for (const box of await rows.locator("input").all()) await box.check();
    await page.locator(".sum button").click();
    expect(await dialog.locator("h2").textContent()).toBe(
      locale === "en"
        ? "Delete 2 conversion results?"
        : "2件の変換結果を削除しますか？",
    );
    expect(await dialog.locator("[type=submit]").textContent()).toBe(
      locale === "en" ? "Delete 2 results" : "2件の変換結果を削除",
    );
    const item = dialog.locator("li").filter({ hasText: "two.tex" });
    await item.waitFor();
    expect(await item.locator(":scope > bdi").allTextContents()).toEqual([
      project.displayName,
      "two.tex",
    ]);
    expect(await item.locator("time").textContent()).toBeTruthy();
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 800 });
      expect(
        await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
      const top = await item
        .locator(":scope > *")
        .evaluateAll((nodes) =>
          nodes.map((n) => n.getBoundingClientRect().top),
        );
      expect(top[0]).toBe(top[1]);
      if (width === 1280) expect(top[1]).toBe(top[2]);
    }
  },
);

it("keeps storage order in the URL across reload, pagination and Back without losing focus or checked rows", async () => {
  const page = await fixture(
    "/app/storage/?projects=project-page",
    (_, url) => {
      const sort = url.searchParams.get("sort") ?? "missing";
      const cursor = url.searchParams.get("cursor");
      return {
        items: [result(cursor || sort)],
        nextCursor: cursor ? null : sort + "-next",
      };
    },
  );
  const order = page.getByRole("combobox", { name: text.storageSort });
  const params = () => new URL(page.url()).searchParams;
  const rows = page.locator("#storage-rows");
  const checked = rows.getByRole("checkbox", { name: "size.tex" });
  await page.setViewportSize({ width: 390, height: 844 });
  await checked.waitFor();
  expect(
    await page
      .locator(".usage .source-size")
      .evaluate((node) => getComputedStyle(node).borderTopWidth),
  ).toBe("0px");
  expect((await checked.boundingBox())?.width).toBe(18);
  const target = rows.locator(".ck label").first();
  expect((await target.boundingBox())?.width).toBeGreaterThanOrEqual(44);
  expect((await target.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await target.click({ position: { x: 4, y: 4 } });
  expect(await checked.isChecked()).toBe(true);
  await page.getByText("Active jobs: 2 / 3").waitFor();
  expect(await order.inputValue()).toBe("size");
  expect(await order.locator("option").allTextContents()).toEqual([
    text.storageLargest,
    text.storageNewest,
    text.storageOldest,
  ]);
  await order.focus();
  await order.selectOption("newest");
  await rows.getByText("newest.tex").waitFor();
  expect(await order.evaluate((el) => el === document.activeElement)).toBe(
    true,
  );
  expect(await checked.isChecked()).toBe(true);
  expect(params().get("sort")).toBe("newest");
  expect(params().get("projects")).toBe("project-page");
  await checked.click();
  expect(await rows.locator(".main label").allTextContents()).toEqual([
    "newest.tex",
  ]);
  await page.reload();
  await rows.getByText("newest.tex").waitFor();
  expect(await order.inputValue()).toBe("newest");
  await page.locator("#storage-next").click();
  await rows.getByText("newest-next.tex").waitFor();
  expect(params().get("results")).toBe("newest-next");
  expect(params().get("sort")).toBe("newest");
  expect(await order.inputValue()).toBe("newest");
  await order.selectOption("oldest");
  await rows.getByText("oldest.tex").waitFor();
  expect(params().has("results")).toBe(false);
  expect(params().get("sort")).toBe("oldest");
  expect(await order.evaluate((el) => el === document.activeElement)).toBe(
    true,
  );
  await page.goBack();
  await rows.getByText("newest-next.tex").waitFor();
  expect(await order.inputValue()).toBe("newest");
  expect(params().get("results")).toBe("newest-next");
});

it("inserts newly completed results in the selected order on refresh", async () => {
  let names = ["first", "third"];
  const page = await fixture("/app/storage/?sort=oldest", (_, url) => ({
    items: (url.searchParams.get("sort") === "oldest"
      ? names
      : [...names].reverse()
    ).map(result),
    nextCursor: null,
  }));
  const labels = page.locator("#storage-rows .main label");
  await labels.nth(1).waitFor();
  names = ["first", "second", "third", "fourth"];
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await expect
    .poll(() => labels.allTextContents())
    .toEqual(names.map((name) => name + ".tex"));
  const box = page.getByRole("checkbox", { name: "second.tex" });
  await box.check();
  await page
    .getByRole("combobox", { name: text.storageSort })
    .selectOption("newest");
  await expect
    .poll(() => labels.allTextContents())
    .toEqual([...names].reverse().map((name) => name + ".tex"));
  expect(await box.isChecked()).toBe(true);
});

it("reviews exact results and one-off inputs, excludes final and separately kept files and keeps failed rows", async () => {
  const deletes: string[] = [];
  const page = await fixture("/app/storage/", (request, url) => {
    if (request.method() === "DELETE") {
      deletes.push(url.pathname);
      return deletes.length === 1 ? null : "changed";
    }
    expect(url.searchParams.get("sort")).toBe("size");
    return {
      items: [1, 2, 3, 4]
        .map((i) => ({
          id: "job_" + String(i).repeat(32),
          entrypoint: String(i) + ".tex",
          createdAt: timestamp,
          outputBytes: 1024,
          isFinal: i === 3,
          ...(i === 4 && { keptReason: "individual" }),
          projectId: i === 1 ? null : projectId,
          projectName: i === 1 ? null : "Research",
          sourceExpiresAt: timestamp,
        }))
        .filter((item) => !deletes[0]?.endsWith(item.id)),
      nextCursor: null,
    };
  });
  await page.locator("progress.full").waitFor();
  expect(await page.locator("#results-title").innerText()).toMatch(
    new RegExp("^" + text.storageResults),
  );
  expect(
    await page.locator("#results-title .muted").textContent(),
  ).not.toContain("·");
  // Size headings line up with the sizes when the page shows a full table.
  await page.setViewportSize({ width: 1280, height: 800 });
  const edges = await page
    .locator("table:has(#storage-rows)")
    .evaluate((table) =>
      ["th.r", "td.r"].map((selector) => {
        const cell = table.querySelector(selector);
        if (!cell) throw new Error("Missing " + selector);
        const range = document.createRange();
        range.selectNodeContents(cell);
        return Math.round(range.getBoundingClientRect().right);
      }),
    );
  expect(edges[0]).toBe(edges[1]);
  const firstRow = page.locator("#storage-rows tr").first();
  expect(await firstRow.locator("td").nth(2).innerText()).toBe(
    text.storageNoProject,
  );
  expect(await firstRow.locator(".source-expiry").innerText()).toContain(
    "Source files available until",
  );
  await page.setViewportSize({ width: 390, height: 800 });
  expect(await firstRow.locator(".source-expiry").isVisible()).toBe(true);
  const boxes = page.locator("#storage-rows input");
  expect(await boxes.nth(2).isDisabled()).toBe(true);
  expect(await boxes.nth(3).isDisabled()).toBe(true);
  expect(await page.locator("#storage-rows .why").nth(3).innerText()).toContain(
    text.keptOutput,
  );
  await boxes.first().check();
  await boxes.nth(1).check();
  await page.locator(".sum button").click();
  const dialog = page.locator("dialog[open]");
  expect(await dialog.innerText()).toContain("2 KiB");
  expect(await dialog.innerText()).not.toContain("(ID ");
  expect(await page.locator(".usage .stamp").count()).toBe(0);
  expect(await dialog.innerText()).toContain(
    text.storageLoseTexOne.replace("{count}", "1"),
  );
  expect(await dialog.locator("button:focus").innerText()).toBe(
    text.projectCancel,
  );
  await page.keyboard.press("Escape");
  await page.locator("dialog").waitFor({ state: "detached" });
  expect(deletes).toEqual([]);
  await page.locator(".sum button").click();
  await dialog.locator("[type=submit]").click();
  await expect.poll(() => deletes.length).toBe(2);
  await dialog.waitFor({ state: "hidden" });
  expect(await boxes.count()).toBe(3);
  expect(await boxes.first().isChecked()).toBe(true);
});
it("labels each storage review list with its TeX warning and distinguishes duplicate jobs on phones", async () => {
  const entrypoint = "paper<draft>&.tex";
  const projectName = "Research & <notes>";
  const items = ["11111111", "22222222", "33333333", "44444444"].map(
    (suffix, index) => ({
      ...result("a".repeat(24) + suffix),
      entrypoint,
      projectId: index % 2 ? projectId : null,
      projectName: index % 2 ? projectName : null,
      sourceExpiresAt: timestamp,
    }),
  );
  const page = await fixture("/app/storage/", () => ({
    items,
    nextCursor: null,
  }));
  const boxes = page.locator("#storage-rows input");
  const date = await page
    .locator("#storage-rows td:nth-child(5)")
    .first()
    .textContent();
  expect(date).toBeTruthy();
  const review = page.locator(".sum button");
  const dialog = page.locator("dialog[open]");
  const lose = text.storageLoseTex.replace("{count}", "2");
  // As in sign-in-requests, resolve each named list once per dialog. Firefox
  // crashed on a descendant count after the other list's allTextContents.
  function reviewRows(name: string) {
    return dialog.getByRole("list", { name, exact: true }).evaluate((list) =>
      Array.from(list.querySelectorAll("li"), (row) => {
        const values = (selector: string) =>
          Array.from(
            row.querySelectorAll(selector),
            (node) => node.textContent,
          );
        return {
          text: row.textContent,
          names: values(":scope > bdi"),
          dates: values(":scope > span > time"),
          ids: values(":scope > span > bdi"),
        };
      }),
    );
  }
  function expectedRow(id: string, project?: string) {
    const names = project ? [project, entrypoint] : [entrypoint];
    return {
      text: `${names.join(" ")} ${date} ${id}`,
      names,
      dates: [date],
      ids: [id],
    };
  }
  const oneOff = [expectedRow("#1"), expectedRow("#3")];
  const projects = [
    expectedRow("#2", projectName),
    expectedRow("#4", projectName),
  ];
  async function cancel() {
    await page.keyboard.press("Escape");
    await page.locator("dialog").waitFor({ state: "detached" });
  }
  await boxes.nth(0).check();
  await boxes.nth(2).check();
  await review.click();
  expect(await reviewRows(lose)).toEqual(oneOff);
  expect(await dialog.innerText()).not.toContain(text.storageKeepTex);
  await cancel();

  await boxes.nth(1).check();
  await boxes.nth(3).check();
  await review.click();
  expect(await dialog.innerText()).toContain("4 KiB");
  expect(await dialog.locator("li").count()).toBe(4);
  expect(await reviewRows(lose)).toEqual(oneOff);
  expect(await reviewRows(text.storageKeepTex)).toEqual(projects);
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
  await cancel();

  await boxes.nth(0).uncheck();
  await boxes.nth(2).uncheck();
  await review.click();
  expect(await reviewRows(text.storageKeepTex)).toEqual(projects);
  expect(await dialog.innerText()).not.toContain(lose);
});
it("uses matching row numbers when selected results share a name and ID suffix", async () => {
  const items = ["a", "b"].map((prefix) => ({
    ...result(prefix.repeat(24) + "12345678"),
    entrypoint: "paper.tex",
  }));
  const page = await fixture("/app/storage/", () => ({
    items,
    nextCursor: null,
  }));
  const boxes = page.locator("#storage-rows input");
  await boxes.first().check();
  await boxes.nth(1).check();
  await page.locator(".sum button").click();
  const rows = page.locator("dialog[open] li");
  for (const [index, item] of items.entries()) {
    const number = "#" + String(index + 1);
    expect(
      await page.locator("#storage-rows .result-number").nth(index).innerText(),
    ).toBe(number);
    expect(await rows.nth(index).innerText()).toContain(number);
    expect(await rows.nth(index).innerText()).not.toContain(item.id.slice(-8));
    expect(await boxes.nth(index).getAttribute("id")).toBe("pick-" + item.id);
  }
});
it.each(["ja", "en"] as const)(
  "shows shared bytes even when deleting two revisions frees nothing in %s",
  async (locale) => {
    const second = {
      ...revision,
      id: "revision_" + "e".repeat(32),
      revisionNumber: 2,
    };
    const entries = [entry, { ...entry, revisionId: second.id }];
    const page = await fixture(
      "/app/projects/" + projectId + "/storage/",
      (request, url) => {
        if (url.pathname.endsWith("/plan")) {
          expect(request.postDataJSON()).toEqual({
            revisionIds: [revisionId, second.id],
          });
          return {
            entries,
            estimatedSourceBytes: 0,
            sharedSourceBytes: 2048,
            planHash,
          };
        }
        return {
          ...project,
          revisionCount: 2,
          revisions: [revision, second],
          cleanupEntries: entries,
        };
      },
      locale,
    );
    await checkAlignment(page);
    await page
      .getByText(
        locale === "en"
          ? "Input files (2 revisions)"
          : "入力ファイル (改訂2件)",
        { exact: true },
      )
      .waitFor();
    for (const box of await page.locator("#storage-rows input").all())
      await box.check();
    await page.locator(".sum button").click();
    const dialog = page.locator("dialog[open]");
    expect(await dialog.locator("h2").textContent()).toBe(
      locale === "en" ? "Delete 2 revisions?" : "2件の改訂を削除しますか？",
    );
    expect(await dialog.locator("[type=submit]").textContent()).toBe(
      locale === "en" ? "Delete 2 revisions" : "2件の改訂を削除",
    );
    expect(await dialog.locator("dt").allTextContents()).toEqual([
      appCatalog(locale).storageEstimate,
      appCatalog(locale).storageShared,
    ]);
    expect(await dialog.locator("dd").allTextContents()).toEqual([
      "0 B",
      "2 KiB",
    ]);
  },
);
it.each(["success", "changed", "lost"])(
  "reviews revisions before apply and reports %s",
  async (mode) => {
    const calls: string[] = [];
    let protectedRevision = true;
    const page = await fixture(
      "/app/projects/" + projectId + "/storage/",
      (request, url) => {
        if (url.pathname.endsWith("/revision-protection")) {
          protectedRevision = (request.postDataJSON() as { protected: boolean })
            .protected;
          return {};
        }
        if (url.pathname.endsWith("/plan")) {
          calls.push("plan");
          expect(request.postDataJSON()).toEqual({ revisionIds: [revisionId] });
          return {
            entries: [entry],
            estimatedSourceBytes: 2048,
            sharedSourceBytes: 0,
            planHash,
          };
        }
        if (url.pathname.endsWith("/apply")) {
          calls.push("apply");
          expect(request.postDataJSON()).toEqual({
            revisionIds: [revisionId],
            planHash,
          });
          return mode === "success" ? receipt : mode;
        }
        if (url.pathname.endsWith("/status")) {
          calls.push("status");
          expect(url.searchParams.get("planHash")).toBe(planHash);
          return { cleanup: receipt };
        }
        return {
          ...project,
          cleanupEntries: [
            { ...entry, reasons: protectedRevision ? ["protected"] : [] },
          ],
        };
      },
    );
    await page.locator(".reasons summary").click();
    const box = page.locator("#storage-rows input");
    await box.waitFor();
    expect(await box.isDisabled()).toBe(true);
    await page.locator("td summary").click();
    await page.locator("[data-protect]").click();
    await box.check();
    expect(await page.locator(".reasons").getAttribute("open")).not.toBeNull();
    await page.locator(".sum button").click();
    await page.locator("dialog[open]").waitFor();
    expect(await page.locator(".usage .inputs").textContent()).toBe(
      "Input files (1 revision)",
    );
    expect(await page.locator("dialog[open] h2").textContent()).toBe(
      "Delete 1 revision?",
    );
    expect(await page.locator("dialog[open] [type=submit]").textContent()).toBe(
      "Delete 1 revision",
    );
    expect(await page.locator("dialog[open] dt").allTextContents()).toEqual([
      text.storageEstimate,
    ]);
    expect(await page.locator("dialog[open] dd").allTextContents()).toEqual([
      "2 KiB",
    ]);
    expect(
      await page.locator("dialog[open] .planlist li > time").isVisible(),
    ).toBe(true);
    expect(calls).toEqual(["plan"]);
    await page.keyboard.press("Escape");
    await page.locator("dialog").waitFor({ state: "detached" });
    await page.locator(".sum button").click();
    await page.locator("dialog[open] [type=submit]").click();
    await page
      .getByText(
        mode === "changed" ? text.cleanupChanged : "Deleted 1 revision",
      )
      .waitFor();
    expect(await page.locator("#app-storage").innerText()).toContain(
      mode === "changed" ? text.keepProtected : text.storageBackup,
    );
    expect(calls).toEqual([
      "plan",
      "plan",
      "apply",
      ...(mode === "lost" ? ["status"] : []),
    ]);
  },
);
it("keeps a missing deletion receipt unconfirmed after expiry and links to a fresh list", async () => {
  let applies = 0,
    lookups = 0;
  const path = "/app/projects/" + projectId + "/storage/";
  const page = await fixture(path, (_request, url) => {
    if (url.pathname.endsWith("/plan"))
      return {
        entries: [entry],
        estimatedSourceBytes: 2048,
        sharedSourceBytes: 0,
        planHash,
      };
    if (url.pathname.endsWith("/apply")) {
      applies++;
      return "lost";
    }
    if (url.pathname.endsWith("/status")) {
      lookups++;
      return { cleanup: null };
    }
    return { ...project, cleanupEntries: [entry] };
  });
  await page.locator("#storage-rows input").check();
  await page.locator(".sum button").click();
  await page.locator("dialog[open] [type=submit]").click();
  await page.getByText(text.storageUnknown).waitFor();
  await expect.poll(() => lookups).toBeGreaterThan(0);
  await page.evaluate(() => {
    const now = Date.now();
    Date.now = () => now + 25 * 60 * 60 * 1000;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.getByText(text.storageUnconfirmed).waitFor();
  const root = page.locator("#app-storage");
  expect(await root.innerText()).not.toContain(text.cleanupChanged);
  const link = root.getByRole("link", {
    name: text.projectRevisions,
    exact: true,
  });
  expect(await link.getAttribute("href")).toBe(path);
  await link.click();
  await page.locator("#storage-rows input").waitFor();
  expect(applies).toBe(1);
});

it("creates once on double submit, preserves input and shows the new project", async () => {
  let writes = 0;
  const page = await fixture("/app/projects/", (request) => {
    if (request.method() === "POST") {
      writes++;
      return { id: projectId };
    }
    return { items: writes ? [project] : [], nextCursor: null };
  });
  await page.getByText(text.noProjectsYet).waitFor();
  await page.locator("#app-new-project").click();
  await page.locator("dialog input").fill(project.displayName);
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  expect(await page.locator("dialog input").inputValue()).toBe(
    project.displayName,
  );
  await page.locator("dialog form").evaluate((form) => {
    const f = form as HTMLFormElement;
    f.requestSubmit();
    f.requestSubmit();
  });
  await page.locator("#app-projects tbody tr").waitFor();
  expect(writes).toBe(1);
});
it("hides pinned IDs in revision history when a shared font is unavailable", async () => {
  const id = "font_" + "a".repeat(32);
  const page = await fixture("/app/projects/" + projectId + "/", (_, url) => {
    if (url.pathname.endsWith("/final-version"))
      return { selectionRevision: null, finalVersion: null };
    if (url.pathname.endsWith(id)) return "changed";
    return { ...project, revisions: [{ ...revision, fontIds: [id] }] };
  });
  await page.locator("#revisions summary").click();
  await page.locator("[data-history]").click();
  await page.locator("dialog details summary").click();
  await page.getByText(text.fontUnavailable, { exact: false }).waitFor();
  expect(await page.locator("dialog").innerText()).not.toContain(id);
});

it("retains per-job output formats and submits the selected SVG option", async () => {
  let body: unknown;
  const page = await fixture("/app/projects/" + projectId + "/", (request) => {
    if (request.method() === "POST") {
      body = request.postDataJSON();
      return "changed";
    }
    if (request.url().endsWith("/final-version"))
      return { selectionRevision: null, finalVersion: null };
    return {
      ...project,
      revisions: [
        {
          ...revision,
          jobs: [
            {
              id: "job_" + "1".repeat(32),
              status: "succeeded",
              outputs: ["pdf", "svg"],
              createdAt: timestamp,
            },
          ],
        },
      ],
    };
  });
  await page.locator("#revisions summary").click();
  await page.locator("[data-history]").click();
  expect(await page.locator("dialog").innerText()).toContain("PDF＋SVG");
  await page.keyboard.press("Escape");
  await page.locator("dialog").waitFor({ state: "detached" });
  await page.locator("#revisions summary").click();
  await page.locator('[data-rerender="svg"]').click();
  await expect.poll(() => body).toEqual({ outputs: ["pdf", "svg"] });
});

it("links to the owner’s input download page from Storage", async () => {
  const page = await fixture("/app/storage/", () => ({
    items: [],
    nextCursor: null,
  }));
  await page.locator('a[href="?inputs=true"]').click();
  await page
    .locator(`#inputs a[href="/app/sources/${entry.sourceId}/"]`)
    .waitFor();
});
it("keeps a checked result and disables confirmation if it becomes final", async () => {
  let final = false;
  const page = await fixture("/app/storage/", (request) => {
    expect(request.method()).toBe("GET");
    return {
      items: [
        {
          id: "job_" + "a".repeat(32),
          entrypoint: "paper.tex",
          createdAt: timestamp,
          outputBytes: 300,
          isFinal: final,
          projectId,
          projectName: project.displayName,
        },
      ],
      nextCursor: null,
    };
  });
  const box = page.locator("#storage-rows input");
  await box.check();
  await page.locator(".sum button").click();
  final = true;
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await page.locator("dialog[open] [type=submit]:disabled").waitFor();
  expect(await box.isChecked()).toBe(true);
  await page.keyboard.press("Escape");
  await page.locator("dialog").waitFor({ state: "detached" });
  expect(await page.locator(".sum button").isDisabled()).toBe(true);
  await box.uncheck();
  expect(await box.isDisabled()).toBe(true);
});

it("keeps an edited name when the project changes and offers the latest ZIP before deletion", async () => {
  let name = project.displayName;
  const page = await fixture(
    "/app/projects/" + projectId + "/",
    (request, url) => {
      expect(request.method()).toBe("GET");
      if (url.pathname.endsWith("/final-version"))
        return { selectionRevision: null, finalVersion: null };
      return { ...project, displayName: name, latestRevision: revision };
    },
  );
  const more = page.locator(".head summary"),
    dialog = page.locator("dialog[open]");
  await more.click();
  await page.locator("[data-rename]").click();
  await dialog.locator("input").fill("Unsaved title");
  name = "Changed elsewhere";
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await dialog.locator("[type=submit]:disabled").waitFor();
  expect(await dialog.locator("input").inputValue()).toBe("Unsaved title");
  await page.keyboard.press("Escape");
  const question = page.getByRole("dialog", { name: "Discard your changes?" });
  await question.getByRole("button", { name: "Keep editing" }).waitFor();
  await page.keyboard.press("Escape");
  await question.waitFor({ state: "detached" });
  expect(await dialog.locator("input").inputValue()).toBe("Unsaved title");
  await dialog.locator(".foot button").first().click();
  await question.getByRole("button", { name: "Discard changes" }).click();
  await expect.poll(() => page.locator("dialog").count()).toBe(0);
  await more.click();
  await page.locator("[data-delete]").click();
  expect(await dialog.innerText()).toContain(name);
  expect(await dialog.locator("a[download]").getAttribute("href")).toBe(
    `/app/api/v1/projects/${projectId}/revisions/${revisionId}/source.zip`,
  );
  await page.keyboard.press("Escape");
  await page.locator("dialog").waitFor({ state: "detached" });
});
