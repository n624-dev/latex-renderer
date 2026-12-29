import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { sha256Hex } from "@latex-renderer/shared";
import {
  inspectFontIsolated,
  inspectFontSupplyIsolated,
} from "../apps/renderer-worker/src/font-inspection.js";
import { runDocker } from "../apps/renderer-worker/src/docker.js";
import { declaration, identity, wrapFixture } from "./helpers/web-font.js";

// Explicit disposable rootless CI only. Missing restrictions or compiled
// inputs must fail a requested run. Never build, fetch or relax isolation here.
const image = process.env.FONT_INSPECTION_TEST_IMAGE;
const config = {
  image: image ?? "",
  containerUid: 10000,
  containerGid: 10000,
  jobTimeoutMs: 60000,
  seccompProfile: resolve("deploy/security/seccomp.json"),
  apparmorProfile: undefined,
};
const fixture = (name: string) =>
  readFileSync("tests/fixtures/managed-fonts/" + name);
const inspect = (name: string, bytes: Buffer) =>
  inspectFontIsolated(config, name, bytes, new AbortController().signal);
async function absent() {
  expect(
    (
      await runDocker([
        "ps",
        "-aq",
        "--filter",
        "name=^latex-render-font-inspection-g0$",
      ])
    ).trim(),
  ).toBe("");
}

describe.skipIf(image === undefined)("one-shot restricted font reader", () => {
  for (const [name, families, engines] of [
    ["Pair.ttc", ["ProofTTCFirst", "ProofTTCSecond"], ["lualatex", "xelatex"]],
    ["Features.otf", ["ProofFeatures"], ["lualatex", "xelatex"]],
    ["Axis.ttf", ["ProofAxis"], ["lualatex"]],
    ["Colour.ttf", ["ProofColour"], []],
  ] as const) {
    it(
      "reads every face of " + name + " under effective sandbox limits",
      async () => {
        const bytes = fixture(name);
        const original = { size: bytes.length, sha256: sha256Hex(bytes) };
        expect(await inspect(name, bytes)).toStrictEqual({
          bytes,
          engines,
          inspection: {
            filename: name,
            original,
            output: original,
            unpack: null,
            faces: families.map((family, index) => ({
              index,
              family,
              postScriptName: family + "-Regular",
              style: "Regular",
              version: "Version 1.0",
              width: 5,
              weight: 400,
              slant: "upright",
              fsType: 0,
              math: false,
              verticalMetrics: false,
              outlines: name === "Features.otf" ? "cff" : "truetype",
              colorTables: name === "Colour.ttf" ? ["COLR"] : [],
              variable: name === "Axis.ttf",
              ...(name === "Axis.ttf" && {
                axes: [{ tag: "wght", min: 400, default: 400, max: 900 }],
              }),
            })),
          },
        });
        await absent();
      },
      90000,
    );
  }

  it("rejects hostile inputs inside the container and releases the slot after each failure", async () => {
    const restricted = fixture("Axis.ttf");
    restricted.writeUInt16BE(
      2,
      restricted.readUInt32BE(restricted.indexOf("OS/2") + 8) + 8,
    );
    const excessive = fixture("Pair.ttc");
    excessive.writeUInt32BE(33, 8);
    const damaged = fixture("Colour.ttf");
    damaged.writeUInt32BE(0xffffffff, 20);
    for (const [name, data] of [
      ["Restricted.ttf", restricted],
      ["Excess.ttc", excessive],
      ["Range.ttf", damaged],
      ["Mismatch.otf", fixture("Axis.ttf")],
      ["Short.ttf", Buffer.from([0, 1, 0, 0])],
    ] as const) {
      await expect(inspect(name, data)).rejects.toMatchObject({
        code: "INVALID_FONT",
      });
      await absent();
    }
  }, 420000);
});

const supply = (name: string, bytes: Buffer) =>
  inspectFontSupplyIsolated(
    config,
    declaration(name, bytes),
    bytes,
    new AbortController().signal,
  );

describe.skipIf(image === undefined)(
  "restricted web fonts and collections",
  () => {
    for (const format of ["woff", "woff2"] as const) {
      for (const file of ["Axis.ttf", "Features.otf", "Colour.ttf"]) {
        it(
          "preserves tables and subset evidence for " + file + " in " + format,
          async () => {
            const sfnt = fixture(file);
            const bytes = wrapFixture(sfnt, format);
            const result = await supply("Subset." + format, bytes);
            expect(result.originalBytes).toEqual(bytes);
            expect(result.bytes).toEqual(sfnt);
            expect(result.inspection).toMatchObject({
              original: identity(bytes),
              output: identity(sfnt),
              filename: "Subset." + file.slice(-3),
              unpack: {
                format,
                tool: { name: "sfnt-unpack", version: "1" },
                options: identity(result.optionsBytes ?? Buffer.alloc(0)),
              },
            });
            expect(result.inspection.faces).toHaveLength(1);
            expect(result.inspection.faces[0]?.fsType).toBe(0);
            if (file === "Axis.ttf") {
              expect(result.inspection.faces[0]?.axes).toEqual([
                { tag: "wght", min: 400, default: 400, max: 900 },
              ]);
              expect(result.engines).toEqual(["lualatex"]);
            }
            if (file === "Colour.ttf") expect(result.engines).toEqual([]);
            // Only space, A, f and i are mapped. The other three glyphs
            // (including .notdef) confer no extra character coverage.
            const at = sfnt.indexOf("cmap");
            const offset = sfnt.readUInt32BE(at + 8);
            const cmap = sfnt.subarray(
              offset,
              offset + sfnt.readUInt32BE(at + 12),
            );
            expect(result.glyphs).toEqual([
              { index: 0, count: 7, cmapSha256: sha256Hex(cmap) },
            ]);
            await absent();
          },
          90000,
        );
      }

      it(
        "rejects hostile lengths, expansion, truncation and restricted " +
          format,
        async () => {
          const sfnt = fixture("Axis.ttf");
          const bytes = wrapFixture(sfnt, format);
          const truncated = Buffer.from(bytes.subarray(0, -8));
          truncated.writeUInt32BE(truncated.length, 8);
          const excessive = Buffer.from(bytes);
          excessive.writeUInt32BE(32 * 1024 ** 2 + 4, 16);
          const hostile = Buffer.from(bytes);
          const overflow = Buffer.from(bytes);
          if (format === "woff") {
            hostile.writeUInt32BE(44, 48);
            overflow.copy(overflow, 64, 44, 48);
          } else {
            hostile[48] = 10; // transformed glyf
            overflow[48] = 1;
            overflow.fill(255, 49, 54);
          }
          const expanded = wrapFixture(sfnt, format, true);
          expect(expanded.equals(bytes)).toBe(false);
          sfnt.writeUInt16BE(
            0x100,
            sfnt.readUInt32BE(sfnt.indexOf("OS/2") + 8) + 8,
          );
          for (const input of [
            bytes.subarray(0, 15),
            truncated,
            excessive,
            hostile,
            overflow,
            expanded,
            wrapFixture(sfnt, format),
          ]) {
            await expect(
              supply("Hostile." + format, input),
            ).rejects.toMatchObject({ code: "INVALID_FONT" });
            await absent();
          }
        },
        540000,
      );
    }

    it("keeps both CFF faces and the exact OTC original, checking later faces too", async () => {
      const bytes = fixture("Pair.otc");
      const result = await supply("Pair.OTC", bytes);
      expect(result.provenance).toEqual(declaration("Pair.OTC", bytes));
      expect(result.inspection).toMatchObject({
        filename: "Pair.ttc",
        original: identity(bytes),
        output: identity(bytes),
        unpack: null,
        faces: [
          { index: 0, family: "ProofOTCFirst", outlines: "cff" },
          { index: 1, family: "ProofOTCSecond", outlines: "cff" },
        ],
      });
      expect(result.optionsBytes).toBeNull();
      expect(result.glyphs).toHaveLength(2);
      expect(result.originalBytes).toBe(result.bytes);
      expect(result.bytes).toEqual(bytes);
      const second = bytes.readUInt32BE(16);
      const os2 = bytes.indexOf("OS/2", second);
      bytes.writeUInt16BE(2, bytes.readUInt32BE(os2 + 8) + 8);
      for (const data of [
        bytes,
        fixture("Pair.otc").subarray(0, -10),
        fixture("Axis.ttf"),
      ]) {
        await expect(supply("Pair.otc", data)).rejects.toMatchObject({
          code: "INVALID_FONT",
        });
        await absent();
      }
    }, 360000);
  },
);
