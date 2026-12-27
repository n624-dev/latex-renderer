import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { inputErrorTexts } from "../apps/mcp-server/src/input-error-texts.js";
import { displayLocales } from "../packages/shared/src/locale.js";

it("bundles the same input error texts as the server uses", () => {
  const locales = displayLocales.filter((locale) => locale !== "en");
  expect(Object.keys(inputErrorTexts).sort()).toEqual([...locales].sort());
  const keys = Object.keys(inputErrorTexts.ja).sort();
  for (const locale of locales) {
    const server = JSON.parse(
      readFileSync(
        `packages/shared/locales/diagnostics/${locale}.json`,
        "utf8",
      ),
    ) as Record<string, string>;
    const bundled = inputErrorTexts[locale];
    expect(Object.keys(bundled).sort()).toEqual(keys);
    for (const [key, text] of Object.entries(bundled))
      expect(text).toBe(server[key]);
  }
  // Every sentence that the input errors translate is included.
  const source = readFileSync(
    "packages/contracts/src/mcp-input-error.ts",
    "utf8",
  );
  for (const [, key] of source.matchAll(/\bt\("([^"]+)"\)/g))
    expect(keys).toContain(key);
});
