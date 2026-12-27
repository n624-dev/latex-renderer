import type { Context } from "hono";
import {
  guardResponse,
  lockdownGeneration,
  requestGeneration,
} from "@latex-renderer/database";
import {
  jobArchiveResponse,
  openSourceDownload,
  DocumentRequirementInventory,
  sourceDownloadResponse,
} from "@latex-renderer/renderer-core";
import {
  AppError,
  effectiveResourceLimits,
  newId,
  nowIso,
  parseBearer,
} from "@latex-renderer/shared";
import type { AdminActor, AdminDependencies } from "../types.js";
import { auditReasonMetadata } from "./users.js";
import { contentAccess, forbidden } from "./content-access.js";

type DownloadResource = "source" | "job";
type Selection = {
  reason: string;
  file?: string | undefined;
  includeSource?: true;
  sha256?: string | undefined;
};

function unavailable() {
  return new AppError(
    "CONTENT_UNAVAILABLE",
    "Artifacts are no longer available",
    410,
  );
}

export async function reviewedDownload(
  deps: AdminDependencies,
  c: Context,
  actor: AdminActor,
  resource: DownloadResource,
  targetId: string,
  selection: Selection,
) {
  const targetType = resource;
  const { database, storageRoot } = deps;
  const { file, includeSource, sha256, reason } = selection;
  const job =
    targetType === "job" ? database.jobs.getVisible(targetId) : undefined;
  const sourceId = targetType === "source" ? targetId : job?.source_id;
  const source = sourceId ? database.sources.getVisible(sourceId) : undefined;
  const ownerId = targetType === "job" ? job?.user_id : source?.owner_user_id;
  if (!ownerId) throw unavailable();
  const grant = contentAccess(deps, actor, ownerId);
  const generation = requestGeneration();
  if (!grant || generation === undefined) throw forbidden();
  const event = newId("content");
  const entry = {
    actorType: actor.type,
    actorId: actor.id,
    action: "admin.content.download",
    targetType,
    targetId,
  };
  const metadata = {
    actorUserId: actor.userId,
    ownerUserId: ownerId,
    sourceId,
    file,
    includeSource,
    ...auditReasonMetadata(reason),
  };
  const signal = AbortSignal.any([
    c.req.raw.signal,
    AbortSignal.timeout(600000),
  ]);
  const sessionRequest = new Request(c.req.url, {
    headers: {
      Cookie: c.req.header("Cookie") ?? "",
      "X-Background-Refresh": "1",
    },
  });
  const token =
    actor.type === "admin_key"
      ? parseBearer(c.req.header("Authorization") ?? "")
      : undefined;
  const policy = { retentionHours: deps.artifactRetentionHours ?? 24 };
  const outputs = () => [
    ...database.artifacts.listDownloadable(targetId, policy),
    ...database.artifacts.listPreviewVariants(targetId, policy),
  ];
  const snapshot = job ? JSON.stringify(outputs()) : undefined;
  let archiveExpiresAt = Infinity;
  // Avoid rebuilding large ZIP inventories for every chunk. SQLite tracks
  // commits by other connections separately from writes by this connection.
  const commits = database.raw.prepare("PRAGMA data_version");
  const writes = database.raw.prepare("SELECT total_changes() AS count");
  let previousCommit: unknown,
    previousWrites: unknown,
    nextReview = 0;
  function checkInventory() {
    const commit = commits.get()?.data_version;
    const count = writes.get()?.count;
    const now = Date.now();
    if (now >= archiveExpiresAt) throw unavailable();
    if (
      commit === previousCommit &&
      count === previousWrites &&
      now < nextReview
    )
      return;
    if (JSON.stringify(outputs()) !== snapshot) throw unavailable();
    previousCommit = commit;
    previousWrites = count;
    nextReview = now + 1000;
  }
  const check = () => {
    signal.throwIfAborted();
    if (
      generation !== lockdownGeneration(database) ||
      contentAccess(deps, actor, ownerId) !== grant
    )
      throw forbidden();
    if (token) {
      const key = deps.apiKeys.authenticate(token, "admin:jobs:read", {
        recordUsage: false,
      });
      if (
        key.apiKeyId !== actor.id ||
        key.userId !== actor.userId ||
        key.keyKind !== "admin"
      )
        throw forbidden();
    } else if (
      deps.browserAuth.authenticateSession(sessionRequest)?.user.id !==
      actor.userId
    )
      throw forbidden();
    if (!sourceId) throw unavailable();
    const currentSource = database.sources.getOwnedReady(
      sourceId,
      ownerId,
      nowIso(),
    );
    if (
      !source ||
      !currentSource ||
      currentSource.sha256 !== source.sha256 ||
      currentSource.size !== source.size ||
      currentSource.storage_key !== source.storage_key ||
      (job && currentSource.sha256 !== job.source_sha256) ||
      (!job && sha256 && currentSource.sha256 !== sha256)
    )
      throw unavailable();
    if (job) {
      const current = database.jobs.getVisible(targetId);
      if (
        !current ||
        current.user_id !== ownerId ||
        current.source_id !== job.source_id ||
        current.source_size !== job.source_size ||
        current.entrypoint !== job.entrypoint ||
        current.project_revision_id !== job.project_revision_id ||
        current.engine !== job.engine ||
        current.runtime_digest !== job.runtime_digest ||
        current.source_sha256 !== job.source_sha256 ||
        current.status !== job.status ||
        current.deletion_status !== "retained"
      )
        throw unavailable();
      checkInventory();
    }
    return { userId: ownerId };
  };
  const sourceInput = (id: string) => ({
    database,
    storageRoot,
    limits: effectiveResourceLimits(deps),
    sourceId: id,
    signal,
    authorize: check,
    reviewedAdminRead: true,
  });
  async function open() {
    check();
    if (!job)
      return sourceDownloadResponse({
        ...sourceInput(targetId),
        target: file ? { kind: "file", path: file } : { kind: "archive" },
      });
    return jobArchiveResponse({
      database,
      storageRoot,
      ...policy,
      publicOrigin: deps.publicOrigin,
      inventory: new DocumentRequirementInventory(
        deps.environmentRoot ?? "/var/lib/latex-renderer/environment",
        deps.rendererVersion,
      ),
      signal,
      readJob: () => {
        check();
        return job;
      },
      revisionActor: () => ({
        userId: check().userId,
        type: actor.type,
        id: actor.id,
      }),
      openSource: (id, expectedSha256) =>
        openSourceDownload({
          ...sourceInput(id),
          target: { kind: "archive" },
          expectedSha256,
        }),
      onManifest: ({ expiresAt }) => {
        if (expiresAt) archiveExpiresAt = Date.parse(expiresAt);
      },
    });
  }

  // The audit reader pairs audit_end_<request id> with its immutable request.
  // Persist the request even if verification subsequently fails.
  database.audit(
    { ...entry, metadata, result: "requested" },
    { id: event, at: nowIso() },
  );
  if (
    !database.raw
      .prepare("SELECT 1 FROM audit_logs WHERE id=?")
      .get("audit_" + event)
  )
    throw new AppError("AUDIT_FAILED", "Internal server error", 500);
  let ended = false;
  function finish(result: "success" | "failed" | "canceled") {
    if (ended) return;
    ended = true;
    try {
      database.audit(
        {
          ...entry,
          result,
          metadata: { ...metadata, requestId: "audit_" + event },
        },
        { id: "end_audit_" + event, at: nowIso() },
      );
    } catch {
      // A missing result remains visible as unconfirmed, never as success.
      process.emitWarning(
        "Administrative download outcome could not be recorded",
      );
    }
  }
  let response: Response | undefined;
  try {
    response = await open();
    nextReview = 0;
    check();
    guardResponse({
      check,
      finish: (completed) => finish(completed ? "success" : "canceled"),
    });
    return response;
  } catch (error) {
    finish(signal.aborted ? "canceled" : "failed");
    await response?.body?.cancel().catch(() => {});
    throw error;
  }
}
