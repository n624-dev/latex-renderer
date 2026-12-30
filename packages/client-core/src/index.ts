import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import {
  lstat,
  mkdtemp,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { Readable, type Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { isDraftReplyQuotaErrorCode } from "@latex-renderer/shared/draft-reply-quota";
import type {
  JobResponse,
  PreviewResolution,
  PreviewResolutionInput,
  PreviewVariant,
  SourceRenderResponse,
  RenderFontReceipt,
  SourceTicketResponse,
  RenderOutput,
  RenderEngine,
} from "@latex-renderer/contracts";
import {
  maxLocalPreviewDownloadPages,
  normalizePreviewResolution,
  previewLimitViolation,
  plannedPreviewSize,
  previewRelativePath,
  previewResolutionModes,
  renderIdempotencyKeyPattern,
  renderRecoverySchema,
  publicRenderMessage,
  splitWarnings,
  structuredErrorsSchema,
  storageQuotaDiagnosticSchema,
  type RenderRecovery,
  type StructuredErrors,
} from "@latex-renderer/contracts";
import {
  abortable,
  waitForJobStatus,
  AppError,
  DEFAULT_RESOURCE_LIMITS,
  connectionFailureCode,
  isConnectionFailure,
  type ResourceLimits,
} from "@latex-renderer/shared";
import {
  sourceZipChunks,
  type SourceZipFile,
} from "@latex-renderer/shared/source-zip-node";
import {
  listValidatedSourceFiles,
  validateEntrypointPath,
  validateSourceFilePath,
} from "@latex-renderer/zip-validation";
import ignore, { type Ignore } from "ignore";
import { shouldExcludeProjectPath } from "./project-files.js";
import { reviewArchive, type ReviewFiles } from "./preflight.js";
import type { SourceZipOrigin } from "@latex-renderer/shared/source-preflight";
export type { PackageCheck } from "@latex-renderer/contracts/renderer-mcp-definitions";
export type { ReviewFiles, MissingReference } from "./preflight.js";
import { resolveLocalTexEngine } from "./tex-engine.js";
import { pollUntilTerminal, readStatusWithRetry, waitFor } from "./polling.js";
import {
  maximumClientOperationTimeoutMs,
  validateClientOperationTimeout,
  withClientOperationDeadline,
} from "./operation-deadline.js";
import {
  createJobTicketAccess,
  type JobTicketAccess,
} from "./job-ticket-access.js";
import { pruneGeneratedArtifacts } from "./artifact-cleanup.js";
import {
  preflightArtifactSet,
  publishArtifactSet,
} from "./artifact-transaction.js";
import {
  assertOutputDirectory,
  assertWritableDirectory,
  optionalOutputStat,
  ensureSecureDirectory,
  assertSafeOutputFile,
} from "./output-safety.js";
export { ensureSecureDirectory } from "./output-safety.js";
export {
  downloadDraftFile,
  draftChanges,
  readRequirements,
} from "./authoring.js";
export { planProjectRevisionCleanup } from "./project-storage.js";
export {
  saveJobSource,
  saveRevisionSource,
  saveSourceDownload,
} from "./source-download.js";
import { downloadDirectory } from "./source-download.js";
import { withSourceDownloadDestination } from "./source-download-destination.js";
export { withSourceDownloadDestination } from "./source-download-destination.js";

export { shouldExcludeProjectPath } from "./project-files.js";
export {
  describeHostResourceWait,
  hostResourceWaitEnglish,
  type HostResourceWaitMessage,
} from "@latex-renderer/contracts/host-resource-wait";
export { openLocalTarget } from "./open-local-target.js";
export {
  maximumClientOperationTimeoutMs,
  validateClientOperationTimeout,
  withClientOperationDeadline,
};

export {
  jobStatuses,
  type JobStatus,
  previewResolutionModes,
  renderEngineSchema,
  renderIdempotencyKeyPattern,
  type RenderEngine,
} from "@latex-renderer/contracts";

export interface ClientTransport {
  sourceLimits?(options?: {
    signal?: AbortSignal | undefined;
  }): Promise<ResourceLimits | undefined>;
  preparePreview?(
    jobId: string,
    page: number,
    ticket: string,
    options?: {
      signal?: AbortSignal | undefined;
      resolution?: PreviewResolution | undefined;
    },
  ): Promise<void>;
  retrySvgJob?(
    jobId: string,
    idempotencyKey: string,
    options?: { signal?: AbortSignal | undefined },
  ): Promise<SourceRenderResponse>;
  createSource(
    size: number,
    sha256: string,
    idempotencyKey: string,
    options?: { signal?: AbortSignal | undefined; forRender?: boolean },
  ): Promise<SourceTicketResponse>;
  uploadSource(
    ticket: SourceTicketResponse,
    zipPath: string,
    size: number,
    options?: { signal?: AbortSignal | undefined },
  ): Promise<void>;
  createSourceJob(
    sourceId: string,
    entrypoint: string | undefined,
    idempotencyKey: string,
    outputs?: readonly RenderOutput[],
    engine?: RenderEngine,
    options?: {
      signal?: AbortSignal | undefined;
      fontIds?: readonly string[] | undefined;
    },
  ): Promise<SourceRenderResponse>;
  job(
    jobId: string,
    jobTicket: string,
    options?: { signal?: AbortSignal | undefined },
  ): Promise<JobResponse>;
  renewJobTicket(
    jobId: string,
    options?: { signal?: AbortSignal | undefined },
  ): Promise<{ jobTicket: string; expiresAt: string }>;
  action(
    jobId: string,
    jobTicket: string,
    action: "cancel" | "delete",
  ): Promise<void>;
  artifactUrl(jobId: string, name: string): string;
  previewUrl(
    jobId: string,
    page: string,
    resolution?: PreviewResolution,
  ): string;
  download(
    url: string,
    ticket: string,
    destination: string,
    expected: { size: number; sha256: string },
    options?: { signal?: AbortSignal | undefined },
  ): Promise<void>;
}

export type ClientCoreEvent =
  | { type: "archive.created"; size: number; sha256: string; files: number }
  | { type: "source.ready"; sourceId: string; uploadRequired: boolean }
  | { type: "job.queued"; jobId: string }
  | {
      type: "job.status";
      jobId: string;
      status: JobResponse["status"];
      resourceWait?: string;
    }
  | { type: "artifact.downloaded"; name: string; path: string };

export interface ArtifactPaths {
  warningCounts?: { warnings: number; earlierWarningsOmitted: number };
  pdf?: string;
  errors?: string;
  log?: string;
  job: string;
  previews: string[];
  svg: string[];
  svgDiagnostics?: string[];
}

export interface RenderProjectResult {
  job: JobResponse;
  outputDirectory: string;
  source: UploadedSource;
  artifacts: ArtifactPaths;
}

export interface DownloadArtifactsResult {
  job: JobResponse;
  outputDirectory: string;
  artifacts: ArtifactPaths;
}

export interface ClientCoreOptions {
  signal?: AbortSignal | undefined;
  onEvent?: (event: ClientCoreEvent) => void;
  outputs?: readonly RenderOutput[];
  engine?: RenderEngine | undefined;
  fontIds?: readonly string[] | undefined;
  pdfOnly?: boolean;
  /** Explicitly generate these pages; default downloads only existing PNGs. */
  previewPages?: readonly number[];
  /** PNG size of `previewPages`. The default is 150 DPI. */
  previewResolution?: PreviewResolutionInput;
}

export interface UploadedSource {
  sourceId: string;
  uploadRequired: boolean;
  size: number;
  sha256: string;
  files: number;
}

interface RenderSubmissionOptions extends ClientCoreOptions {
  /** Reuse with the same render inputs after a lost Job submission reply. */
  idempotencyKey?: string | undefined;
  now?: (() => number) | undefined;
  /** Wait between status-read retries; defaults to a timer. */
  sleep?: ((milliseconds: number) => Promise<void>) | undefined;
}

async function reviewedSource(
  zip: string,
  entrypoint: string,
  source: { size: number; files: number; sha256: string },
  limits: ResourceLimits | undefined,
  options: RenderOptions,
  origin: SourceZipOrigin,
) {
  if (!options.reviewFiles) return source;
  assertArchiveSize(source.size, limits ?? DEFAULT_RESOURCE_LIMITS);
  const update = await reviewArchive(
    zip,
    entrypoint,
    limits,
    options.reviewFiles,
    options.signal,
    origin,
  );
  return update
    ? { ...update, sha256: await hashFile(zip, options.signal) }
    : source;
}

export interface RenderOptions extends RenderSubmissionOptions {
  reviewFiles?: ReviewFiles | undefined;
  entrypoint?: string;
  outputDirectory?: string;
  /** Fixed delay between status reads. By default the delay is 1 second, and
   * longer while the Job waits for host resources. */
  pollIntervalMs?: number;
  pollTimeoutMs?: number;
  /** Time left before the caller aborts `signal` at its own deadline. */
  remainingMs?: (() => number) | undefined;
  /** Adds files to a downloaded output set. The directory replaces the output
   * directory only when this and every other file succeed. */
  prepareOutput?: ((directory: string) => Promise<void>) | undefined;
  /** Source of the interval jitter; defaults to Math.random. */
  random?: (() => number) | undefined;
}

export async function renderProject(
  client: ClientTransport,
  projectPath: string,
  options: RenderOptions = {},
): Promise<RenderProjectResult> {
  const input = resolve(projectPath),
    entrypoint = validateEntrypointPath(options.entrypoint ?? "main.tex"),
    requestedOutput =
      options.outputDirectory === undefined
        ? undefined
        : resolve(options.outputDirectory);
  const limits = await sourceLimits(client, options.signal);
  const temporary = await mkdtemp(join(tmpdir(), "latex-render-"));
  try {
    const zipPath = join(temporary, "source.zip");
    const prepared = await prepareInputArchive(
      input,
      zipPath,
      entrypoint,
      requestedOutput,
      options.signal,
      limits,
    );
    prepared.source = await reviewedSource(
      zipPath,
      entrypoint,
      prepared.source,
      limits,
      options,
      prepared.origin,
    );
    options.onEvent?.({ type: "archive.created", ...prepared.source });
    const outputDirectory =
      requestedOutput ?? resolve(join(prepared.outputRoot, ".render"));
    await preflightArtifactSet(outputDirectory, options.signal);
    const source = await reserveAndUploadSource(
      client,
      zipPath,
      prepared.source,
      options,
      { forRender: options.idempotencyKey !== undefined },
    );
    const ticket = await startSourceJob(
      client,
      source.sourceId,
      entrypoint,
      options,
    );
    const completed = await completeAcceptedRender(
      client,
      ticket,
      outputDirectory,
      options,
    );
    return { ...completed, source };
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

async function readDiagnostics(path: string) {
  try {
    const report = structuredErrorsSchema.parse(
      JSON.parse(await readFile(path, "utf8")),
    );
    for (const error of report.errors)
      error.message = publicRenderMessage(error.message, report.exitCode) ?? "";
    const { current, earlier } = splitWarnings(report.warnings);
    return {
      ...report,
      warnings: current,
      earlierWarningsOmitted: earlier.length,
    };
  } catch {
    // Optional diagnostics must not change the outcome of the render.
    return undefined;
  }
}

/** Compile a project entrypoint and publish only the verified PDF. */
export async function compileProjectPdf(
  client: ClientTransport,
  input: string,
  options: Pick<
    RenderOptions,
    | "reviewFiles"
    | "pollIntervalMs"
    | "pollTimeoutMs"
    | "remainingMs"
    | "onEvent"
    | "fontIds"
    | "engine"
    | "signal"
  > & {
    projectRoot?: string;
    output?: string;
  } = {},
): Promise<{
  job: JobResponse;
  pdf?: string;
  diagnostics?: StructuredErrors & { earlierWarningsOmitted: number };
}> {
  const root = resolve(options.projectRoot ?? process.cwd());
  const entrypoint = validateEntrypointPath(
    relative(root, resolve(root, input)).split(sep).join("/"),
  );
  const destination = resolve(
    root,
    options.output ?? `${basename(entrypoint, extname(entrypoint))}.pdf`,
  );
  if (extname(destination).toLowerCase() !== ".pdf")
    throw new AppError(
      "INVALID_PDF_DESTINATION",
      "Output must be a .pdf file",
      400,
    );
  const directory = dirname(destination);
  const parentInfo = await optionalOutputStat(directory);
  if (parentInfo) {
    assertOutputDirectory(parentInfo);
    await assertWritableDirectory(directory);
  }
  await assertSafeOutputFile(destination);
  const limits = await sourceLimits(client, options.signal);
  const work = await mkdtemp(join(tmpdir(), "n624-latex-"));
  let jobId: string | undefined;
  let lastStatus: JobResponse["status"] | null = null;
  let publishingPdf = false;
  try {
    const zip = join(work, "source.zip");
    const initial = await createProjectArchive(
      root,
      zip,
      entrypoint,
      destination,
      options.signal,
      limits,
    );
    const archive = await reviewedSource(
      zip,
      entrypoint,
      initial,
      limits,
      options,
      "generated",
    );
    options.onEvent?.({ type: "archive.created", ...archive });
    const engine =
      options.engine ?? (await resolveLocalTexEngine(root, zip, entrypoint));
    const source = await reserveAndUploadSource(client, zip, archive, options);
    const ticket = await startSourceJob(client, source.sourceId, entrypoint, {
      engine,
      fontIds: options.fontIds,
      signal: options.signal,
    });
    jobId = ticket.jobId;
    options.onEvent?.({ type: "job.queued", jobId: ticket.jobId });
    const settled = await pollUntilTerminal(client, ticket, {
      ...options,
      onEvent: (event) => {
        if (event.type === "job.status") lastStatus = event.status;
        options.onEvent?.(event);
      },
    });
    const { job } = settled;
    const access = artifactTicketAccess(client, settled, options);
    let diagnostics: Awaited<ReturnType<typeof readDiagnostics>>;
    const artifact = job.artifacts.find(
      ({ relativePath }) => relativePath === "errors.json",
    );
    if (artifact !== undefined && artifact.size <= 1024 ** 2) {
      try {
        const path = join(work, "errors.json");
        await downloadVerified(
          client,
          client.artifactUrl(job.id, "errors.json"),
          access,
          path,
          artifact,
        );
        diagnostics = await readDiagnostics(path);
      } catch {
        options.signal?.throwIfAborted();
      }
    }
    if (job.status !== "succeeded")
      return { job, ...(diagnostics && { diagnostics }) };

    const pdf = job.artifacts.find(
      ({ relativePath }) => relativePath === "result.pdf",
    );
    if (pdf === undefined || pdf.size <= 0 || pdf.size > 1024 ** 3)
      throw new AppError(
        "INVALID_ARTIFACT_METADATA",
        "The renderer returned no valid PDF",
        502,
      );
    publishingPdf = true;
    await ensureSecureDirectory(directory);
    const parent = await realpath(directory);
    const { dev, ino } = await lstat(parent, { bigint: true });
    const stage = await mkdtemp(join(parent, ".n624-latex-pdf-"));
    try {
      const staged = join(stage, "result.pdf");
      await downloadVerified(
        client,
        client.artifactUrl(job.id, "result.pdf"),
        access,
        staged,
        pdf,
      );
      const file = await open(
        staged,
        process.platform === "win32" ? "r+" : "r",
      );
      try {
        await file.sync();
      } finally {
        await file.close();
      }
      const rechecked = await lstat(directory, { bigint: true });
      if (
        rechecked.dev !== dev ||
        rechecked.ino !== ino ||
        (await realpath(directory)) !== parent
      )
        throw new AppError(
          "UNSAFE_OUTPUT_DIRECTORY",
          "PDF output directory changed while downloading",
          409,
        );
      await assertSafeOutputFile(destination);
      options.signal?.throwIfAborted();
      await rename(staged, destination);
      options.onEvent?.({
        type: "artifact.downloaded",
        name: "result.pdf",
        path: destination,
      });
      return { job, pdf: destination, ...(diagnostics && { diagnostics }) };
    } finally {
      await rm(stage, { recursive: true, force: true }).catch(() => undefined);
    }
  } catch (error) {
    if (jobId === undefined) throw error;
    const cause =
      renderAbortReason(options.signal) ?? serverReportedError(error);
    throw new AppError(
      cause?.code ?? "PDF_PUBLICATION_FAILED",
      cause?.message ??
        (publishingPdf ? pdfPublicationDiagnostic(error) : undefined) ??
        "The local PDF workflow was interrupted.",
      cause?.status ?? 500,
      { ...cause?.details, jobId, lastStatus },
    );
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
}

function pdfPublicationDiagnostic(error: unknown): string | undefined {
  if (!(error instanceof Error) || !("code" in error)) return undefined;
  switch (error.code) {
    case "ENOSPC":
    case "EDQUOT":
      return "There is not enough disk space to save the PDF. Free space or choose another output directory.";
    case "EACCES":
    case "EPERM":
      return "Permission to save the PDF was denied. Check the output directory permissions or choose a writable directory.";
    case "EROFS":
      return "The PDF output filesystem is read-only. Choose a writable output directory.";
  }
}

export async function uploadProjectSource(
  client: Pick<
    ClientTransport,
    "sourceLimits" | "createSource" | "uploadSource"
  >,
  projectPath: string,
  options: ClientCoreOptions & { idempotencyKey?: string } = {},
): Promise<UploadedSource> {
  const limits = await sourceLimits(client, options.signal);
  const temporary = await mkdtemp(join(tmpdir(), "latex-source-"));
  try {
    const zipPath = join(temporary, "source.zip"),
      prepared = await prepareInputArchive(
        resolve(projectPath),
        zipPath,
        undefined,
        undefined,
        options.signal,
        limits,
      );
    options.onEvent?.({ type: "archive.created", ...prepared.source });
    return await reserveAndUploadSource(
      client,
      zipPath,
      prepared.source,
      options,
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

function sourceLimits(
  client: Pick<ClientTransport, "sourceLimits">,
  signal?: AbortSignal,
) {
  return abortable(signal, async () => client.sourceLimits?.({ signal }));
}

export async function createSourceRenderJob(
  client: ClientTransport,
  sourceId: string,
  entrypoint = "main.tex",
  options: RenderSubmissionOptions = {},
): Promise<JobResponse> {
  const ticket = await startSourceJob(
    client,
    sourceId,
    validateEntrypointPath(entrypoint),
    options,
  );
  options.onEvent?.({ type: "job.queued", jobId: ticket.jobId });
  return readAcceptedJob(client, ticket, options.signal, undefined, {
    now: options.now,
    sleep: options.sleep,
  });
}

/** Total time spent reading an accepted Job's first status, including retries. */
export const ACCEPTED_JOB_STATUS_BUDGET_MS = 20_000;

export async function readAcceptedJob(
  client: Pick<ClientTransport, "job">,
  ticket: SourceRenderResponse,
  signal?: AbortSignal,
  revisionReplay?: {
    idempotencyKey: string;
    projectId: string;
    revisionId: string;
  },
  retry: Pick<RenderSubmissionOptions, "now" | "sleep"> & {
    budgetMs?: number;
  } = {},
): Promise<JobResponse> {
  const now = retry.now ?? Date.now,
    budgetMs = retry.budgetMs ?? ACCEPTED_JOB_STATUS_BUDGET_MS,
    startedAt = now(),
    budget = new AbortController();
  // Keep the accepted-Job reply well inside common MCP host timeouts. The
  // timer also ends a status request that does not answer within the budget.
  const timer = setTimeout(
    () => budget.abort(new Error("Accepted Job status read budget ended")),
    budgetMs,
  );
  timer.unref();
  const readSignal = signal
    ? AbortSignal.any([signal, budget.signal])
    : budget.signal;
  try {
    // The Job is already accepted; only the read-only status request is
    // repeated, with the same bounded retry as status polling.
    return await readStatusWithRetry(
      () => client.job(ticket.jobId, ticket.jobTicket, { signal: readSignal }),
      {
        signal: readSignal,
        assertDeadline: () => signal?.throwIfAborted(),
        remainingMs: () =>
          budget.signal.aborted ? 0 : budgetMs - (now() - startedAt),
        wait: (milliseconds) => waitFor(milliseconds, readSignal, retry.sleep),
      },
    );
  } catch (error) {
    const reason = renderAbortReason(signal);
    const server = serverReportedError(error);
    // Once the budget is spent the outcome does not depend on which attempt
    // failed last; the last server answer stays available in details.
    const budgetSpent =
      reason === undefined &&
      (budget.signal.aborted || now() - startedAt >= budgetMs);
    const cause = reason ?? (budgetSpent ? undefined : server);
    throw new AppError(
      cause?.code ?? "RENDER_STATUS_UNAVAILABLE",
      reason?.message ??
        `Job ${ticket.jobId} was accepted. Check its status before submitting again.`,
      cause?.status ?? 503,
      {
        ...cause?.details,
        ...(budgetSpent && server !== undefined
          ? { lastErrorCode: server.code, lastErrorStatus: server.status }
          : {}),
        ...revisionReplay,
        jobId: ticket.jobId,
        lastStatus: null,
      },
    );
  } finally {
    clearTimeout(timer);
  }
}

type ReceiptRequest = { requestFontReceipt?: boolean };
type ReceiptResult = { fontReceipt?: RenderFontReceipt };

export function submitProjectRevisionRender(
  client: {
    renderProjectRevision(
      projectId: string,
      revisionId: string,
      idempotencyKey: string,
      outputs?: readonly RenderOutput[],
      options?: ReceiptRequest & { signal: AbortSignal | undefined },
    ): Promise<SourceRenderResponse & ReceiptResult>;
  },
  projectId: string,
  revisionId: string,
  {
    idempotencyKey = randomUUID(),
    requestFontReceipt,
    outputs,
    signal,
  }: ReceiptRequest &
    Pick<RenderSubmissionOptions, "idempotencyKey" | "outputs" | "signal"> = {},
): Promise<SourceRenderResponse & ReceiptResult> {
  return submitRenderAdmission(
    { idempotencyKey, projectId, revisionId },
    signal,
    () =>
      client.renderProjectRevision(
        projectId,
        revisionId,
        idempotencyKey,
        outputs,
        {
          signal,
          ...(requestFontReceipt && { requestFontReceipt }),
        },
      ),
  );
}

/** Change, save or render a Draft. A lost reply reports the key to replay with. */
export function submitDraftOperation(
  client: {
    runAuthoringOperation(
      operation:
        "apply_project_changes" | "save_project_draft" | "render_project_draft",
      input: Record<string, unknown>,
      options: { signal?: AbortSignal | undefined },
    ): Promise<unknown>;
  },
  operation: Parameters<typeof client.runAuthoringOperation>[0],
  input: { projectId: string } & Record<string, unknown>,
  { idempotencyKey = randomUUID(), signal }: RenderSubmissionOptions = {},
) {
  return submitRenderAdmission(
    { idempotencyKey, projectId: input.projectId },
    signal,
    () =>
      client.runAuthoringOperation(
        operation,
        { ...input, idempotencyKey },
        { signal },
      ),
  );
}

function renderAbortReason(signal: AbortSignal | undefined) {
  const reason: unknown = signal?.reason;
  if (reason instanceof AppError) return reason;
  // Callers can supply errors from a different copy of the shared package.
  if (
    reason instanceof Error &&
    "code" in reason &&
    typeof reason.code === "string"
  ) {
    const status =
      "status" in reason && typeof reason.status === "number"
        ? reason.status
        : 499;
    const details =
      "details" in reason &&
      typeof reason.details === "object" &&
      reason.details !== null
        ? { ...reason.details }
        : undefined;
    return new AppError(reason.code, reason.message, status, details);
  }
}

export function acceptedJobRecovery(error: unknown) {
  const details = error instanceof AppError ? error.details : undefined;
  const { shape } = renderRecoverySchema;
  const jobId = shape.jobId.safeParse(details?.jobId).data;
  if (jobId === undefined) return undefined;
  return {
    jobId,
    lastStatus: shape.lastStatus.safeParse(details?.lastStatus).data ?? null,
  };
}

export function renderFailureRecovery(
  error: unknown,
): RenderRecovery | undefined {
  const accepted = acceptedJobRecovery(error);
  const details = error instanceof AppError ? error.details : undefined;
  if (details === undefined) return accepted;
  const uncertain = details.admissionUncertain === true;
  const { shape } = renderRecoverySchema;
  const projectId = shape.projectId.safeParse(details.projectId).data;
  const revisionId = shape.revisionId.safeParse(details.revisionId).data;
  if (!uncertain && (!accepted || !projectId || !revisionId)) return accepted;
  const idempotencyKey = shape.idempotencyKey.safeParse(
    details.idempotencyKey,
  ).data;
  if (idempotencyKey === undefined) return accepted;
  const sourceId = shape.sourceId.safeParse(details.sourceId).data;
  const retryOfJobId = shape.retryOfJobId.safeParse(details.retryOfJobId).data;
  return {
    ...accepted,
    ...(uncertain ? { admissionUncertain: true as const } : {}),
    ...(details.projectCreation === true
      ? { projectCreation: true as const }
      : {}),
    idempotencyKey,
    ...(sourceId === undefined ? {} : { sourceId }),
    ...(retryOfJobId === undefined ? {} : { retryOfJobId }),
    ...(projectId === undefined ? {} : { projectId }),
    ...(revisionId === undefined ? {} : { revisionId }),
  };
}

export function quotaDiagnostic(error: unknown) {
  return error instanceof AppError &&
    (error.code === "USER_STORAGE_QUOTA" ||
      isDraftReplyQuotaErrorCode(error.code) ||
      (error.code === "PREVIEW_FAILED" &&
        error.details?.previewErrorCode === "USER_STORAGE_QUOTA_EXCEEDED"))
    ? storageQuotaDiagnosticSchema.safeParse(error.details).data
    : undefined;
}

export function renderRecoveryMessage(
  recovery?: RenderRecovery,
  cliCommand?: string,
  labels?: {
    check: (command: string, status: string | undefined) => string;
    draft: (key: string) => string;
    replay: (command: string) => string;
    retryLookup: (command: string) => string;
  },
) {
  const {
    admissionUncertain,
    idempotencyKey,
    sourceId,
    retryOfJobId,
    projectId,
    revisionId,
    jobId,
    lastStatus,
  } = recovery ?? {};
  if (recovery?.projectCreation && idempotencyKey) {
    const command = `${cliCommand} projects create <name> --idempotency-key ${idempotencyKey}`;
    return cliCommand
      ? labels
        ? labels.replay(command)
        : command
      : `create_project, idempotencyKey=${idempotencyKey}`;
  }
  let check: string | undefined;
  if (jobId) {
    const query = cliCommand
      ? `Run ${cliCommand} jobs get ${jobId}`
      : `Call get_render_status with jobId ${jobId}`;
    check =
      labels && cliCommand
        ? labels.check(
            `${cliCommand} jobs get ${jobId}`,
            lastStatus ?? undefined,
          )
        : `${query} (last observed status: ${lastStatus ?? "unknown"}).`;
  }
  if (idempotencyKey && admissionUncertain && projectId && !revisionId)
    return labels && cliCommand
      ? labels.draft(idempotencyKey)
      : `The result is unknown. Repeat the same Draft ${cliCommand ? "command with --idempotency-key" : "operation with idempotencyKey"} ${idempotencyKey} within 24 hours.`;
  if (idempotencyKey && (admissionUncertain || (projectId && revisionId))) {
    if (labels && cliCommand) {
      const operation =
        projectId && revisionId
          ? `projects render ${projectId} ${revisionId}`
          : retryOfJobId
            ? `jobs retry ${retryOfJobId}`
            : sourceId
              ? `render --source ${sourceId}`
              : "render";
      const command = `${cliCommand} ${operation} --idempotency-key ${idempotencyKey}`;
      return [
        check,
        admissionUncertain
          ? labels.replay(command)
          : labels.retryLookup(command),
      ]
        .filter(Boolean)
        .join("\n");
    }
    let instruction: string;
    if (cliCommand && projectId && revisionId) {
      instruction = `\`${cliCommand} projects render ${projectId} ${revisionId} --idempotency-key ${idempotencyKey}\` with the original render options`;
    } else if (retryOfJobId && cliCommand) {
      instruction = `\`${cliCommand} jobs retry ${retryOfJobId} --idempotency-key ${idempotencyKey}\``;
    } else {
      let request = cliCommand
        ? `the same ${cliCommand} render request`
        : "the same render request";
      if (projectId && revisionId)
        request = `render_project_revision for revision ${revisionId} of Project ${projectId}`;
      else if (sourceId) request += ` for Source ${sourceId}`;
      const keyOption = cliCommand ? "--idempotency-key" : "idempotencyKey";
      instruction = `${request} with ${keyOption} ${idempotencyKey}`;
    }
    const replay = admissionUncertain
      ? "Job admission is uncertain. Replay"
      : "If status lookup is unavailable, replay";
    return `${check ? `${check} ` : ""}${replay} ${instruction} within 24 hours of submission.`;
  }
  return check;
}

export async function renderSource(
  client: ClientTransport,
  sourceId: string,
  options: RenderOptions = {},
): Promise<RenderProjectResult> {
  const entrypoint = validateEntrypointPath(options.entrypoint ?? "main.tex"),
    outputDirectory = resolve(options.outputDirectory ?? ".render");
  await preflightArtifactSet(outputDirectory, options.signal);
  const ticket = await startSourceJob(client, sourceId, entrypoint, options);
  const completed = await completeAcceptedRender(
    client,
    ticket,
    outputDirectory,
    options,
  );
  return {
    ...completed,
    source: {
      sourceId,
      uploadRequired: false,
      size: completed.job.sourceSize,
      sha256: completed.job.sourceSha256,
      files: 0,
    },
  };
}

async function completeAcceptedRender(
  client: ClientTransport,
  ticket: SourceRenderResponse,
  outputDirectory: string,
  options: RenderOptions,
): Promise<DownloadArtifactsResult> {
  let lastStatus: JobResponse["status"] | null = null;
  try {
    options.onEvent?.({ type: "job.queued", jobId: ticket.jobId });
    const settled = await pollUntilTerminal(client, ticket, {
      ...options,
      onEvent: (event) => {
        if (event.type === "job.status") lastStatus = event.status;
        options.onEvent?.(event);
      },
    });
    const job = settled.job;
    const artifacts = await downloadArtifacts(
      client,
      job,
      artifactTicketAccess(client, settled, options),
      outputDirectory,
      options,
    );
    return { job, outputDirectory, artifacts };
  } catch (error) {
    const cause =
      renderAbortReason(options.signal) ?? serverReportedError(error);
    throw new AppError(
      cause?.code ?? "RENDER_INTERRUPTED",
      cause?.message ??
        "Local rendering workflow was interrupted after the server accepted the Job",
      cause?.status ?? 500,
      { ...cause?.details, jobId: ticket.jobId, lastStatus },
    );
  }
}

export async function getJob(
  client: ClientTransport,
  jobId: string,
  signal?: AbortSignal,
  waitSeconds?: number,
): Promise<JobResponse> {
  signal?.throwIfAborted();
  if (waitSeconds) {
    let access: JobTicketAccess | undefined;
    return waitForJobStatus(
      async (readSignal) => {
        access ??= createJobTicketAccess(
          client,
          {
            jobId,
            ...(await client.renewJobTicket(jobId, { signal: readSignal })),
          },
          { signal: readSignal },
        );
        return access.read((ticket) =>
          client.job(jobId, ticket, { signal: readSignal }),
        );
      },
      (job) => job.status,
      waitSeconds,
      signal ?? new AbortController().signal,
    );
  }
  const renewed = await client.renewJobTicket(jobId, { signal });
  return client.job(jobId, renewed.jobTicket, { signal });
}

export async function requestJobAction(
  client: ClientTransport,
  jobId: string,
  action: "cancel" | "delete",
): Promise<{ jobId: string; action: "cancel" | "delete"; requested: true }> {
  const renewed = await client.renewJobTicket(jobId);
  await client.action(jobId, renewed.jobTicket, action);
  return { jobId, action, requested: true };
}

function checkDownloadAvailability(job: JobResponse): void {
  // A published PDF expires with the Job, even if a later stage failed.
  // The deadline covers other terminal Jobs and responses without stages.
  if (
    (job.status === "succeeded" ||
      job.stages?.pdf.status === "succeeded" ||
      (typeof job.retentionExpiresAt === "string" &&
        Date.parse(job.retentionExpiresAt) <= Date.now())) &&
    job.artifacts.length === 0 &&
    job.previews.length === 0
  )
    throw new AppError(
      "ARTIFACTS_EXPIRED",
      "The Job results have expired.",
      410,
    );
}

export async function downloadJobBundle(
  client: Pick<ClientTransport, "job" | "renewJobTicket"> & {
    downloadJobArchive(
      jobId: string,
      destination: Writable,
      options: { includeSource: boolean; signal: AbortSignal },
    ): Promise<{ size: number; sha256: string }>;
  },
  jobId: string,
  outputDirectory: string,
  options: RenderOptions & { signal: AbortSignal },
  allowedRoot?: string,
) {
  if (
    options.previewPages !== undefined ||
    options.pdfOnly ||
    selectedPreviewResolution(options)
  )
    throw new AppError(
      "INVALID_REQUEST",
      "A bundle includes all stored outputs",
      400,
    );
  const { signal } = options;
  const { root, output } = allowedRoot
    ? { root: allowedRoot, output: outputDirectory }
    : await downloadDirectory(outputDirectory);
  const { jobTicket, expiresAt } = await client.renewJobTicket(jobId, {
    signal,
  });
  const { job } = await pollUntilTerminal(
    client,
    { jobId, jobTicket, expiresAt },
    options,
  );
  return withSourceDownloadDestination(
    { jobId },
    root,
    output,
    signal,
    async ({ path, filename, save }) => {
      let metadata: { size: number; sha256: string } | undefined;
      await save(async (destination) => {
        metadata = await client.downloadJobArchive(jobId, destination, {
          signal,
          includeSource: true,
        });
      });
      if (!metadata)
        throw new AppError("EMPTY_DOWNLOAD", "Job archive unavailable");
      return {
        job,
        outputDirectory: output,
        bundle: {
          path,
          filename,
          mimeType: "application/zip" as const,
          ...metadata,
        },
      };
    },
  );
}

export async function downloadJobArtifacts(
  client: ClientTransport,
  jobId: string,
  outputDirectory: string,
  options: RenderOptions = {},
): Promise<DownloadArtifactsResult> {
  const { signal } = options;
  const resolution = selectedPreviewResolution(options);
  const renewed = await abortable(signal, () =>
    client.renewJobTicket(jobId, { signal }),
  );
  const settled = await pollUntilTerminal(
    client,
    {
      jobId,
      jobTicket: renewed.jobTicket,
      expiresAt: renewed.expiresAt,
    },
    options,
    options.pdfOnly === true
      ? (job) => job.stages?.pdf.status === "succeeded"
      : undefined,
  );
  let job = settled.job;
  checkDownloadAvailability(job);
  const access = artifactTicketAccess(client, settled, options);
  if (options.previewPages !== undefined) {
    if (
      options.previewPages.length > maxLocalPreviewDownloadPages ||
      options.previewPages.some(
        (page) =>
          !Number.isSafeInteger(page) ||
          page < 1 ||
          page > (job.previewPageCount ?? 100),
      )
    )
      throw new AppError(
        "PREVIEW_PAGE_INVALID",
        "Requested preview page is outside the PDF",
        400,
      );
    for (const page of new Set(options.previewPages)) {
      if (hasPreview(job, page, resolution)) continue;
      const limits = job.previewLimits;
      if (resolution && limits) {
        const points = job.previewPageSizes?.[page - 1];
        const violation = previewLimitViolation(
          resolution,
          points ? plannedPreviewSize(points, resolution) : undefined,
          limits,
        );
        if (violation)
          throw new AppError(violation.code, violation.message, 400, {
            previewLimits: limits,
          });
      }
      if (!client.preparePreview)
        throw new AppError(
          "PREVIEW_UNSUPPORTED",
          "This transport cannot request ungenerated pages",
          501,
        );
      const preparePreview = client.preparePreview.bind(client);
      await access.read((value) =>
        abortable(signal, () =>
          preparePreview(jobId, page, value, {
            signal,
            ...(resolution && { resolution }),
          }),
        ),
      );
    }
    // Sizes/digests always come from the published artifact transaction.
    job = await access.read((value) =>
      abortable(signal, () => client.job(jobId, value, { signal })),
    );
    checkDownloadAvailability(job);
    for (const page of new Set(options.previewPages))
      if (!hasPreview(job, page, resolution))
        // A server without this feature answers with its 150 DPI preview.
        throw resolution
          ? new AppError(
              "PREVIEW_UNSUPPORTED",
              "The server did not provide the requested PNG size",
              501,
            )
          : new AppError(
              "PREVIEW_PENDING",
              "Preview metadata is not available",
              503,
            );
  }
  const output = resolve(outputDirectory);
  const artifacts = await downloadArtifacts(
    client,
    job,
    access,
    output,
    options,
    resolution === undefined
      ? []
      : (job.previewVariants ?? []).filter(
          (item) =>
            options.previewPages?.includes(item.page) === true &&
            sameResolution(item.resolution, resolution),
        ),
  );
  return { job, outputDirectory: output, artifacts };
}

function selectedPreviewResolution(
  options: ClientCoreOptions,
): PreviewResolution | undefined {
  const input = options.previewResolution;
  if (
    input === undefined ||
    previewResolutionModes.every((mode) => input[mode] === undefined)
  )
    return undefined;
  const resolution = normalizePreviewResolution(input);
  if (resolution === null)
    throw new AppError(
      "PREVIEW_RESOLUTION_INVALID",
      "Set at most one of dpi, longEdgePx, widthPx and heightPx, as an integer within its range",
      400,
    );
  if (options.pdfOnly === true || !options.previewPages?.length)
    throw new AppError(
      "PREVIEW_RESOLUTION_INVALID",
      "A PNG size needs selected preview pages and cannot be used with PDF-only downloads",
      400,
    );
  return resolution;
}

function sameResolution(left: PreviewResolution, right: PreviewResolution) {
  return left.mode === right.mode && left.value === right.value;
}

function hasPreview(
  job: JobResponse,
  page: number,
  resolution: PreviewResolution | undefined,
): boolean {
  return resolution === undefined
    ? job.previews.some(
        (a) =>
          Number(/^previews\/page-(\d+)\.png$/.exec(a.relativePath)?.[1]) ===
          page,
      )
    : (job.previewVariants ?? []).some(
        (item) =>
          item.page === page && sameResolution(item.resolution, resolution),
      );
}

export async function retryJob(
  client: {
    retryJob(
      jobId: string,
      idempotencyKey: string,
      options: ReceiptRequest & { signal: AbortSignal | undefined },
    ): Promise<
      ReceiptResult & {
        jobId: string;
        retryOfJobId: string;
        status: JobResponse["status"];
      }
    >;
  },
  retryOfJobId: string,
  {
    idempotencyKey = randomUUID(),
    signal,
    requestFontReceipt,
  }: RenderSubmissionOptions & ReceiptRequest = {},
) {
  return submitRenderAdmission({ idempotencyKey, retryOfJobId }, signal, () =>
    client.retryJob(retryOfJobId, idempotencyKey, {
      signal,
      ...(requestFontReceipt && { requestFontReceipt }),
    }),
  );
}

export async function retrySvgJob(
  client: ClientTransport,
  jobId: string,
  outputDirectory: string,
  options: RenderOptions = {},
): Promise<DownloadArtifactsResult> {
  if (!client.retrySvgJob)
    throw new AppError(
      "SVG_RETRY_UNSUPPORTED",
      "This transport does not support SVG-only retries",
      501,
    );
  options.signal?.throwIfAborted();
  const output = resolve(outputDirectory);
  await preflightArtifactSet(output, options.signal);
  const idempotencyKey = options.idempotencyKey ?? randomUUID(),
    retrySvg = client.retrySvgJob.bind(client);
  // A lost reply leaves the SVG retry's admission unknown; report the key to
  // reuse, as for every other render admission.
  const ticket = await submitRenderAdmission(
    { idempotencyKey, retryOfJobId: jobId },
    options.signal,
    () => retrySvg(jobId, idempotencyKey, { signal: options.signal }),
  );
  return completeAcceptedRender(client, ticket, output, options);
}

async function prepareInputArchive(
  input: string,
  destination: string,
  entrypoint?: string,
  excludedOutputDirectory?: string,
  signal?: AbortSignal,
  limits?: ResourceLimits,
): Promise<{
  source: { size: number; sha256: string; files: number };
  outputRoot: string;
  origin: SourceZipOrigin;
}> {
  signal?.throwIfAborted();
  const info = await stat(input).catch(() => undefined);
  if (info?.isDirectory())
    return {
      source: await createProjectArchive(
        input,
        destination,
        entrypoint,
        excludedOutputDirectory,
        signal,
        limits,
      ),
      outputRoot: input,
      origin: "generated",
    };
  if (info?.isFile() && extname(input).toLowerCase() === ".zip") {
    if (entrypoint !== undefined) validateEntrypointPath(entrypoint);
    assertArchiveSize(info.size, limits);
    await pipeline(
      createReadStream(input),
      createWriteStream(destination, { flags: "wx", mode: 0o600 }),
      signal ? { signal } : {},
    );
    const archive = await stat(destination);
    if (archive.size <= 0)
      throw new AppError("EMPTY_ARCHIVE", "Source ZIP is empty", 400);
    assertArchiveSize(archive.size, limits);
    if (limits) {
      const files = await listValidatedSourceFiles(destination, {
        maxExtractedBytes: limits.maxExtractedBytes,
        maxFileBytes: limits.maxUploadBytes,
        maxEntries: limits.maxZipEntries,
        maxFiles: limits.maxFileCount,
        maxDepth: 10,
        maxNameLength: 200,
      });
      assertExtractedSize(
        files.reduce((total, file) => total + file.size, 0),
        limits,
      );
    }
    return {
      source: {
        size: archive.size,
        sha256: await hashFile(destination, signal),
        files: 0,
      },
      outputRoot: dirname(input),
      origin: "user",
    };
  }
  throw new AppError(
    "INVALID_SOURCE_PATH",
    "Source must be a project directory or .zip file",
    400,
  );
}

function assertArchiveSize(
  bytes: number,
  limits: Readonly<ResourceLimits> | undefined,
): void {
  if (limits && bytes > limits.maxUploadBytes)
    throw new AppError(
      "ARCHIVE_TOO_LARGE",
      `Source ZIP exceeds ${limits.maxUploadBytes} bytes`,
      400,
    );
}

function assertExtractedSize(
  bytes: number,
  limits: Readonly<ResourceLimits>,
): void {
  if (bytes > limits.maxExtractedBytes)
    throw new AppError(
      "PROJECT_TOO_LARGE",
      `Project files exceed ${limits.maxExtractedBytes} bytes`,
      400,
    );
}

async function reserveAndUploadSource(
  client: Pick<ClientTransport, "createSource" | "uploadSource">,
  zipPath: string,
  source: { size: number; sha256: string; files: number },
  options: RenderSubmissionOptions,
  { forRender }: { forRender?: boolean } = {},
): Promise<UploadedSource> {
  const { signal } = options;
  const ticket = await abortable(signal, async () => {
    const ticket = await client.createSource(
      source.size,
      source.sha256,
      options.idempotencyKey ?? randomUUID(),
      { signal, ...(forRender ? { forRender } : {}) },
    );
    signal?.throwIfAborted();
    if (ticket.uploadRequired)
      await client.uploadSource(ticket, zipPath, source.size, { signal });
    return ticket;
  });
  options.onEvent?.({
    type: "source.ready",
    sourceId: ticket.sourceId,
    uploadRequired: ticket.uploadRequired,
  });
  return {
    sourceId: ticket.sourceId,
    uploadRequired: ticket.uploadRequired,
    ...source,
  };
}

async function startSourceJob(
  client: ClientTransport,
  sourceId: string,
  entrypoint: string,
  {
    idempotencyKey = randomUUID(),
    outputs = ["pdf"],
    engine,
    fontIds,
    signal,
  }: RenderSubmissionOptions,
): Promise<SourceRenderResponse> {
  return submitRenderAdmission({ idempotencyKey, sourceId }, signal, () =>
    client.createSourceJob(
      sourceId,
      entrypoint,
      idempotencyKey,
      outputs,
      engine,
      {
        signal,
        ...(fontIds && { fontIds }),
      },
    ),
  );
}

/**
 * An AppError that carries the server's answer. A connection failure has no
 * server answer, so callers keep their own uncertain-outcome diagnostic.
 */
function serverReportedError(error: unknown): AppError | undefined {
  return error instanceof AppError && !isConnectionFailure(error)
    ? error
    : undefined;
}

async function submitRenderAdmission<T>(
  recovery: { idempotencyKey: string } & (
    | { sourceId: string }
    | { retryOfJobId: string }
    | { projectId: string; revisionId?: string }
  ),
  signal: AbortSignal | undefined,
  submit: () => Promise<T>,
): Promise<T> {
  signal?.throwIfAborted();
  if (!renderIdempotencyKeyPattern.test(recovery.idempotencyKey))
    throw new AppError(
      "INVALID_IDEMPOTENCY_KEY",
      "Invalid render idempotency key",
      400,
    );
  try {
    return await abortable(signal, submit);
  } catch (error) {
    const cause = renderAbortReason(signal) ?? serverReportedError(error);
    if (
      !signal?.aborted &&
      cause &&
      cause.status < 500 &&
      cause.status !== 408 &&
      !["IDEMPOTENCY_INCOMPLETE", "IDEMPOTENCY_IN_PROGRESS"].includes(
        cause.code,
      )
    )
      throw error;
    const accepted = acceptedJobRecovery(error) ?? acceptedJobRecovery(cause);
    // Keep why the reply was lost when the connection failed.
    const connectionCause =
      cause === undefined ? connectionFailureCode(error) : undefined;
    throw new AppError(
      cause?.code ?? "RENDER_ADMISSION_UNCERTAIN",
      cause?.message ?? "The server did not return a Job admission reply.",
      cause?.status ?? 503,
      {
        ...cause?.details,
        ...(connectionCause === undefined ? {} : { cause: connectionCause }),
        ...accepted,
        admissionUncertain: true,
        ...recovery,
      },
    );
  }
}

export async function createProjectArchive(
  root: string,
  destination: string,
  entrypoint?: string,
  excludedOutputPath?: string,
  signal?: AbortSignal,
  limits?: ResourceLimits,
): Promise<{ size: number; sha256: string; files: number }> {
  signal?.throwIfAborted();
  const requiredEntrypoint =
    entrypoint === undefined ? undefined : validateEntrypointPath(entrypoint);
  const excludedRelative =
    excludedOutputPath === undefined
      ? undefined
      : relative(resolve(root), resolve(excludedOutputPath));
  if (excludedRelative === "")
    throw new AppError(
      "INVALID_OUTPUT_DIRECTORY",
      "Artifact output directory cannot be the project root",
      400,
    );
  const excludedName =
    excludedRelative === undefined ||
    excludedRelative === ".." ||
    excludedRelative.startsWith(`..${sep}`) ||
    isAbsolute(excludedRelative)
      ? undefined
      : excludedRelative.replaceAll("\\", "/");
  // Await exclusive creation before entering cleanup: an EEXIST failure must
  // never cause us to remove a destination belonging to the caller.
  const handle = await open(destination, "wx", 0o600);
  const files: SourceZipFile[] = [];
  const maxFiles = limits
    ? Math.min(limits.maxFileCount, limits.maxZipEntries)
    : DEFAULT_RESOURCE_LIMITS.maxFileCount;
  let entrypointFound = false,
    texFound = false;
  let sourceBytes = 0;
  try {
    const exclusions = await projectIgnore(root);
    for await (const { path, name, size } of walkProject(
      root,
      exclusions,
      excludedName,
    )) {
      signal?.throwIfAborted();
      try {
        validateSourceFilePath(name);
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        throw new AppError(
          error.code,
          error.code === "ZIP_EXTENSION_REJECTED"
            ? `Unsupported project file: ${name}`
            : // A refused name can contain control characters. Print them escaped.
              `${error.message}: ${JSON.stringify(name)}`,
          error.status,
        );
      }
      if (name === requiredEntrypoint) entrypointFound = true;
      if (extname(name).toLowerCase() === ".tex") texFound = true;
      if (files.length >= maxFiles)
        throw new AppError(
          "TOO_MANY_FILES",
          `Project has more than ${maxFiles} files`,
          400,
        );
      if (limits && size > limits.maxUploadBytes)
        throw new AppError(
          "PROJECT_FILE_TOO_LARGE",
          `Project file exceeds ${limits.maxUploadBytes} bytes: ${name}`,
          400,
        );
      sourceBytes += size;
      assertExtractedSize(sourceBytes, limits ?? DEFAULT_RESOURCE_LIMITS);
      files.push({ path: name, absolutePath: path, size });
    }
    if (!texFound)
      throw new AppError(
        "TEX_SOURCE_MISSING",
        "Project must contain at least one .tex file",
        400,
      );
    if (requiredEntrypoint !== undefined && !entrypointFound)
      throw new AppError(
        "ENTRYPOINT_MISSING",
        `Project does not contain ${requiredEntrypoint}`,
        400,
      );
    const maximum = limits?.maxUploadBytes ?? Number.MAX_SAFE_INTEGER;
    await pipeline(
      Readable.from(
        sourceZipChunks(
          files,
          maximum,
          () =>
            new AppError(
              "ARCHIVE_TOO_LARGE",
              `Source ZIP exceeds ${maximum} bytes`,
              400,
            ),
          signal,
        ),
      ),
      handle.createWriteStream(),
      { signal },
    );
    await handle.close();
    const info = await stat(destination);
    return {
      size: info.size,
      sha256: await hashFile(destination, signal),
      files: files.length,
    };
  } catch (error) {
    await handle.close().catch(() => undefined);
    await rm(destination, { force: true });
    throw error;
  }
}

export async function hashFile(
  path: string,
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted();
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(
    path,
    signal ? { signal } : undefined,
  ))
    hash.update(chunk as Buffer);
  return hash.digest("hex");
}

function artifactTicketAccess(
  client: ClientTransport,
  settled: { job: JobResponse; jobTicket: string; ticketExpiresAt: string },
  options: RenderOptions,
): JobTicketAccess {
  return createJobTicketAccess(
    client,
    {
      jobId: settled.job.id,
      jobTicket: settled.jobTicket,
      expiresAt: settled.ticketExpiresAt,
    },
    options,
  );
}

async function downloadArtifacts(
  client: ClientTransport,
  job: JobResponse,
  access: JobTicketAccess,
  outputDirectory: string,
  options: ClientCoreOptions & Pick<RenderOptions, "prepareOutput">,
  variants: readonly PreviewVariant[] = [],
): Promise<ArtifactPaths> {
  checkDownloadAvailability(job);
  const advertised = [...job.artifacts, ...job.previews, ...variants];
  if (
    advertised.length > 10_000 ||
    advertised.some(
      (item) =>
        !Number.isSafeInteger(item.size) ||
        item.size < 0 ||
        !/^[a-f0-9]{64}$/.test(item.sha256),
    ) ||
    advertised.reduce((total, item) => total + item.size, 0) > 1024 ** 3
  )
    throw new AppError(
      "INVALID_ARTIFACT_METADATA",
      "Artifact metadata is invalid or exceeds the 1 GiB/10000 entry transaction limit",
      502,
    );
  const events: ClientCoreEvent[] = [];
  const result = await publishArtifactSet(outputDirectory, async (stage) => {
    await options.prepareOutput?.(stage);
    const paths = await stageArtifacts(
      client,
      job,
      access,
      stage,
      {
        ...options,
        onEvent: (event) =>
          events.push(
            event.type === "artifact.downloaded"
              ? {
                  ...event,
                  path: join(outputDirectory, relative(stage, event.path)),
                }
              : event,
          ),
      },
      variants,
    );
    options.signal?.throwIfAborted();
    const finalPath = (path: string) =>
      join(outputDirectory, relative(stage, path));
    return {
      ...(paths.warningCounts && { warningCounts: paths.warningCounts }),
      ...(paths.pdf === undefined ? {} : { pdf: finalPath(paths.pdf) }),
      ...(paths.errors === undefined
        ? {}
        : { errors: finalPath(paths.errors) }),
      ...(paths.log === undefined ? {} : { log: finalPath(paths.log) }),
      job: finalPath(paths.job),
      previews: paths.previews.map(finalPath),
      svg: paths.svg.map(finalPath),
      ...(paths.svgDiagnostics === undefined
        ? {}
        : { svgDiagnostics: paths.svgDiagnostics.map(finalPath) }),
    };
  });
  // No observer sees a successfully downloaded file before the whole set commits.
  for (const event of events) options.onEvent?.(event);
  return result;
}

async function stageArtifacts(
  client: ClientTransport,
  job: JobResponse,
  access: JobTicketAccess,
  outputDirectory: string,
  options: ClientCoreOptions,
  variants: readonly PreviewVariant[],
): Promise<ArtifactPaths> {
  await ensureSecureDirectory(outputDirectory);
  const paths = new Map(
    job.artifacts.map((artifact) => [artifact.relativePath, artifact]),
  );
  if (paths.size !== job.artifacts.length)
    throw new AppError(
      "INVALID_ARTIFACT_PATH",
      "Server returned duplicate artifact paths",
      502,
    );
  const pdf = await downloadNamedArtifact(
    client,
    job.id,
    access,
    outputDirectory,
    paths.get("result.pdf"),
    options,
  );
  const errors = await downloadNamedArtifact(
    client,
    job.id,
    access,
    outputDirectory,
    paths.get("errors.json"),
    options,
  );
  const log = await downloadNamedArtifact(
    client,
    job.id,
    access,
    outputDirectory,
    paths.get("compile.log"),
    options,
  );
  const previews = await downloadPreviews(
    client,
    job,
    access,
    outputDirectory,
    options,
  );
  previews.push(
    ...(await downloadPreviewVariants(
      client,
      job.id,
      access,
      outputDirectory,
      variants,
      options,
    )),
  );
  const svg: string[] = [];
  for (const artifact of (options.pdfOnly === true ? [] : job.artifacts).filter(
    (item) => item.type === "svg" || item.type === "svg_manifest",
  )) {
    if (
      (artifact.type === "svg_manifest" &&
        artifact.relativePath !== "svg/manifest.json") ||
      (artifact.type === "svg" &&
        !/^svg\/objects\/(?:math|tikz)-[0-9]{6}\.svg$/.test(
          artifact.relativePath,
        ))
    )
      throw new AppError(
        "INVALID_ARTIFACT_PATH",
        "Server returned an unsafe SVG artifact path",
        502,
      );
    const destination = join(outputDirectory, artifact.relativePath);
    await ensureSecureDirectory(dirname(destination));
    await assertSafeOutputFile(destination);
    await downloadVerified(
      client,
      client.artifactUrl(job.id, artifact.relativePath),
      access,
      destination,
      artifact,
    );
    svg.push(destination);
    options.onEvent?.({
      type: "artifact.downloaded",
      name: artifact.relativePath,
      path: destination,
    });
  }
  const svgDiagnostics: string[] = [];
  if (options.pdfOnly !== true)
    for (const name of [
      "svg/compile.log",
      "svg/errors.json",
      "svg/dependencies.json",
    ]) {
      const artifact = paths.get(name);
      if (!artifact) continue;
      await ensureSecureDirectory(join(outputDirectory, "svg"));
      const path = await downloadNamedArtifact(
        client,
        job.id,
        access,
        outputDirectory,
        artifact,
        options,
      );
      if (path !== undefined) svgDiagnostics.push(path);
    }
  const reports = [];
  for (const path of [errors, ...svgDiagnostics]) {
    if (
      !path ||
      basename(path) !== "errors.json" ||
      (paths.get(relative(outputDirectory, path).split(sep).join("/"))?.size ??
        Infinity) >
        1024 ** 2
    )
      continue;
    const report = await readDiagnostics(path);
    if (report) reports.push(report);
  }
  const keep = new Set(
    [pdf, errors, log, ...previews, ...svg, ...svgDiagnostics]
      .filter((path): path is string => path !== undefined)
      .map((path) => relative(outputDirectory, path).replaceAll("\\", "/")),
  );
  // Track local files separately from the server listing and this download.
  const retainedPaths = await pruneGeneratedArtifacts(
    outputDirectory,
    keep,
    job.id,
  );
  const manifest = retainedPaths.length ? { ...job, retainedPaths } : job;
  const jobPath = join(outputDirectory, "job.json");
  await atomicWriteFile(jobPath, `${JSON.stringify(manifest, null, 2)}\n`);
  options.onEvent?.({
    type: "artifact.downloaded",
    name: "job.json",
    path: jobPath,
  });
  return {
    ...(reports.some(
      (report) => report.warnings.length || report.earlierWarningsOmitted,
    ) && {
      warningCounts: {
        warnings: reports.reduce(
          (sum, report) => sum + report.warnings.length,
          0,
        ),
        earlierWarningsOmitted: reports.reduce(
          (sum, report) => sum + report.earlierWarningsOmitted,
          0,
        ),
      },
    }),
    ...(pdf === undefined ? {} : { pdf }),
    ...(errors === undefined ? {} : { errors }),
    ...(log === undefined ? {} : { log }),
    job: jobPath,
    previews,
    svg,
    ...(svgDiagnostics.length === 0 ? {} : { svgDiagnostics }),
  };
}

async function downloadPreviews(
  client: ClientTransport,
  job: JobResponse,
  access: JobTicketAccess,
  output: string,
  options: ClientCoreOptions,
): Promise<string[]> {
  if (job.previews.length === 0) return [];
  if (job.previews.length > 100)
    throw new AppError(
      "TOO_MANY_PREVIEWS",
      "Server returned more than 100 previews",
      502,
    );
  const directory = join(output, "previews");
  await ensureSecureDirectory(directory);
  const previews: string[] = [];
  const names = new Set<string>();
  for (const artifact of job.previews) {
    const match = /^previews\/(page-(0*[1-9][0-9]*)\.png)$/.exec(
      artifact.relativePath,
    );
    const name = match?.[1],
      page = Number(match?.[2]),
      canonicalName = `page-${page}.png`;
    if (
      artifact.type !== "preview" ||
      name === undefined ||
      !Number.isSafeInteger(page) ||
      page < 1 ||
      page > 100 ||
      names.has(canonicalName)
    )
      throw new AppError(
        "INVALID_ARTIFACT_PATH",
        "Server returned an unsafe preview path",
        502,
      );
    names.add(canonicalName);
    const destination = join(directory, canonicalName);
    await assertSafeOutputFile(destination);
    await downloadVerified(
      client,
      client.previewUrl(job.id, name),
      access,
      destination,
      artifact,
    );
    previews.push(destination);
    options.onEvent?.({
      type: "artifact.downloaded",
      name: `previews/${canonicalName}`,
      path: destination,
    });
  }
  return previews;
}

/** Each size has its own folder, so a file never replaces another size. */
async function downloadPreviewVariants(
  client: ClientTransport,
  jobId: string,
  access: JobTicketAccess,
  output: string,
  variants: readonly PreviewVariant[],
  options: ClientCoreOptions,
): Promise<string[]> {
  const paths = new Set<string>();
  for (const variant of variants) {
    const { page, resolution, relativePath } = variant;
    if (
      relativePath !== previewRelativePath(page, resolution) ||
      paths.has(relativePath)
    )
      throw new AppError(
        "INVALID_ARTIFACT_PATH",
        "Server returned an unsafe preview path",
        502,
      );
    paths.add(relativePath);
    const destination = join(output, relativePath);
    await ensureSecureDirectory(join(output, "previews"));
    await ensureSecureDirectory(dirname(destination));
    await assertSafeOutputFile(destination);
    await downloadVerified(
      client,
      client.previewUrl(jobId, `page-${page}.png`, resolution),
      access,
      destination,
      variant,
    );
    options.onEvent?.({
      type: "artifact.downloaded",
      name: relativePath,
      path: destination,
    });
  }
  return [...paths].map((path) => join(output, path));
}

async function downloadNamedArtifact(
  client: ClientTransport,
  jobId: string,
  access: JobTicketAccess,
  output: string,
  artifact: JobResponse["artifacts"][number] | undefined,
  options: ClientCoreOptions,
): Promise<string | undefined> {
  if (artifact === undefined) return undefined;
  const name = artifact.relativePath;
  const destination = join(output, name);
  await assertSafeOutputFile(destination);
  await downloadVerified(
    client,
    client.artifactUrl(jobId, name),
    access,
    destination,
    artifact,
  );
  options.onEvent?.({ type: "artifact.downloaded", name, path: destination });
  return destination;
}

async function downloadVerified(
  client: ClientTransport,
  url: string,
  access: JobTicketAccess,
  destination: string,
  expected: { size: number; sha256: string },
): Promise<void> {
  if (
    !Number.isSafeInteger(expected.size) ||
    expected.size < 0 ||
    !/^[a-f0-9]{64}$/.test(expected.sha256)
  )
    throw new AppError(
      "INVALID_ARTIFACT_METADATA",
      "Artifact size or SHA256 is invalid",
      502,
    );
  await access.read((ticket) =>
    client.download(url, ticket, destination, expected, {
      signal: access.signal,
    }),
  );
  // Also verify custom transports: the core's publication invariant does not
  // depend on a particular HTTP adapter behaving correctly.
  await assertSafeOutputFile(destination);
  if (
    (await lstat(destination)).size !== expected.size ||
    (await hashFile(destination, access.signal)) !== expected.sha256
  )
    throw new AppError(
      "ARTIFACT_INTEGRITY_ERROR",
      "Downloaded artifact does not match its advertised size and SHA256",
      502,
    );
}

async function projectIgnore(root: string): Promise<Ignore> {
  const ignorePath = join(root, ".latexrenderignore");
  const info = await lstat(ignorePath).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  });
  if (info !== undefined && (!info.isFile() || info.isSymbolicLink()))
    throw new AppError(
      "INVALID_IGNORE_FILE",
      ".latexrenderignore must be a regular file, not a symbolic link",
      400,
    );
  if (info !== undefined && info.size > 1024 * 1024)
    throw new AppError(
      "INVALID_IGNORE_FILE",
      ".latexrenderignore must not exceed 1 MiB",
      400,
    );
  const custom = info === undefined ? "" : await readFile(ignorePath, "utf8");
  const matcher = ignore();
  if (custom !== "") matcher.add(custom);
  matcher.add([
    ".git/",
    ".render/",
    "node_modules/",
    "**/.env",
    "**/.env.*",
    "**/credentials.json",
    "**/credentials.*",
    "**/*.pem",
    "**/*.key",
    "**/*.p12",
    "**/*.pfx",
    "**/.npmrc",
    "**/.netrc",
    "**/.aws/",
    "**/.ssh/",
    "**/.idea/",
    "**/.vscode/",
    ".latexrenderignore",
  ]);
  return matcher;
}

async function* walkProject(
  root: string,
  exclusions: Ignore,
  excludedName?: string,
  directory = root,
): AsyncGenerator<{ path: string; name: string; size: number }> {
  const entries = await readdir(directory, { withFileTypes: true });
  entries.sort((left, right) => left.name.localeCompare(right.name));
  for (const entry of entries) {
    const path = join(directory, entry.name);
    const name = relative(root, path).replaceAll("\\", "/");
    if (
      excludedName !== undefined &&
      (process.platform === "win32"
        ? name.toLowerCase() === excludedName.toLowerCase()
        : name === excludedName)
    )
      continue;
    const ignored =
      shouldExcludeProjectPath(name) ||
      exclusions.ignores(entry.isDirectory() ? `${name}/` : name);
    if (ignored) continue;
    const info = await lstat(path);
    if (info.isSymbolicLink())
      throw new AppError(
        "SYMLINK_REJECTED",
        `Symlink is not allowed: ${name}`,
        400,
      );
    if (info.isDirectory()) {
      yield* walkProject(root, exclusions, excludedName, path);
      continue;
    }
    if (!info.isFile())
      throw new AppError(
        "UNSUPPORTED_PROJECT_ENTRY",
        `Project entry is not a regular file: ${name}`,
        400,
      );
    yield { path, name, size: info.size };
  }
}

async function atomicWriteFile(path: string, contents: string): Promise<void> {
  await assertSafeOutputFile(path);
  const parent = dirname(path),
    expectedParent = await realpath(parent);
  const temporary = join(parent, `.job-${randomUUID()}.tmp`);
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(temporary, "wx", 0o600);
    await handle.writeFile(contents, "utf8");
    await handle.sync();
    await handle.close();
    handle = undefined;
    if ((await realpath(parent)) !== expectedParent)
      throw new AppError(
        "UNSAFE_OUTPUT_DIRECTORY",
        "Artifact output directory changed while writing",
        400,
      );
    await rename(temporary, path);
  } catch (error) {
    await handle?.close().catch(() => undefined);
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}
