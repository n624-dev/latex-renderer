import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { sha256Hex } from "@latex-renderer/shared";
import * as source from "../apps/renderer-worker/src/font-inspection.js";
import {
  rendererIsolationArguments,
  rendererProcessLimits,
  runDocker,
} from "../apps/renderer-worker/src/docker.js";
import { declaration, identity, wrapFixture } from "./helpers/web-font.js";

// Explicit disposable rootless CI only. Missing restrictions or compiled
// inputs must fail a requested run. Never build, fetch or relax isolation here.
const image = process.env.FONT_INSPECTION_TEST_IMAGE;
const required = process.env.FONT_INSPECTION_REQUIRED !== undefined;
if (required && (!image || !/^sha256:[a-f0-9]{64}$/.test(image)))
  throw new Error("Missing verified font inspection image");
// Load the same compiled Worker as the guest handoff. The ordinary source
// suite can still be collected before a workspace build.
const { inspectFontIsolated, inspectFontSupplyIsolated } = required
  ? ((await import(
      pathToFileURL(resolve("apps/renderer-worker/dist/font-inspection.js"))
        .href
    )) as typeof source)
  : source;
const proof = "/var/lib/font-proof/";
const results = "/var/lib/font-test/results/";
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
        "name=^/latex-render-font-inspection-g0$",
      ])
    ).trim(),
  ).toBe("");
}

// A separate observation for the artifact. Every real reader independently
// checks the effective sandbox before it accepts any input.
if (required) {
  it("measures the packaged Node under the reader limits", async () => {
    expect(config.image).toBe(
      readFileSync(proof + "candidate.id", "utf8").trim(),
    );
    expect(process.execPath).toBe("/usr/lib/n624-latex/runtime/bin/node");
    await absent();
    const data = await runDocker(
      [
        "run",
        "--rm",
        "--init",
        "--pull",
        "never",
        "--ipc",
        "none",
        "--cgroupns",
        "private",
        ...rendererIsolationArguments(config),
        "--pids-limit",
        "32",
        "--cpus",
        "1",
        "--memory",
        "512m",
        "--memory-swap",
        "512m",
        ...rendererProcessLimits(0),
        "--ulimit",
        "core=0:0",
        "--mount",
        `type=bind,src=${process.execPath},dst=/work/node,readonly`,
        "--entrypoint",
        "/usr/bin/timeout",
        config.image,
        "--signal=KILL",
        "10",
        "/work/node",
        "-e",
        `
      const fs = require("node:fs");
      const read = file => fs.readFileSync(file, "utf8").trim();
      const status = read("/proc/self/status");
      const mounts = read("/proc/self/mounts").split("\\n").map(line => line.split(" "));
      const limits = read("/proc/self/limits");
      const field = key => status.split("\\n").find(line => line.startsWith(key + ":")).split(":")[1].trim();
      const limit = key => limits.split("\\n").find(line => line.startsWith(key)).slice(key.length).trim().split(/\\s+/).slice(0,2);
      const cgroup = name => read("/sys/fs/cgroup/" + name);
      console.log(JSON.stringify({
        uid:process.geteuid(),gid:process.getegid(),node:process.versions.node,arch:process.arch,
        readOnly:["/","/work/node"].every(path=>mounts.some(m=>m[1]===path && m[3].split(",").includes("ro"))),
        interfaces:fs.readdirSync("/sys/class/net"),seccomp:field("Seccomp"),noNewPrivileges:field("NoNewPrivs"),
        capabilities:["CapEff","CapBnd","CapPrm","CapAmb"].map(field),
        memory:cgroup("memory.max"),swap:cgroup("memory.swap.max"),cpu:cgroup("cpu.max"),pids:cgroup("pids.max"),
        files:limit("Max open files"),fileSize:limit("Max file size"),core:limit("Max core file size")
      }));`,
      ],
      20000,
    );
    expect(JSON.parse(data)).toStrictEqual({
      uid: 10000,
      gid: 10000,
      node: process.versions.node,
      arch: process.arch,
      readOnly: true,
      interfaces: ["lo"],
      seccomp: "2",
      noNewPrivileges: "1",
      capabilities: Array<string>(4).fill("0000000000000000"),
      memory: "536870912",
      swap: "0",
      cpu: "100000 100000",
      pids: "32",
      files: ["256", "256"],
      fileSize: ["0", "0"],
      core: ["0", "0"],
    });
    writeFileSync(results + "limits.json", data, { flag: "wx" });
  });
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
    for (const mode of ["outlines", "both"] as const) {
      it(
        "repeats transformed WOFF2 inspection with identical evidence for " +
          mode,
        async () => {
          const sfnt = fixture("Axis.ttf");
          const input = wrapFixture(sfnt, "woff2", false, mode);
          const original = Buffer.from(input);
          const first = await supply("Axis.woff2", input);
          await absent();
          expect(await supply("Axis.woff2", input)).toStrictEqual(first);
          await absent();
          expect(input).toEqual(original);
          expect(first.originalBytes).toEqual(original);
          expect(first.provenance).toEqual(declaration("Axis.woff2", original));
          const direct = await inspect("Axis.ttf", first.bytes);
          await absent();
          const reference = await inspect("Axis.ttf", sfnt);
          await absent();
          expect(first.inspection.faces).toEqual(reference.inspection.faces);
          expect(first.engines).toEqual(reference.engines);
          expect(first.inspection).toEqual({
            ...direct.inspection,
            original: identity(original),
            unpack: {
              format: "woff2",
              tool: { name: "sfnt-unpack", version: "2" },
              options: identity(first.optionsBytes ?? Buffer.alloc(0)),
            },
          });
          expect(
            JSON.parse(first.optionsBytes?.toString() ?? "null"),
          ).toMatchObject({
            transforms: mode === "both" ? "glyf+loca+hmtx" : "glyf+loca",
            decoder: {
              name: "woff2-reader",
              snapshot: "20261224T235959Z",
              libwoff1: expect.any(String) as unknown,
              libbrotli1: expect.any(String) as unknown,
              sha256: expect.stringMatching(/^[a-f0-9]{64}$/) as unknown,
            },
          });
          const table = (bytes: Buffer, tag: string) => {
            const record = bytes.indexOf(tag);
            const offset = bytes.readUInt32BE(record + 8);
            return bytes.subarray(
              offset,
              offset + bytes.readUInt32BE(record + 12),
            );
          };
          for (const tag of ["hmtx", "fvar", "gvar", "cmap", "OS/2"])
            expect(table(first.bytes, tag)).toEqual(table(sfnt, tag));
          expect(first.glyphs).toEqual([
            { index: 0, count: 7, cmapSha256: sha256Hex(table(sfnt, "cmap")) },
          ]);
          if (required) {
            const expected = JSON.parse(
              readFileSync(proof + "images.json", "utf8"),
            ) as { decoder: unknown };
            const options = JSON.parse(
              first.optionsBytes?.toString() ?? "null",
            ) as { decoder: unknown };
            expect(options.decoder).toStrictEqual(expected.decoder);
            writeFileSync(
              results + mode + ".json",
              JSON.stringify({
                image,
                options,
                original: identity(original),
                output: identity(first.bytes),
                glyphs: first.glyphs,
              }),
              { flag: "wx" },
            );
          }
          // The same structural check must reject overlapping decoded spans.
          const overlap = Buffer.from(first.bytes);
          overlap.writeUInt32BE(
            overlap.readUInt32BE(overlap.indexOf("head") + 8) + 4,
            overlap.indexOf("post") + 8,
          );
          await expect(inspect("Axis.ttf", overlap)).rejects.toMatchObject({
            code: "INVALID_FONT",
          });
          await absent();
        },
        420000,
      );
    }

    it("rejects transformed stream bombs, invalid directories, substreams and restricted output", async () => {
      const sfnt = fixture("Axis.ttf");
      const input = wrapFixture(sfnt, "woff2", false, "both");
      const truncated = Buffer.from(input.subarray(0, -5));
      truncated.writeUInt32BE(truncated.length, 8);
      truncated.writeUInt32BE(input.readUInt32BE(20) - 5, 20);
      const overlap = Buffer.from(input);
      overlap.writeUInt32BE(input.length - 8, 28);
      overlap.writeUInt32BE(8, 32);
      overlap.writeUInt32BE(8, 36);
      const restricted = Buffer.from(sfnt);
      restricted.writeUInt16BE(
        2,
        sfnt.readUInt32BE(sfnt.indexOf("OS/2") + 8) + 8,
      );
      const hostile = [
        truncated,
        overlap,
        wrapFixture(restricted, "woff2", false, "both"),
        wrapFixture(sfnt, "woff2", true, "both"),
        ...(
          [
            "bomb",
            "truncated",
            "overlap",
            "duplicate",
            "unpaired",
            "wrongFlags",
            "badMetrics",
            "badPoints",
          ] as const
        ).map((problem) => wrapFixture(sfnt, "woff2", false, problem)),
      ];
      for (const bytes of hostile) {
        await expect(supply("Hostile.woff2", bytes)).rejects.toMatchObject({
          code: "INVALID_FONT",
        });
        await absent();
      }
    }, 960000);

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
