import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import {
  directorySize,
  inspectOutputTree,
  validateArtifacts,
} from "../apps/renderer-worker/src/artifact-validator.js";
import type { WorkerConfig } from "../apps/renderer-worker/src/config.js";
import {
  generateMetadata,
  observeRendererTelemetry,
} from "../apps/renderer-worker/src/metadata.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

describe("renderer output resource limits", () => {
  it("fails closed when the output tree cannot be read", async () => {
    await expect(
      directorySize("/definitely/missing/renderer-output"),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("stops scanning as soon as file or directory limits are exceeded", async () => {
    const root = await temporaryRoot();
    await writeFile(join(root, "one"), "1");
    await writeFile(join(root, "two"), "2");
    await expect(
      inspectOutputTree({ ...config(root), maxOutputFileCount: 1 }, root),
    ).rejects.toMatchObject({ code: "OUTPUT_FILE_LIMIT" });

    await mkdir(join(root, "first"));
    await mkdir(join(root, "second"));
    await expect(
      inspectOutputTree({ ...config(root), maxOutputDirectoryCount: 1 }, root),
    ).rejects.toMatchObject({ code: "OUTPUT_DIRECTORY_LIMIT" });
  });

  it("counts unknown renderer files toward the total byte limit", async () => {
    const root = await temporaryRoot();
    await writeFile(join(root, "compile.log"), "ok");
    await writeFile(join(root, "errors.json"), "{}");
    await writeFile(join(root, "dependencies.json"), "{}");
    await writeFile(join(root, "unrecognized.tmp"), "x".repeat(20));
    await expect(
      validateArtifacts({ ...config(root), maxOutputBytes: 10 }, root, false),
    ).rejects.toMatchObject({ code: "OUTPUT_LIMIT" });
  });

  it("publishes bounded host timeout diagnostics when the stopped container emitted no log", async () => {
    const root = await temporaryRoot();
    await generateMetadata(
      root,
      143,
      1024,
      "main.tex",
      "The renderer exceeded the overall job timeout",
    );
    expect(await readFile(join(root, "compile.log"), "utf8")).toContain(
      "overall job timeout",
    );
    const artifacts = await validateArtifacts(config(root), root, false);
    expect(artifacts.map((a) => a.path)).toContain("compile.log");
    expect(await readFile(join(root, "errors.json"), "utf8")).toContain(
      "overall job timeout",
    );
  });
  it("preserves an existing compile log and keeps successful artifacts strict", async () => {
    const root = await temporaryRoot();
    await writeFile(join(root, "compile.log"), "original diagnostic\n");
    await generateMetadata(root, 143, 1024, "main.tex", "overall timeout");
    expect(await readFile(join(root, "compile.log"), "utf8")).toBe(
      "original diagnostic\n",
    );
    const empty = await temporaryRoot();
    await generateMetadata(empty, 0, 1024);
    await expect(
      validateArtifacts(config(empty), empty, true),
    ).rejects.toBeDefined();
    await expect(readFile(join(empty, "compile.log"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
  it("reads compile logs and recorder metadata through an explicit byte cap", async () => {
    const root = await temporaryRoot();
    await writeFile(join(root, "compile.log"), "x".repeat(11));
    await writeFile(join(root, "main.fls"), "INPUT main.tex\n");
    await expect(generateMetadata(root, 1, 10)).rejects.toThrow(
      "Renderer metadata input exceeds limit",
    );
  });

  it("matches exact recorder paths to the immutable inventory and reports bounds", async () => {
    const root = await temporaryRoot();
    const script = await readFile(new URL("../renderer/compile.sh", import.meta.url), "utf8");
    const observer = script.slice(
      script.indexOf("observe_resources() {"),
      script.indexOf("record_stage() {"),
    ).replaceAll("/opt/renderer/resource-inventory.tsv", '"$2"');
    const recorder = join(root, "main.fls");
    const inventory = join(root, "inventory.tsv");
    const installed = "/opt/texlive/2026/texmf-dist/tex/latex/base/article.cls";
    const ambiguous = "/opt/texlive/2026/texmf-dist/tex/latex/two.sty";
    const unknown = "/usr/share/fonts/runtime-font.otf";
    await writeFile(inventory, [
      `${installed}\tlatex\t12345`,
      `${ambiguous}\tone\t1`,
      `${ambiguous}\ttwo\t2`,
    ].join("\n") + "\n");
    const read = async (lines: string[]) => {
      await writeFile(recorder, lines.join("\n") + "\n");
      const stdout = execFileSync("sh", ["-euc", `
        LATEX_RENDER_TELEMETRY=1
        ${observer}
        observe_resources "$1" "$2"
      `, "test", recorder, inventory]);
      const stream = Readable.from([stdout]);
      const telemetry = observeRendererTelemetry(stream);
      await new Promise<void>((resolve) => stream.once("end", resolve));
      return telemetry().recorderResources;
    };
    const records = [
      "PWD /work/input",
      "INPUT ./chapters/日本語 file.tex",
      "INPUT /work/input/chapters/日本語 file.tex",
      "INPUT /work/output/main.aux",
      "INPUT ../secret",
      "INPUT /opt/texlive/../secret",
      "OUTPUT /work/input/not-an-input",
      `INPUT ${ambiguous}`,
      `INPUT ${unknown}`,
      `INPUT ${installed}`, // last line, also the first inventory entry
    ];
    expect(await read(records)).toEqual({
      evidence: "tex_recorder_final_pass",
      truncated: false,
      items: [
        { scope: "source", path: "chapters/日本語 file.tex", state: "read", inventory: null },
        ...[ambiguous, unknown].map((path) => ({
          scope: "runtime", path, state: "read", inventory: { state: "unknown" },
        })),
        {
          scope: "runtime",
          path: installed,
          state: "read",
          inventory: { state: "installed", packageId: "latex", texLiveRevision: "12345" },
        },
      ],
    });
    expect(await read(["OUTPUT /work/output/main.aux"])).toBeUndefined();
    const countBound = await read([
      ...records,
      ...Array.from({ length: 100 }, (_, i) => `INPUT /work/input/data-${i}`),
    ]);
    expect(countBound?.items).toHaveLength(96);
    expect(countBound?.truncated).toBe(true);
    const byteBound = await read([...records, "OUTPUT " + "x".repeat(262_144)]);
    expect(byteBound).toMatchObject({ truncated: true, items: countBound?.items.slice(0, 4) });
  });

  it.each([
    ["thesis.tex", "thesis.fls"],
    ["docs/thesis.tex", "thesis.fls"],
    ["docs/THESIS.TEX", "THESIS.fls"],
  ])(
    "uses the recorder for entrypoint %s",
    async (entrypoint, recorderName) => {
      const root = await temporaryRoot();
      await writeFile(join(root, "compile.log"), "No structured error\n");
      await writeFile(join(root, "main.fls"), "INPUT /work/input/wrong.tex\n");
      await writeFile(
        join(root, recorderName),
        `INPUT /work/input/${entrypoint}\nOUTPUT /work/output/thesis.aux\n`,
      );
      await generateMetadata(root, 1, 1024, entrypoint);
      const dependencies: unknown = JSON.parse(
        await readFile(join(root, "dependencies.json"), "utf8"),
      );
      const diagnostics: unknown = JSON.parse(
        await readFile(join(root, "errors.json"), "utf8"),
      );
      expect(dependencies).toEqual({
        inputs: [entrypoint],
        outputs: ["thesis.aux"],
      });
      expect(diagnostics).toMatchObject({ errors: [{ file: entrypoint }] });
    },
  );
});

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "renderer-output-limit-"));
  roots.push(root);
  return root;
}

function config(storageRoot: string): WorkerConfig {
  return {
    databasePath: ":memory:",
    storageRoot,
    image: `sha256:${"0".repeat(64)}`,
    workerId: "worker_test",
    seccompProfile: "/tmp/seccomp.json",
    apparmorProfile: undefined,
    maxUploadBytes: 20 * 1024 * 1024,
    maxExtractedBytes: 100 * 1024 * 1024,
    maxFileCount: 500,
    maxZipEntries: 1_000,
    maxOutputBytes: 200 * 1024 * 1024,
    maxOutputFileCount: 2_000,
    maxOutputDirectoryCount: 200,
    maxLogBytes: 10 * 1024 * 1024,
    maxSvgObjects: 200,
    maxSvgBytes: 10 * 1024 * 1024,
    maxSvgTotalBytes: 100 * 1024 * 1024,
    svgConversionTimeoutSeconds: 120,
    containerUid: 10_000,
    containerGid: 10_000,
    jobTimeoutMs: 420_000,
  };
}
