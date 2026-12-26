import type {
  AuthoringProfile,
  PreviewRecovery,
  RecordedDateProfile,
  RenderEngine,
} from "@latex-renderer/contracts";
import {
  artifactHoursForJob,
  artifactRetentionExpiresAt,
  type JobRow,
  type RendererDatabase,
} from "@latex-renderer/database";
import { sha256Hex } from "@latex-renderer/shared";
import type { DocumentRequirementInventory } from "./document-requirements.js";
import { observedPdfFonts, recordedPdfDate } from "./pdf-inspection.js";

export interface RenderJobSummary {
  id: string;
  status: JobRow["status"];
  engine: RenderEngine;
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
      !database.artifacts.isFinalJob(row.id) &&
      (pdfPublished || artifacts.length > 0 || row.completed_at !== null)
        ? renderArtifactExpiry(database, row, retentionHours)
        : null,
    exitCode: row.exit_code,
    retryOf: row.retry_of_job_id,
    errorCode: row.error_code,
    errorMessage: row.error_message,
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
  }: {
    inventory?: Awaited<ReturnType<DocumentRequirementInventory["reference"]>>;
    extendedEvidence?: boolean;
    resourceEvidence?: boolean;
    stageDateEvidence?: boolean;
  } = {},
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
  return {
    schemaVersion: 1 as const,
    jobId,
    status: summary.status,
    projectRevisionId: row.project_revision_id,
    ...(summary.authoringProfile && {
      authoringProfile: summary.authoringProfile,
    }),
    sourceId: row.source_id,
    inputSha256: row.source_sha256,
    inputKind: row.source_id
      ? ("source_zip" as const)
      : database.drafts.isPreviewJob(jobId)
        ? ("draft_manifest" as const)
        : ("unknown" as const),
    entrypoint: row.entrypoint,
    engine: row.engine,
    runtimeDigest: row.runtime_digest,
    outputs: summary.outputs,
    pdfSha256: downloadablePdf?.sha256 ?? null,
    ...(extendedEvidence && {
      inputFiles: database.jobs.inputFileHashes(jobId),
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
      ...(resourceEvidence && {
        pdfFontResources: observedPdfFonts(
          database,
          recordedPdf?.sha256 === recordedPdfSha256 &&
            (checkpoint?.pdf_generation == null ||
              recordedPdf?.storage_generation === checkpoint.pdf_generation)
            ? recordedPdf
            : undefined,
        ),
      }),
      canonicalPdf: recordedPdfSha256
        ? {
            sha256: recordedPdfSha256,
            generation: pdfGeneration,
            downloadable: downloadablePdf?.sha256 === recordedPdfSha256,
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
    artifacts: summary.artifacts,
    stages: summary.stages ?? null,
    recordedTiming: {
      createdAt: row.created_at,
      queuedAt: row.queued_at,
      startedAt: row.started_at,
      finishedAt: row.completed_at,
    },
    workerObservations: observations.map(
      ({ telemetry, queueWaitMs, svgAttempt, errorCode, ...record }) => {
        const phases = telemetry?.runtimePhaseSeconds;
        return {
          ...record,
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
                appliedReproducibility:
                  telemetry?.appliedReproducibility ?? null,
              }),
            ...(resourceEvidence && {
              recorderResources: telemetry?.recorderResources ?? null,
            }),
          }),
          // A null duration means no sample was observed for that phase.
          runtimePhaseSeconds: {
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
          },
          workCacheFallbackReason: telemetry?.workCacheFallbackReason ?? null,
          containerSampleMissing: record.containerSample === null,
        };
      },
    ),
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
  evidence: { resourceEvidence?: boolean; stageDateEvidence?: boolean } = {},
) {
  const reference = await inventory.reference(readJob().runtime_digest);
  return renderJobManifest(database, readJob(), retentionHours, publicOrigin, {
    inventory: reference,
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
