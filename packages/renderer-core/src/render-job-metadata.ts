import { publicRenderMessage } from "@latex-renderer/contracts";
import type {
  AuthoringProfile,
  ManifestPage,
  PreviewRecovery,
  RecordedDateProfile,
  RenderEngine,
} from "@latex-renderer/contracts";
import {
  pinnedFontIds,
  artifactHoursForJob,
  artifactRetentionExpiresAt,
  type JobRow,
  type RendererDatabase,
} from "@latex-renderer/database";
import {
  renderManifestInputFileBytesLimit,
  renderManifestInputFileLimit,
} from "@latex-renderer/contracts";
import { sha256Hex } from "@latex-renderer/shared";
import type { DocumentRequirementInventory } from "./document-requirements.js";
import { measurements, stageEvidence } from "./render-measurements.js";
import {
  jobQualityReport,
  observedPdfFonts,
  recordedFonts,
  parseStoredReport,
  pdfStructureCheck,
  recordedPdfDate,
} from "./pdf-inspection.js";

export interface RenderJobSummary {
  observedAt?: string;
  id: string;
  status: JobRow["status"];
  engine: RenderEngine;
  fontIds?: string[];
  runtimeDigest: string | null;
  previousRuntimeDigest?: string;
  rendererVersion: string;
  sourceId: string | null;
  projectRevisionId: string | null;
  authoringProfile?: AuthoringProfile;
  entrypoint: string;
  outputs: Array<"pdf" | "svg">;
  createdAt: string;
  updatedAt: string;
  queuedAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  retentionExpiresAt: string | null;
  exitCode: number | null;
  retryOf: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  previewAvailable: boolean;
  previewPages: number[];
  previewRecovery?: PreviewRecovery & {
    retryTool: "get_render_preview" | null;
  };
  artifacts: Array<{
    type: string;
    filename: string;
    mimeType: string;
    relativePath: string;
    size: number;
    sha256: string;
    pageCount: number | null;
    resourceUri: string;
  }>;
  webResultUrl: string;
  stages?: import("@latex-renderer/contracts").JobStages;
}

export function summarizeRenderJob(
  database: RendererDatabase,
  row: JobRow,
  retentionHours: number,
  publicOrigin: string,
  now = Date.now(),
): RenderJobSummary {
  const stages = database.outputStages.publicState(row.id);
  const pdfPublished =
    stages?.pdf.status === "succeeded" && stages.pdf.completedAt !== null;
  const authoringProfile = database.projects.authoringProfile(
    row.project_revision_id,
  );
  const policy = { retentionHours, now };
  const artifacts = database.artifacts.listDownloadable(row.id, policy),
    generatedPages = artifacts
      .filter((artifact) => artifact.type === "preview")
      .map((artifact) => previewPage(artifact.relative_path))
      .filter((page): page is number => page !== null)
      .sort((left, right) => left - right),
    { document, recovery, previewExpired } = database.previews.resultMetadata(
      row.id,
      policy,
    ),
    previewPages =
      document && !previewExpired
        ? Array.from({ length: document.page_count }, (_, index) => index + 1)
        : generatedPages;
  return {
    id: row.id,
    status: row.status,
    ...database.jobs.renderProvenance(row),
    fontIds: pinnedFontIds(database, row.id),
    rendererVersion: row.renderer_version,
    sourceId: row.source_id,
    projectRevisionId: row.project_revision_id,
    ...(authoringProfile && { authoringProfile }),
    entrypoint: row.entrypoint,
    outputs: database.jobs.outputs(row),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    queuedAt: row.queued_at,
    startedAt: row.started_at,
    finishedAt: row.completed_at,
    retentionExpiresAt:
      !database.artifacts.hasKeptOutputs(row.id) &&
      (pdfPublished || artifacts.length > 0 || row.completed_at !== null)
        ? renderArtifactExpiry(database, row, retentionHours)
        : null,
    exitCode: row.exit_code,
    retryOf: row.retry_of_job_id,
    errorCode: row.error_code,
    errorMessage: publicRenderMessage(
      row.error_message,
      row.exit_code,
      row.error_code?.startsWith("SVG_"),
    ),
    previewAvailable: previewPages.length > 0,
    previewPages,
    ...(recovery && {
      previewRecovery: {
        ...recovery,
        retryTool: recovery.retryable ? "get_render_preview" : null,
      },
    }),
    artifacts: artifacts.map((artifact) => ({
      type: artifact.type,
      filename: artifact.relative_path.split("/").at(-1) as string,
      mimeType: artifactMimeType(artifact.type),
      relativePath: artifact.relative_path,
      size: artifact.size,
      sha256: artifact.sha256,
      pageCount:
        artifact.type === "pdf" ? (document?.page_count ?? null) : null,
      resourceUri: resourceUri(row.id, artifact.relative_path),
    })),
    webResultUrl: new URL(
      `/app/jobs/${encodeURIComponent(row.id)}/`,
      publicOrigin,
    ).toString(),
    ...(stages === undefined ? {} : { stages }),
  };
}

export function renderArtifactExpiry(
  database: RendererDatabase,
  job: JobRow,
  retentionHours: number,
  auxiliary?: "preview" | "log",
) {
  return artifactRetentionExpiresAt(
    database.outputStages.retentionStart(
      job.id,
      job.completed_at ?? job.updated_at,
    ),
    artifactHoursForJob(job, retentionHours, auxiliary),
  );
}

export function renderJobManifest(
  database: RendererDatabase,
  row: JobRow,
  retentionHours: number,
  publicOrigin: string,
  {
    inventory = null,
    extendedEvidence = true,
    resourceEvidence = extendedEvidence,
    stageDateEvidence = extendedEvidence,
    productionEvidence = extendedEvidence,
    includeFonts = false,
    includePdfDetails = true,
    configuredDigest = null,
    offset,
    limit,
  }: {
    inventory?: Awaited<ReturnType<DocumentRequirementInventory["reference"]>>;
    extendedEvidence?: boolean;
    resourceEvidence?: boolean;
    stageDateEvidence?: boolean;
    productionEvidence?: boolean;
    includeFonts?: boolean;
    includePdfDetails?: boolean | "issues" | "observed";
    configuredDigest?: string | null;
  } & ManifestPage = {},
) {
  const jobId = row.id;
  const summary = summarizeRenderJob(
    database,
    row,
    retentionHours,
    publicOrigin,
  );
  const dateProfile = database.jobs.reproducibility(jobId);
  const reproducibility = dateProfile
    ? { mode: dateProfile.mode, epochSeconds: dateProfile.epochSeconds }
    : null;
  const checkpoint = extendedEvidence
    ? database.outputStages.checkpoint(jobId)
    : undefined;
  const recordedPdf = extendedEvidence
    ? database.artifacts.recordedPdf(jobId)
    : undefined;
  const svgManifest =
    productionEvidence && checkpoint?.svg_status === "succeeded"
      ? database.artifacts.recordedSvgManifest(jobId)
      : undefined;
  const downloadablePdf = summary.artifacts.find(
    ({ relativePath }) => relativePath === "result.pdf",
  );
  const recordedPdfSha256 = checkpoint?.pdf_sha256 ?? recordedPdf?.sha256;
  const pdfGeneration =
    checkpoint?.pdf_generation ?? recordedPdf?.storage_generation ?? null;
  const observations = database.jobs.stageObservations(jobId);
  const appliedPdfDate =
    stageDateEvidence && recordedPdfSha256 !== undefined
      ? recordedPdfDate(observations, pdfGeneration)
      : undefined;
  const fingerprint = (domain: string, date: RecordedDateProfile | null) =>
    sha256Hex(
      JSON.stringify([
        domain,
        row.engine,
        [...summary.outputs].sort(),
        date && [date.mode, date.epochSeconds],
        row.runtime_digest,
        row.entrypoint,
        ...(summary.authoringProfile ? [summary.authoringProfile] : []),
      ]),
    );
  const pdf =
    recordedPdf?.sha256 === recordedPdfSha256 &&
    (checkpoint?.pdf_generation == null ||
      recordedPdf?.storage_generation === checkpoint.pdf_generation)
      ? recordedPdf
      : undefined;
  const report =
    resourceEvidence && pdf ? jobQualityReport(database, pdf) : null;
  const document =
    productionEvidence && recordedPdfSha256
      ? database.previews.document(jobId)
      : undefined;
  const revision =
    productionEvidence && row.project_revision_id
      ? database.projects.revisionOwned(row.project_revision_id, row.user_id, {
          includeDeleted: true,
        })
      : undefined;
  const draft =
    productionEvidence && !row.source_id
      ? database.drafts.renderInputIdentity(jobId)
      : undefined;
  const inputFiles = extendedEvidence
    ? database.jobs.inputFileHashes(jobId)
    : null;
  const stored = parseStoredReport(report?.json);
  const fonts = resourceEvidence ? observedPdfFonts(pdf, stored) : undefined;
  // Page each list independently with the same window. Collection truncation
  // describes what was saved and never changes with the requested window.
  const page =
    offset === undefined && limit === undefined
      ? undefined
      : {
          offset: offset ?? 0,
          limit: limit ?? 25,
          nextOffset: null as number | null,
        };
  function window<T>(items: T[]) {
    if (!page) return items;
    const end = page.offset + page.limit;
    if (items.length > end) page.nextOffset = end;
    return items.slice(page.offset, end);
  }
  const evidence = includeFonts
    ? recordedFonts(database, row, stored)
    : undefined;
  return {
    ...(evidence && {
      fontEvidence: {
        pdf: { ...evidence.pdf, items: window(evidence.pdf.items) },
        pinned: { ...evidence.pinned, items: window(evidence.pinned.items) },
      },
    }),
    schemaVersion: 1 as const,
    jobId,
    ...(productionEvidence && {
      production: {
        version: 1 as const,
        projectId: revision?.project_id ?? draft?.projectId ?? null,
        draftVersion: draft?.version ?? null,
        rendererVersion: row.renderer_version,
        previousRuntimeDigest: summary.previousRuntimeDigest ?? null,
        runtimeSelection:
          !configuredDigest || !row.runtime_digest
            ? ("unknown" as const)
            : configuredDigest === row.runtime_digest
              ? ("configured" as const)
              : ("different_runtime" as const),
        regeneration: "not_checked" as const,
        datePolicyVersion: dateProfile?.policyVersion ?? null,
        resourceLimits: {
          recorderBytes: 262144,
          recorderPathsPerStage: 96,
          recorderPathBytes: 240,
          pdfFontNames: 96,
          inputFiles: renderManifestInputFileLimit,
          inputFileListBytes: renderManifestInputFileBytesLimit,
        } as const,
        pdfPageCount:
          document &&
          document.pdf_sha256 === recordedPdfSha256 &&
          (!pdf || document.pdf_artifact_id === pdf.id)
            ? document.page_count
            : null,
        qualityReport:
          report && pdf
            ? {
                inspectorVersion: report.inspectorVersion,
                ...(includePdfDetails && {
                  structure: pdfStructureCheck(stored, includePdfDetails),
                }),
                sha256: sha256Hex(report.json),
                pdfSha256: pdf.sha256,
                generation: pdfGeneration,
                expiresAt: report.expiresAt,
              }
            : null,
        svgManifest:
          svgManifest?.storage_generation != null &&
          svgManifest.storage_generation === checkpoint?.svg_generation
            ? {
                sha256: svgManifest.sha256,
                generation: svgManifest.storage_generation,
                downloadable: summary.artifacts.some(
                  (artifact) =>
                    artifact.relativePath === svgManifest.relative_path &&
                    artifact.sha256 === svgManifest.sha256,
                ),
              }
            : null,
        svgLocationMatch: "unknown" as const,
        observationScope: "last_recorded_generation_per_stage" as const,
        missingStages: summary.outputs.filter(
          (stage) => !observations.some((item) => item.stage === stage),
        ),
        recorderTrust: "tex_supplied" as const,
        pdfFontTrust: "document_supplied" as const,
        measurements,
      },
    }),
    status: summary.status,
    projectRevisionId: row.project_revision_id,
    ...(summary.authoringProfile && {
      authoringProfile: summary.authoringProfile,
    }),
    sourceId: row.source_id,
    inputSha256: row.source_sha256,
    inputKind: row.source_id
      ? ("source_zip" as const)
      : (
            productionEvidence
              ? draft !== undefined
              : database.drafts.isPreviewJob(jobId)
          )
        ? ("draft_manifest" as const)
        : ("unknown" as const),
    entrypoint: row.entrypoint,
    engine: row.engine,
    runtimeDigest: row.runtime_digest,
    outputs: summary.outputs,
    pdfSha256: downloadablePdf?.sha256 ?? null,
    ...(extendedEvidence && {
      inputFiles: inputFiles && {
        ...inputFiles,
        files: window(inputFiles.files),
      },
      settingsFingerprint: fingerprint("render-settings-v1", reproducibility),
      ...(appliedPdfDate && {
        appliedPdfSettingsFingerprint: {
          version: 1 as const,
          sha256: fingerprint("applied-pdf-settings-v1", appliedPdfDate),
        },
      }),
      errorCode: row.error_code,
      runtimeInventory:
        inventory?.runtimeDigest === row.runtime_digest ? inventory : null,
      ...(fonts && {
        pdfFontResources:
          fonts.status === "observed"
            ? { ...fonts, items: window(fonts.items) }
            : fonts,
      }),
      canonicalPdf: recordedPdfSha256
        ? {
            sha256: recordedPdfSha256,
            generation: pdfGeneration,
            downloadable:
              downloadablePdf?.sha256 === recordedPdfSha256 &&
              pdf !== undefined,
          }
        : null,
      svgAssociation:
        checkpoint?.svg_status === "succeeded" &&
        checkpoint.svg_generation !== null &&
        checkpoint.pdf_sha256 !== null
          ? {
              pdfSha256: checkpoint.pdf_sha256,
              generation: checkpoint.svg_generation,
              attempt: checkpoint.svg_attempt,
              captureMethod: "separate_tex_run" as const,
            }
          : null,
      reproducibilityPolicy:
        reproducibility && row.engine === "lualatex"
          ? {
              version: 1 as const,
              engine: "lualatex" as const,
              timeZone: "UTC" as const,
              dateMechanism: "SOURCE_DATE_EPOCH+FORCE_SOURCE_DATE" as const,
              templateSeed: null,
              ...(stageDateEvidence &&
                dateProfile?.mode === "latest" && {
                  latestDatePolicy:
                    dateProfile.policyVersion === 1
                      ? ("job_admission" as const)
                      : ("execution_start" as const),
                }),
            }
          : null,
    }),
    artifacts: window(summary.artifacts),
    stages: summary.stages ?? null,
    recordedTiming: {
      createdAt: row.created_at,
      queuedAt: row.queued_at,
      startedAt: row.started_at,
      finishedAt: row.completed_at,
    },
    workerObservations: observations.map((observation) => {
      const { telemetry, queueWaitMs, svgAttempt, errorCode, ...record } =
        observation;
      const phases = telemetry?.runtimePhaseSeconds;
      const runtimePhaseSeconds = {
        setup: phases?.setup ?? null,
        ...(record.stage === "pdf"
          ? {
              compile: phases?.compile ?? null,
              pdfinfo: phases?.pdfinfo ?? null,
              preview: phases?.preview ?? null,
            }
          : {
              svg_capture: phases?.svg_capture ?? null,
              svg_export: phases?.svg_export ?? null,
            }),
      };
      const resources = telemetry?.recorderResources;
      return {
        ...record,
        ...(productionEvidence && {
          evidence: stageEvidence(observation, runtimePhaseSeconds),
        }),
        ...(extendedEvidence && {
          queueWaitMs,
          ...(errorCode !== undefined && { errorCode }),
          svgAttempt:
            svgAttempt ??
            (record.stage === "svg" &&
            checkpoint?.svg_generation === record.generation
              ? checkpoint.svg_attempt
              : null),
          runtimeBoundarySamples: telemetry?.runtimeBoundarySamples ?? {},
          containerLimits: telemetry?.containerLimits ?? null,
          ...(stageDateEvidence &&
            reproducibility && {
              appliedReproducibility: telemetry?.appliedReproducibility ?? null,
            }),
          ...(resourceEvidence && {
            recorderResources: resources
              ? { ...resources, items: window(resources.items) }
              : null,
          }),
        }),
        runtimePhaseSeconds,
        workCacheFallbackReason: telemetry?.workCacheFallbackReason ?? null,
        containerSampleMissing: record.containerSample === null,
      };
    }),
    ...(page && { page }),
    reproducibility,
    pdfSvgMatch: "not_checked" as const,
  };
}

export async function readRenderJobManifest(
  database: RendererDatabase,
  readJob: () => JobRow,
  retentionHours: number,
  publicOrigin: string,
  inventory: DocumentRequirementInventory,
  evidence: {
    resourceEvidence?: boolean;
    stageDateEvidence?: boolean;
    productionEvidence?: boolean;
    includeFonts?: boolean;
    includePdfDetails?: boolean | "issues" | "observed";
  } & ManifestPage = {},
) {
  const reference = await inventory.reference(readJob().runtime_digest);
  return renderJobManifest(database, readJob(), retentionHours, publicOrigin, {
    inventory: reference,
    configuredDigest: inventory.configuredDigest,
    includeFonts: true,
    ...evidence,
  });
}

export function artifactMimeType(type: string): string {
  return (
    {
      pdf: "application/pdf",
      log: "text/plain; charset=utf-8",
      errors: "application/json",
      dependencies: "application/json",
      preview: "image/png",
      svg: "image/svg+xml",
      svg_manifest: "application/json",
    }[type] ?? "application/octet-stream"
  );
}

export function webArtifactRoute(relativePath: string): string | null {
  if (/^previews\/page-[0-9]{1,3}\.png$/.test(relativePath)) {
    const page = previewPage(relativePath);
    return page !== null && page >= 1 && page <= 100 ? relativePath : null;
  }
  if (
    /^(?:result\.pdf|compile\.log|errors\.json|dependencies\.json|svg\/(?:compile\.log|errors\.json|dependencies\.json|manifest\.json)|svg\/objects\/(?:math|tikz)-[0-9]{6}\.svg)$/.test(
      relativePath,
    )
  )
    return `artifacts/${relativePath}`;
  return null;
}

export function previewPage(relativePath: string): number | null {
  const match = /^previews\/page-(\d+)\.png$/.exec(relativePath);
  return match === null ? null : Number(match[1]);
}

export function resourceUri(jobId: string, relativePath: string): string {
  if (relativePath === "result.pdf")
    return `latex-renderer://jobs/${jobId}/output.pdf`;
  if (relativePath === "compile.log")
    return `latex-renderer://jobs/${jobId}/build.log`;
  const page = previewPage(relativePath);
  if (page !== null) return `latex-renderer://jobs/${jobId}/preview/${page}`;
  return `latex-renderer://jobs/${jobId}/artifact/${encodeURIComponent(relativePath)}`;
}
