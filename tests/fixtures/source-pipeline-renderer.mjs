// Deterministic renderer boundary for ordinary tests. This is NOT TeX/PDF E2E.
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import console from "node:console";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import process from "node:process";
import { setTimeout } from "node:timers/promises";
const [
  input,
  output,
  entrypoint,
  gate,
  mode = "all",
  pdfDirectory,
  svgExit = "0",
  previewPage = "0",
  lazyPreviews = "0",
  compileLogPath = "",
  draftPreview = "0",
] = process.argv.slice(2);
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=",
  "base64",
);
if (mode === "preview") {
  assert(
    (await readFile(join(pdfDirectory, "result.pdf"), "utf8")).startsWith(
      "%PDF-",
    ),
  );
  assert(Number(previewPage) >= 1 && Number(previewPage) <= 3);
  await mkdir(join(output, "previews"), { recursive: true });
  await writeFile(join(output, `previews/page-${previewPage}.png`), png);
  await writeFile(
    join(output, "compile.log"),
    "Preview deterministic fixture\n",
  );
  process.exit(0);
}
const source = await readFile(join(input, entrypoint), "utf8");
const compileLog = compileLogPath
  ? await readFile(compileLogPath, "utf8")
  : undefined;
console.log("RENDERER_METRIC stage=setup elapsed_seconds=0");
if (mode !== "svg" && Number(svgExit) !== 0) {
  await writeFile(
    join(output, "compile.log"),
    compileLog ?? "Deterministic PDF failure\n",
  );
  process.exit(Number(svgExit));
}
const pages = Number(/% pipeline-pages: ([1-3])/.exec(source)?.[1]);
assert.ok(pages >= 1 && pages <= 3);
if (gate) {
  let ready = false;
  for (let attempt = 0; attempt < 200; attempt++) {
    try {
      await stat(gate);
      ready = true;
      break;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    await setTimeout(50);
  }
  assert.ok(ready, "Gated renderer fixture was not released within 10 seconds");
}
if (mode === "svg") {
  assert(
    (await readFile(join(pdfDirectory, "result.pdf"), "utf8")).startsWith(
      "%PDF-",
    ),
  );
  await writeFile(
    join(output, "compile.log"),
    Number(svgExit) === 0
      ? "SVG deterministic fixture\n"
      : `/work/input/${entrypoint}:1: SVG deterministic fixture, exit ${svgExit}\n`,
  );
  console.log("RENDERER_METRIC stage=svg_capture elapsed_seconds=3");
  if (Number(svgExit) !== 0) process.exit(Number(svgExit));
  await mkdir(join(output, "svg/objects"), { recursive: true });
  await writeFile(
    join(output, "svg/manifest.json"),
    JSON.stringify({
      schemaVersion: 2,
      coordinateSystem: {
        unit: "pdf-point",
        origin: "top-left",
        xAxis: "right",
        yAxis: "down",
      },
      objects: [
        {
          id: 1,
          kind: "math",
          sourceFile: entrypoint,
          sourceLine: 1,
          artifact: "svg/objects/math-000001.svg",
          placementStatus: "unknown",
          width: 10,
          height: 10,
        },
      ],
    }),
  );
  await writeFile(
    join(output, "svg/objects/math-000001.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><path d="M0 0L1 1"/></svg>',
  );
  console.log("RENDERER_METRIC stage=svg_export elapsed_seconds=4");
  process.exit(0);
}
console.log("RENDERER_METRIC stage=compile elapsed_seconds=2");
console.log(
  "RENDERER_BOUNDARY stage=compile epoch_seconds=1714998840 memory_peak_bytes=4096 oom_kill=0 cpu_usage_usec=123 io_read_write_bytes=0:16 sampled_temporary_bytes=1024 sampled_memory_anon_file_shmem_bytes=128:256:64",
);
console.log("RENDERER_METRIC stage=pdfinfo elapsed_seconds=1");
await mkdir(join(output, "previews"), { recursive: true });
await writeFile(join(output, "result.pdf"), "%PDF-1.7\n" + source);
if (draftPreview === "1") {
  const jobname = basename(entrypoint, extname(entrypoint));
  await writeFile(
    join(output, `${jobname}.fdb_latexmk`),
    "Deterministic Draft seed\n",
  );
  await writeFile(join(output, `${jobname}.aux`), "deterministic-work-seed");
}
if (mode === "pdf")
  await writeFile(
    join(output, "result.synctex.gz"),
    "deterministic-synctex-fixture",
  );
await writeFile(
  join(output, "compile.log"),
  compileLog ??
    "Output written on result.pdf\nRENDERER_METRIC stage=preview elapsed_seconds=999\nRENDERER_BOUNDARY stage=preview epoch_seconds=0 memory_peak_bytes=0 oom_kill=0 cpu_usage_usec=0 io_read_write_bytes=0:0 sampled_temporary_bytes=0 sampled_memory_anon_file_shmem_bytes=0:0:0\n",
);
if (draftPreview === "1") {
  await writeFile(
    join(output, ".preview-info.json"),
    JSON.stringify({ schemaVersion: 2, pages, dpi: 150, firstPage: "on-demand" }),
  );
  process.exit(0);
}
if (lazyPreviews === "1")
  await writeFile(
    join(output, ".preview-info.json"),
    JSON.stringify({ schemaVersion: 1, pages, dpi: 150 }),
  );
for (let page = 1; page <= (lazyPreviews === "1" ? 1 : pages); page++)
  await writeFile(join(output, "previews", `page-${page}.png`), png);
