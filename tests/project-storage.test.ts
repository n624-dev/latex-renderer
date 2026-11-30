import { afterEach, beforeEach, expect, it } from "vitest";
import { rendererApiAuthoringTools } from "../packages/contracts/src/renderer-mcp-definitions.js";
import {
  ProjectDraftOperations,
  ProjectOperations,
  ProjectStorage,
  RendererDatabase,
} from "@latex-renderer/database";

const timestamp = "2026-11-29T00:00:00.000Z";
const actor = { type: "user", id: "owner", userId: "owner" };
const other = { type: "user", id: "other", userId: "other" };
let db: RendererDatabase;

beforeEach(() => {
  db = new RendererDatabase(":memory:");
  db.migrate();
  for (const { userId } of [actor, other]) {
    db.users.insertInvitation({
      id: userId,
      displayName: userId,
      role: "user",
      createdBy: "test",
      timestamp,
    });
  }
});
afterEach(() => db.close());

function addSource(digit: string, size: number, ownerUserId = actor.userId) {
  const id = `source_${digit.repeat(32)}`;
  db.sources.insertReserved({
    id,
    ownerUserId,
    size,
    sha256: digit.repeat(64),
    storageKey: `sources/${id}/source.zip`,
    timestamp,
    expiresAt: "2099-01-01T00:00:00.000Z",
  });
  db.raw
    .prepare("UPDATE sources SET status='ready',paths_json=? WHERE id=?")
    .run(JSON.stringify(["main.tex", "part.tex"]), id);
  return id;
}

function addRevision(
  projectId: string,
  sourceId: string,
  sequence: number,
  entrypoint = "main.tex",
) {
  const id = `revision_${sequence.toString(16).padStart(32, "0")}`;
  db.projects.insertRevision({
    id,
    projectId,
    sourceId,
    displayName: "Revision",
    originalFilename: "source.zip",
    entrypoint,
    timestamp,
  });
  return id;
}

it("counts archives once while identifying owner-visible revisions and Drafts that share them", () => {
  const projects = new ProjectOperations(db);
  const drafts = new ProjectDraftOperations(db);
  const storage = new ProjectStorage(db);
  const project = projects.create(actor, "Target").id;
  const sibling = projects.create(actor, "Sibling").id;
  const deleted = projects.create(actor, "Deleted").id;
  const foreign = projects.create(other, "Foreign").id;
  const shared = addSource("1", 10);
  const draftOnly = addSource("2", 5);
  const first = addRevision(project, shared, 1);
  const second = addRevision(project, shared, 2, "part.tex");
  const siblingRevision = addRevision(sibling, shared, 3);
  addRevision(deleted, shared, 4);
  // A malformed historical reference must never expose the other owner.
  addRevision(foreign, shared, 5);
  addRevision(project, addSource("3", 100, other.userId), 6);
  drafts.open(actor, project, first);
  drafts.open(actor, sibling, siblingRevision);
  db.drafts.putFile(project, {
    path: "extra.tex",
    source_id: draftOnly,
    source_path: "main.tex",
  });
  projects.delete(actor, deleted);

  const result = storage.usage(actor, project, 1000);
  expect(result.project).toMatchObject({
    sourceCount: 2,
    sourceBytes: 15,
    sourceAttributionTruncated: false,
  });
  expect(result.project.sourceAttribution).toEqual([
    {
      sourceId: shared,
      archiveBytes: 10,
      revisions: [
        { projectId: project, revisionId: first },
        { projectId: project, revisionId: second },
        { projectId: sibling, revisionId: siblingRevision },
      ].sort((a, b) => a.projectId.localeCompare(b.projectId)),
      draftProjectIds: [project, sibling].sort(),
      jobs: [],
    },
    {
      sourceId: draftOnly,
      archiveBytes: 5,
      revisions: [],
      draftProjectIds: [project],
      jobs: [],
    },
  ]);
  expect(result.user).toMatchObject({ sourceBytes: 15, totalBytes: 15 });
  expect(storage.usage(actor, sibling, 1000)).toMatchObject({
    project: { sourceCount: 1, sourceBytes: 10 },
    user: { sourceBytes: 15 },
  });
  const schema =
    rendererApiAuthoringTools().get_project_storage_usage.outputSchema;
  expect(
    schema.parse({
      success: true,
      operation: "get_project_storage_usage",
      result,
    }).result,
  ).toEqual(result);
});

it("attributes direct and pinned Job inputs, including an archive only held by a preview", () => {
  const projects = new ProjectOperations(db);
  const projectId = projects.create(actor, "Preview inputs").id;
  const shared = addSource("1", 10);
  const pinned = addSource("2", 5);
  const revisionId = addRevision(projectId, shared, 1);
  new ProjectDraftOperations(db).open(actor, projectId, revisionId);
  for (const path of ["part-a.tex", "part-b.tex"])
    db.drafts.putFile(projectId, {
      path,
      source_id: pinned,
      source_path: "part.tex",
    });
  const addJob = (
    digit: string,
    identity: typeof actor,
    status: string,
    sourceId: string,
  ) => {
    const id = `job_${digit.repeat(32)}`;
    const principal = db.webPrincipals.ensure(identity.userId);
    db.jobs.insertReserved({
      id,
      userId: identity.userId,
      serviceAccountId: principal.service_account_id,
      apiKeyId: principal.api_key_id,
      rendererVersion: "test",
      sourceSize: 10,
      sourceSha256: "1".repeat(64),
      reservedOutputBytes: 0,
      sourceId,
      timestamp,
    });
    db.raw.prepare("UPDATE jobs SET status=? WHERE id=?").run(status, id);
    return id;
  };
  const complete = addJob("1", actor, "succeeded", shared);
  const preview = addJob("2", actor, "running", shared);
  addJob("3", actor, "expired", shared);
  addJob("4", actor, "deleted", shared);
  addJob("5", other, "running", shared);
  db.drafts.attachRender(preview, projectId, 1, null);
  db.raw
    .prepare("DELETE FROM project_draft_files WHERE source_id=?")
    .run(pinned);

  const storage = new ProjectStorage(db);
  expect(storage.usage(actor, projectId, 1000).project).toMatchObject({
    sourceCount: 2,
    sourceBytes: 15,
    sourceAttribution: [
      {
        sourceId: shared,
        jobs: [
          { jobId: preview, kind: "draft_input" },
          { jobId: complete, kind: "source" },
          { jobId: preview, kind: "source" },
        ],
      },
      {
        sourceId: pinned,
        draftProjectIds: [],
        revisions: [],
        jobs: [{ jobId: preview, kind: "draft_input" }],
      },
    ],
  });
  db.raw
    .prepare("UPDATE jobs SET status='succeeded',lease_owner='worker' WHERE id=?")
    .run(preview);
  expect(storage.usage(actor, projectId, 1000).project.sourceCount).toBe(2);

  const otherProject = projects.create(actor, "Cleanup selection").id;
  const oldRevision = addRevision(otherProject, shared, 2);
  addRevision(otherProject, addSource("3", 5), 3);
  const selection = [oldRevision];
  const plan = storage.cleanupPlan(actor, otherProject, selection);
  expect(
    storage.applyCleanup(actor, otherProject, selection, plan.planHash),
  ).toMatchObject({
    removed: selection,
    retainedSources: [
      {
        sourceId: shared,
        reasons: [
          "revision_reference",
          "draft_reference",
          "job_reference",
          "draft_input_reference",
          "job_lease",
          "source_expiry",
        ],
      },
    ],
  });
  db.raw.prepare("UPDATE jobs SET lease_owner=NULL WHERE id=?").run(preview);
  expect(storage.usage(actor, projectId, 1000).project).toMatchObject({
    sourceCount: 1,
    sourceBytes: 10,
    sourceAttribution: [
      {
        sourceId: shared,
        jobs: [
          { jobId: complete, kind: "source" },
          { jobId: preview, kind: "source" },
        ],
      },
    ],
  });
});

it("keeps source totals complete when the reference list is capped", () => {
  const project = new ProjectOperations(db).create(actor, "Long history").id;
  const shared = addSource("1", 10);
  for (let number = 0; number <= 1000; number++)
    addRevision(project, shared, number, `file-${number}.tex`);
  addRevision(project, addSource("2", 5), 1001);
  const { project: usage } = new ProjectStorage(db).usage(actor, project, 1000);
  expect(usage).toMatchObject({
    sourceCount: 2,
    sourceBytes: 15,
    sourceAttributionTruncated: true,
  });
  expect(usage.sourceAttribution).toHaveLength(1);
  expect(usage.sourceAttribution[0]?.revisions).toHaveLength(1000);
});

it("separates artifact and reservation bytes while preserving account quota accounting", () => {
  const project = new ProjectOperations(db).create(actor, "Jobs").id;
  const sourceId = addSource("1", 10);
  const revision = addRevision(project, sourceId, 1);
  const principal = db.webPrincipals.ensure(actor.userId);
  const insertJob = (
    id: string,
    status: string,
    output: number,
    reserved: number,
    projectRevisionId?: string,
    archiveId?: string,
  ) => {
    db.jobs.insertReserved({
      id,
      userId: actor.userId,
      serviceAccountId: principal.service_account_id,
      apiKeyId: principal.api_key_id,
      rendererVersion: "test",
      sourceSize: archiveId === undefined ? 4 : 10,
      sourceSha256: "1".repeat(64),
      timestamp,
      reservedOutputBytes: reserved,
      ...(archiveId === undefined ? {} : { sourceId: archiveId }),
      ...(projectRevisionId === undefined ? {} : { projectRevisionId }),
    });
    db.raw
      .prepare("UPDATE jobs SET status=?,output_size=? WHERE id=?")
      .run(status, output, id);
  };
  insertJob("active", "running", 12, 30, revision, sourceId);
  insertJob("draft", "running", 21, 20, undefined, sourceId);
  db.drafts.attachRender("draft", project, 1, null);
  insertJob("complete", "succeeded", 7, 30, revision, sourceId);
  insertJob("expired", "expired", 11, 30, revision, sourceId);
  insertJob("legacy", "succeeded", 3, 30);
  db.artifacts.insert({
    id: "pdf",
    job_id: "complete",
    type: "pdf",
    relative_path: "result.pdf",
    size: 7,
    sha256: "1".repeat(64),
    created_at: timestamp,
  });
  db.raw
    .prepare(
      "INSERT INTO job_preview_documents VALUES ('complete','pdf',?,2,'test',?)",
    )
    .run("1".repeat(64), timestamp);
  db.raw
    .prepare(
      `INSERT INTO job_preview_requests(job_id,page,status,reserved_bytes,created_at,updated_at)
    VALUES ('complete',1,'running',5,?,?),('complete',2,'queued',0,?,?)`,
    )
    .run(timestamp, timestamp, timestamp, timestamp);
  db.settings.upsert("max_user_storage_bytes", 500, actor.id, timestamp);
  db.raw
    .prepare("INSERT INTO source_trees VALUES ('tree','identity',?,?,'ready',9,'{}',?,?,?)")
    .run(sourceId, actor.userId, timestamp, timestamp, timestamp);

  const result = new ProjectStorage(db).usage(actor, project, 1000);
  expect(result.project).toMatchObject({
    outputBytes: 40,
    reservedOutputBytes: 18,
    previewReservationBytes: 5,
  });
  expect(result.user).toMatchObject({
    sourceBytes: 10,
    outputBytes: 54,
    reservedOutputBytes: 18,
    legacyJobSourceBytes: 4,
    jobAndReservationBytes: 76,
    previewReservationBytes: 5,
    totalBytes: 91,
    quotaUsedBytes: 100,
    quotaBytes: 500,
  });
  expect(db.jobs.storageUsageForUser(actor.userId)).toBe(100);
});

it("invalidates a cleanup plan when a retaining revision changes without changing the count", () => {
  const projects = new ProjectOperations(db);
  const storage = new ProjectStorage(db);
  const project = projects.create(actor, "Target").id;
  const sibling = projects.create(actor, "Sibling").id;
  const shared = addSource("1", 10);
  const selected = addRevision(project, shared, 1);
  const latest = addRevision(project, addSource("2", 20), 2);
  addRevision(sibling, shared, 3);
  const selection = [selected];
  const before = storage.cleanupPlan(actor, project, selection);

  projects.delete(actor, sibling);
  const replacement = projects.create(other, "Other owner").id;
  const retainingRevision = addRevision(replacement, shared, 4);
  // Even a malformed cross-owner reference must keep the archive in GC.
  const after = storage.cleanupPlan(actor, project, selection);
  expect(after.entries).toEqual([
    {
      revisionId: selected,
      sourceId: shared,
      reasons: [],
      sourceBytes: 10,
      references: 2,
    },
  ]);
  expect(after.entries).toEqual(before.entries);
  expect(after.estimatedSourceBytes).toBe(0);
  expect(after.planHash).not.toBe(before.planHash);
  expect(JSON.stringify(after)).not.toContain(replacement);
  expect(JSON.stringify(after)).not.toContain(retainingRevision);
  expect(() =>
    storage.applyCleanup(actor, project, selection, before.planHash),
  ).toThrow(expect.objectContaining({ code: "REVISION_CLEANUP_CHANGED" }));
  expect(db.projects.revisionOwned(selected, actor.userId)?.id).toBe(selected);

  expect(
    storage.applyCleanup(actor, project, selection, after.planHash),
  ).toEqual({
    projectId: project,
    removed: selection,
    estimatedSourceBytes: 0,
    retainedSources: [
      { sourceId: shared, reasons: ["revision_reference", "source_expiry"] },
    ],
  });
  expect(db.projects.latestRevision(project)?.id).toBe(latest);
  expect(db.projects.revisionOwned(retainingRevision, other.userId)?.id).toBe(
    retainingRevision,
  );
  expect(db.sources.markDeleting(shared, timestamp)).toBe(0);
});

it("rolls back a mixed selection when protection changes or a delete fails", () => {
  const project = new ProjectOperations(db).create(actor, "Target").id;
  const storage = new ProjectStorage(db);
  const source = addSource("1", 10);
  const first = addRevision(project, source, 1);
  const second = addRevision(project, source, 2, "part.tex");
  const latest = addRevision(project, addSource("2", 20), 3);
  const selection = [second, first];
  const before = storage.cleanupPlan(actor, project, selection);
  expect(before.estimatedSourceBytes).toBe(10);
  storage.protect(actor, project, second, true);
  expect(() =>
    storage.applyCleanup(actor, project, selection, before.planHash),
  ).toThrow(expect.objectContaining({ code: "REVISION_CLEANUP_CHANGED" }));
  const protectedPlan = storage.cleanupPlan(actor, project, selection);
  expect(
    protectedPlan.entries.find(({ revisionId }) => revisionId === second)
      ?.reasons,
  ).toEqual(["protected"]);
  expect(() =>
    storage.applyCleanup(actor, project, selection, protectedPlan.planHash),
  ).toThrow(
    expect.objectContaining({
      code: "REVISION_CLEANUP_PROTECTED",
      details: {
        cleanupRetention: {
          retainedRevisions: [
            { revisionId: first, reasons: ["selection_protected"] },
            { revisionId: second, reasons: ["protected"] },
          ],
          retainedSources: [
            {
              sourceId: source,
              reasons: ["revision_reference", "source_expiry"],
            },
          ],
        },
      },
    }),
  );
  expect(db.projects.revisionCount(project)).toBe(3);

  storage.protect(actor, project, second, false);
  db.raw.exec(`
    CREATE TRIGGER fail_cleanup BEFORE DELETE ON project_revisions
    WHEN OLD.revision_number=2 BEGIN SELECT RAISE(ABORT, 'fixture deletion failure'); END;
  `);
  expect(() =>
    storage.applyCleanup(actor, project, selection, before.planHash),
  ).toThrow("fixture deletion failure");
  expect(db.projects.revisionCount(project)).toBe(3);
  expect(storage.cleanupStatus(actor, project, before.planHash)).toEqual({
    cleanup: null,
  });

  db.raw.exec("DROP TRIGGER fail_cleanup");
  const result = storage.applyCleanup(
    actor,
    project,
    selection,
    before.planHash,
  );
  expect(result.removed).toEqual([first, second]);
  expect(
    storage.applyCleanup(actor, project, selection, before.planHash),
  ).toEqual(result);
  expect(storage.cleanupStatus(actor, project, before.planHash)).toEqual({
    cleanup: result,
  });
  expect(db.projects.revisionCount(project)).toBe(1);
  expect(db.projects.latestRevision(project)?.id).toBe(latest);
  expect(db.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
});
