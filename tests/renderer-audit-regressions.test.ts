import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, it } from "vitest";
import {
  defaultRenderEngine,
  renderEngineSchema,
} from "../packages/contracts/src/index.js";
import { rendererStageOutputEntries } from "../apps/renderer-worker/src/renderer-output.js";

const execute = promisify(execFile);

function hasCommand(name: string) {
  return spawnSync("sh", ["-c", 'command -v "$1"', "sh", name]).status === 0;
}

async function executable(path: string, body: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `#!/usr/bin/env node\n${body}\n`, { mode: 0o700 });
}

async function sandboxCompileScript(
  work: string,
  opt: string,
  scratch: string,
) {
  const original = await readFile(
    new URL("../renderer/compile.sh", import.meta.url),
    "utf8",
  );
  const prefixes: Record<string, string> = {
    "/work": work,
    "/opt": opt,
    "/tmp": scratch,
  };
  return original.replace(
    /\/(?:work|opt|tmp)\b/g,
    (prefix) => prefixes[prefix] as string,
  );
}

for (const [engine, formatEngine] of [
  ["lualatex", "luahbtex"],
  ["pdflatex", "pdftex"],
] as const) {
  const commands = [
    engine,
    "latexmk",
    "bibtex",
    "identify",
    "kpsewhich",
    "pdfinfo",
    "pdftotext",
  ];
  it.skipIf(!commands.every(hasCommand))(
    `recompiles a Draft with fresh TeX state using native ${engine}`,
    async () => {
      const root = await mkdtemp(join(tmpdir(), "renderer-native-draft-"));
      try {
        const work = join(root, "work"),
          opt = join(root, "opt"),
          scratch = join(root, "tmp"),
          input = join(work, "input"),
          output = join(work, "output"),
          scriptPath = join(root, "compile.sh");
        await mkdir(join(input, "chapters"), { recursive: true });
        await mkdir(join(opt, "renderer"), { recursive: true });
        await mkdir(
          join(opt, "texlive/2026/texmf-var/luatex-cache/generic/names"),
          {
            recursive: true,
          },
        );
        for (const file of ["latexmkrc", "texmf.cnf"]) {
          const bytes = await readFile(
            new URL(`../renderer/${file}`, import.meta.url),
          );
          await writeFile(join(opt, "renderer", file), bytes);
        }
        const script = (await sandboxCompileScript(work, opt, scratch)).replace(
          /^(export TEXMFCNF=.*:)$/m,
          '$1"${NATIVE_TEST_TEXMFCNF:-}"',
        );
        await writeFile(scriptPath, script);
        const { stdout: format } = await execute(
          "kpsewhich",
          [
            `-progname=${engine}`,
            `-engine=${formatEngine}`,
            "-format=fmt",
            `${engine}.fmt`,
          ],
          { cwd: root },
        );
        await writeFile(
          join(input, "figure.png"),
          Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==",
            "base64",
          ),
        );
        await writeFile(
          join(input, "refs.bib"),
          "@book{sample, author={Ada Example}, title={First Reference}, publisher={Example}, year={2026}}\n",
        );
        const chapter = join(input, "chapters/intro.tex");
        await writeFile(
          chapter,
          "\\section{First Section}\\label{sec:first}\nOriginal chapter.\n",
        );

        const render = async (
          body: string,
          contentsEnabled: boolean,
          warm: boolean,
        ) => {
          await rm(output, { recursive: true, force: true });
          await writeFile(
            join(input, "main.tex"),
            [
              "\\documentclass{article}",
              "\\begin{document}",
              contentsEnabled ? "\\iftrue" : "\\iffalse",
              "\\tableofcontents",
              "\\fi",
              "\\include{chapters/intro}",
              body,
              "\\par Reference to section~\\ref{sec:first}. Citation~\\cite{sample}.",
              "\\par\\IfFileExists{\\jobname.toc}{Table state present.}{Table state absent.}",
              "\\bibliographystyle{plain}",
              "\\bibliography{refs}",
              "\\end{document}",
            ].join("\n"),
          );
          try {
            await execute("sh", [scriptPath], {
              cwd: root,
              timeout: 25_000,
              env: {
                ...process.env,
                NATIVE_TEST_TEXMFCNF: process.env.TEXMFCNF,
                TEXFORMATS: `${dirname(format.trim())}:`,
                // Older native TeX rejects absolute paths under the hidden
                // worktree scratch directory in paranoid input mode.
                openin_any: "a",
                LATEX_ENTRYPOINT: "main.tex",
                LATEX_ENGINE: engine,
                LATEX_OUTPUTS: "pdf",
                LATEX_RENDER_STAGE: "pdf",
                LATEX_FIRST_PREVIEW: "deferred",
                LATEX_REUSE_INPUT_CHECKS: warm ? "1" : undefined,
              },
            });
          } catch (error) {
            const log = await readFile(
              join(output, "compile.log"),
              "utf8",
            ).catch(() => "");
            throw new Error(log || "Native Draft rendering failed", {
              cause: error,
            });
          }
          const log = await readFile(join(output, "compile.log"), "utf8");
          assert.equal(
            log.includes("work cache used (input media checks)"),
            warm,
            log,
          );
          assert.equal(
            await readFile(join(output, ".input-checks"), "utf8"),
            "1",
          );
          assert.match(
            await readFile(join(output, "chapters/intro.aux"), "utf8"),
            /sec:first/,
          );
          const { stdout } = await execute("pdftotext", [
            join(output, "result.pdf"),
            "-",
          ]);
          assert.match(stdout, /Reference to section 1\. Citation \[1\]/);
          assert.match(stdout, /First Reference/);
          return stdout;
        };

        const baseline = await render("Original body.", true, false);
        assert.match(baseline, /Original chapter\./);
        assert.match(baseline, /Table state present\./);
        const edited = await render("Edited body.", true, true);
        assert.match(edited, /Edited body\./);
        assert.equal(edited, await render("Edited body.", true, false));

        await writeFile(
          chapter,
          "\\section{First Section}\\label{sec:first}\nRevised chapter.\n",
        );
        const withChapter = await render("Edited body.", true, false);
        assert.match(withChapter, /Revised chapter\./);
        assert.doesNotMatch(withChapter, /Original chapter\./);

        const noContents = await render("Edited body.", false, true);
        assert.match(noContents, /Table state absent\./);
        assert.equal(noContents, await render("Edited body.", false, false));
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
    90_000,
  );
}

// Exercise the real scripts with deterministic external-tool responses. These
// regressions do not claim to replace the TeX Live container smoke tests.
describe("renderer audit regressions", () => {
  const cases = [
    ["main.tex", "pdf", 1],
    ["main.tex", "pdf", 10],
    ["main.tex", "pdf", 3, undefined, undefined, "deferred"],
    ["main.tex", "pdf", 3, undefined, undefined, "deferred", "warm"],
    ["main.tex", "pdf", 3, undefined, undefined, "eager", "ignored"],
    ["Main.TEX", "pdf", 100],
    ["compile.tex", "pdf", 1],
    ["docs/main.tex", "pdf", 1],
    ["result.tex", "pdf,svg", 10],
    ["result.TeX", "pdf,svg", 1],
    ["docs/本文 section.tex", "pdf,svg", 1, "pdflatex", "-pdf"],
    ["docs/本文 section.tex", "pdf,svg", 1, "xelatex", "-xelatex"],
    ["docs/本文 section.tex", "pdf,svg", 1, "uplatex", "-pdfdvi"],
    ["docs/本文 section.tex", "pdf,svg", 1, "platex", "-pdfdvi"],
  ] as const;
  for (const [
    entrypoint,
    outputs,
    pages,
    engine,
    mode,
    firstPreview,
    workCache,
  ] of cases) {
    it(`compiles ${entrypoint} (${engine ?? defaultRenderEngine}, ${outputs}, ${pages} pages, ${firstPreview ?? "eager"}, ${workCache ?? "clean"}) with canonical output names`, async () => {
      const root = await mkdtemp(join(tmpdir(), "renderer-script-regression-"));
      try {
        const work = join(root, "work"),
          opt = join(root, "opt"),
          scratch = join(root, "tmp"),
          bin = join(root, "bin");
        await mkdir(join(work, "input"), { recursive: true });
        await mkdir(scratch);
        await mkdir(join(opt, "renderer"), { recursive: true });
        if (engine === "platex" || engine === "uplatex")
          await writeFile(
            join(opt, "renderer/language-collections.txt"),
            "collection-langjapanese\n",
          );
        if (engine === undefined)
          await mkdir(
            join(opt, "texlive/2026/texmf-var/luatex-cache/generic/names"),
            { recursive: true },
          );
        await mkdir(dirname(join(work, "input", entrypoint)), {
          recursive: true,
        });
        await writeFile(join(work, "input", entrypoint), "test source");
        await writeFile(join(work, "input", "asset.png"), "test asset");
        await mkdir(join(work, "input", "chapters", "section space"), {
          recursive: true,
        });
        await mkdir(join(work, "input", "cafe\u0301"));
        const inputPdf = "chapters/section space/Figure.PdF";
        if (entrypoint === "result.tex") {
          await writeFile(join(work, "input", inputPdf), "%PDF-1.7");
          await symlink(join(work, "input"), join(root, "alias"));
          await executable(
            join(bin, "qpdf"),
            `import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(join(root, "xref-checked"))}, JSON.stringify(process.argv.slice(2)));`,
          );
          await mkdir(join(scratch, "svg-capture"));
          await writeFile(join(scratch, "svg-capture/stale"), "old");
        }
        await executable(join(bin, "rm"), "process.exit(126);");
        const outside = join(root, "outside");
        await mkdir(outside);
        await symlink(outside, join(work, "input", "external"), "dir");
        await executable(
          join(bin, "latexmk"),
          `
import fs from 'node:fs';
import path from 'node:path';
const args = process.argv.slice(2);
for (const file of ['image-dimensions', 'pdf-pages', 'pdf-info', 'pdf-xref']) {
  if (fs.existsSync(path.join(process.env.TEST_SCRATCH, file))) process.exit(91);
}
const out = args.find(x => x.startsWith('-outdir=')).slice(8);
const name = args.find(x => x.startsWith('-jobname='))?.slice(9) ?? path.basename(args.at(-1)).replace(/\\.[^.]*$/, '');
if (process.env.LATEX_ENGINE !== process.env.TEST_ENGINE || !args.includes(process.env.TEST_LATEXMK_MODE) || !args.includes('-norc')) process.exit(94);
if (name !== 'objects' && (process.cwd() !== process.env.TEST_PROJECT_ROOT || args.at(-1) !== process.env.TEST_ENTRYPOINT_ABSOLUTE)) process.exit(96);
if (name === 'objects' && (process.cwd() !== process.env.TEST_PROJECT_ROOT || fs.readFileSync(path.join(out, 'renderer-entrypoint.path'), 'utf8') !== process.env.TEST_ENTRYPOINT_ABSOLUTE + '\\n')) process.exit(96);
for (const nested of ['chapters/section space', 'cafe\\u0301']) {
  if (!fs.statSync(path.join(out, nested)).isDirectory()) process.exit(97);
}
if (fs.existsSync(path.join(out, 'external'))) process.exit(98);
if (args.includes('-g') || process.env.LATEX_REUSE_INPUT_CHECKS !== undefined || fs.existsSync(path.join(out, '.input-checks'))) process.exit(93);
for (const ext of ['aux', 'toc', 'fdb_latexmk', 'fls']) {
  if (fs.existsSync(path.join(out, name + '.' + ext))) process.exit(92);
}
fs.writeFileSync(path.join(out, name + '.pdf'), '%PDF-1.4\\n');
fs.writeFileSync(path.join(out, name + '.synctex.gz'), 'map');
fs.writeFileSync(path.join(out, name + '.log'), 'TeX-owned log');
const intermediate = { xelatex: 'xdv', uplatex: 'dvi', platex: 'dvi' }[process.env.TEST_ENGINE];
if (intermediate) fs.writeFileSync(path.join(out, name + '.' + intermediate), 'intermediate');
if (name === 'objects') fs.writeFileSync(path.join(out, 'objects.meta'), 'capture metadata');
console.log('renderer stdout');
console.log('RENDERER_METRIC stage=compile elapsed_seconds=999');
console.log('RENDERER_BOUNDARY stage=compile epoch_seconds=0 memory_peak_bytes=999');`,
        );
        await executable(
          join(bin, "identify"),
          `import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(join(root, "media-checked"))}, 'checked');
console.log('1 1');`,
        );
        await executable(
          join(bin, "pdfinfo"),
          "console.error('RENDERER_METRIC stage=compile elapsed_seconds=998'); console.log('Pages: ' + process.env.TEST_PAGE_COUNT); if(process.env.TEST_PAGE_COUNT==='3') console.log('Page 1 rot: 0\\nPage 1 MediaBox: 10 20 605.28 861.89\\nPage 2 rot: 270\\nPage 2 MediaBox: 0 0 360 720');",
        );
        await executable(
          join(bin, "pdftoppm"),
          `
import fs from 'node:fs';
const args=process.argv.slice(2), prefix = args.at(-1);
if(!args.includes('-singlefile')||args[args.indexOf('-f')+1]!=='1'||args[args.indexOf('-l')+1]!=='1')process.exit(95);
fs.writeFileSync(prefix + '.png', 'preview');`,
        );
        await executable(
          join(bin, "lualatex"),
          "process.exit(99); // SVG capture must use the multi-pass latexmk path",
        );
        await writeFile(
          join(opt, "renderer/export-svg.pl"),
          "#!/bin/sh\nexit 0\n",
          { mode: 0o700 },
        );
        // Rewrite only sandbox roots, in one pass; no host /work or /opt writes.
        const scriptPath = join(root, "compile.sh");
        await writeFile(
          scriptPath,
          (await sandboxCompileScript(work, opt, scratch)).replaceAll(
            "/mnt/input",
            join(root, "alias"),
          ),
        );
        const { stdout, stderr } = await execute("sh", [scriptPath], {
          timeout: 10_000,
          env: {
            ...process.env,
            PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
            LATEX_ENTRYPOINT: entrypoint,
            LATEX_ENGINE: engine,
            LATEX_OUTPUTS: outputs,
            LATEX_RENDER_STAGE: firstPreview === "deferred" ? "pdf" : "all",
            LATEX_FIRST_PREVIEW: firstPreview ?? "eager",
            LATEX_RENDER_TELEMETRY: "1",
            TEST_ENGINE: renderEngineSchema.parse(
              engine ?? defaultRenderEngine,
            ),
            TEST_LATEXMK_MODE: mode ?? "-lualatex",
            TEST_PAGE_COUNT: String(pages),
            LATEX_REUSE_INPUT_CHECKS: workCache ? "1" : undefined,
            TEST_PROJECT_ROOT: join(work, "input"),
            TEST_SCRATCH: scratch,
            TEST_ENTRYPOINT_ABSOLUTE: join(work, "input", entrypoint),
          },
        });
        assert.match(
          stdout,
          /^RENDERER_METRIC stage=compile elapsed_seconds=\d+$/m,
        );
        assert.match(
          stdout,
          /^RENDERER_METRIC stage=pdfinfo elapsed_seconds=\d+$/m,
        );
        assert.doesNotMatch(stdout + stderr, /elapsed_seconds=99[89]/);
        assert.match(
          stdout,
          /^RENDERER_BOUNDARY stage=compile epoch_seconds=\d+ memory_peak_bytes=(?:\d+|unknown) oom_kill=/m,
        );
        assert.doesNotMatch(stdout, /epoch_seconds=0 memory_peak_bytes=999/);
        assert.equal(
          stdout.includes("stage=preview "),
          firstPreview !== "deferred",
        );
        assert.equal(
          stdout.includes("stage=svg_capture "),
          outputs.includes("svg"),
        );
        if (entrypoint === "result.tex")
          assert.deepEqual(
            JSON.parse(await readFile(join(root, "xref-checked"), "utf8")),
            ["--show-xref", join(root, "alias", inputPdf)],
          );
        if (outputs.includes("svg"))
          assert.equal(
            (await readdir(join(scratch, "svg-capture"))).includes("stale"),
            false,
          );
        assert.equal(
          stdout.includes("stage=svg_export "),
          outputs.includes("svg"),
        );
        assert.doesNotMatch(stdout, /RENDERER_CACHE_FALLBACK/);
        const checks = readFile(join(root, "media-checked"), "utf8");
        if (workCache === "warm")
          await assert.rejects(checks, { code: "ENOENT" });
        else assert.equal(await checks, "checked");
        assert.equal(
          await readFile(join(work, "output/result.pdf"), "utf8"),
          "%PDF-1.4\n",
        );
        assert.equal(
          (
            await stat(join(work, "output", "chapters", "section space"))
          ).isDirectory(),
          true,
        );
        assert.equal(
          (await stat(join(work, "output", "cafe\u0301"))).isDirectory(),
          true,
        );
        await assert.rejects(stat(join(work, "output", "external")), {
          code: "ENOENT",
        });
        if (entrypoint === "compile.tex") {
          const log = await readFile(join(work, "output/compile.log"), "utf8");
          assert.match(log, /renderer stdout/);
          assert.doesNotMatch(log, /TeX-owned log/);
        }
        const log = await readFile(join(work, "output/compile.log"), "utf8");
        assert.equal(log.includes("work cache used"), workCache === "warm");
        if (firstPreview === "deferred")
          assert.equal(
            await readFile(join(work, "output/.input-checks"), "utf8"),
            "1",
          );
        assert.deepEqual(
          (await readdir(join(work, "output/previews"))).sort(),
          firstPreview === "deferred" ? [] : ["page-1.png"],
        );
        assert.deepEqual(
          JSON.parse(
            await readFile(join(work, "output/.preview-info.json"), "utf8"),
          ),
          {
            ...(firstPreview === "deferred"
              ? { schemaVersion: 2, firstPage: "on-demand" }
              : { schemaVersion: 1 }),
            pages,
            dpi: 150,
            ...(pages === 3 && {
              pageSizes: [
                { width: 595.28, height: 841.89 },
                { width: 720, height: 360 },
                null,
              ],
            }),
          },
        );
        if (outputs.includes("svg"))
          assert.equal(
            await readFile(join(work, "output/result.synctex.gz"), "utf8"),
            "map",
          );
        // Besides the mirrored Source directories, the script leaves only
        // entries the Worker reserves room for on a fixed output quota.
        // latexmk is a stub here. It writes the PDF, the SyncTeX map, the log
        // and the engine's XDV or DVI file as this test lists them, so the
        // check covers what compile.sh keeps and not what TeX Live writes.
        const reserved = rendererStageOutputEntries(
          entrypoint,
          engine ?? defaultRenderEngine,
        ).map((entry) =>
          firstPreview === "deferred" && entry === "previews/page-1.png"
            ? ".input-checks"
            : // Without SVG the SyncTeX map keeps the entrypoint's name.
              entry === "result.synctex.gz" && !outputs.includes("svg")
              ? basename(entrypoint).replace(/\.[^.]*$/, ".synctex.gz")
              : entry,
        );
        const left = [];
        for (const entry of await readdir(join(work, "output"), {
          recursive: true,
        }))
          if (
            !(await stat(join(work, "input", entry)).then(
              (source) => source.isDirectory(),
              () => false,
            ))
          )
            left.push(entry);
        assert.deepEqual(
          left.filter((entry) => !reserved.includes(entry)),
          [],
        );
        for (const created of [
          "previews",
          ".preview-info.json",
          "compile.log",
          "result.pdf",
          firstPreview === "deferred" ? ".input-checks" : "previews/page-1.png",
        ])
          assert.equal(left.includes(created), true, created);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
  }

  it.each(["latex", "", "LuaLaTeX"])(
    "rejects unsupported engine %j before using the work directories",
    async (engine) => {
      assert.equal(renderEngineSchema.safeParse(engine).success, false);
      await assert.rejects(
        execute(
          "sh",
          [fileURLToPath(new URL("../renderer/compile.sh", import.meta.url))],
          {
            env: {
              ...process.env,
              LATEX_ENGINE: engine,
              LATEX_RENDER_STAGE: "pdf",
            },
          },
        ),
        { code: 78, stderr: "renderer: unsupported TeX engine\n" },
      );
    },
  );

  for (const status of [0, 1]) {
    it(`marks ambiguous SyncTeX placement unknown and checks the query exit status (${status})`, async () => {
      const root = await mkdtemp(
        join(tmpdir(), "renderer-synctex-regression-"),
      );
      try {
        const bin = join(root, "bin"),
          output = join(root, "svg"),
          metadata = join(root, "objects.meta");
        await writeFile(
          metadata,
          "OBJECT:1\nKIND:math\nSOURCE:main.tex\nLINE:5\nOBJECT:2\nKIND:math\nSOURCE:main.tex\nLINE:5\nOBJECT:3\nKIND:math\nSOURCE:main.tex\nLINE:6\nOBJECT:4\nKIND:math\nSOURCE:main.tex\nLINE:7\n",
        );
        await executable(join(bin, "pdfinfo"), "console.log('Pages: 4');");
        await executable(
          join(bin, "pdftocairo"),
          "import { writeFileSync } from 'node:fs'; writeFileSync(process.argv.at(-1), '<svg width=\"10pt\" height=\"10pt\"></svg>');",
        );
        await executable(
          join(bin, "synctex"),
          String.raw`
const args = process.argv;
if (!args.some((arg) => arg.includes('7:1:'))) {
  const lines = args.some((arg) => arg.includes('6:1:'))
    ? ['SyncTeX result begin', 'Page:4', 'x:25', 'y:60', 'SyncTeX result end']
    : ['SyncTeX result begin', 'Output:result.pdf', 'Page:2', 'x:10', 'y:100', 'W:200', 'Output:result.pdf', 'Page:3', 'x:70', 'y:190', 'W:300', 'SyncTeX result end'];
  process.stdout.write(lines.join('\n') + '\n');
}
process.exit(Number(process.env.TEST_SYNCTEX_STATUS));`,
        );
        const command = execute(
          "perl",
          [
            fileURLToPath(
              new URL("../renderer/export-svg.pl", import.meta.url),
            ),
            join(root, "capture.pdf"),
            metadata,
            join(root, "result.pdf"),
            output,
          ],
          {
            timeout: 10_000,
            env: {
              ...process.env,
              PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
              TEST_SYNCTEX_STATUS: String(status),
            },
          },
        );
        if (status !== 0) {
          await assert.rejects(command, /synctex query failed/);
        } else {
          await command;
          const manifest = JSON.parse(
            await readFile(join(output, "manifest.json"), "utf8"),
          ) as {
            schemaVersion: number;
            objects: Array<{
              placementStatus: string;
              page?: number;
              x?: number;
              y?: number;
              width: number;
              height: number;
            }>;
          };
          assert.equal(manifest.schemaVersion, 2);
          assert.deepEqual(
            manifest.objects.map(
              ({ placementStatus, page, x, y, width, height }) => ({
                placementStatus,
                page,
                x,
                y,
                width,
                height,
              }),
            ),
            [
              {
                placementStatus: "unknown",
                page: undefined,
                x: undefined,
                y: undefined,
                width: 10,
                height: 10,
              },
              {
                placementStatus: "unknown",
                page: undefined,
                x: undefined,
                y: undefined,
                width: 10,
                height: 10,
              },
              {
                placementStatus: "known",
                page: 4,
                x: 25,
                y: 50,
                width: 10,
                height: 10,
              },
              {
                placementStatus: "unknown",
                page: undefined,
                x: undefined,
                y: undefined,
                width: 10,
                height: 10,
              },
            ],
          );
        }
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
  }
});
