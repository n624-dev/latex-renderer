import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import yazl from "yazl";
import {
  artifactStoragePath,
  RendererDatabase,
} from "@latex-renderer/database";
import { loadWorkerConfig } from "../apps/renderer-worker/src/config.js";
import * as docker from "../apps/renderer-worker/src/docker.js";
import { recoverStaleLeases } from "../apps/renderer-worker/src/recovery.js";

const jobId = `job_${"a".repeat(32)}`;
const phases = [
  "write",
  "file-sync",
  "rename",
  "directory-sync",
  "commit",
] as const;
const resources: { root: string; database?: RendererDatabase }[] = [];
const run = promisify(execFile);

afterEach(async () => {
  vi.restoreAllMocks();
  for (const { root, database } of resources.splice(0)) {
    database?.close();
    await rm(root, { recursive: true, force: true });
  }
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "worker-publication-"));
  const resource: (typeof resources)[number] = { root };
  resources.push(resource);
  const storage = join(root, "storage");
  const jobRoot = join(storage, "jobs", jobId);
  const input = join(jobRoot, "input");
  const attempts = join(jobRoot, "attempts");
  const outputs = join(jobRoot, "outputs");
  const published = join(outputs, "1");
  const bin = join(root, "bin");
  await mkdir(input, { recursive: true });
  await mkdir(bin);
  await writeFile(
    join(bin, "docker"),
    `#!/bin/sh
set -eu
[ "$1" = run ]
for arg do
  case "$arg" in
    type=bind,src=*,dst=/work/output) staging="\${arg#type=bind,src=}"; staging="\${staging%,dst=/work/output}" ;;
  esac
done
printf '%%PDF-1.7\\n%%%%EOF\\n' > "$staging/result.pdf"
printf 'Output written on result.pdf\\n' > "$staging/compile.log"
printf 'source map\\n' > "$staging/main.synctex.gz"
`,
    { mode: 0o700 },
  );
  const archivePath = join(input, "source.zip");
  const archive = new yazl.ZipFile();
  const written = pipeline(
    archive.outputStream,
    createWriteStream(archivePath),
  );
  archive.addBuffer(Buffer.from("fixture input"), "main.tex");
  archive.end();
  await written;
  const bytes = await readFile(archivePath);
  const env = {
    PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
    DATABASE_PATH: join(root, "renderer.db"),
    STORAGE_ROOT: storage,
    RENDERER_IMAGE: `sha256:${"0".repeat(64)}`,
    WORKER_ID: "worker_test",
    RENDERER_SECCOMP_PROFILE: join(root, "seccomp.json"),
  };
  const database = new RendererDatabase(env.DATABASE_PATH);
  resource.database = database;
  database.migrate();
  const time = new Date().toISOString();
  database.raw
    .exec(`INSERT INTO users(id,email,display_name,role,status,security_version,created_by,created_at,updated_at) VALUES('u','u@example.test','User','user','active',1,'test','${time}','${time}');
    INSERT INTO service_accounts(id,owner_user_id,name,client_type,status,security_version,created_at,updated_at) VALUES('sa','u','test','ci','active',1,'${time}','${time}');
    INSERT INTO api_keys(id,service_account_id,name,prefix,secret_hash,pepper_id,scopes_json,created_at,created_by) VALUES('k','sa','test','test','hash','v1','[]','${time}','test');`);
  database.raw
    .prepare(
      `INSERT INTO jobs
    (id,user_id,service_account_id,api_key_id,status,renderer_version,source_size,source_sha256,created_at,updated_at,queued_at)
    VALUES (?,'u','sa','k','queued','test',?,?,?,?,?)`,
    )
    .run(
      jobId,
      bytes.length,
      createHash("sha256").update(bytes).digest("hex"),
      time,
      time,
      time,
    );
  return {
    attempts,
    outputs,
    published,
    storage,
    database,
    status: () => database.jobs.get(jobId)?.status,
    rows: () =>
      database.raw
        .prepare(
          "SELECT relative_path, storage_generation FROM artifacts WHERE job_id=? ORDER BY relative_path",
        )
        .all(jobId),
    process(mode: "error" | "stop", phase: string) {
      return run(
        process.execPath,
        [
          "--import",
          "tsx",
          "tests/fixtures/artifact-publication-child.mjs",
          jobId,
          mode,
          phase,
        ],
        {
          env: {
            ...env,
            TMPDIR: tmpdir(),
            TSX_TSCONFIG_PATH: "tsconfig.base.json",
          },
          timeout: 10_000,
        },
      );
    },
    async recover() {
      database.raw
        .prepare(
          "UPDATE jobs SET lease_expires_at=? WHERE id=? AND lease_owner IS NOT NULL",
        )
        .run("2000-01-01T00:00:00.000Z", jobId);
      await recoverStaleLeases(database, {
        ...loadWorkerConfigForRecovery(env),
        workerId: "replacement",
      });
    },
  };
}

function loadWorkerConfigForRecovery(env: Record<string, string>) {
  for (const [name, value] of Object.entries(env))
    if (name !== "PATH") vi.stubEnv(name, value);
  try {
    return loadWorkerConfig();
  } finally {
    vi.unstubAllEnvs();
  }
}

async function contents(directory: string) {
  return readdir(directory).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  });
}

describe.skipIf(process.platform !== "linux")(
  "PDF worker publication faults",
  () => {
    it.each(phases)("rolls back an I/O error at %s", async (phase) => {
      const f = await fixture();
      await expect(f.process("error", phase)).rejects.toMatchObject({
        code: 1,
        signal: null,
        stdout: `Injected ${phase} failure`,
      });
      expect(f.status()).toBe("running");
      expect(f.rows()).toEqual([]);
      expect(await contents(f.attempts)).toEqual([]);
      expect(await contents(f.outputs)).toEqual([]);
    });

    it.each(phases)("recovers after SIGKILL at %s", async (phase) => {
      const f = await fixture();
      await expect(f.process("stop", phase)).rejects.toMatchObject({
        signal: "SIGKILL",
        killed: false,
      });
      expect(f.status()).toBe("running");
      expect(f.rows()).toEqual([]);
      if (phase === "write")
        expect(
          await readFile(join(f.attempts, "1", "output", "result.pdf"), "utf8"),
        ).toBe("%PDF-");
      if (["rename", "directory-sync", "commit"].includes(phase))
        expect(await readFile(join(f.published, "result.pdf"), "utf8")).toBe(
          "%PDF-1.7\n%%EOF\n",
        );
      const ps = vi.spyOn(docker, "runDocker").mockResolvedValue("");
      if (phase === "rename") {
        ps.mockRejectedValueOnce(new Error("Daemon unavailable"));
        await f.recover();
        expect(f.status()).toBe("running");
        expect(await contents(f.outputs)).toEqual(["1"]);
      }
      await f.recover();
      expect(f.status()).toBe("queued");
      expect(f.rows()).toEqual([]);
      expect(await contents(f.attempts)).toEqual([]);
      expect(await contents(f.outputs)).toEqual([]);
    });

    it("keeps only the committed generation after SIGKILL at commit completion", async () => {
      const f = await fixture();
      await expect(f.process("stop", "committed")).rejects.toMatchObject({
        signal: "SIGKILL",
        killed: false,
      });
      const ps = vi.spyOn(docker, "runDocker").mockResolvedValue("");
      await f.recover();
      expect(ps).not.toHaveBeenCalled();
      expect(f.status()).toBe("succeeded");
      expect(await contents(f.attempts)).toEqual([]);
      expect(await contents(f.outputs)).toEqual(["1"]);
      const rows = f.database.artifacts.listDownloadable(jobId);
      expect(rows.map(({ relative_path }) => relative_path).sort()).toEqual([
        "compile.log",
        "dependencies.json",
        "errors.json",
        "result.pdf",
      ]);
      expect((await contents(f.published)).sort()).toEqual(
        [
          ...rows.map(({ relative_path }) => relative_path),
          "result.synctex.gz",
        ].sort(),
      );
      for (const row of rows) {
        expect(row.storage_generation).toBe(1);
        const bytes = await readFile(artifactStoragePath(f.storage, row));
        expect(bytes.length).toBe(row.size);
        expect(createHash("sha256").update(bytes).digest("hex")).toBe(
          row.sha256,
        );
      }
      const map = await readFile(join(f.published, "result.synctex.gz"));
      expect(map.toString("utf8")).toBe("source map\n");
      const pdf = f.database.artifacts.getDownloadable(jobId, "result.pdf");
      if (!pdf) throw new Error("Missing committed PDF");
      expect(f.database.artifacts.sourceMap(pdf)).toEqual({
        size: map.length,
        sha256: createHash("sha256").update(map).digest("hex"),
      });
    });
  },
);
