import {
  canSelectJobResult,
  terminalJobStatuses,
} from "@latex-renderer/shared";
import { documentHelp } from "./terminal.js";
import { retentionLabel } from "@latex-renderer/shared/retention-labels";
import { terminalDisplayLocale } from "@latex-renderer/shared/locale";
import {
  fontEvidenceSchema,
  manifestPageSchema,
  type RenderFontReceipt,
  type FontEvidence,
  type FontDiff,
  type RendererClient,
} from "@latex-renderer/api-client";
import type {
  getJob,
  planProjectRevisionCleanup,
} from "@latex-renderer/client-core";
import { humanDiagnostic, humanJobStatus, humanText } from "./messages.js";
import { menuText as t, resultSeparator } from "./menu-messages.js";

type Reply<K extends keyof RendererClient> = Awaited<
  ReturnType<RendererClient[K]>
>;
export type Job = Awaited<ReturnType<typeof getJob>>;
export type Plan = Awaited<ReturnType<typeof planProjectRevisionCleanup>>;
type Summary = Reply<"listJobs">["items"][number];
export type Entry = {
  id: string;
  label: string;
  name?: string;
  when?: string;
  annotation?: string;
  details?: string[];
  job?: Pick<Summary, "status" | "detailAccess"> & {
    revisionId?: unknown;
    stages?: unknown;
  };
  ready?: boolean;
  hasRevisions?: boolean;
};

export function isTerminalStatus(status: string): boolean {
  return terminalJobStatuses.has(status);
}

export function selectable(entry: Entry, operation: string) {
  const job = entry.job;
  if (operation === "revision") return entry.hasRevisions !== false;
  if (!job) return operation !== "source download" || entry.ready !== false;
  if (
    job.detailAccess === "different_connection" ||
    ["deleted", "deleting"].includes(job.status)
  )
    return false;
  const retired = job.detailAccess === "expired";
  const closed = isTerminalStatus(job.status);
  if (operation === "retry")
    return closed && (!retired || job.revisionId == null);
  if (retired) return false;
  if (operation === "delete") return closed;
  const stages = job.stages as Partial<NonNullable<Job["stages"]>> | undefined;
  switch (operation) {
    case "cancel":
      return !closed;
    case "retry-svg": {
      const failed = ["failed", "timeout", "canceled"];
      return (
        canSelectJobResult(job, true) &&
        failed.includes(job.status) &&
        stages?.svg !== undefined &&
        failed.includes(stages.svg.status) &&
        stages.svg.attempt < 8
      );
    }
    case "download":
      return canSelectJobResult(job);
    case "download-pdf":
    case "compare":
      return canSelectJobResult(job, true);
    case "mark-final":
    case "pin":
      return closed && canSelectJobResult(job, true);
    case "hours":
    case "inherit":
      return (
        closed && job.status !== "rejected" && canSelectJobResult(job, true)
      );
    default:
      return true;
  }
}
export type Page = { rows: Entry[]; next: string | null; heading?: string[] };

export function resultLine(label: string, value: string | number) {
  return label + resultSeparator + String(value);
}

function date(value: string) {
  return value.slice(0, 16).replace("T", " ");
}

function projectLabel(project: Reply<"listProjects">["items"][number]) {
  return date(project.updatedAt) + " " + project.displayName;
}

function sourceLabel(source: Reply<"listSources">["items"][number]) {
  const status = source.availability === "ready" ? "" : " " + t.unavailable;
  return [
    date(source.createdAt),
    source.matchedPath,
    String(source.size) + " B" + status,
  ]
    .filter(Boolean)
    .join(" ");
}

export function jobLabel(job: Pick<Job, "status" | "createdAt">) {
  return resultLine(humanJobStatus(job.status), date(job.createdAt));
}

export function pageOf(command: string, result: unknown): Page {
  switch (command) {
    case "projects list": {
      const { items, nextCursor } = result as Reply<"listProjects">;
      return {
        rows: items.map((item) => ({
          id: item.id,
          label: projectLabel(item),
          name: item.displayName,
          when: item.updatedAt,
          hasRevisions: item.revisionCount !== 0,
        })),
        next: nextCursor,
      };
    }
    case "projects get": {
      const item = result as Reply<"getProject">;
      return {
        heading: [
          projectLabel(item),
          item.id,
          `${t.revision} × ${item.revisionCount}`,
        ],
        rows: item.revisions.map((r) => ({
          id: r.id,
          name: r.displayName,
          when: r.createdAt,
          annotation: "#" + String(r.revisionNumber),
          label: `#${r.revisionNumber} ${date(r.createdAt)} ${r.displayName}`,
        })),
        next: item.revisionsNextCursor,
      };
    }
    case "jobs list":
    case "projects jobs": {
      const { items, nextCursor } = result as Reply<"listProjectRevisionJobs">;
      return {
        rows: items.map((job) => ({
          id: job.id,
          job,
          name: typeof job.documentName === "string" ? job.documentName : "",
          when: job.createdAt,
          details: [
            humanJobStatus(job.status).replace(/^[a-z]/, (s) =>
              s.toUpperCase(),
            ),
          ],
          annotation:
            job.detailAccess === "different_connection"
              ? t.otherConnection
              : "",
          label:
            jobLabel(job) +
            (typeof job.documentName === "string" && job.documentName.trim()
              ? " " + job.documentName
              : " " + documentHelp.untitled + " " + job.id) +
            (job.detailAccess === "different_connection"
              ? " " + t.otherConnection
              : ""),
        })),
        next: nextCursor,
      };
    }
    case "source list": {
      const { items, nextCursor } = result as Reply<"listSources">;
      return {
        rows: items.map((item) => ({
          id: item.id,
          label: sourceLabel(item),
          name: typeof item.matchedPath === "string" ? item.matchedPath : "",
          when: item.createdAt,
          details: [String(item.size) + " B"],
          annotation: item.availability === "ready" ? "" : t.unavailable,
          ready: item.availability === "ready",
        })),
        next: nextCursor,
      };
    }
    default: {
      const { search } = result as {
        search: {
          matches: string[];
          nextCursor: string | null;
          state?: "not_checked";
        };
      };
      return {
        ...(search.state === "not_checked" && { heading: [t.unchecked] }),
        rows: search.matches.map((label) => ({ id: "", label })),
        next: search.nextCursor,
      };
    }
  }
}

export function sourceLines(value: unknown) {
  const source = value as Reply<"getSource">;
  return [
    sourceLabel(source),
    source.id,
    ...(source.expiresAt ? [t.expires + " " + date(source.expiresAt)] : []),
    ...(source.retention
      ? [retentionLabel(source.retention, terminalDisplayLocale(process.env))]
      : []),
    `${t.files} × ${source.paths.length}`,
    ...source.paths,
  ];
}

export function jobLines(job: Job) {
  return [
    jobLabel(job),
    job.id,
    job.entrypoint,
    job.engine,
    job.outputs?.join(" + "),
    job.sourceId,
    job.retentionExpiresAt && t.expires + " " + date(job.retentionExpiresAt),
    retentionLabel(job.retention, terminalDisplayLocale(process.env)),
    job.errorCode,
    job.errorMessage && humanDiagnostic(job.errorMessage),
  ].filter((line): line is string => !!line);
}

function fontLine(font: FontEvidence[keyof FontEvidence]["items"][number]) {
  return [
    font.name,
    ...("id" in font
      ? [font.version || t.notRecorded, font.id]
      : [
          font.embedded ? t.fontEmbedded : t.fontExternal,
          ...(font.subset ? [t.fontSubset] : font.embedded ? [t.fontFull] : []),
        ]),
  ].join(" ");
}
function fontLines(title: string, list: FontEvidence[keyof FontEvidence]) {
  return [
    title,
    ...(list.status === "recorded" && !list.items.length ? ["0"] : []),
    ...(list.status === "partial"
      ? [t.recordTruncated]
      : list.status === "not_recorded"
        ? [t.notRecorded]
        : []),
    ...list.items.map(fontLine),
  ];
}
function changeLines(
  title: string,
  diff: FontDiff[keyof FontDiff],
  before: string,
  after: string,
  unchanged: string,
) {
  const lines: string[] = [];
  for (const [status, id] of [
    [diff.before, before],
    [diff.after, after],
  ] as const)
    if (status !== "recorded")
      lines.push(
        id + " " + (status === "partial" ? t.recordTruncated : t.notRecorded),
      );
  for (const font of diff.added) lines.push(t.fontAdded + " " + fontLine(font));
  for (const font of diff.removed)
    lines.push(t.fontRemoved + " " + fontLine(font));
  for (const row of diff.changed)
    lines.push(
      t.fontChanged + " " + fontLine(row.before) + " → " + fontLine(row.after),
    );
  return [title, ...(lines.length ? lines : [unchanged])];
}
export function structureCheckLines(value: unknown) {
  const quality = (
    value as {
      production?: {
        qualityReport?: {
          inspectorVersion: number;
          structure?: { status: string; reasons: string[]; truncated: boolean };
        } | null;
      };
    } | null
  )?.production?.qualityReport;
  const check = quality?.structure;
  if (!check) return [];
  if (check.status === "passed") return [t.pdfStructureCheck, t.pdfCheckPassed];
  return [
    t.pdfStructureCheck,
    ...(check.status === "not_checked"
      ? [t.pdfCheckUnavailable]
      : [
          check.status === "failed" ? t.pdfCheckFailed : t.pdfCheckReview,
          check.status === "failed" ? t.pdfStructureNotice : t.pdfReviewNotice,
        ]),
    ...(check.status === "failed" && quality.inspectorVersion < 8
      ? [t.pdfCheckLegacy]
      : []),
    ...check.reasons.map((line) => JSON.stringify(line)),
    ...(check.truncated ? [t.recordTruncated] : []),
  ];
}

export function receiptLines(receipt?: RenderFontReceipt): string[] {
  if (!receipt || receipt.status === "unavailable")
    return [resultLine(t.pinnedFonts, t.pinsUnknown)];
  const { status, items } = receipt;
  return [
    t.pinnedFonts,
    ...(status === "not_recorded"
      ? [t.notRecorded]
      : items.length
        ? items.map(({ id, version }) => version + " " + id)
        : [t.noExtraFonts]),
    t.pinNotice,
  ];
}

export function pinnedFontLines(value: unknown, jobId: string) {
  const item = value as {
    jobId?: unknown;
    fontEvidence?: unknown;
    page?: unknown;
  } | null;
  const unverified = [t.pinnedFonts, t.pinsUnknown];
  if (!jobId || item?.jobId !== jobId) return unverified;
  const evidence = fontEvidenceSchema.shape.pinned.safeParse(
    (item.fontEvidence as Partial<FontEvidence> | undefined)?.pinned,
  );
  if (!evidence.success) return unverified;
  const { status, items } = evidence.data;
  // Each manifest list uses the same page window. A later page can be empty
  // even when the first one contained registrations.
  if (item.page !== undefined) {
    const page = manifestPageSchema.safeParse(item.page);
    if (
      !page.success ||
      page.data.offset !== 0 ||
      items.length > page.data.limit ||
      (page.data.nextOffset !== null &&
        items.length === page.data.limit &&
        items.length < 16)
    )
      return unverified;
  }
  if (status === "not_recorded" && !items.length)
    return [t.pinnedFonts, t.notRecorded];
  if (
    status !== "recorded" ||
    items.some(({ id, name }) => !id.trim() || !name.trim()) ||
    new Set(items.map(({ id }) => id)).size !== items.length
  )
    return unverified;
  return [
    t.pinnedFonts,
    ...(items.length ? items.map(fontLine) : [t.noExtraFonts]),
  ];
}

export function manifestLines(value: unknown, expectedJobId?: string) {
  const item = value as {
    jobId: string;
    status: Job["status"];
    engine: string;
    entrypoint: string;
    outputs: string[];
    inputSha256: string;
    pdfSha256: string | null;
    runtimeDigest: string | null;
    sourceId: string | null;
    projectRevisionId: string | null;
    fontEvidence?: FontEvidence;
    settingsFingerprint?: string;
  };
  return [
    item.jobId,
    humanJobStatus(item.status),
    item.entrypoint,
    item.engine,
    item.outputs.join(" + "),
    item.projectRevisionId,
    item.sourceId,
    resultLine(t.source + " SHA-256", item.inputSha256),
    resultLine("PDF SHA-256", item.pdfSha256 ?? t.unavailable),
    ...structureCheckLines(value),
    item.runtimeDigest && resultLine(t.renderer, item.runtimeDigest),
    ...(item.fontEvidence?.pdf
      ? fontLines(t.fonts + " PDF", item.fontEvidence.pdf)
      : []),
    ...pinnedFontLines(item, expectedJobId ?? item.jobId),
    item.settingsFingerprint &&
      resultLine(t.settingsFingerprint, item.settingsFingerprint),
  ].filter((line): line is string => !!line);
}
export function comparisonLines(value: unknown) {
  const item = value as {
    before: { jobId: string; pdfSha256: string };
    after: { jobId: string; pdfSha256: string };
    samePdfBytes: boolean;
    visual: string;
    extractedText: string;
    fontDiff?: FontDiff;
    fontInventory: string;
    sourceComparison: string;
    visualCoverage: { comparedPages: number; changedPreviewPages: number[] };
  };
  const observation = (result: string) =>
    result === "same_observation"
      ? t.same
      : result === "changed_observation"
        ? t.different
        : t.unchecked;
  const coverage = item.visualCoverage;
  return [
    item.before.jobId,
    item.before.pdfSha256,
    item.after.jobId,
    item.after.pdfSha256,
    resultLine("PDF", item.samePdfBytes ? t.same : t.different),
    resultLine(t.text, observation(item.extractedText)),
    resultLine(t.pdfFontInfo, observation(item.fontInventory)),
    ...(item.fontDiff
      ? [
          ...changeLines(
            t.fonts + " PDF",
            item.fontDiff.pdf,
            item.before.jobId,
            item.after.jobId,
            t.pdfFontDetailsSame,
          ),
          ...changeLines(
            t.pinnedFonts,
            item.fontDiff.pinned,
            item.before.jobId,
            item.after.jobId,
            t.same,
          ),
        ]
      : []),
    resultLine(t.source, observation(item.sourceComparison)),
    resultLine(t.preview, observation(item.visual)),
    resultLine(t.comparedPages, coverage.comparedPages),
    ...(coverage.changedPreviewPages.length
      ? [
          resultLine(
            t.changedPreviewPages,
            coverage.changedPreviewPages.join(", "),
          ),
        ]
      : []),
  ];
}

export function finalLines(value: unknown) {
  const { finalVersion: current, selectionRevision } =
    value as Reply<"projectFinalVersion">;
  return [
    t.final,
    ...(current
      ? [date(current.markedAt), current.revisionId, current.jobId]
      : [t.empty]),
    ...(selectionRevision ? [selectionRevision] : []),
  ];
}

export function versionLine(version: number) {
  return `${t.version} ${version}`;
}

export type DraftResult = {
  draft: {
    version: number;
    entrypoint: string;
    engine: string;
    files: { path: string }[];
  } | null;
};

export function draftLines({ draft }: DraftResult) {
  if (!draft)
    return [
      resultLine(humanText("sharedDraft"), t.empty),
      t.open + " → draft open",
    ];
  return [
    versionLine(draft.version),
    draft.entrypoint,
    draft.engine,
    `${t.files} × ${draft.files.length}`,
    ...draft.files.map((file) => file.path),
  ];
}

export type Conditions = {
  version: number;
  entries: { kind: string; text: string; basis: string }[];
};

export function conditionLines(conditions: Conditions | null) {
  return conditions === null
    ? [versionLine(0), t.empty]
    : [
        versionLine(conditions.version),
        ...conditions.entries.map(({ kind, text, basis }) =>
          resultLine(`${kind} (${basis})`, text),
        ),
      ];
}

export function storageLines(value: unknown) {
  const { project, user, measuredAt, activeJobs } = value as {
    activeJobs?: { used: number; limit: number };
    measuredAt: string;
    project: {
      sourceBytes: number;
      outputBytes: number;
      reservedOutputBytes: number;
      sourceAttribution?: {
        sourceId: string;
        archiveBytes: number;
        revisions: { revisionId: string; projectId: string }[];
        draftProjectIds: string[];
        jobs?: { jobId: string }[];
      }[];
      sourceAttributionTruncated?: boolean;
    };
    user: {
      quotaBytes: number;
      quotaUsedBytes?: number;
      totalBytes: number;
      draftCacheBytes: number;
    };
  };
  const lines = [
    date(measuredAt),
    resultLine(t.project, `${t.source} ${project.sourceBytes} B`),
    resultLine(t.all, `${project.outputBytes} B`),
    resultLine(t.reserved, `${project.reservedOutputBytes} B`),
    resultLine(
      t.account,
      `${user.quotaUsedBytes ?? user.totalBytes} / ${user.quotaBytes} B`,
    ),
    ...(activeJobs
      ? [resultLine(t.jobs, `${activeJobs.used} / ${activeJobs.limit}`)]
      : []),
    resultLine(humanText("sharedDraft"), `${user.draftCacheBytes} B`),
  ];
  for (const source of project.sourceAttribution ?? []) {
    lines.push(source.sourceId, `${source.archiveBytes} B`);
    for (const r of source.revisions) lines.push(r.projectId, r.revisionId);
    for (const id of source.draftProjectIds)
      lines.push(humanText("sharedDraft"), id);
    for (const job of source.jobs ?? []) lines.push(job.jobId);
  }
  if (project.sourceAttributionTruncated) lines.push("…");
  return lines;
}

const reasons: Record<string, string> = {
  latest: t.latest,
  adopted: t.adopted,
  protected: t.protected,
  reviewed: t.reviewed,
  linked_job: t.linked,
  draft_origin: t.origin,
};

export function planLines(plan: Plan, selected: Entry[]) {
  const blocked = plan.entries.some((entry) => entry.reasons.length > 0);
  const lines = [t.cleanup];
  for (const entry of plan.entries) {
    const label = selected.find((row) => row.id === entry.revisionId)?.label;
    const why = entry.reasons.map((key) =>
      Object.hasOwn(reasons, key) ? reasons[key] : key,
    );
    const action = why.length ? t.keep : blocked ? t.eligible : t.remove;
    lines.push(why.length ? resultLine(action, why.join(", ")) : action);
    if (label && label !== entry.revisionId) lines.push(label);
    lines.push(entry.revisionId);
  }
  if (blocked) lines.push(t.blocked);
  else
    lines.push(
      resultLine(t.estimate, `${plan.estimatedSourceBytes} B`),
      resultLine(t.shared, `${plan.sharedSourceBytes} B`),
    );
  lines.push("planHash", plan.planHash);
  return { lines, blocked };
}

export type Cleanup = {
  removed: string[];
  estimatedSourceBytes: number;
  retainedSources?: { sourceId: string; reasons: string[] }[];
};

export function cleanupLines(cleanup: Cleanup | null) {
  if (!cleanup) return [resultLine(t.result, t.empty)];
  const lines = [
    t.removed,
    ...cleanup.removed,
    resultLine(t.estimate, `${cleanup.estimatedSourceBytes} B`),
  ];
  for (const source of cleanup.retainedSources ?? [])
    lines.push(t.keep, source.sourceId, source.reasons.join(", "));
  return lines;
}
