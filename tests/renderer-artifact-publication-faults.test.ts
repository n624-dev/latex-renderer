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
import { dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import yazl from "yazl";
import {
  artifactStoragePath,
  pdfInspectionUploadDirectory,
  pdfInspectionUploadResult,
  RendererDatabase,
} from "@latex-renderer/database";
import { loadWorkerConfig } from "../apps/renderer-worker/src/config.js";
import * as docker from "../apps/renderer-worker/src/docker.js";
import { recoverPdfInspections } from "../apps/renderer-worker/src/pdf-inspection.js";
import { recoverPreviewRequests } from "../apps/renderer-worker/src/preview-processor.js";
import { recoverStaleLeases } from "../apps/renderer-worker/src/recovery.js";
import { defined } from "./helpers/assert-defined.js";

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
type Publisher = "pdf" | "svg" | "preview" | "inspection";

afterEach(async () => {
  vi.restoreAllMocks();
  for (const { root, database } of resources.splice(0)) {
    database?.close();
    await rm(root, { recursive: true, force: true });
  }
});

async function fixture(kind: Publisher = "pdf") {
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
stage=all
for arg do
  case "$arg" in
    type=bind,src=*,dst=/work/input,readonly) input="\${arg#type=bind,src=}"; input="\${input%,dst=/work/input,readonly}" ;;
    type=bind,src=*,dst=/work/pdf,readonly) pdf="\${arg#type=bind,src=}"; pdf="\${pdf%,dst=/work/pdf,readonly}" ;;
    type=bind,src=*,dst=/mnt/pdf,readonly) pdf="\${arg#type=bind,src=}"; pdf="\${pdf%,dst=/mnt/pdf,readonly}" ;;
    LATEX_RENDER_STAGE=*) stage="\${arg#*=}" ;;
  esac
done
TMPDIR='${root}'
staging=$(mktemp -d "$TMPDIR/renderer.XXXXXXXX")
case "$stage" in
  pdf|svg|preview)
    node '${resolve("tests/fixtures/source-pipeline-renderer.mjs")}' "$input" "$staging" main.tex '' "$stage" "\${pdf:-}" 0 2 1 >&2 ;;
  inspection)
    test -r "$pdf/result.pdf"
    printf 'Pages: 2\\n' > "$staging/page-info" ;;
  *)
    printf '%%PDF-1.7\\n%%%%EOF\\n' > "$staging/result.pdf"
    printf 'Output written on result.pdf\\n' > "$staging/compile.log"
    printf 'source map\\n' > "$staging/main.synctex.gz" ;;
esac
exec /usr/bin/perl '${resolve("deploy/scripts/renderer-output.pl")}' "$staging"
`,
    { mode: 0o700 },
  );
  const archivePath = join(input, "source.zip");
  const archive = new yazl.ZipFile();
  const written = pipeline(
    archive.outputStream,
    createWriteStream(archivePath),
  );
  archive.addBuffer(
    Buffer.from("% pipeline-pages: 2\nfixture input"),
    "main.tex",
  );
  archive.end();
  await written;
  const bytes = await readFile(archivePath);
  const env = {
    PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
    DATABASE_PATH: join(root, "renderer.db"),
    STORAGE_ROOT: storage,
    RENDERER_OUTPUT_MODE: "tmpfs",
    RENDERER_IMAGE: `sha256:${"0".repeat(64)}`,
    WORKER_ID: "worker_test",
    RENDERER_SECCOMP_PROFILE: join(root, "seccomp.json"),
    MIN_FREE_STORAGE_BYTES: "1",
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
  const previewPath = "previews/page-2.png";
  const svgPath = "svg/objects/math-000001.svg";
  let inspectionId: string | undefined;
  let candidate: string;
  let output: string;
  let relativePath: string;
  if (kind === "svg") {
    database.raw
      .prepare("UPDATE jobs SET outputs_json=? WHERE id=?")
      .run('["pdf","svg"]', jobId);
    candidate = join(attempts, "1", "svg-candidate");
    output = join(outputs, "3");
    relativePath = svgPath;
  } else if (kind === "preview") {
    const pdf = "%PDF-1.7\n%%EOF\n";
    const sha256 = createHash("sha256").update(pdf).digest("hex");
    await mkdir(published, { recursive: true });
    await writeFile(join(published, "result.pdf"), pdf);
    database.raw
      .prepare(
        "UPDATE jobs SET status='succeeded',render_status='succeeded',completed_at=?,output_size=? WHERE id=?",
      )
      .run(time, pdf.length, jobId);
    database.artifacts.insert({
      id: "fixture-pdf",
      job_id: jobId,
      type: "pdf",
      relative_path: "result.pdf",
      size: pdf.length,
      sha256,
      created_at: time,
      storage_generation: 1,
    });
    database.previews.register({
      job_id: jobId,
      pdf_artifact_id: "fixture-pdf",
      pdf_sha256: sha256,
      page_count: 2,
      runtime_image: env.RENDERER_IMAGE,
      created_at: time,
    });
    database.transaction(() => database.previews.request(jobId, 2, time));
    const { sequence } = defined(database.previews.get(jobId, 2));
    const generation = String(2 ** 40 + sequence * 4 + 1);
    candidate = join(jobRoot, "preview-attempts", generation, "candidate");
    output = join(outputs, generation);
    relativePath = previewPath;
  } else if (kind === "inspection") {
    const { upload } = database.pdfInspections.reserveUpload(
      "u",
      "a".repeat(64),
      "b".repeat(64),
      time,
    );
    const pdf = "%PDF-1.7\n%%EOF\n";
    const directory = pdfInspectionUploadDirectory(storage, upload.id);
    await mkdir(join(directory, "original"), { recursive: true });
    await writeFile(join(directory, "original", "result.pdf"), pdf);
    const stored = database.pdfInspections.completeUpload(
      upload.id,
      createHash("sha256").update(pdf).digest("hex"),
      pdf.length,
      time,
    );
    inspectionId = database.pdfInspections.requestUpload(stored, time).id;
    candidate = join(storage, "pdf-inspections", inspectionId);
    output = pdfInspectionUploadResult(directory, inspectionId);
    relativePath = "";
  } else {
    candidate = join(attempts, "1", "output");
    output = published;
    relativePath = "result.pdf";
  }
  return {
    attempts,
    outputs,
    published,
    storage,
    database,
    candidate,
    output,
    relativePath,
    inspectionId,
    status: () => database.jobs.get(jobId)?.status,
    rows: () =>
      database.raw
        .prepare(
          "SELECT relative_path, storage_generation FROM artifacts WHERE job_id=? ORDER BY relative_path",
        )
        .all(jobId),
    process(mode = "", phase = "") {
      return run(
        process.execPath,
        [
          "--import",
          "tsx",
          "tests/fixtures/artifact-publication-child.mjs",
          jobId,
          mode,
          phase,
          kind,
          JSON.stringify({ candidate, output, relativePath, inspectionId }),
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
      const config = {
        ...loadWorkerConfigForRecovery(env),
        workerId: "replacement",
      };
      const expired = "2000-01-01T00:00:00.000Z";
      if (kind === "preview") {
        database.raw
          .prepare(
            "UPDATE job_preview_requests SET lease_expires_at=? WHERE job_id=? AND status='running'",
          )
          .run(expired, jobId);
        await recoverPreviewRequests(database, config);
        return;
      }
      if (inspectionId) {
        database.raw
          .prepare(
            "UPDATE pdf_inspections SET lease_until=? WHERE id=? AND status='running'",
          )
          .run(expired, inspectionId);
        await recoverPdfInspections(database, config);
        return;
      }
      database.raw
        .prepare(
          "UPDATE jobs SET lease_expires_at=? WHERE id=? AND lease_owner IS NOT NULL",
        )
        .run(expired, jobId);
      await recoverStaleLeases(database, config);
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

it.skipIf(process.platform !== "linux").each(["pdf", "svg"] as const)(
  "keeps the published %s generation if the transaction reports an error after commit",
  async (kind) => {
    const f = await fixture(kind);
    await expect(f.process("error", "committed")).rejects.toMatchObject({
      code: 1,
      stdout: "Injected committed failure",
    });
    await f.recover();
    expect(f.status()).toBe("succeeded");
    expect(
      f.database.artifacts.getDownloadable(jobId, f.relativePath),
    ).toBeDefined();
    await expectStoredArtifacts(f);
  },
);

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

function publicationState(
  f: Awaited<ReturnType<typeof fixture>>,
  kind: Publisher,
) {
  if (kind === "inspection")
    return f.database.pdfInspections.get(defined(f.inspectionId))?.status;
  if (kind === "preview") return f.database.previews.get(jobId, 2)?.status;
  return f.database.outputStages.checkpoint(jobId)?.svg_status;
}

async function expectStoredArtifacts(f: Awaited<ReturnType<typeof fixture>>) {
  const rows = f.database.artifacts.listDownloadable(jobId);
  for (const row of rows) {
    const bytes = await readFile(artifactStoragePath(f.storage, row));
    expect(bytes.length).toBe(row.size);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(row.sha256);
  }
}

async function expectOriginal(
  f: Awaited<ReturnType<typeof fixture>>,
  kind: Publisher,
) {
  if (kind === "inspection") {
    expect(
      await readFile(join(dirname(f.output), "original", "result.pdf"), "utf8"),
    ).toBe("%PDF-1.7\n%%EOF\n");
    return;
  }
  const pdf = defined(
    f.database.artifacts.getDownloadable(jobId, "result.pdf"),
  );
  expect(pdf.storage_generation).toBe(kind === "svg" ? 2 : 1);
  await expectStoredArtifacts(f);
}

function expectUnpublished(
  f: Awaited<ReturnType<typeof fixture>>,
  kind: Publisher,
) {
  if (kind === "inspection") {
    expect(
      f.database.pdfInspections.get(defined(f.inspectionId)),
    ).toMatchObject({
      result_json: null,
    });
    return;
  }
  expect(f.rows()).not.toContainEqual(
    expect.objectContaining({
      relative_path: f.relativePath,
    }),
  );
  expect(
    f.database.artifacts.getDownloadable(jobId, f.relativePath),
  ).toBeUndefined();
  if (kind === "svg") {
    expect(f.database.outputStages.checkpoint(jobId)).toMatchObject({
      pdf_status: "succeeded",
      svg_generation: null,
    });
  } else {
    const pdf = defined(
      f.database.artifacts.getDownloadable(jobId, "result.pdf"),
    );
    expect(f.database.jobs.get(jobId)?.output_size).toBe(pdf.size);
  }
}

async function expectPublished(
  f: Awaited<ReturnType<typeof fixture>>,
  kind: Publisher,
) {
  await expectOriginal(f, kind);
  if (kind === "inspection") {
    expect(publicationState(f, kind)).toBe("ready");
    const report: unknown = JSON.parse(await readFile(f.output, "utf8"));
    expect(report).toMatchObject({ coverage: { totalPages: 2 } });
    expect(await contents(f.candidate)).toEqual([]);
    return;
  }
  expect(publicationState(f, kind)).toBe("succeeded");
  const artifact = defined(
    f.database.artifacts.getDownloadable(jobId, f.relativePath),
  );
  expect(artifactStoragePath(f.storage, artifact)).toBe(
    join(f.output, f.relativePath),
  );
  if (kind === "svg") {
    expect(f.status()).toBe("succeeded");
    expect(await contents(f.attempts)).toEqual([]);
  } else {
    const pdf = defined(
      f.database.artifacts.getDownloadable(jobId, "result.pdf"),
    );
    expect(f.database.jobs.get(jobId)?.output_size).toBe(
      pdf.size + artifact.size,
    );
    expect(await contents(dirname(f.candidate))).toEqual([]);
  }
}

describe
  .skipIf(process.platform !== "linux")
  .each(["svg", "preview", "inspection"] as const)(
  "%s worker publication faults",
  (kind) => {
    it.each(phases)(
      "keeps the output unpublished after an I/O error at %s",
      async (phase) => {
        const f = await fixture(kind);
        const result = f.process("error", phase);
        if (kind === "svg" || (kind === "inspection" && phase === "commit")) {
          await expect(result).rejects.toMatchObject({
            code: 1,
            signal: null,
            stdout: `Injected ${phase} failure`,
          });
          expect(publicationState(f, kind)).toBe("running");
        } else {
          await expect(result).resolves.toMatchObject({
            stdout: `Injected ${phase} failure`,
          });
          expect(publicationState(f, kind)).toBe("failed");
        }
        expectUnpublished(f, kind);
        await expectOriginal(f, kind);
        if (kind === "inspection" && phase === "commit") {
          vi.spyOn(docker, "dockerStopVerified").mockResolvedValue();
          expect(await readFile(f.output, "utf8")).toContain('"totalPages":2');
          await f.recover();
          expect(publicationState(f, kind)).toBe("queued");
        }
        await expect(
          readFile(
            kind === "inspection" ? f.output : join(f.output, f.relativePath),
          ),
        ).rejects.toMatchObject({ code: "ENOENT" });
        expect(
          await contents(
            kind === "svg"
              ? f.attempts
              : kind === "preview"
                ? dirname(f.candidate)
                : f.candidate,
          ),
        ).toEqual([]);
      },
    );

    it.each(phases)("recovers after SIGKILL at %s", async (phase) => {
      const f = await fixture(kind);
      await expect(f.process("stop", phase)).rejects.toMatchObject({
        signal: "SIGKILL",
        killed: false,
        stdout: `Stopped at ${phase}`,
      });
      expect(publicationState(f, kind)).toBe("running");
      expectUnpublished(f, kind);
      const file =
        kind === "inspection" ? f.output : join(f.output, f.relativePath);
      if (phase === "write" || phase === "file-sync") {
        const candidateName =
          kind === "inspection"
            ? defined(
                (await contents(f.candidate)).find((name) =>
                  name.startsWith("report_"),
                ),
              )
            : f.relativePath;
        const bytes = await readFile(join(f.candidate, candidateName));
        if (phase === "write") expect(bytes.length).toBe(5);
        else expect(bytes.length).toBeGreaterThan(5);
        await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
      } else expect((await readFile(file)).length).toBeGreaterThan(5);
      vi.spyOn(docker, "runDocker").mockResolvedValue("");
      vi.spyOn(docker, "dockerStopVerified").mockResolvedValue();
      await f.recover();
      if (kind === "inspection")
        expect(publicationState(f, kind)).toBe("queued");
      if (kind === "svg") expect(f.status()).toBe("queued");
      if (kind === "preview")
        expect(f.database.previews.get(jobId, 2)).toMatchObject({
          status: "failed",
          error_code: "PREVIEW_INTERRUPTED",
          reserved_bytes: 0,
        });
      expectUnpublished(f, kind);
      await expectOriginal(f, kind);
      await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
      expect(
        await contents(
          kind === "svg"
            ? f.attempts
            : kind === "preview"
              ? dirname(f.candidate)
              : f.candidate,
        ),
      ).toEqual([]);
      if (kind === "inspection" && phase === "rename") {
        f.database.raw
          .prepare("UPDATE pdf_inspections SET retry_at=? WHERE id=?")
          .run("2000-01-01T00:00:00.000Z", defined(f.inspectionId));
        await f.process();
        await expectPublished(f, kind);
      }
    });

    it("retains all published files after SIGKILL immediately after commit", async () => {
      const f = await fixture(kind);
      await expect(f.process("stop", "committed")).rejects.toMatchObject({
        signal: "SIGKILL",
        killed: false,
        stdout: "Stopped at committed",
      });
      const ps = vi.spyOn(docker, "runDocker").mockResolvedValue("");
      const stop = vi.spyOn(docker, "dockerStopVerified").mockResolvedValue();
      await f.recover();
      expect(ps).not.toHaveBeenCalled();
      expect(stop).not.toHaveBeenCalled();
      await expectPublished(f, kind);
    });
  },
);
