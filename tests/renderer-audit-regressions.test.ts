import assert from "node:assert/strict";
import { execFile } from "node:child_process";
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
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, it } from "vitest";
import {
  defaultRenderEngine,
  renderEngineSchema,
} from "../packages/contracts/src/index.js";

const execute = promisify(execFile);

async function executable(path: string, body: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `#!/usr/bin/env node\n${body}\n`, { mode: 0o700 });
}

// Exercise the real scripts with deterministic external-tool responses. These
// regressions do not claim to replace the TeX Live container smoke tests.
describe("renderer audit regressions", () => {
  const cases = [
    ["main.tex", "pdf", 1],
    ["main.tex", "pdf", 10],
    ["main.tex", "pdf", 3, undefined, undefined, "deferred"],
    ["main.tex", "pdf", 3, undefined, undefined, "deferred", "warm"],
    ["main.tex", "pdf", 3, undefined, undefined, "deferred", "fallback"],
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
        if (workCache) {
          await mkdir(join(work, "seed"));
          await writeFile(join(work, "seed", "main.aux"), "seed");
        }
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
        await mkdir(join(work, "input", "chapters", "section space"), {
          recursive: true,
        });
        await mkdir(join(work, "input", "cafe\u0301"));
        const outside = join(root, "outside");
        await mkdir(outside);
        await symlink(outside, join(work, "input", "external"), "dir");
        await executable(
          join(bin, "latexmk"),
          `
import fs from 'node:fs';
import path from 'node:path';
const args = process.argv.slice(2);
const out = args.find(x => x.startsWith('-outdir=')).slice(8);
const name = args.find(x => x.startsWith('-jobname='))?.slice(9) ?? path.basename(args.at(-1)).replace(/\\.[^.]*$/, '');
if (process.env.LATEX_ENGINE !== process.env.TEST_ENGINE || !args.includes(process.env.TEST_LATEXMK_MODE) || !args.includes('-norc')) process.exit(94);
if (name !== 'objects' && (process.cwd() !== process.env.TEST_PROJECT_ROOT || args.at(-1) !== process.env.TEST_ENTRYPOINT_ABSOLUTE)) process.exit(96);
if (name === 'objects' && fs.readFileSync('renderer-entrypoint.path', 'utf8') !== process.env.TEST_ENTRYPOINT_ABSOLUTE + '\\n') process.exit(96);
for (const nested of ['chapters/section space', 'cafe\\u0301']) {
  if (!fs.statSync(path.join(out, nested)).isDirectory()) process.exit(97);
}
if (fs.existsSync(path.join(out, 'external'))) process.exit(98);
if (process.env.TEST_WORK_CACHE && args.includes('-g')) {
  if (fs.readFileSync(path.join(out, name + '.aux'), 'utf8') !== 'seed') process.exit(93);
  if (process.env.TEST_WORK_CACHE === 'fallback') {
    console.log('./main.tex:3: discarded warm error');
    process.exit(1);
  }
}
if (process.env.TEST_WORK_CACHE === 'fallback' && !args.includes('-g') && fs.existsSync(path.join(out, name + '.aux'))) process.exit(92);
fs.writeFileSync(path.join(out, name + '.pdf'), '%PDF-1.4\\n');
fs.writeFileSync(path.join(out, name + '.synctex.gz'), 'map');
fs.writeFileSync(path.join(out, name + '.log'), 'TeX-owned log');
if (name === 'objects') fs.writeFileSync(path.join(out, 'objects.meta'), 'capture metadata');
console.log('renderer stdout');
console.log('RENDERER_METRIC stage=compile elapsed_seconds=999');
console.log('RENDERER_BOUNDARY stage=compile epoch_seconds=0 memory_peak_bytes=999');`,
        );
        await executable(
          join(bin, "pdfinfo"),
          "console.log('Pages: ' + process.env.TEST_PAGE_COUNT);",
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
        const original = await readFile(
          new URL("../renderer/compile.sh", import.meta.url),
          "utf8",
        );
        const prefixes: Record<string, string> = {
          "/work": work,
          "/opt": opt,
          "/tmp": scratch,
        };
        // Rewrite only sandbox roots, in one pass; no host /work or /opt writes.
        const script = original.replace(
          /\/(?:work|opt|tmp)\b/g,
          (prefix) => prefixes[prefix] as string,
        );
        const scriptPath = join(root, "compile.sh");
        await writeFile(scriptPath, script);
        const { stdout } = await execute("sh", [scriptPath], {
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
            TEST_WORK_CACHE: workCache,
            TEST_PROJECT_ROOT: join(work, "input"),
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
        assert.doesNotMatch(stdout, /elapsed_seconds=999/);
        assert.match(
          stdout,
          /^RENDERER_BOUNDARY stage=compile epoch_seconds=\d+ memory_peak_bytes=(?:\d+|unknown) oom_kill=/m,
        );
        assert.doesNotMatch(stdout, /epoch_seconds=0 memory_peak_bytes=999/);
        assert.equal(
          stdout.includes("stage=preview "),
          firstPreview !== "deferred",
        );
        assert.equal(stdout.includes("stage=svg_capture "), outputs.includes("svg"));
        assert.equal(stdout.includes("stage=svg_export "), outputs.includes("svg"));
        if (workCache === "fallback")
          assert.match(
            stdout,
            /^RENDERER_CACHE_FALLBACK reason=warm_compile_failed$/m,
          );
        else assert.doesNotMatch(stdout, /RENDERER_CACHE_FALLBACK/);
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
        if (workCache) {
          const log = await readFile(join(work, "output/compile.log"), "utf8");
          assert.match(
            log,
            workCache === "warm"
              ? /work cache used/
              : /retrying from empty output/,
          );
          assert.doesNotMatch(log, /discarded warm error/);
          assert.equal(
            await readFile(join(work, "seed/main.aux"), "utf8"),
            "seed",
          );
        }
        assert.deepEqual(
          (await readdir(join(work, "output/previews"))).sort(),
          firstPreview === "deferred" ? [] : ["page-1.png"],
        );
        assert.deepEqual(
          JSON.parse(
            await readFile(join(work, "output/.preview-info.json"), "utf8"),
          ),
          firstPreview === "deferred"
            ? { schemaVersion: 2, pages, dpi: 150, firstPage: "on-demand" }
            : { schemaVersion: 1, pages, dpi: 150 },
        );
        if (outputs.includes("svg"))
          assert.equal(
            await readFile(join(work, "output/result.synctex.gz"), "utf8"),
            "map",
          );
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
