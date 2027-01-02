import {
  processDocumentProbe,
  processPdfInspection,
  recoverPdfInspections,
} from "../apps/renderer-worker/src/pdf-inspection.js";
import {
  DOCUMENT_CHECKER_VERSION,
  plannedPreviewSize,
  previewRelativePath,
  documentProbeSchema,
  type DocumentProbe,
  type PdfInspectionInput,
} from "../packages/contracts/src/index.js";
import { rendererMcpToolDefinitions } from "../packages/contracts/src/renderer-mcp-definitions.js";
import {
  artifactStoragePath,
  pdfInspectionUploadDirectory,
  pdfInspectionUploadResult,
  ProjectDraftOperations,
  type DraftUpdate,
  ProjectOperations,
  RendererDatabase,
} from "@latex-renderer/database";
import { AdminSystemService } from "../apps/admin-api/src/services/system.js";
import {
  registerDraftComparison,
  draftMeasurements,
} from "./helpers/draft-engine-comparison.js";
import type { AdminDependencies } from "../apps/admin-api/src/types.js";
import { defined } from "./helpers/assert-defined.js";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  open,
  readFile,
  readdir,
  stat,
  writeFile,
  type FileHandle,
} from "node:fs/promises";
import { zipIntakeWorkspaces } from "./fixtures/zip-intake.js";
import { dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";
import { inspectZipCandidates } from "../apps/admin-web/src/browser/render/zip-inspection.js";
import { zipStoredFiles } from "../apps/admin-web/src/browser/render/zip-writer.js";
import {
  collectDocumentRequirementsInventory,
  documentRequirementsInventoryMaxBytes,
  documentRequirementsTransferMaxBytes,
} from "../deploy/scripts/document-requirements-inventory.mjs";
import { diagnosticWriter } from "../deploy/scripts/service-diagnostics.mjs";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import * as docker from "../apps/renderer-worker/src/docker.js";
import {
  downloadJobArtifacts,
  renderProject,
  renderSource,
  uploadProjectSource,
} from "../packages/client-core/src/index.js";
import { createMcpOperations } from "../packages/mcp-core/src/index.js";
import { zipFiles } from "../packages/renderer-core/src/source-archive.js";
import { DocumentRequirementInventory } from "../packages/renderer-core/src/document-requirements.js";
import { authoringExamples } from "./helpers/authoring-examples.js";
import { sourceLimitFiles } from "./helpers/source-limit-files.js";
import {
  pipelineDocument,
  realPipelineImage,
  sourcePipelineFixture,
} from "./helpers/source-pipeline.js";
import {
  MIB,
  memoryProfileKey,
  planRenderMemory,
  rememberRenderMemory,
} from "../apps/renderer-worker/src/memory-plan.js";
import { runRendererStage } from "../apps/renderer-worker/src/renderer-stage.js";

describe(`Source pipeline HTTP/DB/Worker E2E (${realPipelineImage === undefined ? "deterministic renderer, NOT TeX" : "real TeX container"})`, () => {
  it.skipIf(realPipelineImage === undefined)(
    "enforces output capacity and inode limits in the running container",
    async () => {
      const f = await sourcePipelineFixture({}, { listenForHttp: false });
      const staging = join(f.root, "quota-output");
      await mkdir(staging);
      try {
        const result = await runRendererStage(
          f.database,
          {
            ...f.config,
            maxOutputBytes: 3 * 65_536,
            maxOutputFileCount: 2,
            maxOutputDirectoryCount: 2,
          },
          {
            id: "job_output_capacity",
            lease_generation: 1,
            entrypoint: "main.tex",
          },
          f.root,
          staging,
          {
            mode: "inspection",
            pdfDirectory: f.storage,
            inspectionScript: `
              cd /work/output
              dd if=/dev/zero of=first bs=65536 count=2 2>/dev/null
              if dd if=/dev/zero of=second bs=65536 count=2 2>/dev/null; then exit 1; fi
              test "$(wc -c < second)" -eq 65536
              mkdir one two
              if mkdir three 2>/dev/null; then exit 1; fi
              test "$(ulimit -n)" -eq 256
            `,
          },
          15_000,
          { owns: () => true },
        );
        expect(result).toMatchObject({ exitCode: 0, timedOut: false });
        expect((await stat(join(staging, "first"))).size).toBe(2 * 65_536);
        expect((await stat(join(staging, "second"))).size).toBe(65_536);
        expect((await readdir(staging)).sort()).toEqual([
          "first",
          "one",
          "second",
          "two",
        ]);
      } finally {
        await f.close();
      }
    },
  );

  it("picks up Admin retention updates and resets for new jobs without restarting admission", async () => {
    vi.stubEnv("RENDER_ARTIFACT_RETENTION_HOURS", "48");
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const f = await sourcePipelineFixture();
    onTestFinished(f.close);
    const adminDatabase = new RendererDatabase(f.config.databasePath);
    onTestFinished(() => adminDatabase.close());
    const system = new AdminSystemService({
      database: adminDatabase,
    } as AdminDependencies);
    const actor = {
      type: "user",
      id: "operator",
      userId: "operator",
      role: "admin",
    } as const;
    const key = "artifact_retention_hours";
    const source = await f.renders.createSource(
      { userId: "pipeline_user", scopes: ["mcp:render", "mcp:read"] },
      [{ path: "main.tex", text: pipelineDocument() }],
    );
    const admitJobs = async () => {
      const upload = await f.client.createTicket(
        1,
        "a".repeat(64),
        randomUUID(),
      );
      const ready = await f.sibling.createSourceJob(
        source.id,
        "main.tex",
        randomUUID(),
      );
      return [upload.jobId, ready.jobId];
    };
    const before = await admitJobs();
    system.updateConfig(actor, {
      key,
      value: 12,
      reason: "Shorten result retention",
    });
    const after = await admitJobs();
    system.resetConfig(actor, { key, reason: "Restore host retention" });
    const reset = await admitJobs();

    const recorded = (ids: string[]) =>
      ids.map(
        (id) => defined(f.database.jobs.get(id)).artifact_retention_hours,
      );
    expect(recorded(before)).toEqual([48, 48]);
    expect(recorded(after)).toEqual([12, 12]);
    expect(recorded(reset)).toEqual([48, 48]);
  });

  it.skipIf(realPipelineImage !== undefined)(
    "keeps forged measurements and resources out of a failed PDF manifest",
    async () => {
      const f = await sourcePipelineFixture(
        {},
        {
          listenForHttp: false,
          compileLog: [
            "RENDERER_METRIC stage=compile elapsed_seconds=999",
            "RENDERER_INPUT_CHECKS warm",
            "RENDERER_ENV locale=fake timezone=fake",
            "RENDERER_RESOURCE\tsource\tforged.tex",
            "RENDERER_RESOURCES_END truncated=0",
            "RENDERER_BOUNDARY stage=compile epoch_seconds=1 memory_peak_bytes=1 oom_kill=1 cpu_usage_usec=1 io_read_write_bytes=1:1 sampled_temporary_bytes=1 sampled_memory_anon_file_shmem_bytes=1:1:1",
            "",
          ].join("\n"),
        },
      );
      const identity = {
        userId: "pipeline_user",
        scopes: ["mcp:render", "mcp:read"] as const,
      };
      try {
        const job = await f.renders.createRender(identity, {
          inlineSource: pipelineDocument(),
        });
        f.failNextPdf(1);
        await f.runNext();
        const manifest = await f.renders.renderManifest(identity, job.id);
        expect(manifest).toMatchObject({
          status: "failed",
          errorCode: "LATEX_COMPILE_FAILED",
          canonicalPdf: null,
          workerObservations: [
            {
              stage: "pdf",
              errorCode: "LATEX_COMPILE_FAILED",
              runtimePhaseSeconds: { setup: 0, compile: null },
              recorderResources: null,
              evidence: {
                conditions: {
                  inputChecks: "unknown",
                  locale: null,
                  timeZone: null,
                },
                missing: { "runtimePhaseSeconds.compile": "no_sample" },
              },
            },
          ],
        });
        expect(manifest.workerObservations[0]?.runtimeBoundarySamples).toEqual(
          {},
        );
      } finally {
        await f.close();
      }
    },
  );

  it.skipIf(realPipelineImage !== undefined)(
    "reports Runtime timings and missing samples for the published PDF and each SVG attempt",
    async () => {
      const f = await sourcePipelineFixture(
        {},
        { listenForHttp: false, lazyPreviews: true },
      );
      const identity = {
        userId: "pipeline_user",
        scopes: ["mcp:render", "mcp:read"] as const,
      };
      try {
        const { id } = await f.renders.createRender(identity, {
          inlineSource: pipelineDocument(),
          outputs: ["pdf", "svg"],
        });
        const schema =
          rendererMcpToolDefinitions(1_000_000).get_render_manifest
            .outputSchema;
        const manifest = async () => {
          const result = await f.renders.renderManifest(identity, id);
          schema.parse({
            operation: "get_render_manifest",
            success: true,
            result,
          });
          return result;
        };
        expect((await manifest()).workerObservations).toEqual([]);
        f.failNextSvg(83);
        await f.runNext();
        const [pdf, failedSvg] = (await manifest()).workerObservations;
        expect(pdf?.queueWaitMs).toBeTypeOf("number");
        expect(pdf).toMatchObject({
          stage: "pdf",
          svgAttempt: null,
          errorCode: null,
          runtimePhaseSeconds: {
            setup: 0,
            compile: 2,
            pdfinfo: 1,
            preview: null,
          },
          workCacheFallbackReason: null,
          runtimeBoundarySamples: {
            compile: {
              sampledAtEpochSeconds: 1714998840,
              memoryPeakBytes: 4096,
              oomKills: 0,
              cpuUsageUs: 123,
              ioReadBytes: 0,
              ioWriteBytes: 16,
              temporaryAllocatedBytes: 1024,
              memoryAnonBytes: 128,
              memoryFileBytes: 256,
              memoryShmemBytes: 64,
            },
          },
          containerLimits: {
            temporaryBytes: 256 * MIB,
            cpus: 1.5,
            pids: 128,
          },
          containerSample: null,
          containerSampleMissing: true,
        });
        expect(pdf?.runtimeBoundarySamples).not.toHaveProperty("preview");
        expect(pdf?.evidence).toMatchObject({
          conditions: { profileVersion: null, inputChecks: "unknown" },
          missing: {
            "runtimePhaseSeconds.preview": "no_sample",
            containerSample: "no_sample",
          },
        });
        expect(failedSvg?.evidence?.missing).toMatchObject({
          "runtimePhaseSeconds.svg_export": "no_sample",
        });
        expect(failedSvg).toMatchObject({
          stage: "svg",
          svgAttempt: 1,
          errorCode: "SVG_TIMEOUT",
          runtimePhaseSeconds: { setup: 0, svg_capture: 3, svg_export: null },
        });
        f.renders.retrySvgRender(identity, id, randomUUID());
        const queued = await manifest();
        expect(queued.stages?.svg.attempt).toBe(2);
        expect(queued.workerObservations[1]?.svgAttempt).toBe(1);
        expect(queued.svgAssociation).toBeNull();
        expect(queued.production?.svgManifest).toBeNull();
        await f.runNext();
        const retried = await manifest();
        const [samePdf, retriedSvg] = retried.workerObservations;
        expect(samePdf).toEqual(pdf);
        expect(retried.production).toMatchObject({
          pdfPageCount: 1,
          svgManifest: {
            generation: retriedSvg?.generation,
            sha256: defined(
              retried.artifacts.find(
                (a) => a.relativePath === "svg/manifest.json",
              ),
            ).sha256,
            downloadable: true,
          },
          regeneration: "not_checked",
          measurements: {
            cpuUsageUs: { unit: "us", scope: "container_cumulative" },
            memoryPeakBytes: { unit: "bytes", scope: "container_high_water" },
            temporaryAllocatedBytes: { scope: "tmp_and_output_at_boundary" },
          },
        });
        expect(retriedSvg).toMatchObject({
          stage: "svg",
          svgAttempt: 2,
          errorCode: null,
          runtimePhaseSeconds: { setup: 0, svg_capture: 3, svg_export: 4 },
        });
        expect(defined(retriedSvg).generation).toBeGreaterThan(
          defined(failedSvg).generation,
        );
        expect(retried.svgAssociation).toEqual({
          captureMethod: "separate_tex_run",
          pdfSha256: retried.pdfSha256,
          generation: retriedSvg?.generation,
          attempt: 2,
        });
        expect(retried.pdfSvgMatch).toBe("not_checked");
        f.database.raw
          .prepare(
            "UPDATE artifacts SET storage_available=0 WHERE job_id=? AND type='svg_manifest'",
          )
          .run(id);
        const expired = await manifest();
        expect(expired.production?.svgManifest).toEqual({
          ...retried.production?.svgManifest,
          downloadable: false,
        });
        expect(expired.svgAssociation).toEqual(retried.svgAssociation);
        expect(expired.artifacts.some((a) => a.type === "svg_manifest")).toBe(
          false,
        );
      } finally {
        await f.close();
      }
    },
  );

  it.skipIf(realPipelineImage !== undefined).each(["fixed", "latest"] as const)(
    "passes and records the %s date separately for PDF and both SVG attempts",
    async (mode) => {
      const f = await sourcePipelineFixture({}, { listenForHttp: false });
      const identity = {
        userId: "pipeline_user",
        scopes: ["mcp:render", "mcp:read"] as const,
      };
      const admittedAt = Math.floor(Date.now() / 1000);
      const fixedDate = "2024-05-06T12:34:00Z";
      const expected = (offset: number) => ({
        mode,
        epochSeconds:
          mode === "latest"
            ? admittedAt + offset
            : Date.parse(fixedDate) / 1000,
      });
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(admittedAt * 1000);
      try {
        const { id } = await f.renders.createRender(identity, {
          inlineSource: pipelineDocument(),
          outputs: ["pdf", "svg"],
          reproducibility:
            mode === "latest" ? { mode } : { mode, date: fixedDate },
        });
        const manifest = () => f.renders.renderManifest(identity, id);
        expect((await manifest()).workerObservations).toEqual([]);
        vi.setSystemTime((admittedAt + 2) * 1000);
        f.failNextSvg(83);
        const spawned = f.holdNextRenderer();
        const processing = f.runNext();
        await spawned;
        vi.setSystemTime((admittedAt + 4) * 1000);
        await f.releaseRenderer();
        await processing;

        const first = await manifest();
        expect(first.settingsFingerprint).toMatch(/^[a-f0-9]{64}$/);
        expect(first.workerObservations).toMatchObject([
          { stage: "pdf", appliedReproducibility: expected(2) },
          { stage: "svg", svgAttempt: 1, appliedReproducibility: expected(4) },
        ]);
        f.renders.retrySvgRender(identity, id, randomUUID());
        expect((await manifest()).workerObservations).toEqual(
          first.workerObservations,
        );
        vi.setSystemTime((admittedAt + 6) * 1000);
        await f.runNext();
        const retried = await manifest();
        expect(retried.canonicalPdf).toEqual(first.canonicalPdf);
        expect(retried.settingsFingerprint).toEqual(first.settingsFingerprint);
        expect(first.appliedPdfSettingsFingerprint).toMatchObject({
          version: 1,
          sha256: expect.stringMatching(/^[a-f0-9]{64}$/) as unknown,
        });
        expect(retried.appliedPdfSettingsFingerprint).toEqual(
          first.appliedPdfSettingsFingerprint,
        );
        expect(retried.workerObservations[0]).toEqual(
          first.workerObservations[0],
        );
        expect(retried.workerObservations[1]).toMatchObject({
          svgAttempt: 2,
          appliedReproducibility: expected(6),
        });
        expect(retried.pdfSvgMatch).toBe("not_checked");
        f.database.raw
          .prepare(
            "UPDATE artifacts SET storage_available=0 WHERE job_id=? AND type='svg_manifest'",
          )
          .run(id);
        const expired = await manifest();
        expect(expired.production?.svgManifest).toEqual({
          ...retried.production?.svgManifest,
          downloadable: false,
        });
        expect(expired.svgAssociation).toEqual(retried.svgAssociation);
        expect(expired.artifacts.some((a) => a.type === "svg_manifest")).toBe(
          false,
        );
        expect(
          vi
            .mocked(docker.spawnRenderer)
            .mock.calls.map(([config]) => config.reproducibilityEpoch),
        ).toEqual([2, 4, 6].map((offset) => expected(offset).epochSeconds));
        rendererMcpToolDefinitions(
          1_000_000,
        ).get_render_manifest.outputSchema.parse({
          operation: "get_render_manifest",
          success: true,
          result: retried,
        });
      } finally {
        vi.useRealTimers();
        await f.close();
      }
    },
  );

  it.skipIf(realPipelineImage !== undefined)(
    "preserves the admission date of queued jobs and staged SVG retries across migration 039",
    async () => {
      const f = await sourcePipelineFixture({}, { listenForHttp: false });
      const identity = {
        userId: "pipeline_user",
        scopes: ["mcp:render", "mcp:read"] as const,
      };
      const midnight = Math.floor(Date.now() / 86_400_000) * 86_400;
      const admittedAt = midnight - 1;
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(admittedAt * 1000);
      try {
        const staged = await f.renders.createRender(identity, {
          inlineSource: pipelineDocument(),
          outputs: ["pdf", "svg"],
        });
        // Model the old Worker's pinned date and missing execution-date telemetry.
        f.config.reproducibilityEpoch = admittedAt;
        f.failNextSvg(83);
        await f.runNext();
        const spawnedEpochs = () =>
          vi
            .mocked(docker.spawnRenderer)
            .mock.calls.map(([config]) => config.reproducibilityEpoch);
        expect(spawnedEpochs()).toEqual([admittedAt, admittedAt]);
        delete f.config.reproducibilityEpoch;
        const original = await f.renders.renderManifest(identity, staged.id);
        expect(original.stages).toMatchObject({
          pdf: { status: "succeeded" },
          svg: { status: "timeout", attempt: 1 },
        });

        const queued = await f.renders.createRender(identity, {
          inlineSource: pipelineDocument(),
        });
        const db = f.database.raw;
        db.exec(`
          ALTER TABLE job_reproducibility DROP COLUMN policy_version;
          DELETE FROM schema_migrations WHERE version=39;
        `);
        const insertLegacy = db.prepare(
          "INSERT INTO job_reproducibility(job_id,mode,epoch_seconds) VALUES (?, 'latest', ?)",
        );
        insertLegacy.run(staged.id, admittedAt);
        insertLegacy.run(queued.id, admittedAt);
        vi.setSystemTime((midnight + 1) * 1000);
        f.database.migrate();
        for (const { id } of [staged, queued]) {
          expect(f.database.jobs.reproducibility(id)).toEqual({
            mode: "latest",
            epochSeconds: admittedAt,
            policyVersion: 1,
          });
        }

        await f.runNext();
        f.renders.retrySvgRender(identity, staged.id, randomUUID());
        await f.runNext();
        const expected = { mode: "latest", epochSeconds: admittedAt };
        const finished = await f.renders.renderManifest(identity, queued.id);
        expect(finished.status).toBe("succeeded");
        expect(finished.workerObservations).toMatchObject([
          { stage: "pdf", appliedReproducibility: expected },
        ]);
        const retried = await f.renders.renderManifest(identity, staged.id);
        expect(retried.status).toBe("succeeded");
        expect(retried.canonicalPdf).toEqual(original.canonicalPdf);
        expect(retried.reproducibilityPolicy?.latestDatePolicy).toBe(
          "job_admission",
        );
        expect(retried.workerObservations).toMatchObject([
          { stage: "pdf", appliedReproducibility: null },
          { stage: "svg", svgAttempt: 2, appliedReproducibility: expected },
        ]);
        expect(spawnedEpochs().slice(2)).toEqual([admittedAt, admittedAt]);
      } finally {
        vi.useRealTimers();
        await f.close();
      }
    },
  );

  it("compares the PDF-only execution dates across a whole-Job retry", async () => {
    const f = await sourcePipelineFixture({}, { listenForHttp: false });
    const identity = {
      userId: "pipeline_user",
      scopes: ["mcp:render", "mcp:read"] as const,
    };
    const admittedAt = Math.floor(Date.now() / 60_000) * 60;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(admittedAt * 1000);
    try {
      const { id } = await f.renders.createRender(identity, {
        inlineSource: pipelineDocument(
          1,
          String.raw`Date: \number\year-\number\month-\number\day/\number\time`,
        ),
        reproducibility: { mode: "latest" },
      });
      vi.setSystemTime((admittedAt + 60) * 1000);
      await f.runNext();
      const retry = f.renders.retryRender(identity, id, randomUUID());
      vi.setSystemTime((admittedAt + 120) * 1000);
      await f.runNext();

      const targets = [];
      for (const [jobId, epochSeconds] of [
        [id, admittedAt + 60],
        [retry.id, admittedAt + 120],
      ] as const) {
        const manifest = await f.renders.renderManifest(identity, jobId);
        expect(manifest.status).toBe("succeeded");
        expect(manifest.workerObservations).toMatchObject([
          {
            stage: "pdf",
            appliedReproducibility: { mode: "latest", epochSeconds },
          },
        ]);
        targets.push({ jobId, pdfSha256: defined(manifest.pdfSha256) });
        if (realPipelineImage !== undefined) {
          const date = new Date(epochSeconds * 1000);
          const minutes = date.getUTCHours() * 60 + date.getUTCMinutes();
          expect(extractPdfPages(f, jobId)[0]).toContain(
            `Date: ${date.getUTCFullYear()}-${date.getUTCMonth() + 1}-${date.getUTCDate()}/${minutes}`,
          );
        }
      }
      const before = defined(targets[0]);
      const after = defined(targets[1]);
      const compare = () =>
        f.renders.comparePdfInspections(identity, before, after);
      expect(compare().executionComparison).toMatchObject({
        before: { profileVersion: 1, datePolicyVersion: 2, rendererSeed: null },
        after: { profileVersion: 1, datePolicyVersion: 2, rendererSeed: null },
      });
      expect(compare().appliedDateComparison).toEqual({
        status: "changed_observation",
        beforeEpochSeconds: admittedAt + 60,
        afterEpochSeconds: admittedAt + 120,
      });
      // A legacy observation does not establish when the PDF compiler ran.
      f.database.raw
        .prepare(
          "UPDATE job_stage_observations SET container_sample_json=NULL WHERE job_id=? AND stage='pdf'",
        )
        .run(id);
      const legacy = await f.renders.renderManifest(identity, id);
      expect(legacy.workerObservations[0]).toMatchObject({
        appliedReproducibility: null,
      });
      expect(legacy.settingsFingerprint).toMatch(/^[a-f0-9]{64}$/);
      expect(legacy.appliedPdfSettingsFingerprint).toBeUndefined();
      expect(compare().appliedDateComparison).toEqual({
        status: "not_checked",
        beforeEpochSeconds: null,
        afterEpochSeconds: admittedAt + 120,
      });
    } finally {
      vi.useRealTimers();
      await f.close();
    }
  });

  it("removes an expired attached PDF, report and crop from private storage", async () => {
    const f = await sourcePipelineFixture();
    try {
      const timestamp = new Date(Date.now() - 3_601_000).toISOString();
      const db = f.database.pdfInspections;
      const { upload } = db.reserveUpload(
        "pipeline_user",
        "a".repeat(64),
        "b".repeat(64),
        timestamp,
      );
      const pdf = db.completeUpload(upload.id, "c".repeat(64), 15, timestamp);
      const report = db.requestUpload(pdf, timestamp);
      const crop = db.requestUpload(pdf, timestamp, {
        page: 1,
        x: 0.1,
        y: 0.1,
        width: 0.5,
        height: 0.5,
      });
      const directory = pdfInspectionUploadDirectory(
        f.config.storageRoot,
        pdf.id,
      );
      await mkdir(join(directory, "original"), { recursive: true });
      await writeFile(
        join(directory, "original", "result.pdf"),
        "%PDF-1.7\n%%EOF",
      );
      await writeFile(pdfInspectionUploadResult(directory, report.id), "{}");
      await writeFile(pdfInspectionUploadResult(directory, crop.id), "{}");

      await recoverPdfInspections(f.database, f.config);

      expect(db.upload(pdf.id)).toBeUndefined();
      expect(db.get(report.id)).toBeUndefined();
      expect(db.get(crop.id)).toBeUndefined();
      await expect(stat(directory)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await f.close();
    }
  });

  it.skipIf(realPipelineImage === undefined)(
    "names the BibTeX database in the published error for a generated .bbl",
    async () => {
      const f = await sourcePipelineFixture();
      try {
        const source = await f.renders.createSource(pdfTestIdentity, [
          {
            path: "main.tex",
            text: String.raw`\documentclass{article}
\begin{document}
See \cite{sample}.
\bibliographystyle{plain}
\bibliography{fieldnotes}
\end{document}
`,
          },
          {
            path: "fieldnotes.bib",
            text: cacheBibliography("Research & Development"),
          },
        ]);
        const job = await f.renders.createRender(pdfTestIdentity, {
          sourceId: source.id,
          entrypoint: "main.tex",
          engine: "pdflatex",
          outputs: ["pdf"],
        });
        await f.runNext();
        const report = await f.renders.diagnostics(pdfTestIdentity, job.id);
        expect(report.status, report.logExcerpt).toBe("failed");
        const artifact = defined(
          f.database.artifacts.getDownloadable(job.id, "compile.log"),
        );
        const log = await readFile(
          artifactStoragePath(f.storage, artifact),
          "utf8",
        );
        const failure =
          /main\.bbl:(\d+): Misplaced alignment tab character &\./.exec(log);
        expect(log).toContain("Running 'bibtex ");
        expect(log).toMatch(/Database file #1: .*fieldnotes\.bib/);
        expect(failure, log).not.toBeNull();
        expect(report.diagnostics, log).toContainEqual(
          expect.objectContaining({
            severity: "error",
            file: "main.bbl",
            line: Number(failure?.[1]),
            message: expect.stringMatching(
              /Misplaced alignment tab character &\..*generated from fieldnotes\.bib\./,
            ) as unknown,
          }),
        );
      } finally {
        await f.close();
      }
    },
  );

  it.skipIf(realPipelineImage === undefined)(
    "maps a chapter first opened beyond the former 4 MiB SyncTeX prefix",
    async () => {
      // Allow the Worker's full 8 MiB private map plus the public artifacts.
      const f = await sourcePipelineFixture({}, { maxOutputBytes: 10 * MIB });
      try {
        // Repeated typeset boxes produce many real records but compress well.
        // Ship each page before opening the chapter for the first time.
        const row = String.raw`\hbox{${"\\hbox{.}".repeat(100)}}`;
        const page = String.raw`\noindent\vbox{\offinterlineskip${"\\denserow".repeat(60)}}\par\clearpage`;
        const pages = 48;
        const path = "chapters/closing.tex";
        const source = await f.renders.createSource(pdfTestIdentity, [
          {
            path: "main.tex",
            text: String.raw`\documentclass{article}
\begin{document}
\def\denserow{${row}}
\def\densepage{${page}}
${"\\densepage\n".repeat(pages)}
\input{${path}}
\end{document}
`,
          },
          { path, text: "Closing chapter on the last page.\\par\n" },
        ]);
        const job = await f.renders.createRender(pdfTestIdentity, {
          sourceId: source.id,
          entrypoint: "main.tex",
          engine: "pdflatex",
          outputs: ["pdf"],
        });
        await f.runNext();
        const report = await f.renders.diagnostics(pdfTestIdentity, job.id);
        expect(report.status, report.logExcerpt).toBe("succeeded");
        const pdf = defined(
          f.database.artifacts.getDownloadable(job.id, "result.pdf"),
        );
        expect(
          f.database.artifacts.sourceMap(pdf)?.size,
          "Worker did not retain the private SyncTeX map",
        ).toBeGreaterThan(0);
        const directory = dirname(artifactStoragePath(f.storage, pdf));
        const compressed = await readFile(join(directory, "result.synctex.gz"));
        const map = gunzipSync(compressed).toString("latin1");
        const offset = map.search(/^Input:\d+:.*chapters\/closing\.tex\r?$/m);
        const context = `SyncTeX compressed=${compressed.length} expanded=${map.length} first chapter record=${offset}`;
        expect(offset, context).toBeGreaterThan(4 * MIB);
        console.info(context);
        const result = await inspectPipelinePdf(f, job.id, pdf.sha256, {
          direction: "source_to_pdf",
          path,
          line: 1,
        });
        expect(result, context).toMatchObject({
          state: "candidate",
          evidence: "canonical_synctex",
          truncated: false,
          locations: expect.arrayContaining([
            expect.objectContaining({
              page: pages + 1,
              x: expect.any(Number) as unknown,
              y: expect.any(Number) as unknown,
            }),
          ]) as unknown,
        });
      } finally {
        await f.close();
      }
    },
  );

  it.skipIf(realPipelineImage === undefined)(
    "inspects, crops and maps an exact PDF",
    async () => {
      const f = await sourcePipelineFixture();
      try {
        const identity = {
          userId: "pipeline_user",
          scopes: ["mcp:render", "mcp:read"] as const,
        };
        const job = await f.renders.createRender(identity, {
          inlineSource: pipelineDocument(
            2,
            "Exact source map and PDF inspection",
          ),
          reproducibility: { mode: "fixed", date: "2024-05-06T12:34:00Z" },
        });
        await f.runNext();
        const status = f.renders.job(identity, job.id);
        expect(status.status).toBe("succeeded");
        const pdf = defined(
          f.database.artifacts.getDownloadable(job.id, "result.pdf"),
        );
        expect(f.database.artifacts.sourceMap(pdf)?.size).toBeGreaterThan(0);
        expect(
          status.artifacts.some(({ relativePath }) =>
            relativePath.endsWith(".synctex.gz"),
          ),
        ).toBe(false);

        const inspect = (params?: PdfInspectionInput) =>
          inspectPipelinePdf(f, job.id, pdf.sha256, params);
        expect(await inspect()).toMatchObject({
          checks: {
            structure: { status: "observed", text: "passed\n" },
            navigation: { status: "observed" },
            "page-rasters": { status: "observed", truncated: false },
          },
          coverage: {
            totalPages: 2,
            pageDetailsThrough: 2,
            sampledPages: 2,
            maxSampleSidePixels: 512,
          },
        });
        expect(await inspect({ pages: [2, 1] })).toMatchObject({
          pages: [2, 1],
          columns: 2,
          mimeType: "image/jpeg",
        });
        expect(
          await inspect({ page: 1, x: 0.1, y: 0.1, width: 0.5, height: 0.5 }),
        ).toMatchObject({
          page: 1,
          mimeType: "image/jpeg",
        });
        expect(
          await inspect({
            direction: "source_to_pdf",
            path: "main.tex",
            line: 4,
          }),
        ).toMatchObject({
          state: "candidate",
          evidence: "canonical_synctex",
        });
        const target = { jobId: job.id, pdfSha256: pdf.sha256 };
        expect(
          f.renders.comparePdfInspections(identity, target, target),
        ).toMatchObject({
          visual: "same_observation",
          samePdfBytes: true,
          visualCoverage: { comparedPages: 2, changedPreviewPages: [] },
        });

        const timestamp = new Date().toISOString();
        const db = f.database.pdfInspections;
        const { upload } = db.reserveUpload(
          identity.userId,
          "d".repeat(64),
          "e".repeat(64),
          timestamp,
        );
        const bytes = await readFile(
          artifactStoragePath(f.config.storageRoot, pdf),
        );
        const directory = join(
          pdfInspectionUploadDirectory(f.config.storageRoot, upload.id),
          "original",
        );
        await mkdir(directory, { recursive: true });
        await writeFile(join(directory, "result.pdf"), bytes);
        db.requestUpload(
          db.completeUpload(upload.id, pdf.sha256, bytes.length, timestamp),
          timestamp,
        );
        const runInspection = async () => {
          const row = defined(
            db.claim(f.config.workerId, new Date().toISOString()),
          );
          expect(row).toMatchObject({ upload_id: upload.id, job_id: null });
          await processPdfInspection(f.database, f.config, row);
        };
        await runInspection();
        expect(
          await f.renders.attachedPdfInspection(
            identity,
            upload.id,
            pdf.sha256,
          ),
        ).toMatchObject({
          state: "ready",
          pdfSha256: pdf.sha256,
          report: {
            checks: { structure: { text: "passed\n" } },
            coverage: { totalPages: 2, pageDetailsThrough: 2, sampledPages: 2 },
          },
        });
        const crop = { page: 2, x: 0.1, y: 0.1, width: 0.5, height: 0.5 };
        expect(
          (
            await f.renders.attachedPdfInspection(
              identity,
              upload.id,
              pdf.sha256,
              crop,
            )
          ).state,
        ).toBe("queued");
        await runInspection();
        expect(
          await f.renders.attachedPdfInspection(
            identity,
            upload.id,
            pdf.sha256,
            crop,
          ),
        ).toMatchObject({
          state: "ready",
          report: { page: 2, mimeType: "image/jpeg" },
        });

        // A PDF with a header but no trailer must reach the real qpdf parser.
        const broken = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n");
        const digest = createHash("sha256").update(broken).digest("hex");
        const { upload: damaged } = db.reserveUpload(
          identity.userId,
          "a".repeat(64),
          "b".repeat(64),
          timestamp,
        );
        const original = join(
          pdfInspectionUploadDirectory(f.config.storageRoot, damaged.id),
          "original",
        );
        await mkdir(original, { recursive: true });
        await writeFile(join(original, "result.pdf"), broken);
        db.requestUpload(
          db.completeUpload(damaged.id, digest, broken.length, timestamp),
          timestamp,
        );
        const row = defined(
          db.claim(f.config.workerId, new Date().toISOString()),
        );
        expect(row.upload_id).toBe(damaged.id);
        await processPdfInspection(f.database, f.config, row);
        expect(
          await f.renders.attachedPdfInspection(identity, damaged.id, digest),
        ).toMatchObject({
          state: "ready",
          report: {
            checks: { structure: { status: "observed", text: "failed\n" } },
          },
        });
      } finally {
        await f.close();
      }
    },
  );

  it.skipIf(realPipelineImage === undefined)(
    "reports mixed page geometry, Japanese text and fonts, bookmarks and a page with no text",
    async () => {
      const f = await sourcePipelineFixture();
      try {
        const source = await f.renders.createSource(pdfTestIdentity, [
          { path: "main.tex", text: qualityDocument() },
          {
            path: "figure.png",
            base64:
              "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==",
          },
        ]);
        const target = await renderQualityFixture(f, source.id);
        const report = await inspectQualityFixture(f, target);
        expect(report).toMatchObject({
          coverage: { totalPages: 3, pageDetailsThrough: 3, sampledPages: 3 },
          visual: "not_checked",
          sourceComparison: "not_checked",
        });
        const pageInfo = observation(report, "page-info");
        expect(pageInfo).toMatch(/^Title:\s+組版の検査$/mu);
        // pdfinfo reports the unrotated MediaBox in points.
        for (const [page, widthMm, heightMm] of [
          [1, 210, 297],
          [2, 148, 210],
          [3, 105, 148],
        ] as const) {
          const [, width, height] =
            pageInfo.match(
              new RegExp(
                "Page\\s+" +
                  String(page) +
                  "\\s+MediaBox:\\s+0\\.00\\s+0\\.00\\s+([\\d.]+)\\s+([\\d.]+)",
              ),
            ) ?? [];
          expect((Number(width) * 25.4) / 72).toBeCloseTo(widthMm, 1);
          expect((Number(height) * 25.4) / 72).toBeCloseTo(heightMm, 1);
        }
        expect(pageInfo).toMatch(/Page\s+2 rot:\s+90/u);
        expect(pageInfo).toMatch(
          /Page\s+2 CropBox:\s+10\.00\s+10\.00\s+400\.00\s+550\.00/u,
        );
        const document = defined(f.database.previews.document(target.jobId));
        const sizes = defined(f.database.previews.pageSizes(document));
        // Compare the same calculation used by both browser views with real
        // PNG headers, including the rotated page with a smaller CropBox.
        for (const [page, resolution] of [
          [1, { mode: "dpi", value: 96 }],
          [2, { mode: "widthPx", value: 801 }],
          [3, { mode: "heightPx", value: 607 }],
        ] as const) {
          const planned = plannedPreviewSize(
            defined(sizes[page - 1]),
            resolution,
          );
          if (page === 2) expect(planned.width).toBeGreaterThan(planned.height);
          const png = await f.withPreviewWorker(() =>
            f.renders.artifact(
              pdfTestIdentity,
              target.jobId,
              previewRelativePath(page, resolution),
            ),
          );
          expect(png.bytes.readUInt32BE(16)).toBe(planned.width);
          expect(png.bytes.readUInt32BE(20)).toBe(planned.height);
        }
        const fontInfo = observation(report, "font-info");
        expect(fontInfo).toMatch(/HaranoAjiMincho/u);
        expect(fontInfo).toMatch(
          /\b(?:LMRoman|LatinModernRoman)\d*-Bold(?=[ \t])/u,
        );
        expect(fontInfo).toMatch(/LatinModernMath/u);
        const pages = extractPdfPages(f, target.jobId);
        expect(observation(report, "extracted-text")).toBe(pages.join(""));
        expect(pages[0]).toContain("日本語本文");
        expect(pages[0]).toContain("Bold sample");
        expect(pages[0]).toContain("Heading");
        expect(defined(pages[0]).normalize("NFKC")).toMatch(
          /\bx\s*2\s*\+\s*1\b/u,
        );
        expect(pages[1]).toContain("Second page");
        expect(pages[2]?.trim()).toBe("");
        const navigation: unknown = JSON.parse(
          observation(report, "navigation"),
        );
        expect(navigation).toMatchObject({
          outlines: [
            {
              title: "Heading x squared",
              kids: [{ title: "詳細" }],
            },
          ],
        });
      } finally {
        await f.close();
      }
    },
  );

  it.skipIf(realPipelineImage === undefined)(
    "compares distinct PDFs for a body-font edit, metadata edit, content edit and layout edit",
    async () => {
      const f = await sourcePipelineFixture();
      try {
        const baseline = {
          font: "Latin Modern Roman",
          title: "Baseline title",
          text: "Keep this equation.",
          left: "20mm",
          paper: "a4paper",
        };
        const render = async (change: Partial<typeof baseline>) => {
          const { font, title, text, left, paper } = { ...baseline, ...change };
          const source = await f.renders.createSource(pdfTestIdentity, [
            {
              path: "main.tex",
              text: [
                "\\documentclass{article}",
                "\\usepackage[" +
                  paper +
                  ",left=" +
                  left +
                  ",right=20mm]{geometry}",
                "\\usepackage{unicode-math}",
                "\\usepackage{hyperref}",
                "\\input{body-font.tex}",
                "\\setmathfont{Latin Modern Math}",
                "\\hypersetup{pdftitle={" + title + "}}",
                "\\pagestyle{empty}",
                "\\begin{document}",
                text + " $x+1$.",
                "\\end{document}",
              ].join("\n"),
            },
            { path: "body-font.tex", text: "\\setmainfont{" + font + "}" },
          ]);
          const target = await renderQualityFixture(f, source.id);
          return { target, report: await inspectQualityFixture(f, target) };
        };
        const preflight = documentProbeSchema.parse({
          engine: "lualatex",
          font: baseline.font,
        });
        expect(f.renders.documentProbe(pdfTestIdentity, preflight).state).toBe(
          "queued",
        );
        const probe = defined(
          f.database.documentProbes.claim(
            f.config.workerId,
            new Date().toISOString(),
          ),
        );
        await processDocumentProbe(f.database, f.config, probe);
        expect(
          f.renders.documentProbe(pdfTestIdentity, preflight),
        ).toMatchObject({
          state: "ready",
          code: "DOCUMENT_PROBE_COMPILED",
          input: { font: baseline.font },
        });
        const before = await render({});
        expect(observation(before.report, "extracted-text")).toContain(
          "Keep this equation.",
        );
        expect(observation(before.report, "font-info")).toMatch(
          latinModernRomanFont,
        );
        const changedFont = await render({ font: "TeX Gyre Pagella" });
        const compare = (after: typeof before) =>
          f.renders.comparePdfInspections(
            pdfTestIdentity,
            before.target,
            after.target,
          );
        expect(compare(changedFont)).toMatchObject({
          samePdfBytes: false,
          sameEngine: true,
          sameRuntime: true,
          extractedText: "same_observation",
          fontInventory: "changed_observation",
          visual: "changed_observation",
          sourceComparison: "changed_observation",
          documentMeaning: "not_checked",
          visualCoverage: {
            comparedPages: 1,
            changedPreviewPages: [1],
            maxPageSidePixels: 512,
            pagePairing: "physical_page_number",
          },
        });
        const finalFonts = observation(changedFont.report, "font-info");
        expect(finalFonts).toMatch(/TeXGyrePagella/u);
        expect(finalFonts).not.toMatch(latinModernRomanFont);
        expect(finalFonts).toMatch(/LatinModernMath/u);
        // The original main font is still installed, but this PDF replaced it.
        const required = await f.renders.documentRequirements(
          pdfTestIdentity,
          "lualatex",
          ["TeXGyrePagella-Regular", "LMRoman10-Regular"].map(
            (postScriptName) => ({
              kind: "font" as const,
              name: postScriptName,
              postScriptName,
            }),
          ),
          undefined,
          undefined,
          changedFont.target,
        );
        expect(required.renderedPdfFonts).toMatchObject({
          status: "compared",
          items: [{ state: "listed" }, { state: "not_listed" }],
          finalQuality: "not_checked",
        });
        expect(observation(changedFont.report, "extracted-text")).toContain(
          "Keep this equation.",
        );
        const metadata = await render({ title: "Changed title" });
        expect(compare(metadata)).toMatchObject({
          samePdfBytes: false,
          extractedText: "same_observation",
          pageInfoAndMetadata: "changed_observation",
          pageInfo: "same_observation",
          pdfMetadata: "changed_observation",
          visual: "same_observation",
        });
        const content = await render({ text: "Changed content." });
        expect(compare(content)).toMatchObject({
          samePdfBytes: false,
          extractedText: "changed_observation",
          visual: "changed_observation",
        });
        const layout = await render({ left: "35mm" });
        expect(compare(layout)).toMatchObject({
          samePdfBytes: false,
          extractedText: "same_observation",
          visual: "changed_observation",
        });
        const paper = await render({ paper: "letterpaper" });
        expect(compare(paper)).toMatchObject({
          pageInfo: "changed_observation",
          pdfMetadata: "same_observation",
        });
        for (const after of [changedFont, metadata, content, layout, paper])
          expect(observation(after.report, "versions")).toBe(
            observation(before.report, "versions"),
          );
      } finally {
        await f.close();
      }
    },
  );

  it.skipIf(realPipelineImage === undefined)(
    "marks long extraction and sampled coverage as incomplete on a real PDF",
    async () => {
      const f = await sourcePipelineFixture();
      try {
        const paragraph =
          "This line contributes text to the bounded PDF observation.";
        const page = Array.from({ length: 15 }, () => paragraph + "\\par").join(
          "\n",
        );
        const source = await f.renders.createSource(pdfTestIdentity, [
          {
            path: "main.tex",
            text: pipelineDocument(13, page + "\n"),
          },
        ]);
        const target = await renderQualityFixture(f, source.id);
        const report = await inspectQualityFixture(f, target);
        expect(report).toMatchObject({
          checks: { "extracted-text": { status: "observed", truncated: true } },
          coverage: {
            totalPages: 13,
            pageDetailsThrough: 13,
            sampledPages: 12,
          },
          visual: "not_checked",
          sourceComparison: "not_checked",
        });
        expect(
          f.renders.comparePdfInspections(pdfTestIdentity, target, target),
        ).toMatchObject({
          samePdfBytes: true,
          extractedText: "not_checked",
          documentMeaning: "not_checked",
        });
      } finally {
        await f.close();
      }
    },
  );

  it.skipIf(realPipelineImage === undefined)(
    "extracts text from a font without ToUnicode and retains both columns",
    async () => {
      const f = await sourcePipelineFixture();
      try {
        const source = await f.renders.createSource(pdfTestIdentity, [
          {
            path: "main.tex",
            text: [
              "\\documentclass[twocolumn]{article}",
              "\\pagestyle{empty}",
              "\\begin{document}",
              "\\pdfgentounicode=0",
              "Left column first.\\par Left column second.",
              "\\newpage",
              "Right column first.\\par Right column second.",
              "\\end{document}",
            ].join("\n"),
          },
        ]);
        const target = await renderQualityFixture(f, source.id, "pdflatex");
        const report = await inspectQualityFixture(f, target);
        expect(observation(report, "font-info")).toMatch(
          /^[A-Z]{6}\+CMR10\s+.*\s+yes\s+yes\s+no\s+\d+\s+\d+\s*$/mu,
        );
        const extracted = observation(report, "extracted-text");
        expect(extracted).toContain("Left column first.");
        expect(extracted).toContain("Left column second.");
        expect(extracted).toContain("Right column first.");
        expect(extracted).toContain("Right column second.");
        expect(report).toMatchObject({
          coverage: { totalPages: 1, pageDetailsThrough: 1 },
          sourceComparison: "not_checked",
          visual: "not_checked",
        });
      } finally {
        await f.close();
      }
    },
  );

  it.skipIf(realPipelineImage === undefined)(
    "checks installed requirements and measures document loading on the same pinned Runtime",
    async () => {
      const f = await sourcePipelineFixture({}, { listenForHttp: false });
      try {
        const runtimeDigest = defined(realPipelineImage);
        expect(f.config.image).toBe(runtimeDigest);
        const inventoryFile = await collectDocumentRequirementsInventory(
          runtimeDigest,
          (args: string[]) =>
            execFileSync("docker", args, {
              encoding: "utf8",
              timeout: 30_000,
              maxBuffer: documentRequirementsTransferMaxBytes + 1,
            }),
        );
        expect(Buffer.byteLength(inventoryFile)).toBeLessThan(
          documentRequirementsInventoryMaxBytes / 2,
        );
        const environment = join(f.root, "environment");
        await mkdir(environment);
        await writeFile(
          join(environment, "document-requirements.json"),
          inventoryFile,
        );
        const files = await new DocumentRequirementInventory(
          environment,
          runtimeDigest,
        ).texFontFiles();
        expect(files.metrics.has("cmr10.tfm")).toBe(true);
        expect(files.definitions.size).toBeGreaterThan(0);

        const texRequirements = [
          { kind: "class", name: "ltjsarticle" },
          { kind: "package", name: "amsmath" },
          { kind: "package", name: "fontspec" },
          { kind: "package", name: "luatexja-fontspec" },
          { kind: "package", name: "unicode-math" },
          { kind: "distribution", name: "luatexja" },
        ] as const;
        for (const { kind, name } of texRequirements) {
          if (kind === "distribution") continue;
          const filename = name + (kind === "class" ? ".cls" : ".sty");
          expect(
            await f.renders.checkPackages(pdfTestIdentity, [name, filename]),
          ).toMatchObject([
            { name, available: true, state: "installed" },
            { name: filename, available: true, state: "installed" },
          ]);
        }
        const checks = [
          ...texRequirements,
          {
            kind: "font",
            name: "Harano Aji Mincho",
            style: "Bold",
            characters: "字",
          },
          { kind: "font", name: "Latin Modern Math", math: true },
          { kind: "font", name: "Latin Modern Math", style: "Bold" },
          { kind: "feature", name: "shell_escape" },
        ] as const;
        const inventory = await f.renders.documentRequirements(
          pdfTestIdentity,
          "lualatex",
          checks,
        );
        expect(inventory).toMatchObject({
          runtimeDigest,
          engine: "lualatex",
          checkerVersion: DOCUMENT_CHECKER_VERSION,
          inventoryVersion: 3,
          items: [
            ...texRequirements.map(({ kind, name }) => ({
              kind,
              canonicalName: name,
              state: "installed",
              loadable: "not_checked",
              evidence: "runtime_inventory",
            })),
            {
              kind: "font",
              state: "installed",
              loadable: "not_checked",
              evidence: "fontconfig_face_and_charset",
              missingCodePoints: [],
            },
            { kind: "font", state: "installed", mathSupport: "not_checked" },
            { kind: "font", state: "missing_style", loadable: "not_checked" },
            {
              kind: "feature",
              state: "unsupported_by_sandbox",
              evidence: "sandbox_policy",
            },
          ],
        });
        const probe = async (input: DocumentProbe) => {
          const started = f.renders.documentProbe(pdfTestIdentity, input);
          expect(started).toMatchObject({ state: "queued", runtimeDigest });
          const request = defined(
            f.database.documentProbes.claim(
              f.config.workerId,
              new Date().toISOString(),
            ),
          );
          expect(request).toMatchObject({
            id: started.probeId,
            runtime_image: runtimeDigest,
          });
          await processDocumentProbe(f.database, f.config, request);
          const finished = f.renders.documentProbe(pdfTestIdentity, input);
          expect(finished).toMatchObject({
            probeId: started.probeId,
            runtimeDigest,
            checkerVersion: DOCUMENT_CHECKER_VERSION,
            requestFingerprint: started.requestFingerprint,
            scope: "isolated_synthetic_document",
          });
          const {
            state,
            code,
            evidence,
            scope,
            requestFingerprint,
            checkerVersion,
          } = finished;
          return {
            input,
            state,
            code,
            evidence,
            scope,
            requestFingerprint,
            checkerVersion,
          };
        };
        const japanese = await probe(
          documentProbeSchema.parse({
            engine: "lualatex",
            documentClass: "ltjsarticle",
            japanese: true,
            font: "Harano Aji Mincho",
            mathFont: "Latin Modern Math",
            packages: ["amsmath"],
            fontFaces: [
              { postScriptName: "HaranoAjiMincho-Bold", characters: "字" },
              {
                postScriptName: "LMRoman10-Bold",
                characters: "A日字\uFE0F",
                math: true,
              },
              { postScriptName: "LatinModernMath-Regular", math: true },
              { postScriptName: "RendererProbeMissing-Bold" },
            ],
          }),
        );
        expect(japanese).toMatchObject({
          state: "ready",
          code: "DOCUMENT_PROBE_COMPILED",
          evidence: {
            outcome: "compiled",
            fontFaces: [
              {
                postScriptName: "HaranoAjiMincho-Bold",
                load: "loaded",
                glyphs: [{ codePoint: "U+5B57", outcome: "rendered" }],
              },
              {
                postScriptName: "LMRoman10-Bold",
                load: "loaded",
                mathSupport: "missing",
                glyphs: [
                  { codePoint: "U+0041", outcome: "rendered" },
                  { codePoint: "U+65E5", outcome: "missing_glyph" },
                  { codePoint: "U+5B57", outcome: "not_checked" },
                  { codePoint: "U+FE0F", outcome: "not_checked" },
                ],
              },
              {
                postScriptName: "LatinModernMath-Regular",
                load: "loaded",
                mathSupport: "present",
                glyphs: [],
              },
              {
                postScriptName: "RendererProbeMissing-Bold",
                load: "load_failed",
                glyphs: [],
              },
            ],
          },
        });
        const fontspec = { documentClass: "article", packages: ["fontspec"] };
        const compatible = await probe(
          documentProbeSchema.parse({ ...fontspec, engine: "lualatex" }),
        );
        expect(compatible).toMatchObject({
          state: "ready",
          evidence: { outcome: "compiled" },
        });
        const incompatible = await probe(
          documentProbeSchema.parse({ ...fontspec, engine: "pdflatex" }),
        );
        expect(incompatible).toMatchObject({
          state: "failed",
          evidence: { outcome: "incompatible_engine" },
        });
        const missingImport = await probe(
          documentProbeSchema.parse({
            engine: "lualatex",
            packages: ["lrprobemissing370"],
          }),
        );
        expect(missingImport).toMatchObject({
          state: "failed",
          evidence: { outcome: "missing_import" },
        });
        expect(
          f.database.raw
            .prepare(
              `SELECT (SELECT count(*) FROM jobs) AS jobs,
                             (SELECT count(*) FROM projects) AS projects,
                             (SELECT count(*) FROM sources) AS sources`,
            )
            .get(),
        ).toMatchObject({ jobs: 0, projects: 0, sources: 0 });

        const recordPath = process.env.DOCUMENT_REQUIREMENTS_EVIDENCE_PATH;
        if (recordPath !== undefined) {
          await writeFile(
            recordPath,
            JSON.stringify(
              {
                schemaVersion: 1,
                runtimeDigest,
                inventoryCheck: { requirements: checks, result: inventory },
                syntheticProbes: [
                  japanese,
                  compatible,
                  incompatible,
                  missingImport,
                ],
              },
              null,
              2,
            ) + "\n",
            { flag: "wx" },
          );
        }
      } finally {
        await f.close();
      }
    },
  );

  it.skipIf(realPipelineImage === undefined)(
    "detects inline overflow and a blank middle page in a narrow Japanese handout and checks revised content",
    async () => {
      const f = await sourcePipelineFixture();
      try {
        const render = async (fixed: boolean) => {
          const spacing = fixed ? "" : "\\hspace{110mm}";
          const table =
            "\\begin{tabular}{@{}ll@{}}入力 & 出力\\\\ 1 & 2\\end{tabular}";
          const source = await f.renders.createSource(pdfTestIdentity, [
            {
              path: "main.tex",
              text: [
                "\\documentclass{ltjsarticle}",
                "\\usepackage[a6paper,margin=12mm]{geometry}",
                "\\usepackage{amsmath}",
                "\\pagestyle{empty}",
                "\\begin{document}",
                fixed ? "\\section{関数}" : "\\textbf{関数}\\par",
                "\\noindent\\mbox{領域 $D$" + spacing + "の関数 $f(x,y)$}",
                "\\[\\int_0^1 (1-x)\\,\\mathrm{d}x = \\frac{1}{2}\\]",
                "\\newpage",
                fixed ? "" : "\\null\\newpage",
                fixed ? "\\section{結果}" : "\\textbf{結果}\\par",
                table,
                fixed ? "" : "\\par Remove this obsolete note.",
                "\\end{document}",
              ].join("\n"),
            },
          ]);
          const target = await renderQualityFixture(f, source.id);
          return {
            target,
            report: await inspectQualityFixture(f, target),
            diagnostics: await f.renders.diagnostics(
              pdfTestIdentity,
              target.jobId,
            ),
          };
        };
        const before = await render(false);
        const after = await render(true);
        expect(JSON.stringify(before.diagnostics)).toContain("Overfull");
        expect(JSON.stringify(after.diagnostics)).not.toContain("Overfull");
        const originalText = observation(before.report, "extracted-text");
        expect(originalText).toContain("Remove this obsolete note.");
        const pages = extractPdfPages(f, before.target.jobId);
        expect(pages[1]?.trim()).toBe("");
        expect(pages[2]).toContain("Remove this obsolete note.");
        expect(before.report).toMatchObject({
          coverage: { totalPages: 3, sampledPages: 3 },
        });
        const text = observation(after.report, "extracted-text");
        expect(text).not.toContain("Remove this obsolete note.");
        expect(text).toContain("関数");
        expect(text).toContain("出力");
        expect(after.report).toMatchObject({
          coverage: { totalPages: 2, sampledPages: 2 },
          visual: "not_checked",
        });
      } finally {
        await f.close();
      }
    },
  );

  it.skipIf(realPipelineImage === undefined)(
    "reuses a real Draft seed after a body edit and rebuilds after bibliography, image or file edits",
    async () => {
      const cache = await draftCacheFixture(true);
      try {
        const diagnostic = diagnosticWriter(cache.storage, "renderer-worker");
        cache.config.diagnostic = diagnostic;
        const preview = async (
          warm: boolean,
          expectedText: string,
          options?: Parameters<typeof cache.preview>[1],
        ) => {
          const result = await cache.preview(warm, options);
          expect(result.pages().join("\n")).toContain(expectedText);
          await diagnostic.flush();
          const records = await readFile(
            join(cache.storage, "diagnostics", "renderer-worker.jsonl"),
            "utf8",
          );
          const last = defined(records.trimEnd().split("\n").at(-1));
          expect(JSON.parse(last)).toMatchObject({
            event: "renderer_worker.draft_preview_completed",
            jobId: result.jobId,
            workCacheHit: warm,
            compileMs: expect.any(Number) as unknown,
            validationMs: expect.any(Number) as unknown,
          });
          return result;
        };
        await preview(false, "First paragraph.");
        await cache.editDocument({ body: "Edited paragraph." });
        await preview(true, "Edited paragraph.");
        await cache.saveText(
          "refs.bib",
          cacheBibliography("Updated Reference"),
        );
        const withBlack = await preview(false, "Updated Reference");
        await cache.replaceImage();
        const withWhite = await preview(false, "Updated Reference");
        expect(withWhite.raster(1).equals(withBlack.raster(1))).toBe(false);
        await cache.saveText("chapter.tex", "Updated chapter.");
        // The previous four renders have filled this project's cache quota.
        await preview(false, "Updated chapter.", { cacheStored: false });
      } finally {
        await cache.close();
      }
    },
  );

  describe("Draft preview cache invalidation", () => {
    it.skipIf(realPipelineImage !== undefined)(
      "discards a canceled Draft between cache reservation and PDF publication",
      async () => {
        const cache = await draftCacheFixture();
        try {
          const { jobId } = cache.queue();
          const usage = () =>
            cache.database.jobs.storageBreakdownForUser(pdfTestIdentity.userId);
          const events: unknown[] = [];
          cache.config.diagnostic = ({ event }) => {
            events.push(event);
            if (event === "renderer_worker.draft_work_cache_stored")
              cache.database.jobs.cancel(jobId, new Date().toISOString());
          };
          await cache.runNext();
          delete cache.config.diagnostic;
          expect(events).toContain("renderer_worker.draft_work_cache_stored");
          expect(events).not.toContain(
            "renderer_worker.draft_preview_completed",
          );
          expect(cache.database.jobs.get(jobId)).toMatchObject({
            status: "canceled",
            lease_owner: null,
          });
          expect(cache.database.drafts.renderInput(jobId)?.files).toEqual([]);
          expect(
            cache.database.artifacts.getDownloadable(jobId, "result.pdf"),
          ).toBeUndefined();
          expect(usage()).toMatchObject({
            draftCacheBytes: 0,
            reservedOutputBytes: 0,
            outputBytes: 0,
          });
          const root = join(cache.storage, "jobs", jobId);
          for (const directory of ["attempts", "outputs"])
            expect(await readdir(join(root, directory))).toEqual([]);
          await cache.editDocument({ body: "Retry after cancellation." });
          await cache.preview(false);
        } finally {
          delete cache.config.diagnostic;
          await cache.close();
        }
      },
      30000,
    );

    it.skipIf(realPipelineImage !== undefined)(
      "keeps a failed Draft private and serves a clean retry when no cache entry fits",
      async () => {
        const cache = await draftCacheFixture(false, true);
        try {
          const failed = cache.queue();
          cache.failNextPdf(1);
          await cache.runNext();
          expect(cache.database.jobs.get(failed.jobId)?.status).toBe("failed");
          expect(
            cache.database.artifacts.getDownloadable(
              failed.jobId,
              "result.pdf",
            ),
          ).toBeUndefined();
          expect(
            cache.database.drafts.renderInput(failed.jobId)?.files,
          ).toEqual([]);
          const user = pdfTestIdentity.userId;
          expect(
            cache.database.jobs.storageBreakdownForUser(user),
          ).toMatchObject({ draftCacheBytes: 0, reservedOutputBytes: 0 });
          // One eighth of this budget leaves no room for a receipt.
          cache.config.draftWorkCacheBytes = 7;
          const retry = await cache.preview(false, { cacheStored: false });
          const metrics = await draftMeasurements(cache, user, retry.jobId);
          expect(metrics).toMatchObject({
            phaseSeconds: { compile: 2, pdfinfo: 1 },
            cpuUsageUs: 123,
            memoryPeakBytes: 4096,
            ioReadBytes: 0,
            ioWriteBytes: 16,
            sampledTemporaryBytes: 1024,
            workCacheUsed: false,
            stored: { draftCacheBytes: 0, reservedOutputBytes: 0 },
          });
          expect(metrics.transferBytes).toBeGreaterThan(0);
          expect(metrics.inspectionMs).toBeGreaterThanOrEqual(0);
          expect(cache.queue()).toMatchObject({
            jobId: retry.jobId,
            reused: true,
          });
        } finally {
          await cache.close();
        }
      },
      30000,
    );

    it("reuses a completed preview, then uses a working seed for a body-only edit", async () => {
      const cache = await draftCacheFixture();
      try {
        const original = await cache.preview(false);
        cache.database.raw
          .prepare(
            "UPDATE jobs SET completed_at=?,artifact_retention_hours=72 WHERE id=?",
          )
          .run(
            new Date(Date.now() - 48 * 3_600_000).toISOString(),
            original.jobId,
          );
        expect(cache.queue()).toMatchObject({
          jobId: original.jobId,
          reused: true,
        });
        await cache.editDocument({ body: "Edited paragraph." });
        const warm = await cache.preview(true);
        if (realPipelineImage !== undefined) {
          const cold = await cache.preview(false, { clean: true });
          const pages = warm.pages();
          expect(pages).toHaveLength(2);
          expect(pages[0]).toContain("Edited paragraph.");
          expect(pages[0]).toMatch(/Cross-page reference\s+2 on page\s+2\./);
          expect(pages[0]).toMatch(/Reference\s+\[1\]/);
          expect(pages[1]).toContain("First Reference");
          expect(pages).toEqual(cold.pages());
          for (const page of [1, 2])
            expect(warm.raster(page).equals(cold.raster(page))).toBe(true);
        }
      } finally {
        await cache.close();
      }
    });

    it.each([
      [
        "a legacy seed",
        "UPDATE job_stage_observations SET container_sample_json=json_remove(container_sample_json, '$.draftWorkCacheVersion') WHERE job_id=? AND stage='pdf'",
      ],
      [
        "no stage observation",
        "DELETE FROM job_stage_observations WHERE job_id=? AND stage='pdf'",
      ],
    ])("rebuilds a retained preview with %s", async (_, simulateUpgrade) => {
      const cache = await draftCacheFixture();
      try {
        await cache.preview(false);
        await cache.editDocument({ body: "Edited paragraph." });
        const legacy = await cache.preview(true);
        expect(
          cache.database.raw.prepare(simulateUpgrade).run(legacy.jobId).changes,
        ).toBe(1);
        const replacement = await cache.preview(true);
        expect(replacement.jobId).not.toBe(legacy.jobId);
        expect(cache.queue()).toMatchObject({
          jobId: replacement.jobId,
          reused: true,
        });
      } finally {
        await cache.close();
      }
    });

    it.skipIf(realPipelineImage === undefined)(
      "matches the clean PDF when a body conditional disables the table of contents",
      async () => {
        const cache = await draftCacheFixture();
        try {
          const baseline = await cache.preview(false);
          expect(baseline.pages().join("\n")).toContain("Table state present.");
          await cache.editDocument({ contentsEnabled: false });
          const warm = await cache.preview(true);
          const cold = await cache.preview(false, { clean: true });
          const coldPages = cold.pages();
          expect(coldPages.join("\n")).toContain("Table state absent.");
          expect(warm.pages()).toEqual(coldPages);
          for (const [index] of coldPages.entries())
            expect(warm.raster(index + 1).equals(cold.raster(index + 1))).toBe(
              true,
            );
        } finally {
          await cache.close();
        }
      },
    );

    const changes: Array<{
      name: string;
      edit: (cache: DraftCacheFixture) => void | Promise<void>;
      text?: string;
      rasterChanges?: boolean;
      engine?: DraftUpdate["engine"];
      warm?: boolean;
      externalBibliography?: boolean;
    }> = [
      {
        name: "preamble",
        edit: (cache) =>
          cache.editDocument({
            preamble: "\\renewcommand{\\contentsname}{Updated Contents}",
          }),
        text: "Updated Contents",
      },
      {
        name: "bibliography",
        edit: (cache) =>
          cache.saveText("refs.bib", cacheBibliography("Updated Reference")),
        text: "Updated Reference",
        externalBibliography: true,
      },
      {
        name: "image",
        edit: (cache) => cache.replaceImage(),
        rasterChanges: true,
      },
      {
        name: "included file",
        edit: (cache) => cache.saveText("chapter.tex", "Updated chapter."),
        text: "Updated chapter.",
      },
      {
        name: "file deletion",
        edit: (cache) =>
          cache.update({ files: [{ path: "chapter.tex", remove: true }] }),
        text: "Chapter removed.",
      },
      {
        name: "graphics option",
        edit: (cache) => cache.editDocument({ figureWidth: "30mm" }),
        rasterChanges: true,
      },
      {
        name: "entrypoint setting",
        edit: (cache) =>
          cache.update({ files: [], entrypoint: "alternate.tex" }),
        text: "Entrypoint alternate.",
      },
      {
        name: "engine switch",
        edit: (cache) => cache.update({ files: [], engine: "pdflatex" }),
        engine: "pdflatex",
      },
      {
        name: "table of contents removal",
        edit: (cache) => cache.editDocument({ contents: false }),
        text: "Table state absent.",
        warm: true,
      },
    ];
    it.each(changes)(
      "rebuilds after a change to $name",
      async ({
        edit,
        text,
        rasterChanges,
        engine,
        warm = false,
        externalBibliography,
      }) => {
        const cache = await draftCacheFixture(externalBibliography);
        try {
          const before = await cache.preview(false);
          await edit(cache);
          const after = await cache.preview(warm);
          expect(after.jobId).not.toBe(before.jobId);
          if (engine !== undefined)
            expect(cache.database.jobs.get(after.jobId)?.engine).toBe(engine);
          if (realPipelineImage !== undefined) {
            if (text !== undefined) {
              expect(before.pages().join("\n")).not.toContain(text);
              expect(after.pages().join("\n")).toContain(text);
            }
            if (rasterChanges)
              expect(after.raster(1).equals(before.raster(1))).toBe(false);
          }
        } finally {
          await cache.close();
        }
      },
    );

    // The Worker sees the immutable image ID. These fixture image IDs model
    // separate changes to renderer code, installed fonts, and installed packages.
    it.skipIf(realPipelineImage !== undefined).each([
      ["image", { revision: 2 }],
      ["installed fonts", { fonts: ["lm", "noto"] }],
      [
        "installed packages",
        { packages: ["latexmk", "collection-langjapanese"] },
      ],
    ] as const)(
      "invalidates both cache paths after a change to %s",
      async (_, change) => {
        const cache = await draftCacheFixture();
        try {
          const inventory = {
            revision: 1,
            fonts: ["lm"],
            packages: ["latexmk"],
          };
          const imageId = (content: {
            revision: number;
            fonts: readonly string[];
            packages: readonly string[];
          }) =>
            "sha256:" +
            createHash("sha256").update(JSON.stringify(content)).digest("hex");
          cache.config.image = imageId(inventory);
          await cache.preview(false);
          await cache.editDocument({ body: "Edited paragraph." });
          const oldRuntime = await cache.preview(true);
          expect(cache.queue()).toMatchObject({
            jobId: oldRuntime.jobId,
            reused: true,
          });

          cache.config.image = imageId({ ...inventory, ...change });
          // The same frozen version previously hit the completed cache and
          // still has an older compatible seed under the original image.
          const newRuntime = await cache.preview(false);
          expect(newRuntime.jobId).not.toBe(oldRuntime.jobId);
          expect(
            cache.database.jobs.get(newRuntime.jobId)?.runtime_digest,
          ).toBe(cache.config.image);
          await cache.editDocument({ body: "Another paragraph." });
          await cache.preview(true);
        } finally {
          await cache.close();
        }
      },
    );
  });
  it.skipIf(realPipelineImage === undefined).each([5000, 10000])(
    "keeps an actual Docker outer timeout at %ims and renders normally afterward",
    async (timeout) => {
      const f = await sourcePipelineFixture();
      try {
        const source = await f.renders.createSource(
          { userId: "pipeline_user", scopes: ["mcp:render", "mcp:read"] },
          [
            {
              path: "main.tex",
              text: pipelineDocument(1, "\\directlua{while true do end}"),
            },
          ],
        );
        f.config.jobTimeoutMs = timeout;
        const ticket = await f.client.createSourceJob(
          source.id,
          "main.tex",
          `pipeline-outer-timeout-${timeout}`,
          ["pdf"],
        );
        await f.runNext();
        const job = await f.client.job(ticket.jobId, ticket.jobTicket);
        expect(job).toMatchObject({
          status: "timeout",
          errorCode: "JOB_TIMEOUT",
        });
        const log = defined(
          f.database.artifacts.getDownloadable(ticket.jobId, "compile.log"),
        );
        const errors = defined(
          f.database.artifacts.getDownloadable(ticket.jobId, "errors.json"),
        );
        expect(
          (await readFile(artifactStoragePath(f.storage, log))).length,
        ).toBeGreaterThan(0);
        expect(job.errorMessage).toContain("overall job timeout");
        expect(
          JSON.parse(
            await readFile(artifactStoragePath(f.storage, errors), "utf8"),
          ) as unknown,
        ).toMatchObject({ success: false });
        f.config.jobTimeoutMs = 90000;
        const project = join(f.root, `after-timeout-${timeout}`);
        await mkdir(project);
        await writeFile(
          join(project, "main.tex"),
          pipelineDocument(1, "After external timeout."),
        );
        const normal = await renderProject(f.client, project, {
          outputs: ["pdf"],
          outputDirectory: join(f.root, "normal-result"),
          pollTimeoutMs: 120000,
          sleep: f.runNext,
        });
        expect(normal.job.status).toBe("succeeded");
      } finally {
        await f.close();
      }
    },
  );
  it.skipIf(realPipelineImage === undefined)(
    "observes a real sandbox outside TeX and rerenders the same Source with a bounded learned cap",
    async () => {
      const f = await sourcePipelineFixture();
      try {
        const samples = new Map<string, number>();
        f.config.observeContainerMemory = (container, peak) => {
          samples.set(container, Math.max(samples.get(container) ?? 0, peak));
        };
        const source = await f.renders.createSource(
          { userId: "pipeline_user", scopes: ["mcp:render", "mcp:read"] },
          [
            {
              path: "main.tex",
              // The preamble runs in both stages, even during SVG preview capture.
              text: String.raw`\documentclass{article}
\directlua{local t=os.clock(); while os.clock()-t<2 do end}
\begin{document}
Measured sandbox. $x^2+y^2=z^2$
\end{document}
`,
            },
          ],
        );
        const first = await renderSource(f.client, source.id, {
          outputs: ["pdf", "svg"],
          outputDirectory: join(f.root, "memory-first"),
          pollTimeoutMs: 120000,
          sleep: f.runNext,
        });
        expect(first.job.status).toBe("succeeded");
        const job = defined(f.database.jobs.get(first.job.id));
        const container = docker.rendererContainerName(
          job.id,
          job.lease_generation,
        );
        const pdfPeak = samples.get(`${container}:pdf`) ?? 0;
        const svgPeak = samples.get(`${container}:svg`) ?? 0;
        expect(pdfPeak, "PDF host memory sample").toBeGreaterThan(0);
        expect(svgPeak, "SVG host memory sample").toBeGreaterThan(0);
        const peak = Math.max(pdfPeak, svgPeak);
        const row = defined(f.database.sources.get(source.id));
        const candidate = {
          id: first.job.id,
          user_id: "pipeline_user",
          source_sha256: row.sha256,
          entrypoint: "main.tex",
          outputs_json: '["pdf","svg"]',
          queued_at: new Date().toISOString(),
        };
        rememberRenderMemory(
          f.database,
          memoryProfileKey(candidate, f.config.image),
          peak,
          true,
        );
        const plan = planRenderMemory(
          f.database,
          candidate,
          f.config.image,
          1152 * MIB,
        );
        expect(plan.estimatedPeak).toBe(peak);
        expect(plan.limit).toBeLessThanOrEqual(1024 * MIB);
        f.config.containerMemoryBytes = plan.limit;
        const second = await renderSource(f.client, source.id, {
          outputs: ["pdf", "svg"],
          outputDirectory: join(f.root, "memory-second"),
          pollTimeoutMs: 120000,
          sleep: f.runNext,
        });
        expect(second.job.status).toBe("succeeded");
        expect(await readFile(defined(second.artifacts.previews[0]))).toEqual(
          await readFile(defined(first.artifacts.previews[0])),
        );
      } finally {
        await f.close();
      }
    },
  );
  it("keeps PDF/PNG/SVG validation and output bytes equivalent with cache disabled, on first fill and on a read-only hit", async () => {
    const f = await sourcePipelineFixture();
    try {
      const source = await f.renders.createSource(
        { userId: "pipeline_user", scopes: ["mcp:render", "mcp:read"] },
        [
          {
            path: "main.tex",
            text: pipelineDocument(1, "Equation $x^2+y^2=z^2$."),
          },
        ],
      );
      const results: Buffer[][] = [];
      for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt > 0) {
          f.config.sourceTreeMaxBytes = 64 * 1024 ** 2;
          f.config.sourceTreeUserMaxBytes = 32 * 1024 ** 2;
        }
        const result = await renderSource(f.sibling, source.id, {
          outputs: ["pdf", "svg"],
          outputDirectory: join(f.root, `cache-svg-${attempt}`),
          pollTimeoutMs: 120000,
          sleep: f.runNext,
        });
        expect(result.job.status).toBe("succeeded");
        expect(result.job.stages?.pdf.status).toBe("succeeded");
        expect(result.job.stages?.svg.status).toBe("succeeded");
        const bytes = await Promise.all(
          [...result.job.artifacts, ...result.job.previews]
            .filter(
              (a) =>
                a.type === "preview" ||
                a.relativePath.startsWith("svg/objects/"),
            )
            .map((a) =>
              readFile(join(f.root, `cache-svg-${attempt}`, a.relativePath)),
            ),
        );
        expect(bytes.length).toBeGreaterThan(0);
        results.push(bytes);
      }
      expect(results[1]).toEqual(results[0]);
      expect(results[2]).toEqual(results[0]);
      expect(f.sourceInputs).toHaveLength(6);
      expect(f.sourceInputs[0]).not.toBe(f.sourceInputs[2]);
      expect(f.sourceInputs[2]).toBe(f.sourceInputs[4]);
      expect(f.database.sourceTrees.readers()).toEqual([]);
    } finally {
      await f.close();
    }
  });
  it("rerenders a project-local custom output, reuses unchanged Source, and removes obsolete pages", async () => {
    const f = await sourcePipelineFixture();
    try {
      f.config.sourceTreeMaxBytes = 64 * 1024 ** 2;
      f.config.sourceTreeUserMaxBytes = 32 * 1024 ** 2;
      const project = join(f.root, "project"),
        output = join(project, "build", "preview");
      await mkdir(project);
      await writeFile(join(project, "main.tex"), pipelineDocument(3));
      const options = {
        outputDirectory: output,
        pollTimeoutMs: 120_000,
        sleep: f.runNext,
      };
      const first = await renderProject(f.client, project, options);
      expect(first.job.status).toBe("succeeded");
      expect(first.artifacts.previews).toHaveLength(
        realPipelineImage === undefined ? 3 : 1,
      );
      if (realPipelineImage !== undefined) {
        expect(first.job.previewPageCount).toBe(3);
        const expanded = await f.withPreviewWorker(() =>
          downloadJobArtifacts(f.client, first.job.id, output, {
            previewPages: [2, 3],
          }),
        );
        expect(expanded.artifacts.previews).toHaveLength(3);
      }
      expect(first.source.uploadRequired).toBe(true);
      const cached = f.database.raw
        .prepare("SELECT id,expires_at FROM source_trees")
        .all();
      expect(cached).toHaveLength(1);
      expect(f.database.sourceTrees.readers()).toEqual([]);
      const second = await renderProject(f.client, project, options);
      expect(second.job.status).toBe("succeeded");
      expect(second.source.sourceId).toBe(first.source.sourceId);
      expect(second.source.uploadRequired).toBe(false);
      expect(f.sourceInputs).toHaveLength(2);
      expect(f.sourceInputs[0]).toBe(f.sourceInputs[1]);
      expect(f.sourceInputs[0]).toContain("source-trees");
      expect(
        f.database.raw.prepare("SELECT id,expires_at FROM source_trees").all(),
      ).toEqual(cached);
      expect(f.database.sources.get(first.source.sourceId)?.paths_json).toBe(
        '["main.tex"]',
      );
      expect(f.requests.filter((r) => r.method === "PUT")).toHaveLength(1);
      await writeFile(
        join(project, "main.tex"),
        pipelineDocument(1, "Shorter"),
      );
      const third = await renderProject(f.client, project, options);
      expect(third.job.status).toBe("succeeded");
      expect(third.source.sourceId).not.toBe(first.source.sourceId);
      expect(await readdir(join(output, "previews"))).toEqual(["page-1.png"]);
      const published = JSON.parse(
        await readFile(join(output, "job.json"), "utf8"),
      ) as { id: string };
      expect(published.id).toBe(third.job.id);
      for (const artifact of [
        ...third.job.artifacts,
        ...third.job.previews,
      ].filter((a) => a.type !== "dependencies")) {
        const bytes = await readFile(join(output, artifact.relativePath));
        expect(bytes.byteLength).toBe(artifact.size);
        expect(createHash("sha256").update(bytes).digest("hex")).toBe(
          artifact.sha256,
        );
      }
      const dependencies = third.job.artifacts.find(
        (a) => a.type === "dependencies",
      );
      expect(dependencies).toBeDefined();
      if (!dependencies)
        throw new Error("Worker must publish dependency metadata");
      const renewal = await f.client.renewJobTicket(third.job.id);
      const downloadedDependencies = join(f.root, "dependencies.json");
      await f.client.download(
        f.client.artifactUrl(third.job.id, dependencies.relativePath),
        renewal.jobTicket,
        downloadedDependencies,
        dependencies,
      );
      expect(
        JSON.parse(await readFile(downloadedDependencies, "utf8")),
      ).toBeDefined();
      expect(
        f.database.raw
          .prepare("SELECT COUNT(*) AS n FROM artifact_download_leases")
          .get(),
      ).toMatchObject({ n: 0 });
    } finally {
      await f.close();
    }
  });

  it("generates only requested pages through real HTTP, fenced Worker publication and verified client download", async () => {
    const f = await sourcePipelineFixture({}, { lazyPreviews: true });
    try {
      const project = join(f.root, "lazy-project"),
        output = join(f.root, "lazy-result");
      await mkdir(project);
      await writeFile(join(project, "main.tex"), pipelineDocument(3));
      const first = await renderProject(f.client, project, {
        outputDirectory: output,
        sleep: f.runNext,
        pollTimeoutMs: 120000,
      });
      expect(first.job.previewPageCount).toBe(3);
      expect(first.artifacts.previews).toHaveLength(1);
      const pdf = await readFile(defined(first.artifacts.pdf)),
        completed = f.database.jobs.get(first.job.id)?.completed_at;
      const generated = await f.withPreviewWorker(() =>
        downloadJobArtifacts(f.client, first.job.id, output, {
          previewPages: [3],
        }),
      );
      expect(
        generated.artifacts.previews.map((p) => p.split(/[\\/]/).at(-1)).sort(),
      ).toEqual(["page-1.png", "page-3.png"]);
      expect(await readFile(defined(generated.artifacts.pdf))).toEqual(pdf);
      expect(f.database.jobs.get(first.job.id)?.completed_at).toBe(completed);
      expect(f.database.previews.get(first.job.id, 2)).toBeUndefined();
      const row = defined(
          generated.job.previews.find(
            (a) => a.relativePath === "previews/page-3.png",
          ),
        ),
        bytes = await readFile(join(output, row.relativePath));
      expect(bytes.length).toBe(row.size);
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(row.sha256);
    } finally {
      await f.close();
    }
  });

  it("keeps the old generation intact while jobs download waits for a queued/running Job", async () => {
    const f = await sourcePipelineFixture();
    try {
      const project = join(f.root, "project"),
        output = join(f.root, "results");
      await mkdir(project);
      await writeFile(join(project, "main.tex"), pipelineDocument());
      const first = await renderProject(f.client, project, {
        outputDirectory: output,
        pollTimeoutMs: 120_000,
        sleep: f.runNext,
      });
      const paths = [
        first.artifacts.job,
        first.artifacts.pdf,
        first.artifacts.log,
        first.artifacts.errors,
        ...first.artifacts.previews,
      ].filter((path): path is string => path !== undefined);
      const previous = await Promise.all(
        paths.map(async (path) => ({ path, bytes: await readFile(path) })),
      );
      const assertPrevious = async () => {
        for (const { path, bytes } of previous)
          expect(await readFile(path)).toEqual(bytes);
      };
      const ticket = await f.client.createSourceJob(
        first.source.sourceId,
        "main.tex",
        "pipeline-wait-123456789",
      );
      expect((await f.client.job(ticket.jobId, ticket.jobTicket)).status).toBe(
        "queued",
      );
      let waits = 0;
      const downloaded = await downloadJobArtifacts(
        f.client,
        ticket.jobId,
        output,
        {
          pollTimeoutMs: 120_000,
          sleep: async () => {
            waits++;
            await assertPrevious();
            if (realPipelineImage !== undefined) {
              await f.runNext();
              return;
            }
            const spawned = f.holdNextRenderer();
            const processing = f.runNext();
            try {
              // A pre-spawn Worker failure must reject rather than leaving the
              // spawn handshake pending until the test runner times out.
              await Promise.race([spawned, processing]);
              expect(
                (await f.client.job(ticket.jobId, ticket.jobTicket)).status,
              ).toBe("running");
              await assertPrevious();
            } finally {
              await f.releaseRenderer();
              await processing;
            }
          },
        },
      );
      expect(waits).toBe(1);
      expect(downloaded.job).toMatchObject({
        id: ticket.jobId,
        status: "succeeded",
      });
      expect(
        JSON.parse(await readFile(join(output, "job.json"), "utf8")),
      ).toMatchObject({ id: ticket.jobId });
    } finally {
      await f.close();
    }
  });

  it("rejects a case-colliding MCP revision, then renders a valid immutable revision through the HTTP client", async () => {
    const f = await sourcePipelineFixture();
    try {
      const identity = {
        userId: "pipeline_user",
        scopes: ["mcp:render"] as const,
      };
      const original = await f.renders.createSource(identity, [
        { path: "main.tex", text: pipelineDocument() },
      ]);
      const originalZip = await readFile(
        join(f.storage, "sources", original.id, "source.zip"),
      );
      const count = () =>
        f.database.raw
          .prepare("SELECT COUNT(*) AS n FROM sources WHERE status='ready'")
          .get();
      expect(count()).toMatchObject({ n: 1 });
      await expect(
        f.renders.updateSourceFile(identity, original.id, {
          path: "MAIN.tex",
          text: pipelineDocument(),
        }),
      ).rejects.toMatchObject({ code: "ZIP_DUPLICATE_PATH" });
      expect(count()).toMatchObject({ n: 1 });
      expect(
        await readFile(join(f.storage, "sources", original.id, "source.zip")),
      ).toEqual(originalZip);
      const revised = await f.renders.updateSourceFile(identity, original.id, {
        path: "main.tex",
        text: pipelineDocument(1, "Revised"),
      });
      expect(revised.revisionOf).toBe(original.id);
      expect(revised.id).not.toBe(original.id);
      const result = await renderSource(f.sibling, revised.id, {
        outputDirectory: join(f.root, "revised-result"),
        pollTimeoutMs: 120_000,
        sleep: f.runNext,
      });
      expect(result.job).toMatchObject({
        status: "succeeded",
        sourceId: revised.id,
      });
      expect((await stat(result.artifacts.pdf as string)).size).toBeGreaterThan(
        0,
      );
      expect(f.database.jobs.get(result.job.id)).toMatchObject({
        source_id: revised.id,
        user_id: identity.userId,
      });
      await expect(
        f.outsider.createSourceJob(
          revised.id,
          "main.tex",
          "pipeline-other-123456789",
        ),
      ).rejects.toMatchObject({ status: 409, code: "SOURCE_NOT_READY" });
      expect(f.database.raw.prepare("PRAGMA foreign_key_check").all()).toEqual(
        [],
      );
    } finally {
      await f.close();
    }
  });

  it.each(["thesis.tex", "papers/thesis.tex"])(
    "enforces reduced instance limits and renders an accepted MCP Source with entrypoint %s",
    async (entrypoint) => {
      const f = await sourcePipelineFixture({
        maxUploadBytes: 1024,
        maxExtractedBytes: 1024,
        maxFileCount: 2,
        maxZipEntries: 2,
      });
      const identity = {
        userId: "pipeline_user",
        scopes: ["mcp:render", "mcp:read"] as const,
      };
      try {
        expect(f.renders.capabilities(identity).sourceLimits).toMatchObject({
          directBytes: 1024,
          directFiles: 2,
          directFileBytes: 1024,
          uploadBytes: 1024,
          files: 2,
        });
        await expect(
          f.renders.createSource(identity, [
            { path: entrypoint, text: pipelineDocument() },
            { path: "body.tex", text: "Body" },
            { path: "extra.tex", text: "Extra" },
          ]),
        ).rejects.toMatchObject({ code: "SOURCE_FILE_COUNT" });
        await expect(
          f.renders.createSource(identity, [
            { path: entrypoint, text: "x".repeat(1025) },
          ]),
        ).rejects.toMatchObject({ code: "SOURCE_FILE_SIZE" });
        await expect(
          f.renders.createSource(identity, [
            { path: entrypoint, text: "x".repeat(600) },
            { path: "body.tex", text: "y".repeat(600) },
          ]),
        ).rejects.toMatchObject({ code: "SOURCE_TOTAL_SIZE" });
        const incompressible = Buffer.concat(
          Array.from({ length: 30 }, (_, index) =>
            createHash("sha256").update(`pipeline-archive-${index}`).digest(),
          ),
        );
        await expect(
          f.renders.createSource(identity, [
            { path: entrypoint, base64: incompressible.toString("base64") },
          ]),
        ).rejects.toMatchObject({ code: "SOURCE_ARCHIVE_SIZE" });
        expect(
          f.database.raw.prepare("SELECT COUNT(*) AS n FROM sources").get(),
        ).toMatchObject({ n: 0 });
        expect(await readdir(f.storage)).not.toContain("sources");
        await expect(zipIntakeWorkspaces(f.storage)).resolves.toEqual([]);

        const source = await f.renders.createSource(identity, [
          { path: entrypoint, text: pipelineDocument(1, "\\input{body.tex}") },
          { path: "body.tex", text: "Shared project-root body." },
        ]);
        expect(source).toMatchObject({ status: "ready" });
        expect(
          (await stat(join(f.storage, "sources", source.id, "source.zip")))
            .size,
        ).toBeLessThanOrEqual(1024);
        const result = await renderSource(f.sibling, source.id, {
          entrypoint,
          outputDirectory: join(f.root, "limited-result"),
          pollTimeoutMs: 120_000,
          sleep: f.runNext,
        });
        expect(result.job).toMatchObject({
          status: "succeeded",
          sourceId: source.id,
        });
        expect(f.database.jobs.get(result.job.id)).toMatchObject({
          entrypoint,
          status: "succeeded",
        });
        const metadata = result.job.artifacts.find(
          (artifact) => artifact.type === "dependencies",
        );
        if (!metadata) throw new Error("Worker must publish recorder metadata");
        const ticket = await f.sibling.renewJobTicket(result.job.id);
        const path = join(f.root, "recorder-dependencies.json");
        await f.sibling.download(
          f.sibling.artifactUrl(result.job.id, metadata.relativePath),
          ticket.jobTicket,
          path,
          metadata,
        );
        const dependencies = JSON.parse(await readFile(path, "utf8")) as {
          inputs: string[];
        };
        // The small child fixture does not execute TeX or generate a recorder.
        // Only explicit real-container mode proves root/nested TeX resolution.
        if (realPipelineImage !== undefined)
          expect(
            dependencies.inputs.map((input) => input.replace(/^\.\//, "")),
          ).toEqual(expect.arrayContaining([entrypoint, "body.tex"]));
        expect(
          f.database.raw.prepare("PRAGMA foreign_key_check").all(),
        ).toEqual([]);
      } finally {
        await f.close();
      }
    },
  );

  it.each([
    { maxUploadBytes: 1024, maxExtractedBytes: 2048, maxZipEntries: 3 },
    {
      maxUploadBytes: 24 * MIB,
      maxExtractedBytes: 120 * MIB,
      maxZipEntries: 1200,
    },
  ])(
    "reports the source-ticket ZIP limits in Remote and Local MCP capabilities (%o)",
    async (limits) => {
      const f = await sourcePipelineFixture(limits, { inProcess: true });
      try {
        const { maxZipEntries, maxExtractedBytes } = defined(
          await f.client.sourceLimits(),
        );
        expect({ maxZipEntries, maxExtractedBytes }).toEqual({
          maxZipEntries: limits.maxZipEntries,
          maxExtractedBytes: limits.maxExtractedBytes,
        });
        const result = await f.renders.rendererCapabilities(
          { userId: "pipeline_user", scopes: ["mcp:read"] },
          "test",
        );
        expect(result.capabilities.sourceLimits).toMatchObject({
          maxZipEntries,
          maxExtractedBytes,
        });
        const local = await f.client.runAuthoringOperation(
          "get_renderer_capabilities",
          {},
        );
        expect(local).toMatchObject({
          capabilities: {
            attachmentImport: false,
            sourceLimits: {
              maxZipEntries,
              maxExtractedBytes,
              uploadBytes: limits.maxUploadBytes,
            },
          },
          operationAvailability: {
            upload_source: { status: "available" },
            get_project_document_state: {
              status: "missing_scope",
              missingScopes: ["render:project:state:read"],
              alternative: { surface: "api_key" },
            },
            get_render_preview_pages: {
              status: "missing_scope",
              missingScopes: ["render:pdf:inspect"],
              alternative: {
                surface: "local_mcp",
                tools: ["download_render_artifacts"],
              },
            },
            import_source_attachment: {
              status: "local_unsupported",
              alternative: { surface: "local_mcp", tools: ["upload_source"] },
            },
          },
        });
        f.database.raw
          .prepare(
            "UPDATE api_keys SET scopes_json=? WHERE service_account_id='pipeline_account_0'",
          )
          .run(
            JSON.stringify([
              "render:read:own",
              "render:draft:write",
              "render:pdf:inspect",
            ]),
          );
        const restricted = await f.client.runAuthoringOperation(
          "get_renderer_capabilities",
          {},
        );
        expect(restricted).not.toHaveProperty("capabilities");
        expect(restricted).toMatchObject({
          operationAvailability: {
            get_render_diagnostics: {
              status: "server_storage_unavailable",
              alternative: {
                surface: "local_mcp",
                tools: ["download_render_artifacts"],
              },
            },
            render_project_draft: {
              status: "missing_scope",
              missingScopes: ["render:create"],
            },
            get_render_preview_pages: { status: "available" },
            import_source_attachment: {
              status: "local_unsupported",
              alternative: { surface: "remote_mcp" },
            },
          },
        });
        await expect(f.client.sourceLimits()).rejects.toMatchObject({
          code: "INSUFFICIENT_SCOPE",
        });
      } finally {
        await f.close();
      }
    },
  );

  it("accepts a Web ZIP over 20 MiB and 500 files through HTTP, CLI preflight and Local MCP", async () => {
    const limits = {
      maxUploadBytes: 24 * MIB,
      maxExtractedBytes: 24 * MIB,
      maxFileCount: 501,
      maxZipEntries: 501,
    };
    const files = sourceLimitFiles(limits.maxFileCount).map(
      ({ path, text }) => ({
        name: path,
        bytes: Buffer.from(text),
      }),
    );
    files[0] = { name: "main.tex", bytes: Buffer.alloc(21 * MIB, 0x25) };
    const archive = zipStoredFiles(files, limits.maxFileCount);
    const digest = createHash("sha256").update(archive).digest("hex");
    const f = await sourcePipelineFixture(limits, {
      maxUserStorageBytes: 64 * MIB,
      inProcess: true,
    });
    try {
      const discovered = await f.client.sourceLimits();
      expect(discovered).toEqual(limits);
      expect(archive.length).toBeGreaterThan(20 * MIB);
      expect(() => inspectZipCandidates(archive)).toThrow(
        expect.objectContaining({
          code: "zipSize",
          values: { limit: 20 * MIB },
        }),
      );
      expect(inspectZipCandidates(archive, discovered)).toMatchObject({
        files: 501,
        entries: 501,
      });
      const path = join(f.root, "raised.zip");
      await writeFile(path, archive);
      const cli = await uploadProjectSource(f.client, path);
      expect(f.database.sources.get(cli.sourceId)).toMatchObject({
        status: "ready",
      });

      const local = createMcpOperations({
        allowedRoots: [f.root],
        clientFactory: () => Promise.resolve(f.client),
      });
      const uploaded = await local.uploadSource(path);
      expect(uploaded).toMatchObject({
        success: true,
        result: { source: { sourceId: cli.sourceId, uploadRequired: false } },
      });
    } finally {
      await f.close();
    }
    const reduced = await sourcePipelineFixture(
      { ...limits, maxUploadBytes: 20 * MIB },
      { inProcess: true },
    );
    try {
      await expect(
        reduced.client.createSource(archive.length, digest, randomUUID()),
      ).rejects.toMatchObject({ code: "INVALID_REQUEST", status: 400 });
      expect(
        reduced.database.raw.prepare("SELECT COUNT(*) AS n FROM sources").get(),
      ).toEqual({ n: 0 });
      expect(
        reduced.database.raw.prepare("SELECT COUNT(*) AS n FROM jobs").get(),
      ).toEqual({ n: 0 });
    } finally {
      await reduced.close();
    }
  });

  it.each([
    [
      "extracted bytes",
      ["%日本語\n".repeat(70), "%日本語\n".repeat(70)],
      "ZIP_BOMB",
      "SOURCE_TOTAL_SIZE",
    ],
    [
      "individual file",
      ["%日本語\n".repeat(200)],
      "ZIP_FILE_TOO_LARGE",
      "SOURCE_FILE_SIZE",
    ],
  ] as const)(
    "rejects an archive over its %s limit and clears HTTP and MCP upload reservations",
    async (boundary, texts, code, directCode) => {
      const limits = {
        maxUploadBytes: 1024,
        maxExtractedBytes: boundary === "individual file" ? 8192 : 1024,
        maxFileCount: 2,
        maxZipEntries: 2,
      };
      const f = await sourcePipelineFixture(limits, { inProcess: true });
      const identity = {
        userId: "pipeline_user",
        scopes: ["mcp:render", "mcp:read"] as const,
      };
      try {
        const files = texts.map((text, index) => ({
          path: index === 0 ? "main.tex" : "other.tex",
          text,
        }));
        const archive = await zipFiles(
          files.map(({ path, text }) => ({ path, bytes: Buffer.from(text) })),
          {
            maxArchiveBytes: 8192,
            maxExtractedBytes: 16384,
            maxFileBytes: 16384,
            maxFiles: 2,
            maxEntries: 2,
            maxDepth: 10,
            maxNameLength: 200,
          },
        );
        const path = join(f.root, "rejected.zip"),
          hash = createHash("sha256").update(archive).digest("hex");
        await writeFile(path, archive);
        expect(archive.length).toBeLessThan(limits.maxUploadBytes);
        expect(() => inspectZipCandidates(archive, limits)).toThrow(
          expect.objectContaining({
            code:
              boundary === "individual file"
                ? "zipMemberSize"
                : "zipExpandedSize",
            values: {
              limit:
                boundary === "individual file"
                  ? limits.maxUploadBytes
                  : limits.maxExtractedBytes,
            },
          }),
        );
        await expect(uploadProjectSource(f.client, path)).rejects.toMatchObject(
          {
            code:
              boundary === "individual file"
                ? "INVALID_SOURCE_ARCHIVE"
                : "PROJECT_TOO_LARGE",
          },
        );
        await expect(
          f.renders.createSource(identity, files),
        ).rejects.toMatchObject({ code: directCode });
        const inlineSource = "日本語".repeat(114);
        expect(inlineSource.length).toBeLessThan(limits.maxUploadBytes);
        expect(Buffer.byteLength(inlineSource)).toBeGreaterThan(
          limits.maxUploadBytes,
        );
        await expect(
          f.renders.createRender(identity, { inlineSource }),
        ).rejects.toMatchObject({ code: "SOURCE_FILE_SIZE" });
        expect(
          f.database.raw.prepare("SELECT COUNT(*) AS n FROM sources").get(),
        ).toEqual({ n: 0 });
        expect(
          f.database.raw.prepare("SELECT COUNT(*) AS n FROM jobs").get(),
        ).toEqual({ n: 0 });
        expect(await readdir(f.storage)).toEqual([]);

        const source = await f.client.createSource(
          archive.length,
          hash,
          randomUUID(),
        );
        await expect(
          f.client.uploadSource(source, path, archive.length),
        ).rejects.toMatchObject({ code });
        expect(f.database.sources.get(source.sourceId)).toBeUndefined();
        expect(
          f.database.raw.prepare("SELECT * FROM source_upload_nonces").all(),
        ).toEqual([]);
        await expect(
          readdir(join(f.storage, "sources", source.sourceId)),
        ).rejects.toMatchObject({ code: "ENOENT" });
        await expect(
          f.client.createSourceJob(source.sourceId, "main.tex", randomUUID()),
        ).rejects.toMatchObject({
          code: "SOURCE_NOT_READY",
        });
        const legacy = await f.client.createTicket(
          archive.length,
          hash,
          randomUUID(),
        );
        await expect(
          f.client.upload(legacy, path, archive.length),
        ).rejects.toMatchObject({ code });
        const job = defined(f.database.jobs.get(legacy.jobId));
        expect(job).toMatchObject({ status: "rejected", error_code: code });
        expect(
          f.database.raw.prepare("SELECT id, status FROM jobs").all(),
        ).toEqual([{ id: legacy.jobId, status: "rejected" }]);
        const row = defined(f.database.sources.get(defined(job.source_id)));
        expect(row.status).toBe("deleted");
        await expect(
          readdir(dirname(join(f.storage, row.storage_key))),
        ).rejects.toMatchObject({ code: "ENOENT" });
        expect(
          f.database.raw
            .prepare(
              "SELECT state, claim_owner, claim_expires_at FROM used_nonces",
            )
            .all(),
        ).toEqual([
          { state: "released", claim_owner: null, claim_expires_at: null },
        ]);
        const upload = await f.renders.beginSourceUpload(
          identity,
          archive.length,
          hash,
        );
        await f.renders.uploadSourceChunk(
          identity,
          upload.uploadId,
          0,
          archive.toString("base64"),
        );
        const uploadRoot = join(f.storage, "sources", upload.uploadId);
        expect(await readdir(join(uploadRoot, ".chunks"))).toEqual(["0"]);
        await expect(
          f.renders.finalizeSourceUpload(identity, upload.uploadId),
        ).rejects.toMatchObject({ code });
        expect(f.database.sources.get(upload.sourceId)).toBeUndefined();
        await expect(readdir(uploadRoot)).rejects.toMatchObject({
          code: "ENOENT",
        });
        await expect(readdir(join(f.storage, "sources"))).resolves.toEqual([]);
        await expect(zipIntakeWorkspaces(f.storage)).resolves.toEqual([]);
        expect(f.database.jobs.countActiveForUser(identity.userId)).toBe(0);
        expect(f.database.jobs.storageUsageForUser(identity.userId)).toBe(0);
      } finally {
        await f.close();
      }
    },
  );

  it("reports the limit and keeps the reservation when removing a rejected upload is not durable", async () => {
    const f = await sourcePipelineFixture(
      {
        maxUploadBytes: 1024,
        maxExtractedBytes: 1024,
        maxFileCount: 1,
        maxZipEntries: 1,
      },
      { inProcess: true },
    );
    try {
      const archive = zipStoredFiles(
        ["main.tex", "other.tex"].map((name) => ({
          name,
          bytes: Buffer.from("x"),
        })),
        2,
      );
      const path = join(f.root, "rejected.zip");
      await writeFile(path, archive);
      const source = await f.client.createSource(
        archive.length,
        createHash("sha256").update(archive).digest("hex"),
        randomUUID(),
      );
      const probe = await open(path);
      const prototype = Object.getPrototypeOf(probe) as Pick<
        FileHandle,
        "sync"
      >;
      await probe.close();
      using sync = vi
        .spyOn(prototype, "sync")
        .mockRejectedValue(
          Object.assign(new Error("Injected EIO"), { code: "EIO" }),
        );
      await expect(
        f.client.uploadSource(source, path, archive.length),
      ).rejects.toMatchObject({ code: "ZIP_TOO_MANY_ENTRIES" });
      expect(sync).toHaveBeenCalled();
      expect(f.database.sources.get(source.sourceId)?.status).toBe("reserved");
      expect(
        f.database.raw
          .prepare("SELECT state, claim_owner FROM source_upload_nonces")
          .all(),
      ).toEqual([{ state: "released", claim_owner: null }]);
    } finally {
      await f.close();
    }
  });

  it("keeps direct-operation caps with larger instance limits and renders an accepted Source", async () => {
    const f = await sourcePipelineFixture();
    const identity = {
      userId: "pipeline_user",
      scopes: ["mcp:render", "mcp:read"] as const,
    };
    try {
      expect(f.renders.capabilities(identity).sourceLimits).toMatchObject({
        directBytes: 4 * 1024 * 1024,
        directFiles: 100,
        directFileBytes: 1024 * 1024,
        uploadBytes: 20 * 1024 * 1024,
        files: 500,
      });
      await expect(
        f.renders.createSource(identity, [
          { path: "main.tex", text: "x".repeat(1024 * 1024 + 1) },
        ]),
      ).rejects.toMatchObject({ code: "SOURCE_FILE_SIZE" });
      await expect(
        f.renders.createSource(
          identity,
          Array.from({ length: 101 }, (_, index) => ({
            path: `file-${index}.tex`,
            text: "x",
          })),
        ),
      ).rejects.toMatchObject({ code: "SOURCE_FILE_COUNT" });
      await expect(
        f.renders.createSource(
          identity,
          Array.from({ length: 5 }, (_, index) => ({
            path: `file-${index}.tex`,
            text: "x".repeat(900_000),
          })),
        ),
      ).rejects.toMatchObject({ code: "SOURCE_TOTAL_SIZE" });
      expect(
        f.database.raw.prepare("SELECT COUNT(*) AS n FROM sources").get(),
      ).toMatchObject({ n: 0 });
      const source = await f.renders.createSource(identity, [
        { path: "main.tex", text: pipelineDocument() },
      ]);
      const result = await renderSource(f.client, source.id, {
        outputDirectory: join(f.root, "large-limits-result"),
        pollTimeoutMs: 120_000,
        sleep: f.runNext,
      });
      expect(result.job).toMatchObject({
        status: "succeeded",
        sourceId: source.id,
      });
      expect((await stat(result.artifacts.pdf as string)).size).toBeGreaterThan(
        0,
      );
    } finally {
      await f.close();
    }
  });
});

describe("authoring guide examples", () => {
  // The log or the pages must show the failure in the first version only.
  type Render = Awaited<ReturnType<typeof renderAuthoringSource>>;
  const overfull = ({ warnings }: Render) => warnings.includes("overfull");
  const failures: Readonly<Record<string, (render: Render) => boolean>> = {
    "Overfull hbox in prose": overfull,
    "Figure deferred to a float page": ({ pages }) => pages.length > 1,
    "Table wider than the available line": overfull,
    "Display equation wider than the text area": overfull,
    "Large blank area before a block": ({ pages }) =>
      pages[0]?.includes("Clean the container") === false,
  };
  const examples = ["latex-rules.md", "layout-troubleshooting.md"].flatMap(
    authoringExamples,
  );

  it("has an example for every expected failure", () => {
    expect(examples.map(({ name }) => name)).toEqual(
      expect.arrayContaining(Object.keys(failures)),
    );
  });

  it.skipIf(realPipelineImage === undefined).each(examples)(
    "compiles both versions of $name",
    async (example) => {
      const f = await sourcePipelineFixture({}, { listenForHttp: false });
      try {
        const [before, after] = [
          await renderAuthoringSource(f, [
            { path: "main.tex", text: example.before },
          ]),
          await renderAuthoringSource(f, [
            { path: "main.tex", text: example.after },
          ]),
        ];
        const fails = failures[example.name];
        if (fails) {
          expect(fails(before), JSON.stringify(before)).toBe(true);
          expect(fails(after), JSON.stringify(after)).toBe(false);
        }
        // fontspec does not report a feature that the font lacks.
        if (example.name === "A font setting that has no effect")
          expect(before).toEqual(after);
        expect(after.warnings).not.toContain("missing-character");
        expect(after.messages.join("\n")).not.toMatch(/undefined/);
      } finally {
        await f.close();
      }
    },
  );

  it.skipIf(realPipelineImage === undefined).each([
    ["japanese-math", "関数と積分"],
    ["japanese-report", "測定の目的"],
    ["tikz-figure", "Three observed points"],
  ])("compiles the %s template", async (name, content) => {
    const text = await readFile(
      new URL(
        `../integrations/latex-renderer/skills/latex-renderer/assets/${name}.tex`,
        import.meta.url,
      ),
      "utf8",
    );
    const f = await sourcePipelineFixture({}, { listenForHttp: false });
    try {
      const { pages, warnings } = await renderAuthoringSource(f, [
        { path: "main.tex", text },
      ]);
      expect(pages.join("\n")).toContain(content);
      expect(warnings).not.toContain("missing-character");
      expect(warnings).not.toContain("overfull");
    } finally {
      await f.close();
    }
  });

  it.skipIf(realPipelineImage === undefined)(
    "compiles the saved document of the AI authoring trials",
    async () => {
      const saved = new URL("./fixtures/ai-authoring/saved/", import.meta.url);
      const f = await sourcePipelineFixture({}, { listenForHttp: false });
      try {
        const files = await Promise.all(
          ["main.tex", "handout.sty", "chapters/formulas.tex"].map(
            async (path) => ({
              path,
              text: await readFile(new URL(path, saved), "utf8"),
            }),
          ),
        );
        const { pages, warnings, messages } = await renderAuthoringSource(
          f,
          files,
        );
        expect(pages).toHaveLength(1);
        expect(pages[0]).toContain("平方完成");
        expect(warnings).not.toContain("missing-character");
        expect(messages.join("\n")).not.toMatch(/undefined/);
      } finally {
        await f.close();
      }
    },
  );
});

async function renderAuthoringSource(
  fixture: PipelineFixture,
  files: Array<{ path: string; text: string }>,
) {
  const source = await fixture.renders.createSource(pdfTestIdentity, files);
  const job = await fixture.renders.createRender(pdfTestIdentity, {
    sourceId: source.id,
    entrypoint: "main.tex",
    outputs: ["pdf"],
  });
  await fixture.runNext();
  const { diagnostics, status, logExcerpt } = await fixture.renders.diagnostics(
    pdfTestIdentity,
    job.id,
  );
  expect(status, logExcerpt).toBe("succeeded");
  const final = diagnostics.filter(({ texPass }) => texPass?.isFinal !== false);
  const pages = extractPdfPages(fixture, job.id);
  // Every page ends with a form feed.
  expect(pages.pop()).toBe("");
  return {
    pages,
    warnings: final.map(({ type }) => type),
    messages: final.map(({ message }) => message),
  };
}

const pdfTestIdentity = {
  userId: "pipeline_user",
  scopes: ["mcp:read", "mcp:render"],
} as const;
const latinModernRomanFont = /\b(?:LMRoman|LatinModernRoman)/u;
type PipelineFixture = Awaited<ReturnType<typeof sourcePipelineFixture>>;

export type DraftCacheFixture = Awaited<ReturnType<typeof draftCacheFixture>>;

function cacheBibliography(title: string) {
  return `@book{sample, author={Ada Example}, title={${title}}, publisher={Example}, year={2026}}\n`;
}

function cacheDocument({
  body = "First paragraph.",
  preamble = "",
  figureWidth = "15mm",
  contents = true,
  contentsEnabled = true,
  externalBibliography = false,
} = {}) {
  return [
    "% pipeline-pages: 2",
    "\\documentclass{article}",
    "\\usepackage{graphicx}",
    preamble,
    "\\begin{document}",
    contentsEnabled ? "\\iftrue" : "\\iffalse",
    contents ? "\\tableofcontents" : "",
    "\\fi",
    "\\section{First Section}",
    body,
    "\\par Entrypoint \\texttt{\\jobname}.",
    "\\par Cross-page reference~\\ref{sec:second} on page~\\pageref{sec:second}.",
    "Reference~\\cite{sample}.",
    `\\includegraphics[width=${figureWidth}]{figure.png}`,
    "\\par\\InputIfFileExists{chapter.tex}{}{Chapter removed.}",
    "\\newpage",
    "\\section{Second Section}\\label{sec:second}",
    "\\IfFileExists{\\jobname.toc}{Table state present.}{Table state absent.}",
    ...(externalBibliography
      ? ["\\bibliographystyle{plain}", "\\bibliography{refs}"]
      : [
          "\\begin{thebibliography}{1}",
          "\\bibitem{sample} Ada Example. First Reference. Example, 2026.",
          "\\end{thebibliography}",
        ]),
    "\\end{document}",
    "",
  ].join("\n");
}

async function draftCacheFixture(
  externalBibliography = false,
  listenForHttp = false,
) {
  const f = await sourcePipelineFixture({}, { listenForHttp });
  try {
    f.config.draftWorkCacheBytes = 2 * 1024 ** 2;
    const actor = {
      type: "user",
      id: pdfTestIdentity.userId,
      userId: pdfTestIdentity.userId,
    };
    const black =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==";
    const white =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGP4DwABAQEAsTj2FAAAAABJRU5ErkJggg==";
    const source = await f.renders.createSource(pdfTestIdentity, [
      { path: "main.tex", text: cacheDocument({ externalBibliography }) },
      { path: "alternate.tex", text: cacheDocument({ externalBibliography }) },
      { path: "chapter.tex", text: "First chapter." },
      { path: "refs.bib", text: cacheBibliography("First Reference") },
      { path: "figure.png", base64: black },
    ]);
    const projects = new ProjectOperations(f.database);
    const drafts = new ProjectDraftOperations(f.database);
    const project = projects.create(actor, "Draft cache matrix");
    projects.attachRevision(actor, {
      projectId: project.id,
      sourceId: source.id,
      entrypoint: "main.tex",
      displayName: "First draft",
      originalFilename: "preview.zip",
      outputs: ["pdf"],
    });
    let draft = drafts.open(actor, project.id);
    const principal = await f.renders.createRender(pdfTestIdentity, {
      sourceId: source.id,
      entrypoint: "main.tex",
    });
    const row = defined(f.database.jobs.get(principal.id));
    f.renders.cancel(
      { ...pdfTestIdentity, scopes: ["mcp:cancel"] },
      principal.id,
    );
    const queue = (runtime: string | null = f.config.image) =>
      drafts.queuePreview(actor, project.id, draft.version, {
        serviceAccountId: row.service_account_id,
        apiKeyId: row.api_key_id,
        rendererVersion: "pipeline-test",
        runtime,
        maxOutputBytes: 256 * 1024,
        maxQueueLength: 100,
        maxUserStorageBytes: 1024 ** 3,
      });
    const saveText = async (path: string, text: string) => {
      draft = await f.renders.draftFiles.saveDraftText(
        actor,
        project.id,
        draft.version,
        path,
        text,
      );
    };
    const update = (change: Omit<DraftUpdate, "version">) => {
      draft = drafts.update(actor, project.id, {
        ...change,
        version: draft.version,
      });
    };
    return {
      ...f,
      queue,
      saveText,
      update,
      editDocument: (options: Parameters<typeof cacheDocument>[0]) =>
        saveText(
          "main.tex",
          cacheDocument({ externalBibliography, ...options }),
        ),
      async replaceImage() {
        const replacement = Buffer.from(white, "base64");
        draft = await f.renders.draftFiles.saveDraftFileContent(
          actor,
          project.id,
          {
            version: draft.version,
            path: "figure.png",
            size: replacement.length,
            utf8: false,
          },
          new Response(new Uint8Array(replacement)).body,
          AbortSignal.timeout(10_000),
        );
      },
      async preview(
        warm: boolean,
        {
          clean = false,
          cacheStored = !clean,
        }: {
          clean?: boolean;
          cacheStored?: boolean;
        } = {},
      ) {
        const cacheBytes = f.config.draftWorkCacheBytes ?? 0;
        // An unpinned request bypasses completed-result lookup. The actual
        // compiler still runs the same pinned image and frozen Draft version.
        const { jobId, reused } = queue(clean ? null : f.config.image);
        expect(reused).toBe(false);
        if (clean) f.config.draftWorkCacheBytes = 0;
        try {
          await f.runNext();
        } finally {
          f.config.draftWorkCacheBytes = cacheBytes;
        }
        const log = defined(
          f.database.artifacts.getDownloadable(jobId, "compile.log"),
        );
        const compileLog = await readFile(
          artifactStoragePath(f.storage, log),
          "utf8",
        );
        expect(f.database.jobs.get(jobId)?.status, compileLog).toBe(
          "succeeded",
        );
        const stages = f.database.jobs.stageObservations(jobId);
        expect(stages).toMatchObject([{ stage: "pdf", workCacheUsed: warm }]);
        expect(stages[0]?.telemetry?.workCacheFallbackReason, compileLog).toBe(
          warm || clean ? undefined : "seed_unavailable",
        );
        const stored = f.database.raw
          .prepare("SELECT 1 FROM draft_work_cache WHERE job_id=?")
          .get(jobId);
        expect(stored !== undefined).toBe(cacheStored);
        if (process.env.EDITOR_PREVIEW_BENCHMARK === "1")
          console.log(JSON.stringify(stages[0]));
        if (realPipelineImage !== undefined)
          expect(
            compileLog.includes(
              "renderer: work cache used (input media checks)",
            ),
            compileLog,
          ).toBe(warm);
        const pdf = defined(
          f.database.artifacts.getDownloadable(jobId, "result.pdf"),
        );
        const path = artifactStoragePath(f.storage, pdf);
        return {
          jobId,
          pages: () => {
            const pages = runPdfTool(f, path, "pdftotext", [
              "-layout",
              "/input.pdf",
              "-",
            ])
              .toString("utf8")
              .split("\f");
            expect(pages.pop()).toBe("");
            return pages;
          },
          rasterHashes: () =>
            runPdfTool(f, path, "/bin/sh", [
              "-ec",
              "pdftoppm -r 45 -png /input.pdf /tmp/page; sha256sum /tmp/page-*.png",
            ])
              .toString()
              .trim()
              .split("\n"),
          raster: (page: number) =>
            runPdfTool(f, path, "pdftoppm", [
              "-f",
              String(page),
              "-l",
              String(page),
              "-r",
              "45",
              "-singlefile",
              "/input.pdf",
            ]),
        };
      },
    };
  } catch (error) {
    await f.close();
    throw error;
  }
}

function runPdfTool(
  fixture: PipelineFixture,
  path: string,
  tool: "pdftotext" | "pdftoppm" | "/bin/sh",
  args: string[],
) {
  const { config } = fixture;
  return execFileSync(
    "docker",
    [
      "run",
      "--rm",
      "--pull=never",
      "--network",
      "none",
      "--read-only",
      "--cap-drop",
      "ALL",
      "--user",
      `${config.containerUid}:${config.containerGid}`,
      "--mount",
      `type=bind,src=${path},dst=/input.pdf,readonly`,
      ...(tool === "/bin/sh"
        ? ["--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=128m"]
        : []),
      "--entrypoint",
      tool,
      config.image,
      ...args,
    ],
    { timeout: tool === "/bin/sh" ? 90000 : 20000, maxBuffer: 2 * 1024 ** 2 },
  );
}

function extractPdfPages(fixture: PipelineFixture, jobId: string) {
  // The inspection report strips Poppler's form-feed page separators.
  const pdf = defined(
    fixture.database.artifacts.getDownloadable(jobId, "result.pdf"),
  );
  return runPdfTool(
    fixture,
    artifactStoragePath(fixture.storage, pdf),
    "pdftotext",
    ["-enc", "UTF-8", "/input.pdf", "-"],
  )
    .toString("utf8")
    .split("\f");
}

async function renderQualityFixture(
  fixture: PipelineFixture,
  sourceId: string,
  engine: "pdflatex" | "lualatex" = "lualatex",
) {
  const job = await fixture.renders.createRender(pdfTestIdentity, {
    sourceId,
    engine,
    entrypoint: "main.tex",
    outputs: ["pdf"],
    ...(engine === "lualatex"
      ? { reproducibility: { mode: "fixed", date: "2024-05-06T12:34:00Z" } }
      : {}),
  });
  await fixture.runNext();
  expect(fixture.renders.job(pdfTestIdentity, job.id).status).toBe("succeeded");
  const pdf = defined(
    fixture.database.artifacts.getDownloadable(job.id, "result.pdf"),
  );
  return { jobId: job.id, pdfSha256: pdf.sha256 };
}

async function inspectPipelinePdf(
  f: PipelineFixture,
  jobId: string,
  pdfSha256: string,
  params?: PdfInspectionInput,
) {
  expect(
    f.renders.pdfInspection(pdfTestIdentity, jobId, pdfSha256, true, params)
      .state,
  ).toBe("queued");
  const request = defined(
    f.database.pdfInspections.claim(
      f.config.workerId,
      new Date().toISOString(),
    ),
  );
  await processPdfInspection(f.database, f.config, request);
  const result = f.renders.pdfInspection(
    pdfTestIdentity,
    jobId,
    pdfSha256,
    false,
    params,
  );
  expect(result).toMatchObject({
    state: "ready",
    pdfSha256,
    errorCode: null,
  });
  return result.report;
}

async function inspectQualityFixture(
  fixture: PipelineFixture,
  { jobId, pdfSha256 }: Awaited<ReturnType<typeof renderQualityFixture>>,
) {
  const { renders, database, config } = fixture;
  expect(
    renders.pdfInspection(pdfTestIdentity, jobId, pdfSha256, true).state,
  ).toBe("queued");
  const request = defined(
    database.pdfInspections.claim(config.workerId, new Date().toISOString()),
  );
  await processPdfInspection(database, config, request);
  const result = renders.pdfInspection(pdfTestIdentity, jobId, pdfSha256);
  expect(result).toMatchObject({ state: "ready", pdfSha256, errorCode: null });
  return result.report as {
    checks: Record<
      string,
      { status: string; text: string | null; truncated: boolean }
    >;
  };
}

function observation(
  report: Awaited<ReturnType<typeof inspectQualityFixture>>,
  name: string,
) {
  const check = defined(report.checks[name]);
  expect(check).toMatchObject({ status: "observed", truncated: false });
  return defined(check.text);
}

function qualityDocument() {
  return [
    "\\documentclass[a4paper]{ltjsarticle}",
    "\\usepackage{luatexja-fontspec}",
    "\\usepackage{unicode-math}",
    "\\usepackage{graphicx}",
    "\\usepackage{hyperref}",
    "\\setmainfont{Latin Modern Roman}",
    "\\setmainjfont{Harano Aji Mincho}",
    "\\setmathfont{Latin Modern Math}",
    "\\hypersetup{pdftitle={組版の検査},bookmarksopen=true}",
    "\\pagestyle{empty}",
    "\\begin{document}",
    "\\section{Heading \\texorpdfstring{$x^2$}{x squared}}",
    "\\subsection{詳細}",
    "日本語本文。 \\textbf{Bold sample}. $x^2 + 1$.",
    "\\newpage",
    "\\pagewidth=148mm \\pageheight=210mm",
    "\\pdfvariable pageattr{/Rotate 90 /CropBox [10 10 400 550]}",
    "Second page.",
    "\\newpage",
    "\\pagewidth=105mm \\pageheight=148mm",
    "\\pdfvariable pageattr{}",
    "\\noindent\\includegraphics[width=10mm]{figure.png}",
    "\\end{document}",
  ].join("\n");
}

if (process.env.DRAFT_ENGINE_COMPARISON === "1" && realPipelineImage)
  registerDraftComparison(realPipelineImage, pdfTestIdentity.userId, () =>
    draftCacheFixture(true, true),
  );
