import {
  pdfCheckUnavailable,
  pdfInspectionInputSchema,
  pdfTagObservationSchema,
  taggedJapaneseProfile,
  type JobPdfTarget,
  type FontEvidence,
  type FontDiff,
  type PdfCropRequest,
  type PdfInspectionInput,
  type RenderManifestInputFiles,
} from "@latex-renderer/contracts";
import {
  artifactHoursForJob,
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
import type { DocumentRequirement } from "./document-requirements.js";
import type { RendererSourceStore } from "./source-store.js";

export function jobQualityReport(database: RendererDatabase, pdf: ArtifactRow) {
  const report = database.pdfInspections.forArtifact(
    pdf,
    undefined,
    true,
    undefined,
    nowIso(),
  );
  return report?.result_json == null
    ? null
    : {
        json: report.result_json,
        expiresAt: report.expires_at,
        inspectorVersion: report.inspector_version,
      };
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
  checks?: Record<string, TextObservation>;
  coverage?: { totalPages?: number | null };
  tagStructure?: unknown;
  pixelWidth?: number;
  pixelHeight?: number;
};
type TextObservation = {
  status?: "observed" | "not_checked";
  text: string | null;
  truncated: boolean;
  reasons?: string[];
};

export function pdfStructureCheck(
  report: StoredReport | null,
  details: true | "issues" | "observed" = true,
) {
  const check = report?.checks?.structure;
  const status =
    check?.status === "not_checked" && details === true
      ? "not_checked"
      : check?.text?.trim();
  if (
    !check ||
    (details === "issues" && status === "passed") ||
    (status !== "passed" &&
      status !== "failed" &&
      status !== "requires_review" &&
      status !== "not_checked")
  )
    return undefined;
  return {
    status,
    reasons: check.reasons ?? [],
    truncated: check.truncated,
  } as const;
}

function fullTextObservation(report: StoredReport, name: string) {
  const first = report.checks?.[name];
  if (!first?.truncated) return first;
  const parts = report.continuations?.[name] as TextObservation[] | undefined;
  const last = parts?.at(-1);
  if (!last || first.text === null || !parts) return first;
  return {
    ...first,
    text: first.text + parts.map(({ text }) => text).join(""),
    truncated: last.truncated,
  };
}

export function parseStoredReport(json: string | undefined) {
  const report = json ? (JSON.parse(json) as StoredReport | null) : null;
  // Keep stored bytes and digests intact. Only correct an old failure when
  // the saved diagnostics actually identify an unavailable check.
  const check = report?.checks?.structure;
  if (
    report?.version === 7 &&
    check?.text?.trim() === "failed" &&
    check.reasons?.some(pdfCheckUnavailable)
  ) {
    check.status = "not_checked";
    check.text = null;
  }
  return report;
}

function pdfFontLines(report: StoredReport | null) {
  const sample = report && fullTextObservation(report, "font-info");
  const lines = sample?.text?.split("\n");
  const heading = lines?.shift();
  const rule = lines?.shift();
  const width = /^(-+) /.exec(rule ?? "")?.[1]?.length;
  if (!sample || !lines || !heading?.startsWith("name ") || !width)
    return undefined;
  // A partial final line may contain only the beginning of a font name.
  if (sample.truncated && lines.at(-1) !== "") lines.pop();
  return { lines, width, truncated: sample.truncated };
}

/** Names printed for fonts in the exact canonical PDF. PDF names cannot
 * establish which file TeX read or which package supplied it. */
export function observedPdfFonts(
  pdf: ArtifactRow | undefined,
  report: StoredReport | null,
) {
  const listing = pdfFontLines(report);
  if (!pdf || !listing) return { status: "unknown" as const };

  const { lines, width } = listing;
  let truncated = listing.truncated;
  const names = new Set<string>();
  for (const line of lines) {
    if (!line.trim()) continue;
    if (names.size === 96) {
      truncated = true;
      break;
    }
    // Poppler pads the name column to this width and lets long names
    // overflow it. Keep only rows with an unambiguous name boundary.
    const name = line.slice(0, width).trimEnd();
    if (
      !name ||
      width > 240 ||
      line[width] !== " " ||
      !/\s(?:yes|no)\s+(?:yes|no)\s+(?:yes|no)\s+\d+\s+\d+\s*$/.test(line)
    ) {
      truncated = true;
      continue;
    }
    names.add(name);
  }
  return {
    status: "observed" as const,
    evidence: "pdffonts" as const,
    pdfSha256: pdf.sha256,
    generation: pdf.storage_generation ?? null,
    truncated,
    items: [...names].map((name) => ({
      name,
      state: "used_in_pdf" as const,
      sourceFile: "unknown" as const,
    })),
  };
}

// A name without spaces ends at the first space, even when it overflows the
// name column. The remaining columns have to match completely.
const pdfFontRow =
  /^(\S+) +(Type 1|Type 1C|Type 1C \(OT\)|Type 3|TrueType|TrueType \(OT\)|CID Type 0|CID Type 0C|CID Type 0C \(OT\)|CID TrueType|CID TrueType \(OT\)) +(\S+) +(yes|no) +(yes|no) +(?:yes|no) +\d+ +\d+ *$/;
export function parsePdfFontRow(line: string) {
  const row = fontFlags(line);
  return row && { name: row.name, embedded: row.embedded };
}
function fontFlags(line: string) {
  const [, printed, type, encoding, embedded, subset] =
    pdfFontRow.exec(line) ?? [];
  if (!printed || !type || !encoding) return undefined;
  let name = printed.replace(/^[A-Z]{6}\+/, "");
  // Composite fonts can append the CMap name to the PostScript name.
  if (type.startsWith("CID ") && name.endsWith(`-${encoding}`))
    name = name.slice(0, -encoding.length - 1);
  return {
    name:
      type !== "Type 3" && /^[A-Za-z0-9][!-~]{0,199}$/.test(name) ? name : null,
    embedded: embedded === "yes",
    subset: subset === "yes",
  };
}

export function recordedPinnedFonts(
  database: RendererDatabase,
  job: Pick<JobRow, "id" | "user_id">,
): FontEvidence["pinned"] {
  const selection = database.fonts.recordedSelection(job.id, job.user_id);
  return selection
    ? { status: "recorded", items: selection }
    : { status: "not_recorded", items: [] };
}

export function recordedFonts(
  database: RendererDatabase,
  job: JobRow,
  report: StoredReport | null,
): FontEvidence {
  const pinned = recordedPinnedFonts(database, job);
  const listing = pdfFontLines(report);
  if (!listing) return { pinned, pdf: { status: "not_recorded", items: [] } };
  const pages = report?.coverage?.totalPages;
  const paged = (report?.version ?? 0) > PDF_INSPECTOR_VERSION;
  let partial = listing.truncated || (!paged && (!pages || pages > 100));
  const names = new Map<string, FontEvidence["pdf"]["items"][number]>();
  for (const line of listing.lines) {
    if (!line.trim()) continue;
    const row = fontFlags(line);
    if (!row?.name) {
      partial = true;
      continue;
    }
    const previous = names.get(row.name);
    if (previous) {
      if (previous.embedded !== row.embedded || previous.subset !== row.subset)
        partial = true;
      continue;
    }
    if (names.size === 96) {
      partial = true;
      break;
    }
    names.set(row.name, { ...row, name: row.name });
  }
  return {
    pinned,
    pdf: {
      status: partial ? "partial" : "recorded",
      items: [...names.values()],
    },
  };
}

function fontChanges<T extends { name: string }>(
  left: { status: FontEvidence["pdf"]["status"]; items: T[] },
  right: { status: FontEvidence["pdf"]["status"]; items: T[] },
  differs: (a: T, b: T) => boolean,
) {
  const added: T[] = [],
    removed: T[] = [],
    changed: { before: T; after: T }[] = [];
  const result = {
    before: left.status,
    after: right.status,
    added,
    removed,
    changed,
  };
  if (left.status !== "recorded" || right.status !== "recorded") return result;
  const remaining = new Map(left.items.map((item) => [item.name, item]));
  for (const after of right.items) {
    const before = remaining.get(after.name);
    if (!before) added.push(after);
    else if (differs(before, after)) changed.push({ before, after });
    remaining.delete(after.name);
  }
  removed.push(...remaining.values());
  return result;
}

function compareFonts(left: FontEvidence, right: FontEvidence): FontDiff {
  return {
    pdf: fontChanges(
      left.pdf,
      right.pdf,
      (a, b) => a.embedded !== b.embedded || a.subset !== b.subset,
    ),
    pinned: fontChanges(
      left.pinned,
      right.pinned,
      (a, b) => a.id !== b.id || a.version !== b.version,
    ),
  };
}

const looseFontName = (name: string) =>
  name.toLowerCase().replace(/[\s_,-]/g, "");

/** Compares required fonts with the fonts listed for one finished PDF. The
 * result covers names only. It never confirms how the PDF looks. */
export function compareRenderedPdfFonts(
  database: RendererDatabase,
  job: JobRow,
  pdfSha256: string,
  retentionHours: number,
  requirements: readonly DocumentRequirement[],
) {
  const pdf = requireMatchingJobPdf(
    database,
    job.id,
    pdfSha256,
    retentionHours,
  );
  const json = jobQualityReport(database, pdf)?.json;
  const report = parseStoredReport(json);
  const listing = pdfFontLines(report);
  const names = new Set<string>();
  // The report lists fonts for the first 100 pages.
  const pages = report?.coverage?.totalPages;
  let incomplete = !listing || listing.truncated || !pages || pages > 100;
  let unnamed = false;
  for (const line of listing?.lines ?? []) {
    if (!line.trim()) continue;
    const row = parsePdfFontRow(line);
    if (!row) {
      incomplete = true;
      continue;
    }
    const { name } = row;
    if (!name) {
      unnamed = true;
      continue;
    }
    names.add(name);
  }
  const compare = ({
    name,
    style,
    postScriptName,
  }: DocumentRequirement & { kind: "font" }) => {
    const wanted = (
      postScriptName === undefined
        ? style === undefined
          ? [name, `${name} Regular`]
          : [`${name} ${style}`]
        : [postScriptName]
    ).map(looseFontName);
    const similar = [...names].filter((font) =>
      wanted.includes(looseFontName(font)),
    );
    const matchedFonts =
      postScriptName === undefined
        ? similar
        : similar.filter((font) => font === postScriptName);
    const reason = !listing
      ? ("quality_report_not_available" as const)
      : matchedFonts.length
        ? null
        : similar.length
          ? ("similar_font_name" as const)
          : incomplete
            ? ("incomplete_font_list" as const)
            : unnamed
              ? ("type3_or_unnamed_font" as const)
              : // A family name does not determine the names of its faces.
                postScriptName === undefined
                ? ("postscript_name_required" as const)
                : null;
    return {
      name,
      ...(style !== undefined && { style }),
      ...(postScriptName !== undefined && { postScriptName }),
      state: matchedFonts.length
        ? ("listed" as const)
        : reason
          ? ("not_checked" as const)
          : ("not_listed" as const),
      matchedFonts,
      reason,
    };
  };
  return {
    jobId: job.id,
    pdfSha256: pdf.sha256,
    status: listing ? ("compared" as const) : ("not_checked" as const),
    observedFonts: [...names].slice(0, 96),
    truncated: incomplete || names.size > 96,
    items: requirements.flatMap((item) =>
      item.kind === "font" ? [compare(item)] : [],
    ),
    finalQuality: "not_checked" as const,
  };
}

function pdfPageInfo(sample: TextObservation | undefined) {
  if (!sample || sample.text === null || sample.truncated) return undefined;
  const text = sample.text;
  // Poppler can append PDF subtype metadata after the footer. If PDF
  // strings imitate the footer, leave an ambiguous page observation unchecked.
  const [tail, duplicate] = text.matchAll(
    /\nFile size:[ \t]+\d+ bytes\nOptimized:[ \t]+(?:yes|no)\nPDF version:[ \t]+[\d.]+(?=\n|$)/g,
  );
  if (!tail || duplicate) return undefined;
  const beforeTail = text.slice(0, tail.index);
  const pages = [
    ...beforeTail.matchAll(/^Pages:[ \t]+([1-9]\d*)\nEncrypted:[^\n]*\n/gm),
  ].at(-1);
  if (!pages) return undefined;
  const geometry = beforeTail.slice(pages.index + pages[0].length);
  const pageLines = geometry.split("\n");
  const size = /^Page(?:[ \t]+[1-9]\d*)?[ \t]+size:/;
  if (pageLines.filter((line) => size.test(line)).length !== Number(pages[1]))
    return undefined;
  return JSON.stringify([pages[1], geometry]);
}
const inspectionCursorKeys = ["inspection", "check", "index"] as const;

function readInspectionReport(
  stored: StoredReport | null,
  inspectionId: string | undefined,
  position: PageCursor<(typeof inspectionCursorKeys)[number]> | undefined,
  forComparison: boolean,
): unknown {
  const { continuations, ...report } = stored ?? {};
  delete report.tagStructure;
  if (forComparison && stored?.checks) {
    return {
      ...report,
      checks: {
        ...stored.checks,
        "page-info": fullTextObservation(stored, "page-info"),
      },
    };
  }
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
  forComparison?: boolean | undefined;
  includeAccessibilityReview?: boolean;
  includePdfDetails?: boolean;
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
      artifactHoursForJob(job, options.retentionHours),
    );
    const document = database.previews.document(jobId);
    if (geometry && "direction" in geometry) {
      const map = database.artifacts.sourceMap(pdf);
      if (!map || (database.drafts.isPreviewJob(jobId) && !map.paths?.length))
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
    const stored = parseStoredReport(row?.result_json ?? undefined);
    // Older local clients validate strict observation and sheet schemas.
    // Only change the in-memory view of this response.
    if (stored && options.includePdfDetails === false) {
      if (stored.checks?.structure) delete stored.checks.structure.reasons;
      if (geometry && "pages" in geometry) {
        delete stored.pixelWidth;
        delete stored.pixelHeight;
      }
    }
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
      // Use the same ready, unexpired evidence as the production record,
      // even when a newer inspection is still queued.
      ...(options.forComparison && {
        fontEvidence: recordedFonts(
          database,
          job,
          row?.status === "ready" && row.expires_at > nowIso() && stored
            ? stored
            : parseStoredReport(jobQualityReport(database, pdf)?.json),
        ),
      }),
      inspectorVersion: row?.inspector_version ?? PDF_INSPECTOR_VERSION,
      expiresAt,
      state: row?.status ?? ("not_requested" as const),
      errorCode: row?.error_code ?? null,
      report: readInspectionReport(
        stored,
        row?.id,
        position,
        options.forComparison ?? false,
      ),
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

export function compareOwnedJobPdfs(
  database: RendererDatabase,
  before: JobPdfTarget,
  after: JobPdfTarget,
  options: Pick<PdfInspectionOptions, "sources" | "retentionHours"> & {
    readJob: (jobId: string) => JobRow;
  },
) {
  // Check both owners before revealing either PDF's availability.
  const left = options.readJob(before.jobId),
    right = options.readJob(after.jobId);
  const readJob = (id: string) => (id === left.id ? left : right);
  return compareJobPdfInspections(
    database,
    before,
    after,
    ({ jobId, pdfSha256 }) =>
      inspectJobPdf(database, jobId, pdfSha256, {
        ...options,
        readJob: () => readJob(jobId),
        request: false,
        forComparison: true,
      }),
    readJob,
  );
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
    return value.checks as Record<string, TextObservation>;
  };
  const leftChecks = observations(left.report),
    rightChecks = observations(right.report);
  const compareText = (
    a: string | null | undefined,
    b: string | null | undefined,
  ) =>
    a == null || b == null
      ? ("not_checked" as const)
      : a === b
        ? ("same_observation" as const)
        : ("changed_observation" as const);
  const compare = (name: string) => {
    const a = leftChecks[name],
      b = rightChecks[name];
    return compareText(
      a?.truncated ? undefined : a?.text,
      b?.truncated ? undefined : b?.text,
    );
  };
  const metadata = [compare("pdf-info-metadata"), compare("pdf-xmp-metadata")];
  const rasterVersion = compare("versions");
  const pageRasters = (checks: ReturnType<typeof observations>) => {
    const sample = checks["page-rasters"];
    if (sample?.text == null || sample.truncated) return [];
    const hashes = sample.text.trim().split("\n");
    // A malformed row cannot be dropped without shifting physical page numbers.
    return hashes.every((hash) => /^[a-f0-9]{64}$/.test(hash)) ? hashes : [];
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
  const conditions = (inspection: typeof left) =>
    database.jobs
      .stageObservations(inspection.jobId)
      .find(
        (record) =>
          record.stage === "pdf" && record.generation === inspection.generation,
      )?.telemetry?.conditions ?? null;
  return {
    before: { ...before, revisionId: left.revisionId, state: left.state },
    after: { ...after, revisionId: right.revisionId, state: right.state },
    samePdfBytes: left.pdfSha256 === right.pdfSha256,
    executionComparison: {
      before: conditions(left),
      after: conditions(right),
      rasterSettings: rasterVersion,
      regeneration: "not_checked" as const,
    },
    extractedText: compare("extracted-text"),
    fontInventory: compare("font-info"),
    fontDiff: compareFonts(
      left.fontEvidence ??
        recordedFonts(database, leftJob, left.report as StoredReport | null),
      right.fontEvidence ??
        recordedFonts(database, rightJob, right.report as StoredReport | null),
    ),
    pageInfoAndMetadata: compare("page-info"),
    pdfMetadata: metadata.includes("changed_observation")
      ? ("changed_observation" as const)
      : metadata.includes("not_checked")
        ? ("not_checked" as const)
        : ("same_observation" as const),
    pageInfo: compareText(
      pdfPageInfo(leftChecks["page-info"]),
      pdfPageInfo(rightChecks["page-info"]),
    ),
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
    ...compareRenderSettings(
      database,
      leftJob,
      rightJob,
      left.pdfSha256,
      right.pdfSha256,
    ),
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

export function recordedPdfDate(
  observations: ReturnType<RendererDatabase["jobs"]["stageObservations"]>,
  generation: number | null,
) {
  return observations.find(
    (record) => record.stage === "pdf" && record.generation === generation,
  )?.telemetry?.appliedReproducibility;
}

function compareRenderSettings(
  database: RendererDatabase,
  before: JobRow,
  after: JobRow,
  beforeSha256: string,
  afterSha256: string,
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
  const requestedDate = (jobId: string) => {
    const recorded = database.jobs.reproducibility(jobId);
    return recorded
      ? { mode: recorded.mode, epochSeconds: recorded.epochSeconds }
      : null;
  };
  const appliedEpoch = (job: JobRow, pdfSha256: string) => {
    const pdf = database.artifacts.recordedPdf(job.id);
    if (pdf?.sha256 !== pdfSha256) return null;
    return (
      recordedPdfDate(
        database.jobs.stageObservations(job.id),
        pdf.storage_generation ?? null,
      )?.epochSeconds ?? null
    );
  };
  const beforeDate = requestedDate(before.id);
  const afterDate = requestedDate(after.id);
  const beforeEpochSeconds = beforeDate && appliedEpoch(before, beforeSha256);
  const afterEpochSeconds = afterDate && appliedEpoch(after, afterSha256);
  return {
    renderSettingsDiff: {
      engine: change(before.engine, after.engine),
      outputs: change(
        database.jobs.outputs(before).sort(),
        database.jobs.outputs(after).sort(),
      ),
      entrypoint: change(before.entrypoint, after.entrypoint),
      dateProfile: change(beforeDate, afterDate),
      authoringProfile: change(profile(before), profile(after)),
    },
    ...((beforeDate || afterDate) && {
      appliedDateComparison: {
        status:
          beforeEpochSeconds === null || afterEpochSeconds === null
            ? ("not_checked" as const)
            : beforeEpochSeconds === afterEpochSeconds
              ? ("same_observation" as const)
              : ("changed_observation" as const),
        beforeEpochSeconds,
        afterEpochSeconds,
      },
    }),
  };
}
