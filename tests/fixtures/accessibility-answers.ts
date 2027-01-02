import { createHash } from "node:crypto";
import {
  fontUpdateFixture,
  initialFontPolicy,
} from "../helpers/font-update-view.js";
import { fontPage, familyFixture } from "./fonts.js";

const hex = (letter: string) => letter.repeat(32);
export const projectId = `project_${hex("a")}`;
export const jobId = `job_${hex("b")}`;
export const sourceId = `source_${hex("c")}`;
const accountId = `sa_${hex("d")}`;
const userId = `user_${hex("e")}`;
const date = "2026-01-02T03:04:05.000Z";
const newestBackup = "latex-renderer-2026-01-02T03-04-05.000Z.tar.age";
const checkedBackup = "latex-renderer-2026-01-01T03-04-05.000Z.tar.age";
const expiringBackup = "latex-renderer-2025-11-01T03-04-05.000Z.tar.age";
const lastCheck = {
  archive: checkedBackup,
  verifiedAt: "2026-01-01T03:05:00.000Z",
};
const later = "2099-01-02T03:04:05.000Z";
const list = (...items: unknown[]) => ({
  items,
  total: items.length,
  hasMore: true,
  nextCursor: "next",
});

const usage = {
  quotaBytes: 8192,
  quotaUsedBytes: 4096,
  outputReservationBytes: 1024,
  sourceBytes: 2048,
  outputBytes: 1024,
  reservedOutputBytes: 1024,
  reservationCount: 1,
};

/** API answers for the user pages. Paths are relative to `/app/api/v1`. */
const appApi: Record<string, unknown> = {
  "/me": { isAdmin: true },
  "/fonts": fontPage,
  "/fonts/families": familyFixture(),
  "/storage-usage": {
    ...usage,
    items: [
      {
        id: projectId,
        displayName: "Report",
        revisionCount: 1,
        sourceBytes: 2048,
      },
    ],
    nextCursor: null,
    unassigned: { count: 1, bytes: 1024 },
    inputs: {
      items: [
        {
          id: sourceId,
          size: 1024,
          availability: "ready",
          createdAt: date,
          expiresAt: later,
        },
      ],
      nextCursor: null,
    },
  },
  [`/projects/${projectId}/storage-usage`]: {
    user: usage,
    project: { ...usage, jobMetadataBytes: 0, previewReservationBytes: 0 },
    measuredAt: date,
  },
  "/jobs": list(
    {
      id: jobId,
      sourceId,
      engine: "lualatex",
      retentionExpiresAt: later,
      results: {
        pdf: true,
        svg: ["svg/objects/math-000001.svg"],
        bundleEligible: true,
      },
      documentName: "main.tex",
      entrypoint: "main.tex",
      outputBytes: 1024,
      projectId,
      projectName: "Report",
      status: "succeeded",
      createdAt: date,
    },
    {
      id: `job_${hex("1")}`,
      sourceId,
      engine: "xelatex",
      retentionExpiresAt: later,
      results: null,
      documentName: "slides.tex",
      entrypoint: "slides.tex",
      outputBytes: 512,
      projectId: null,
      projectName: null,
      status: "failed",
      createdAt: date,
    },
  ),
  "/projects": list({
    id: projectId,
    displayName: "Report",
    revisionCount: 2,
    updatedAt: date,
  }),
  [`/projects/${projectId}`]: {
    displayName: "Report",
    updatedAt: date,
    revisionCount: 2,
    reservationCount: 1,
    cleanupEntries: [
      {
        revisionId: `revision_${hex("2")}`,
        sourceId,
        sourceBytes: 2048,
        reasons: [],
      },
    ],
    revisions: [
      {
        id: `revision_${hex("2")}`,
        revisionNumber: 1,
        displayName: "First",
        originalFilename: "report.zip",
        entrypoint: "main.tex",
        createdAt: date,
        jobs: [
          { id: jobId, status: "succeeded", createdAt: date, outputs: ["pdf"] },
        ],
        jobCount: 2,
        jobsHasMore: true,
        jobsNextCursor: "next",
      },
    ],
    revisionsHasMore: true,
    revisionsNextCursor: "next",
  },
  [`/projects/${projectId}/final-version`]: {
    projectId,
    selectionRevision: null,
    finalVersion: null,
  },
  [`/projects/${projectId}/output-retention`]: {
    projectId,
    mode: "latest",
    immediate: false,
    plan: null,
    nextCursor: null,
    keptJobs: [
      {
        jobId,
        revisionId: `revision_${hex("2")}`,
        sourceId,
        reason: "latest",
        final: false,
        bytes: 2048,
        originalExpiresAt: later,
        keptAt: date,
      },
    ],
  },
  [`/jobs/${jobId}/manifest`]: {
    jobId,
    entrypoint: "report.tex",
    engine: "lualatex",
    outputs: ["pdf"],
    production: { projectId, rendererVersion: "1.12" },
    recordedTiming: { createdAt: date },
    pdfSha256: hex("7") + hex("7"),
    page: { offset: 0, nextOffset: null },
    artifacts: [],
    inputFiles: {
      files: [{ path: "report.tex", sha256: hex("8") + hex("8") }],
    },
    workerObservations: [],
  },
  [`/jobs/${jobId}`]: {
    id: jobId,
    status: "failed",
    entrypoint: "main.tex",
    sourceId,
    canRetry: true,
  },
  [`/jobs/${jobId}/access-ticket`]: {
    jobId,
    jobTicket: "x".repeat(16),
    expiresAt: later,
  },
  [`/sources/${sourceId}`]: {
    availability: "ready",
    expiresAt: later,
    paths: ["main.tex", "figure.png"],
  },
  "/environment": {
    texliveVersion: "2026",
    engines: ["lualatex"],
    engineOutputs: [
      { engine: "lualatex", pdf: true, svg: false, placement: false },
    ],
    shellEscape: false,
    networkAccess: false,
  },
};

const artifact = (type: string, name: string, content: string) => ({
  type,
  relative_path: name,
  open_url: `/admin/api/v1/jobs/${jobId}/artifacts/${name}`,
  download_url: `/admin/api/v1/jobs/${jobId}/artifacts/${name}`,
  content_type: "text/plain",
  size: Buffer.byteLength(content),
  sha256: createHash("sha256").update(content).digest("hex"),
});
const log = `${"A long line of the compile log. ".repeat(20)}\n`.repeat(60);
const compileErrors = {
  errors: [
    { file: "main.tex", line: 2, message: "Undefined control sequence" },
  ],
};
const errors = JSON.stringify(compileErrors);
const job = {
  id: jobId,
  status: "failed",
  artifacts: [
    artifact("log", "compile.log", log),
    artifact("errors", "errors.json", errors),
  ],
  previews: [],
  retries: [],
  artifacts_available: true,
  source_id: sourceId,
  entrypoint: "main.tex",
  engine: "lualatex",
  source_size: 100,
  created_at: date,
  retention_expires_at: later,
  error_code: "LATEX_COMPILE_FAILED",
  error_message: "Compilation failed",
};
const user = {
  id: userId,
  display_name: "Owner",
  email: null,
  role: "owner",
  status: "active",
  identities: [],
  credential: { login_name: "owner" },
};
const setting = (key: string, unit: string, value: number) => ({
  key,
  value,
  source: "database",
  fallback: value,
  minimum: 1,
  maximum: 1000,
  unit,
  environment: null,
});
const steps = ["check", "download", "verify", "build"].map((id, index) => ({
  id,
  status: ["succeeded", "succeeded", "failed", "not-run"][index],
  startedAt: date,
  finishedAt: date,
}));
const operation = {
  id: "operation",
  type: "apply",
  status: "failed",
  startedAt: date,
  finishedAt: date,
  error: "Verification failed",
  log: "Verifying",
  progress: { steps, fromVersion: "1.8.0", toVersion: "1.9.0" },
};

/** API answers for the administration, relative to `/admin/api/v1`. */
const adminApi: Record<string, unknown> = {
  "/me": { userId, displayName: "Owner", role: "owner" },
  "/notifications": list({
    id: "31a23141-e950-4505-8f23-e31e35fc432c",
    cause: "storage_low",
    severity: "warning",
    openedAt: date,
    closedAt: null,
    seenAt: null,
  }),
  "/users": list(user),
  "/service-accounts": list({
    id: accountId,
    name: "Integration",
    owner_user_id: userId,
    client_type: "generic",
    status: "active",
  }),
  "/api-keys": list(
    {
      id: "key-active",
      name: "Active",
      prefix: "lrk_active",
      service_account_id: accountId,
      last_used_at: null,
      revoked_at: null,
    },
    {
      id: "key-revoked",
      name: "Revoked",
      prefix: "lrk_revoked",
      service_account_id: accountId,
      last_used_at: null,
      revoked_at: date,
    },
  ),
  "/jobs": list(job, { ...job, id: `job_${hex("3")}`, status: "running" }),
  [`/jobs/${jobId}`]: job,
  [`/jobs/${jobId}/artifacts/compile.log`]: log,
  [`/jobs/${jobId}/artifacts/errors.json`]: errors,
  "/jobs/render-targets": {
    items: [
      {
        apiKeyId: "key-active",
        apiKeyName: "Active",
        serviceAccountId: accountId,
        serviceAccountName: "Integration",
        userId,
        userLabel: "Owner",
      },
    ],
  },
  "/sources": list({
    id: sourceId,
    status: "ready",
    size: 100,
    entrypoints: ["main.tex"],
    jobCount: 1,
  }),
  [`/sources/${sourceId}`]: {
    id: sourceId,
    status: "ready",
    size: 100,
    sha256: "f".repeat(64),
    paths: ["main.tex"],
    entrypoints: ["main.tex"],
    owner_user_id: userId,
    expires_at: later,
    jobs: [job],
    deletable: false,
  },
  "/tex-environment/state": {
    desired: { selector: { mode: "latest", value: null }, languages: ["ja"] },
    current: { snapshotDate: "2026-11-01", languages: ["ja"], appliedAt: date },
    previous: { snapshotDate: "2026-10-01" },
    lastApplyError: "Verification failed",
    lastOperationId: operation.id,
  },
  "/tex-environment/images": { repository: "texlive", daily: ["2026-11-01"] },
  "/tex-environment/languages": {
    items: [
      { id: "ja", description: "Japanese", recommended: true },
      { id: "fr", description: "French" },
    ],
  },
  "/tex-environment/operations": { items: [operation] },
  "/tex-environment/operations/operation": operation,
  "/updates/state": {
    installed: { version: "1.8.0" },
    available: { version: "1.9.0" },
    policy: { channel: "stable", mode: "notify" },
    previousReleaseId: "previous",
    previousRollbackCompatible: true,
    activeOperationId: null,
    lastOperationId: operation.id,
  },
  "/updates/operations/operation": operation,
  "/system/status": {
    maintenance: "normal",
    worker: "running",
    writeEnabled: true,
    rendering: { state: "running" },
    httpServices: {
      managed: true,
      services: [
        ["web", "running"],
        ["api", "idle"],
        ["remote-mcp", "unavailable"],
      ].map(([name, state]) => ({
        service: `latex-renderer-${name}.service`,
        state,
        operational: state !== "unavailable",
      })),
    },
  },
  "/system/config": {
    items: [],
    effective: [
      setting("max_queue_length", "jobs", 32),
      setting("max_user_storage_bytes", "bytes", 1000),
      setting("source_retention_hours", "hours", 168),
    ],
  },
  "/system/font-fetch-policy": initialFontPolicy,
  "/system/font-updates": { ...fontUpdateFixture(), fontsourcePaused: false },
  "/system/ticket-keys": { activeKid: "first", verificationKids: ["second"] },
  "/backups/status": {
    backup: { active: "inactive", result: "success" },
    verification: { active: "inactive", result: "success" },
    automaticVerification: "waiting",
    latestVerification: lastCheck,
  },
  "/backups/retention": {
    policy: { maxAgeDays: 30, maxGenerations: 30, maxTotalBytes: 60000 },
    plan: {
      configured: true,
      keep: [newestBackup, checkedBackup],
      delete: [expiringBackup],
      protected: [newestBackup, checkedBackup],
      keptBytes: 4000,
      deletedBytes: 1000,
      warnings: [],
    },
    lastRun: { at: date, status: "succeeded", deleted: [], warnings: [] },
    archives: [
      { name: newestBackup, bytes: 2000 },
      { name: checkedBackup, bytes: 2000 },
      { name: expiringBackup, bytes: 1000 },
    ],
    freeBytes: 1000000,
    latestBackup: { archive: newestBackup, modifiedAt: date },
    latestVerification: lastCheck,
    schedule: "every-12-hours",
    candidates: { maxAgeDays: 15, maxGenerations: 30, maxTotalBytes: 120000 },
    proposedPlan: null,
    previewToken: null,
    confirmationRequired: false,
  },
  "/audit-logs": {
    items: [
      {
        id: "log",
        created_at: date,
        actor_type: "user",
        action: "job.retry",
        target_type: "job",
        target_id: jobId,
        result: "success",
      },
    ],
    total: 1,
    page: 1,
    pageSize: 50,
    totalPages: 1,
  },
};

/** Answers for a Project whose result is kept as the final version. */
export const selectedFinalVersion = {
  [`/app/api/v1/projects/${projectId}/final-version`]: {
    projectId,
    selectionRevision: `final_${hex("5")}`,
    finalVersion: {
      revisionId: `revision_${hex("2")}`,
      jobId,
      sourceId,
      markedAt: date,
      artifacts: [
        {
          relativePath: "result.pdf",
          type: "pdf",
          size: 100,
          sha256: "f".repeat(64),
          generation: 1,
        },
      ],
    },
  },
};

export const editorJob = {
  jobId: `job_${hex("4")}`,
  version: 1,
  status: "succeeded",
};
/** Has every kind of text which the editor highlights. */
const document = String.raw`\documentclass[12pt]{article}
\usepackage{amsmath} % packages
\begin{document}
Text 42 \% and $x^2 + 1.5 \alpha$.
\end{document}
}
`;
/** Answers which show a failed compilation in the editor. */
export const failedPreview = {
  [`/app/api/v1/projects/${projectId}/draft/preview`]: {
    latest: { ...editorJob, status: "failed" },
    successful: null,
  },
  [`/app/api/v1/jobs/${editorJob.jobId}/artifacts/errors.json`]: compileErrors,
};

const rendererApi = {
  [`/api/v1/jobs/${jobId}`]: {
    id: jobId,
    status: "failed",
    errorCode: "LATEX_COMPILE_FAILED",
    errorMessage: "Compilation failed",
    retentionExpiresAt: later,
    artifacts: [],
    previews: [],
  },
};

/** Every answer by its path. A string is sent as it is, anything else as JSON. */
const signInRequest = {
  id: "request_fixture",
  email: "person@example.test",
  displayName: "New applicant",
  provider: "oidc",
  emailConflict: true,
  requestedAt: "2026-12-26T12:00:00.000Z",
};
export const requestAnswers = {
  "/admin/api/v1/me": {
    userId,
    displayName: "Owner",
    role: "owner",
    requestCount: 1,
  },
  "/admin/api/v1/users/requests": {
    count: 1,
    items: [signInRequest],
  },
  "/admin/api/v1/users/requests/request_fixture": {
    ...signInRequest,
    issuer: "https://id.example.test",
    subject: "P2",
  },
  "/auth/request": { state: "available" },
};
export const answers: Record<string, unknown> = {
  "/auth/config": {
    backend: "native",
    methods: [{ id: "password" }, { id: "oidc", displayName: "Example" }],
  },
  ...Object.fromEntries(
    Object.entries(appApi).map(([path, body]) => ["/app/api/v1" + path, body]),
  ),
  ...Object.fromEntries(
    Object.entries(adminApi).map(([path, body]) => [
      "/admin/api/v1" + path,
      body,
    ]),
  ),
  [`/app/api/v1/projects/${projectId}/draft/file`]: {
    text: document,
    version: 1,
  },
  ...rendererApi,
};
