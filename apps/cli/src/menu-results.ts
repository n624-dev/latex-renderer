import type { RendererClient } from "@latex-renderer/api-client";
import type {
  getJob,
  planProjectRevisionCleanup,
} from "@latex-renderer/client-core";
import { humanDiagnostic, humanJobStatus, humanText } from "./messages.js";
import { menuText as t } from "./menu-messages.js";

type Reply<K extends keyof RendererClient> = Awaited<
  ReturnType<RendererClient[K]>
>;
export type Job = Awaited<ReturnType<typeof getJob>>;
export type Plan = Awaited<ReturnType<typeof planProjectRevisionCleanup>>;
export type Entry = { id: string; label: string };
export type Page = { rows: Entry[]; next: string | null; heading?: string[] };

function date(value: string) {
  return value.slice(0, 16).replace("T", " ");
}

function projectLabel(project: Reply<"listProjects">["items"][number]) {
  return date(project.updatedAt) + " " + project.displayName;
}

function sourceLabel(source: Reply<"listSources">["items"][number]) {
  const status = source.availability === "ready" ? "" : " · " + t.unavailable;
  return `${date(source.createdAt)} · ${source.size} B${status}`;
}

export function jobLabel(job: Pick<Job, "status" | "createdAt">) {
  return humanJobStatus(job.status) + " · " + date(job.createdAt);
}

export function pageOf(command: string, result: unknown): Page {
  switch (command) {
    case "projects list": {
      const { items, nextCursor } = result as Reply<"listProjects">;
      return {
        rows: items.map((item) => ({ id: item.id, label: projectLabel(item) })),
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
          label:
            jobLabel(job) +
            (typeof job.documentName === "string"
              ? " · " + job.documentName
              : "") +
            (job.detailAccess === "different_connection"
              ? " · " + t.otherConnection
              : ""),
        })),
        next: nextCursor,
      };
    }
    case "source list": {
      const { items, nextCursor } = result as Reply<"listSources">;
      return {
        rows: items.map((item) => ({ id: item.id, label: sourceLabel(item) })),
        next: nextCursor,
      };
    }
    default: {
      const { search } = result as {
        search: { matches: string[]; nextCursor: string | null };
      };
      return {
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
    job.errorCode,
    job.errorMessage && humanDiagnostic(job.errorMessage),
  ].filter((line): line is string => !!line);
}

export function manifestLines(value: unknown) {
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
    "Source SHA-256 · " + item.inputSha256,
    "PDF SHA-256 · " + (item.pdfSha256 ?? t.unavailable),
    item.runtimeDigest && t.renderer + " · " + item.runtimeDigest,
    item.settingsFingerprint &&
      "settingsFingerprint · " + item.settingsFingerprint,
  ].filter((line): line is string => !!line);
}
export function comparisonLines(value: unknown) {
  const item = value as {
    before: { jobId: string; pdfSha256: string };
    after: { jobId: string; pdfSha256: string };
    samePdfBytes: boolean;
    visual: string;
    extractedText: string;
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
    "PDF · " + (item.samePdfBytes ? t.same : t.different),
    t.text + " · " + observation(item.extractedText),
    t.fonts + " · " + observation(item.fontInventory),
    "Source · " + observation(item.sourceComparison),
    t.preview +
      " · " +
      observation(item.visual) +
      " · " +
      t.pages +
      " × " +
      String(coverage.comparedPages),
    ...(coverage.changedPreviewPages.length
      ? [t.different + " · " + coverage.changedPreviewPages.join(", ")]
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
      humanText("sharedDraft") + " · " + t.empty,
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
        ...conditions.entries.map(
          ({ kind, text, basis }) => kind + " (" + basis + ") · " + text,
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
    `${t.project} · ${t.source} ${project.sourceBytes} B`,
    `${t.all} · ${project.outputBytes} B`,
    `${t.reserved} · ${project.reservedOutputBytes} B`,
    `${t.account} · ${user.quotaUsedBytes ?? user.totalBytes} / ${user.quotaBytes} B`,
    ...(activeJobs
      ? [`${t.jobs} · ${activeJobs.used} / ${activeJobs.limit}`]
      : []),
    `${humanText("sharedDraft")} · ${user.draftCacheBytes} B`,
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
    lines.push([action, ...why].join(" · "));
    if (label && label !== entry.revisionId) lines.push(label);
    lines.push(entry.revisionId);
  }
  if (blocked) lines.push(t.blocked);
  else
    lines.push(
      `${t.estimate} · ${plan.estimatedSourceBytes} B`,
      `${t.shared} · ${plan.sharedSourceBytes} B`,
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
  if (!cleanup) return [t.result + " · " + t.empty];
  const lines = [
    t.removed,
    ...cleanup.removed,
    `${t.estimate} · ${cleanup.estimatedSourceBytes} B`,
  ];
  for (const source of cleanup.retainedSources ?? [])
    lines.push(t.keep, source.sourceId, source.reasons.join(" · "));
  return lines;
}
