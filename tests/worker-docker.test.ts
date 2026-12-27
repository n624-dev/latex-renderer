import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import filesystemSync from "node:fs";
import filesystem from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { RendererDatabase } from "@latex-renderer/database";
import { afterEach, describe, it, expect, vi } from "vitest";
import {
  assertDockerIsolation,
  assertRendererAdmission,
  dockerStopVerified,
  RendererDockerProbeInterrupted,
  RendererOutputProbeFailed,
  RendererOutputUnavailable,
  runDocker,
} from "../apps/renderer-worker/src/docker.js";
import { loadWorkerConfig } from "../apps/renderer-worker/src/config.js";
import { runRendererStage } from "../apps/renderer-worker/src/renderer-stage.js";
import * as rendererOutput from "../apps/renderer-worker/src/renderer-output.js";
const roots: string[] = [];
const effective = { byteLimitEffective: true, fileCountLimitEffective: true };
// Admission calls the strict check, a stage the one that tolerates a delayed
// read. A module spy does not reach calls inside the module itself.
function mockOutputLimits(
  set: (spy: ReturnType<typeof spyOnLimits>) => unknown,
) {
  const spies = [
    spyOnLimits("assertRendererOutputDisk"),
    spyOnLimits("readOutputLimits"),
  ];
  spies.forEach(set);
  return () => {
    spies.forEach((spy) => spy.mockRestore());
  };
}
function spyOnLimits(name: "assertRendererOutputDisk" | "readOutputLimits") {
  return vi.spyOn(rendererOutput, name as "assertRendererOutputDisk");
}
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
function rendererEnvironment(root: string) {
  vi.stubEnv("DATABASE_PATH", join(root, "renderer.db"));
  vi.stubEnv("STORAGE_ROOT", root);
  vi.stubEnv("RENDERER_SECCOMP_PROFILE", join(root, "seccomp.json"));
  vi.stubEnv("RENDERER_IMAGE", `sha256:${"a".repeat(64)}`);
  vi.stubEnv("RENDERER_APPARMOR_PROFILE", "");
  vi.stubEnv("RENDERER_OUTPUT_MODE", "tmpfs");
  return loadWorkerConfig();
}
async function fixture(body: string) {
  const root = await mkdtemp(join(tmpdir(), "worker-docker-cli-"));
  roots.push(root);
  const bin = join(root, "bin"),
    calls = join(root, "calls");
  await mkdir(bin);
  await writeFile(
    join(bin, "docker"),
    `#!${process.execPath}\nimport {appendFileSync} from 'node:fs';appendFileSync(${JSON.stringify(calls)},JSON.stringify(process.argv.slice(2))+'\\n');${body}`,
    { mode: 0o755 },
  );
  await chmod(join(bin, "docker"), 0o755);
  vi.stubEnv("PATH", `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`);
  return { root, calls };
}
describe.skipIf(process.platform === "win32")(
  "bounded Docker daemon commands",
  () => {
    it.each(["", "No such image", "Renderer output limits unavailable"])(
      "keeps output admission after Docker exits 125 without a stage response (%j)",
      async (message) => {
        const f = await fixture(`
          if (process.argv[2] === 'run') {
            process.stderr.write(${JSON.stringify(message)});
            process.exitCode = 125;
          }
        `);
        const config = rendererEnvironment(f.root);
        const report = vi.fn();
        config.outputVerificationFailed = report;
        const database = new RendererDatabase(config.databasePath);
        try {
          database.migrate();
          await expect(
            runRendererStage(
              database,
              config,
              { id: "job_launch", lease_generation: 1, entrypoint: "main.tex" },
              f.root,
              join(f.root, "staging"),
              { mode: "preview", page: 2, pdfDirectory: f.root },
              5_000,
              { owns: () => true },
            ),
          ).resolves.toMatchObject({
            exitCode: 125,
            stderr: message,
            timedOut: false,
          });
          expect(report).not.toHaveBeenCalled();
        } finally {
          database.close();
        }
      },
    );

    it("reports a mount check failure from the stage output stream", async () => {
      const f = await fixture(`
        if (process.argv[2] === 'run') {
          process.stdout.write(${JSON.stringify(rendererOutput.rendererOutputMountFailure)});
          process.exitCode = 125;
        }
      `);
      const config = rendererEnvironment(f.root);
      const report = vi.fn();
      config.outputVerificationFailed = report;
      const database = new RendererDatabase(config.databasePath);
      try {
        database.migrate();
        await expect(
          runRendererStage(
            database,
            config,
            { id: "job_mount", lease_generation: 1, entrypoint: "main.tex" },
            f.root,
            join(f.root, "staging"),
            { mode: "preview", page: 2, pdfDirectory: f.root },
            5_000,
            { owns: () => true },
          ),
        ).rejects.toBeInstanceOf(RendererOutputUnavailable);
        expect(report).toHaveBeenCalledExactlyOnceWith(
          "The renderer stage could not verify its output mount",
        );
      } finally {
        database.close();
      }
    });

    it.each(["success", "failure", "cancel", "timeout"])(
      "reclaims the exact disk workspace on %s after Docker is checked (mocked daemon and quota)",
      async (outcome) => {
        const f = await fixture(`
        const args = process.argv.slice(2);
        if (args[0] === 'run') {
          const { writeFileSync } = await import('node:fs');
          const binding = args.find(arg => arg.includes('dst=/work/output'));
          const dir = binding.match(/src=([^,]+)/)[1];
          if (args.includes('latex-renderer.output-cleanup=1')) {
            const { unlinkSync } = await import('node:fs');
            unlinkSync(dir + '/partial');
            process.stdout.write(Buffer.alloc(13));
          } else {
            writeFileSync(dir + '/partial', 'scratch');
            if (${JSON.stringify(outcome)} === 'success' || ${JSON.stringify(outcome)} === 'failure') {
              process.stdout.write(Buffer.alloc(13));
              process.exitCode = ${outcome === "success" ? 0 : 1};
            } else setInterval(() => {}, 1000);
          }
        }
      `);
        const config = rendererEnvironment(f.root),
          database = new RendererDatabase(config.databasePath);
        database.migrate();
        const pool = join(f.root, "pool"),
          staging = join(f.root, "staging");
        await mkdir(pool);
        await mkdir(staging);
        delete config.outputTmpfs;
        config.outputDisk = { pool, blocks: 5, inodes: 8 };
        const restoreLimits = mockOutputLimits((spy) =>
          spy.mockReturnValue(effective),
        );
        const job = `job_${"a".repeat(32)}`;
        try {
          const result = await runRendererStage(
            database,
            config,
            { id: job, lease_generation: 9, entrypoint: "main.tex" },
            f.root,
            staging,
            { mode: "inspection", pdfDirectory: f.root, inspectionScript: ":" },
            outcome === "timeout" ? 150 : 5000,
            { owns: () => outcome !== "cancel" },
          );
          expect(result.timedOut).toBe(outcome === "timeout");
          const calls = (await readFile(f.calls, "utf8"))
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line) as string[]);
          const cleanup = calls.findIndex((args) =>
            args.includes("latex-renderer.output-cleanup=1"),
          );
          const name = `latex-render-${job}-inspect-g9`;
          expect(calls[cleanup]).toContain(
            `type=bind,src=${join(pool, name)},dst=/work/output,bind-recursive=disabled`,
          );
          expect(
            calls
              .slice(0, cleanup)
              .some((args) => args.includes(`name=^${name}$`)),
          ).toBe(true);
          await expect(readdir(pool)).resolves.toEqual([]);
        } finally {
          restoreLimits();
          database.close();
        }
      },
    );
    it("invalidates admission when a readable, verified pool refuses writes", async () => {
      const f = await fixture("");
      const config = rendererEnvironment(f.root);
      const pool = join(f.root, "pool");
      await mkdir(pool);
      config.outputDisk = { pool, blocks: 5, inodes: 8 };
      const restoreLimits = mockOutputLimits((spy) =>
        spy.mockReturnValue(effective),
      );
      const mkdirSync = filesystemSync.mkdirSync;
      const readOnly = vi
        .spyOn(filesystemSync, "mkdirSync")
        .mockImplementation((path, options) => {
          if (String(path).startsWith(pool + "/"))
            throw Object.assign(new Error("Read-only file system"), {
              code: "EROFS",
            });
          return mkdirSync(path, options);
        });
      syncBuiltinESMExports();
      const report = vi.fn();
      config.outputVerificationFailed = report;
      const database = new RendererDatabase(config.databasePath);
      database.migrate();
      try {
        expect(await readdir(pool)).toEqual([]);
        await expect(
          runRendererStage(
            database,
            config,
            { id: "job_storage", lease_generation: 7, entrypoint: "main.tex" },
            f.root,
            f.root,
            { mode: "inspection", pdfDirectory: f.root, inspectionScript: ":" },
            5_000,
            { owns: () => true },
          ),
        ).rejects.toThrow("Could not prepare renderer output workspace");
        expect(report).toHaveBeenCalledExactlyOnceWith(
          expect.stringContaining("Read-only file system"),
        );
        await expect(assertRendererAdmission(config)).rejects.toThrow(
          "Could not prepare renderer output workspace",
        );
      } finally {
        database.close();
        readOnly.mockRestore();
        syncBuiltinESMExports();
        restoreLimits();
      }
    });

    it("stops the exact stage when managed enforcement is lost after startup", async () => {
      const f = await fixture(
        "if(process.argv[2]==='run')setInterval(()=>{},1000)",
      );
      const config = rendererEnvironment(f.root);
      const pool = join(f.root, "pool");
      config.outputDisk = { pool, blocks: 5, inodes: 8 };
      await mkdir(pool);
      const restoreLimits = mockOutputLimits((spy) =>
        spy.mockReturnValueOnce(effective).mockImplementation(() => {
          throw new Error("Project enforcement disabled");
        }),
      );
      const report = vi.fn();
      config.outputVerificationFailed = report;
      const database = new RendererDatabase(config.databasePath);
      database.migrate();
      try {
        await expect(
          runRendererStage(
            database,
            config,
            { id: "job_quota", lease_generation: 11, entrypoint: "main.tex" },
            f.root,
            f.root,
            { mode: "inspection", pdfDirectory: f.root, inspectionScript: ":" },
            3_000,
            { owns: () => true },
          ),
        ).rejects.toThrow("Project enforcement disabled");
        expect(report).toHaveBeenCalledOnce();
        expect(await readFile(f.calls, "utf8")).toContain(
          '["stop","--time","2","latex-render-job_quota-inspect-g11"]',
        );
        await expect(readdir(pool)).resolves.toEqual([]);
      } finally {
        database.close();
        restoreLimits();
      }
    }, 5_000);

    it.each(["inspection", "probe", "preview"] as const)(
      "mounts an aggregate byte ceiling for a disk worker's %s stage",
      async (stage) => {
        const f = await fixture(`
          const args = process.argv.slice(2);
          if (args[0] === 'run') {
            const size = Number(args.find(arg => arg.startsWith('/work/output:'))?.match(/size=(\\d+)/)?.[1] ?? args[args.indexOf('renderer') + 1]);
            // Model two separate 3 MiB allocations against the mounted capacity.
            let used = 0;
            for (const bytes of [3 * 1024 ** 2, 3 * 1024 ** 2]) {
              if (used + bytes > size) break;
              used += bytes;
            }
            process.stderr.write(String(used));
            process.stdout.write(Buffer.alloc(13));
          }
        `);
        const config = rendererEnvironment(f.root);
        delete config.outputTmpfs;
        config.maxOutputBytes = 4 * 1024 ** 2;
        config.outputDisk = { pool: f.root, blocks: 200 * 256, inodes: 50 };
        const verified = vi
          .spyOn(rendererOutput, "assertRendererOutputDisk")
          .mockReturnValue({
            byteLimitEffective: true,
            fileCountLimitEffective: true,
          });
        const database = new RendererDatabase(config.databasePath);
        database.migrate();
        try {
          const options =
            stage === "preview"
              ? { mode: "preview" as const, page: 1, pdfDirectory: f.root }
              : stage === "probe"
                ? { mode: "pdf" as const, deferFirstPreview: true }
                : {
                    mode: "inspection" as const,
                    pdfDirectory: f.root,
                    inspectionScript: ":",
                  };
          const result = await runRendererStage(
            database,
            config,
            { id: "job_small", lease_generation: 2, entrypoint: "main.tex" },
            f.root,
            join(f.root, "staging"),
            options,
            5_000,
            { owns: () => true },
          );
          expect(result.stderr).toBe(String(3 * 1024 ** 2));
          expect(await readFile(f.calls, "utf8")).toContain("size=4194304,");
        } finally {
          verified.mockRestore();
          database.close();
        }
      },
    );

    it("bounds a nonresponsive Docker CLI", async () => {
      await fixture("setInterval(()=>{},1000)");
      await expect(runDocker(["info"], 50)).rejects.toThrow("timed out");
    });
    it("bounds a flooding Docker response", async () => {
      await fixture("process.stdout.write('a'.repeat(2*1024*1024))");
      await expect(runDocker(["info"])).rejects.toThrow("exceeds limit");
    });
    it.each([true, false])(
      "requires an output probe response before render admission (%s)",
      async (ready) => {
        const f = await fixture(`
        if (process.argv[4] === '{{json .SecurityOptions}}') console.log('rootless');
        else if (process.argv[4] === '{{.MemoryLimit}} {{.SwapLimit}}') console.log('true true');
        else if (process.argv[2] === 'run' && ${ready}) process.stdout.write(Buffer.alloc(13));
      `);
        const config = rendererEnvironment(f.root);
        await assertDockerIsolation(config);
        const probe = assertRendererAdmission(config);
        if (ready) await expect(probe).resolves.toBeUndefined();
        else
          await expect(probe).rejects.toThrow("required for render admission");
        const calls = (await readFile(f.calls, "utf8"))
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as string[]);
        expect(calls.at(-1)).toContain("--tmpfs");
        expect(calls.at(-1)).toContain("never");
      },
    );
    it.each(["tmpfs", "monitoring"])(
      "runs the %s admission command with the shipped AppArmor executable rules",
      async (mode) => {
        const f = await fixture(`
        if (process.argv[2] === "run") {
          const { spawnSync } = await import("node:child_process");
          const args = process.argv.slice(process.argv.indexOf("--entrypoint") + 3);
          const root = process.env.PATH.split(":")[0] + "/..";
          args[1] = args[1].replaceAll("/work/output", root + "/probe")
            .replaceAll("/opt/renderer/compile.sh", root + "/compile");
          const result = spawnSync("/bin/sh", args, { env: { PATH: root + "/bin" } });
          process.stdout.write(result.stdout ?? "");
          process.stderr.write(result.stderr ?? "");
          process.exitCode = result.status ?? 1;
        }
      `);
        const profile = await readFile(
          "deploy/security/latex-renderer.apparmor",
          "utf8",
        );
        for (const executable of ["/bin/sh", "/usr/bin/perl", "/usr/bin/stat"])
          expect(profile).toContain(`${executable} rix,`);
        expect(profile).not.toMatch(/^\s+\/(?:usr\/)?bin\/rm\s/m);
        await mkdir(join(f.root, "probe"));
        await writeFile(join(f.root, "compile"), "", { mode: 0o700 });
        await writeFile(
          join(f.root, "bin/stat"),
          "#!/bin/sh\nprintf '%s\\n' '1021994 4096 16 9'\n",
          { mode: 0o700 },
        );
        const config = {
          ...rendererEnvironment(f.root),
          apparmorProfile: "latex-renderer",
          maxOutputBytes: 65_536,
          maxOutputFileCount: 5,
          maxOutputDirectoryCount: 3,
          ...(mode === "monitoring" && { outputMonitored: true as const }),
        };
        await expect(assertRendererAdmission(config)).resolves.toBeUndefined();
        const calls = await readFile(f.calls, "utf8");
        expect(calls).toContain("apparmor=latex-renderer");
        expect(await readdir(join(f.root, "probe"))).toEqual([]);
      },
    );
    it.each([
      [
        "",
        "Docker daemon temporarily unavailable",
        RendererDockerProbeInterrupted,
      ],
      [
        "",
        "Renderer output limits unavailable",
        RendererDockerProbeInterrupted,
      ],
      [
        rendererOutput.rendererOutputMountFailure,
        "Renderer output limits unavailable",
        RendererOutputProbeFailed,
      ],
    ] as const)(
      "classifies probe failures from stdout %j and stderr %j",
      async (stdout, message, failure) => {
        const f = await fixture(`
        if (process.argv[2] === 'run') {
          process.stdout.write(${JSON.stringify(stdout)});
          process.stderr.write(${JSON.stringify(message)});
          process.exitCode = 125;
        }
      `);
        await expect(
          assertRendererAdmission(rendererEnvironment(f.root)),
        ).rejects.toBeInstanceOf(failure);
      },
    );

    it("releases the renderer slot after a failed staging write during streamed output", async () => {
      const f = await fixture(`
        const args = process.argv.slice(2);
        if (args[0] === 'run') {
          const pending = args.includes('many-chunks');
          const bytes = pending ? 1024 * 1024 : 1;
          const name = Buffer.from('result.pdf'), header = Buffer.alloc(13);
          header[0] = 2;
          header.writeUInt32BE(name.length, 1);
          header.writeBigUInt64BE(BigInt(bytes), 5);
          process.stdout.write(Buffer.concat([header, name]));
          const chunk = Buffer.alloc(pending ? 65536 : 1, 42);
          let remaining = bytes;
          function send() {
            if (remaining === 0) return process.stdout.end(Buffer.alloc(13));
            remaining -= chunk.length;
            process.stdout.write(chunk, send);
          }
          send();
        }
      `);
      const config = rendererEnvironment(f.root),
        database = new RendererDatabase(config.databasePath);
      database.migrate();
      const staging = join(f.root, "staging");
      await mkdir(staging);
      const launch = (id: string, marker: string) =>
        runRendererStage(
          database,
          config,
          { id, lease_generation: 1, entrypoint: "main.tex" },
          f.root,
          staging,
          {
            mode: "inspection",
            pdfDirectory: f.root,
            inspectionScript: ":",
            inspectionArguments: [marker],
          },
          10_000,
          { owns: () => true },
        );
      const open = filesystem.open;
      let writes = 0;
      const injected = vi
        .spyOn(filesystem, "open")
        .mockImplementation(async (...args) => {
          const file = await open(...args);
          if (String(args[0]).endsWith("/result.pdf")) {
            const write = file.writeFile.bind(file);
            file.writeFile = async (...input) => {
              if (++writes === 2)
                throw Object.assign(new Error("Staging device is full"), {
                  code: "ENOSPC",
                });
              return write(...input);
            };
          }
          return file;
        });
      syncBuiltinESMExports();
      try {
        await expect(launch("job_first", "many-chunks")).rejects.toMatchObject({
          code: "ENOSPC",
        });
        expect(writes).toBe(2);
        const calls = await readFile(f.calls, "utf8");
        expect(calls).toContain("name=^latex-render-job_first-inspect-g1$");
        await expect(launch("job_next", "small")).resolves.toMatchObject({
          exitCode: 0,
        });
        expect(await readFile(join(staging, "result.pdf"))).toEqual(
          Buffer.from([42]),
        );
      } finally {
        injected.mockRestore();
        syncBuiltinESMExports();
        database.close();
      }
    }, 5_000);
    it("stops a monitored renderer when the live output scan finds it over budget", async () => {
      const f = await fixture(`
        if (process.argv[2] === 'run') {
          const {writeFileSync} = await import('node:fs');
          const mount = process.argv.find(value => value.endsWith(',dst=/work/output'));
          const path = mount.split(',')[1].slice(4);
          writeFileSync(path + '/sample.txt', 'ninebytes');
          setInterval(() => {}, 1000);
        }
      `);
      const config = {
        ...rendererEnvironment(f.root),
        outputMonitored: true as const,
        maxOutputBytes: 8,
      };
      delete config.outputTmpfs;
      const database = new RendererDatabase(config.databasePath);
      database.migrate();
      const staging = join(f.root, "staging");
      await mkdir(staging);
      try {
        await expect(
          runRendererStage(
            database,
            config,
            {
              id: "job_monitored",
              lease_generation: 1,
              entrypoint: "main.tex",
            },
            f.root,
            staging,
            { mode: "inspection", pdfDirectory: f.root, inspectionScript: ":" },
            10_000,
            { owns: () => true },
          ),
        ).rejects.toMatchObject({ code: "OUTPUT_LIMIT" });
        expect(await readFile(f.calls, "utf8")).toContain(
          "name=^latex-render-job_monitored-inspect-g1$",
        );
      } finally {
        database.close();
      }
    });
    it.each(["renderer", "helper", "persistent"])(
      "retains the exported SVG across transient removal checks (%s)",
      async (failure) => {
        const f = await fixture(`
        import {existsSync,writeFileSync,unlinkSync} from "node:fs";
        const args=process.argv.slice(2);
        const marker=process.argv[1]+".helper";
        const failed=process.argv[1]+".failed";
        if(args[0]==="run"){
          const dir=args.find(arg=>arg.includes("dst=/work/output")).match(/src=([^,]+)/)[1];
          if(args.includes("latex-renderer.output-cleanup=1")){
            unlinkSync(dir+"/scratch");
            writeFileSync(marker,"");
          }else writeFileSync(dir+"/scratch","");
          process.stdout.write(Buffer.alloc(13));
        }
        if(args[0]==="ps" && (existsSync(marker) === ${failure !== "renderer"}) && (${failure === "persistent"} || !existsSync(failed))){
          writeFileSync(failed,"");
          console.error("private /work/path");
          process.exitCode=1;
        }
      `);
        const config = rendererEnvironment(f.root);
        const database = new RendererDatabase(config.databasePath);
        database.migrate();
        const pool = join(f.root, "pool"),
          staging = join(f.root, "staging");
        await mkdir(pool);
        await mkdir(staging);
        delete config.outputTmpfs;
        config.outputDisk = { pool, blocks: 5, inodes: 8 };
        const restore = mockOutputLimits((spy) =>
          spy.mockReturnValue(effective),
        );
        try {
          const result = runRendererStage(
            database,
            config,
            { id: "job_svg", lease_generation: 1, entrypoint: "main.tex" },
            f.root,
            staging,
            { mode: "svg", pdfDirectory: f.root },
            10_000,
            { owns: () => true },
          );
          if (failure === "persistent") {
            await expect(result).rejects.toMatchObject({
              details: {
                stage: "svg",
                exitCode: 0,
                transfer: "complete",
                helper: true,
                helperResult: "complete",
                operation: "container_list",
                attempts: 3,
              },
            });
            expect(await readdir(pool)).toHaveLength(1);
          } else {
            await expect(result).resolves.toMatchObject({
              exitCode: 0,
              timedOut: false,
            });
            expect(await readdir(pool)).toEqual([]);
          }
          const calls = (await readFile(f.calls, "utf8"))
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line) as string[]);
          expect(calls.filter((args) => args[0] === "run")).toHaveLength(2);
          expect(
            calls.filter((args) =>
              args.includes("latex-renderer.output-cleanup=1"),
            ),
          ).toHaveLength(1);
          expect(calls.filter((args) => args[0] === "ps")).toHaveLength(
            failure === "persistent" ? 4 : 3,
          );
          expect(
            calls.some((args) => args[0] === "kill" || args[0] === "stop"),
          ).toBe(false);
        } finally {
          restore();
          database.close();
        }
      },
    );
    it("verifies the exact name and rejects a still-present container", async () => {
      const f = await fixture(
        "if(process.argv[2]==='ps')console.log('abcdef123456');if(process.argv[2]==='inspect')console.log('running');",
      );
      const name = "latex-render-job_fixture-g1";
      await expect(dockerStopVerified(name)).rejects.toThrow(
        /could not be stopped: .*\(state=running\)/,
      );
      const calls = (await readFile(f.calls, "utf8"))
        .trim()
        .split("\n")
        .map((v) => JSON.parse(v) as string[]);
      expect(calls[2]).toEqual(["ps", "-aq", "--filter", `name=^${name}$`]);
      expect(calls[3]).toEqual(["rm", "--force", name]);
      expect(
        calls.every(
          (call) => call.includes(name) || call.includes(`name=^${name}$`),
        ),
      ).toBe(true);
    });
    it.each(["latex-render-job_fixture-g1", "abcdef123456"])(
      "confirms eventual auto-removal for exact identifier %s",
      async (identifier) => {
        const f = await fixture("process.exit(0)");
        // Install a deterministic daemon response sequence with a private counter.
        const counter = join(f.root, "counter");
        const executable = join(f.root, "bin/docker");
        await writeFile(
          executable,
          `#!${process.execPath}\nimport {appendFileSync,existsSync,readFileSync,writeFileSync}from'node:fs';const args=process.argv.slice(2);appendFileSync(${JSON.stringify(f.calls)},JSON.stringify(args)+'\\n');if(args[0]==='ps'){const path=${JSON.stringify(counter)},n=existsSync(path)?Number(readFileSync(path,'utf8')):0;writeFileSync(path,String(n+1));if(n<2)console.log('abcdef123456');}`,
          { mode: 0o755 },
        );
        await expect(dockerStopVerified(identifier)).resolves.toBeUndefined();
        const calls = (await readFile(f.calls, "utf8"))
          .trim()
          .split("\n")
          .map((v) => JSON.parse(v) as string[]);
        expect(calls.filter((call) => call[0] === "ps")).toHaveLength(3);
        expect(calls.filter((call) => call[0] === "rm")).toEqual([
          ["rm", "--force", identifier],
        ]);
        expect(
          calls
            .filter((call) => call[0] === "ps")
            .every((call) =>
              call.includes(
                identifier.startsWith("latex-render-")
                  ? `name=^${identifier}$`
                  : `id=${identifier}`,
              ),
            ),
        ).toBe(true);
      },
    );
    it("does not treat a failed daemon query as confirmed absence", async () => {
      const f = await fixture(
        "if(process.argv[2]==='ps'){console.error('fixture unavailable');process.exit(1)}",
      );
      await expect(
        dockerStopVerified("latex-render-job_fixture-g1"),
      ).rejects.toMatchObject({
        details: {
          reason: "container_state_unavailable",
          operation: "container_list",
          attempts: 3,
          causeCode: "docker_exit",
        },
      });
      expect((await readFile(f.calls, "utf8")).match(/"ps"/g)).toHaveLength(3);
    });
    it("never sends an invalid container identifier to Docker", async () => {
      const f = await fixture("process.exit(0)");
      await expect(dockerStopVerified("--all")).rejects.toThrow("Invalid");
      await expect(readFile(f.calls)).rejects.toMatchObject({ code: "ENOENT" });
    });
  },
);
