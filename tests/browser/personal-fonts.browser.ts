import { appCatalog } from "../../apps/admin-web/src/app-messages.js";
import { styles } from "../../apps/admin-web/src/assets/styles.js";
import { personalFontMessages } from "../../packages/client-core/src/personal-font-messages.js";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { launchTestBrowser, newTestPage } from "../helpers/browser-engine.js";
import { privatePlan } from "../fixtures/personal-fonts.js";
import { fontCheckFixture } from "../fixtures/fonts.js";
import type { PersonalFontClient } from "../../packages/client-core/src/personal-fonts.js";

it.each(["en", "de"] as const)(
  "reviews the current diagnosis, invalidates old controls and only reports an explicit committed lookup in %s",
  review,
);

async function review(locale: "en" | "de") {
  const messages = appCatalog(locale);
  const m = personalFontMessages[locale];
  if (locale === "en")
    expect(m).toMatchObject({
      preview: "Review personal fonts",
      confirm: "Confirm private registration",
      result: "Check registration",
    });
  const bundle = await build({
    stdin: {
      contents: `
 export {setAppMessages} from "./apps/admin-web/src/browser/app/messages.ts";
 export {fontCheck} from "./apps/admin-web/src/browser/app/font-check.ts";
 export {personalFontPanel} from "./apps/admin-web/src/browser/app/personal-fonts.ts";
 export {establishSession} from "./apps/admin-web/src/browser/app/api.ts";
 `,
      resolveDir: process.cwd(),
    },
    bundle: true,
    format: "iife",
    globalName: "offlineFonts",
    write: false,
  });
  const script = bundle.outputFiles[0];
  if (!script) throw new Error("Missing script");
  const browser = await launchTestBrowser();
  try {
    const page = await newTestPage(browser, {
      viewport: { width: 320, height: 844 },
    });
    await page.setContent(
      `<!doctype html><html lang="${locale}"><body><main class="page"><select><option>lualatex</option></select><details><input type="checkbox"></details><dialog open></dialog></main></body></html>`,
    );
    await page.addStyleTag({ content: styles });
    await page.addScriptTag({ content: script.text });
    const state = await page.evaluate(
      async ({ report, plan, m, messages }) => {
        const {
          fontCheck,
          personalFontPanel,
          establishSession,
          setAppMessages,
        } = (
          window as unknown as {
            offlineFonts: typeof import("../../apps/admin-web/src/browser/app/messages.js") &
              typeof import("../../apps/admin-web/src/browser/app/font-check.js") &
              typeof import("../../apps/admin-web/src/browser/app/personal-fonts.js") &
              typeof import("../../apps/admin-web/src/browser/app/api.js");
          }
        ).offlineFonts;
        setAppMessages(messages);
        const calls: string[] = [];
        const checkInputs: unknown[] = [];
        const previews: unknown[] = [];
        const fetcher = (path: RequestInfo | URL, init?: RequestInit) => {
          if (path === "/auth/session")
            return Promise.resolve(Response.json({ csrfToken: "secret" }));
          if (path === "/app/api/v1/me")
            return Promise.resolve(Response.json({}));
          if (path !== "/app/api/v1/fonts/check")
            throw new Error("Unexpected request");
          if (typeof init?.body !== "string") throw new Error();
          checkInputs.push(JSON.parse(init.body) as unknown);
          return Promise.resolve(Response.json(report));
        };
        await establishSession(fetcher);
        let current = plan;
        const client: PersonalFontClient = {
          preview(input) {
            calls.push("preview");
            previews.push(input);
            current = structuredClone(plan);
            return Promise.resolve(current);
          },
          cancel(reference) {
            calls.push(reference === current.reference ? "cancel" : "wrong");
            return Promise.resolve({
              status: "cancellation_requested" as const,
            });
          },
          confirm(view) {
            calls.push(view === current ? "confirm" : "wrong");
            return Promise.reject(new Error("secret"));
          },
          result(view) {
            calls.push(view === current ? "result" : "wrong");
            return Promise.resolve("committed" as const);
          },
        };
        const mount = personalFontPanel(client);
        function required<T>(value: T | null): T {
          if (value === null) throw new Error("Missing control");
          return value;
        }
        const picker = required(document.querySelector("details"));
        const choice = required(picker.querySelector("input"));
        const target = {
          sourceId: "source_" + "1".repeat(32),
          paths: ["main.tex", "next.tex"],
          render: {
            engine: required(document.querySelector("select")),
            picker,
            options: null,
            fonts: {
              restrictToShared(value: boolean) {
                if (value)
                  throw new Error("Personal font selection was restricted");
              },
              selection: () =>
                choice.checked ? { fontIds: ["font_" + "2".repeat(32)] } : {},
              prepareSelection: () => Promise.resolve(true),
              dispose: () => undefined,
            },
          },
        };
        const main = required(document.querySelector("main"));
        function failure(root: HTMLElement, reason: string) {
          const status = required(root.querySelector("[role=status]"));
          // Exclude candidate IDs, document paths and the plan from errors.
          const diagnosis = status.childElementCount
            ? Array.from(
                status.querySelectorAll(
                  ":scope > div > p:not(.small), :scope > section > p:first-child",
                ),
                (row) => row.textContent,
              ).join(" / ")
            : status.textContent;
          const buttons = Array.from(
            root.querySelectorAll("button"),
            (button) => button.textContent,
          );
          return new Error(
            [
              reason,
              document.documentElement.lang,
              "check " + String(checkInputs.length),
              diagnosis || "empty",
              ...buttons,
            ].join(" | "),
          );
        }
        async function waitFor(
          root: HTMLElement,
          stage: string,
          ready: () => boolean,
        ) {
          const deadline = performance.now() + 5000;
          while (!ready()) {
            if (performance.now() >= deadline) throw failure(root, stage);
            await new Promise<void>((resolve) =>
              requestAnimationFrame(() => resolve()),
            );
          }
        }
        async function diagnose(root: HTMLElement) {
          required(root.querySelector("input")).value = "A字e\u0301";
          const check = required(root.querySelector("button"));
          check.click();
          // Reading the Response body can outlast a timer turn. The check
          // releases its button after rendering either findings or an error.
          await waitFor(
            root,
            "Diagnosis pending",
            () => !check.hasAttribute("aria-disabled"),
          );
          if (
            !root.querySelector("[role=status]")?.textContent.includes("U+5B57")
          )
            throw failure(root, "Expected missing glyph U+5B57");
        }
        function button(root: HTMLElement, label: string) {
          return Array.from(root.querySelectorAll("button")).find(
            (node) => node.textContent === label,
          );
        }
        async function waitForButton(root: HTMLElement, label: string) {
          await waitFor(root, "Missing " + label, () => !!button(root, label));
          return required(button(root, label) ?? null);
        }
        const ordinary = fontCheck(fetcher, target);
        main.append(ordinary.root);
        await diagnose(ordinary.root);
        const ordinaryCount = ordinary.root.querySelectorAll("button").length;
        ordinary.dispose();
        checkInputs.length = 0;
        const source = fontCheck(fetcher, target, mount);
        main.append(source.root);
        async function open(root: HTMLElement) {
          await diagnose(root);
          const preview = button(root, m.preview);
          if (!preview) throw failure(root, "Missing " + m.preview);
          preview.click();
          preview.click();
          return waitForButton(root, m.confirm);
        }
        const old = await open(source.root);
        choice.click();
        await waitFor(
          source.root,
          "Selection did not clear review",
          () => !old.isConnected,
        );
        old.click();
        const next = await open(source.root);
        const entry = required(source.root.querySelector("select"));
        entry.value = "next.tex";
        entry.dispatchEvent(new Event("change", { bubbles: true }));
        await waitFor(
          source.root,
          "Document did not clear review",
          () => !next.isConnected,
        );
        next.click();
        const confirm = await open(source.root);
        const reviewText = required(
          source.root.querySelector("section"),
        ).innerText;
        const missing = [m.scope, m.confirm, m.cancel].filter(
          (label) => !reviewText.includes(label),
        );
        const overflow = [
          source.root,
          ...source.root.querySelectorAll("p,button,a"),
        ].some(
          (node) =>
            node.scrollWidth > node.clientWidth + 1 ||
            node.getBoundingClientRect().right > innerWidth + 1,
        );
        const planText = source.root.querySelector("section")?.innerHTML;
        confirm.click();
        confirm.click();
        const lookup = await waitForButton(source.root, m.result);
        const unknown = source.root.querySelector("section")?.textContent;
        lookup.click();
        lookup.click();
        await waitFor(
          source.root,
          "Lookup did not finish",
          () =>
            !!source.root
              .querySelector("section")
              ?.textContent.includes(m.committed),
        );
        const committed = source.root.querySelector("section")?.textContent;
        source.dispose();
        const revision = fontCheck(
          fetcher,
          {
            projectId: "project_" + "3".repeat(32),
            revisionId: "revision_" + "4".repeat(32),
            engine: "lualatex",
          },
          mount,
        );
        const dialog = required(document.querySelector("dialog"));
        dialog.append(revision.root);
        const stale = await open(revision.root);
        dialog.dataset.changed = "true";
        await waitFor(
          revision.root,
          "Revision did not clear review",
          () => !stale.isConnected,
        );
        stale.click();
        revision.dispose();
        return {
          calls,
          ordinaryCount,
          missing,
          overflow,
          checkInputs,
          previews,
          planText,
          unknown,
          committed,
        };
      },
      { report: fontCheckFixture(), plan: privatePlan(), messages, m },
    );
    expect(state.ordinaryCount).toBe(1);
    expect(state.calls).toEqual([
      "preview",
      "cancel",
      "preview",
      "cancel",
      "preview",
      "confirm",
      "result",
      "preview",
      "cancel",
    ]);
    expect(state.previews).toEqual(state.checkInputs);
    expect(state.checkInputs[0]).toEqual({
      sourceId: "source_" + "1".repeat(32),
      engine: "lualatex",
      entrypoint: "main.tex",
      diagnosis: { characters: "A字e\u0301" },
    });
    expect(state.checkInputs[1]).toMatchObject({
      entrypoint: "main.tex",
      fontIds: ["font_" + "2".repeat(32)],
    });
    expect(state.previews[2]).toMatchObject({
      entrypoint: "next.tex",
      fontIds: ["font_" + "2".repeat(32)],
    });
    expect(state.checkInputs[3]).toEqual({
      projectId: "project_" + "3".repeat(32),
      revisionId: "revision_" + "4".repeat(32),
      diagnosis: { characters: "A字e\u0301" },
    });
    expect(state.overflow).toBe(false);
    expect(state.missing).toEqual([]);
    expect(state.planText).toContain("Example.ttc");
    expect(state.planText).not.toMatch(/UTC|GMT|\d{2}:\d{2}:\d{2}/);
    expect(state.planText).not.toMatch(/secret|source_|font_|R{43}|a{64}/);
    expect(state.unknown).toContain(m.unknown);
    expect(state.committed).toContain(m.committed);
    if (locale === "en") {
      expect(state.unknown).toContain("Registration is unknown");
      expect(state.committed).toContain("Select the fonts and check again");
    }
    expect(state.unknown).not.toContain("secret");
  } finally {
    await browser.close();
  }
}
