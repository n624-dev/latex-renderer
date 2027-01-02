import { build } from "esbuild";
import { expect, it } from "vitest";
import { launchTestBrowser, newTestPage } from "../helpers/browser-engine.js";

it("patches only display text while editing, selecting rows and reading an open log", async () => {
  const browser = await launchTestBrowser();
  try {
    const page = await newTestPage(browser);
    await page.setContent(`<details open><summary>Log</summary>
 <div id="log" style="overflow:auto;height:100px"><div style="height:800px"><span id="status">queued</span></div></div></details>
 <input id="draft" value="editing"><input id="row" type="checkbox" checked>
 <span id="dated"></span><span id="selected">keep</span><dialog open><span id="review">review</span></dialog>`);
    const result = await build({
      entryPoints: ["packages/client-core/src/browser-refresh.ts"],
      bundle: true,
      format: "iife",
      globalName: "refreshModule",
      write: false,
    });
    const script = result.outputFiles[0];
    if (!script) throw new Error("Missing browser script");
    await page.addScriptTag({ content: script.text });
    const state = await page.evaluate(() => {
      const { patchReadout } = (
        window as unknown as {
          refreshModule: typeof import("../../packages/client-core/src/browser-refresh.js");
        }
      ).refreshModule;
      const get = (id: string) => {
        const node = document.getElementById(id);
        if (!node) throw new Error(id);
        return node;
      };
      const draft = get("draft") as HTMLInputElement;
      draft.focus();
      draft.setSelectionRange(1, 4);
      get("log").scrollTop = 220;
      for (const id of ["log", "draft", "row", "review", "status"])
        patchReadout(get(id), "done");
      const editing = {
        value: draft.value,
        focused: document.activeElement === draft,
        range: [draft.selectionStart, draft.selectionEnd],
      };
      const selection = window.getSelection();
      if (!selection) throw new Error("Missing selection");
      const date = get("dated");
      const stamp = "12/30/2026, 05:34 PM ②";
      const updated = patchReadout(date, "Last read " + stamp, stamp);
      selection.selectAllChildren(date);
      const copied = selection.toString();
      const deferred = !patchReadout(date, "Recovered", "");
      const held = date.querySelector("time")?.textContent;
      selection.removeAllRanges();
      const cleared =
        patchReadout(date, "Recovered", "") && !date.childElementCount;
      selection.selectAllChildren(get("selected"));
      patchReadout(get("selected"), "gone");
      return {
        updated,
        copied,
        deferred,
        held,
        cleared,
        editing,
        selected: selection.toString(),
        scroll: get("log").scrollTop,
        checked: (get("row") as HTMLInputElement).checked,
        review: get("review").textContent,
        open: document.querySelector("details")?.open,
        status: get("status").textContent,
      };
    });
    expect(state).toEqual({
      editing: { value: "editing", focused: true, range: [1, 4] },
      updated: true,
      copied: "Last read 12/30/2026, 05:34 PM ②",
      deferred: true,
      held: "12/30/2026, 05:34 PM ②",
      cleared: true,
      selected: "keep",
      scroll: 220,
      checked: true,
      review: "review",
      open: true,
      status: "done",
    });
  } finally {
    await browser.close();
  }
});
