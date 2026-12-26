import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { arch, cpus, platform } from "node:os";
import { join, sep } from "node:path";
import { performance } from "node:perf_hooks";
import { clearInterval, setInterval } from "node:timers";
import { promisify } from "node:util";
import { fileURLToPath, URL } from "node:url";
import { crc32, deflateSync } from "node:zlib";
import { RendererDatabase } from "@latex-renderer/database";
import {
  DEFAULT_RESOURCE_LIMITS,
  newId,
  nowIso,
  sha256Hex,
} from "@latex-renderer/shared";
import {
  identifyDraftWorkCache,
  storeDraftWorkCache,
} from "../../apps/renderer-worker/dist/draft-work-cache.js";
import { prepareSourceInput } from "../../apps/renderer-worker/dist/source-tree-cache.js";
import { RemoteRenderService } from "../../packages/remote-mcp-core/dist/remote-render-service.js";
import { isMainModule } from "../scripts/is-main-module.mjs";

const editCount = 6;
const entrypoint = "main.tex";
const imagePath = "figures/sample.png";
const parts = Array.from(
  { length: 48 },
  (_, i) => `parts/section-${i + 1}.tex`,
);
const imageSide = 512;
const limits = DEFAULT_RESOURCE_LIMITS;
const userId = "benchmark-user";
const identity = { userId, scopes: ["mcp:read", "mcp:render", "mcp:delete"] };
const maxUserStorageBytes = 64 * 1024 ** 2;
const maxOutputBytes = 1024 ** 2;
const sampleIntervalMs = 10;
const previewRetentionHours = 1;
const previewGenerations = 3;
const image = `benchmark.invalid/renderer@sha256:${"a".repeat(64)}`;
const workerId = "benchmark-worker";
const fixturePdf = makePdf();
// The render writes this one-byte receipt; only it is kept as Draft working state.
const fixtureReceipt = Buffer.from("1");
const cleanupScript = fileURLToPath(
  new URL("../scripts/cleanup.mjs", import.meta.url),
);
const execFileAsync = promisify(execFile);

if (isMainModule(import.meta.url)) await runBenchmark();

async function runBenchmark() {
  assert(process.env.TMPDIR, "Set TMPDIR to a writable scratch directory");
  const root = await mkdtemp(
    join(process.env.TMPDIR, "project-storage-benchmark-"),
  );
  try {
    process.env.RENDERER_IMAGE = image;
    const initial = [
      { path: entrypoint, text: mainTex(0) },
      ...parts.map((path, i) => ({
        path,
        text: `Fixture section ${i + 1}.\n`,
      })),
      { path: imagePath, base64: fixturePng(0).toString("base64") },
    ];
    const scenarios = [];
    for (const kind of ["text", "image"]) {
      const edits = Array.from({ length: editCount }, (_, i) =>
        kind === "text"
          ? { path: entrypoint, text: mainTex(i + 1) }
          : { path: imagePath, base64: fixturePng(i + 1).toString("base64") },
      );
      const saved = await runScenario(
        root,
        kind,
        "save-each-edit",
        initial,
        edits,
      );
      const draft = await runScenario(
        root,
        kind,
        "draft-preview-and-save",
        initial,
        edits,
      );
      assert.equal(draft.finalArchiveSha256, saved.finalArchiveSha256);
      scenarios.push(saved, draft);
    }
    const report = {
      environment: {
        node: process.version,
        platform: platform(),
        arch: arch(),
        cpu: cpus()[0]?.model,
      },
      fixture: {
        edits: editCount,
        files: initial.length,
        inputBytes: initial.reduce(
          (sum, file) => sum + fileBytes(file).length,
          0,
        ),
        pngBytes: fileBytes(initial.at(-1)).length,
        imageSide,
        sampleIntervalMs,
        previewGenerations,
        previewRetentionHours,
        fixturePdfBytes: fixturePdf.length,
        fixtureReceiptBytes: fixtureReceipt.length,
      },
      scenarios,
    };
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function runScenario(root, kind, workflow, initial, edits) {
  const directory = join(root, `${kind}-${workflow}`);
  const storageRoot = join(directory, "storage");
  const databasePath = join(directory, "renderer.sqlite3");
  await mkdir(storageRoot, { recursive: true });
  const db = new RendererDatabase(databasePath);
  try {
    db.migrate();
    const timestamp = nowIso();
    // Draft Jobs record the retention settings in effect at admission.
    db.settings.upsert(
      "draft_preview_retention_hours",
      previewRetentionHours,
      "benchmark",
      timestamp,
    );
    db.settings.upsert(
      "draft_preview_keep_generations",
      previewGenerations,
      "benchmark",
      timestamp,
    );
    db.users.insertInvitation({
      id: userId,
      displayName: "Storage benchmark",
      role: "user",
      createdBy: userId,
      timestamp,
    });
    const service = new RemoteRenderService(
      db,
      storageRoot,
      "benchmark",
      "https://renderer.invalid",
      100,
      maxUserStorageBytes,
      directory,
      limits,
      maxOutputBytes,
      24,
    );
    const worker = {
      ...limits,
      storageRoot,
      image,
      workerId,
      maxUserStorageBytes,
      draftWorkCacheBytes: 1024 ** 2,
    };
    const project = service.createProject(identity, "Edited project").id;
    const sibling = service.createProject(identity, "Shared base").id;
    const base = await service.createSource(identity, initial);
    const attachBase = (projectId) =>
      service.attachProjectRevision(identity, {
        projectId,
        sourceId: base.id,
        entrypoint,
        displayName: "Initial",
        originalFilename: entrypoint,
        outputs: ["pdf"],
      });
    const first = attachBase(project);
    attachBase(sibling);
    const draftWorkflow = workflow === "draft-preview-and-save";
    let version = draftWorkflow
      ? (await service.startSharedDraft(identity, project, first.id)).version
      : undefined;
    let latest = first;
    const selected = [];
    const timings = {};
    const scratch = [];
    const previews = [];
    const measure = async (phase, operation) => {
      const start = performance.now();
      const result = await operation();
      (timings[phase] ??= []).push(performance.now() - start);
      return result;
    };
    const record = () => snapshot(db, storageRoot, project);
    const stages = { initial: await record() };
    for (const file of edits) {
      const edit = await sampleScratch(storageRoot, () =>
        measure("edit", () =>
          draftWorkflow
            ? service.applyProjectChanges(identity, {
                projectId: project,
                version,
                files: [file],
                idempotencyKey: `benchmark-edit-${version}`,
              })
            : service.updateProjectFile(identity, {
                projectId: project,
                revisionId: latest.id,
                file,
              }),
        ),
      );
      scratch.push(edit.scratch);
      if (draftWorkflow) {
        version = edit.result.version;
        const queued = await measure("queuePreview", () =>
          service.queueSharedDraftPreview(identity, project, version),
        );
        assert.equal(queued.reused, false);
        const reservationBytes =
          db.jobs.storageBreakdownForUser(userId).reservedOutputBytes;
        assert.equal(reservationBytes, maxOutputBytes);
        const preview = await preparePreview(
          db,
          worker,
          queued.jobId,
          file,
          measure,
        );
        previews.push({ reservationBytes, ...preview });
      } else {
        selected.push(latest.id);
        latest = edit.result.revision;
      }
    }
    stages.afterEdits = await record();
    let saveScratch;
    if (draftWorkflow) {
      assert.equal(stages.afterEdits.revisions, 1);
      // The Worker keeps working state for at most four previews per Project.
      assert.equal(previews.filter(({ cacheStored }) => cacheStored).length, 4);
      const saved = await sampleScratch(storageRoot, () =>
        measure("saveDraft", () =>
          service.persistSharedDraft(identity, project, version, "Final"),
        ),
      );
      latest = saved.result;
      saveScratch = saved.scratch;
      selected.push(first.id);
    }
    const finalArchiveSha256 = db.sources.get(latest.sourceId).sha256;
    const before = await record();
    stages.beforeRevisionCleanup = before;
    const plan = await measure("planRevisionCleanup", () =>
      service.planRevisionCleanup(identity, project, selected),
    );
    const shared = plan.entries.find(
      ({ revisionId }) => revisionId === first.id,
    );
    assert(shared.references > 1, "Base ZIP must be shared");
    assert(plan.entries.every(({ reasons }) => reasons.length === 0));
    const result = await measure("applyRevisionCleanup", () =>
      service.applyRevisionCleanup(identity, project, selected, plan.planHash),
    );
    assert.deepEqual(result.removed.toSorted(), selected.toSorted());
    const applied = await record();
    stages.afterRevisionCleanup = applied;
    assert.equal(applied.revisions, 1);
    assert.deepEqual(applied.sourceZips, before.sourceZips);
    assert.deepEqual(applied.quota, before.quota);

    // Advance eligibility only in this disposable database. The collector
    // still checks live references and performs every filesystem deletion.
    const past = new Date(Date.now() - 2 * 3600_000).toISOString();
    db.raw.prepare("UPDATE sources SET expires_at=?").run(past);
    const orphanCleanup = await measure("collectOrphansAndOldPreviews", () =>
      cleanup(databasePath, storageRoot),
    );
    stages.afterOrphanCleanup = await record();
    assert.equal(orphanCleanup.sourcesDeleted, editCount - 1);
    assert.equal(
      orphanCleanup.artifactsDeleted,
      draftWorkflow ? editCount - previewGenerations : 0,
    );

    db.raw.prepare("UPDATE jobs SET completed_at=?").run(past);
    const previewCleanup = await measure("collectExpiredPreviews", () =>
      cleanup(databasePath, storageRoot),
    );
    const after = await record();
    stages.afterPreviewExpiry = after;
    assert.equal(
      previewCleanup.artifactsDeleted,
      draftWorkflow ? previewGenerations : 0,
    );
    assert.equal(after.sourceZips.files, draftWorkflow ? 3 : 2);
    assert.equal(after.artifacts.files, 0);
    assert.equal(after.draftCache.files, 0);
    const reclaimedSourceZips = difference(before.sourceZips, after.sourceZips);
    assert.equal(
      plan.estimatedSourceBytes,
      draftWorkflow ? 0 : reclaimedSourceZips.bytes,
    );
    for (const sourceId of [base.id, latest.sourceId]) {
      const source = db.sources.getOwnedReady(sourceId, userId, nowIso());
      assert(source, "An expired but referenced Source must remain readable");
      assert.equal(
        sha256Hex(await readFile(join(storageRoot, source.storage_key))),
        source.sha256,
      );
    }
    assert.deepEqual(db.raw.prepare("PRAGMA foreign_key_check").all(), []);

    return {
      kind,
      workflow,
      finalArchiveSha256,
      stages,
      cleanupSelection: {
        removedRevisions: result.removed.length,
        sharedBaseBytes: shared.sourceBytes,
        sharedBaseReferences: shared.references,
        estimatedSourceBytes: plan.estimatedSourceBytes,
      },
      reclaimed: {
        quotaBytes: before.quota.totalBytes - after.quota.totalBytes,
        sourceZips: reclaimedSourceZips,
        artifacts: difference(before.artifacts, after.artifacts),
        draftCache: difference(before.draftCache, after.draftCache),
      },
      timingMs: timings,
      sampledEditScratch: scratch,
      ...(saveScratch && { sampledSaveScratch: saveScratch }),
      previews,
    };
  } finally {
    db.close();
    await rm(directory, { recursive: true, force: true });
  }
}

async function preparePreview(db, worker, jobId, editedFile, measure) {
  const job = db.worker.claimNext(
    workerId,
    nowIso(),
    new Date(Date.now() + 60_000).toISOString(),
  );
  assert.equal(job?.id, jobId);
  assert.equal(db.jobs.get(jobId).project_revision_id, null);
  const generation = job.lease_generation;
  const transition = (from, to, timestamp, fields) => {
    const changed = db.worker.transitionOwned(
      jobId,
      workerId,
      generation,
      [from],
      to,
      timestamp,
      fields,
    );
    assert.equal(changed, 1);
  };
  const directory = join(worker.storageRoot, "jobs", jobId);
  const attempt = join(directory, "attempts", String(generation));
  const input = join(attempt, "input");
  await mkdir(attempt, { recursive: true });
  try {
    const prepared = await measure("preparePreviewInput", () =>
      prepareSourceInput(
        db,
        worker,
        job,
        join(directory, "input", "source.zip"),
        input,
      ),
    );
    try {
      assert.equal(prepared.input, input);
      assert.deepEqual(
        await readFile(join(input, editedFile.path)),
        fileBytes(editedFile),
      );
      const materializedInput = summarize(await storedFiles(input));
      const cache = await identifyDraftWorkCache(db, worker, job, input);
      assert(cache, "Fixture must be eligible for Draft work caching");
      // Publish fixed output and auxiliary bytes at the Worker boundary.
      transition("validating", "running", nowIso(), {});
      const output = join(directory, "outputs", String(generation));
      const staging = join(attempt, "staging");
      await mkdir(staging);
      await mkdir(output, { recursive: true });
      await writeFile(join(staging, ".input-checks"), fixtureReceipt);
      const cacheStored = await storeDraftWorkCache(
        db,
        worker,
        cache,
        job,
        staging,
        output,
      );
      const pdfPath = "result.pdf";
      await writeFile(join(output, pdfPath), fixturePdf);
      const timestamp = nowIso();
      db.transaction(() => {
        db.artifacts.insert({
          id: newId("artifact"),
          job_id: jobId,
          type: "pdf",
          relative_path: pdfPath,
          storage_generation: generation,
          size: fixturePdf.length,
          sha256: sha256Hex(fixturePdf),
          created_at: timestamp,
        });
        transition("running", "succeeded", timestamp, {
          render_status: "succeeded",
          completed_at: timestamp,
          output_size: fixturePdf.length,
          lease_owner: null,
          lease_expires_at: null,
        });
      });
      return { materializedInput, cacheStored };
    } finally {
      prepared.release();
    }
  } finally {
    await rm(attempt, { recursive: true, force: true });
  }
}

async function cleanup(databasePath, storageRoot) {
  const { stdout } = await execFileAsync(process.execPath, [cleanupScript], {
    env: {
      TMPDIR: process.env.TMPDIR,
      DATABASE_PATH: databasePath,
      STORAGE_ROOT: storageRoot,
      ARTIFACT_RETENTION_HOURS: "24",
      DRAFT_PREVIEW_RETENTION_HOURS: String(previewRetentionHours),
      DRAFT_PREVIEW_KEEP_GENERATIONS: String(previewGenerations),
    },
  });
  const result = JSON.parse(stdout);
  assert.equal(result.result, "success", stdout);
  assert.equal(result.cleanupBacklog.count, 0, stdout);
  return result;
}

async function snapshot(db, root, projectId) {
  const sourceZips = summarize(await storedFiles(join(root, "sources")));
  const jobs = await storedFiles(join(root, "jobs"));
  const isCache = ({ path }) => path.split(sep).includes(".draft-work");
  const artifacts = summarize(jobs.filter((file) => !isCache(file)));
  const draftCache = summarize(jobs.filter(isCache));
  const quota = db.jobs.storageBreakdownForUser(userId);
  assert.equal(sourceZips.bytes, quota.sourceBytes);
  assert.equal(artifacts.bytes, quota.outputBytes);
  assert.equal(draftCache.bytes, quota.draftCacheBytes);
  assert.equal(quota.reservedOutputBytes, 0);
  const { count: revisions } = db.raw
    .prepare(
      "SELECT COUNT(*) AS count FROM project_revisions WHERE project_id=?",
    )
    .get(projectId);
  return { revisions, sourceZips, artifacts, draftCache, quota };
}

function ignoreMissing(error) {
  if (error.code !== "ENOENT") throw error;
}

async function storedFiles(root) {
  const files = [];
  const entries = await readdir(root, { withFileTypes: true }).catch(
    ignoreMissing,
  );
  for (const entry of entries ?? []) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) files.push(...(await storedFiles(path)));
    else {
      assert(entry.isFile(), path);
      const info = await stat(path).catch(ignoreMissing);
      if (info)
        files.push({
          path,
          bytes: info.size,
          allocatedBytes: info.blocks * 512,
        });
    }
  }
  return files;
}

function summarize(files) {
  return files.reduce(
    (total, file) => ({
      files: total.files + 1,
      bytes: total.bytes + file.bytes,
      allocatedBytes: total.allocatedBytes + file.allocatedBytes,
    }),
    { files: 0, bytes: 0, allocatedBytes: 0 },
  );
}

function difference(before, after) {
  return {
    files: before.files - after.files,
    bytes: before.bytes - after.bytes,
    allocatedBytes: before.allocatedBytes - after.allocatedBytes,
  };
}

export async function measureZipIntakeScratch(storageRoot) {
  const intake = join(storageRoot, ".zip-intake");
  const slots = await readdir(intake, { withFileTypes: true }).catch(
    ignoreMissing,
  );
  const files = [];
  for (const slot of slots ?? []) {
    if (slot.isDirectory() && /^\d+$/.test(slot.name))
      files.push(...(await storedFiles(join(intake, slot.name, "work"))));
  }
  return summarize(files);
}

async function sampleScratch(storageRoot, operation) {
  let scratch = summarize([]);
  let pending, error;
  const sample = async () => {
    const current = await measureZipIntakeScratch(storageRoot);
    for (const key of Object.keys(scratch))
      scratch[key] = Math.max(scratch[key], current[key]);
  };
  const timer = setInterval(() => {
    pending ??= sample()
      .catch((reason) => {
        error = reason;
      })
      .finally(() => {
        pending = undefined;
      });
  }, sampleIntervalMs);
  try {
    const result = await operation();
    clearInterval(timer);
    await pending;
    if (error) throw error;
    return { result, scratch };
  } finally {
    clearInterval(timer);
    await pending;
  }
}

function fileBytes({ text, base64 }) {
  return text === undefined ? Buffer.from(base64, "base64") : Buffer.from(text);
}

function mainTex(version) {
  return [
    "\\documentclass{article}",
    "\\usepackage{graphicx}",
    "\\begin{document}",
    `Revision ${version}.`,
    ...parts.map((path) => `\\input{${path}}`),
    `\\includegraphics[width=2cm]{${imagePath}}`,
    "\\end{document}",
    "",
  ].join("\n");
}

function fixturePng(version) {
  // Seeded RGB scanlines keep the already-compressed PNG substantial.
  const rowBytes = imageSide * 3;
  const pixels = createHash("shake256", { outputLength: imageSide * rowBytes })
    .update(`project-storage-fixture-${version}`)
    .digest();
  const scanlines = Buffer.alloc(imageSide * (rowBytes + 1));
  for (let row = 0; row < imageSide; row++)
    pixels.copy(
      scanlines,
      row * (rowBytes + 1) + 1,
      row * rowBytes,
      (row + 1) * rowBytes,
    );
  const header = Buffer.alloc(13);
  header.writeUInt32BE(imageSide, 0);
  header.writeUInt32BE(imageSide, 4);
  header.set([8, 2], 8);
  const chunk = (name, data) => {
    const bytes = Buffer.alloc(12 + data.length);
    bytes.writeUInt32BE(data.length);
    bytes.write(name, 4);
    data.copy(bytes, 8);
    bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
    return bytes;
  };
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(scanlines, { level: 6 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function makePdf() {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 250] >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  pdf += "xref\n0 4\n0000000000 65535 f \n";
  for (const offset of offsets)
    pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  return Buffer.from(
    pdf + `trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`,
  );
}
