import { afterEach, expect, it, vi } from "vitest";
import { updatePanel } from "../apps/admin-web/src/browser/admin/management-refresh.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

it.each([
  { state: "caret", applied: true },
  { state: "selected text", applied: false },
  { state: "focus", applied: false },
  { state: "open disclosure", applied: false },
])("handles a trailing notice with $state", ({ state, applied }) => {
  class Notice {
    remove = vi.fn();
    contains(node: unknown) {
      return node === this;
    }
    matches(selector: string) {
      return state === "open disclosure" && selector === "details[open]";
    }
    querySelector() {
      return null;
    }
  }
  const notice = new Notice();
  vi.stubGlobal("Element", Notice);
  vi.stubGlobal("document", {
    activeElement: state === "focus" ? notice : null,
    getSelection: () => ({
      isCollapsed: state !== "selected text",
      // A collapsed range can still intersect its containing element.
      containsNode: (node: unknown) => node === notice,
    }),
    createElement: () => ({ content: { childNodes: [] } }),
  });
  const root = { childNodes: [notice] } as unknown as HTMLElement;
  expect(updatePanel(root, "")).toBe(applied);
  expect(notice.remove).toHaveBeenCalledTimes(applied ? 1 : 0);
});
