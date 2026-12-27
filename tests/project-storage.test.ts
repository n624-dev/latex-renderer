import { afterEach, beforeEach, expect, it } from "vitest";
import {
  legacyProjectStorageUsage,
  rendererApiAuthoringTools,
} from "../packages/contracts/src/renderer-mcp-definitions.js";
import {
  assertUserStorageQuota,
  ProjectDraftOperations,
  ProjectOperations,
  ProjectOutputRetention,
  ProjectStorage,
  RendererDatabase,
  retentionFor,
} from "@latex-renderer/database";
import { expectLegacyStorageOutput } from "./helpers/storage-diagnostics.js";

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

it("charges retained bytes to the same account limit used for reservations and storage views", () => {
  const storage = new ProjectStorage(db);
  const project = new ProjectOperations(db).create(actor, "Storage").id;
  const limit = 100 * 1024 ** 2;
  addSource("1", limit + 1);
  db.settings.setUserLimit(
    actor.userId,
    "max_user_storage_bytes",
    limit,
    false,
  );
  db.settings.setUserLimit(actor.userId, "max_user_active_jobs", 2, false);
  const host = 2 * limit;
  const quota = { quotaBytes: limit, quotaUsedBytes: limit + 1 };
  expect(storage.account(actor, host, 0, undefined, 10)).toMatchObject({
    ...quota,
    activeJobs: { used: 0, limit: 2 },
  });
  expect(storage.usage(actor, project, host).user).toMatchObject(quota);
  expect(storage.account(other, host, 0, undefined, 10)).toMatchObject({
    quotaBytes: host,
    quotaUsedBytes: 0,
    activeJobs: { used: 0, limit: 20 },
  });
  expect(db.jobs.storageHeadroomForUser(actor.userId, host)).toBe(-1);
  expect(() => assertUserStorageQuota(db, actor.userId, host, 1)).toThrow(
    expect.objectContaining({ code: "USER_STORAGE_QUOTA" }),
  );
  db.settings.setUserLimit(
    actor.userId,
    "max_user_storage_bytes",
    undefined,
    false,
  );
  expect(db.jobs.storageHeadroomForUser(actor.userId, host)).toBe(limit - 1);
});

it("pages storage results through time ties and binds each cursor to its order", () => {
  const storage = new ProjectStorage(db);
  const earlier = "2026-11-28T00:00:00.000Z";
  for (const [id, createdAt, size, owner] of [
    ["a", timestamp, 30, actor],
    ["b", earlier, 10, actor],
    ["c", timestamp, 20, actor],
    ["d", earlier, 0, actor],
    ["e", timestamp, 40, other],
  ] as const) {
    const principal = db.webPrincipals.ensure(owner.userId);
    db.jobs.insertReserved({
      id,
      userId: owner.userId,
      serviceAccountId: principal.service_account_id,
      apiKeyId: principal.api_key_id,
      rendererVersion: "test",
      sourceSize: 10,
      sourceSha256: "1".repeat(64),
      timestamp: createdAt,
      reservedOutputBytes: 50,
    });
    db.raw
      .prepare("UPDATE jobs SET status='succeeded',output_size=? WHERE id=?")
      .run(size, id);
  }

  const orders = ["size", "newest", "oldest"] as const;
  const expected = {
    size: ["a", "c", "b"],
    newest: ["c", "a", "b"],
    oldest: ["b", "a", "c"],
  };
  expect(storage.results(actor, undefined, 1)).toEqual(
    storage.results(actor, undefined, 1, "size"),
  );
  for (const sort of orders) {
    let cursor: string | undefined;
    for (const [index, id] of expected[sort].entries()) {
      const page = storage.results(actor, cursor, 1, sort);
      expect(page.items.map((item) => item.id)).toEqual([id]);
      expect(page.hasMore).toBe(index < 2);
      if (!page.hasMore) {
        expect(page.nextCursor).toBeNull();
        break;
      }
      if (!page.nextCursor) throw new Error("Missing storage cursor");
      cursor = page.nextCursor;
      for (const wrong of orders)
        if (wrong !== sort)
          expect(() => storage.results(actor, cursor, 1, wrong)).toThrow(
            expect.objectContaining({ code: "INVALID_CURSOR" }),
          );
    }
  }
});

it("matches only the owner’s live revisions and draft references, once per Source", () => {
  const projects = new ProjectOperations(db);
  const target = projects.create(actor, "Research").id;
  const foreign = projects.create(other, "Private").id;
  const removed = projects.create(actor, "Deleted").id;
  const shared = addSource("1", 10);
  const draft = addSource("2", 5);
  const first = addRevision(target, shared, 1);
  addRevision(target, shared, 2, "part.tex");
  addRevision(foreign, shared, 3);
  addRevision(removed, shared, 4);
  new ProjectDraftOperations(db).open(actor, target, first);
  db.drafts.putFile(target, {
    path: "extra.tex",
    source_id: draft,
    source_path: "main.tex",
  });
  projects.delete(actor, removed);
  db.raw.exec("UPDATE sources SET one_off_download=1");
  const search = (project: string, cursor?: string) =>
    db.sources.listOneOffDownloads(actor.userId, timestamp, {
      limit: 1,
      project,
      cursor,
    });
  const page = search("search");
  expect(page.items).toMatchObject([{ id: draft }]);
  expect(
    page.items.map((evidence) =>
      retentionFor(db, {
        kind: "source",
        id: evidence.id,
        evidence,
      }),
    ),
  ).toMatchObject([{ state: "none", deadline: null, reasons: ["revision"] }]);
  expect(search("search", page.nextCursor ?? "")).toMatchObject({
    items: [{ id: shared }],
    hasMore: false,
  });
  for (const query of [foreign, "private", removed, "deleted"])
    expect(search(query).items).toEqual([]);
});

it("freezes the default mode at creation and respects a per-user ban", () => {
  const projects = new ProjectOperations(db),
    retention = new ProjectOutputRetention(db);
  const original = projects.create(actor, "Original").id;
  db.settings.upsert("project_output_mode", 4, "test", timestamp);
  const latest = projects.create(actor, "New").id;
  expect(retention.get(actor, latest)).toMatchObject({
    mode: "latest",
    pinningAllowed: true,
  });
  db.settings.setUserRetention(
    actor.userId,
    "allow_project_artifact_pinning",
    0,
  );
  const restricted = projects.create(actor, "Restricted").id;
  db.settings.delete("project_output_mode");
  expect(retention.get(actor, original).mode).toBe("final");
  expect(retention.get(actor, latest)).toMatchObject({
    mode: "latest",
    pinningAllowed: false,
  });
  expect(retention.get(actor, restricted).mode).toBe("timed");
});

it("a user allowance cannot override a server ban at project creation", () => {
  const projects = new ProjectOperations(db);
  const retention = new ProjectOutputRetention(db);
  const permission = "allow_project_artifact_pinning";
  db.settings.upsert("project_output_mode", 3, "test", timestamp);
  db.settings.setUserRetention(actor.userId, permission, 1);
  const allowed = projects.create(actor, "Allowed").id;
  expect(retention.get(actor, allowed)).toMatchObject({
    mode: "individual",
    pinningAllowed: true,
  });
  db.settings.upsert(permission, 0, "test", timestamp);
  const blocked = projects.create(actor, "Server ban").id;
  expect(retention.get(actor, blocked)).toMatchObject({
    mode: "timed",
    pinningAllowed: false,
  });
  expect(retention.get(actor, allowed).mode).toBe("individual");
});

it("counts missing path indexes only once across sparse pages and full result pages", () => {
  const live = new ProjectOperations(db).create(actor, "Research").id;
  const ids = ["1", "2", "3", "4", "5"].map((digit) => addSource(digit, 5));
  ids.forEach((id, index) => addRevision(live, id, index + 1));
  addSource("6", 5);
  addSource("7", 5, other.userId);
  db.raw.exec(
    "UPDATE sources SET one_off_download=1; UPDATE sources SET paths_json=NULL WHERE substr(id,-1) NOT IN ('2','4')",
  );
  const search = (cursor?: string) =>
    db.sources.listOneOffDownloads(actor.userId, timestamp, {
      project: "search",
      fileName: "main",
      limit: 1,
      cursor,
    });
  const first = search();
  expect(first).toMatchObject({
    items: [{ id: ids[3] }],
    skippedFileNameCount: 1,
    hasMore: true,
  });
  expect(search(first.nextCursor ?? "")).toMatchObject({
    items: [{ id: ids[1] }],
    skippedFileNameCount: 2,
    hasMore: false,
  });
  const projectOnly = db.sources.listOneOffDownloads(actor.userId, timestamp, {
    project: live,
    limit: 10,
  });
  expect(projectOnly.items).toHaveLength(5);
  expect(projectOnly).not.toHaveProperty("skippedFileNameCount");
});

it("lists only inputs outside live projects as unassigned", () => {
  const projects = new ProjectOperations(db);
  const storage = new ProjectStorage(db);
  const live = projects.create(actor, "Live").id;
  const removed = projects.create(actor, "Removed").id;
  const attached = addSource("1", 10);
  const free = addSource("2", 5);
  const formerlyAttached = addSource("3", 7);
  addRevision(live, attached, 1);
  addRevision(removed, formerlyAttached, 2);
  projects.delete(actor, removed);
  db.raw.exec("UPDATE sources SET one_off_download=1");
  const page = db.sources.listOneOffDownloads(actor.userId, timestamp, {
    limit: 10,
    exclude: storage.projectSourceIds(actor),
  });
  expect(page.items.map(({ id }) => id).sort()).toEqual([
    free,
    formerlyAttached,
  ]);
  expect(storage.account(actor, 1000, 0, undefined, 10).unassigned.count).toBe(
    page.items.length,
  );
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
    .prepare(
      "UPDATE jobs SET status='succeeded',lease_owner='worker' WHERE id=?",
    )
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
  const activeJob = `job_${"1".repeat(32)}`;
  const draftJob = `job_${"2".repeat(32)}`;
  const completedJob = `job_${"3".repeat(32)}`;
  insertJob(activeJob, "running", 12, 30, revision, sourceId);
  insertJob(draftJob, "running", 21, 20, undefined, sourceId);
  db.drafts.attachRender(draftJob, project, 1, null);
  insertJob(completedJob, "succeeded", 7, 30, revision, sourceId);
  insertJob("expired", "expired", 11, 30, revision, sourceId);
  insertJob("deleted", "deleted", 13, 30, revision, sourceId);
  insertJob("legacy", "succeeded", 3, 30);
  const paths = ["章.tex"];
  const manifest = JSON.stringify({
    files: [{ path: paths[0], sha256: "1".repeat(64) }],
    truncated: false,
  });
  db.raw.prepare("UPDATE jobs SET input_file_hashes_json=?").run(manifest);
  const manifestBytes = Buffer.byteLength(manifest);
  const pathBytes = Buffer.byteLength(JSON.stringify(paths));
  db.artifacts.insert({
    id: "pdf",
    job_id: completedJob,
    type: "pdf",
    relative_path: "result.pdf",
    size: 7,
    sha256: "1".repeat(64),
    created_at: timestamp,
  });
  db.artifacts.recordSourceMap("pdf", "1".repeat(64), 123, paths);
  for (const status of ["expired", "deleted"]) {
    const artifactId = `pdf-${status}`;
    db.artifacts.insert({
      id: artifactId,
      job_id: status,
      type: "pdf",
      relative_path: "result.pdf",
      size: 7,
      sha256: "1".repeat(64),
      created_at: timestamp,
    });
    db.artifacts.recordSourceMap(artifactId, "1".repeat(64), 123, paths);
  }
  const smokeServiceAccountId = "service_smoke";
  const smokeKeyId = "key_smoke";
  db.serviceAccounts.insert({
    id: smokeServiceAccountId,
    ownerUserId: actor.userId,
    name: "Production smoke test",
    clientType: "ci",
    timestamp,
  });
  db.raw
    .prepare(
      "UPDATE service_accounts SET purpose='production-smoke' WHERE id=?",
    )
    .run(smokeServiceAccountId);
  db.apiKeys.insert({
    id: smokeKeyId,
    serviceAccountId: smokeServiceAccountId,
    name: "Production smoke test",
    prefix: "smoke",
    kind: "render",
    secretHash: "test",
    pepperId: "test",
    scopes: ["render:create"],
    createdAt: timestamp,
    createdBy: "test",
  });
  insertJob("smoke", "deleted", 0, 0, revision, sourceId);
  db.raw
    .prepare(
      "UPDATE jobs SET service_account_id=?,api_key_id=?,input_file_hashes_json=? WHERE id='smoke'",
    )
    .run(smokeServiceAccountId, smokeKeyId, manifest);
  db.raw
    .prepare(
      "INSERT INTO job_preview_documents(job_id,pdf_artifact_id,pdf_sha256,page_count,runtime_image,created_at) VALUES (?,'pdf',?,2,'test',?)",
    )
    .run(completedJob, "1".repeat(64), timestamp);
  db.raw
    .prepare(
      `INSERT INTO job_preview_requests(job_id,page,status,reserved_bytes,created_at,updated_at)
    VALUES (?,1,'running',5,?,?),(?,2,'queued',0,?,?)`,
    )
    .run(
      completedJob,
      timestamp,
      timestamp,
      completedJob,
      timestamp,
      timestamp,
    );
  db.raw
    .prepare(
      "INSERT INTO source_trees VALUES ('tree','identity',?,?,'ready',9,'{}',?,?,?)",
    )
    .run(sourceId, actor.userId, timestamp, timestamp, timestamp);
  db.raw
    .prepare(
      `INSERT INTO draft_work_cache(job_id,generation,project_id,user_id,cache_key,bytes)
       VALUES (?,1,?,?,?,6)`,
    )
    .run(draftJob, project, actor.userId, "1".repeat(64));
  const replyJson = JSON.stringify({
    projectId: project,
    changedPaths: ["章".repeat(1500)],
  });
  db.transaction(() => {
    for (const [userId, responseJson] of [
      [actor.userId, "{}"],
      [actor.userId, replyJson],
      [other.userId, "{}"],
    ] as const) {
      db.security.insertIdempotency({
        actorType: "oauth",
        actorId: userId,
        draftOwnerUserId: userId,
        operation: "remote_mcp.apply_project_changes",
        keyHash: responseJson,
        requestHash: "request",
        resourceId: "1",
        responseCode: 200,
        responseJson,
        createdAt: timestamp,
        expiresAt: "2026-11-30T00:00:00.000Z",
      });
    }
  });

  const visibleMetadataBytes = 4 * manifestBytes + pathBytes;
  const legacyMetadataBytes = 6 * manifestBytes + 3 * pathBytes;
  const enforcedMetadataBytes = legacyMetadataBytes + manifestBytes;
  const quotaOnly = {
    retainedJobMetadataBytes: 3 * manifestBytes + 2 * pathBytes,
    otherInternalBytes: 9,
  };
  const enforced = db.jobs.storageBreakdownForUser(actor.userId);
  const chargedJobBytes =
    enforced.outputBytes +
    enforced.reservedOutputBytes +
    enforced.legacyJobSourceBytes +
    enforced.jobMetadataBytes;
  const chargedBytes =
    enforced.sourceBytes +
    chargedJobBytes +
    enforced.previewReservationBytes +
    enforced.sourceTreeBytes +
    enforced.draftCacheBytes;
  expect(enforced.jobMetadataBytes).toBe(enforcedMetadataBytes);
  expect(enforced.jobAndReservationBytes).toBe(chargedJobBytes);
  expect(chargedBytes).toBe(106 + enforcedMetadataBytes);
  expect(chargedBytes).toBe(db.jobs.storageUsageForUser(actor.userId));

  db.settings.upsert(
    "max_user_storage_bytes",
    chargedBytes,
    actor.id,
    timestamp,
  );
  expect(() => assertUserStorageQuota(db, actor.userId, 1000, 0)).not.toThrow();
  expect(() => assertUserStorageQuota(db, actor.userId, 1000, 1)).toThrow(
    expect.objectContaining({
      code: "USER_STORAGE_QUOTA",
      details: expect.objectContaining({
        used: chargedBytes,
        quotaOnly,
        visible: expect.objectContaining({
          jobMetadataBytes: visibleMetadataBytes,
        }) as unknown,
      }) as unknown,
    }),
  );

  const storage = new ProjectStorage(db);
  const usageWithLegacyTotals = storage.usage(actor, project, 1000, true);
  const unprojected = {
    ...usageWithLegacyTotals,
    user: {
      ...usageWithLegacyTotals.user,
      retainedJobMetadataBytes: enforced.retainedJobMetadataBytes,
    },
  };
  const legacy = legacyProjectStorageUsage(unprojected);
  expectLegacyStorageOutput("get_project_storage_usage", {
    success: true,
    operation: "get_project_storage_usage",
    result: legacy,
  });
  expect(legacy.project).toMatchObject({
    outputBytes: 40,
    reservedOutputBytes: 18,
    previewReservationBytes: 5,
  });
  expect(legacy.project).not.toHaveProperty("jobMetadataBytes");
  // v1.7.4 sums the metadata of visible Jobs regardless of status.
  const legacyJobBytes = 54 + 18 + 4 + legacyMetadataBytes;
  expect(legacy.user).toEqual({
    sourceBytes: 10,
    outputBytes: 54,
    reservedOutputBytes: 18,
    legacyJobSourceBytes: 4,
    jobAndReservationBytes: legacyJobBytes,
    previewReservationBytes: 5,
    draftCacheBytes: 6,
    sourceTreeBytes: null,
    totalBytes: 10 + legacyJobBytes + 5 + 6,
    quotaBytes: chargedBytes,
    quotaUsedBytes: chargedBytes,
  });

  const result = storage.usage(actor, project, 1000);
  expect(result.project).toMatchObject({
    outputBytes: 40,
    reservedOutputBytes: 18,
    previewReservationBytes: 5,
    jobMetadataBytes: 3 * manifestBytes + pathBytes,
  });
  expect(result.user).toMatchObject({
    sourceBytes: 10,
    outputBytes: 54,
    reservedOutputBytes: 18,
    legacyJobSourceBytes: 4,
    jobMetadataBytes: visibleMetadataBytes,
    jobAndReservationBytes: 76 + visibleMetadataBytes,
    previewReservationBytes: 5,
    draftCacheBytes: 6,
    totalBytes: 97 + visibleMetadataBytes,
    quotaUsedBytes: chargedBytes,
    quotaOnly,
    quotaBytes: chargedBytes,
    draftReplyQuota: {
      usedBytes: 4096 + 512 + Buffer.byteLength(replyJson),
      quotaBytes: 32 * 1024 ** 2,
    },
  });
  const visible = result.user;
  expect(
    visible.sourceBytes +
      visible.outputBytes +
      visible.reservedOutputBytes +
      visible.legacyJobSourceBytes +
      visible.jobMetadataBytes +
      visible.previewReservationBytes +
      visible.draftCacheBytes,
  ).toBe(visible.totalBytes);
  expect(
    visible.totalBytes +
      visible.quotaOnly.retainedJobMetadataBytes +
      visible.quotaOnly.otherInternalBytes,
  ).toBe(visible.quotaUsedBytes);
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

it("reports an archive that is still being downloaded after its revision is removed", () => {
  const project = new ProjectOperations(db).create(actor, "Target").id;
  const storage = new ProjectStorage(db);
  const source = addSource("1", 10);
  const selection = [addRevision(project, source, 1)];
  addRevision(project, addSource("2", 20), 2);
  db.raw
    .prepare("UPDATE sources SET expires_at=? WHERE id=?")
    .run(timestamp, source);
  db.raw
    .prepare(
      "INSERT INTO source_download_leases(id,source_id,expires_at) VALUES (?,?,?)",
    )
    .run("lease_active", source, "2099-01-01T00:00:00.000Z");
  const { planHash } = storage.cleanupPlan(actor, project, selection);

  expect(
    storage.applyCleanup(actor, project, selection, planHash).retainedSources,
  ).toEqual([{ sourceId: source, reasons: ["download_lease"] }]);
  expect(db.sources.markDeleting(source, new Date().toISOString())).toBe(0);
});

it.each(["succeeded", "failed", "timeout", "canceled", "rejected"])(
  "holds the output reservation until a Job is %s and admits exactly the released bytes",
  (outcome) => {
    const principal = db.webPrincipals.ensure(actor.userId);
    const id = `job_${"4".repeat(32)}`;
    db.jobs.insertReserved({
      id,
      userId: actor.userId,
      serviceAccountId: principal.service_account_id,
      apiKeyId: principal.api_key_id,
      rendererVersion: "test",
      sourceSize: 10,
      sourceSha256: "1".repeat(64),
      sourceId: addSource("1", 10),
      timestamp,
      reservedOutputBytes: 30,
    });
    const set = db.raw.prepare(
      "UPDATE jobs SET status=?,output_size=? WHERE id=?",
    );
    const admit = (bytes: number) => () => {
      assertUserStorageQuota(db, actor.userId, 100, bytes);
    };
    for (const [status, output, free] of [
      ["queued", null, 60],
      ["running", 5, 60],
      [outcome, 5, 85],
      // A retry reserves the output again.
      ["queued", null, 60],
    ] as const) {
      set.run(status, output, id);
      expect(admit(free), status).not.toThrow();
      expect(admit(free + 1), status).toThrow(
        expect.objectContaining({ code: "USER_STORAGE_QUOTA" }),
      );
    }
  },
);
