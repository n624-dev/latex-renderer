import type { Browser, Locator, Page } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { openAdminPage, origin } from "../helpers/admin-page.js";
import { launchTestBrowser } from "../helpers/browser-engine.js";
import { adminCatalog } from "../../apps/admin-web/src/admin-messages.js";
import {
  displayLocales,
  type DisplayLocale,
} from "../../packages/shared/src/locale.js";
import {
  checkTextReflow,
  checkSingleLine,
  checkValueColumn,
} from "../helpers/browser-layout.js";

const text = adminCatalog("en");
const started = Date.parse("2026-12-24T01:00:00.000Z");
const at = (seconds: number) =>
  new Date(started + seconds * 1000).toISOString();

let browser: Browser | undefined;
beforeAll(async () => {
  browser = await launchTestBrowser();
});
afterAll(async () => {
  await browser?.close();
});

interface Step {
  id: string;
  status: string;
  startedAt?: string;
  finishedAt?: string;
  receivedBytes?: number;
  totalBytes?: number;
}
interface Operation {
  id: string;
  type?: string;
  status: string;
  startedAt?: string;
  finishedAt?: string | null;
  error?: string | null;
  log?: string;
  outcome?: { application?: string; updater?: string; complete?: boolean };
  progress?: unknown;
}

const kinds = {
  application: {
    page: "updates",
    api: "/admin/api/v1/updates",
    target: "#update-operation",
    apply: "#update-apply",
    log: text.detailedLog,
    current: "Current version: v1.8.0",
    ids: [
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
    ],
    state: {
      installed: { version: "1.8.0" },
      previousReleaseId: "prior-release",
      previousRollbackCompatible: true,
    },
    noRollback: { previousRollbackCompatible: false },
  },
  tex: {
    page: "tex-environment",
    api: "/admin/api/v1/tex-environment",
    target: "#tex-operation",
    apply: "#tex-apply",
    log: text.detailedLog,
    current: "Current environment: 2026-11-01",
    ids: ["check", "pull", "build", "verify", "switch", "health"],
    state: {
      desired: {},
      current: { snapshotDate: "2026-11-01" },
      previous: { snapshotDate: "2026-10-01" },
    },
    noRollback: { previous: null },
  },
} as const;
type Kind = keyof typeof kinds;

/** Steps of an operation which has reached `current`, ten seconds for each. */
function steps(kind: Kind, current: string, status = "running"): Step[] {
  const ids: readonly string[] = kinds[kind].ids;
  const reached = ids.indexOf(current);
  return ids.map((id, index) => {
    if (index < reached)
      return {
        id,
        status: "succeeded",
        startedAt: at(index * 10),
        finishedAt: at(index * 10 + 10),
      };
    if (index > reached)
      return { id, status: status === "running" ? "planned" : "not-run" };
    return {
      id,
      status,
      startedAt: at(index * 10),
      ...(status === "running" ? {} : { finishedAt: at(index * 10 + 5) }),
    };
  });
}
function running(
  kind: Kind,
  current: string,
  extra: Partial<Operation> = {},
): Operation {
  const list = steps(kind, current);
  return {
    id: "op-1",
    type: "apply",
    status: "running",
    startedAt: at(0),
    log: "Working",
    progress: {
      steps: list,
      fromVersion: "1.8.0",
      toVersion: "1.9.0",
      observedAt: at(list.findIndex((step) => step.id === current) * 10 + 4),
    },
    ...extra,
  };
}

async function open(
  kind: Kind,
  server: {
    operation: Operation | null;
    state?: object;
    unavailable?: boolean;
  },
  locale: DisplayLocale = "en",
) {
  const { api, page: name, target, state } = kinds[kind];
  const writes: string[] = [];
  const page = await openAdminPage(browser, locale, (route, path) => {
    if (route.request().method() === "POST") writes.push(path);
    if (path === `${api}/state`) {
      const { operation } = server;
      const active = operation?.status === "running";
      return route.fulfill({
        json: {
          ...state,
          activeOperationId: active ? operation.id : null,
          lastOperationId: operation?.id ?? null,
          ...server.state,
        },
      });
    }
    if (path === `${api}/images`) return route.fulfill({ json: {} });
    if (path === `${api}/languages`)
      return route.fulfill({ json: { items: [] } });
    if (path.startsWith(`${api}/operations/`)) {
      if (server.unavailable) return route.fulfill({ status: 502, body: "" });
      return route.fulfill({ json: server.operation });
    }
  });
  await page.goto(`${origin}/admin/${name}/?locale=${locale}`);
  return { page, writes, card: page.locator(`${target} article`) };
}
const step = (page: Page, id: string) => page.locator(`li[data-step="${id}"]`);
const cells = (page: Page, id: string) =>
  step(page, id).locator(".step-state,.step-time,.step-size").allTextContents();

async function checkStepColumns(card: Locator) {
  const edges = await card.getByRole("listitem").evaluateAll((items) =>
    [".step-label", ".step-state", ".step-time"].map((selector) => [
      ...new Set(
        items.map((item) => {
          const cell = item.querySelector(selector);
          if (!cell) throw new Error("Missing " + selector);
          if (cell.scrollWidth > cell.clientWidth + 1)
            throw new Error(`${selector} overflows at ${innerWidth}px`);
          const { left, right } = cell.getBoundingClientRect();
          return `${Math.round(left)}-${Math.round(right)}`;
        }),
      ),
    ]),
  );
  for (const column of edges) expect(column).toHaveLength(1);
}

it("shows the rollback version while retaining the exact release in details", async () => {
  const release = "v1.7.3-rc.2-0123456789ab";
  const { page } = await open("application", {
    operation: null,
    state: { previousReleaseId: release },
  });
  try {
    const versions = page.locator("#update-versions");
    expect(await versions.innerText()).toContain("v1.7.3-rc.2");
    expect(await versions.innerText()).not.toContain(release);
    await page.setViewportSize({ width: 390, height: 850 });
    const section = versions.locator("section").first();
    expect(await section.locator(":scope > dl code").count()).toBe(0);
    await section.locator("#update-version-details summary").press("Enter");
    expect(await page.locator("#update-version-details").innerText()).toContain(
      release,
    );
  } finally {
    await page.close();
  }
});

it.each(displayLocales)(
  "aligns skipped steps and elapsed times in %s",
  async (locale) => {
    for (const kind of ["tex", "application"] as const) {
      const id = "op-" + "a".repeat(96);
      const list = steps(kind, "health").map((item, index) =>
        index > 0 && index < 4 ? { id: item.id, status: "skipped" } : item,
      );
      const { page, card } = await open(
        kind,
        {
          operation: running(kind, "health", {
            id,
            progress: { steps: list, observedAt: at(90) },
          }),
        },
        locale,
      );
      try {
        await card.locator("[data-status=skipped]").first().waitFor();
        expect(await page.locator("html").getAttribute("lang")).toBe(locale);
        const labels = adminCatalog(locale);
        const status = card.getByRole("status");
        expect(await status.getByRole("heading").innerText()).toBe(
          labels.progressCheckingOperation,
        );
        expect(
          await step(page, "health").locator(".step-label").innerText(),
        ).toBe(labels.stepHealth);
        expect(await status.locator("strong").isHidden()).toBe(true);
        for (const width of [1920, 2560]) {
          await page.setViewportSize({ width, height: 1080 });
          await checkStepColumns(card);
          await checkValueColumn(card.locator(".step-label"));
          await checkValueColumn(card.locator(".step-state"));
        }
        if (kind === "tex" && (locale === "ja" || locale === "en")) {
          for (const width of [320, 390, 1280]) {
            await page.setViewportSize({ width, height: 900 });
            await checkStepColumns(card);
            await checkTextReflow(card.locator("ol"));
            if (locale === "en") {
              const lines = await card
                .locator(".step-label")
                .evaluateAll((nodes) =>
                  nodes.flatMap((node) => {
                    const text = node.firstChild;
                    if (!(text instanceof Text))
                      throw new Error("Missing step label");
                    return Array.from(
                      text.data.matchAll(/environment/gu),
                      (match) => {
                        const range = document.createRange();
                        range.setStart(text, match.index);
                        range.setEnd(text, match.index + match[0].length);
                        return range.getClientRects().length;
                      },
                    );
                  }),
                );
              expect(lines).toEqual([1, 1, 1, 1]);
            }
          }
        }
        await card
          .locator(".step-label")
          .first()
          .evaluate((label) => label.append("X".repeat(160)));
        for (const width of [1101, 721, 390, 320]) {
          await page.setViewportSize({ width, height: 900 });
          await checkTextReflow(card.locator("ol"));
          await checkStepColumns(card);
          // Measure the identifier while the disclosure actually shows it.
          const summary = card.locator("details > summary");
          const logId = card.locator("details .mono");
          expect(
            await logId.evaluate((node) => node.getClientRects().length),
          ).toBe(0);
          await summary.press("Enter");
          const identifier = card.locator("details[open] .mono");
          await identifier.waitFor();
          expect(await identifier.innerText()).toContain(id);
          await checkTextReflow(card);
          await summary.press("Enter");
          await identifier.waitFor({ state: "hidden" });
          expect(
            await logId.evaluate((node) => node.getClientRects().length),
          ).toBe(0);
          await checkTextReflow(card);
          expect(
            await card
              .locator(".step-label")
              .first()
              .evaluate(
                (label) =>
                  label.clientWidth >= 48 &&
                  label.scrollWidth <= label.clientWidth + 1,
              ),
          ).toBe(true);
        }
      } finally {
        await page.close();
      }
    }
  },
);

it.each(["application", "tex"] as const)(
  "keeps %s progress visible without owner actions for administrators",
  async (kind) => {
    const { page, writes, card } = await open(kind, {
      operation: running(kind, "verify"),
    });
    try {
      await card.waitFor();
      await page.route("**/admin/api/v1/me", (route) =>
        route.fulfill({
          json: { role: "admin", userId: "user_admin", displayLocale: "en" },
        }),
      );
      await page.reload();
      await card.waitFor();
      await page
        .locator("#content > .meta")
        .filter({ hasText: text.ownerChanges })
        .waitFor();
      expect(await page.locator("#content > .meta").innerText()).toBe(
        text.ownerChanges,
      );
      expect(
        await page.locator("[data-update-action], [data-tex-action]").count(),
      ).toBe(0);
      expect(
        await page
          .locator(
            "#update-check, #update-apply, #update-rollback, #tex-apply, #tex-rollback, #content button[type=submit]",
          )
          .count(),
      ).toBe(0);
      expect(
        await page.locator("[data-owner-only]:not([hidden])").count(),
      ).toBe(0);
      expect(writes).toEqual([]);
    } finally {
      await page.close();
    }
  },
);
it.each(["application", "tex"] as const)(
  "shows the steps of a running %s operation and keeps them across a disconnection and a reload",
  async (kind) => {
    const server: Parameters<typeof open>[1] = {
      operation: running(kind, "verify"),
    };
    const { page, writes, card } = await open(kind, server);
    try {
      const status = card.getByRole("status");
      const current = status.getByRole("heading", { level: 2 });
      await card.waitFor();
      const { ids } = kinds[kind];
      const position = (ids as readonly string[]).indexOf("verify");
      const elapsed = `Elapsed time: 0:${position * 10 + 4}`;
      const label = await step(page, "verify")
        .locator(".step-label")
        .textContent();
      expect(
        await card
          .locator("details")
          .evaluate((node: HTMLDetailsElement) => node.open),
      ).toBe(false);
      expect(await card.getByRole("listitem").count()).toBe(ids.length);
      expect(await current.textContent()).toBe(
        text.progressRunningStep.replace("{step}", label ?? ""),
      );
      expect(await status.locator("strong").isHidden()).toBe(true);
      expect(await status.locator("strong").textContent()).toBe(
        text.processing,
      );
      await card
        .getByText(
          kind === "tex"
            ? "Version: 1.8.0 → 1.9.0"
            : "Version: v1.8.0 → v1.9.0",
          { exact: true },
        )
        .waitFor();
      await card.getByText(elapsed, { exact: true }).waitFor();
      await card.getByText(text.progressContinues, { exact: true }).waitFor();
      expect(await cells(page, "check")).toEqual(["Done", "0:10", ""]);
      expect(await cells(page, "verify")).toEqual(["Processing", "0:04", ""]);
      expect(await step(page, "verify").getAttribute("aria-current")).toBe(
        "step",
      );
      expect(await cells(page, "switch")).toEqual(["Planned", "", ""]);
      expect(
        await card.locator(".step-icon:not([aria-hidden=true])").count(),
      ).toBe(0);

      server.unavailable = true;
      await status
        .getByText(text.reconnectingToAdminApi, { exact: true })
        .waitFor();
      expect(await current.textContent()).toBe(
        text.progressRunningStep.replace("{step}", label ?? ""),
      );
      expect(await cells(page, "check")).toEqual(["Done", "0:10", ""]);
      expect(await card.getByText(elapsed, { exact: true }).count()).toBe(1);

      server.unavailable = false;
      server.operation = running(kind, "switch");
      await step(page, "switch")
        .and(page.locator('[data-status="running"]'))
        .waitFor();
      expect(await status.locator("strong").isHidden()).toBe(true);
      expect(await status.locator("strong").textContent()).toBe(
        text.processing,
      );

      await page.reload();
      await step(page, "switch")
        .and(page.locator('[data-status="running"]'))
        .waitFor();
      expect(await cells(page, "check")).toEqual(["Done", "0:10", ""]);
      expect(writes).toEqual([]);
      expect(await page.locator("#success").textContent()).toBe("");
    } finally {
      await page.close();
    }
  },
);

it.each(["ja", "en"] as const)(
  "keeps the ten upcoming steps compact and disclosure text aligned in %s",
  async (locale) => {
    const { page, card } = await open(
      "application",
      { operation: running("application", "download") },
      locale,
    );
    try {
      const labels = adminCatalog(locale);
      const planned = card.locator('li[data-status="planned"]');
      await planned.first().waitFor();
      expect(await planned.locator(".step-state").allTextContents()).toEqual(
        Array<string>(10).fill(labels.progressPlanned),
      );
      if (locale === "en")
        expect(await card.getByRole("heading").innerText()).toBe("Downloading");
      const summary = card.locator("details summary");
      await summary.evaluate((node) => {
        node.textContent = (node.textContent + " ").repeat(8);
      });
      for (const width of [320, 390, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        await checkTextReflow(card);
        await checkStepColumns(card);
        if (locale === "ja")
          await checkSingleLine(
            step(page, "updater-wait").locator(".step-label"),
          );
        expect(
          await planned.evaluateAll(
            (items, phone) =>
              items.every((item) => {
                const state = item.querySelector(".step-state");
                const label = item.querySelector(".step-label");
                const icon = item.querySelector(".step-icon");
                if (!state || !label || !icon || !icon.clientWidth)
                  return false;
                return phone
                  ? state.clientHeight === 0 &&
                      item.clientHeight <= label.clientHeight + 1
                  : state.clientHeight > 0;
              }),
            width < 480,
          ),
        ).toBe(true);
        if (width < 480) {
          const edges = await summary.evaluate((node) => {
            const range = document.createRange();
            range.selectNodeContents(node);
            return Array.from(range.getClientRects(), (rect) =>
              Math.round(rect.left),
            );
          });
          expect(edges.length).toBeGreaterThan(1);
          expect(new Set(edges).size).toBe(1);
        }
      }
    } finally {
      await page.close();
    }
  },
);

it("announces step changes only, and shows transferred bytes without guessing a total", async () => {
  const download = (
    receivedBytes: number,
    observed: number,
    totalBytes?: number,
  ) => {
    const operation = running("application", "download");
    const progress = operation.progress as {
      steps: Step[];
      observedAt: string;
    };
    progress.observedAt = at(observed);
    Object.assign(progress.steps[1] ?? {}, {
      receivedBytes,
      ...(totalBytes ? { totalBytes } : {}),
    });
    return operation;
  };
  const server = { operation: download(10 * 1048576, 14) };
  const { page, card } = await open("application", server);
  try {
    await expect
      .poll(() => cells(page, "download"))
      .toEqual(["Processing", "0:04", "10 MiB"]);
    expect(await card.locator("progress").count()).toBe(0);
    await card.getByRole("status").evaluate((node) => {
      new MutationObserver((records) => {
        document.body.dataset.announcements = String(
          Number(document.body.dataset.announcements ?? 0) + records.length,
        );
      }).observe(node, { childList: true, characterData: true, subtree: true });
    });
    expect(
      await page
        .locator("[aria-live] #update-operation, #update-operation [aria-live]")
        .count(),
    ).toBe(0);
    server.operation = download(20 * 1048576, 20, 80 * 1048576);
    await expect
      .poll(() => cells(page, "download"))
      .toEqual(["Processing", "0:10", "20 MiB / 80 MiB (25%)"]);
    for (const width of [320, 390, 1280, 1920, 2560]) {
      await page.setViewportSize({ width, height: 900 });
      if (width >= 1920) {
        await checkValueColumn(card.locator(".step-label"));
        await checkValueColumn(card.locator(".step-state"));
      }
      await checkStepColumns(card);
      const offset = await card.locator("progress").evaluate((bar) => {
        const style = getComputedStyle(bar);
        if (
          style.appearance !== "none" ||
          style.borderTopWidth !== "0px" ||
          style.height !== "8px" ||
          style.borderTopLeftRadius !== "4px"
        )
          throw new Error("Expected the shared progress bar");
        const label = bar.parentElement?.querySelector(".step-label");
        if (!label) throw new Error("Missing progress label");
        const range = document.createRange();
        range.selectNodeContents(label);
        return (
          bar.getBoundingClientRect().left - range.getBoundingClientRect().left
        );
      });
      expect(Math.abs(offset)).toBeLessThan(1);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - innerWidth,
        ),
      ).toBeLessThanOrEqual(0);
    }
    expect(
      await card
        .getByRole("progressbar")
        .evaluate((el: HTMLProgressElement) => el.position),
    ).toBe(0.25);
    await card.getByText("Elapsed time: 0:20", { exact: true }).waitFor();
    const announcements = () =>
      page.evaluate(() => document.body.dataset.announcements);
    expect(await announcements()).toBeUndefined();
    server.operation = running("application", "verify");
    await card
      .getByRole("heading", { name: text.stepVerifySignature })
      .waitFor();
    expect(await announcements()).toBeDefined();
  } finally {
    await page.close();
  }
});

it("does not report success before the Updater switch and check are confirmed", async () => {
  const waiting = (current: string): Operation => ({
    ...running("application", current),
    status: "succeeded",
    finishedAt: at(90),
    outcome: {
      application: "succeeded",
      updater: "activating",
      complete: false,
    },
  });
  const server = { operation: waiting("updater-wait") };
  const { page, card } = await open("application", server);
  try {
    await card.getByRole("heading", { name: text.stepUpdaterWait }).waitFor();
    await card
      .getByText(text.applicationUpdatedWaitingForUpdaterTo, { exact: true })
      .waitFor();
    await card.getByText("Elapsed time: 1:30", { exact: true }).waitFor();
    server.operation = waiting("updater-check");
    await card.getByRole("heading", { name: text.stepUpdaterCheck }).waitFor();
    expect(await card.getByRole("status").locator("strong").innerText()).toBe(
      text.applicationUpdatedWaitingForUpdaterTo,
    );
    expect(await card.getByRole("status").locator("strong").isVisible()).toBe(
      true,
    );
    expect(await page.locator("#success").textContent()).toBe("");
    const done = waiting("updater-check");
    for (const item of (done.progress as { steps: Step[] }).steps)
      item.status = "succeeded";
    Object.assign((done.progress as { steps: Step[] }).steps[4] ?? {}, {
      status: "skipped",
    });
    server.operation = {
      ...done,
      outcome: {
        application: "succeeded",
        updater: "succeeded",
        complete: true,
      },
    };
    await card.getByText(text.completedSuccessfully, { exact: true }).waitFor();
    await page
      .locator("#success")
      .filter({ hasText: text.confirmedThatTheApplicationAndUpdater })
      .waitFor();
    expect(await card.getByRole("heading").count()).toBe(0);
    expect(await step(page, "backup").innerText()).toMatch(
      /Skipped \(not needed\)/,
    );
    expect(await card.locator(".notice").isVisible()).toBe(false);
    expect(await card.getByText(text.progressContinues).isVisible()).toBe(
      false,
    );
  } finally {
    await page.close();
  }
});

const rollback = text.progressRollbackAvailable.replace(
  "{action}",
  text.rollBackToPrevious,
);
const failures: Array<{
  name: string;
  at: string;
  status: string;
  heading: "failed" | "last";
  lines: string[];
  offer: boolean;
  change?: (steps: Step[]) => Step[];
}> = [
  {
    name: "a failure before the switch",
    at: "verify",
    status: "failed",
    heading: "failed",
    lines: [text.progressUnchanged],
    offer: false,
  },
  {
    name: "a failure after the switch",
    at: "health",
    status: "failed",
    heading: "failed",
    lines: [text.progressCauseHealth, text.progressCheckRequired],
    offer: true,
  },
  {
    name: "a restored failure",
    at: "health",
    status: "failed",
    heading: "failed",
    lines: [text.progressCauseHealth, text.progressRestored],
    offer: false,
    change: (list) => [
      ...list,
      {
        id: "restore",
        status: "succeeded",
        startedAt: at(100),
        finishedAt: at(120),
      },
    ],
  },
  {
    name: "an interruption",
    at: "switch",
    status: "interrupted",
    heading: "last",
    lines: [text.progressCauseInterrupted, text.progressCheckRequired],
    offer: true,
  },
  {
    name: "an unconfirmed step",
    at: "switch",
    status: "unconfirmed",
    heading: "last",
    lines: [text.progressCheckRequired],
    offer: true,
  },
];
it.each(
  (["application", "tex"] as const).flatMap((kind) =>
    failures.map((failure) => ({ kind, ...failure })),
  ),
)(
  "explains $name of the $kind operation",
  async ({ kind, at: id, status, heading, lines, offer, change }) => {
    const list = steps(kind, id, status);
    const server: Parameters<typeof open>[1] = {
      operation: {
        id: "op-1",
        type: "apply",
        status: "failed",
        startedAt: at(0),
        finishedAt: at(125),
        error: "Internal error text",
        log: "Failure log",
        outcome: {
          application: status === "interrupted" ? "interrupted" : "failed",
        },
        progress: { steps: change?.(list) ?? list },
      },
    };
    const { page, card } = await open(kind, server);
    try {
      await card.waitFor();
      const label =
        (await step(page, id).locator(".step-label").textContent()) ?? "";
      expect(await card.getByRole("heading").textContent()).toBe(
        text[
          heading === "failed" ? "progressFailedStep" : "progressLastStep"
        ].replace("{step}", label),
      );
      const [cause = "", ...rest] = lines;
      const expected = [
        ...(rest.length ? [cause] : []),
        kinds[kind].current,
        ...(rest.length ? rest : [cause]),
      ];
      expect(await card.locator(".notice p").allTextContents()).toEqual([
        ...expected,
        ...(offer ? [rollback] : []),
      ]);
      await card.getByText("Elapsed time: 2:05", { exact: true }).waitFor();
      // The text of the error stays in the details, below the guidance.
      expect(
        await card.locator("details[open] .operation-error").isVisible(),
      ).toBe(true);
      expect(await card.locator(".operation-error").innerText()).toBe(
        "Internal error text",
      );
      expect(await card.locator("details .mono").textContent()).toBe(
        "Operation ID op-1",
      );

      server.state = kinds[kind].noRollback;
      await page.reload();
      await card.waitFor();
      expect(await card.locator(".notice p").allTextContents()).toEqual(
        expected,
      );
    } finally {
      await page.close();
    }
  },
);

it.each(["application", "tex"] as const)(
  "still shows the state and the log of an %s operation without known steps",
  async (kind) => {
    const server: Parameters<typeof open>[1] = {
      operation: { id: "op-1", status: "running", log: "Old log" },
    };
    const { page, card } = await open(kind, server);
    try {
      await card.getByText(text.processing, { exact: true }).waitFor();
      expect(await card.locator("ol").isVisible()).toBe(false);
      expect(await card.getByText(text.progressElapsed).count()).toBe(0);
      for (const progress of [
        null,
        "text",
        { steps: "text" },
        { steps: [null, { id: 3 }] },
      ]) {
        server.operation = {
          id: "op-1",
          status: "running",
          log: JSON.stringify(progress),
          progress,
        };
        await card
          .locator("pre")
          .filter({ hasText: JSON.stringify(progress) })
          .waitFor({ state: "attached" });
        expect(await card.locator("ol").isVisible()).toBe(false);
      }
      server.operation = {
        id: "op-1",
        status: "running",
        log: "New log",
        progress: {
          steps: [
            { id: "updop_private_identifier", status: "running" },
            { id: "a".repeat(64), status: "failed" },
            { id: "constructor", status: "succeeded" },
            { id: "new-step", status: "new-state" },
            { id: "later", status: "running", startedAt: "text" },
          ],
        },
      };
      await card.getByRole("heading", { name: "Other step (later)" }).waitFor();
      expect(
        await card
          .getByRole("listitem")
          .evaluateAll((items) =>
            items.map((item) =>
              [
                item.querySelector(".step-label")?.textContent,
                item.querySelector(".step-state")?.textContent,
              ].join(" "),
            ),
          ),
      ).toEqual([
        "Other step (constructor) Done",
        "Other step (new-step) Unknown",
        "Other step (later) Processing",
      ]);
    } finally {
      await page.close();
    }
  },
);

it.each(["application", "tex"] as const)(
  "keeps focus, open details and the log position when the %s operation ends, and drops them for another one",
  async (kind) => {
    const log = "line\n".repeat(200);
    const server: Parameters<typeof open>[1] = {
      operation: running(kind, "verify", { log }),
    };
    const { page, card } = await open(kind, server);
    try {
      const details = card.locator("details");
      const pre = card.locator("pre");
      const isOpen = () =>
        details.evaluate((node: HTMLDetailsElement) => node.open);
      const focused = () =>
        card
          .locator("summary")
          .evaluate((node) => document.activeElement === node);
      await card.locator("summary").focus();
      await page.keyboard.press("Enter");
      expect(await isOpen()).toBe(true);
      await page.keyboard.press("Tab");
      expect(
        await card
          .getByRole("button")
          .evaluate((node) => document.activeElement === node),
      ).toBe(true);
      await page.keyboard.press("Tab");
      expect(
        await card
          .getByRole("region", { name: text.detailedLog })
          .evaluate((node) => document.activeElement === node),
      ).toBe(true);
      await pre.evaluate((node) => {
        node.scrollTop = 150;
      });
      await page.waitForFunction(
        () => document.querySelector("article pre")?.scrollTop === 150,
      );
      await card.locator("summary").focus();

      const failed = steps(kind, "verify", "failed");
      server.operation = running(kind, "verify", {
        status: "failed",
        finishedAt: at(60),
        log: log + "failed",
        progress: { steps: failed },
      });
      // A fresh state read confirms the running version after the operation ends.
      await card.getByText(kinds[kind].current, { exact: true }).waitFor();
      expect(await isOpen()).toBe(true);
      expect(await focused()).toBe(true);
      expect(await pre.evaluate((node) => node.scrollTop)).toBe(150);

      server.operation = {
        ...running(kind, "check"),
        id: "op-2",
        log: "Second log",
      };
      const apply = page.locator(kinds[kind].apply);
      await apply.waitFor();
      await apply.focus();
      await page.evaluate(() =>
        document.dispatchEvent(new Event("visibilitychange")),
      );
      await page.locator('article[data-operation-id="op-2"]').waitFor();
      expect(await card.count()).toBe(1);
      expect(await isOpen()).toBe(false);
      expect(await pre.textContent()).toBe("Second log");
      expect(await cells(page, "verify")).toEqual(["Planned", "", ""]);
      expect(await card.locator(".notice").isVisible()).toBe(false);
    } finally {
      await page.close();
    }
  },
);

it("copies the state, operation ID, error and log", async () => {
  const { page, card } = await open("tex", {
    operation: {
      id: "op-1",
      type: "rollback",
      status: "failed",
      error: "Internal error text",
      log: "Failure log",
    },
  });
  try {
    await page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", {
        value: {
          writeText: (value: string) => {
            document.body.dataset.copied = value;
            return Promise.resolve();
          },
        },
      });
    });
    await card.getByRole("button", { name: text.copyAllFields }).click();
    expect(await page.evaluate(() => document.body.dataset.copied)).toBe(
      "Failed\n\nOperation ID op-1\n\nInternal error text\n\nFailure log",
    );
    expect(await card.locator(".notice p").allTextContents()).toEqual([
      kinds.tex.current,
      text.progressCheckRequired,
    ]);
  } finally {
    await page.close();
  }
});
