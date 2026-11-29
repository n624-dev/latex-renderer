import {
  pdfInspectionInputSchema,
  pdfTagObservationSchema,
  taggedJapaneseProfile,
  type JobPdfTarget,
  type PdfCropRequest,
  type PdfInspectionInput,
  type RenderManifestInputFiles,
} from "@latex-renderer/contracts";
import {
  artifactRetentionExpiresAt,
  PDF_INSPECTOR_VERSION,
  ProjectDocumentState,
  type ArtifactRow,
  type JobRow,
  type RendererDatabase,
} from "@latex-renderer/database";
import {
  AppError,
  decodePageCursor,
  encodePageCursor,
  nowIso,
  type PageCursor,
} from "@latex-renderer/shared";
import { validateSourceFilePath } from "@latex-renderer/zip-validation";
import type { RendererSourceStore } from "./source-store.js";

export function jobQualityReport(database: RendererDatabase, pdf: ArtifactRow) {
  return (
    database.pdfInspections.forArtifact(
      pdf,
      undefined,
      true,
      undefined,
      nowIso(),
    )?.result_json ?? null
  );
}

export function requireMatchingJobPdf(
  database: RendererDatabase,
  jobId: string,
  sha256: string,
  retentionHours: number,
) {
  const pdf = database.artifacts.getDownloadable(jobId, "result.pdf", {
    retentionHours,
  });
  if (!pdf)
    throw new AppError(
      "PDF_UNAVAILABLE",
      "The canonical PDF is not available",
      410,
    );
  if (pdf.sha256 !== sha256)
    throw new AppError(
      "PDF_CHECKSUM_MISMATCH",
      "The canonical PDF does not match the requested digest",
      409,
    );
  return pdf;
}

type StoredReport = {
  version?: number;
  continuations?: Record<string, unknown[]>;
  checks?: Record<string, { text?: string | null }>;
  tagStructure?: unknown;
};
const inspectionCursorKeys = ["inspection", "check", "index"] as const;

function readInspectionReport(
  stored: StoredReport | null,
  inspectionId: string | undefined,
  position: PageCursor<(typeof inspectionCursorKeys)[number]> | undefined,
): unknown {
  const { continuations, ...report } = stored ?? {};
  delete report.tagStructure;
  const invalidCursor = () =>
    new AppError(
      "INVALID_CURSOR",
      "Cursor is invalid for this PDF inspection",
      400,
    );
  if (inspectionId === undefined || continuations === undefined) {
    if (position !== undefined) throw invalidCursor();
    return stored && report;
  }
  const next = (check: string, index: number) =>
    encodePageCursor({ inspection: inspectionId, check, index: String(index) });
  if (position === undefined) {
    return {
      ...report,
      nextCursors: Object.fromEntries(
        Object.keys(continuations).map((check) => [check, next(check, 0)]),
      ),
    };
  }
  const { inspection, check } = position;
  const index = Number(position.index);
  const parts = Object.hasOwn(continuations, check)
    ? continuations[check]
    : undefined;
  const page = parts?.[index];
  if (
    inspection !== inspectionId ||
    String(index) !== position.index ||
    page === undefined
  )
    throw invalidCursor();
  return {
    ...report,
    checks: { [check]: page },
    nextCursors: parts?.[index + 1] ? { [check]: next(check, index + 1) } : {},
  };
}

type PdfInspectionOptions = {
  readJob: () => JobRow;
  sources: RendererSourceStore;
  retentionHours: number;
  request: boolean;
  params?: PdfInspectionInput | undefined;
  cursor?: string | undefined;
  includeAccessibilityReview?: boolean;
};

function pdfAccessibility(
  database: RendererDatabase,
  job: JobRow,
  pdf: ArtifactRow,
  stored: StoredReport | null,
  includeReview: boolean,
) {
  const revisionId = job.project_revision_id;
  if (!revisionId || !database.projects.authoringProfile(revisionId))
    return undefined;
  const review = includeReview
    ? new ProjectDocumentState(database).accessibilityReview(
        job.id,
        revisionId,
        pdf.sha256,
        job.runtime_digest,
      )
    : null;
  const structure = pdfTagObservationSchema.safeParse(stored?.tagStructure);
  const syntax = stored?.checks?.structure?.text?.trim();
  return {
    profile: taggedJapaneseProfile,
    runtimeDigest: job.runtime_digest,
    engine: job.engine,
    sourceCompatibility: "not_checked",
    machine: {
      checker: "qpdf",
      version:
        stored?.checks?.versions?.text?.match(/^qpdf version (.+)$/m)?.[1] ??
        null,
      ruleSet: "qpdf --check",
      status:
        syntax === "passed" || syntax === "failed"
          ? syntax
          : syntax === "requires_review" && (stored?.version ?? 0) >= 5
            ? "needs_attention"
            : "not_checked",
    },
    structure: structure.success ? structure.data : null,
    review,
    unverified: [
      "PDF/UA and PDF/A conformance",
      "Compatibility of this Job's full TeX source",
      ...(!structure.success ? ["PDF structure tree"] : []),
      ...(!review?.evidence.readingOrder ||
      review.evidence.readingOrder.status === "not_checked" ||
      review.evidence.readingOrder.status === "unsupported"
        ? ["Reading order with Acrobat Reader and NVDA"]
        : []),
      "Figure, table and math semantics outside the explicitly reviewed items",
    ],
  } as const;
}

function jobPdfInspectionLookup(
  database: RendererDatabase,
  jobId: string,
  sha256: string,
  options: PdfInspectionOptions,
) {
  const geometry =
    options.params === undefined
      ? undefined
      : pdfInspectionInputSchema.parse(options.params);
  return () => {
    const job = options.readJob();
    const pdf = requireMatchingJobPdf(
      database,
      jobId,
      sha256,
      options.retentionHours,
    );
    const expiresAt = artifactRetentionExpiresAt(
      database.outputStages.retentionStart(
        job.id,
        job.completed_at ?? job.updated_at,
      ),
      options.retentionHours,
    );
    const document = database.previews.document(jobId);
    if (geometry && "direction" in geometry) {
      if (!database.artifacts.sourceMap(pdf))
        throw new AppError(
          "SYNCTEX_UNAVAILABLE",
          "No source map for this PDF",
          410,
        );
      if (geometry.direction === "source_to_pdf")
        geometry.path = validateSourceFilePath(
          geometry.path,
          options.sources.zipLimits(),
        );
    }
    if (
      geometry &&
      "page" in geometry &&
      document?.pdf_sha256 === pdf.sha256 &&
      geometry.page > document.page_count
    )
      throw new AppError(
        "PREVIEW_PAGE_INVALID",
        "Preview page is outside the PDF",
        404,
      );
    if (
      geometry &&
      "pages" in geometry &&
      document?.pdf_sha256 === pdf.sha256 &&
      geometry.pages.some((page) => page > document.page_count)
    )
      throw new AppError(
        "PREVIEW_PAGE_INVALID",
        "A contact sheet page is outside the PDF",
        404,
      );
    const position = decodePageCursor(options.cursor, inspectionCursorKeys);
    const row = options.request
      ? database.pdfInspections.request(pdf, expiresAt, nowIso(), geometry)
      : database.pdfInspections.forArtifact(
          pdf,
          geometry,
          true,
          position?.inspection,
        );
    const stored = row?.result_json
      ? (JSON.parse(row.result_json) as StoredReport | null)
      : null;
    const accessibility =
      geometry === undefined
        ? pdfAccessibility(
            database,
            job,
            pdf,
            stored,
            options.includeAccessibilityReview === true,
          )
        : undefined;
    return {
      jobId,
      revisionId: job.project_revision_id,
      pdfSha256: pdf.sha256,
      generation: pdf.storage_generation ?? null,
      inspectorVersion: row?.inspector_version ?? PDF_INSPECTOR_VERSION,
      expiresAt,
      state: row?.status ?? ("not_requested" as const),
      errorCode: row?.error_code ?? null,
      report: readInspectionReport(stored, row?.id, position),
      ...(accessibility && { accessibility }),
    };
  };
}

export function inspectJobPdf(
  database: RendererDatabase,
  jobId: string,
  sha256: string,
  options: PdfInspectionOptions,
) {
  const lookup = jobPdfInspectionLookup(database, jobId, sha256, options);
  return options.request ? database.transaction(lookup) : lookup();
}

export function requestJobPdfCropPair(
  database: RendererDatabase,
  before: JobPdfTarget,
  after: JobPdfTarget,
  crop: PdfCropRequest,
  options: Pick<PdfInspectionOptions, "sources" | "retentionHours"> & {
    readJob: (jobId: string) => JobRow;
  },
) {
  const lookup = ({ jobId, pdfSha256 }: JobPdfTarget) =>
    jobPdfInspectionLookup(database, jobId, pdfSha256, {
      ...options,
      readJob: () => options.readJob(jobId),
      request: true,
      params: crop,
    });
  const readBefore = lookup(before);
  const readAfter = lookup(after);
  return database.transaction(() => ({
    before: readBefore(),
    after: readAfter(),
  }));
}

export function compareJobPdfInspections(
  database: RendererDatabase,
  before: { jobId: string; pdfSha256: string },
  after: { jobId: string; pdfSha256: string },
  inspect: (target: {
    jobId: string;
    pdfSha256: string;
  }) => ReturnType<typeof inspectJobPdf>,
  readJob: (jobId: string) => JobRow,
) {
  const left = inspect(before);
  const right = inspect(after);
  const observations = (value: unknown) => {
    if (typeof value !== "object" || value === null || !("checks" in value))
      return {};
    return value.checks as Record<
      string,
      { text: string | null; truncated: boolean }
    >;
  };
  const leftChecks = observations(left.report),
    rightChecks = observations(right.report);
  const compare = (name: string) => {
    const a = leftChecks[name],
      b = rightChecks[name];
    if (
      !a ||
      !b ||
      a.text === null ||
      b.text === null ||
      a.truncated ||
      b.truncated
    )
      return "not_checked" as const;
    return a.text === b.text
      ? ("same_observation" as const)
      : ("changed_observation" as const);
  };
  const rasterVersion = compare("versions");
  const pageRasters = (checks: ReturnType<typeof observations>) => {
    const sample = checks["page-rasters"];
    if (sample?.text == null || sample.truncated) return [];
    return sample.text
      .trim()
      .split("\n")
      .filter((hash) => /^[a-f0-9]{64}$/.test(hash));
  };
  const leftPages = pageRasters(leftChecks),
    rightPages = pageRasters(rightChecks);
  const comparedPages =
    rasterVersion === "same_observation"
      ? Math.min(leftPages.length, rightPages.length)
      : 0;
  const changedPreviewPages = Array.from(
    { length: comparedPages },
    (_, i) => i + 1,
  ).filter((page) => leftPages[page - 1] !== rightPages[page - 1]);
  const leftJob = readJob(before.jobId);
  const rightJob = readJob(after.jobId);
  return {
    before: { ...before, revisionId: left.revisionId, state: left.state },
    after: { ...after, revisionId: right.revisionId, state: right.state },
    samePdfBytes: left.pdfSha256 === right.pdfSha256,
    extractedText: compare("extracted-text"),
    fontInventory: compare("font-info"),
    pageInfoAndMetadata: compare("page-info"),
    navigation: compare("navigation"),
    visual:
      comparedPages === 0
        ? ("not_checked" as const)
        : changedPreviewPages.length > 0
          ? ("changed_observation" as const)
          : ("same_observation" as const),
    visualCoverage: {
      comparedPages,
      changedPreviewPages,
      maxPageSidePixels: 512,
      pagePairing: "physical_page_number" as const,
    },
    sourceComparison:
      leftJob.source_id !== null && rightJob.source_id !== null
        ? leftJob.source_sha256 === rightJob.source_sha256 &&
          leftJob.entrypoint === rightJob.entrypoint
          ? ("same_observation" as const)
          : ("changed_observation" as const)
        : ("not_checked" as const),
    sourceFileDiff: compareInputFiles(
      database.jobs.inputFileHashes(leftJob.id),
      database.jobs.inputFileHashes(rightJob.id),
    ),
    renderSettingsDiff: compareRenderSettings(database, leftJob, rightJob),
    documentMeaning: "not_checked" as const,
    sameEngine: leftJob.engine === rightJob.engine,
    sameRuntime:
      leftJob.runtime_digest === null || rightJob.runtime_digest === null
        ? null
        : leftJob.runtime_digest === rightJob.runtime_digest,
  };
}

function compareInputFiles(
  before: RenderManifestInputFiles | null,
  after: RenderManifestInputFiles | null,
) {
  if (before === null || after === null) return null;
  const left = new Map(before.files.map(({ path, sha256 }) => [path, sha256]));
  const right = new Map(after.files.map(({ path, sha256 }) => [path, sha256]));
  const added = before.truncated
    ? []
    : after.files.filter(({ path }) => !left.has(path));
  const removed = after.truncated
    ? []
    : before.files.filter(({ path }) => !right.has(path));
  const changed = before.files.flatMap(({ path, sha256: beforeSha256 }) => {
    const afterSha256 = right.get(path);
    return afterSha256 === undefined || beforeSha256 === afterSha256
      ? []
      : [{ path, beforeSha256, afterSha256 }];
  });
  return {
    added,
    removed,
    changed,
    truncated: before.truncated || after.truncated,
  };
}

function compareRenderSettings(
  database: RendererDatabase,
  before: JobRow,
  after: JobRow,
) {
  const profile = (job: JobRow) => {
    if (job.project_revision_id === null) return null;
    const revision = database.projects.revisionOwned(
      job.project_revision_id,
      job.user_id,
      { includeDeleted: true },
    );
    // Schemas before the authoring profile migration have no profile column.
    return revision &&
      "authoring_profile" in revision &&
      typeof revision.authoring_profile === "string"
      ? revision.authoring_profile
      : null;
  };
  const change = <T>(before: T, after: T) =>
    JSON.stringify(before) === JSON.stringify(after)
      ? undefined
      : { before, after };
  return {
    engine: change(before.engine, after.engine),
    outputs: change(
      database.jobs.outputs(before).sort(),
      database.jobs.outputs(after).sort(),
    ),
    entrypoint: change(before.entrypoint, after.entrypoint),
    dateProfile: change(
      database.jobs.reproducibility(before.id) ?? null,
      database.jobs.reproducibility(after.id) ?? null,
    ),
    authoringProfile: change(profile(before), profile(after)),
  };
}
