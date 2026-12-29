import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { sha256Hex } from "@latex-renderer/shared";
import { inspectFontIsolated } from "../apps/renderer-worker/src/font-inspection.js";
import { runDocker } from "../apps/renderer-worker/src/docker.js";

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
