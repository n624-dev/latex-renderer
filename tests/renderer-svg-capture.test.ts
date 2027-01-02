import { spawnSync } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

type Capture = {
  exit: number;
  /** Contents of the files the SVG wrapper writes, by name. */
  files: Record<string, string>;
};

/** Runs compile.sh and export-svg.pl with stand-ins for TeX and Poppler. */
async function render(options: {
  entrypoint?: string;
  reference?: string;
  capture?: Capture;
}) {
  const { entrypoint = "main.tex", reference = "parts/intro.tex" } = options;
  const capture = options.capture ?? {
    exit: 0,
    files: {
      "objects.meta": `OBJECT:1\nKIND:math\nSOURCE:${reference}\nLINE:1\n`,
      "objects.pdf": "%PDF-1.4",
      "objects.done": "done\n",
    },
  };
  const root = await mkdtemp(join(tmpdir(), "svg-capture-"));
  roots.push(root);
  const [work, opt, scratch, bin] = ["work", "opt", "tmp", "bin"].map((name) =>
    join(root, name),
  ) as [string, string, string, string];
  for (const directory of [
    join(work, "input/parts"),
    join(work, "input", dirname(entrypoint)),
    join(work, "output"),
    join(opt, "renderer"),
    join(opt, "texlive/2026/texmf-var/luatex-cache/generic/names"),
    scratch,
    bin,
  ])
    await mkdir(directory, { recursive: true });
  await writeFile(join(work, "input", entrypoint), `\\input{${reference}}`);
  await writeFile(join(work, "input/parts/intro.tex"), "text");
  const executable = (name: string, body: string) =>
    writeFile(join(bin, name), `#!/usr/bin/env node\n${body}\n`, {
      mode: 0o755,
    });
  // TeX uses TEXINPUTS only for a name that does not start with "./" or "../".
  await executable(
    "latexmk",
    `
const fs = require('node:fs'), path = require('node:path');
const args = process.argv.slice(2);
const name = args.find((x) => x.startsWith('-jobname='))?.slice(9) ??
  path.basename(args.at(-1), '.tex');
const out = args.find((x) => x.startsWith('-outdir=')).slice(8);
const reference = ${JSON.stringify(reference)};
const roots = /^\\.\\.?\\//.test(reference) ? ['.'] :
  (process.env.TEXINPUTS ?? '.').split(':').filter(Boolean).concat('.');
if (!roots.some((base) => fs.existsSync(path.join(base, reference)))) {
  console.log(name + ': File ' + reference + ' not found.');
  process.exit(12);
}
console.log(name + ': compiled');
if (name === 'objects') {
  const capture = ${JSON.stringify(capture)};
  for (const [file, text] of Object.entries(capture.files))
    fs.writeFileSync(path.join(out, file), text);
  process.exit(capture.exit);
}
fs.writeFileSync(path.join(out, name + '.pdf'), '%PDF-1.4');
fs.writeFileSync(path.join(out, name + '.synctex.gz'), 'map');`,
  );
  await executable("pdfinfo", "console.log('Pages: 1');");
  await executable(
    "pdftoppm",
    "require('node:fs').writeFileSync(process.argv.at(-1) + '.png', 'preview');",
  );
  await executable(
    "pdftocairo",
    `require('node:fs').writeFileSync(process.argv.at(-1), '<svg width="10pt" height="5pt"></svg>');`,
  );
  await executable("synctex", "");
  await copyFile(
    new URL("../renderer/export-svg.pl", import.meta.url),
    join(opt, "renderer/export-svg.pl"),
  );
  const sandbox: Record<string, string> = {
    "/work": work,
    "/opt": opt,
    "/tmp": scratch,
  };
  const script = join(root, "compile.sh");
  await writeFile(
    script,
    (
      await readFile(new URL("../renderer/compile.sh", import.meta.url), "utf8")
    ).replace(/\/(?:work|opt|tmp)\b/g, (prefix) => sandbox[prefix] ?? prefix),
  );
  const run = spawnSync("sh", [script], {
    encoding: "utf8",
    timeout: 20_000,
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
      LATEX_ENTRYPOINT: entrypoint,
      LATEX_ENGINE: "lualatex",
      LATEX_OUTPUTS: "pdf,svg",
      LATEX_RENDER_STAGE: "all",
      LATEX_FIRST_PREVIEW: "eager",
    },
  });
  return {
    status: run.status,
    log: await readFile(join(work, "output/compile.log"), "utf8"),
    manifest: async () =>
      JSON.parse(
        await readFile(join(work, "output/svg/manifest.json"), "utf8"),
      ) as { schemaVersion: number; objects: unknown[] },
  };
}

describe("SVG capture", () => {
  it.each([
    ["main.tex", "parts/intro.tex"],
    ["main.tex", "./parts/intro.tex"],
    ["main.tex", "../input/parts/intro.tex"],
    ["main.tex", "parts/../parts/intro.tex"],
    ["paper/main.tex", "./parts/intro.tex"],
  ])("finds the files that %s names as %s", async (entrypoint, reference) => {
    const result = await render({ entrypoint, reference });
    expect(result.log).toContain("main: compiled");
    expect(result.log).toContain("objects: compiled");
    expect(result.status, result.log).toBe(0);
    expect((await result.manifest()).objects).toMatchObject([
      { id: 1, sourceFile: "parts/intro.tex" },
    ]);
  });

  it("writes an empty set when the document has nothing to export", async () => {
    const result = await render({
      capture: {
        exit: 12,
        files: { "objects.meta": "", "objects.done": "done\n" },
      },
    });
    expect(result.status, result.log).toBe(0);
    expect(result.log).toContain("has no formulas or diagrams");
    expect(result.log).not.toContain("SVG capture failed");
    expect(await result.manifest()).toMatchObject({
      schemaVersion: 2,
      objects: [],
    });
  });

  it.each([
    [
      "TeX stops before the first object",
      { "objects.meta": "", "objects.done": "" },
    ],
    ["TeX stops before the document starts", { "objects.done": "" }],
    [
      "objects were found but the PDF is missing",
      {
        "objects.meta": "OBJECT:1\nKIND:math\nSOURCE:main.tex\nLINE:1\n",
        "objects.done": "done\n",
      },
    ],
    [
      "a PDF exists without recorded objects",
      {
        "objects.meta": "",
        "objects.done": "done\n",
        "objects.pdf": "%PDF-1.4",
      },
    ],
  ])("still fails when %s", async (_name, files) => {
    const result = await render({ capture: { exit: 12, files } });
    expect(result.status).toBe(79);
    expect(result.log).toContain("renderer: SVG capture failed");
    await expect(result.manifest()).rejects.toMatchObject({ code: "ENOENT" });
  });
});
