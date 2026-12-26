import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { outputText } from "../apps/renderer-worker/src/pdf-inspection.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

// "extracted-text" keeps 8,000 bytes inline and 128 KiB per paged observation.
const inlineLimit = 8_000,
  pagedLimit = 128 * 1024;
const characters = [
  ["two-byte", "é"],
  ["three-byte", "語"],
  ["four-byte", "😀"],
] as const;

async function observe(text: string, paged: boolean) {
  const directory = await mkdtemp(join(tmpdir(), "pdf-inspection-utf8-"));
  roots.push(directory);
  await writeFile(join(directory, "extracted-text"), text);
  return outputText(directory, "extracted-text", paged);
}

describe("PDF inspection text truncation", () => {
  for (const [label, character] of characters) {
    const width = Buffer.byteLength(character);
    for (let overlap = 1; overlap < width; overlap++) {
      // The character starts `overlap` bytes before the limit, so it crosses it.
      const prefix = "x".repeat(inlineLimit - overlap);

      it(`drops a ${label} character that crosses the inline limit by ${overlap} byte(s)`, async () => {
        const parts = await observe(`${prefix}${character}tail`, false);
        expect(parts).toEqual([
          { status: "observed", text: prefix, truncated: true },
        ]);
      });

      it(`drops a ${label} character that crosses the paged limit by ${overlap} byte(s)`, async () => {
        const pagedPrefix = "x".repeat(pagedLimit - overlap);
        const parts = await observe(`${pagedPrefix}${character}tail`, true);
        const text = parts.map((part) => part.text ?? "").join("");
        expect(text).toBe(pagedPrefix);
        expect(text).not.toContain("�");
        expect(parts.at(-1)?.truncated).toBe(true);
        expect(parts.slice(0, -1).every((part) => part.truncated)).toBe(true);
      });
    }

    it(`keeps a ${label} character that ends exactly at the inline limit`, async () => {
      const prefix = "x".repeat(inlineLimit - width);
      await expect(
        observe(`${prefix}${character}tail`, false),
      ).resolves.toEqual([
        { status: "observed", text: `${prefix}${character}`, truncated: true },
      ]);
      await expect(observe(`${prefix}${character}`, false)).resolves.toEqual([
        { status: "observed", text: `${prefix}${character}`, truncated: false },
      ]);
    });
  }
});
