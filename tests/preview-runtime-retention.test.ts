import { defined } from "./helpers/assert-defined.js";
import {
  imageManagerSource as source,
  workerBuildDeclarations,
} from "./helpers/image-manager-vm.js";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  eligibleManagedImage,
  retainedPreviewRuntimeIds,
  tryPreviewRuntimeLock,
} from "../deploy/scripts/image-cleanup-policy.mjs";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
const old = `sha256:${"a".repeat(64)}`,
  current = `sha256:${"b".repeat(64)}`,
  previous = `sha256:${"c".repeat(64)}`;
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "preview-image-retention-"));
  roots.push(root);
  const path = join(root, "db.sqlite"),
    db = new DatabaseSync(path);
  db.exec(`CREATE TABLE job_preview_documents(job_id TEXT,pdf_artifact_id TEXT,pdf_sha256 TEXT,runtime_image TEXT);
    CREATE TABLE artifacts(id TEXT,job_id TEXT,relative_path TEXT,type TEXT,sha256 TEXT);
    CREATE TABLE job_preview_requests(job_id TEXT,status TEXT);
    INSERT INTO job_preview_documents VALUES ('job','pdf','digest','${old}');
    INSERT INTO artifacts VALUES ('pdf','job','result.pdf','pdf','digest');`);
  return { path, db };
}
describe("retained PDF Runtime lifetime", () => {
  it("pins the exact image until the PDF is actually removed and uncertain preview work is recovered", async () => {
    const f = await fixture();
    try {
      expect([...retainedPreviewRuntimeIds(f.path)]).toEqual([old]);
      f.db.exec(
        "DELETE FROM artifacts; INSERT INTO job_preview_requests VALUES ('job','running')",
      );
      expect([...retainedPreviewRuntimeIds(f.path)]).toEqual([old]);
      f.db.exec("UPDATE job_preview_requests SET status='failed'");
      expect([...retainedPreviewRuntimeIds(f.path)]).toEqual([]);
    } finally {
      f.db.close();
    }
  });
  it("does not pin a mismatched PDF descriptor", async () => {
    const f = await fixture();
    try {
      f.db.exec("UPDATE artifacts SET sha256='changed'");
      expect(retainedPreviewRuntimeIds(f.path).size).toBe(0);
    } finally {
      f.db.close();
    }
  });
  it("fails closed on malformed database or invalid pinned identity", async () => {
    const f = await fixture();
    try {
      f.db.exec("UPDATE job_preview_documents SET runtime_image='--all'");
      expect(() => retainedPreviewRuntimeIds(f.path)).toThrow("identity");
      expect(() => retainedPreviewRuntimeIds(f.path, false)).toThrow(
        "identity",
      );
    } finally {
      f.db.close();
    }
    await writeFile(f.path, "not sqlite");
    expect(() => retainedPreviewRuntimeIds(f.path)).toThrow();
    expect(() => retainedPreviewRuntimeIds(f.path, false)).toThrow();
    expect(() => retainedPreviewRuntimeIds(join(f.path, "missing"))).toThrow();
    for (const invalid of ["", ":memory:"])
      expect(() => retainedPreviewRuntimeIds(invalid, false)).toThrow();
  });
  it("supports pre-preview databases without creating tables", async () => {
    const f = await fixture();
    try {
      f.db.exec("DROP TABLE job_preview_documents");
      expect(retainedPreviewRuntimeIds(f.path).size).toBe(0);
      expect(retainedPreviewRuntimeIds(f.path, false).size).toBe(0);
    } finally {
      f.db.close();
    }
  });
  it("reads the selected database and setting from renderer.env during deployment", async () => {
    const f = await fixture();
    try {
      const env = f.path + ".env";
      const read = () =>
        execFileSync(
          process.execPath,
          [
            "deploy/scripts/image-cleanup-policy.mjs",
            "--retained-preview-runtimes",
            f.path + ".wrong",
            env,
          ],
          { encoding: "utf8", timeout: 10000 },
        ).trim();
      await writeFile(env, `DATABASE_PATH=${f.path}\n`);
      expect(read()).toBe(old);
      await writeFile(
        env,
        `DATABASE_PATH=${f.path}\nIMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES=false\n`,
      );
      expect(read()).toBe("");
      f.db.exec(
        "CREATE TABLE job_preview_variants(job_id TEXT,status TEXT); INSERT INTO job_preview_variants VALUES ('job','running')",
      );
      expect(read()).toBe(old);
    } finally {
      f.db.close();
    }
  });
  it.each([
    [true, false],
    [false, false],
    [true, true],
    [false, true],
  ] as const)(
    "protects retained Runtime A after A→B→C (automatic %s, separate builder %s)",
    async (automatic, builder) => {
      const f = await fixture();
      try {
        const cleanup = source.slice(
            source.indexOf("async function cleanup(op,"),
            source.indexOf("\nfunction sameLanguages"),
          ),
          removed: string[] = [];
        const currentBase = `sha256:${"d".repeat(64)}`,
          previousBase = `sha256:${"e".repeat(64)}`,
          configured = `sha256:${"f".repeat(64)}`;
        let created = "2000-01-01T00:00:00Z";
        let onInspect: () => void = () => undefined;
        const inspectImage = (id: string) => {
          if (id === old) onInspect();
          return {
            Id: id,
            Created: created,
            Config: {
              Labels: {
                "jp.n624.latex-renderer.base-image-id": previous,
                "jp.n624.latex-renderer.renderer-runtime-fingerprint":
                  "fingerprint",
              },
            },
          };
        };
        const ids = [
          old,
          previous,
          current,
          currentBase,
          previousBase,
          configured,
        ].join("\n");
        let checkAdmission = false;
        let admissionBlocked = false;
        const log = async (_op: unknown, args: string[]) => {
          if (args[0] !== "image") return;
          if (checkAdmission) {
            // Docker has been called, but removal has not finished yet.
            const admission = await tryPreviewRuntimeLock(f.path, "preview");
            admissionBlocked = !admission;
            await admission?.release();
          }
          removed.push(defined(args[args.length - 1]));
        };
        const context = {
          automatic,
          workerUser: "fixture",
          withPrivilegedDocker: (run: (env: object) => Promise<void>) =>
            run({}),
          builderEndpoint: () => ({}),
          inspectRuntimeImage: inspectImage,
          runLogged: (op: unknown, _command: string, args: string[]) =>
            log(op, args),
          process: { env: { DATABASE_PATH: f.path } },
          state: {
            current: { runtimeImageId: current, baseImageId: currentBase },
            previous: { runtimeImageId: previous, baseImageId: previousBase },
          },
          rendererEnv: "fixture",
          cleanupPolicy: {
            retentionHours: 24,
            cacheMaxGiB: 2,
            keepPreviewRuntimes: true,
          },
          retainedPreviewRuntimeIds,
          tryPreviewRuntimeLock,
          eligibleManagedImage,
          rendererImageFromEnv: () => configured,
          readFile: () => Promise.resolve(""),
          dockerCapture: (args: string[], env?: object) =>
            Promise.resolve(
              args[1] === "ls"
                ? Boolean(env) === builder
                  ? ids
                  : ""
                : args.at(-1) === "{{.Id}}"
                  ? configured
                  : JSON.stringify(inspectImage(defined(args[2]))),
            ),
          dockerLogged: log,
          persistState: () => Promise.resolve(),
          appendLog: () => Promise.resolve(),
        };
        const runCleanup = runInNewContext(
          `${builder ? "const managerBuild = true;" : workerBuildDeclarations}\n${cleanup}; () => cleanup({},automatic)`,
          context,
        ) as () => Promise<void>;
        await runCleanup();
        expect(removed).toEqual([]);
        context.state.previous.baseImageId = "invalid";
        await expect(runCleanup()).rejects.toThrow(
          "Invalid protected image identity",
        );
        expect(removed).toEqual([]);
        context.state.previous.baseImageId = previousBase;
        f.db.exec("DELETE FROM artifacts");
        await runCleanup();
        expect(removed).toEqual([old]);
        removed.length = 0;
        f.db.exec(
          "INSERT INTO artifacts VALUES ('pdf','job','result.pdf','pdf','digest')",
        );
        context.cleanupPolicy.keepPreviewRuntimes = false;
        const admission = defined(
          await tryPreviewRuntimeLock(f.path, "preview"),
        );
        try {
          await runCleanup();
          expect(removed).toEqual([]);
        } finally {
          await admission.release();
        }
        checkAdmission = true;
        await runCleanup();
        expect(admissionBlocked).toBe(true);
        checkAdmission = false;
        expect(removed).toEqual([old]);
        removed.length = 0;
        created = new Date(Date.now() - 3600000).toISOString();
        await runCleanup();
        expect(removed).toEqual(automatic ? [] : [old]);
        removed.length = 0;
        created = "2000-01-01T00:00:00Z";
        f.db.exec("CREATE TABLE job_preview_variants(job_id TEXT,status TEXT)");
        for (const table of ["job_preview_requests", "job_preview_variants"]) {
          onInspect = () => {
            f.db.exec(`INSERT INTO ${table} VALUES ('job','running')`);
          };
          await runCleanup();
          expect(removed).toEqual([]);
          let inspected = false;
          onInspect = () => {
            inspected = true;
          };
          expect(retainedPreviewRuntimeIds(f.path, false).has(old)).toBe(true);
          await runCleanup();
          expect(removed).toEqual([]);
          expect(inspected).toBe(false);
          f.db.exec(`DELETE FROM ${table}`);
        }
        onInspect = () => {
          f.db.exec("UPDATE job_preview_documents SET runtime_image='bad'");
        };
        await expect(runCleanup()).rejects.toThrow("identity");
        f.db.exec("DROP TABLE artifacts");
        await expect(runCleanup()).rejects.toThrow();
        expect(removed).toEqual([]);
      } finally {
        f.db.close();
      }
    },
  );
  it("holds the database directory exclusively during the legacy prune and skips a busy or running preview", async () => {
    const f = await fixture();
    try {
      const env = f.path + ".env";
      await writeFile(
        env,
        `DATABASE_PATH=${f.path}\nIMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES=false\n`,
      );
      const source = await readFile(
        "deploy/scripts/prune-production-artifacts.sh",
        "utf8",
      );
      const read = source.slice(
        source.indexOf("read_preview_runtimes()"),
        source.indexOf("preview_runtimes=$(read_preview_runtimes)"),
      );
      const check = f.path + ".check.mjs";
      await writeFile(
        check,
        `
        import { existsSync } from "node:fs";
        if (process.argv[2] !== "check-journal" || existsSync(process.env.renderer_env + ".pending"))
          process.exit(78);
      `,
      );
      const prune = source
        .slice(
          source.indexOf("  preview_dir=$("),
          source.indexOf('  ) 8< "$preview_dir"') +
            '  ) 8< "$preview_dir"'.length,
        )
        .replace(
          '"$tools_root/deploy/scripts/release-retention.mjs"',
          '"$fixture_check"',
        );
      expect(prune).toContain("rootless_docker image prune");
      const environment = {
        PATH: process.env.PATH,
        LATEX_RENDERER_DEPLOY_NODE: process.execPath,
        fixture_check: check,
        tools_root: process.cwd(),
        renderer_env: env,
        DATABASE_PATH: f.path + ".wrong",
      };
      const run = (result = 0) =>
        execFileSync(
          "sh",
          [
            "-ec",
            `
        ${read}
        rootless_docker() {
          [ "$1 $2 $3" = "image prune --force" ] || return 99
          [ ! -e /proc/self/fd/8 ] || return 99
          /usr/bin/flock -s -n -E 75 "$preview_dir" true && exit 99
          [ "$?" = 75 ] || return 99
          echo pruned
          return ${result}
        }
        ${prune}
      `,
          ],
          {
            encoding: "utf8",
            timeout: 10000,
            env: environment,
          },
        ).trim();
      const lock = await tryPreviewRuntimeLock(f.path, "preview");
      expect(lock).toBeDefined();
      try {
        expect(run()).toContain("preview Runtime lock is busy");
      } finally {
        await lock?.release();
      }
      await writeFile(env + ".pending", "unresolved");
      expect(() => run()).toThrow();
      await rm(env + ".pending");
      expect(run()).toBe("pruned");
      expect(() => run(1)).toThrow();

      // Make the directly spawned shell the lock owner so the test can kill
      // just that process, leaving the mock Docker client alive.
      const owner = prune.replace("  (\n", "  {\n").replace("  ) 8<", "  } 8<");
      const child = spawn(
        "sh",
        [
          "-ec",
          `
        ${read}
        rootless_docker() {
          exec sh -ec '
            [ ! -e /proc/self/fd/8 ]
            echo started > "$renderer_env.started"
            i=0
            while [ ! -f "$renderer_env.done" ] && [ "$i" -lt 250 ]; do
              sleep 0.02
              i=$((i+1))
            done
          '
        }
        ${owner}
      `,
        ],
        { env: environment, stdio: "ignore" },
      );
      const exited = once(child, "exit");
      const probe = () =>
        spawnSync(
          "/usr/bin/flock",
          ["-s", "-n", "-E", "75", dirname(f.path), "true"],
          { timeout: 2000 },
        ).status;
      try {
        await vi.waitFor(
          async () => {
            expect(await readFile(env + ".started", "utf8")).toBe("started\n");
          },
          { timeout: 3000 },
        );
        expect(child.kill("SIGKILL")).toBe(true);
        expect(await exited).toEqual([null, "SIGKILL"]);
        expect(probe()).toBe(75);
      } finally {
        await writeFile(env + ".done", "");
      }
      await vi.waitFor(() => expect(probe()).toBe(0));
      f.db.exec("INSERT INTO job_preview_requests VALUES ('job','running')");
      expect(run()).toBe("");
    } finally {
      f.db.close();
    }
  });
  it("routes update-time removal and generic prune through preview-aware cleanup", async () => {
    const restore = await readFile(
        "deploy/scripts/restore-managed-runtime.sh",
        "utf8",
      ),
      prune = await readFile(
        "deploy/scripts/prune-production-artifacts.sh",
        "utf8",
      );
    expect(restore).not.toContain("rootless_docker image rm");
    expect(prune).toContain('--retained-preview-runtimes "${DATABASE_PATH:');
    expect(prune).toContain('renderer.sqlite3}" "$renderer_env"');
    expect(
      prune.match(/preview_runtimes=\$\(read_preview_runtimes[^)]*\)/g),
    ).toEqual([
      "preview_runtimes=$(read_preview_runtimes)",
      "preview_runtimes=$(read_preview_runtimes --check-directory-fd=8)",
    ]);
    expect(prune).toContain(
      "label!=jp.n624.latex-renderer.renderer-runtime-fingerprint",
    );
    expect(prune.indexOf("--retained-preview-runtimes")).toBeLessThan(
      prune.indexOf("rootless_docker image prune"),
    );
  });
});
