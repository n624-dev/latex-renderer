import { describe, expect, it, vi } from "vitest";
import {
  collectBaseTexInventory,
  parseBaseTexInventory,
  validateBaseTexInventory,
} from "../deploy/ci/base-tex-inventory.mjs";
import type { Architecture } from "../deploy/scripts/ghcr-base-publication.mjs";

const digest = (digit: string) => "sha256:" + digit.repeat(64);
function receipt(architecture: Architecture = "amd64") {
  return {
    schema: 1,
    validated: true,
    architecture,
    imageId: digest("a"),
    manifest: {
      mediaType: "application/vnd.oci.image.manifest.v1+json",
      size: 500,
      digest: digest("b"),
    },
  };
}
const probes = [
  "luahbtex",
  "This is LuaHBTeX, Version 1.22.0 (TeX Live 2026)",
  "pdftex",
  "pdfTeX 3.141592653-2.6-1.40.28 (TeX Live 2026)",
  "xetex",
  "XeTeX 3.141592653-2.6-0.999997 (TeX Live 2026)",
  "euptex",
  "e-upTeX 3.141592653-p4.1.2-u2.00-250202-2.6 (utf8.uptex) (TeX Live 2026)",
  "euptex",
  "e-upTeX 3.141592653-p4.1.2-u2.00-250202-2.6 (TeX Live 2026)",
];
function output(database: string, architecture = "amd64", fields = probes) {
  return [architecture, ...fields, database].join("\0");
}
function pkg(directory: string, name: string, binary: string) {
  return `name ${name}.${directory}
revision 9007199254740993
binfiles arch=${directory} size=2
 bin/${directory}/${binary}
 bin/${directory}/${binary}`;
}
const lua = pkg("x86_64-linux", "luatex", "luahbtex");

describe("native Base TeX inventory", () => {
  for (const [architecture, directory] of [
    ["amd64", "x86_64-linux"],
    ["arm64", "aarch64-linux"],
  ] as const) {
    it(`collects ${architecture} once offline and indexes resolved binaries deterministically`, () => {
      const native = receipt(architecture);
      const records = [
        "name 00texlive.config\nrevision 0",
        "name latex\nrevision 42\nrunfiles size=1\n bin/" +
          directory +
          "/pdftex",
        pkg(directory, "xetex", "xetex"),
        pkg(directory, "luatex", "luahbtex"),
        pkg(directory, "uptex", "euptex"),
        pkg(directory, "pdftex", "pdftex"),
        pkg(directory, "formats", "lualatex"),
      ];
      const run = vi.fn((program: string, args: string[]) => {
        expect(program).toBe("docker");
        expect(args).toEqual(
          expect.arrayContaining([
            "run",
            "--pull=never",
            "--network=none",
            "--read-only",
            native.imageId,
            directory,
          ]),
        );
        return output(records.join("\n\n"), architecture);
      });
      const data = collectBaseTexInventory(native, run);
      expect(run).toHaveBeenCalledOnce();
      expect(data.manifestDigest).toBe(native.manifest.digest);
      expect(data.packages).toEqual([
        { name: "formats." + directory, revision: "9007199254740993" },
        { name: "latex", revision: "42" },
        ...["luatex", "pdftex", "uptex", "xetex"].map((name) => ({
          name: name + "." + directory,
          revision: "9007199254740993",
        })),
      ]);
      expect(
        data.engines.map((e) => [e.command, e.binary, e.version, e.owner]),
      ).toEqual([
        ["lualatex", "luahbtex", "1.22.0", "luatex." + directory],
        [
          "pdflatex",
          "pdftex",
          "3.141592653-2.6-1.40.28",
          "pdftex." + directory,
        ],
        ["xelatex", "xetex", "3.141592653-2.6-0.999997", "xetex." + directory],
        [
          "uplatex",
          "euptex",
          "3.141592653-p4.1.2-u2.00-250202-2.6",
          "uptex." + directory,
        ],
        [
          "platex",
          "euptex",
          "3.141592653-p4.1.2-u2.00-250202-2.6",
          "uptex." + directory,
        ],
      ]);
      const serialized = JSON.stringify(data);
      expect(validateBaseTexInventory(JSON.parse(serialized), native)).toEqual(
        data,
      );
      expect(
        JSON.stringify(
          parseBaseTexInventory(
            native,
            output(records.reverse().join("\n\n"), architecture),
          ),
        ),
      ).toBe(serialized);
    });
  }

  it("keeps competing owners and ignores foreign paths and sections", () => {
    const records = [
      lua,
      pkg("x86_64-linux", "another", "luahbtex"),
      pkg("aarch64-linux", "foreign", "luahbtex"),
      pkg("aarch64-linux", "wrong", "luahbtex").replaceAll(
        "bin/aarch64-linux",
        "bin/x86_64-linux",
      ),
    ];
    const data = parseBaseTexInventory(receipt(), output(records.join("\n\n")));
    expect(data.engines[0]).toMatchObject({
      owner: null,
      owners: ["another.x86_64-linux", "luatex.x86_64-linux"],
    });
    expect(data.engines[1]).toMatchObject({ owner: null, owners: [] });
    expect(validateBaseTexInventory(data, receipt())).toEqual(data);
  });

  it("retains partial evidence for old images and unrecognized versions", () => {
    const fields = [
      "luatex",
      "This is LuaTeX, Version 1.10.0 (TeX Live 2019)",
      "pdftex",
      "pdfTeX unknown (TeX Live 2019)",
      "../xetex",
      "bad",
      "",
      "",
      "eptex",
      "e-pTeX 3.14159265-p3.8.2-190908-2.6",
    ];
    const data = parseBaseTexInventory(
      receipt(),
      output("name latex\nrevision invalid\n\nname plain", "amd64", fields),
    );
    expect(data.packages).toEqual([
      { name: "latex", revision: null },
      { name: "plain", revision: null },
    ]);
    expect(data.engines.map((e) => e.version)).toEqual([
      "1.10.0",
      null,
      null,
      null,
      "3.14159265-p3.8.2-190908-2.6",
    ]);
    expect(data.engines[2]?.binary).toBeNull();
    expect(data.engines[3]?.binary).toBeNull();
    expect(validateBaseTexInventory(data, receipt())).toEqual(data);
  });

  it("leaves all ownership unknown for missing, malformed or duplicate package data", () => {
    for (const database of [
      "",
      "name ../bad\nrevision 12",
      lua + "\n\n" + lua,
      lua + "\nrevision 1",
    ]) {
      const data = parseBaseTexInventory(receipt(), output(database));
      expect(data.packages).toBeNull();
      expect(data.engines[0]).toMatchObject({
        version: "1.22.0",
        owner: null,
        owners: [],
      });
    }
  });

  it("represents failed or truncated extraction without a clean verdict", () => {
    const data = collectBaseTexInventory(receipt(), () => {
      throw new Error("image unavailable");
    });
    expect(data.packages).toBeNull();
    expect(data.engines).toHaveLength(5);
    for (const engine of data.engines)
      expect(engine).toMatchObject({
        binary: null,
        version: null,
        owner: null,
      });
    expect(parseBaseTexInventory(receipt(), "amd64\0partial")).toEqual(data);
    expect(validateBaseTexInventory(data, receipt())).toEqual(data);
  });

  it("rejects mismatched native identity and index descriptors", () => {
    const native = receipt();
    const data = parseBaseTexInventory(native, output(lua));
    expect(() =>
      collectBaseTexInventory(native, () => output(lua, "arm64")),
    ).toThrow();
    for (const other of [
      receipt("arm64"),
      { ...native, imageId: digest("c") },
      { ...native, validated: false },
      ...[
        { digest: digest("d") },
        { digest: "bad" },
        { platform: { os: "linux", architecture: "arm64" } },
        { mediaType: "application/vnd.oci.image.index.v1+json" },
      ].map((change) => ({
        ...native,
        manifest: { ...native.manifest, ...change },
      })),
    ]) {
      expect(() => validateBaseTexInventory(data, other)).toThrow();
    }
  });

  it("rejects inconsistent or noncanonical stored records", () => {
    const data = parseBaseTexInventory(receipt(), output(lua));
    for (const change of [
      { schema: 2 },
      { clean: true },
      { packages: [] },
      { packages: [...(data.packages ?? []), ...(data.packages ?? [])] },
      { packages: [{ name: "luatex.x86_64-linux", revision: 42 }] },
      { engines: data.engines.slice(1) },
      ...[
        { version: "9.0" },
        { owner: null },
        { owners: ["absent"], owner: "absent" },
        { binary: "../bad" },
      ].map((fields) => ({
        engines: [{ ...data.engines[0], ...fields }, ...data.engines.slice(1)],
      })),
    ]) {
      expect(() =>
        validateBaseTexInventory({ ...data, ...change }, receipt()),
      ).toThrow();
    }
  });
});
