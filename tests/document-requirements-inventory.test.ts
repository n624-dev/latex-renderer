import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import {
  brotliCompressSync,
  brotliDecompressSync,
  constants,
  crc32,
  gzipSync,
} from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  recoveryInventory,
  collectDocumentRequirementsInventory,
  documentRequirementsInventoryMaxBytes,
  documentRequirementsTransferMaxBytes,
} from "../deploy/scripts/document-requirements-inventory.mjs";
import { DEFAULT_RESOURCE_LIMITS } from "@latex-renderer/shared";
import { RendererEnvironment } from "../packages/renderer-core/src/environment.js";
import { DocumentRequirementInventory } from "../packages/renderer-core/src/document-requirements.js";

const runtime = `sha256:${"a".repeat(64)}`;
const listedFonts = [
  "font\tExample Sans\tRegular\t41",
  "font\tExample Sans\tBold\t41-43 672c",
  "font\tLatin Modern Math\tRegular\t1d400-1d419",
  "",
].join("\n");
const scannedFont =
  "font\tExample Sans,例の書体\tBold,太字\t41-43 65e5 20000-20002\n";
const rawEntries =
  "distribution\tluatexja\npackage\tluatexja-fontspec\nclass\tltjsarticle\n" +
  "metric\tcmr10.tfm\nnfss\tOT1cmr.fd\n" +
  listedFonts +
  scannedFont;

function storedInventory(version: number, data: string) {
  if (version === 1) return { version, runtime, entries: data };
  const compressed =
    version === 2
      ? gzipSync(data)
      : brotliCompressSync(data, {
          params: { [constants.BROTLI_PARAM_QUALITY]: 1 },
        });
  return {
    version,
    runtime,
    entries: compressed.toString("base64"),
    ...(version === 3 && { crc32: crc32(data) }),
  };
}

function decodeInventory(file: string) {
  const {
    version,
    runtime,
    entries,
    crc32: checksum,
  } = JSON.parse(file) as {
    version: number;
    runtime: string;
    entries: string;
    crc32: number;
  };
  const data = brotliDecompressSync(Buffer.from(entries, "base64"));
  expect(crc32(data)).toBe(checksum);
  return { version, runtime, entries: data.toString("utf8") };
}

// Each family has many Unicode ranges shared across four styles, as with CJK fonts.
function cjkFonts(families: number) {
  return Array.from({ length: families }, (_, family) => {
    const charset = Array.from({ length: 1800 }, (_, glyph) => {
      const point = 0x3400 + glyph * 7 + ((family * glyph) % 5);
      return (glyph + family) % 3 === 0
        ? point.toString(16)
        : `${point.toString(16)}-${(point + 1).toString(16)}`;
    }).join(" ");
    return ["Regular", "Bold", "Light", "Medium"]
      .map((style) => `font\tCJK Family ${family}\t${style}\t${charset}\n`)
      .join("");
  }).join("");
}

async function collect(
  root: string,
  {
    failure = "",
    fonts = listedFonts,
    metrics = "metric\tcmr10.tfm\nmetric\tcmr10.tfm\n",
  } = {},
) {
  const commands = {
    tlmgr: String.raw`
      if [ "$INVENTORY_FAILURE" = tlmgr ]; then
        echo 'tlmgr: cannot create temporary directory' >&2
        exit 41
      fi
      printf 'name: luatexja\n'
    `,
    find: String.raw`
      case "$*" in
        *'*.sty'*'*.cls'*)
          printf '/runtime/luatexja-fontspec.sty\n/runtime/ltjsarticle.cls\n'
          printf '/runtime/alt/luatexja-fontspec.sty\n/runtime/alt/ltjsarticle.cls\n'
          exit 0 ;;
        *'*.tfm'*) scan=metrics; cat "$TMPDIR/metrics.tsv" ;;
        *'*.fd'*) scan=nfss; printf 'nfss\tOT1cmr.fd\nnfss\tOT1cmr.fd\n' ;;
        *'*.sty'*) scan=packages; printf 'package\tluatexja-fontspec.sty\n' ;;
        *'*.cls'*) scan=classes; printf 'class\tltjsarticle.cls\n' ;;
        *) scan=fonts; printf '/texmf/Example Bold.otf\000' ;;
      esac
      if [ "$INVENTORY_FAILURE" = "$scan" ]; then
        echo "find: $scan traversal failed after partial output" >&2
        exit 42
      fi
    `,
    "fc-list": String.raw`cat "$TMPDIR/font-list.tsv"`,
    "fc-scan": String.raw`
      [ "$#" -eq 3 ] && [ "$3" = '/texmf/Example Bold.otf' ] || exit 43
      printf '%s\n' '${scannedFont.trimEnd()}'
    `,
  };
  await Promise.all([
    writeFile(join(root, "font-list.tsv"), fonts),
    writeFile(join(root, "metrics.tsv"), metrics),
    ...Object.entries(commands).map(([name, body]) =>
      writeFile(join(root, name), `#!/bin/sh\n${body}\n`, { mode: 0o700 }),
    ),
  ]);
  return collectDocumentRequirementsInventory(runtime, (args: string[]) => {
    expect(args.slice(0, -1)).toEqual([
      "run",
      "--rm",
      "--pull=never",
      "--network",
      "none",
      "--read-only",
      "--tmpfs",
      "/tmp:rw,noexec,nosuid,nodev,size=64m",
      "--entrypoint",
      "/bin/sh",
      runtime,
      "-ec",
    ]);
    return execFileSync(
      "/bin/sh",
      args
        .slice(-2)
        .map((arg) =>
          arg.replace(
            "/opt/renderer/resource-inventory.tsv",
            '"$TMPDIR/owners.tsv"',
          ),
        ),
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 10_000,
        maxBuffer: documentRequirementsTransferMaxBytes + 1,
        env: {
          ...process.env,
          TMPDIR: root,
          PATH: [root, process.env.PATH ?? "/usr/bin:/bin"].join(delimiter),
          INVENTORY_FAILURE: failure,
        },
      },
    );
  });
}

describe.skipIf(process.platform !== "linux")(
  "Runtime requirements collector",
  () => {
    let root: string;
    beforeEach(async () => {
      root = await mkdtemp(join(tmpdir(), "requirements-inventory-"));
    });
    afterEach(async () => {
      await rm(root, { recursive: true, force: true });
    });

    it("searches legacy lists without verifying matches against a missing, damaged or foreign inventory", async () => {
      const env = new RendererEnvironment(
        root,
        runtime,
        DEFAULT_RESOURCE_LIMITS,
        100,
      );
      const path = join(root, "document-requirements.json");
      await writeFile(join(root, "packages.txt"), "tikz\nhelper\n");
      await writeFile(join(root, "fonts.txt"), "Latin Modern\n");
      for (const file of [
        undefined,
        "{",
        JSON.stringify(storedInventory(1, "broken")),
        JSON.stringify({
          ...storedInventory(3, "package\ttikz\n"),
          runtime: "another",
        }),
        JSON.stringify({ ...storedInventory(3, "package\ttikz\n"), crc32: -1 }),
      ]) {
        if (file !== undefined) await writeFile(path, file);
        expect(await env.checkPackages(["tikz"])).toEqual([
          {
            name: "tikz",
            available: false,
            state: "not_checked",
            reason: "no_matching_runtime_inventory",
          },
        ]);
        expect(await env.searchPackages("TikZ")).toEqual({
          query: "TikZ",
          matches: ["tikz"],
          nextCursor: null,
          state: "not_checked",
        });
        expect(await env.searchPackages("help")).toMatchObject({
          matches: ["helper"],
          state: "not_checked",
        });
        expect(await env.searchFonts("latin")).toMatchObject({
          matches: ["Latin Modern"],
          state: "not_checked",
        });
        expect(
          await env.requirements.check([{ kind: "package", name: "tikz" }]),
        ).toMatchObject({
          inventoryVersion: null,
          items: [{ state: "not_checked" }],
        });
      }
    });

    it("paginates legacy results and stops using them once a matching inventory appears", async () => {
      const env = new RendererEnvironment(
        root,
        runtime,
        DEFAULT_RESOURCE_LIMITS,
        100,
      );
      const names = Array.from(
        { length: 51 },
        (_, i) => `item${String(i).padStart(2, "0")}`,
      );
      await writeFile(join(root, "packages.txt"), names.join("\n"));
      expect(await env.searchPackages("ITEM")).toMatchObject({
        state: "not_checked",
        matches: names.slice(0, 50),
        nextCursor: "50",
      });
      expect(await env.searchPackages("ITEM", 50)).toMatchObject({
        state: "not_checked",
        matches: names.slice(50),
        nextCursor: null,
      });
      for (const query of ["item07.sty", "Item07.CLS"])
        expect(await env.searchPackages(query)).toEqual({
          query,
          matches: ["item07"],
          nextCursor: null,
          state: "not_checked",
        });
      await writeFile(
        join(root, "document-requirements.json"),
        JSON.stringify(storedInventory(3, "package\ttikz\n")),
      );
      expect(await env.searchPackages("ITEM")).toEqual({
        query: "ITEM",
        matches: [],
        nextCursor: null,
      });
      expect(await env.checkPackages([" tikz "])).toMatchObject([
        { name: "tikz", available: true, state: "installed" },
      ]);
      expect(await env.searchPackages("tikz")).toEqual({
        query: "tikz",
        matches: ["tikz"],
        nextCursor: null,
      });
    });

    it("collects only installed runfile paths owned by the distribution", async () => {
      await writeFile(
        join(root, "owners.tsv"),
        "/runtime/luatexja-fontspec.sty\tluatexja\t1\n/elsewhere/ltjsarticle.cls\tluatexja\t1\n",
      );
      await writeFile(
        join(root, "document-requirements.json"),
        await collect(root),
      );
      const env = new RendererEnvironment(
        root,
        runtime,
        DEFAULT_RESOURCE_LIMITS,
        100,
      );
      expect(await env.checkPackages(["luatexja"])).toMatchObject([
        {
          name: "luatexja",
          available: false,
          provides: ["luatexja-fontspec"],
          providesTruncated: false,
        },
      ]);
    });

    it("omits conflicting owners and revisions for the same installed path", async () => {
      await writeFile(
        join(root, "owners.tsv"),
        [
          "/runtime/luatexja-fontspec.sty\tluatexja\t1",
          "/runtime/ltjsarticle.cls\tluatexja\t1",
          "/runtime/luatexja-fontspec.sty\tother\t1",
          "/runtime/ltjsarticle.cls\tluatexja\t2",
          "/runtime/luatexja-fontspec.sty\tluatexja\t1",
        ].join("\n"),
      );
      const inventory = await collect(root);
      expect(JSON.parse(inventory)).not.toHaveProperty("ownership");
      await writeFile(join(root, "document-requirements.json"), inventory);
      const env = new RendererEnvironment(
        root,
        runtime,
        DEFAULT_RESOURCE_LIMITS,
        100,
      );
      const [distribution, pkg, cls] = await env.checkPackages([
        "luatexja",
        "luatexja-fontspec.sty",
        "ltjsarticle.cls",
      ]);
      expect(distribution).toMatchObject({ reason: "distribution_only" });
      expect(distribution).not.toHaveProperty("provides");
      expect(pkg).toMatchObject({ available: true, kind: "package" });
      expect(cls).toMatchObject({ available: true, kind: "class" });
    });

    it("keeps repeated records and distinct paths with the same basename", async () => {
      await writeFile(
        join(root, "owners.tsv"),
        [
          "/runtime/luatexja-fontspec.sty\tluatexja\t1",
          "/runtime/alt/luatexja-fontspec.sty\tother\t2",
          "/runtime/luatexja-fontspec.sty\tluatexja\t1",
          "/runtime/ltjsarticle.cls\tluatexja\t1",
          "/runtime/ltjsarticle.cls\tluatexja\t1",
          "/runtime/alt/ltjsarticle.cls\tother\t2",
        ].join("\n"),
      );
      expect(JSON.parse(await collect(root))).toMatchObject({
        ownership: [
          "luatexja\tpackage\tluatexja-fontspec",
          "other\tpackage\tluatexja-fontspec",
          "luatexja\tclass\tltjsarticle",
          "other\tclass\tltjsarticle",
        ].join("\n"),
      });
    });

    it("uses only corroborated ownership and bounds the provider list", async () => {
      const env = new RendererEnvironment(
        root,
        runtime,
        DEFAULT_RESOURCE_LIMITS,
        100,
      );
      const names = Array.from({ length: 12 }, (_, i) => `part${i}`);
      const rows = names.map((name) => "package\t" + name);
      const ownership = [
        "bundle\tclass\twrong",
        "bundle\tpackage\tmissing",
        ...rows.map((row) => "bundle\t" + row),
      ].join("\n");
      const inventory = storedInventory(
        3,
        ["distribution\tbundle", "package\twrong", ...rows].join("\n"),
      );
      await writeFile(
        join(root, "document-requirements.json"),
        JSON.stringify({
          ...inventory,
          ownership,
          ownershipCrc32: crc32(ownership),
        }),
      );
      expect(await env.checkPackages(["bundle"])).toMatchObject([
        {
          available: false,
          reason: "distribution_only",
          provides: names.slice(0, 10),
          providesTruncated: true,
        },
      ]);
    });

    it("keeps distinct spellings during guarded recovery and folds font families at lookup", async () => {
      const lists = await recoveryInventory(runtime, (args: string[]) => {
        const command = args[args.indexOf("--entrypoint") + 1];
        if (command === "tlmgr") return "name: Path\n";
        if (command === "fc-list") return "École,ÉCOLE\n";
        return args.includes("*.sty") ? "path.sty\npath.sty\n" : "";
      });
      expect(lists.packages).toBe("Path\npath\n");
      expect(lists.fonts.trim().split("\n")).toHaveLength(2);
      await writeFile(join(root, "fonts.txt"), lists.fonts);
      await writeFile(
        join(root, "document-requirements.json"),
        JSON.stringify(storedInventory(3, "font\tÉcole\tRegular\t41")),
      );
      const env = new RendererEnvironment(
        root,
        runtime,
        DEFAULT_RESOURCE_LIMITS,
        100,
      );
      const name = "E\u0301cole";
      expect(await env.checkFonts([name])).toEqual([{ name, available: true }]);
      expect(
        await env.requirements.check([{ kind: "font", name }]),
      ).toMatchObject({ items: [{ state: "installed" }] });
    });

    it("requests bounded scratch space and serializes a complete scan", async () => {
      expect(decodeInventory(await collect(root))).toEqual({
        version: 3,
        runtime,
        entries: rawEntries,
      });
    });

    it.each([1, 2, 3])(
      "preserves requirement lookups in version %i",
      async (version) => {
        await writeFile(
          join(root, "document-requirements.json"),
          version === 3
            ? await collect(root)
            : JSON.stringify(storedInventory(version, rawEntries)),
        );
        const reader = new DocumentRequirementInventory(root, runtime);
        await expect(reader.texFontFiles()).resolves.toEqual({
          metrics: new Set(["cmr10.tfm"]),
          definitions: new Set(["ot1cmr.fd"]),
        });
        await expect(reader.check([])).resolves.toEqual({
          items: [],
          inventoryVersion: version,
        });
        await expect(reader.reference(runtime)).resolves.toEqual({
          runtimeDigest: runtime,
          version: 1,
          scope: "installed",
        });
        await expect(
          reader.check([
            { kind: "distribution", name: "luatexja" },
            { kind: "package", name: "luatexja-fontspec" },
            { kind: "class", name: "ltjsarticle" },
            {
              kind: "font",
              name: "example sans",
              style: "bold",
              characters: "BC日",
            },
            {
              kind: "font",
              name: "例の書体",
              style: "太字",
              characters: "日\u{20002}",
            },
            { kind: "font", name: "例の書体", characters: "\u{20003}" },
            {
              kind: "font",
              name: "Example Sans",
              style: "Bold",
              characters: "日本",
            },
            {
              kind: "font",
              name: "Example Sans",
              style: "Bold",
              characters: "A字\uFE0F",
            },
            {
              kind: "font",
              name: "Example Sans",
              style: "Bold",
              characters: "字字\uFE0F",
            },
            { kind: "font", name: "Example Sans", style: "Italic" },
            {
              kind: "font",
              name: "Latin Modern Math",
              characters: "𝐀",
              math: true,
            },
          ]),
        ).resolves.toMatchObject({
          inventoryVersion: version,
          items: [
            { state: "installed" },
            { state: "installed" },
            { state: "installed" },
            {
              state: "installed",
              canonicalName: "Example Sans",
              missingCodePoints: [],
            },
            {
              state: "installed",
              canonicalName: "例の書体",
              missingCodePoints: [],
            },
            { state: "missing_glyphs", missingCodePoints: ["U+20003"] },
            { state: "missing_glyphs", missingCodePoints: ["U+65E5"] },
            {
              state: "not_checked",
              missingCodePoints: [],
              uncheckedCodePoints: ["U+5B57", "U+FE0F"],
            },
            {
              state: "missing_glyphs",
              missingCodePoints: ["U+5B57"],
              uncheckedCodePoints: ["U+5B57", "U+FE0F"],
            },
            { state: "missing_style", styles: ["Regular", "Bold", "太字"] },
            {
              state: "installed",
              mathSupport: "not_checked",
              missingCodePoints: [],
            },
          ],
        });
      },
    );

    it("shares identical coverage without combining different faces or losing style order", async () => {
      const fonts = [
        "font\tExample Sans\tRegular\t41",
        "font\tExample Sans\tBold,太字\t41",
        "font\tExample Sans\tRegular\t42",
        "font\tOther\tLight\t42",
        scannedFont,
      ].join("\n");
      const inventory = await collect(root, { fonts });
      expect(decodeInventory(inventory).entries).toBe(
        rawEntries.replace(
          listedFonts,
          "font\tExample Sans\tRegular,Bold,太字\t41\nfont\tExample Sans\tRegular\t42\nfont\tOther\tLight\t42\n",
        ),
      );
      await writeFile(join(root, "document-requirements.json"), inventory);
      const reader = new DocumentRequirementInventory(root, runtime);
      await expect(
        reader.check([
          {
            kind: "font",
            name: "Example Sans",
            style: "Regular",
            characters: "AB",
          },
          {
            kind: "font",
            name: "Example Sans",
            style: "太字",
            characters: "A",
          },
          { kind: "font", name: "Other", style: "Regular" },
        ]),
      ).resolves.toMatchObject({
        items: [
          { state: "missing_glyphs", missingCodePoints: ["U+0042"] },
          { state: "installed" },
          { state: "missing_style", styles: ["Light"] },
        ],
      });
    });

    it("indexes other faces when a font has unusual names or no coverage", async () => {
      const inventory = await collect(root, {
        fonts:
          "font\tSplit\tBold\nItalic\t41\n" +
          "font\tExtra\tTab\tRegular\t41\n" +
          "font\tReturn\r\tRegular\t41\n" +
          "font\tNo coverage\tRegular\t\n" +
          "font\tBad coverage\tRegular\tunknown\n" +
          "font\tReversed\tRegular\t41-40\n" +
          "font\tBeyond Unicode\tRegular\t110000\n" +
          "font\tTwo\npackage\tBold\t41\n" +
          "font\tBoth\tTab\tRegular\npackage\tphantom\nContinued\t41\n" +
          listedFonts,
      });
      expect(decodeInventory(inventory).entries).toBe(
        rawEntries.replace(
          listedFonts,
          "font\tSplit\tBold Italic\t41\nfont\tReturn\tRegular\t41\n" +
            "font\tTwo package\tBold\t41\n" +
            listedFonts,
        ),
      );
      await writeFile(join(root, "document-requirements.json"), inventory);
      await expect(
        new DocumentRequirementInventory(root, runtime).check([
          { kind: "font", name: "Split", style: "Bold Italic" },
          { kind: "font", name: "Example Sans", style: "Regular" },
        ]),
      ).resolves.toMatchObject({
        inventoryVersion: 3,
        items: [{ state: "installed" }, { state: "installed" }],
      });
    });

    it("keeps a large CJK and TeX metric inventory below half the capture limit", async () => {
      const metrics = Array.from({ length: 400 }, (_, family) =>
        Array.from(
          { length: 256 },
          (_, index) =>
            `metric\tFamily${family}-${index.toString(16).padStart(2, "0")}.tfm\n`,
        ).join(""),
      ).join("");
      const fonts = cjkFonts(100);
      expect(Buffer.byteLength(fonts)).toBeGreaterThan(
        documentRequirementsInventoryMaxBytes,
      );
      const inventoryFile = await collect(root, { fonts, metrics });
      expect(Buffer.byteLength(inventoryFile)).toBeLessThan(
        documentRequirementsInventoryMaxBytes / 2,
      );
      const expanded = decodeInventory(inventoryFile)
        .entries.split("\n")
        .filter((line) => line.startsWith("font\tCJK Family "))
        .flatMap((line) => {
          const [, family = "", styles = "", charset = ""] = line.split("\t");
          return styles
            .split(",")
            .map((style) => `font\t${family}\t${style}\t${charset}\n`);
        });
      expect(expanded.join("")).toBe(fonts);
      await writeFile(join(root, "document-requirements.json"), inventoryFile);
      const files = await new DocumentRequirementInventory(
        root,
        runtime,
      ).texFontFiles();
      expect(files.metrics.size).toBe(102_400);
      expect(files.metrics.has("Family399-ff.tfm")).toBe(true);
      expect(files.metrics.has("family399-ff.tfm")).toBe(false);
      expect(files.definitions.has("ot1cmr.fd")).toBe(true);
    });

    it("stores a scan whose uncompacted transfer exceeds the storage limit", async () => {
      const fonts = cjkFonts(240);
      expect(gzipSync(fonts).toString("base64").length).toBeGreaterThan(
        documentRequirementsInventoryMaxBytes,
      );
      await writeFile(
        join(root, "document-requirements.json"),
        await collect(root, { fonts }),
      );
      await expect(
        new DocumentRequirementInventory(root, runtime).check([
          { kind: "font", name: "CJK Family 239", style: "Medium" },
        ]),
      ).resolves.toMatchObject({
        inventoryVersion: 3,
        items: [{ state: "installed" }],
      });
    });

    it("reads version 2 inventories predating TeX file lookups", async () => {
      await writeFile(
        join(root, "document-requirements.json"),
        JSON.stringify(storedInventory(2, "package\tamsmath\n" + listedFonts)),
      );
      const reader = new DocumentRequirementInventory(root, runtime);
      expect(await reader.texFontFiles()).toEqual({
        metrics: new Set(),
        definitions: new Set(),
      });
      expect(
        await reader.check([{ kind: "package", name: "amsmath" }]),
      ).toMatchObject({
        inventoryVersion: 2,
        items: [{ state: "installed" }],
      });
    });

    async function expectRejected(value: unknown) {
      await writeFile(
        join(root, "document-requirements.json"),
        JSON.stringify(value),
      );
      const reader = new DocumentRequirementInventory(root, runtime);
      expect(
        await reader.check([{ kind: "package", name: "luatexja-fontspec" }]),
      ).toMatchObject({
        inventoryVersion: null,
        items: [{ state: "not_checked" }],
      });
      expect(await reader.reference(runtime)).toBeNull();
      expect(await reader.texFontFiles()).toEqual({
        metrics: new Set(),
        definitions: new Set(),
      });
    }

    it.each([
      "unknown\tname",
      "package\t",
      "class\tarticle\textra",
      "metric\ta.fd",
      "metric\t../a.tfm",
      "nfss\t.fd",
      "nfss\tBAD\0.fd",
      "font\tSans\tRegular",
      "font\tSans\t\t41",
      "font\tSans\tBold\t41\textra",
      "font\tSans\tBold\t41-40",
      "font\tSans\tBold\t110000",
      "font\tSans\tBold\t41-43 bad-range",
    ])("rejects the entire inventory for a malformed row %j", async (row) => {
      await expectRejected(storedInventory(3, rawEntries + row + "\n"));
    });

    it.each([1, 2])(
      "keeps version %i inventories with incomplete font rows readable",
      async (version) => {
        await writeFile(
          join(root, "document-requirements.json"),
          JSON.stringify(
            storedInventory(
              version,
              rawEntries + "font\t\t\t\nfont\tSymbols\tRegular\t\n",
            ),
          ),
        );
        expect(
          await new DocumentRequirementInventory(root, runtime).check([
            { kind: "package", name: "luatexja-fontspec" },
          ]),
        ).toMatchObject({
          inventoryVersion: version,
          items: [{ state: "installed" }],
        });
      },
    );

    it.each([1, 2])(
      "joins multiline font names in version %i without mixing them with TeX evidence",
      async (version) => {
        const data = rawEntries.replace(
          listedFonts,
          "font\tSplit\tBold\nItalic\t41\n" +
            "font\tBlank\t\n\t41\n" +
            "font\tOuter\nfont\tForged\tRegular\t41\n" +
            "font\tTwo\npackage\tphantom\nclass\tghost\n" +
            "distribution\tother\nmetric\tfake.tfm\nnfss\tfake.fd\nContinued\tRegular\t41\n" +
            listedFonts,
        );
        await writeFile(
          join(root, "document-requirements.json"),
          JSON.stringify(storedInventory(version, data)),
        );
        const reader = new DocumentRequirementInventory(root, runtime);
        expect(await reader.searchPackages("")).toEqual([
          "ltjsarticle",
          "luatexja-fontspec",
        ]);
        expect(await reader.texFontFiles()).toEqual({
          metrics: new Set(["cmr10.tfm"]),
          definitions: new Set(["ot1cmr.fd"]),
        });
        expect(
          await reader.check([
            { kind: "package", name: "luatexja-fontspec" },
            { kind: "package", name: "phantom" },
            { kind: "distribution", name: "other" },
            { kind: "font", name: "Example Sans", style: "Bold" },
            { kind: "font", name: "Split", style: "Bold Italic" },
            { kind: "font", name: "Blank" },
            { kind: "font", name: "Forged" },
          ]),
        ).toMatchObject({
          inventoryVersion: version,
          items: [
            { state: "installed" },
            { state: "not_found" },
            { state: "not_found" },
            { state: "installed" },
            { state: "installed" },
            { state: "installed" },
            { state: "not_found" },
          ],
        });
      },
    );

    it("rejects multiline font rows in version 3", async () => {
      await expectRejected(
        storedInventory(3, rawEntries + "font\tSplit\tBold\nItalic\t41\n"),
      );
    });

    it("rejects corrupt encodings, trailing bytes and a mismatched checksum", async () => {
      const valid = storedInventory(3, rawEntries);
      await expectRejected({ ...valid, crc32: crc32(rawEntries) + 1 });
      await expectRejected({ ...valid, entries: valid.entries + "!" });
      const bytes = Buffer.from(valid.entries, "base64");
      await expectRejected({
        ...valid,
        entries: bytes.subarray(0, -1).toString("base64"),
      });
      await expectRejected({
        ...valid,
        entries: Buffer.concat([bytes, Buffer.of(1)]).toString("base64"),
      });
    });

    it("bounds the number of rows even for tiny duplicate entries", async () => {
      const rows = "class\tx\n".repeat(500_001);
      const inventory = storedInventory(2, rows);
      await expect(
        collectDocumentRequirementsInventory(runtime, () => inventory.entries),
      ).rejects.toThrow(/Too many inventory rows/);
      await expectRejected(inventory);
      await expectRejected(storedInventory(3, rows));
      await expectRejected(
        storedInventory(2, "font\tSplit\tBold\n" + "x\n".repeat(500_000)),
      );
    });

    it("reports the transfer limit when the compressed scan exceeds it", async () => {
      const limit = documentRequirementsTransferMaxBytes;
      await expect(
        collectDocumentRequirementsInventory(runtime, () =>
          "A".repeat(limit + 1),
        ),
      ).rejects.toThrow(`exceeding the ${limit}-byte transfer limit`);
    });

    it("rejects inventories that would exceed the reader's expansion limit", async () => {
      // Valid 64-byte rows, one row past 16 MiB but below the row count limit.
      const entries = ("package\t" + "x".repeat(55) + "\n").repeat(262_145);
      await expect(collect(root, { fonts: entries })).rejects.toThrow(
        /expansion limit/,
      );
      for (const version of [2, 3]) {
        await expectRejected(storedInventory(version, entries));
      }
    });

    it("keeps tlmgr stderr in the failure diagnostic", async () => {
      await expect(collect(root, { failure: "tlmgr" })).rejects.toThrow(
        "tlmgr: cannot create temporary directory",
      );
    });

    it.each(["packages", "classes", "metrics", "nfss", "fonts"])(
      "rejects the entire inventory when the %s traversal fails after emitting entries",
      async (scan) => {
        await expect(collect(root, { failure: scan })).rejects.toMatchObject({
          status: 42,
          stderr: `find: ${scan} traversal failed after partial output\n`,
        });
      },
    );
  },
);
