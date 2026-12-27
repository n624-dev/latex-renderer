import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import type { RetentionCleanup } from "@latex-renderer/contracts";
import { AppError, newId, nowIso, sha256Hex } from "@latex-renderer/shared";
import { withBackupProtection } from "../../../deploy/scripts/backup-source-protection.mjs";
import type { RendererDatabase } from "./index.js";
import type { ProjectActor } from "./project-operations.js";
import {
  artifactRetentionExpiresAt,
  jobArtifactStartSql,
  jobIsFinalSql,
} from "./artifact-availability.js";
import { retentionFor } from "./retention.js";
import { applyJobHours } from "./job-output-retention.js";
import { artifactStoragePath } from "./repositories/artifacts.js";
import {
  assertSourceWritable,
  sourceReferenceSetsSql,
  sourceStoragePath,
  sourceExpirySql,
} from "./source-lifecycle.js";
import { userJobSql } from "./user-visible.js";

type Request = {
  cursor?: string | undefined;
  planHash?: string | undefined;
} & (
  | {
      kind: "outputs" | "sources";
      userId?: string | undefined;
      reason?: string | undefined;
      role: "owner" | "admin";
    }
  | { kind: "project"; projectId: string; policy: () => unknown }
);
type Entry = RetentionCleanup["entries"][number];
const batchSize = 25;
const conflict = () =>
  new AppError(
    "RETENTION_CHANGED",
    "Review the current retention plan again",
    409,
  );

// Count only indexed, present, single-link files. Cleanup measures again
// after claiming the item, before removing its files.
export function collectionFiles(
  db: DatabaseSync,
  root: string | undefined,
  id: string,
  storageKey?: string,
) {
  const digest = createHash("sha256");
  let bytes = 0;
  const measure = (path: string, size: number) => {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    digest.update(
      JSON.stringify([
        stat?.dev,
        stat?.ino,
        stat?.size,
        stat?.mtimeMs,
        stat?.nlink,
      ]),
    );
    if (stat?.isFile() && stat.nlink === 1 && stat.size === size) bytes += size;
  };
  if (storageKey !== undefined) {
    const source = db.prepare("SELECT size FROM sources WHERE id=?").get(id);
    if (root && source)
      measure(sourceStoragePath(root, storageKey), Number(source.size));
  } else {
    for (const file of db
      .prepare(
        "SELECT * FROM artifacts WHERE job_id=? ORDER BY relative_path,id",
      )
      .iterate(id)) {
      digest.update(JSON.stringify(file));
      if (root && file.storage_available)
        measure(
          artifactStoragePath(root, {
            job_id: id,
            relative_path: String(file.relative_path),
            storage_generation: file.storage_generation as number | null,
          }),
          Number(file.size),
        );
    }
  }
  return { bytes, identity: digest.digest("hex") };
}

// The caller has synced the removal and is committing the retirement.
export function recordCollection(
  db: DatabaseSync,
  kind: "job" | "source",
  id: string,
  receipt: {
    actorType: string;
    actorId: string;
    planHash: string;
    reason: string;
    freedBytes: number;
  },
) {
  const { actorType, actorId, ...metadata } = receipt;
  db.prepare(
    `INSERT INTO audit_logs(id,actor_type,actor_id,action,target_type,target_id,result,metadata_json,created_at)
    VALUES (?,?,?,?,?,?,?,?,?)`,
  ).run(
    newId("audit"),
    actorType,
    actorId,
    "retention.collected",
    kind,
    id,
    "success",
    JSON.stringify({ ...metadata, count: 1 }),
    nowIso(),
  );
  db.prepare(
    kind === "job"
      ? "UPDATE jobs SET reviewed_cleanup=NULL WHERE id=?"
      : "UPDATE sources SET reviewed_cleanup=NULL WHERE id=?",
  ).run(id);
}

function jobs(
  db: RendererDatabase,
  projectId: string | null,
  userId: string | null,
  cursor: string,
  now: string,
) {
  return db.raw
    .prepare(
      `SELECT j.id,j.user_id userId,u.role,j.status,j.updated_at,j.project_revision_id,j.source_id,
    j.completed_at,j.queued_at,j.output_size,j.source_sha256,j.lease_generation,j.retention_revision,j.retention_overridden,j.artifact_retention_hours hours,j.artifact_origin origin,
    j.auxiliary_retention_hours,j.log_retention_hours,j.lease_owner,j.lease_expires_at,
    (SELECT json_array(o.pdf_status,o.svg_status,o.svg_generation) FROM job_output_stages o WHERE o.job_id=j.id) stages,
    ${jobArtifactStartSql} started,${jobIsFinalSql} final,
    (SELECT json_array(k.kept_at,k.reason,k.policy_id) FROM project_kept_jobs k WHERE k.job_id=j.id) held,
    (SELECT json_group_array(v.id ORDER BY v.id) FROM project_pdf_reviews v WHERE v.job_id=j.id) reviews,
    (SELECT json_group_array(json_array(l.id,l.expires_at,l.artifact_id) ORDER BY l.id) FROM artifact_download_leases l WHERE l.job_id=j.id AND l.expires_at>:now) downloads,
    EXISTS(SELECT 1 FROM pdf_inspections i WHERE i.job_id=j.id AND i.status IN ('queued','running'))
    OR EXISTS(SELECT 1 FROM job_preview_requests p WHERE p.job_id=j.id AND p.status IN ('queued','running'))
    OR EXISTS(SELECT 1 FROM job_preview_variants p WHERE p.job_id=j.id AND p.status IN ('queued','running')) busy
    FROM jobs j JOIN users u ON u.id=j.user_id
    WHERE j.id>:cursor AND (:userId IS NULL OR j.user_id=:userId)
    AND j.deletion_status='retained' AND ${userJobSql("j")}
    AND NOT EXISTS(SELECT 1 FROM job_draft_inputs d WHERE d.job_id=j.id)
    AND ((:projectId IS NULL AND j.project_revision_id IS NULL) OR j.project_revision_id IN
      (SELECT id FROM project_revisions WHERE project_id=:projectId))
    AND (j.status IN ('queued','validating','running') OR EXISTS(SELECT 1 FROM artifacts a WHERE a.job_id=j.id))
    ORDER BY j.id LIMIT :limit`,
    )
    .all({ cursor, userId, projectId, now, limit: batchSize + 1 });
}

function sources(
  db: RendererDatabase,
  userId: string | null,
  cursor: string,
  now: string,
) {
  return db.raw
    .prepare(
      `SELECT s.id,s.owner_user_id userId,u.role,s.sha256,s.size,s.storage_key,s.updated_at,
    s.expires_at,s.render_retained_until,s.render_origin origin,s.upload_lease_owner,s.upload_lease_expires_at,s.deletion_origin,${sourceExpirySql("s")} deadline,
    ${sourceReferenceSetsSql("s")} refs,
    (SELECT json_group_array(json_array(l.id,l.expires_at) ORDER BY l.id) FROM source_download_leases l WHERE l.source_id=s.id AND l.expires_at>:now) downloads,
    (SELECT json_group_array(json_array(r.id,r.expires_at) ORDER BY r.id) FROM source_refs r WHERE r.source_id=s.id AND r.expires_at>:now AND r.revoked_at IS NULL) tickets
    FROM sources s JOIN users u ON u.id=s.owner_user_id
    WHERE s.id>:cursor AND (:userId IS NULL OR s.owner_user_id=:userId)
    AND s.purpose='user' AND s.status='ready' AND s.deletion_status='retained'
    AND s.render_retained_until IS NOT NULL ORDER BY s.id LIMIT :limit`,
    )
    .all({ userId, cursor, now, limit: batchSize + 1 });
}

function review(
  db: RendererDatabase,
  actor: ProjectActor,
  scope: Request,
  root: string | undefined,
  backups: ReadonlySet<string> | null,
  at: string,
  now: string,
  policy: unknown,
) {
  const project = scope.kind === "project";
  const userId = project ? actor.userId : (scope.userId ?? null);
  const cursor = scope.cursor ?? "";
  const rows =
    scope.kind === "sources"
      ? sources(db, userId, cursor, now)
      : jobs(db, project ? scope.projectId : null, userId, cursor, now);
  const state = createHash("sha256").update(JSON.stringify([policy, rows]));
  const changes = new Map<string, number>();
  const entries: Entry[] = [];
  let estimatedReleaseBytes = 0,
    expiresNow = 0;
  for (const row of rows.slice(0, batchSize)) {
    const id = String(row.id),
      owner = String(row.userId);
    const files = collectionFiles(
      db.raw,
      root,
      id,
      scope.kind === "sources" ? String(row.storage_key) : undefined,
    );
    const reasons: string[] = [];
    if (!project && scope.role !== "owner" && row.role === "owner")
      reasons.push("owner_required");
    if (!backups) reasons.push("backup_check_pending");
    else if (backups.has(id)) reasons.push("backup_protection");
    if (row.downloads !== "[]") reasons.push("download_lease");
    const [outputs, , sourceHours, , , , , outputOrigin, sourceOrigin] =
      db.jobs.newJobRetention(owner);
    const hours = scope.kind === "sources" ? sourceHours : outputs;
    if (hours === null || sourceOrigin === null) throw conflict();
    state.update(
      JSON.stringify([
        files,
        hours,
        db.settings.get(
          scope.kind === "sources"
            ? "source_retention_hours"
            : "artifact_retention_hours",
        ),
        [...db.settings.userRetention(owner)],
      ]),
    );
    let current: string | null = null,
      proposed: string | null = null;
    let currentOrigin = typeof row.origin === "string" ? row.origin : null;
    let proposedOrigin: string | null = project ? "project" : outputOrigin;
    if (scope.kind === "sources") {
      const sets = JSON.parse(String(row.refs)) as string[][];
      const kinds = [
        "revision_reference",
        "draft_reference",
        "job_reference",
        "draft_input_reference",
      ];
      sets.forEach((ids, i) => {
        if (ids.length) reasons.push(kinds[i] ?? "job_reference");
      });
      if (row.upload_lease_owner) reasons.push("job_lease");
      if (row.tickets !== "[]") reasons.push("source_reference");
      current = String(row.deadline);
      proposed = String(row.expires_at);
      // The orphan deadline is the floor even under a shorter user policy.
      if (current === proposed) currentOrigin = "host";
      proposedOrigin = "host";
      let evidence = proposed;
      // Reconstruct the maximum from each admission, never granting a
      // shorter-lived use more time. Missing history cannot authorize deletion.
      for (const use of db.raw
        .prepare(
          `SELECT id,user_id,queued_at,source_retention_hours,source_origin,status,lease_owner
        FROM jobs WHERE source_id=? ORDER BY id`,
        )
        .iterate(id)) {
        state.update(JSON.stringify(use));
        if (
          use.lease_owner ||
          ["reserved", "uploading", "queued", "validating", "running"].includes(
            String(use.status),
          )
        ) {
          if (!reasons.includes("job_lease")) reasons.push("job_lease");
        }
        if (use.user_id !== owner) {
          if (!reasons.includes("job_reference")) reasons.push("job_reference");
          continue;
        }
        if (!use.queued_at || !use.source_retention_hours) continue;
        const start = String(use.queued_at),
          old = Number(use.source_retention_hours);
        const until = artifactRetentionExpiresAt(start, old);
        if (until > evidence) evidence = until;
        const shorter = artifactRetentionExpiresAt(start, Math.min(old, hours));
        if (shorter > proposed) {
          proposed = shorter;
          // A shorter historical admission keeps its own origin.
          proposedOrigin =
            old > hours
              ? sourceOrigin
              : typeof use.source_origin === "string"
                ? use.source_origin
                : null;
        }
      }
      if (evidence < current) reasons.push("missing_history");
    } else {
      if (row.final) reasons.push("final");
      if (row.held) reasons.push("separate_hold");
      if (row.reviews !== "[]") reasons.push("pdf_review");
      if (
        row.busy ||
        row.lease_owner ||
        !["succeeded", "failed", "timeout", "canceled", "rejected"].includes(
          String(row.status),
        )
      )
        reasons.push("job_lease");
      if (!row.hours) reasons.push("missing_history");
      else if (!row.final && !row.held && !reasons.includes("job_lease")) {
        current = artifactRetentionExpiresAt(
          String(row.started),
          Number(row.hours),
        );
        proposed = project
          ? at
          : artifactRetentionExpiresAt(String(row.started), outputs);
      }
    }
    if (current && current <= now) reasons.push("expired");
    if (!reasons.length && (!proposed || !current || proposed >= current))
      reasons.push("unchanged");
    if (!reasons.length && proposed) {
      changes.set(id, hours);
      if (proposed <= now) {
        expiresNow++;
        estimatedReleaseBytes += files.bytes;
      }
    }
    if (reasons.length) {
      proposed = current;
      proposedOrigin = currentOrigin;
    }
    entries.push({
      id,
      userId: owner,
      bytes: files.bytes,
      currentExpiresAt: current,
      proposedExpiresAt: proposed,
      ...(current && {
        currentRetention: retentionFor(db, {
          kind: "original",
          deadline: current,
          origin: currentOrigin,
        }),
      }),
      ...(proposed && {
        proposedRetention: retentionFor(db, {
          kind: "original",
          deadline: proposed,
          origin: proposedOrigin,
        }),
      }),
      reasons,
    });
  }
  const impact = {
    entries,
    affectedUsers: [
      ...new Set(entries.filter((e) => !e.reasons.length).map((e) => e.userId)),
    ],
    changed: changes.size,
    expiresNow,
    estimatedReleaseBytes,
    freedBytes: 0,
    nextCursor: rows.length > batchSize ? (entries.at(-1)?.id ?? null) : null,
  };
  return {
    impact,
    changes,
    digest: state.update(JSON.stringify(impact)).digest("hex"),
  };
}

export function reviewExistingRetention(
  db: RendererDatabase,
  actor: ProjectActor,
  scope: Request,
  root: string | undefined,
): Promise<RetentionCleanup> {
  return withBackupProtection(
    process.env.BACKUP_SOURCE_COORDINATION_DIR,
    (backups) =>
      db.transaction(() => {
        assertSourceWritable(db);
        const now = nowIso();
        const project = scope.kind === "project";
        if (project && !db.projects.getOwned(scope.projectId, actor.userId))
          throw new AppError(
            "PROJECT_NOT_FOUND",
            "Project does not exist",
            404,
          );
        const policy = project ? scope.policy() : null;
        if (!project) {
          const admin = db.users.get(actor.userId);
          if (admin?.role !== scope.role || admin.status !== "active")
            throw new AppError(
              "ADMIN_FORBIDDEN",
              "Admin access is not permitted",
              403,
            );
          if (scope.userId) {
            const user = db.users.get(scope.userId);
            if (!user)
              throw new AppError("USER_NOT_FOUND", "User does not exist", 404);
            if (user.role === "owner" && scope.role !== "owner")
              throw new AppError(
                "OWNER_REQUIRED",
                "Only an owner can perform this operation",
                403,
              );
          }
        }
        const target = project ? scope.projectId : (scope.userId ?? "server");
        const binding = [
          actor.type,
          actor.id,
          actor.userId,
          actor.jobReader,
          scope.kind,
          project ? null : scope.role,
          target,
          scope.cursor,
          project ? null : scope.userId,
        ];
        const reason = project ? "project.cleanup" : scope.reason;
        const requestHash = sha256Hex(JSON.stringify([binding, reason]));
        const key = scope.planHash ?? sha256Hex(newId("plan"));
        const identity = {
          actorType: actor.type,
          actorId: actor.id,
          keyHash: key,
          resourceId: target,
          responseCode: 200,
          createdAt: now,
        };
        const receipt = (operation: string) =>
          db.security.idempotency(actor.type, actor.id, operation, key, now);
        if (scope.planHash) {
          if (!reason)
            throw new AppError(
              "INVALID_REQUEST",
              "Request body is invalid",
              400,
            );
          const replay = receipt("retention.apply");
          if (replay?.response_json) {
            if (replay.request_hash !== requestHash)
              throw new AppError(
                "IDEMPOTENCY_CONFLICT",
                "Idempotency-Key was reused with a different request",
                409,
              );
            return JSON.parse(replay.response_json) as RetentionCleanup;
          }
        }
        const plan = scope.planHash ? receipt("retention.plan") : undefined;
        if (scope.planHash && !plan) throw conflict();
        const at = plan?.response_json
          ? (JSON.parse(plan.response_json) as string)
          : now;
        const expiresAt =
          plan?.expires_at ??
          new Date(Date.parse(at) + 15 * 60_000).toISOString();
        const { impact, changes, digest } = review(
          db,
          actor,
          scope,
          root,
          backups,
          at,
          now,
          policy,
        );
        const fingerprint = sha256Hex(JSON.stringify([binding, digest]));
        const result = { ...impact, applied: !!plan, planHash: key, expiresAt };
        if (!plan) {
          db.security.insertIdempotency({
            ...identity,
            operation: "retention.plan",
            requestHash: fingerprint,
            responseJson: JSON.stringify(at),
            expiresAt,
          });
          return result;
        }
        if (plan.request_hash !== fingerprint || expiresAt <= nowIso())
          throw conflict();
        const tracking = JSON.stringify({
          planHash: key,
          actorType: actor.type,
          actorId: actor.id,
          reason,
        });
        for (const entry of impact.entries) {
          const hours = changes.get(entry.id);
          if (hours === undefined) continue;
          if (!entry.proposedRetention) throw conflict();
          if (scope.kind === "sources") {
            db.raw
              .prepare(
                "UPDATE sources SET render_retained_until=?,render_origin=?,reviewed_cleanup=? WHERE id=?",
              )
              .run(
                entry.proposedExpiresAt,
                entry.proposedRetention.origin === "unknown"
                  ? null
                  : entry.proposedRetention.origin,
                tracking,
                entry.id,
              );
          } else {
            if (project) {
              if (db.jobs.markDeleting(entry.id, now) !== 1) throw conflict();
            } else {
              if (!entry.currentExpiresAt || !entry.proposedExpiresAt)
                throw conflict();
              applyJobHours(
                db,
                {
                  jobId: entry.id,
                  currentExpiresAt: entry.currentExpiresAt,
                  proposedExpiresAt: entry.proposedExpiresAt,
                  proposedRetention: entry.proposedRetention,
                  expiresNow: entry.proposedExpiresAt <= now,
                },
                hours,
                false,
                newId("policy"),
              );
            }
            db.raw
              .prepare("UPDATE jobs SET reviewed_cleanup=? WHERE id=?")
              .run(tracking, entry.id);
          }
        }
        const { entries, ...summary } = result;
        db.audit({
          actorType: actor.type,
          actorId: actor.id,
          action: "retention.applied",
          ...(project
            ? { targetType: "project", targetId: scope.projectId }
            : scope.userId
              ? { targetType: "user", targetId: scope.userId }
              : { targetType: "system", targetId: "server" }),
          result: "success",
          metadata: {
            ...summary,
            kind: scope.kind,
            reason,
            skipped: entries.length - changes.size,
            ids: [...changes.keys()],
          },
        });
        db.security.insertIdempotency({
          ...identity,
          operation: "retention.apply",
          requestHash,
          responseJson: JSON.stringify(result),
          expiresAt: new Date(Date.parse(now) + 86_400_000).toISOString(),
        });
        return result;
      }),
  );
}
