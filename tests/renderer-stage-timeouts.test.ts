import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const execute = promisify(execFile);

async function executable(path: string, body: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `#!/usr/bin/env node\n${body}\n`, { mode: 0o700 });
}

describe("renderer stage timeout exit codes", () => {
  it.each([
    ["preflight-cleanup", "pdf", 1, "Cannot remove"],
    ["compile", "pdf", 81, "LaTeX compile timed out"],
    ["pdfinfo", "pdf", 82, "PDF preview inspection timed out"],
    ["preview", "pdf", 82, "PDF preview timed out"],
    ["preview", "pdf,svg", 0, "initial PNG preview unavailable"],
    ["preview-memory", "pdf,svg", 0, "initial PNG preview unavailable"],
    ["missing-preview", "pdf,svg", 0, "initial PNG preview unavailable"],
    ["blocked-preview", "pdf,svg", 0, "initial PNG preview unavailable"],
    ["valid-preview", "pdf,svg", 0, "stage=preview"],
    ["svg", "pdf,svg", 83, "SVG capture timed out"],
    ["svg-export", "pdf,svg", 83, "SVG conversion timed out"],
    ["memory", "pdf", 84, "memory limit exceeded"],
    ["memory-before-preview", "pdf,svg", 84, "memory limit exceeded"],
  ])(
    "handles %s for %s with stage exit %i",
    async (stage, outputs, code, message) => {
      const root = await mkdtemp(join(tmpdir(), "renderer-timeout-fixture-"));
      try {
        const work = join(root, "work");
        const opt = join(root, "opt");
        const scratch = join(root, "tmp");
        const bin = join(root, "bin");
        const cgroup = join(root, "cgroup");
        await mkdir(cgroup);
        await writeFile(join(cgroup, "memory.events"), "oom_kill 0\n");
        await writeFile(join(cgroup, "memory.peak"), "1048576\n");
        await mkdir(join(work, "input"), { recursive: true });
        await mkdir(scratch);
        if (stage === "preflight-cleanup") {
          // A directory must fail file cleanup, even without an input PDF.
          await mkdir(join(scratch, "pdf-info"));
          await writeFile(join(scratch, "pdf-xref"), "stale");
        }
        await mkdir(
          join(opt, "texlive/2026/texmf-var/luatex-cache/generic/names"),
          {
            recursive: true,
          },
        );
        await writeFile(join(work, "input/main.tex"), "fixture");
        await executable(
          join(bin, "timeout"),
          `import {spawnSync} from 'node:child_process';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
const args=process.argv.slice(2);
let i=0;
while (i<args.length && args[i].startsWith('-')) {
  if (args[i]==='-s'||args[i]==='-k') i+=2;
  else i++;
}
i++;
const command=args[i], commandArgs=args.slice(i+1);
const stage=process.env.TEST_TIMEOUT_STAGE;
if ((stage==='memory' && command==='latexmk') ||
    (stage==='preview-memory' && command==='pdftoppm') ||
    (stage==='memory-before-preview' && command==='pdfinfo')) {
  writeFileSync(join(process.env.TEST_CGROUP_ROOT,'memory.events'),'oom_kill 1\\n');
  if (stage!=='memory-before-preview') process.exit(137);
}
if ((stage==='compile' && command==='latexmk' && !commandArgs.includes('-jobname=objects')) ||
    (stage==='pdfinfo' && command==='pdfinfo') ||
    (stage==='preview' && command==='pdftoppm') ||
    (stage==='svg' && command==='latexmk' && commandArgs.includes('-jobname=objects')) ||
    (stage==='svg-export' && command.endsWith('/export-svg.pl')))
  process.exit(124);
const result=spawnSync(command,commandArgs,{stdio:'inherit',env:process.env});
process.exit(result.status??125);`,
        );
        await executable(
          join(bin, "latexmk"),
          `import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
const args=process.argv.slice(2);
const out=args.find(x=>x.startsWith('-outdir=')).slice(8);
const name=args.find(x=>x.startsWith('-jobname='))?.slice(9)??'main';
writeFileSync(join(out,name+'.pdf'),'%PDF-1.4\\n');
writeFileSync(join(out,name+'.synctex.gz'),'map');
if(name==='objects') writeFileSync(join(out,'objects.meta'),'capture metadata');`,
        );
        await executable(join(bin, "pdfinfo"), "console.log('Pages: 1');");
        await executable(
          join(bin, "pdftoppm"),
          `import {writeFileSync} from 'node:fs';
if (process.env.TEST_TIMEOUT_STAGE === 'memory-before-preview') process.exit(1);
if (process.env.TEST_TIMEOUT_STAGE === 'missing-preview') process.exit(0);
const png = Buffer.from('89504e470d0a1a0a', 'hex'), target = process.argv.at(-1);
if (target.endsWith('.pdf')) process.stdout.write(png);
else writeFileSync(target+'.png', png);`,
        );
        await executable(
          join(opt, "renderer/export-svg.pl"),
          "process.exit(0);",
        );
        const original = await readFile(
          new URL("../renderer/compile.sh", import.meta.url),
          "utf8",
        );
        const prefixes: Record<string, string> = {
          "/work": work,
          "/opt": opt,
          "/tmp": scratch,
          "/sys/fs/cgroup": cgroup,
        };
        const script = original.replace(
          /\/(?:work|opt|tmp)\b|\/sys\/fs\/cgroup/g,
          (prefix) => prefixes[prefix] as string,
        );
        const scriptPath = join(root, "compile.sh");
        await writeFile(scriptPath, script);
        const output = join(work, "output");
        if (stage === "blocked-preview")
          await mkdir(join(output, "previews/page-1.png"), { recursive: true });
        const render = execute("sh", [scriptPath], {
          timeout: 10_000,
          env: {
            ...process.env,
            PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
            LATEX_ENTRYPOINT: "main.tex",
            LATEX_OUTPUTS: outputs,
            ...(code === 0 || stage === "memory-before-preview"
              ? { LATEX_RENDER_STAGE: "pdf" }
              : {}),
            TEST_TIMEOUT_STAGE: stage,
            TEST_CGROUP_ROOT: cgroup,
          },
        });
        if (code === 0) {
          await render;
          expect(await readFile(join(output, "result.pdf"), "utf8")).toMatch(
            /^%PDF-/,
          );
          expect(
            JSON.parse(
              await readFile(join(output, ".preview-info.json"), "utf8"),
            ),
          ).toEqual(
            stage === "valid-preview"
              ? { schemaVersion: 1, pages: 1, dpi: 150 }
              : {
                  schemaVersion: 2,
                  pages: 1,
                  dpi: 150,
                  firstPage: "on-demand",
                },
          );
          if (stage === "valid-preview")
            expect(
              await readFile(join(output, "previews/page-1.png"), "hex"),
            ).toBe("89504e470d0a1a0a");
          expect(await readdir(join(output, "previews"))).toEqual(
            stage === "blocked-preview" || stage === "valid-preview"
              ? ["page-1.png"]
              : [],
          );
        } else await expect(render).rejects.toMatchObject({ code });
        if (stage === "preflight-cleanup") {
          const remaining = await readdir(scratch);
          expect(remaining).toContain("pdf-info");
          expect(remaining).not.toContain("pdf-xref");
        }
        expect(
          await readFile(join(work, "output/compile.log"), "utf8"),
        ).toContain(message);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  );
});
