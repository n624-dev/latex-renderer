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
    },
    {
      sourceId: draftOnly,
      archiveBytes: 5,
      revisions: [],
      draftProjectIds: [project],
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
    quotaBytes: 500,
  });
  expect(db.jobs.storageUsageForUser(actor.userId)).toBe(91);
});
