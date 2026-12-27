import { execFileSync, spawn } from "node:child_process";
import {
  chmod,
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import filesystem from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  directorySize,
  inspectLiveScopedOutput,
  inspectOutputTree,
  validateArtifacts,
} from "../apps/renderer-worker/src/artifact-validator.js";
import type { WorkerConfig } from "../apps/renderer-worker/src/config.js";
import {
  rendererRunArguments,
  type RendererStageOptions,
} from "../apps/renderer-worker/src/docker.js";
import {
  generateMetadata,
  observeRendererTelemetry,
} from "../apps/renderer-worker/src/metadata.js";
import {
  assertSourceDirectoriesFitOutput,
  listSourceDirectories,
  receiveRendererOutput,
  rendererOutputCommand,
  rendererOutputMount,
  rendererOutputMountFailure,
  rendererStageOutputEntries,
} from "../apps/renderer-worker/src/renderer-output.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

describe("renderer output resource limits", () => {
  const stages: [string, RendererStageOptions][] = [
    ["PDF", { mode: "pdf" }],
    ["SVG", { mode: "svg", pdfDirectory: "/fixture/pdf" }],
    ["preview", { mode: "preview", pdfDirectory: "/fixture/pdf", page: 2 }],
    [
      "inspection",
      {
        mode: "inspection",
        pdfDirectory: "/fixture/pdf",
        inspectionScript: ":",
      },
    ],
    [
      "document probe",
      { mode: "pdf", outputs: ["pdf"], deferFirstPreview: true },
    ],
  ];
  it.each(stages)(
    "keeps the %s inode budget distinct from output file and directory counts (argument fixture)",
    (name, stage) => {
      const id = `${name === "inspection" ? "inspect" : name === "document probe" ? "probe" : "job"}_${"f".repeat(32)}`;
      const base = {
        ...config("/fixture"),
        maxOutputBytes: 65_536,
        maxOutputFileCount: 7,
        maxOutputDirectoryCount: 3,
      };
      const args = (mode: WorkerConfig) =>
        rendererRunArguments(
          mode,
          id,
          "/fixture/input",
          "main.tex",
          ["pdf"],
          1,
          stage,
          undefined,
          "/fixture/staging",
        );
      expect(
        args(base).some(
          (arg) =>
            arg.startsWith("/work/output:") &&
            arg.includes("size=65536,nr_inodes=11"),
        ),
      ).toBe(true);
      const disk = args({
        ...base,
        outputDisk: { blocks: 16, inodes: 12, filesystem: "ext4" },
      });
      expect(disk).toContain("12");
      expect(disk).toContain("ef53");
      expect(args({ ...base, outputMonitored: true })).toContain(
        "type=bind,src=/fixture/staging,dst=/work/output",
      );
    },
  );
  it("sizes the tmpfs inode limit for the mirrored Source directories and keeps a fixed disk limit (argument fixture)", () => {
    const sourceDirectories = new Set([
      "chapters",
      "chapters/one",
      "figures",
      "styles",
    ]);
    const base = {
      ...config("/fixture"),
      maxOutputBytes: 65_536,
      maxOutputFileCount: 7,
      maxOutputDirectoryCount: 3,
    };
    const mirrored: WorkerConfig = {
      ...base,
      outputSourceDirectories: sourceDirectories,
    };
    expect(rendererOutputMount(base)).toMatch(/,size=65536,nr_inodes=11$/);
    expect(rendererOutputMount(mirrored)).toMatch(/,size=65536,nr_inodes=15$/);
    // The mount check inside the container expects the limit of the mount.
    expect(rendererOutputCommand(base, ["true"])[4]).toBe("11");
    expect(rendererOutputCommand(mirrored, ["true"])[4]).toBe("15");
    expect(
      rendererOutputCommand(
        {
          ...mirrored,
          outputDisk: { blocks: 16, inodes: 12, filesystem: "ext4" },
        },
        ["true"],
      )[4],
    ).toBe("12");
  });
  it.each([
    ["an ext4 volume or project quota", { filesystem: "ext4" }],
    ["an XFS project quota", { filesystem: "xfs" }],
  ] as const)(
    "refuses a Source whose mirrored directories would not leave %s room for the entries every PDF stage creates",
    (_name, disk) => {
      const reserved = rendererStageOutputEntries(
        "main.tex",
        "lualatex",
      ).length;
      // Twenty-six inodes hold the pool root, the stage directory and 24 entries.
      const fixed = (count: number, files = 20): WorkerConfig => ({
        ...config("/fixture"),
        maxOutputFileCount: files,
        maxOutputDirectoryCount: 4,
        outputDisk: { blocks: 16, inodes: files + 4 + 2, ...disk },
        outputSourceDirectories: new Set(
          Array.from({ length: count }, (_, index) => `directory-${index}`),
        ),
      });
      const fits = 24 - reserved;
      expect(() => {
        assertSourceDirectoriesFitOutput(fixed(fits), "main.tex", "lualatex");
      }).not.toThrow();
      for (const count of [fits + 1, 24, 25])
        expect(() => {
          assertSourceDirectoriesFitOutput(
            fixed(count),
            "main.tex",
            "lualatex",
          );
        }).toThrow(
          expect.objectContaining({
            code: "SOURCE_DIRECTORY_LIMIT",
            status: 422,
          }),
        );
      const unlisted = fixed(25);
      delete unlisted.outputSourceDirectories;
      expect(() => {
        assertSourceDirectoriesFitOutput(unlisted, "main.tex", "lualatex");
      }).not.toThrow();
      // Limits too small for any stage are not a property of the Source.
      expect(() => {
        assertSourceDirectoriesFitOutput(fixed(0, 1), "main.tex", "lualatex");
      }).not.toThrow();
    },
  );
  it("reserves the stage entries by the entrypoint's own file name", () => {
    expect(rendererStageOutputEntries("docs/Thesis.TeX", "lualatex")).toEqual([
      "previews",
      "previews/page-1.png",
      ".preview-info.json",
      "compile.log",
      "result.pdf",
      "result.synctex.gz",
      "Thesis.log",
      "Thesis.aux",
      "Thesis.fls",
      "Thesis.fdb_latexmk",
    ]);
  });
  it.each([
    ["lualatex", undefined],
    ["pdflatex", undefined],
    ["xelatex", "main.xdv"],
    ["uplatex", "main.dvi"],
    ["platex", "main.dvi"],
  ] as const)(
    "reserves the intermediate file that %s keeps beside the PDF",
    (engine, intermediate) => {
      const common = rendererStageOutputEntries("main.tex", "lualatex");
      expect(rendererStageOutputEntries("main.tex", engine)).toEqual(
        intermediate ? [...common, intermediate] : common,
      );
      // Twenty-six inodes hold the pool root, the stage directory and 24 entries.
      const fixed = (count: number): WorkerConfig => ({
        ...config("/fixture"),
        maxOutputFileCount: 20,
        maxOutputDirectoryCount: 4,
        outputDisk: { blocks: 16, inodes: 26, filesystem: "ext4" },
        outputSourceDirectories: new Set(
          Array.from({ length: count }, (_, index) => `directory-${index}`),
        ),
      });
      const fits = 24 - common.length - (intermediate ? 1 : 0);
      expect(() => {
        assertSourceDirectoriesFitOutput(fixed(fits), "main.tex", engine);
      }).not.toThrow();
      expect(() => {
        assertSourceDirectoriesFitOutput(fixed(fits + 1), "main.tex", engine);
      }).toThrow(
        expect.objectContaining({
          code: "SOURCE_DIRECTORY_LIMIT",
          status: 422,
        }),
      );
    },
  );
  it("does not apply the fixed-limit Source directory check to tmpfs, monitored or scoped output", () => {
    const outputSourceDirectories = new Set(
      Array.from({ length: 11 }, (_, index) => `directory-${index}`),
    );
    const base: WorkerConfig = {
      ...config("/fixture"),
      maxOutputFileCount: 7,
      maxOutputDirectoryCount: 3,
      outputSourceDirectories,
    };
    const scoped = {
      filesystem: "zfs",
      magic: "2fc12fc1",
      device: "1",
      inode: "2",
      workspaceInode: "3",
      directoryConfirmed: false,
      operatorStorage: false,
      filesystemId: { location: "/", source: "fixture" },
      quota: { kind: "none" },
    } as const;
    for (const backend of [
      base,
      { ...base, outputMonitored: true },
      { ...base, outputDisk: { blocks: 16, inodes: 12, scoped } },
    ] satisfies WorkerConfig[])
      expect(() => {
        assertSourceDirectoriesFitOutput(backend, "main.tex", "lualatex");
      }).not.toThrow();
  });
  it.each([
    ["tmpfs", null, false],
    ["tmpfs", "ef53 4096 16 9", false],
    ["tmpfs", "1021994 4096 0 9", false],
    ["tmpfs", "1021994 4096 16 10", false],
    ["tmpfs", "1021994 4096 16 9", true],
    ["disk", "ef53 4096 16 10", true],
    ["disk", "ef53 4096 16 100", false],
    ["xfs", "58465342 4096 16 10", true],
    ["xfs", "58465342 4096 16 100", false],
  ] as const)(
    "checks the %s mount before starting the renderer (%s)",
    async (mode, stats, ready) => {
      const root = await temporaryRoot();
      const output = join(root, "mounted-output");
      await mkdir(output);
      const stat = stats === null ? "exit 127" : `printf '%s\\n' '${stats}'`;
      await writeFile(join(root, "stat"), `#!/bin/sh\n${stat}\n`, {
        mode: 0o700,
      });
      const args = rendererOutputCommand(
        {
          ...config(root),
          maxOutputBytes: 65_536,
          maxOutputFileCount: 5,
          maxOutputDirectoryCount: 3,
          ...(mode !== "tmpfs" && {
            outputDisk: {
              blocks: 16,
              inodes: 10,
              filesystem: mode === "xfs" ? "xfs" : "ext4",
            },
          }),
        },
        [
          "/bin/sh",
          "-c",
          'printf started > "$1"',
          "fixture",
          join(root, "started"),
        ],
      );
      args[1] = (args[1] ?? "").replaceAll("/work/output", output);
      const child = spawn("/bin/sh", args, {
        env: {
          ...process.env,
          PATH: `${root}:${process.env.PATH ?? "/usr/bin:/bin"}`,
        },
        stdio: ["ignore", "pipe", "ignore"],
      });
      let stdout = "";
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        stdout += chunk;
      });
      const code = await new Promise((resolve, reject) => {
        child.once("error", reject).once("close", resolve);
      });
      if (ready) {
        expect(code).toBe(0);
        expect(await readFile(join(root, "started"), "utf8")).toBe("started");
      } else {
        expect(code).toBe(125);
        expect(stdout).toBe(stats === null ? "" : rendererOutputMountFailure);
        await expect(readFile(join(root, "started"))).rejects.toMatchObject({
          code: "ENOENT",
        });
      }
    },
  );

  it.each(["tmpfs", "disk"])(
    "streams complete %s output into the worker staging tree",
    async (mode) => {
      const root = await temporaryRoot(),
        source = join(root, "source"),
        staging = join(root, "staging");
      const file = "章 one/result.pdf",
        data = Buffer.alloc(130_001, 42);
      await mkdir(join(source, "章 one"), { recursive: true });
      await mkdir(staging);
      await writeFile(join(source, file), data);
      const exporter = spawn(
        "/usr/bin/perl",
        ["deploy/scripts/renderer-output.pl", source, mode],
        { stdio: ["ignore", "pipe", "inherit"] },
      );
      const exited = new Promise((resolve, reject) => {
        exporter.once("error", reject).once("close", resolve);
      });
      await expect(
        receiveRendererOutput(exporter.stdout, staging, {
          ...config(root),
          maxOutputBytes: data.length,
        }),
      ).resolves.toBe(true);
      expect(await exited).toBe(0);
      expect(await readFile(join(staging, file))).toEqual(data);
      if (mode === "disk") expect(await readdir(source)).toEqual([]);
    },
  );

  it("reclaims interrupted disk output with restricted child directory modes", async () => {
    const root = await temporaryRoot();
    const output = join(root, "previous");
    await mkdir(output);
    await writeFile(join(output, "partial.pdf"), "discard");
    await chmod(output, 0o500);
    const marker = execFileSync("/usr/bin/perl", [
      "deploy/scripts/renderer-output.pl",
      root,
      "reset",
    ]);
    expect(marker).toEqual(Buffer.alloc(13));
    expect(await readdir(root)).toEqual([]);
  });

  it.each([
    [
      "bytes",
      [record(2, "one", Buffer.alloc(5)), record(2, "two", Buffer.alloc(5))],
      "OUTPUT_LIMIT",
    ],
    [
      "files",
      [record(2, "one"), record(2, "two"), record(2, "three")],
      "OUTPUT_FILE_LIMIT",
    ],
    [
      "directories",
      [record(1, "one"), record(1, "two"), record(1, "three")],
      "OUTPUT_DIRECTORY_LIMIT",
    ],
    ["relative paths", [record(2, "../unrelated")], "UNSAFE_ARTIFACT"],
  ] as const)(
    "bounds %s before making output visible",
    async (_name, entries, code) => {
      const root = await temporaryRoot(),
        staging = join(root, "staging");
      await mkdir(staging);
      await expect(
        receiveRendererOutput(
          Readable.from([...entries, Buffer.alloc(13)]),
          staging,
          {
            ...config(root),
            maxOutputBytes: 8,
            maxOutputFileCount: 2,
            maxOutputDirectoryCount: 2,
          },
        ),
      ).rejects.toMatchObject({ code });
      expect(await readdir(staging)).toEqual([]);
      expect(await readdir(root)).toEqual(["staging"]);
    },
  );

  it("discards uncommitted output when a renderer stops during transfer", async () => {
    const root = await temporaryRoot(),
      staging = join(root, "staging");
    await mkdir(staging);
    const stream = new PassThrough();
    const received = receiveRendererOutput(stream, staging, config(root));
    await new Promise<void>((resolve) => {
      stream.write(record(2, "partial.pdf", Buffer.from("partial")), () =>
        resolve(),
      );
    });
    expect(await readdir(staging)).toEqual([]);
    stream.end();
    await expect(received).rejects.toMatchObject({ code: "UNSAFE_ARTIFACT" });
    expect(await readdir(root)).toEqual(["staging"]);
  });

  it("fails closed when the output tree cannot be read", async () => {
    await expect(
      directorySize("/definitely/missing/renderer-output"),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.skipIf(process.platform !== "linux")(
    "stops Monitoring enumeration as soon as file or directory limits are exceeded",
    async () => {
      const root = await temporaryRoot();
      const files = join(root, "files"),
        directories = join(root, "directories");
      await mkdir(files);
      await mkdir(directories);
      for (let index = 0; index < 40; index++) {
        await writeFile(join(files, String(index)), "1");
        await mkdir(join(directories, String(index)));
      }
      let reads = 0;
      const opendir = filesystem.opendir;
      const open = vi
        .spyOn(filesystem, "opendir")
        .mockImplementation(async (path, options) => {
          const dir = await opendir(path, options);
          const entries = dir[Symbol.asyncIterator]();
          dir[Symbol.asyncIterator] = async function* () {
            for await (const entry of entries) {
              reads++;
              yield entry;
            }
            return undefined;
          };
          return dir;
        });
      const list = vi.spyOn(filesystem, "readdir");
      syncBuiltinESMExports();
      const monitored: WorkerConfig = {
        ...config(root),
        outputMonitored: true,
      };
      try {
        await expect(
          inspectOutputTree({ ...monitored, maxOutputFileCount: 1 }, files),
        ).rejects.toMatchObject({ code: "OUTPUT_FILE_LIMIT" });
        expect(reads).toBe(2);
        reads = 0;
        await expect(
          inspectOutputTree(
            { ...monitored, maxOutputDirectoryCount: 1 },
            directories,
          ),
        ).rejects.toMatchObject({ code: "OUTPUT_DIRECTORY_LIMIT" });
        expect(reads).toBe(2);
        expect(open.mock.calls.map(([path]) => path)).toEqual([
          expect.stringMatching(/^\/proc\/self\/fd\/\d+$/),
          expect.stringMatching(/^\/proc\/self\/fd\/\d+$/),
        ]);
        expect(list).not.toHaveBeenCalled();
      } finally {
        list.mockRestore();
        open.mockRestore();
        syncBuiltinESMExports();
      }
    },
  );

  it.skipIf(process.platform === "win32")(
    "checks the same input PDF through the read-only alias, with a fallback for older workers",
    async () => {
      const root = await temporaryRoot();
      await mkdir(join(root, "input", "part one"), { recursive: true });
      const relative = "part one/1.pdf";
      await writeFile(join(root, "input", relative), "%PDF-1.7");
      const script = await readFile(
        new URL("../renderer/compile.sh", import.meta.url),
        "utf8",
      );
      const fragment = script
        .slice(
          script.indexOf("    xref_pdf="),
          script.indexOf("    if ! timeout -s TERM -k 2 10 qpdf"),
        )
        .replaceAll("/work/input", "input")
        .replaceAll("/mnt/input", "alias");
      const path = () =>
        execFileSync(
          "sh",
          [
            "-euc",
            `input_pdf=$1\n${fragment}\nprintf '%s' "$xref_pdf"`,
            "preflight",
            `input/${relative}`,
          ],
          { cwd: root, encoding: "utf8" },
        );
      expect(path()).toBe(`input/${relative}`);
      await symlink("input", join(root, "alias"));
      expect(path()).toBe(`alias/${relative}`);
      expect(script).toContain('qpdf --show-xref "$xref_pdf"');
    },
  );

  it.each([
    ["without a previews directory", false],
    ["with a previews directory", true],
  ])(
    "keeps mirrored Source directories %s outside the output directory limit",
    async (_name, sourcePreviews) => {
      const root = await temporaryRoot(),
        source = join(root, "input"),
        output = join(root, "output");
      const sourceDirectories = [
        "chapters",
        "chapters/第 1 章",
        "figures",
        "figures/raw",
        "styles",
        ...(sourcePreviews ? ["previews"] : []),
      ];
      for (const directory of sourceDirectories)
        await mkdir(join(source, directory), { recursive: true });
      await writeFile(join(source, "main.tex"), "fixture");
      await symlink(join(source, "figures"), join(source, "linked"));
      await mkdir(join(output, "previews"), { recursive: true });
      const script = await readFile(
        new URL("../renderer/compile.sh", import.meta.url),
        "utf8",
      );
      const prepare = script
        .slice(
          script.indexOf("prepare_output_dirs() {"),
          script.indexOf("prepare_output_dirs /work/output"),
        )
        .replaceAll("/work/input", source);
      execFileSync("sh", [
        "-euc",
        `${prepare}\nprepare_output_dirs "$1"`,
        "test",
        output,
      ]);

      const mirrored = await listSourceDirectories(source);
      expect([...mirrored].sort()).toEqual([...sourceDirectories].sort());
      expect((await readdir(output, { recursive: true })).sort()).toEqual(
        [...new Set([...sourceDirectories, "previews"])].sort(),
      );

      const limit = 3;
      const limits: WorkerConfig = {
        ...config(root),
        maxOutputDirectoryCount: limit,
        outputSourceDirectories: mirrored,
      };
      const received = async (name: string) => {
        const staging = join(root, name);
        await mkdir(staging);
        const exporter = spawn(
          "/usr/bin/perl",
          ["deploy/scripts/renderer-output.pl", output, "tmpfs"],
          { stdio: ["ignore", "pipe", "inherit"] },
        );
        const exited = new Promise((resolve, reject) => {
          exporter.once("error", reject).once("close", resolve);
        });
        try {
          return await receiveRendererOutput(exporter.stdout, staging, limits);
        } finally {
          await exited;
        }
      };
      // The build may add up to the configured number of its own directories.
      const created = [
        "svg",
        "svg/objects",
        "chapters/generated",
        "extra",
      ].slice(0, sourcePreviews ? limit : limit - 1);
      for (const [index, directory] of created.entries()) {
        await mkdir(join(output, directory));
        await expect(inspectOutputTree(limits, output)).resolves.toMatchObject({
          directoryCount:
            sourceDirectories.length + (sourcePreviews ? 0 : 1) + index + 1,
        });
      }
      await expect(
        inspectOutputTree({ ...limits, outputMonitored: true }, output),
      ).resolves.toBeDefined();
      await expect(received("at-limit")).resolves.toBe(true);
      expect(
        (await readdir(join(root, "at-limit"), { recursive: true })).sort(),
      ).toEqual((await readdir(output, { recursive: true })).sort());

      await mkdir(join(output, "figures/raw/over-limit"));
      await expect(inspectOutputTree(limits, output)).rejects.toMatchObject({
        code: "OUTPUT_DIRECTORY_LIMIT",
      });
      await expect(
        inspectOutputTree({ ...limits, outputMonitored: true }, output),
      ).rejects.toMatchObject({ code: "OUTPUT_DIRECTORY_LIMIT" });
      await expect(received("over-limit")).rejects.toMatchObject({
        code: "OUTPUT_DIRECTORY_LIMIT",
      });
      await rm(join(output, "figures/raw/over-limit"), { recursive: true });

      // Without the Source listing every output directory counts as before.
      await expect(
        inspectOutputTree(
          { ...config(root), maxOutputDirectoryCount: limit },
          output,
        ),
      ).rejects.toMatchObject({ code: "OUTPUT_DIRECTORY_LIMIT" });
    },
  );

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

  it.skipIf(process.platform !== "linux")(
    "counts logical sparse bytes during a scoped output scan (real filesystem)",
    async () => {
      const root = await temporaryRoot();
      await mkdir(join(root, "subdir"));
      const output = join(root, "subdir", "report.pdf");
      await writeFile(output, "");
      await truncate(output, 1024 * 1024);
      await expect(
        inspectLiveScopedOutput(
          { ...config(root), maxOutputBytes: 1024 },
          root,
          () => false,
        ),
      ).rejects.toMatchObject({ code: "OUTPUT_LIMIT" });
    },
  );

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

  it("bounds telemetry in bytes and discards partial or malformed samples", () => {
    const stream = new PassThrough();
    const read = observeRendererTelemetry(stream, {
      runtimeDigest: null,
      sourceTreeReused: true,
      datePolicyVersion: 2,
    });
    stream.write(
      "RENDERER_ENV locale=C.UTF-8 timezone=UTC\nRENDERER_INPUT_CHECKS warm\n",
    );
    stream.write(
      "RENDERER_METRIC stage=compile elapsed_seconds=9007199254740992\n",
    );
    stream.write("RENDERER_METRIC stage=setup elapsed_seconds=0\n");
    stream.write("RENDERER_RESOURCE\tsource\t../not-an-input\n");
    stream.write("RENDERER_RESOURCE\tsource\t" + "文".repeat(81) + "\n");
    for (let i = 0; i < 97; i++)
      stream.write(`RENDERER_RESOURCE\tsource\tfile${i}\n`);
    expect(read().recorderResources).toBeUndefined();
    stream.write("RENDERER_RESOURCES_END truncated=0\n");
    stream.write(
      "文".repeat(22000) +
        "\nRENDERER_METRIC stage=preview elapsed_seconds=999\n",
    );
    const report = read();
    expect(report).toMatchObject({
      conditions: { locale: "C.UTF-8", timeZone: "UTC", inputChecks: "warm" },
      telemetryTruncated: true,
      recorderResources: { truncated: true },
    });
    expect(report.recorderResources?.items).toHaveLength(96);
    expect(report.recorderResources?.items[0]?.path).toBe("file0");
    expect(report.runtimePhaseSeconds).toEqual({ setup: 0 });
  });

  it("matches exact recorder paths to the immutable inventory and reports bounds", async () => {
    const root = await temporaryRoot();
    const script = await readFile(
      new URL("../renderer/compile.sh", import.meta.url),
      "utf8",
    );
    const observer = script
      .slice(
        script.indexOf("observe_resources() {"),
        script.indexOf("record_stage() {"),
      )
      .replaceAll("/opt/renderer/resource-inventory.tsv", '"$2"');
    const recorder = join(root, "main.fls");
    const inventory = join(root, "inventory.tsv");
    const installed = "/opt/texlive/2026/texmf-dist/tex/latex/base/article.cls";
    const ambiguous = "/opt/texlive/2026/texmf-dist/tex/latex/two.sty";
    const unknown = "/usr/share/fonts/runtime-font.otf";
    await writeFile(
      inventory,
      [
        `${installed}\tlatex\t12345`,
        `${ambiguous}\tone\t1`,
        `${ambiguous}\ttwo\t2`,
      ].join("\n") + "\n",
    );
    const read = async (lines: string[]) => {
      await writeFile(recorder, lines.join("\n") + "\n");
      const stdout = execFileSync("sh", [
        "-euc",
        `
        LATEX_RENDER_TELEMETRY=1
        ${observer}
        observe_resources "$1" "$2"
      `,
        "test",
        recorder,
        inventory,
      ]);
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
        {
          scope: "source",
          path: "chapters/日本語 file.tex",
          state: "read",
          inventory: null,
        },
        ...[ambiguous, unknown].map((path) => ({
          scope: "runtime",
          path,
          state: "read",
          inventory: { state: "unknown" },
        })),
        {
          scope: "runtime",
          path: installed,
          state: "read",
          inventory: {
            state: "installed",
            packageId: "latex",
            texLiveRevision: "12345",
          },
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
    expect(byteBound).toMatchObject({
      truncated: true,
      items: countBound?.items.slice(0, 4),
    });
  });

  it("reports how many recorder paths dependencies.json leaves out", async () => {
    const root = await temporaryRoot();
    await writeFile(join(root, "compile.log"), "No structured error\n");
    const name = (i: number) => `file-${String(i).padStart(5, "0")}.tex`;
    await writeFile(
      join(root, "main.fls"),
      [
        ...Array.from(
          { length: 6_000 },
          (_, i) => `INPUT /work/input/${name(i)}`,
        ),
        // Repeated paths count once.
        `INPUT /work/input/${name(5_999)}`,
        ...Array.from(
          { length: 5_001 },
          (_, i) => `OUTPUT /work/output/${name(i)}`,
        ),
        "",
      ].join("\n"),
    );
    await generateMetadata(root, 0, 1024 * 1024, "main.tex");
    const dependencies = JSON.parse(
      await readFile(join(root, "dependencies.json"), "utf8"),
    ) as {
      inputs: string[];
      outputs: string[];
      inputsOmitted: number;
      outputsOmitted: number;
    };
    expect(dependencies.inputs).toHaveLength(5_000);
    expect(dependencies.inputs.at(-1)).toBe(name(4_999));
    expect(dependencies.inputsOmitted).toBe(1_000);
    expect(dependencies.outputs).toHaveLength(5_000);
    expect(dependencies.outputsOmitted).toBe(1);

    await writeFile(join(root, "main.fls"), `INPUT /work/input/${name(0)}\n`);
    await generateMetadata(root, 0, 1024 * 1024, "main.tex");
    expect(
      JSON.parse(await readFile(join(root, "dependencies.json"), "utf8")),
    ).toEqual({
      inputs: [name(0)],
      outputs: [],
      inputsOmitted: 0,
      outputsOmitted: 0,
    });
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
        inputsOmitted: 0,
        outputsOmitted: 0,
      });
      expect(diagnostics).toMatchObject({ errors: [{ file: entrypoint }] });
    },
  );
});

function record(kind: number, name: string, contents = Buffer.alloc(0)) {
  const path = Buffer.from(name),
    header = Buffer.alloc(13);
  header[0] = kind;
  header.writeUInt32BE(path.length, 1);
  header.writeBigUInt64BE(BigInt(contents.length), 5);
  return Buffer.concat([header, path, contents]);
}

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
