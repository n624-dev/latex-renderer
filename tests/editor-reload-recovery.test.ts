import { afterEach, expect, it, vi } from "vitest";
import { unsavedFileStorage } from "../apps/admin-web/src/editor/reload-recovery.js";

afterEach(() => vi.unstubAllGlobals());

const file = { path: "chapter.tex", version: 7, text: "" };

it("stores only the latest file for the user and Project and clears only that entry", () => {
  const values = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => values.get(key),
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
  const current = unsavedFileStorage("a:b", "c");
  const other = unsavedFileStorage("a", "b:c");
  current.remember({ ...file, text: "Earlier edit" });
  current.remember(file);
  other.remember({ ...file, text: "Other editor" });
  unsavedFileStorage(undefined, "c").remember(file);
  expect(values.size).toBe(2);
  expect(unsavedFileStorage("a:b", "c").read()).toEqual(file);
  current.clear();
  expect(current.read()).toBeUndefined();
  expect(other.read()?.text).toBe("Other editor");
});

it("ignores invalid snapshots and unavailable storage", () => {
  const fail = () => {
    throw new Error("Storage unavailable");
  };
  const getItem = vi.fn().mockReturnValueOnce("{").mockReturnValueOnce("{}");
  vi.stubGlobal("sessionStorage", { getItem, setItem: fail, removeItem: fail });
  const recovery = unsavedFileStorage("user", "project");
  expect(recovery.read()).toBeUndefined();
  expect(recovery.read()).toBeUndefined();
  expect(() => recovery.remember(file)).not.toThrow();
  expect(() => recovery.clear()).not.toThrow();
});
