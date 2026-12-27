import {
  previewResolutionLimits,
  defaultPreviewDpi,
} from "@latex-renderer/contracts/preview-resolution-limits";
import type { JobResponse, PreviewVariant } from "@latex-renderer/contracts";
import {
  type HostResourceWaitMessage,
  describeHostResourceWait,
} from "@latex-renderer/contracts/host-resource-wait";
import { RenderDiagnostic } from "./diagnostics.js";

export const JOB_ID_PATTERN = /^job_[a-f0-9]{32}$/;

export const JOB_STATUSES = [
  "reserved",
  "uploading",
  "queued",
  "validating",
  "running",
  "succeeded",
  "failed",
  "timeout",
  "canceled",
  "rejected",
  "deleting",
  "deleted",
  "expired",
] as const;

export const TERMINAL_JOB_STATUSES = new Set<string>([
  "succeeded",
  "failed",
  "timeout",
  "canceled",
  "rejected",
  "deleted",
  "expired",
]);

export interface BrowserJobArtifact {
  type: string;
  relativePath: string;
  size: number;
  sha256: string;
  createdAt: string;
  downloadUrl: string;
}

export interface BrowserJobStatus {
  observedAt?: string;
  id: string;
  status: (typeof JOB_STATUSES)[number];
  errorCode: string | null;
  errorMessage: string | null;
  retentionExpiresAt: string | null;
  artifacts: BrowserJobArtifact[];
  previews: BrowserJobArtifact[];
  previewPageCount?: number;
  previewVariants?: Pick<
    PreviewVariant,
    "page" | "resolution" | "pixelWidth" | "pixelHeight"
  >[];
  previewLimits?: JobResponse["previewLimits"];
  previewPageSizes?: JobResponse["previewPageSizes"];
  previewRecovery?: NonNullable<JobResponse["previewRecovery"]>;
  engine?: string;
  runtimeDigest?: string;
  previousRuntimeDigest?: string;
  sourceId?: string | null;
  entrypoint?: string;
  stages?: import("@latex-renderer/contracts").JobStages;
}

/** The PDF of an ended Job, also when only its SVG output failed. */
export function finishedPdf(
  job: BrowserJobStatus | undefined,
): BrowserJobArtifact | undefined {
  if (
    job === undefined ||
    !TERMINAL_JOB_STATUSES.has(job.status) ||
    (job.status !== "succeeded" && job.stages?.pdf.status !== "succeeded")
  )
    return undefined;
  return job.artifacts.find((item) => item.relativePath === "result.pdf");
}

export function resourceWaitLabel(
  job: Pick<BrowserJobStatus, "status" | "errorCode" | "errorMessage">,
  template: (key: HostResourceWaitMessage) => string,
  locale: string,
): string {
  if (job.status !== "queued" || job.errorCode !== "HOST_RESOURCE_WAIT")
    return "";
  return ` — ${describeHostResourceWait(job.errorMessage, template, locale)}`;
}

export function parseJobStatus(
  value: unknown,
  expectedJobId: string,
): BrowserJobStatus {
  if (typeof value !== "object" || value === null)
    throw new RenderDiagnostic("INVALID_RESPONSE", "Invalid job response");
  const record = value as Record<string, unknown>;
  const retentionExpiresAt = record.retentionExpiresAt;
  if (
    record.id !== expectedJobId ||
    typeof record.status !== "string" ||
    !JOB_STATUSES.includes(record.status as (typeof JOB_STATUSES)[number]) ||
    !(record.errorCode === null || typeof record.errorCode === "string") ||
    !(
      record.errorMessage === null || typeof record.errorMessage === "string"
    ) ||
    !(
      retentionExpiresAt === null ||
      (typeof retentionExpiresAt === "string" &&
        Number.isFinite(Date.parse(retentionExpiresAt)))
    ) ||
    !Array.isArray(record.artifacts) ||
    !Array.isArray(record.previews)
  ) {
    throw new RenderDiagnostic("INVALID_RESPONSE", "Invalid job response");
  }
  const artifacts = record.artifacts.map((artifact) =>
    parseJobArtifact(artifact, expectedJobId, false),
  );
  const previews = record.previews.map((artifact) =>
    parseJobArtifact(artifact, expectedJobId, true),
  );
  if (
    record.previewPageCount !== undefined &&
    (typeof record.previewPageCount !== "number" ||
      !Number.isInteger(record.previewPageCount) ||
      record.previewPageCount < 1 ||
      record.previewPageCount > 100)
  )
    throw new RenderDiagnostic(
      "INVALID_RESPONSE",
      "Invalid preview page count",
    );
  const { previewLimits, previewPageSizes } = record;
  if (previewLimits !== undefined) {
    if (
      typeof previewLimits !== "object" ||
      previewLimits === null ||
      Object.entries(previewResolutionLimits).some(([key, maximum]) => {
        const value = (previewLimits as Record<string, unknown>)[key];
        return (
          typeof value !== "number" ||
          !Number.isSafeInteger(value) ||
          value < (key === "maxDpi" ? defaultPreviewDpi : 1) ||
          value > maximum
        );
      })
    )
      throw new RenderDiagnostic("INVALID_RESPONSE", "Invalid preview limits");
  }
  if (
    previewPageSizes !== undefined &&
    (!Array.isArray(previewPageSizes) ||
      previewPageSizes.length !== record.previewPageCount ||
      previewPageSizes.some((size: unknown) => {
        if (size === null) return false;
        if (
          typeof size !== "object" ||
          !("width" in size) ||
          !("height" in size)
        )
          return true;
        return [size.width, size.height].some(
          (side) =>
            typeof side !== "number" || !(side > 0 && side <= 1_000_000),
        );
      }))
  )
    throw new RenderDiagnostic(
      "INVALID_RESPONSE",
      "Invalid preview page sizes",
    );
  let previewRecovery: BrowserJobStatus["previewRecovery"];
  if (record.previewRecovery !== undefined) {
    if (
      typeof record.previewRecovery !== "object" ||
      record.previewRecovery === null
    )
      throw new RenderDiagnostic(
        "INVALID_RESPONSE",
        "Invalid preview recovery",
      );
    const { page, state, errorCode, retryable, retryUrl } =
      record.previewRecovery as Record<string, unknown>;
    const expectedRetryUrl = retryable
      ? `/api/v1/jobs/${expectedJobId}/previews/page-1.png`
      : null;
    if (
      page !== 1 ||
      (state !== "missing" && state !== "failed") ||
      (errorCode !== null && typeof errorCode !== "string") ||
      typeof retryable !== "boolean" ||
      retryUrl !== expectedRetryUrl
    )
      throw new RenderDiagnostic(
        "INVALID_RESPONSE",
        "Invalid preview recovery",
      );
    previewRecovery = {
      page,
      state,
      errorCode,
      retryable,
      retryUrl: expectedRetryUrl,
    };
  }
  let stages: BrowserJobStatus["stages"];
  if (record.stages !== undefined) {
    const value = record.stages;
    if (typeof value !== "object" || value === null || Array.isArray(value))
      throw new RenderDiagnostic("INVALID_RESPONSE", "Invalid output stages");
    const raw = value as Record<string, unknown>;
    for (const key of ["pdf", "svg"] as const) {
      const entry = raw[key];
      if (typeof entry !== "object" || entry === null || Array.isArray(entry))
        throw new RenderDiagnostic("INVALID_RESPONSE", "Invalid output stages");
      const s = entry as Record<string, unknown>;
      if (
        typeof s.status !== "string" ||
        ![
          "not_requested",
          "queued",
          "running",
          "succeeded",
          "failed",
          "timeout",
          "canceled",
          "skipped",
        ].includes(s.status) ||
        !(
          s.completedAt === null ||
          (typeof s.completedAt === "string" &&
            Number.isFinite(Date.parse(s.completedAt)))
        ) ||
        !(s.errorCode === null || typeof s.errorCode === "string") ||
        !(s.errorMessage === null || typeof s.errorMessage === "string")
      )
        throw new RenderDiagnostic("INVALID_RESPONSE", "Invalid output stages");
    }
    const pdf = raw.pdf as Record<string, unknown>,
      svg = raw.svg as Record<string, unknown>;
    if (
      !(
        pdf.sha256 === null ||
        (typeof pdf.sha256 === "string" && /^[a-f0-9]{64}$/.test(pdf.sha256))
      ) ||
      typeof svg.attempt !== "number" ||
      !Number.isInteger(svg.attempt) ||
      svg.attempt < 1 ||
      svg.attempt > 8
    )
      throw new RenderDiagnostic("INVALID_RESPONSE", "Invalid output stages");
    stages = value as NonNullable<BrowserJobStatus["stages"]>;
  }
  return {
    id: expectedJobId,
    ...(typeof record.observedAt === "string" && {
      observedAt: record.observedAt,
    }),
    status: record.status as BrowserJobStatus["status"],
    errorCode: record.errorCode,
    errorMessage: record.errorMessage,
    retentionExpiresAt,
    artifacts,
    previews,
    ...(record.previewPageCount === undefined
      ? {}
      : { previewPageCount: record.previewPageCount }),
    ...(Array.isArray(record.previewVariants) && {
      previewVariants: record.previewVariants.filter(
        (item: Partial<PreviewVariant> | null) =>
          item?.resolution &&
          Number.isSafeInteger(item.page) &&
          Number.isSafeInteger(item.pixelWidth) &&
          Number.isSafeInteger(item.pixelHeight),
      ) as NonNullable<BrowserJobStatus["previewVariants"]>,
    }),
    ...(previewLimits !== undefined && {
      previewLimits: previewLimits as JobResponse["previewLimits"],
    }),
    ...(previewPageSizes !== undefined && {
      previewPageSizes: previewPageSizes as JobResponse["previewPageSizes"],
    }),
    ...(previewRecovery && { previewRecovery }),
    ...(stages === undefined ? {} : { stages }),
    ...(typeof record.engine === "string" ? { engine: record.engine } : {}),
    ...(typeof record.runtimeDigest === "string" &&
    /^sha256:[a-f0-9]{64}$/.test(record.runtimeDigest)
      ? { runtimeDigest: record.runtimeDigest }
      : {}),
    ...(typeof record.previousRuntimeDigest === "string" &&
    /^sha256:[a-f0-9]{64}$/.test(record.previousRuntimeDigest)
      ? { previousRuntimeDigest: record.previousRuntimeDigest }
      : {}),
  };
}

export function parseJobArtifact(
  value: unknown,
  jobId: string,
  preview: boolean,
): BrowserJobArtifact {
  if (typeof value !== "object" || value === null)
    throw new RenderDiagnostic("INVALID_RESPONSE", "Invalid artifact metadata");
  const record = value as Record<string, unknown>;
  const relativePath = record.relativePath;
  const type = record.type;
  const downloadUrl = record.downloadUrl;
  if (
    typeof type !== "string" ||
    type.length === 0 ||
    typeof relativePath !== "string" ||
    relativePath.length === 0 ||
    typeof record.size !== "number" ||
    !Number.isInteger(record.size) ||
    record.size < 0 ||
    typeof record.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(record.sha256) ||
    typeof record.createdAt !== "string" ||
    !Number.isFinite(Date.parse(record.createdAt)) ||
    typeof downloadUrl !== "string"
  ) {
    throw new RenderDiagnostic("INVALID_RESPONSE", "Invalid artifact metadata");
  }
  let expectedUrl: string;
  if (preview) {
    if (
      type !== "preview" ||
      !/^previews\/page-[0-9]{1,3}\.png$/.test(relativePath)
    )
      throw new RenderDiagnostic(
        "INVALID_RESPONSE",
        "Invalid preview metadata",
      );
    expectedUrl = `/api/v1/jobs/${encodeURIComponent(jobId)}/previews/${encodeURIComponent(relativePath.slice("previews/".length))}`;
  } else {
    const flat =
        ["pdf", "log", "errors", "dependencies"].includes(type) &&
        /^(?:result\.pdf|compile\.log|errors\.json|dependencies\.json)$/.test(
          relativePath,
        ),
      svgManifest =
        type === "svg_manifest" && relativePath === "svg/manifest.json",
      svgObject =
        type === "svg" &&
        /^svg\/objects\/(?:math|tikz)-[0-9]{6}\.svg$/.test(relativePath),
      svgDiagnostic =
        (type === "log" && relativePath === "svg/compile.log") ||
        (type === "errors" && relativePath === "svg/errors.json") ||
        (type === "dependencies" && relativePath === "svg/dependencies.json");
    if (!flat && !svgManifest && !svgObject && !svgDiagnostic)
      throw new RenderDiagnostic(
        "INVALID_RESPONSE",
        "Invalid artifact metadata",
      );
    expectedUrl = `/api/v1/jobs/${encodeURIComponent(jobId)}/artifacts/${relativePath.split("/").map(encodeURIComponent).join("/")}`;
  }
  if (downloadUrl !== expectedUrl)
    throw new RenderDiagnostic(
      "UNEXPECTED_ENDPOINT",
      "Artifact URL does not match the job",
    );
  return {
    type,
    relativePath,
    size: record.size,
    sha256: record.sha256,
    createdAt: record.createdAt,
    downloadUrl,
  };
}
