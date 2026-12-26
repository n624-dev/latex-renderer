import * as fs from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { siteText } from "../apps/admin-web/src/site-messages.js";
import {
  publicDocsSearchJson,
  renderPublicDoc,
} from "../apps/admin-web/src/markdown-docs.js";
import { localizedDiagnostic } from "../packages/shared/src/diagnostic-locale.js";
import { LruCache } from "../packages/shared/src/lru-cache.js";

vi.mock("node:fs", async (original) => {
  const actual = await original<typeof fs>();
  return { ...actual, readFileSync: vi.fn(actual.readFileSync) };
});

describe("per-language caches", () => {
  const read = vi.mocked(fs.readFileSync);
  beforeEach(() => {
    read.mockClear();
  });

  it.each([
    ["guides", (locale: "de" | "fr") => renderPublicDoc("api", locale)],
    ["search indexes", (locale: "de" | "fr") => publicDocsSearchJson(locale)],
    ["Web messages", (locale: "de" | "fr") => siteText(locale)("downloads")],
    [
      "diagnostics",
      (locale: "de" | "fr") =>
        localizedDiagnostic("Authentication is required.", locale),
    ],
  ])("reads the files of %s once when languages alternate", (_, text) => {
    const german = text("de");
    const french = text("fr");
    read.mockClear();
    expect(text("de")).toBe(german);
    expect(text("fr")).toBe(french);
    expect(read).not.toHaveBeenCalled();
  });

  it("drops the least recently used entry at its limit", () => {
    const cache = new LruCache<string, string>(2);
    const create = vi.fn((key: string) => key.toUpperCase());
    const get = (key: string) => cache.getOrCreate(key, () => create(key));
    for (const key of ["a", "b", "a", "c"])
      expect(get(key)).toBe(key.toUpperCase());
    expect(cache.size).toBe(2);
    expect(create).toHaveBeenCalledTimes(3);
    get("a");
    expect(create).toHaveBeenCalledTimes(3);
    get("b");
    expect(create).toHaveBeenCalledTimes(4);
  });

  it("does not keep a value which could not be created", () => {
    const cache = new LruCache<string, string>(1);
    expect(() =>
      cache.getOrCreate("a", () => {
        throw new Error("unreadable");
      }),
    ).toThrow("unreadable");
    expect(cache.getOrCreate("a", () => "ok")).toBe("ok");
  });
});
