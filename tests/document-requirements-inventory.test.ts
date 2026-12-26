import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  collectDocumentRequirementsInventory,
  documentRequirementsInventoryMaxBytes,
} from "../deploy/scripts/document-requirements-inventory.mjs";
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
  "metric\tcmr10.tfm\nnfss\tot1cmr.fd\n" +
  listedFonts +
  scannedFont;

function decodeInventory(file: string) {
  const { version, runtime, entries } = JSON.parse(file) as {
    version: number;
    runtime: string;
    entries: string;
  };
  return {
    version,
    runtime,
    entries: gunzipSync(Buffer.from(entries, "base64")).toString("utf8"),
  };
}

async function collect(
  root: string,
  { failure = "", fonts = listedFonts } = {},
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
        *'*.tfm'*) scan=metrics; printf 'metric\tcmr10.tfm\nmetric\tcmr10.tfm\n' ;;
        *'*.fd'*) scan=nfss; printf 'nfss\tot1cmr.fd\nnfss\tot1cmr.fd\n' ;;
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
    return execFileSync("/bin/sh", args.slice(-2), {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 10_000,
      maxBuffer: documentRequirementsInventoryMaxBytes + 1,
      env: {
        ...process.env,
        TMPDIR: root,
        PATH: [root, process.env.PATH ?? "/usr/bin:/bin"].join(delimiter),
        INVENTORY_FAILURE: failure,
      },
    });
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

    it("requests bounded scratch space and serializes a complete scan", async () => {
      expect(decodeInventory(await collect(root))).toEqual({
        version: 2,
        runtime,
        entries: rawEntries,
      });
    });

    it.each([1, 2])(
      "preserves requirement lookups in version %i",
      async (version) => {
        await writeFile(
          join(root, "document-requirements.json"),
          version === 1
            ? JSON.stringify({ version, runtime, entries: rawEntries })
            : await collect(root),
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

    it("keeps a large CJK inventory below half the capture limit", async () => {
      // Each family has many Unicode ranges shared across four styles, as with CJK fonts.
      const fonts = Array.from({ length: 50 }, (_, family) => {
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
      expect(Buffer.byteLength(fonts)).toBeGreaterThan(
        documentRequirementsInventoryMaxBytes,
      );
      const inventoryFile = await collect(root, { fonts });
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
    });

    it("reports the capture limit when the compressed inventory exceeds it", async () => {
      const limit = documentRequirementsInventoryMaxBytes;
      await expect(
        collectDocumentRequirementsInventory(runtime, () =>
          "A".repeat(limit + 1),
        ),
      ).rejects.toThrow(`exceeding the ${limit}-byte capture limit`);
    });

    it("rejects inventories that would exceed the reader's expansion limit", async () => {
      const entries = "x".repeat(16 * 1024 * 1024 + 1);
      await expect(collect(root, { fonts: entries })).rejects.toThrow(
        /expansion limit/,
      );
      await writeFile(
        join(root, "document-requirements.json"),
        JSON.stringify({
          version: 2,
          runtime,
          entries: gzipSync(entries).toString("base64"),
        }),
      );
      await expect(
        new DocumentRequirementInventory(root, runtime).check([]),
      ).resolves.toEqual({
        items: [],
        inventoryVersion: null,
      });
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
