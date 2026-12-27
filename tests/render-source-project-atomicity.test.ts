import { afterEach, describe, expect, it } from "vitest";
import { RendererDatabase, retentionFor } from "@latex-renderer/database";

const databases: RendererDatabase[] = [];

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
});

describe("Render Source and Project atomicity", () => {
  it("uses an exclusive orphan deadline consistently across lookup and queue insertion", () => {
    const fixture = setup(),
      { database, sourceId, userId, now } = fixture;
    database.raw
      .prepare("UPDATE sources SET expires_at=? WHERE id=?")
      .run(now, sourceId);
    const before = new Date(Date.parse(now) - 1).toISOString();
    expect(database.sources.getReady(sourceId, before)?.id).toBe(sourceId);
    expect(database.sources.getReady(sourceId, now)).toBeUndefined();
    expect(
      database.sources.getOwnedReady(sourceId, userId, now),
    ).toBeUndefined();
    expect(
      database.sources.findReady(userId, "a".repeat(64), 10, now),
    ).toBeUndefined();
    expect(insertQueued(fixture)).toBe(0);
  });

  it.each(["deleted", "expired"])(
    "releases the active reference for a %s Job while preserving the Source deadline",
    (status) => {
      const fixture = setup(),
        { database, sourceId, now } = fixture;
      expect(insertQueued(fixture)).toBe(1);
      database.raw
        .prepare("UPDATE jobs SET status=? WHERE id=?")
        .run(status, fixture.jobId);
      database.raw
        .prepare("UPDATE sources SET expires_at=? WHERE id=?")
        .run(now, sourceId);
      expect(database.sources.isRetained(sourceId)).toBe(false);
      expect(database.sources.blockingReferenceCount(sourceId)).toBe(0);
      expect(database.sources.getReady(sourceId, now)).toBeDefined();
      const after = new Date(Date.parse(now) + 7 * 86_400_000).toISOString();
      expect(database.sources.getReady(sourceId, after)).toBeUndefined();
      expect(database.sources.markDeleting(sourceId, now)).toBe(1);
    },
  );

  it.each(["reserved", "uploading", "deleting", "deleted", "expired"])(
    "does not revive a %s Source through a retaining Job",
    (status) => {
      const fixture = setup(),
        { database, sourceId, userId, now } = fixture;
      expect(insertQueued(fixture)).toBe(1);
      database.raw
        .prepare("UPDATE sources SET status=? WHERE id=?")
        .run(status, sourceId);
      expect(database.sources.getReady(sourceId, now)).toBeUndefined();
      expect(
        database.sources.getOwnedReady(sourceId, userId, now),
      ).toBeUndefined();
      expect(
        database.sources.findReady(userId, "a".repeat(64), 10, now),
      ).toBeUndefined();
      expect(insertQueued({ ...fixture, jobId: "job_another" })).toBe(0);
    },
  );

  it.each(["job", "project"])(
    "protects a malformed cross-owner %s reference from GC without extending reuse",
    (kind) => {
      const fixture = setup(),
        { database, sourceId, now } = fixture;
      database.users.insertInvitation({
        id: "other_user",
        displayName: "Other",
        role: "user",
        createdBy: "test",
        timestamp: now,
      });
      if (kind === "job") {
        expect(insertQueued(fixture)).toBe(1);
        database.raw
          .prepare("UPDATE jobs SET user_id='other_user' WHERE id=?")
          .run(fixture.jobId);
        database.raw
          .prepare("UPDATE sources SET render_retained_until=NULL WHERE id=?")
          .run(sourceId);
      } else {
        database.projects.insert({
          id: "other_project",
          ownerUserId: "other_user",
          displayName: "Other",
          timestamp: now,
        });
        database.projects.insertRevision({
          id: "other_revision",
          projectId: "other_project",
          sourceId,
          displayName: "Other",
          originalFilename: "main.tex",
          entrypoint: "main.tex",
          timestamp: now,
        });
      }
      database.raw
        .prepare("UPDATE sources SET expires_at=? WHERE id=?")
        .run(now, sourceId);
      expect(database.sources.blockingReferenceCount(sourceId)).toBe(1);
      expect(
        retentionFor(database, { kind: "source", id: sourceId }).reasons,
      ).toEqual(["host"]);
      expect(database.sources.isRetained(sourceId)).toBe(false);
      expect(database.sources.getReady(sourceId, now)).toBeUndefined();
      expect(
        database.sources.getOwnedReady(sourceId, "other_user", now),
      ).toBeUndefined();
      expect(database.sources.markDeleting(sourceId, now)).toBe(0);
    },
  );

  it("expires orphan Sources but retains ready Sources until the last owned reference is removed", () => {
    const fixture = setup(),
      { database, sourceId, userId, now } = fixture;
    database.raw
      .prepare(
        "UPDATE sources SET expires_at='2000-01-01T00:00:00.000Z' WHERE id=?",
      )
      .run(sourceId);
    expect(database.sources.getReady(sourceId, now)).toBeUndefined();
    expect(insertQueued(fixture)).toBe(0);
    for (const id of ["project_first", "project_second"]) {
      database.projects.insert({
        id,
        ownerUserId: userId,
        displayName: id,
        timestamp: now,
      });
      database.projects.insertRevision({
        id: `revision_${id}`,
        projectId: id,
        sourceId,
        displayName: id,
        originalFilename: "main.tex",
        entrypoint: "main.tex",
        timestamp: now,
      });
    }
    expect(
      database.sources.getOwnedReady(sourceId, "another_user", now),
    ).toBeUndefined();
    expect(database.sources.getReady(sourceId, now)?.id).toBe(sourceId);
    expect(
      database.sources.findReady(userId, "a".repeat(64), 10, now)?.id,
    ).toBe(sourceId);
    expect(database.sources.markDeleting(sourceId, now)).toBe(0);
    database.projects.softDelete("project_first", userId, now);
    expect(database.sources.getOwnedReady(sourceId, userId, now)?.id).toBe(
      sourceId,
    );
    expect(insertQueued(fixture)).toBe(1);
    database.raw
      .prepare("UPDATE sources SET status='deleting' WHERE id=?")
      .run(sourceId);
    expect(database.sources.getReady(sourceId, now)).toBeUndefined();
    database.raw
      .prepare("UPDATE sources SET status='ready' WHERE id=?")
      .run(sourceId);
    database.projects.softDelete("project_second", userId, now);
    expect(database.sources.getReady(sourceId, now)?.id).toBe(sourceId);
    database.raw
      .prepare("UPDATE jobs SET status='deleted' WHERE id=?")
      .run(fixture.jobId);
    expect(database.sources.getReady(sourceId, now)).toBeDefined();
    const after = new Date(Date.parse(now) + 7 * 86_400_000).toISOString();
    expect(database.sources.getReady(sourceId, after)).toBeUndefined();
  });

  it("refuses a queued Job after the Source leaves ready state", () => {
    const fixture = setup();
    expect(
      fixture.database.sources.markDeleting(fixture.sourceId, fixture.now),
    ).toBe(1);
    expect(insertQueued(fixture)).toBe(0);
    expect(fixture.database.jobs.get(fixture.jobId)).toBeUndefined();
  });

  it("protects a transfer without extending access or exposing its identity", () => {
    const { database: db, sourceId, now } = setup();
    const expires = new Date(Date.parse(now) + 7200000).toISOString();
    const source = db.sources.get(sourceId);
    if (!source) throw new Error("Missing Source");
    db.transaction(() =>
      db.sources.createLease("private", source, now, expires),
    );
    expect(retentionFor(db, { kind: "source", id: sourceId }, now)).toEqual({
      deadline: source.expires_at,
      state: "timed",
      origin: "host",
      reasons: ["host", "download"],
    });
    expect(
      retentionFor(db, { kind: "source", id: sourceId }, expires).reasons,
    ).toEqual(["host"]);
  });

  it("keeps the winning Source and result origins after settings change", () => {
    const fixture = setup(),
      { database: db, userId, sourceId, jobId, now } = fixture;
    db.settings.setUserRetention(userId, "source_retention_hours", 12);
    db.settings.setUserRetention(userId, "artifact_retention_hours", 8);
    expect(insertQueued(fixture)).toBe(1);
    db.settings.setUserRetention(userId, "source_retention_hours", 2);
    db.settings.setUserRetention(userId, "artifact_retention_hours");
    expect(insertQueued({ ...fixture, jobId: "job_second" })).toBe(1);
    const source = () => retentionFor(db, { kind: "source", id: sourceId });
    expect(source()).toEqual({
      origin: "user",
      state: "timed",
      deadline: new Date(Date.parse(now) + 12 * 3600000).toISOString(),
      reasons: ["user", "job"],
    });
    const job = () => {
      const row = db.jobs.get(jobId);
      if (!row) throw new Error("Missing Job");
      return retentionFor(db, {
        kind: "job",
        row,
        stages: undefined,
        hours: 24,
      });
    };
    expect(job()).toMatchObject({ state: "unknown", deadline: null });
    db.transitionJob(jobId, ["queued"], "succeeded", { completed_at: now });
    expect(job()).toMatchObject({
      state: "timed",
      deadline: new Date(Date.parse(now) + 8 * 3600000).toISOString(),
      reasons: ["user"],
    });
    db.raw
      .prepare("UPDATE jobs SET artifact_origin=NULL WHERE id=?")
      .run(jobId);
    expect(job()).toMatchObject({
      state: "timed",
      origin: "unknown",
      reasons: ["unknown"],
    });
    db.projects.insert({
      id: "project_hidden",
      ownerUserId: userId,
      displayName: "Secret",
      timestamp: now,
    });
    db.projects.insertRevision({
      id: "revision_hidden",
      projectId: "project_hidden",
      sourceId,
      displayName: "Secret",
      originalFilename: "main.tex",
      entrypoint: "main.tex",
      timestamp: now,
    });
    expect(source()).toEqual({
      state: "none",
      origin: "user",
      deadline: null,
      reasons: ["revision", "job"],
    });
  });

  it.each(["direct", "upload"])(
    "ends a reviewed cleanup only when %s admission extends the Source deadline",
    (admission) => {
      const fixture = setup();
      const { database: db, jobId, sourceId, userId, now } = fixture;
      const time = (hours: number) =>
        new Date(Date.parse(now) + hours * 3600000).toISOString();
      db.raw
        .prepare(
          "UPDATE sources SET reviewed_cleanup='{}',render_retained_until=?,render_origin='host' WHERE id=?",
        )
        .run(time(4), sourceId);
      const read = () =>
        db.raw
          .prepare(
            "SELECT reviewed_cleanup,render_retained_until,render_origin FROM sources WHERE id=?",
          )
          .get(sourceId);
      db.settings.setUserRetention(userId, "source_retention_hours", 2);
      expect(insertQueued({ ...fixture, jobId: "job_short" })).toBe(1);
      expect(read()).toEqual({
        reviewed_cleanup: "{}",
        render_retained_until: time(4),
        render_origin: "host",
      });
      db.settings.setUserRetention(userId, "source_retention_hours", 12);
      if (admission === "direct") {
        expect(insertQueued(fixture)).toBe(1);
      } else {
        db.jobs.insertReserved({
          id: jobId,
          userId,
          sourceId,
          serviceAccountId: "sa_atomic",
          apiKeyId: "key_atomic",
          rendererVersion: "renderer:test",
          sourceSize: 10,
          sourceSha256: "a".repeat(64),
          timestamp: now,
          reservedOutputBytes: 0,
        });
        db.transitionJob(jobId, ["reserved"], "uploading");
        expect(read()?.reviewed_cleanup).toBe("{}");
        db.transitionJob(jobId, ["uploading"], "queued", { queued_at: now });
      }
      expect(read()).toEqual({
        reviewed_cleanup: null,
        render_retained_until: time(12),
        render_origin: "user",
      });
    },
  );

  it("makes a committed queued Job fence Source deletion", () => {
    const fixture = setup();
    expect(insertQueued(fixture)).toBe(1);
    expect(
      fixture.database.sources.markDeleting(fixture.sourceId, fixture.now),
    ).toBe(0);
    expect(fixture.database.sources.get(fixture.sourceId)?.status).toBe(
      "ready",
    );
  });

  it.each(["direct", "upload"])(
    "preserves the original Source deadline on first %s render admission",
    (admission) => {
      const fixture = setup();
      const { database, jobId, sourceId, userId, now } = fixture;
      const hour = 3_600_000;
      const originalExpiry = new Date(
        Date.parse(now) + 24 * hour,
      ).toISOString();
      database.raw
        .prepare("UPDATE sources SET expires_at=? WHERE id=?")
        .run(originalExpiry, sourceId);
      database.settings.upsert("source_retention_hours", 1, "test", now);
      expect(database.sources.get(sourceId)?.render_retained_until).toBeNull();

      if (admission === "direct") {
        expect(insertQueued(fixture)).toBe(1);
      } else {
        database.jobs.insertReserved({
          id: jobId,
          userId,
          sourceId,
          serviceAccountId: "sa_atomic",
          apiKeyId: "key_atomic",
          rendererVersion: "renderer:test",
          sourceSize: 10,
          sourceSha256: "a".repeat(64),
          timestamp: now,
          reservedOutputBytes: 0,
        });
        database.transitionJob(jobId, ["reserved"], "uploading");
        expect(
          database.sources.get(sourceId)?.render_retained_until,
        ).toBeNull();
        database.transitionJob(jobId, ["uploading"], "queued", {
          queued_at: now,
        });
      }

      expect(
        database.raw
          .prepare("SELECT source_retention_hours FROM jobs WHERE id=?")
          .get(jobId),
      ).toEqual({ source_retention_hours: 1 });
      expect(database.sources.get(sourceId)?.render_retained_until).toBe(
        originalExpiry,
      );
      database.transitionJob(jobId, ["queued"], "succeeded", {
        completed_at: now,
      });
      expect(database.sources.blockingReferenceCount(sourceId)).toBe(0);
      const afterJobExpiry = new Date(Date.parse(now) + 2 * hour).toISOString();
      expect(
        database.sources.getOwnedReady(sourceId, userId, afterJobExpiry)?.id,
      ).toBe(sourceId);
      expect(
        database.sources.getOwnedReady(sourceId, userId, originalExpiry),
      ).toBeUndefined();
    },
  );

  it("starts a reserved Job's Source clock at upload and protects in-flight use past expiry", () => {
    const { database, jobId, sourceId, userId, now } = setup();
    const uploadAt = new Date(Date.parse(now) + 60_000).toISOString();
    const expiry = new Date(
      Date.parse(uploadAt) + 7 * 86_400_000,
    ).toISOString();
    database.jobs.insertReserved({
      id: jobId,
      userId,
      sourceId,
      serviceAccountId: "sa_atomic",
      apiKeyId: "key_atomic",
      rendererVersion: "renderer:test",
      sourceSize: 10,
      sourceSha256: "a".repeat(64),
      timestamp: now,
      reservedOutputBytes: 0,
    });
    database.raw
      .prepare("UPDATE sources SET expires_at=? WHERE id=?")
      .run(uploadAt, sourceId);
    expect(database.sources.get(sourceId)?.render_retained_until).toBeNull();
    database.transitionJob(jobId, ["reserved"], "uploading");
    database.transitionJob(jobId, ["uploading"], "queued", {
      queued_at: uploadAt,
    });
    expect(database.sources.get(sourceId)?.render_retained_until).toBe(expiry);
    expect(
      database.sources.getOwnedReady(sourceId, userId, expiry),
    ).toBeUndefined();
    expect(database.sources.getReadyForRender(sourceId, expiry)?.id).toBe(
      sourceId,
    );
    expect(database.sources.markDeleting(sourceId, expiry)).toBe(0);
  });

  it("never reassigns an existing Job to a different Project revision", () => {
    const fixture = setup();
    const firstProject = `project_${"2".repeat(32)}`,
      secondProject = `project_${"3".repeat(32)}`;
    for (const [id, name] of [
      [firstProject, "First"],
      [secondProject, "Second"],
    ] as const)
      fixture.database.projects.insert({
        id,
        ownerUserId: fixture.userId,
        displayName: name,
        timestamp: fixture.now,
      });
    const firstRevision = fixture.database.projects.insertRevision({
        id: `revision_${"4".repeat(32)}`,
        projectId: firstProject,
        sourceId: fixture.sourceId,
        displayName: "First revision",
        originalFilename: "source.zip",
        entrypoint: "main.tex",
        timestamp: fixture.now,
      }),
      secondRevision = fixture.database.projects.insertRevision({
        id: `revision_${"5".repeat(32)}`,
        projectId: secondProject,
        sourceId: fixture.sourceId,
        displayName: "Second revision",
        originalFilename: "source.zip",
        entrypoint: "main.tex",
        timestamp: fixture.now,
      });
    expect(insertQueued(fixture, firstRevision.id)).toBe(1);

    expect(
      fixture.database.jobs.attachProjectRevision(
        fixture.jobId,
        secondRevision.id,
      ),
    ).toBe(0);
    expect(fixture.database.jobs.get(fixture.jobId)?.project_revision_id).toBe(
      firstRevision.id,
    );
  });
});

function setup() {
  const database = new RendererDatabase(":memory:");
  databases.push(database);
  database.migrate();
  const now = new Date().toISOString(),
    userId = "user_atomic",
    sourceId = `source_${"1".repeat(32)}`,
    jobId = `job_${"1".repeat(32)}`;
  database.raw
    .prepare(
      `INSERT INTO users
       (id,email,display_name,role,status,security_version,created_by,created_at,updated_at)
       VALUES (?,?,'Atomic user','user','active',1,'test',?,?)`,
    )
    .run(userId, "atomic@example.test", now, now);
  database.raw
    .prepare(
      `INSERT INTO service_accounts
       (id,owner_user_id,name,client_type,status,security_version,created_at,updated_at)
       VALUES ('sa_atomic',?,'Atomic','ci','active',1,?,?)`,
    )
    .run(userId, now, now);
  database.raw
    .prepare(
      `INSERT INTO api_keys
       (id,service_account_id,name,prefix,secret_hash,pepper_id,scopes_json,created_at,created_by)
       VALUES ('key_atomic','sa_atomic','Atomic','atomic','hash','v1','[]',?,'test')`,
    )
    .run(now);
  database.sources.insertReserved({
    id: sourceId,
    ownerUserId: userId,
    size: 10,
    sha256: "a".repeat(64),
    storageKey: `sources/${sourceId}/source.zip`,
    timestamp: now,
    expiresAt: new Date(Date.parse(now) + 3_600_000).toISOString(),
  });
  database.raw
    .prepare(
      `UPDATE sources SET status='ready',uploaded_at=?,paths_json='["main.tex"]'
       WHERE id=?`,
    )
    .run(now, sourceId);
  return { database, now, userId, sourceId, jobId };
}

function insertQueued(
  fixture: ReturnType<typeof setup>,
  projectRevisionId?: string,
) {
  return fixture.database.jobs.insertQueued({
    id: fixture.jobId,
    userId: fixture.userId,
    serviceAccountId: "sa_atomic",
    apiKeyId: "key_atomic",
    rendererVersion: "renderer:test",
    sourceId: fixture.sourceId,
    entrypoint: "main.tex",
    timestamp: fixture.now,
    reservedOutputBytes: 0,
    ...(projectRevisionId === undefined ? {} : { projectRevisionId }),
  });
}
