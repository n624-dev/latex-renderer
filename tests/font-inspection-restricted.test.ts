import { schoolIcon } from "./fixtures/server-icon.js";
import { fixtureInspection } from "../deploy/ci/test-hosts/font-load-proof.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { sha256Hex } from "@latex-renderer/shared";
import {
  rendererIsolationArguments,
  rendererProcessLimits,
  runDocker,
} from "../apps/renderer-worker/src/docker.js";
import { declaration, identity, wrapFixture } from "./helpers/web-font.js";
import { metadataFont, requiredNames } from "./helpers/fonts.js";
import {
  absent,
  config,
  image,
  proof,
  required,
  results,
  worker,
} from "./helpers/restricted-font.js";

const { inspectFontIsolated, inspectFontSupplyIsolated } = worker;
const fixture = (name: string) =>
  readFileSync("tests/fixtures/managed-fonts/" + name);
const inspect = (name: string, bytes: Buffer) =>
  inspectFontIsolated(config, name, bytes, new AbortController().signal);

// A separate observation for the artifact. Every real reader independently
// checks the effective sandbox before it accepts any input.
if (required) {
  it("measures the packaged Node under the reader limits", async () => {
    const expected = JSON.parse(
      readFileSync(proof + "images.json", "utf8"),
    ) as {
      mounted: Record<string, string>;
      mountHashes: Record<string, string>;
      xz: { sha256: string };
    };
    expect(Object.keys(expected.mounted)).toHaveLength(7);
    expect(expected.mounted.node).toBe(process.execPath);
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
        ...Object.entries(expected.mounted).flatMap(([name, path]) => [
          "--mount",
          `type=bind,src=${path},dst=/work/${name},readonly`,
        ]),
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
      const paths = process.argv.slice(1);
      const hash = file => require("node:crypto").createHash("sha256").update(fs.readFileSync(file)).digest("hex");
      fs.accessSync("/usr/bin/xz", fs.constants.X_OK);
      console.log(JSON.stringify({
        mountHashes:Object.fromEntries(paths.map(name => [name,hash("/work/"+name)])),
        xzSha256:hash("/usr/bin/xz"),
        uid:process.geteuid(),gid:process.getegid(),node:process.versions.node,arch:process.arch,
        readOnly:["/",...paths.map(name => "/work/"+name)].every(path=>mounts.some(m=>m[1]===path && m[3].split(",").includes("ro"))),
        interfaces:fs.readdirSync("/sys/class/net"),seccomp:field("Seccomp"),noNewPrivileges:field("NoNewPrivs"),
        capabilities:["CapEff","CapBnd","CapPrm","CapAmb"].map(field),
        memory:cgroup("memory.max"),swap:cgroup("memory.swap.max"),cpu:cgroup("cpu.max"),pids:cgroup("pids.max"),
        files:limit("Max open files"),fileSize:limit("Max file size"),core:limit("Max core file size")
      }));`,
        ...Object.keys(expected.mounted),
      ],
      20000,
    );
    expect(JSON.parse(data)).toStrictEqual({
      mountHashes: expected.mountHashes,
      xzSha256: expected.xz.sha256,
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
          inspection: fixtureInspection(name, families, original),
        });
        await absent();
      },
      90000,
    );
  }

  it("rejects hostile inputs inside the container and releases the slot after each failure", async () => {
    const icon = (input: Buffer) =>
      worker.inspectServerIcon(config, input, new AbortController().signal, {
        record: () => Promise.resolve(),
        clear: () => Promise.resolve(),
      });
    expect((await icon(schoolIcon())).length).toBe(3 * (32 ** 2 + 180 ** 2));
    await absent();
    for (const shape of ["wide", "tall"] as const) {
      await expect(icon(schoolIcon(64, 255, shape))).rejects.toMatchObject({
        status: 400,
      });
      await absent();
    }
    await expect(icon(Buffer.from("<svg/>"))).rejects.toMatchObject({
      status: 400,
    });
    await absent();
    const licenseText = "Example License\nTerms";
    const valid = metadataFont(
      [...requiredNames, [13, licenseText], [14, "https://example.invalid/"]],
      2,
    );
    expect(await inspect("Restricted.ttf", valid)).toMatchObject({
      bytes: valid,
      inspection: {
        faces: [
          {
            version: "",
            fsType: 2,
            licenseName: "Example License",
            licenseText,
          },
        ],
      },
    });
    await absent();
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

// Private inputs for the later two-account rehearsal. Pin the actual B4
// response, including the reader's original field order and binary payload.
function saveHandoff(
  format: "woff" | "woff2",
  bytes: Buffer,
  result: Awaited<ReturnType<typeof supply>>,
) {
  if (!result.optionsBytes) throw new Error("Missing web font recipe");
  writeFileSync(
    results + "handoff-" + format + ".json",
    JSON.stringify({
      image,
      input: bytes.toString("base64"),
      original: identity(bytes),
      output: identity(result.bytes),
      recipe: result.optionsBytes.toString(),
      responseSha256: sha256Hex(result.response),
      glyphs: result.glyphs,
    }),
    { flag: "wx" },
  );
}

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
            if (mode === "both") saveHandoff("woff2", original, first);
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

    it("rejects transformed stream bombs, invalid directories and substreams while preserving embedding flags", async () => {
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
      const result = await supply(
        "Restricted.woff2",
        wrapFixture(restricted, "woff2", false, "both"),
      );
      expect(result.inspection.faces[0]?.fsType).toBe(2);
      await absent();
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
            if (required && file === "Axis.ttf" && format === "woff")
              saveHandoff("woff", bytes, result);
            await absent();
          },
          90000,
        );
      }

      it(
        "rejects hostile lengths, expansion and truncation while preserving embedding flags in " +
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
          // WOFF supplies the original table checksum and must still reject
          // this edit. WOFF2 reconstructs the checksum from the new table.
          if (format === "woff")
            await expect(
              supply("Damaged.woff", wrapFixture(sfnt, format)),
            ).rejects.toMatchObject({ code: "INVALID_FONT" });
          const valid = metadataFont(requiredNames, 0x100);
          const result = await supply(
            "Restricted." + format,
            wrapFixture(valid, format),
          );
          expect(result.inspection.faces[0]?.fsType).toBe(0x100);
          await absent();
          for (const input of [
            bytes.subarray(0, 15),
            truncated,
            excessive,
            hostile,
            overflow,
            expanded,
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
        originalFilename: "Pair.OTC",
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
