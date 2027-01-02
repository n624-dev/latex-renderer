import { adminCatalog } from "../../apps/admin-web/src/admin-messages.js";
import { triggerRefreshAndWaitForBody } from "../helpers/browser-engine.js";
import { expect, it } from "vitest";
import { appCatalog } from "../../apps/admin-web/src/app-messages.js";
import { familyFixture, own, shared } from "../fixtures/fonts.js";
import { useScreenFixture } from "../helpers/browser-screens.js";
import { checkSingleLine, checkTextReflow } from "../helpers/browser-layout.js";
import { displayLocales } from "../../packages/shared/src/locale.js";

const rowMenu = "#font-shared .row-options > summary";
const open = useScreenFixture();
const fonts = "/app/api/v1/fonts",
  path = fonts + "/transfers";
const labels = appCatalog("en");
const transferId = "44d9bed7-ffaa-46a1-8404-f642ef3a28d3";
const group = {
  names: ["West", "East"],
  families: ["West", "East"].map((name) => ({
    name,
    count: 1,
    variants: [{ weight: 400, style: "Regular", slant: "upright" }],
  })),
  fileCount: 1,
  faceCount: 2,
};
function fitsLine(node: Element) {
  const range = document.createRange();
  range.selectNodeContents(node);
  // Fallback fonts may produce several rectangles on one line.
  const bounds = range.getBoundingClientRect();
  const middle = bounds.top + bounds.height / 2;
  return Array.from(range.getClientRects()).every(
    (rect) => rect.top < middle && rect.bottom > middle,
  );
}
it.each(["en", "ja"] as const)(
  "keeps all collection names and restrictions visible before allowing shared publication in %s",
  async (locale) => {
    const copy = appCatalog(locale);
    const { page, origin, errors } = await open({}, locale);
    try {
      const posts: unknown[] = [];
      let state: object = {
        state: "choose",
        choices: [group, { ...group, names: ["Other"] }],
      };
      await page.route("**" + path + "**", (route) => {
        const req = route.request();
        if (req.method() === "POST") {
          expect(req.headers()["x-csrf-token"]).toBeTruthy();
          posts.push(req.postDataJSON());
          if (posts.length === 2)
            state = {
              state: "confirm",
              sharing: {
                names: group.names,
                fsTypes: [258, 4],
                shareTerms: [
                  {
                    filename: "West.ttc",
                    share: "deny",
                    licenseText: "<img src=x>",
                    faces: [
                      ...group.names.map((family) => ({
                        family,
                        style: "Regular",
                        fsType: 258,
                      })),
                      {
                        family: "West",
                        style: "Bold",
                        fsType: 4,
                        licenseName: "Example",
                        licenseText: "Only West Bold",
                      },
                    ],
                  },
                ],
              },
            };
          if (posts.length === 3) state = { state: "added", fontId: shared.id };
        }
        return route.fulfill({
          status: req.method() === "GET" ? 200 : 202,
          json: { transferId, ...state },
        });
      });
      await page.goto(origin + "/admin/fonts/?locale=" + locale);
      await page.locator("#font-search").click();
      expect(
        await page.locator('[name=source] option[value="debian-main"]').count(),
      ).toBe(0);
      await page.locator("[name=source]").selectOption("google-fonts");
      await page.locator("[name=query]").fill("fonts-example");
      await page.locator(".font-entry [type=submit]").click();
      await page.getByText(copy.fontSelectGroup, { exact: true }).waitFor();
      await page
        .getByText(copy.fontTogether.replace("{names}", "East"))
        .waitFor();
      await page
        .getByRole("button", {
          name: copy.fontAdd,
          exact: true,
        })
        .first()
        .click();
      const panel = page.locator("[data-transfer]");
      await panel.getByText(copy.fontShareDenied).waitFor();
      await page
        .getByRole("dialog", { name: copy.fontShareQuestion, exact: true })
        .waitFor();
      await panel.locator("[data-share].primary:enabled").waitFor();
      expect(await panel.locator("[role=status]").textContent()).toBe("");
      const conditions = panel.locator(".font-condition");
      expect(
        await conditions.locator(":scope > strong").allInnerTexts(),
      ).toEqual(["West Regular\nEast Regular", "West Bold"]);
      expect(await conditions.first().innerText()).toContain(
        copy.fontEmbedRestricted,
      );
      expect(await conditions.first().innerText()).not.toContain(
        copy.fontEmbedPreview,
      );
      expect(await conditions.last().innerText()).toContain(
        copy.fontEmbedPreview,
      );
      expect(await conditions.last().innerText()).toContain("Only West Bold");
      expect(await conditions.last().innerText()).not.toContain(
        copy.fontEmbedWhole,
      );
      await panel.getByRole("alert").getByText(copy.fontShareDenied).waitFor();
      await panel
        .getByText(copy.fontLicense, { exact: true })
        .first()
        .waitFor();
      expect(await panel.innerText()).toContain(copy.fontShareAccess);
      expect(await panel.innerText()).toContain(copy.fontEmbedWhole);
      expect(
        await panel
          .getByText(copy.fontEmbedRestricted, { exact: true })
          .count(),
      ).toBe(1);
      for (const name of group.names)
        expect(await panel.innerText()).toContain(name + " Regular");
      expect(await panel.locator("img").count()).toBe(0);
      expect(posts).toHaveLength(2);
      await page.setViewportSize({ width: 320, height: 844 });
      await checkTextReflow(panel);
      await checkSingleLine(panel.locator("[data-share]"));
      await checkSingleLine(panel.locator("[data-cancel]"));
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 844 });
        await page.evaluate(async () => {
          await document.fonts.ready;
        });
        const share = await panel
          .getByRole("button", { name: copy.fontShare })
          .boundingBox();
        const cancel = await panel.locator("[data-cancel]").boundingBox();
        if (!share || !cancel) throw new Error("Missing confirmation actions");
        expect(Math.abs(share.y - cancel.y)).toBeLessThan(2);
        if (locale === "ja")
          expect(
            await panel.getByText(copy.fontShareDenied).evaluate(fitsLine),
          ).toBe(true);
      }
      await panel.getByRole("button", { name: copy.fontShare }).click();
      await panel.getByText(copy.fontDone).waitFor();
      expect(posts).toEqual([
        {
          scope: "shared",
          request: {
            source: "google-fonts",
            query: "fonts-example",
            offset: 0,
          },
        },
        { index: 0 },
        { confirm: true },
      ]);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  },
);
it("uses the same sharing question and primary action after a file upload", async () => {
  const { page, origin } = await open({}, "ja");
  const m = appCatalog("ja");
  try {
    let uploaded = false;
    await page.route("**" + path + "**", (route) => {
      if (route.request().url().endsWith("/files")) uploaded = true;
      return route.fulfill({
        json: uploaded
          ? {
              transferId,
              state: "confirm",
              sharing: {
                names: ["West"],
                fsTypes: [0],
                shareTerms: [
                  {
                    filename: "West.ttf",
                    share: "allow",
                    faces: [{ family: "West", style: "Regular", fsType: 0 }],
                  },
                ],
              },
            }
          : { transferId, state: "upload" },
      });
    });
    await page.goto(origin + "/admin/fonts/?locale=ja");
    await page.locator("#font-upload").click();
    await page.locator(".font-entry input[type=file]").setInputFiles({
      name: "West.ttf",
      mimeType: "font/ttf",
      buffer: Buffer.from("font"),
    });
    await page.locator(".font-entry [type=submit]").click();
    await page
      .getByRole("dialog", { name: m.fontShareQuestion, exact: true })
      .locator("[data-share].primary:enabled")
      .waitFor();
    expect(uploaded).toBe(true);
  } finally {
    await page.close();
  }
});

it("recovers a lost Google selection response by polling without replaying the selection", async () => {
  const { page, origin, errors } = await open({}, "en");
  try {
    const posts: unknown[] = [];
    let reads = 0;
    await page.route("**" + path + "**", (route) => {
      const req = route.request();
      if (req.method() === "POST") {
        posts.push(req.postDataJSON());
        if (posts.length > 1) return route.abort();
        return route.fulfill({
          status: 202,
          json: {
            transferId,
            state: "choose",
            total: 1,
            candidates: [{ name: "Sample" }],
          },
        });
      }
      expect(req.headers()["x-background-refresh"]).toBe("1");
      reads++;
      return route.fulfill({
        json:
          posts.length < 2
            ? {
                transferId,
                state: "choose",
                total: 1,
                candidates: [{ name: "Sample" }],
              }
            : { transferId, state: "added", fontId: own.id },
      });
    });
    await page.goto(origin + "/app/fonts/?locale=en");
    await page.locator("#font-search").click();
    await page.locator("[name=query]").fill("Sam");
    await page.locator(".font-entry [type=submit]").click();
    await page
      .getByRole("button", { name: labels.fontAdd, exact: true })
      .click();
    await page.locator("[data-target]").filter({ hasText: "Sample" }).waitFor();
    await page.getByText(labels.fontDone).waitFor();
    expect(reads).toBeGreaterThan(0);
    expect(posts).toEqual([
      {
        scope: "private",
        request: { source: "google-fonts", query: "Sam", offset: 0 },
      },
      { index: 0 },
    ]);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});
for (const request of [
  { source: "github-releases", query: "org/fonts", offset: 0 },
  { source: "fontsource", query: "roboto", offset: 0 },
])
  it(
    "sends a search and cancels a queued " + request.source + " transfer",
    async () => {
      const { page, origin } = await open({}, "en");
      try {
        const writes: string[] = [];
        await page.route("**" + path + "**", (route) => {
          const req = route.request();
          if (req.method() !== "GET") writes.push(req.method());
          if (req.method() === "POST")
            expect(req.postDataJSON()).toEqual({ scope: "private", request });
          const state =
            req.method() === "DELETE"
              ? "cancelling"
              : writes.length === 2
                ? "cancelled"
                : "waiting";
          return route.fulfill({ json: { transferId, state } });
        });
        await page.goto(origin + "/app/fonts/?locale=en");
        await page.locator("#font-search").click();
        await page.locator("select[name=source]").selectOption(request.source);
        await page.locator(".font-entry [name=query]").fill(request.query);
        await page.locator(".font-entry [type=submit]").click();
        await page.getByText(labels.fontFetchWaiting).waitFor();
        expect(await page.locator("[data-cancel]").innerText()).toBe(
          labels.fontStop,
        );
        expect(await page.locator("[data-target]").innerText()).toBe(
          request.source === "fontsource" ? "roboto" : "org/fonts",
        );
        expect(await page.locator("#font-search").isDisabled()).toBe(true);
        await page.locator("[data-cancel]").click();
        await page
          .locator("[data-transfer]")
          .getByText(labels.canceled)
          .waitFor();
        expect(writes).toEqual(["POST", "DELETE"]);
      } finally {
        await page.close();
      }
    },
  );
it("shows account usage and an empty list with intake disabled", async () => {
  const { page, origin } = await open(
    {
      [fonts + "/families"]: {
        ...familyFixture(),
        items: [],
        providers: [],
        local: false,
      },
      [fonts]: { items: [], nextCursor: null },
    },
    "en",
  );
  try {
    await page.goto(origin + "/app/fonts/?locale=en");
    await page.getByText(labels.fontMine).waitFor();
    expect(await page.getByText(labels.fontFetchDenied).count()).toBe(0);
    await page.getByText(labels.fontEmpty).first().waitFor();
    await page.locator("#font-usage").filter({ hasText: /KiB/ }).waitFor();
    expect(
      await page.locator("#font-search:visible,#font-upload:visible").count(),
    ).toBe(0);
  } finally {
    await page.close();
  }
});

const endpoint = fonts + "/families";
it.each(displayLocales)(
  "keeps shared font columns and style counts readable in %s",
  async (locale) => {
    const data = familyFixture("shared");
    const item = data.items[0];
    if (!item) throw new Error("Missing family");
    const name =
      locale === "ja" || locale === "en"
        ? "Harbor Display"
        : "HarborDisplay".repeat(6);
    const { page, origin, errors } = await open(
      {
        [endpoint]: {
          ...data,
          items: [
            {
              ...item,
              names: [name],
              families: item.families.map((f) => ({ ...f, name })),
              size: 36 * 1024 * 1024,
              version: "2.004",
              source: "github-releases",
              licenseName: "OFL-1.1",
              deleteBlocked: "in-use",
            },
          ],
        },
      },
      locale,
    );
    try {
      await page.goto(origin + "/admin/fonts/?locale=" + locale);
      const table = page.locator("#font-shared .font-table");
      const version = table.locator("th").nth(2);
      const size = table.getByText("36 MiB", { exact: true });
      await size.waitFor();
      expect(await size.textContent()).toBe("36 MiB");
      expect(await version.textContent()).toBe(appCatalog(locale).fontVersion);
      for (const width of [320, 390, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        await checkTextReflow(table);
        await checkSingleLine(size);
        await checkSingleLine(table.locator("time"));
        await checkSingleLine(table.locator(".font-version"));
        if (width <= 390) {
          const trigger = page.locator(rowMenu);
          const target = await trigger.boundingBox();
          if (!target) throw new Error("Missing shared font menu");
          expect(target.width).toBeGreaterThanOrEqual(44);
          expect(target.height).toBeGreaterThanOrEqual(44);
          await trigger.press("Enter");
          const menu = table.locator(".row-options[open] > div");
          await menu.getByText(appCatalog(locale).fontInUse).waitFor();
          await checkTextReflow(menu);
          await checkTextReflow(table);
          await page.keyboard.press("Escape");
          await page.locator(rowMenu + ":focus").waitFor();
        }
        if (width === 1280) {
          await checkTextReflow(page.locator("#font-shared [data-fonts]"));
          const headers = await table.locator("th").all();
          expect(headers).toHaveLength(7);
          for (const header of headers) await checkSingleLine(header);
          await checkSingleLine(table.getByText("GitHub Releases"));
          const tops = await table
            .locator("tbody td:nth-child(2),.font-version")
            .evaluateAll((nodes) =>
              nodes.map((node) => {
                const range = document.createRange();
                range.selectNodeContents(node);
                return range.getBoundingClientRect().top;
              }),
            );
          expect(tops).toHaveLength(2);
          expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(1);
          await checkSingleLine(table.getByText("SIL Open Font License 1.1"));
          await checkSingleLine(table.locator("td.main summary .font-count"));
        }
        for (const list of [table, page.locator("#font-updates .font-table")]) {
          const count = list.locator(".font-count");
          await count.waitFor();
          expect(await count.textContent()).toContain(
            appCatalog(locale).fontCount.replace("{count}", "2"),
          );
          if (locale === "ja" || locale === "en") await checkSingleLine(count);
          expect(
            await list
              .locator("tbody td")
              .evaluateAll((cells) =>
                cells.every((cell) => cell.scrollWidth <= cell.clientWidth + 1),
              ),
          ).toBe(true);
        }
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  },
);

it.each(displayLocales)(
  "explains blocked deletion in the private menu and keeps Close visible in details in %s",
  async (locale) => {
    const data = familyFixture();
    const names = ["Harbor Sans", "Harbor Sans Mono", "<b> & Mono"];
    const families = names.map((name) => ({ ...group.families[0], name }));
    const count = appCatalog(locale).fontCount.replace("{count}", "1");
    const lines = names.map(
      (name) =>
        name + (locale === "ja" ? "（" + count + "）" : " (" + count + ")"),
    );
    const { page, origin, errors } = await open(
      {
        [endpoint]: {
          ...data,
          items: [
            {
              ...data.items[0],
              ...group,
              names,
              families,
              faceCount: names.length,
              deleteBlocked: "in-use",
            },
          ],
        },
        [fonts + "/" + own.id]: {
          ...own,
          createdAt: "2026-01-01T00:00:00Z",
          faces: names.map((family, index) => ({
            family,
            index,
            postScriptName: "Harbor-" + String(index),
            style: "Regular",
          })),
          licenseText: "Example\n".repeat(80),
        },
      },
      locale,
    );
    try {
      await page.goto(origin + "/app/fonts/?locale=" + locale);
      const trigger = page.locator("#font-list [data-action=detail]").first();
      const row = page.locator("#font-list tr").first();
      const menu = row.locator("summary");
      const remove = row.locator("[data-action=delete]");
      const reason = row.locator("[data-action=delete] + .reason");
      const explanation = appCatalog(locale).fontInUse;
      const dialog = page.locator("dialog.font-detail[open]");
      const close = dialog.getByRole("button", {
        name: appCatalog(locale).fontClose,
        exact: true,
      });
      const body = dialog.getByRole("region");
      for (const width of [390, 320, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        await menu.waitFor();
        expect(await row.locator(".main").textContent()).not.toContain(
          explanation,
        );
        expect(await reason.isVisible()).toBe(false);
        await menu.press("Enter");
        await reason.waitFor();
        expect(await reason.innerText()).toBe(explanation);
        expect(await remove.getAttribute("aria-describedby")).toBe(
          await reason.getAttribute("id"),
        );
        expect(await remove.isDisabled()).toBe(true);
        expect(await row.locator("[data-action=disable]").isEnabled()).toBe(
          true,
        );
        await checkTextReflow(row.locator(".menu > div"));
        await remove.evaluate((node: HTMLButtonElement) => node.click());
        expect(await page.locator("dialog[open]").count()).toBe(0);
        await page.keyboard.press("Escape");
        await row.locator("summary:focus").waitFor();
        expect(await reason.isVisible()).toBe(false);
        await trigger.press("Enter");
        await dialog.locator(".font-faces").waitFor();
        await dialog.getByText(explanation, { exact: true }).waitFor();
        expect(await dialog.locator("details > summary").textContent()).toBe(
          appCatalog(locale).fontPostScript,
        );
        const heading = dialog.locator("h2,.font-faces h3");
        expect(await heading.allTextContents()).toEqual(lines);
        expect(await heading.locator("b").count()).toBe(0);
        const ids = await heading.evaluateAll((nodes) =>
          nodes.map((node) => node.id).join(" "),
        );
        expect(await dialog.getAttribute("aria-labelledby")).toBe(ids);
        expect(await body.getAttribute("aria-labelledby")).toBe(ids);
        expect(
          await dialog.locator(".font-faces li > div").allTextContents(),
        ).toEqual(names.map(() => "Regular 400"));
        expect(
          await page
            .getByRole("dialog", { name: lines.join(" "), exact: true })
            .count(),
        ).toBe(1);
        for (const parent of [trigger, heading]) {
          const counts = parent.locator(".font-count");
          expect(await counts.count()).toBe(names.length);
          for (const suffix of await counts.all())
            await checkSingleLine(suffix);
        }
        await checkTextReflow(dialog);
        expect(
          await close.evaluate((button) => {
            const box = button.getBoundingClientRect();
            const panel = button.closest("dialog")?.getBoundingClientRect();
            return (
              panel &&
              box.bottom <= panel.bottom &&
              box.bottom <= innerHeight &&
              box.top >= 0 &&
              box.height >= (innerWidth <= 390 ? 44 : 36)
            );
          }),
        ).toBe(true);
        const before = await close.boundingBox();
        expect(await body.evaluate((node) => node.scrollTop)).toBe(0);
        await body.press("End");
        await expect
          .poll(() => body.evaluate((node) => node.scrollTop))
          .toBeGreaterThan(0);
        expect(await close.boundingBox()).toEqual(before);
        const technical = dialog.locator("summary").last();
        await technical.press("Enter");
        await page.keyboard.press("Tab");
        expect(await dialog.locator("details pre:focus").count()).toBe(1);
        expect(await dialog.locator("details pre").innerText()).toBe(
          "Harbor-0\nHarbor-1\nHarbor-2",
        );
        await page.keyboard.press("Tab");
        expect(
          await close.evaluate((node) => node === document.activeElement),
        ).toBe(true);
        await page.keyboard.press(width === 320 ? "Escape" : "Enter");
        await dialog.waitFor({ state: "detached" });
        expect(
          await trigger.evaluate((node) => node === document.activeElement),
        ).toBe(true);
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  },
);

for (const locale of ["ja", "en"] as const)
  it(
    "shows named shared groups and read-only results in " + locale,
    async () => {
      const data = familyFixture("shared");
      const font = data.items[0];
      if (!font) throw new Error("Missing family");
      const { page, origin, errors } = await open(
        {
          [endpoint]: {
            ...data,
            items: [
              {
                ...font,
                licenseName: null,
                version: "",
                state: "disabled",
                automaticReason: "disabled",
              },
            ],
          },
        },
        locale,
      );
      try {
        const m = appCatalog(locale);
        const calls: string[] = [];
        await page.route("**" + fonts + "/" + shared.id, (route) => {
          const request = route.request();
          calls.push(request.method());
          expect(request.headers()["x-csrf-token"]).toBeTruthy();
          return route.fulfill({ json: { action: "delete", id: shared.id } });
        });
        await page.goto(origin + "/admin/fonts/?locale=" + locale);
        const panel = page.locator("#font-shared");
        await panel.getByText(m.unknownValue).first().waitFor();
        expect(await panel.getByText(m.unknownValue).count()).toBe(2);
        await panel.locator(".main summary").click();
        expect(await panel.innerText()).toContain("Bold 700");
        const results = page.locator("#font-updates");
        expect(await results.innerText()).toContain(m.fontCheckFailed);
        expect(
          await panel
            .locator('.main summary [data-icon="stopped"]')
            .innerText(),
        ).toBe(m.disabled);
        expect(
          await panel.locator("time").locator("..").getAttribute("data-label"),
        ).toBe(m.fontDate);
        if (locale === "ja") expect(m.fontDate).toBe("追加日時");
        if (locale === "ja")
          expect(m.fontCheckFailed).toBe(
            "検査に失敗しました。配布元とバージョンを確認してください。",
          );
        const failure = results.locator(".font-failure td");
        expect(await failure.innerText()).toBe(m.fontCheckFailed);
        expect(await results.innerText()).toContain(m.fontAutoOff);
        expect(await results.locator(".main summary").count()).toBe(0);
        const staticName = results.locator(".main .font-name");
        expect(await staticName.textContent()).toBe(
          await panel.locator(".main summary").textContent(),
        );
        await checkSingleLine(staticName.locator(".font-count"));
        for (const width of [320, 390, 1280]) {
          await page.setViewportSize({ width, height: 900 });
          await checkTextReflow(failure);
          await checkSingleLine(panel.locator("time"));
          for (const area of [panel, results]) {
            const status = area.locator('.main .status[data-icon="stopped"]');
            expect(await status.innerText()).toBe(m.disabled);
            expect(
              await status.evaluate((node) => {
                const name = node.previousElementSibling;
                if (!name?.querySelector(".font-count")) return false;
                const box = name.getBoundingClientRect();
                const badge = node.getBoundingClientRect();
                return (
                  box.right <= badge.left &&
                  box.top < badge.bottom &&
                  badge.top < box.bottom
                );
              }),
            ).toBe(true);
            await checkSingleLine(status);
          }
          if (width < 400)
            expect(
              await panel.locator("tbody tr").evaluate((row) => {
                const faces = row.querySelector("ul");
                return (
                  faces &&
                  Array.from(row.querySelectorAll("td.named")).every(
                    (cell) =>
                      cell.getBoundingClientRect().bottom <=
                      faces.getBoundingClientRect().top + 1,
                  )
                );
              }),
            ).toBe(true);
          if (width < 400)
            expect(
              await failure.evaluate(
                (node) =>
                  node.clientWidth >=
                  (node.parentElement?.clientWidth ?? Infinity) - 1,
              ),
            ).toBe(true);
          if (width === 1280) await checkSingleLine(failure);
          if (locale === "ja") {
            const version = failure.getByText(m.fontVersion, { exact: true });
            await checkSingleLine(version);
            // Keep the end of the instruction on the same line as the column name.
            expect(
              await version.evaluate((word) => {
                const cell = word.closest("td");
                if (!cell) return false;
                const range = document.createRange();
                range.selectNodeContents(cell);
                const last = Array.from(range.getClientRects()).at(-1);
                return last && last.top < word.getBoundingClientRect().bottom;
              }),
            ).toBe(true);
          }
          for (const area of [panel, results]) {
            const cell = area.locator("td.main");
            const edges = await cell.evaluate((node) => {
              return [
                ...node.querySelectorAll("summary,small,li,.font-name"),
              ].map((el) => {
                const range = document.createRange();
                range.selectNodeContents(el);
                return Math.round(range.getBoundingClientRect().left);
              });
            });
            expect(edges).toHaveLength(area === panel ? 3 : 1);
            expect(new Set(edges).size).toBe(1);
          }
        }
        expect(await results.locator("button,input,ul,li").count()).toBe(0);
        expect(await results.textContent()).not.toContain(
          m.fontUpdatesDisabled,
        );
        expect(await page.locator("main").innerText()).not.toContain(
          adminCatalog(locale).fontAccount,
        );
        expect(await page.locator("main").innerText()).not.toMatch(
          /official-pack|#42|r18|validation/,
        );
        await page.locator(rowMenu).click();
        await panel.locator("[data-remove]").click();
        await page.locator("dialog[open] [type=submit]").click();
        await page.locator("dialog[open]").waitFor({ state: "hidden" });
        expect(calls).toEqual(["DELETE"]);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    },
  );
it("hides additions and invalidates a pending deletion on permission loss", async () => {
  const identity = { role: "owner", userId: "user_one" };
  const { page, origin } = await open({ "/admin/api/v1/me": identity }, "en");
  try {
    await page.goto(origin + "/admin/fonts/?locale=en");
    await page.locator(rowMenu).click();
    await page.locator("[data-remove]").click();
    identity.userId = "user_other";
    await triggerRefreshAndWaitForBody(
      page,
      "/admin/api/v1/me",
      "visibilitychange",
    );
    await expect.poll(() => page.locator("#font-upload").count()).toBe(0);
    expect(
      await page.locator("dialog[open] button[type=submit]:enabled").count(),
    ).toBe(0);
  } finally {
    await page.close();
  }
});

it.each(displayLocales)(
  "preserves localized group labels and treats names as text in %s",
  async (locale) => {
    const data = familyFixture("shared");
    const name = 'A & "<b>" {count} ' + "Harbor".repeat(10);
    const names = [name, "East"];
    const item = {
      ...data.items[0],
      ...group,
      automaticActive: false,
      automaticReason: "denied",
      names,
      families: names.map((name) => ({ ...group.families[0], name })),
    };
    const { page, origin } = await open(
      {
        [endpoint]: {
          ...data,
          items: [
            item,
            {
              ...item,
              id: "font_" + "e".repeat(32),
              automaticReason: "disabled",
            },
          ],
        },
      },
      locale,
    );
    try {
      await page.setViewportSize({ width: 390, height: 900 });
      await page.goto(origin + "/admin/fonts/?locale=" + locale);
      const expected = appCatalog(locale)
        .fontGroup.replace("{count}", "1")
        .replace("{name}", name);
      const nameOnly = page.locator("[data-results] table .font-name");
      await nameOnly.waitFor();
      expect(await nameOnly.textContent()).toBe(expected);
      expect(await nameOnly.locator("b").count()).toBe(0);
      await checkSingleLine(nameOnly.locator(".font-count"));
      await checkTextReflow(nameOnly);
      for (const selector of ["[data-fonts]", "[data-results]"]) {
        const summary = page.locator(selector + " table summary").first();
        await summary.waitFor();
        expect(await summary.textContent()).toBe(expected);
        expect(await summary.getAttribute("aria-label")).toBe(expected);
        expect(await summary.locator("b").count()).toBe(0);
        await checkSingleLine(summary.locator(".font-count"));
        await checkTextReflow(summary);
      }
    } finally {
      await page.close();
    }
  },
);

it.each(displayLocales)(
  "shows Fontsource subsets in the admin display language in %s",
  async (locale) => {
    const { page, origin, errors } = await open({}, locale);
    try {
      const subsets = [
        "japanese",
        "latin",
        "cyrillic",
        "latin-ext",
        "future-code",
      ];
      const posts: unknown[] = [];
      await page.route("**" + path + "**", (route) => {
        if (route.request().method() === "POST")
          posts.push(route.request().postDataJSON());
        return route.fulfill({
          json: {
            transferId,
            ...(posts.length < 2
              ? { state: "choose", candidates: [{ name: "Harbor", subsets }] }
              : { state: "fetching" }),
          },
        });
      });
      await page.goto(origin + "/admin/fonts/?locale=" + locale);
      await page.locator("#font-search").click();
      const box = page.locator("dialog.font-entry[open]");
      await box.locator("[name=source]").selectOption("fontsource");
      await box.locator("[name=query]").fill("Harbor");
      await box.locator("[type=submit]").click();
      const select = box.locator("[name=subset]");
      await select.waitFor();
      const [japanese, latin, cyrillic] = await page.evaluate((lang) => {
        const scripts = new Intl.DisplayNames(lang, { type: "script" });
        return [
          new Intl.DisplayNames(lang, { type: "language" }).of("ja"),
          scripts.of("Latn") ?? "",
          scripts.of("Cyrl"),
        ] as const;
      }, locale);
      const labels = await select.locator("option").allTextContents();
      expect(labels).toEqual([
        japanese,
        latin,
        cyrillic,
        appCatalog(locale).fontExtendedSubset.replace("{script}", latin),
        "future-code",
      ]);
      expect(
        await select
          .locator("option")
          .evaluateAll((nodes) =>
            nodes.map((node) => node.getAttribute("value")),
          ),
      ).toEqual(subsets);
      if (locale === "ja" || locale === "en")
        for (const width of [320, 390, 1280]) {
          await page.setViewportSize({ width, height: 900 });
          await checkTextReflow(box);
        }
      await select.selectOption("future-code");
      await box.locator(".font-result button").click();
      await box
        .getByText(appCatalog(locale).fontGetting, { exact: true })
        .waitFor();
      expect(await box.locator("[data-target]").textContent()).toBe(
        "Harbor (future-code)",
      );
      expect(posts[1]).toEqual({ index: 0, subset: "future-code" });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  },
);

it.each(["ja", "en"] as const)(
  "keeps the restore notice specific to unavailable Fontsource updates in %s",
  async (locale) => {
    const data = familyFixture("shared");
    const status = {
      maintenance: "normal",
      worker: "running",
      writeEnabled: true,
      fontsourcePaused: true,
    };
    const items = [
      "unavailable",
      "unavailable",
      "denied",
      "disabled",
      "unavailable",
    ].map((automaticReason, index) => ({
      ...data.items[0],
      id: "font_" + String(index).repeat(32),
      source: index === 1 ? "debian-main" : "fontsource",
      automaticReason,
      automaticActive: index === 4 ? null : false,
      last: null,
    }));
    const path = "/admin/api/v1/system/status";
    const { page, origin, errors } = await open(
      { [endpoint]: { ...data, items }, [path]: status },
      locale,
    );
    const m = appCatalog(locale);
    const notice = adminCatalog(locale).fontsourcePaused;
    try {
      await page.goto(origin + "/admin/fonts/?locale=" + locale);
      await page
        .locator("#fontsource-review")
        .getByText(notice, { exact: false })
        .waitFor();
      const results = page.locator("#font-updates [data-results]");
      const rows = results.locator("tbody tr");
      await rows.last().waitFor();
      for (const summary of await rows.locator("summary").all())
        await summary.click();
      expect(await rows.locator("small").allTextContents()).toEqual([
        notice,
        m.fontUpdatesUnavailable,
        m.fontNoPermission,
      ]);
      for (const width of [320, 390, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        await checkTextReflow(results);
        const preview = page.locator("#fontsource-preview");
        expect(await preview.innerText()).toBe(
          adminCatalog(locale).fontCheckFiles,
        );
        await checkSingleLine(preview);
        await checkTextReflow(page.locator("#fontsource-review"));
        const cells = rows.first().locator("td.named");
        expect(
          await cells.evaluateAll((nodes) =>
            nodes.map((n) => n.getAttribute("data-label")),
          ),
        ).toEqual([m.fontAuto, m.result, m.fontCheckedAt]);
        if (width <= 390)
          expect(
            await cells.evaluateAll((nodes) =>
              nodes.every((n) =>
                getComputedStyle(n, "::before").content.includes(
                  n.getAttribute("data-label") ?? "missing",
                ),
              ),
            ),
          ).toBe(true);
      }
      status.fontsourcePaused = false;
      await triggerRefreshAndWaitForBody(page, path, "visibilitychange");
      await rows
        .first()
        .getByText(m.fontUpdatesUnavailable, { exact: true })
        .waitFor();
      expect(await results.textContent()).not.toContain(notice);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  },
);

it("distinguishes active, inactive, unknown and missing updates independently of history", async () => {
  const data = familyFixture("shared");
  const row = data.items[0];
  if (!row) throw new Error("Missing family");
  const { automaticActive, last, ...other } = row;
  const { page, origin } = await open(
    {
      [endpoint]: {
        ...data,
        items: [
          {
            ...row,
            automaticActive: true,
            last: { ...last, status: "succeeded" },
          },
          { ...row, id: own.id, automaticActive, last: null },
          { ...other, id: "font_" + "c".repeat(32), automaticActive: null },
          { ...other, id: "font_" + "d".repeat(32) },
          {
            ...row,
            id: "font_" + "e".repeat(32),
            last: { ...last, status: "unrecognized_status" },
          },
          ...["denied", "disabled", "unavailable"].map(
            (automaticReason, index) => ({
              ...row,
              id: "font_" + String(index).repeat(32),
              automaticReason,
              last: null,
            }),
          ),
        ],
      },
    },
    "en",
  );
  try {
    await page.goto(origin + "/admin/fonts/?locale=en");
    const rows = page.locator("[data-results] tbody tr");
    await rows.nth(4).waitFor();
    const unknownResult = await rows
      .nth(4)
      .locator(".font-result-state")
      .innerText();
    expect(unknownResult).toContain(labels.unknownValue);
    expect(unknownResult).not.toMatch(/unrecognized_status|validation/);
    expect(unknownResult).not.toContain(adminCatalog("en").running);
    expect(await rows.first().innerText()).toContain(labels.fontAutoOn);
    await rows
      .first()
      .locator('[data-icon="success"]')
      .getByText(labels.succeeded)
      .waitFor();
    expect(await rows.first().innerText()).not.toContain(
      labels.fontCheckFailed,
    );
    expect(await rows.nth(1).innerText()).toContain(labels.fontAutoOff);
    expect(
      await rows
        .nth(1)
        .locator(".font-result-state,.font-checked")
        .allTextContents(),
    ).toEqual(["—", "—"]);
    expect(await rows.nth(1).locator(".main summary").count()).toBe(0);
    for (const [index, label] of [
      labels.fontNoPermission,
      labels.fontUpdatesDisabled,
      labels.fontUpdatesUnavailable,
    ].entries()) {
      const row = rows.nth(5 + index);
      expect(await row.locator(".font-auto").innerText()).toBe(
        labels.fontAutoOff,
      );
      expect(await row.innerText()).not.toContain(label);
      if (label === labels.fontUpdatesDisabled) {
        expect(await row.locator("summary").count()).toBe(0);
        expect(await row.textContent()).not.toContain(label);
      } else {
        await row.locator("summary").click();
        await row.getByText(label, { exact: true }).waitFor();
      }
    }
    for (const i of [2, 3])
      expect(
        await rows
          .nth(i)
          .locator(".font-auto,.font-result-state,.font-checked")
          .allTextContents(),
      ).toEqual([
        labels.unknownValue,
        labels.unknownValue,
        labels.unknownValue,
      ]);
  } finally {
    await page.close();
  }
});

it("invalidates a confirmation across read-only status changes and requires a new action", async () => {
  const status = {
    maintenance: "normal",
    worker: "running",
    writeEnabled: true,
    fontsourcePaused: false,
  };
  const { page, origin } = await open(
    { "/admin/api/v1/system/status": status },
    "en",
  );
  try {
    let writes = 0;
    await page.route("**" + fonts + "/" + shared.id + "/disable", (route) => {
      writes++;
      expect(route.request().headers()["x-csrf-token"]).toBeTruthy();
      return route.fulfill({ json: { id: shared.id, action: "disable" } });
    });
    await page.goto(origin + "/admin/fonts/?locale=en");
    const trigger = page.locator("[data-disable]");
    await page.locator(rowMenu).click();
    await trigger.click();
    const submit = page.locator("dialog[open] [type=submit]");
    status.writeEnabled = false;
    await triggerRefreshAndWaitForBody(
      page,
      "/admin/api/v1/system/status",
      "visibilitychange",
    );
    await expect.poll(() => submit.isDisabled()).toBe(true);
    expect(await trigger.isDisabled()).toBe(true);
    status.writeEnabled = true;
    await triggerRefreshAndWaitForBody(
      page,
      "/admin/api/v1/system/status",
      "visibilitychange",
    );
    await expect.poll(() => trigger.isEnabled()).toBe(true);
    expect(await submit.isDisabled()).toBe(true);
    await page.keyboard.press("Escape");
    expect(writes).toBe(0);
    await page.locator(rowMenu).click();
    await trigger.click();
    await submit.click();
    await submit.waitFor({ state: "hidden" });
    expect(writes).toBe(1);
  } finally {
    await page.close();
  }
});

for (const failure of [
  "conflict",
  "mismatch",
  "lost",
  "denied",
  "missing",
] as const)
  it(
    "rechecks after " + failure + " without replaying a shared deletion",
    async () => {
      const { page, origin } = await open({}, "en");
      try {
        let writes = 0,
          reads = 0;
        await page.route("**" + endpoint + "**", (route) => {
          reads++;
          return route.fulfill({ json: familyFixture("shared") });
        });
        await page.route("**" + fonts + "/" + shared.id, (route) => {
          writes++;
          if (failure === "lost") return route.abort();
          if (failure === "denied" || failure === "conflict")
            return route.fulfill({
              status: failure === "denied" ? 403 : 409,
              json: { error: { code: "FONT_IN_USE" } },
            });
          return route.fulfill({
            json: failure === "missing" ? {} : { id: own.id, action: "delete" },
          });
        });
        await page.goto(origin + "/admin/fonts/?locale=en");
        await page.locator(rowMenu).click();
        await page.locator("[data-remove]").click();
        const before = reads;
        await page.locator("dialog[open] [type=submit]").click();
        await page
          .locator("dialog[open][data-blocked] [type=submit]:disabled")
          .waitFor();
        await expect.poll(() => reads).toBeGreaterThan(before);
        expect(writes).toBe(1);
        expect(await page.locator("#success").innerText()).toBe("");
      } finally {
        await page.close();
      }
    },
  );

it("abandons a delayed transfer reply when the admin account changes", async () => {
  const identity = { role: "owner", userId: "user_one" };
  const { page, origin } = await open({ "/admin/api/v1/me": identity }, "en");
  try {
    await page.route("**" + path, (route) =>
      route.fulfill({
        json: {
          transferId,
          state: "choose",
          candidates: [{ name: "Private result" }],
          total: 1,
        },
      }),
    );
    await page.goto(origin + "/admin/fonts/?locale=en");
    // Switching accounts aborts fetch. Hold the parsed reply so the old
    // transfer still resumes with real candidate data after teardown.
    const reply = await page.evaluateHandle((path) => {
      const state = { ready: false, release: () => {} };
      const gate = new Promise<void>((resolve) => {
        state.release = resolve;
      });
      // eslint-disable-next-line @typescript-eslint/unbound-method
      const read = Response.prototype.json;
      Response.prototype.json = async function (this: Response) {
        if (!this.url || new URL(this.url).pathname !== path) {
          const other: unknown = await read.call(this);
          return other;
        }
        Response.prototype.json = read;
        const body: unknown = await read.call(this);
        state.ready = true;
        await gate;
        return body;
      };
      return state;
    }, path);
    await page.locator("#font-search").click();
    await page.locator("[name=query]").fill("Test");
    await page.locator(".font-entry [type=submit]").click();
    await page.getByText(labels.fontGetting).waitFor();
    await page.waitForFunction((state) => state.ready, reply);
    const dialog = page.locator("dialog.font-entry");
    await dialog.waitFor();
    identity.userId = "user_two";
    // Any active reader can observe the new identity and stop the others.
    await page.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange")),
    );
    await page.locator("#font-intake").waitFor({ state: "detached" });
    await reply.evaluate(async (state) => {
      state.release();
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => resolve()),
      );
    });
    await reply.dispose();
    expect(await dialog.count()).toBe(0);
    expect(await page.locator("main").textContent()).not.toContain(
      "Private result",
    );
  } finally {
    await page.close();
  }
});

it.each(["google-fonts", "github-releases"])(
  "cancels the previous %s page and uses page-relative selection indices",
  async (source) => {
    const github = source === "github-releases";
    const query = github ? "org/fonts" : "Name";
    const { page, origin } = await open({}, "en");
    try {
      const steps: unknown[] = [];
      let state: object = {};
      await page.route("**" + path + "**", (route) => {
        const req = route.request();
        if (req.method() === "DELETE") {
          steps.push("cancel");
          state = { state: "cancelled" };
        }
        if (req.method() === "POST") {
          steps.push(req.postDataJSON());
          state =
            steps.length === 1
              ? {
                  state: "choose",
                  total: 65,
                  candidates: Array.from({ length: 64 }, (_, i) => ({
                    name: "Name " + String(i),
                    ...(github && { release: i % 2 ? "v1" : "v2" }),
                  })),
                }
              : steps.length === 3
                ? { state: "choose", total: 65, candidates: [{ name: "Last" }] }
                : {
                    state: "failed",
                    error: "FONT_LIMIT",
                    limit: { count: 65, limit: 64, unit: "files" },
                  };
        }
        return route.fulfill({ json: { ...state, transferId } });
      });
      await page.goto(origin + "/app/fonts/?locale=en");
      await page.locator("#font-search").click();
      await page.locator("[name=source]").selectOption(source);
      await page.locator("[name=query]").fill(query);
      await page.locator(".font-entry [type=submit]").click();
      await page
        .locator("[data-transfer]")
        .getByText(
          labels.fontResults.replace("{count}", github ? "32" : "65"),
          { exact: true },
        )
        .waitFor();
      const options = page.locator("[data-options]");
      await options.getByText(labels.nextPage).click();
      await options
        .getByRole("button", { name: labels.fontAdd, exact: true })
        .click();
      await page
        .locator("[data-transfer]")
        .getByText(/65.*64/)
        .waitFor();
      expect(await page.locator("[data-target]").innerText()).toBe("Last");
      expect(steps).toEqual(
        [0, "cancel", 64, { index: 0 }].map((value) =>
          typeof value === "number"
            ? {
                scope: "private",
                request: { source, query, offset: value },
              }
            : value,
        ),
      );
    } finally {
      await page.close();
    }
  },
);

it("confirms the entire linked group and removes disable only after the verified read", async () => {
  const data = familyFixture("shared");
  const entry = data.items[0];
  if (!entry) throw new Error("Missing family");
  const linked = { ...entry, ...group };
  const { page, origin, errors } = await open(
    { [endpoint]: { ...data, items: [linked] } },
    "en",
  );
  try {
    const writes: string[] = [];
    await page.route("**" + fonts + "/" + shared.id + "/disable", (route) => {
      writes.push(route.request().method());
      linked.state = "disabled";
      return route.fulfill({ json: { id: shared.id, action: "disable" } });
    });
    await page.goto(origin + "/admin/fonts/?locale=en");
    const dialog = page.locator("dialog[open]");
    const trigger = page.locator("[data-disable]");
    for (const control of [page.locator("[data-remove]"), trigger]) {
      await page.locator(rowMenu).click();
      await control.click();
      await dialog.getByText("West, East", { exact: true }).waitFor();
      const disable = control === trigger;
      expect(await dialog.innerText()).toContain(
        disable ? labels.fontDisableNote : labels.permanent,
      );
      expect(await dialog.innerText()).not.toContain(
        disable ? labels.fontPins : labels.fontDisableNote,
      );
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      await page.locator(rowMenu + ":focus").waitFor();
    }
    expect(writes).toEqual([]);
    await page.locator(rowMenu).click();
    await trigger.click();
    linked.version = "v3";
    await triggerRefreshAndWaitForBody(page, endpoint, "visibilitychange");
    await dialog.locator("[type=submit]:disabled").waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    expect(writes).toEqual([]);
    await page.locator(rowMenu).click();
    await trigger.click();
    await dialog.locator("[type=submit]").click();
    await dialog.waitFor({ state: "hidden" });
    await trigger.waitFor({ state: "detached" });
    expect(await page.locator("[data-fonts]").innerText()).toContain(
      labels.disabled,
    );
    expect(await page.locator("[data-remove]").isEnabled()).toBe(true);
    expect(writes).toEqual(["POST"]);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

it("rechecks the committed group when cancellation loses the race and the list is behind", async () => {
  const data = familyFixture();
  const { page, origin } = await open({ [endpoint]: data }, "en");
  try {
    const writes: string[] = [];
    const id = "font_" + "e".repeat(32);
    await page.route("**" + path + "**", (route) => {
      const method = route.request().method();
      if (method !== "GET") writes.push(method);
      return route.fulfill({
        json: {
          transferId,
          ...(method === "DELETE"
            ? { state: "added", fontId: id }
            : { state: "registering" }),
        },
      });
    });
    await page.goto(origin + "/app/fonts/?locale=en");
    await page.locator("#font-search").click();
    await page.locator("[name=query]").fill("Sample");
    await page.locator(".font-entry [type=submit]").click();
    await page.getByText(labels.fontAdding, { exact: true }).waitFor();
    expect(await page.locator("[data-target]").innerText()).toBe("Sample");
    await page.locator("[data-cancel]").click();
    await page.getByText(labels.fontUncertain).waitFor();
    expect(await page.locator("#font-search").isDisabled()).toBe(true);
    expect(await page.getByText(labels.fontDone).count()).toBe(0);
    const entry = data.items[0];
    if (!entry) throw new Error("Missing family");
    entry.id = id;
    await page.locator("[data-recheck]").click();
    await page.getByText(labels.fontDone).waitFor();
    await page.locator('#font-list tr[data-id="' + id + '"]').waitFor();
    expect(writes).toEqual(["POST", "DELETE"]);
  } finally {
    await page.close();
  }
});

it("revokes a pending choice without posting a selection when a provider is removed", async () => {
  const data = familyFixture();
  const { page, origin } = await open({ [endpoint]: data }, "en");
  try {
    const writes: string[] = [];
    await page.route("**" + path + "**", (route) => {
      const method = route.request().method();
      if (method !== "GET") writes.push(method);
      return route.fulfill({
        json: {
          transferId,
          ...(method === "DELETE"
            ? { state: "cancelled" }
            : {
                state: "choose",
                candidates: [{ name: "Selected family" }],
                total: 1,
              }),
        },
      });
    });
    await page.goto(origin + "/app/fonts/?locale=en");
    await page.locator("#font-search").click();
    await page.locator("[name=query]").fill("Selected");
    await page.locator(".font-entry [type=submit]").click();
    const choice = page.locator("[data-options] button");
    await choice.waitFor();
    data.providers = [];
    await triggerRefreshAndWaitForBody(page, endpoint, "visibilitychange");
    await choice.waitFor({ state: "detached" });
    await page
      .locator("[data-transfer]")
      .getByText(labels.fontFetchDenied)
      .waitFor();
    await page.locator("[data-cancel]").click();
    await page.locator("[data-transfer]").getByText(labels.canceled).waitFor();
    expect(writes).toEqual(["POST", "DELETE"]);
  } finally {
    await page.close();
  }
});

it("keeps file intake and remaining quota visible when only downloads are off", async () => {
  const { page, origin } = await open(
    { [endpoint]: { ...familyFixture(), providers: [], local: true } },
    "ja",
  );
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(origin + "/app/fonts/?locale=ja");
    await page.locator("#font-upload").waitFor();
    expect(await page.locator("#font-search").isHidden()).toBe(true);
    expect(await page.locator("[data-unavailable]").count()).toBe(0);
    const remaining = page.locator("#font-usage > span").nth(1);
    await remaining.waitFor();
    expect(await remaining.innerText()).toContain("残り");
    expect(await remaining.evaluate(fitsLine)).toBe(true);
    await page.locator("#font-upload").click();
    await page
      .getByText(appCatalog("ja").selectFiles, { exact: true })
      .waitFor();
  } finally {
    await page.close();
  }
});

it.each(["ja", "en"] as const)(
  "groups shared faces and omits absent licence text in %s",
  async (locale) => {
    const m = appCatalog(locale);
    const faces = [
      { family: "West", style: "Regular", weight: 400, fsType: 4 },
      { family: "West", style: "Bold", weight: 700, fsType: 258 },
      { family: "East", style: "Light", weight: 300, fsType: 0 },
    ];
    const entry = { ...shared, faces };
    const { page, origin, errors } = await open(
      {
        [fonts]: { items: [entry], nextCursor: null },
        [fonts + "/" + entry.id]: {
          ...entry,
          createdAt: "2026-01-01T00:00:00Z",
          licenseText: "  ",
          sha256: "a".repeat(64),
          origin: "private-origin",
        },
      },
      locale,
    );
    try {
      await page.goto(origin + "/app/fonts/?locale=" + locale);
      const row = page.locator("#shared-list tr").first();
      const trigger = row.locator("[data-action=detail]");
      await trigger.waitFor();
      const expected =
        locale === "ja"
          ? ["West（2種類）", "East（1種類）"]
          : ["West (Styles: 2)", "East (Styles: 1)"];
      expect(await trigger.locator(":scope > span").allTextContents()).toEqual(
        expected,
      );
      const engines =
        locale === "ja" ? "XeLaTeX、LuaLaTeX" : "XeLaTeX, LuaLaTeX";
      expect(await row.innerText()).toContain(engines);
      await trigger.click();
      const dialog = page.locator("dialog.font-detail");
      await dialog.locator(".font-faces").waitFor();
      expect(await dialog.locator("h2,h3").allTextContents()).toEqual(expected);
      expect(
        await dialog.locator(".font-faces li > div").allTextContents(),
      ).toEqual([
        "Regular 400" + m.fontEmbedPreview,
        "Bold 700" + m.fontEmbedRestricted + m.fontEmbedWhole,
        "Light 300",
      ]);
      expect(await dialog.locator("dt").allTextContents()).toEqual([
        m.file,
        m.fontVersion,
        m.storageSize,
        m.fontDate,
        m.engine,
        m.fontLicense,
      ]);
      expect(await dialog.locator("dd").allTextContents()).toContain(engines);
      expect(await dialog.locator("dd").last().textContent()).toBe(
        entry.licenseName,
      );
      expect(await dialog.getByText(m.fontText, { exact: true }).count()).toBe(
        0,
      );
      expect(await dialog.locator("pre").count()).toBe(0);
      expect(await dialog.textContent()).not.toMatch(
        /font_[a-f0-9]{32}|[a-f0-9]{64}|private-origin|fsType/,
      );
      for (const width of [320, 390, 1280]) {
        await page.setViewportSize({ width, height: 844 });
        await checkTextReflow(dialog);
        await checkTextReflow(row);
        await checkSingleLine(dialog.locator("time"));
        if (locale === "ja") {
          const whole = dialog.getByText(m.fontEmbedWhole, { exact: true });
          await checkSingleLine(
            whole.getByText("フォントファイル", { exact: true }),
          );
          await checkSingleLine(
            whole.getByText("全体が必要です。", { exact: true }),
          );
        }
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  },
);

it("wraps linked family names with their counts and identifies shared faces", async () => {
  const data = familyFixture();
  const names = ["Harbor Sans", "Harbor Sans Mono"];
  const families = names.map((name) => ({ ...group.families[0], name }));
  const { page, origin } = await open(
    {
      [endpoint]: {
        ...data,
        items: [{ ...data.items[0], ...group, names, families }],
      },
      [fonts + "/" + own.id]: {
        ...own,
        faces: names.map((family, index) => ({
          family,
          fsType: index === 0 ? 258 : 4,
          style: "Regular",
          weight: 400,
        })),
        licenseText: "",
        createdAt: "2026-01-01T00:00:00Z",
      },
      [fonts + "/" + shared.id]: {
        ...shared,
        licenseText: "Example",
        createdAt: "2026-01-01T00:00:00Z",
      },
    },
    "ja",
  );
  try {
    await page.goto(origin + "/app/fonts/?locale=ja");
    const parts = page.locator("#font-list [data-action=detail] > span");
    await parts.nth(1).waitFor();
    expect(await parts.allTextContents()).toEqual([
      "Harbor Sans（1種類）",
      "Harbor Sans Mono（1種類）",
    ]);
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await page.evaluate(async () => {
        await document.fonts.ready;
      });
      const first = await parts.first().boundingBox();
      const second = await parts.nth(1).boundingBox();
      expect(second?.x).toBe(first?.x);
      expect(first?.x).toBe(
        (
          await page
            .getByRole("heading", { name: appCatalog("ja").fontMine })
            .boundingBox()
        )?.x,
      );
      expect(second?.y).toBeGreaterThan(first?.y ?? 0);
      for (const part of [parts.first(), parts.nth(1)])
        expect(await part.evaluate(fitsLine)).toBe(true);
    }
    await page.locator("#font-list [data-action=detail]").first().click();
    const dialog = page.locator("dialog.font-detail");
    await dialog.locator(".font-faces").waitFor();
    expect(await dialog.locator("h2,h3").allTextContents()).toEqual(
      await parts.allTextContents(),
    );
    expect(await dialog.locator("dd").last().textContent()).toBe(
      own.licenseName,
    );
    expect(
      await dialog
        .getByText(appCatalog("ja").fontText, { exact: true })
        .count(),
    ).toBe(0);
    expect(await dialog.locator("pre").count()).toBe(0);
    const whole = dialog.getByText(appCatalog("ja").fontEmbedWhole, {
      exact: true,
    });
    await whole.waitFor();
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      await checkTextReflow(dialog);
      await checkSingleLine(
        whole.getByText("フォントファイル", { exact: true }),
      );
      await checkSingleLine(
        whole.getByText("全体が必要です。", { exact: true }),
      );
      if (width === 1280) await checkSingleLine(whole);
    }
    await dialog
      .getByRole("button", { name: appCatalog("ja").fontClose })
      .click();
    await page.locator("#shared-list [data-action=detail]").first().click();
    await page
      .getByRole("heading", { name: "Shared（1種類）", exact: true })
      .waitFor();
    await page
      .locator(".font-faces")
      .getByText("Regular", { exact: true })
      .waitFor();
  } finally {
    await page.close();
  }
});

for (const locale of ["ja", "en"] as const)
  for (const width of [320, 390, 1280]) {
    it(`keeps search, selection and errors in the same dialog in ${locale} at ${width}px`, async () => {
      const { page, origin, errors } = await open({}, locale);
      const m = appCatalog(locale);
      try {
        await page.setViewportSize({ width, height: 844 });
        const writes: unknown[] = [];
        let state: object = {};
        await page.route("**" + path + "**", (route) => {
          const req = route.request();
          if (req.method() === "POST") {
            const body = req.postDataJSON() as { request?: { source: string } };
            writes.push(body);
            const source = body.request?.source;
            state = source
              ? {
                  state: "choose",
                  total: source === "github-releases" ? 3 : 2,
                  candidates:
                    source === "github-releases"
                      ? [
                          { name: "old.zip", release: "v1" },
                          { name: "latest.zip", release: "v2", latest: true },
                          { name: "second.zip", release: "v2" },
                        ]
                      : [
                          {
                            name: "Harbor",
                            variantCount: 4,
                            license: "OFL",
                            subsets: [
                              "latin",
                              "japanese",
                              "latin-ext",
                              "future-code",
                            ],
                          },
                          { name: "Other", subsets: ["latin"] },
                        ],
                }
              : { state: "failed", error: "FONT_FETCH_CONNECTION" };
          }
          return route.fulfill({ json: { transferId, ...state } });
        });
        await page.goto(origin + "/app/fonts/?locale=" + locale);
        const trigger = page.locator("#font-search");
        await trigger.waitFor();
        await page.locator("#font-list").waitFor();
        expect(await page.locator("#font-weekly-owners").count()).toBe(0);
        expect(await page.getByText(m.fontPersonalUpdates).count()).toBe(0);
        await page.evaluate(async () => {
          await document.fonts.ready;
        });
        const position = () =>
          page.locator("#font-intake > .actions").boundingBox();
        const before = await position();
        for (const source of [
          "github-releases",
          "fontsource",
          "google-fonts",
        ]) {
          const query = source === "github-releases" ? "org/fonts" : "Har";
          await trigger.click();
          const box = page.locator("dialog.font-entry[open]");
          await box.evaluate((node) => node.setAttribute("data-original", ""));
          await box
            .getByRole("button", { name: m.dialogCancel, exact: true })
            .waitFor();
          expect(
            await box
              .locator('[name=source] option[value="debian-main"]')
              .count(),
          ).toBe(0);
          await box.locator("[name=source]").selectOption(source);
          expect(await box.locator("input").count()).toBe(1);
          await box.locator("[name=query]").fill(query);
          await box
            .getByRole("button", { name: m.search, exact: true })
            .click();
          await box
            .getByText(m.fontResults.replace("{count}", "2"), { exact: true })
            .waitFor();
          expect(await position()).toEqual(before);
          expect(await box.locator("[data-cancel]").innerText()).toBe(
            m.dialogCancel,
          );
          if (source === "github-releases") {
            const releases = box.locator("[name=release]");
            expect(await releases.inputValue()).toBe("v2");
            await box.getByText("latest.zip").waitFor();
            await releases.selectOption("v1");
            await box.getByText("old.zip").waitFor();
            expect(await box.locator("[role=status]").innerText()).toBe(
              m.fontResults.replace("{count}", "1"),
            );
            await releases.selectOption("v2");
            expect(await box.locator("[role=status]").innerText()).toBe(
              m.fontResults.replace("{count}", "2"),
            );
          } else {
            await box
              .getByText(m.fontCount.replace("{count}", "4"), { exact: true })
              .waitFor();
            const meta = box.locator(".font-meta");
            await meta.getByText("SIL Open Font License 1.1").waitFor();
            await checkSingleLine(meta);
            if (source === "fontsource") {
              const select = box.locator("[name=subset]").first();
              const latin = locale === "ja" ? "ラテン文字" : "Latin";
              expect(await select.locator("option").allTextContents()).toEqual([
                latin,
                locale === "ja" ? "日本語" : "Japanese",
                m.fontExtendedSubset.replace("{script}", latin),
                "future-code",
              ]);
              await select.selectOption("japanese");
              await checkTextReflow(box);
            }
          }
          expect(
            await box.evaluate((node) => node.scrollWidth <= node.clientWidth),
          ).toBe(true);
          await box
            .getByRole("button", { name: m.fontAdd, exact: true })
            .first()
            .click();
          await box.getByText(m.fontFetchConnection).waitFor();
          if (source === "fontsource")
            expect(await box.locator("[data-target]").textContent()).toBe(
              locale === "ja" ? "Harbor (日本語)" : "Harbor (Japanese)",
            );
          expect(await box.getAttribute("data-original")).toBe("");
          expect(await position()).toEqual(before);
          await box
            .getByRole("button", { name: m.fontClose, exact: true })
            .click();
          await box.waitFor({ state: "detached" });
          expect(writes.splice(0)).toEqual([
            { scope: "private", request: { source, query, offset: 0 } },
            source === "fontsource"
              ? { index: 0, subset: "japanese" }
              : { index: source === "github-releases" ? 1 : 0 },
          ]);
        }
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    });
    it(`groups linked families and explains unavailable actions in ${locale} at ${width}px`, async () => {
      const data = familyFixture("shared");
      const names = ["Noto Sans CJK JP", "East", "West", "North", "South"];
      const item = {
        ...data.items[0],
        ...group,
        names,
        families: names.map((name) => ({ ...group.families[0], name })),
        faceCount: names.length,
        deleteBlocked: "in-use",
        automaticReason: "manual",
      };
      const { page, origin, errors } = await open(
        { [endpoint]: { ...data, items: [item] } },
        locale,
      );
      const m = appCatalog(locale);
      try {
        await page.setViewportSize({ width, height: 844 });
        await page.goto(origin + "/admin/fonts/?locale=" + locale);
        const menu = page.locator(rowMenu);
        await menu.waitFor();
        expect(await page.getByText(m.fontInUse).isVisible()).toBe(false);
        await menu.press("Enter");
        await page.locator(".row-options").getByText(m.fontInUse).waitFor();
        await checkTextReflow(page.locator("#font-shared .row-options > div"));
        await page.keyboard.press("Escape");
        await page.locator(rowMenu + ":focus").waitFor();
        expect(await page.locator("[data-remove]").isDisabled()).toBe(true);
        for (const selector of ["[data-fonts]", "[data-results]"]) {
          const table = page.locator(selector + " table");
          expect(await table.locator("thead tr").count()).toBe(1);
          expect(
            await table
              .locator("tbody tr:not(.font-failure,.font-manual)")
              .count(),
          ).toBe(1);
          if (selector === "[data-results]") {
            expect(await table.locator("th").allTextContents()).toEqual([
              m.name,
              m.fontAuto,
              m.result,
              m.fontCheckedAt,
            ]);
            expect(await table.locator(".font-auto").innerText()).toBe(
              m.fontNotApplicable,
            );
            const placeholders = table.locator(
              ".font-result-state,.font-checked",
            );
            expect(await placeholders.allTextContents()).toEqual(["—", "—"]);
            if (width <= 390) {
              expect(
                await placeholders.evaluateAll((nodes) =>
                  nodes.map((node) => getComputedStyle(node).display),
                ),
              ).toEqual(["none", "none"]);
              expect(await table.innerText()).not.toContain("—");
            } else {
              expect(
                await table.locator(".font-result-state:visible").innerText(),
              ).toBe("—");
              expect(
                await table.locator(".font-checked:visible").innerText(),
              ).toBe("—");
            }
            expect(await table.locator(".font-failure").count()).toBe(0);
            expect(await table.innerText()).not.toContain(m.fontManual);
            const cells = await table
              .locator("tbody tr:first-child td")
              .evaluateAll((nodes) =>
                nodes.map((node) => {
                  const rect = node.getBoundingClientRect();
                  return Math.round(rect.y + rect.height / 2);
                }),
              );
            if (width <= 390) {
              expect(cells[1]).toBeGreaterThan(cells[0] ?? 0);
              expect(cells.slice(2)).toEqual([0, 0]);
              expect(
                await table
                  .locator(".font-auto")
                  .evaluate(
                    (node) => getComputedStyle(node, "::before").content,
                  ),
              ).toContain(m.fontAuto);
            } else expect(new Set(cells).size).toBe(1);
          }
          const summary = table.locator("summary").first();
          const expected = m.fontGroup
            .replace("{name}", "Noto Sans CJK JP")
            .replace("{count}", "4");
          expect(await summary.innerText()).toBe(expected);
          expect(await summary.textContent()).toBe(expected);
          expect(await summary.getAttribute("aria-label")).toBe(expected);
          const more = summary.locator(".font-count");
          expect(await more.textContent()).toBe(
            locale === "ja" ? "ほか4" : "and 4 more",
          );
          await checkSingleLine(more);
          if (width === 390 && selector === "[data-results]")
            await checkSingleLine(summary);
          expect(
            await summary.evaluate((node) => {
              const name = node.querySelector("span")?.getClientRects();
              const last = name?.[name.length - 1];
              const count = node
                .querySelector(".font-count")
                ?.getBoundingClientRect();
              return (
                !!last &&
                !!count &&
                (count.top >= last.bottom || count.left > last.right)
              );
            }),
          ).toBe(true);
          const value = table.locator("td.named").first();
          const firstLineOffset = (node: Element) => {
            const r = document.createRange();
            r.selectNodeContents(node);
            return (
              r.getBoundingClientRect().top - node.getBoundingClientRect().top
            );
          };
          const before = await value.evaluate(firstLineOffset);
          await summary.click();
          if (selector === "[data-fonts]") {
            await table.getByText(/East/).first().waitFor();
            if (width <= 390)
              expect(
                await table.locator("tbody tr").evaluate((row) => {
                  const list = row.querySelector(".main details details");
                  return (
                    list &&
                    Array.from(row.querySelectorAll("td.named")).every(
                      (cell) =>
                        cell.getBoundingClientRect().bottom <=
                        list.getBoundingClientRect().top + 1,
                    )
                  );
                }),
              ).toBe(true);
          } else {
            expect(await table.getByText(/East/).count()).toBe(0);
            const reason = table.getByText(m.fontManual, { exact: true });
            await reason.waitFor();
            expect(await reason.locator("..").getAttribute("colspan")).toBe(
              "4",
            );
            await checkTextReflow(reason);
            if (width === 1280) await checkSingleLine(reason);
          }
          if (width === 1280) {
            const after = await value.evaluate(firstLineOffset);
            expect(after).toBe(before);
            expect(
              await table
                .locator("tbody td")
                .evaluateAll((nodes) =>
                  nodes.every(
                    (n) => getComputedStyle(n).verticalAlign === "top",
                  ),
                ),
            ).toBe(true);
          }
        }
        await page
          .locator("[data-results]")
          .getByText(m.fontManual, { exact: false })
          .waitFor();
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth),
        ).toBeLessThanOrEqual(width);
        await menu.press("Enter");
        await page.keyboard.press("Tab");
        await page.locator("[data-disable]:focus").waitFor();
        await page.keyboard.press("Enter");
        await page
          .getByRole("heading", { name: m.fontDisableQuestion, exact: true })
          .waitFor();
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    });
  }

it("protects an unfinished search and blocks deletion when a group becomes busy", async () => {
  const data = familyFixture();
  const { page, origin, errors } = await open({ [endpoint]: data }, "en");
  try {
    await page.goto(origin + "/app/fonts/?locale=en");
    await page.locator("#font-search").click();
    const box = page.locator(".font-entry");
    await box.locator("[name=query]").fill("Example");
    await page.keyboard.press("Escape");
    expect(await box.locator("[name=query]").inputValue()).toBe("Example");
    await page.getByRole("button", { name: "Keep editing" }).click();
    expect(await box.locator("[name=query]").inputValue()).toBe("Example");
    await box
      .getByRole("button", { name: labels.dialogCancel, exact: true })
      .click();
    await page.getByRole("button", { name: "Discard changes" }).click();
    await box.waitFor({ state: "detached" });
    const row = page.locator("#font-list tr").first();
    await row.locator("summary").click();
    await row.locator("[data-action=delete]").click();
    await page
      .getByRole("heading", { name: labels.fontDeleteQuestion })
      .waitFor();
    const entry = data.items[0];
    if (!entry) throw new Error("Missing font");
    Object.assign(entry, { deleteBlocked: "in-use" });
    await triggerRefreshAndWaitForBody(page, endpoint, "visibilitychange");
    await page.locator("dialog[open] [type=submit]:disabled").waitFor();
    await page.keyboard.press("Escape");
    await row.locator("summary:focus").waitFor();
    expect(await row.getByText(labels.fontInUse).isVisible()).toBe(false);
    await row.locator("summary").click();
    await row.locator(".menu").getByText(labels.fontInUse).waitFor();
    expect(await row.locator("[data-action=delete]").isDisabled()).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

it("explains a new deletion restriction without closing the private menu", async () => {
  const data = familyFixture();
  const entry = data.items[0];
  if (!entry) throw new Error("Missing font");
  const { page, origin, errors } = await open({ [endpoint]: data }, "ja");
  try {
    await page.setViewportSize({ width: 320, height: 780 });
    await page.goto(origin + "/app/fonts/?locale=ja");
    const row = page.locator("#font-list tr").first();
    const remove = row.locator("[data-action=delete]");
    await row.locator("summary").click();
    expect(await remove.isEnabled()).toBe(true);
    await remove.focus();
    Object.assign(entry, { deleteBlocked: "in-use" });
    await triggerRefreshAndWaitForBody(page, endpoint, "visibilitychange");
    await row
      .locator("details[open]")
      .getByText(appCatalog("ja").fontInUse)
      .waitFor();
    await row.locator("summary:focus").waitFor();
    expect(await remove.isDisabled()).toBe(true);
    await checkTextReflow(row.locator(".menu > div"));
    Reflect.deleteProperty(entry, "deleteBlocked");
    await triggerRefreshAndWaitForBody(page, endpoint, "visibilitychange");
    await row.locator("details[open] [data-action=delete]:enabled").waitFor();
    expect(await row.locator(".menu .reason").count()).toBe(0);
    await page.keyboard.press("Escape");
    await row.locator("summary:focus").waitFor();
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});
