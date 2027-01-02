import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import { ApiKeyService, type AccessJwtVerifier } from "@latex-renderer/auth";
import { RendererDatabase } from "@latex-renderer/database";
import { DEFAULT_RESOURCE_LIMITS } from "@latex-renderer/shared";
import { TicketService } from "@latex-renderer/ticket";
import { createAdminApp } from "../apps/admin-api/src/app.js";
import { legacyTestBrowserAuth } from "./helpers/browser-auth.js";

const databases: RendererDatabase[] = [];
afterEach(() => {
  for (const database of databases.splice(0)) database.close();
});

describe("administrator Web render jobs", () => {
  it.each([2, 24 * 1024 * 1024])(
    "enforces the configured %i-byte limit before reserving either kind of upload",
    async (limit) => {
      const database = new RendererDatabase(":memory:");
      databases.push(database);
      database.migrate();
      const now = new Date().toISOString();
      database.raw
        .prepare(
          `INSERT INTO users(id,access_subject,email,display_name,role,status,security_version,created_by,created_at,updated_at)
        VALUES ('user_owner','subject','owner@example.test','Owner','owner','active',1,'test',?,?)`,
        )
        .run(now, now);
      database.raw
        .prepare(
          `INSERT INTO service_accounts(id,owner_user_id,name,client_type,status,security_version,created_at,updated_at)
        VALUES ('sa_web','user_owner','Web render','generic','active',1,?,?)`,
        )
        .run(now, now);
      database.raw
        .prepare(
          `INSERT INTO api_keys(id,service_account_id,name,prefix,secret_hash,pepper_id,scopes_json,created_at,created_by)
        VALUES ('key_web','sa_web','Browser jobs','lrk_fixture','fixture-hash','v1','["render:create"]',?,'test')`,
        )
        .run(now);
      const access = {
        verify: () =>
          Promise.resolve({ subject: "subject", payload: { sub: "subject" } }),
      } as unknown as AccessJwtVerifier;
      const tickets = new TicketService(
        database,
        "latex-renderer",
        "latex-render",
        { kid: "v1", secret: Buffer.alloc(32, 9) },
        [],
      );
      const app = createAdminApp({
        database,
        apiKeys: new ApiKeyService(
          database,
          new Map([["v1", Buffer.alloc(32, 1)]]),
          "v1",
        ),
        browserAuth: legacyTestBrowserAuth(database, access),
        deploymentMode: "cloudflare",
        publicOrigin: "https://renderer.example.test",
        allowedOrigins: new Set(),
        writeEnabled: true,
        storageRoot: process.cwd(),
        rendererVersion: "test",
        maxUploadBytes: limit,
        maxOutputBytes: 1,
        maxQueueLength: 100,
        maxUserStorageBytes: 1024 ** 3,
        minFreeStorageBytes: 1,
        activeTicketKid: "v1",
        verificationTicketKids: [],
        renderTickets: {
          tickets,
          rendererPublicUrl: "https://renderer.example.test",
        },
      });
      const counts = () =>
        database.raw
          .prepare(
            "SELECT (SELECT COUNT(*) FROM jobs) AS jobs,(SELECT COUNT(*) FROM sources) AS sources,(SELECT COUNT(*) FROM source_upload_nonces) AS tickets",
          )
          .get();
      for (const kind of ["source-tickets", "render-tickets"]) {
        const before = counts();
        const send = (size: number) =>
          app.request(`/admin/api/v1/jobs/${kind}`, {
            method: "POST",
            headers: {
              "Cf-Access-Jwt-Assertion": "fixture",
              "X-CSRF-Token": "1",
              "Content-Type": "application/json",
              "Idempotency-Key": `limit-${kind}-${limit}-${size}`,
            },
            body: JSON.stringify({
              apiKeyId: "key_web",
              size,
              sha256: (kind === "source-tickets" ? "a" : "b").repeat(64),
            }),
          });
        expect((await send(limit + 1)).status).toBe(400);
        expect(counts()).toEqual(before);
        expect((await send(limit)).status).toBe(201);
      }
      database.raw
        .prepare("UPDATE users SET role='user' WHERE id='user_owner'")
        .run();
      const before = counts();
      for (const route of [
        "render-targets",
        "render-tickets",
        "source-tickets",
        "source-refs",
        "job_" + "a".repeat(32) + "/retry",
      ]) {
        const response = await app.request("/admin/api/v1/jobs/" + route, {
          headers: {
            "Cf-Access-Jwt-Assertion": "fixture",
            "X-CSRF-Token": "1",
            "Content-Type": "application/json",
            "Idempotency-Key": "denied-render-request",
          },
          ...(route === "render-targets"
            ? {}
            : {
                method: "POST",
                body: JSON.stringify({
                  apiKeyId: "key_web",
                  size: 1,
                  sha256: "a".repeat(64),
                }),
              }),
        });
        expect(response.status, route).toBe(403);
        expect(await response.text()).not.toContain("Browser jobs");
      }
      expect(counts()).toEqual(before);
    },
  );
  it("lists safe targets and creates an idempotent job without exposing an API key secret", async () => {
    const database = new RendererDatabase(":memory:");
    databases.push(database);
    database.migrate();
    const now = new Date().toISOString();
    database.raw
      .prepare(
        `INSERT INTO users(id,access_subject,email,display_name,role,status,security_version,created_by,created_at,updated_at)
      VALUES ('user_owner','subject','owner@example.test','Owner','owner','active',1,'test',?,?)`,
      )
      .run(now, now);
    database.raw
      .prepare(
        `INSERT INTO service_accounts(id,owner_user_id,name,client_type,status,security_version,created_at,updated_at)
      VALUES ('sa_web','user_owner','Web render','generic','active',1,?,?)`,
      )
      .run(now, now);
    database.raw
      .prepare(
        `INSERT INTO api_keys(id,service_account_id,name,prefix,secret_hash,pepper_id,scopes_json,created_at,created_by)
      VALUES ('key_web','sa_web','Browser jobs','lrk_public','secret-hash','v1','["render:create"]',?,'test')`,
      )
      .run(now);
    const tickets = new TicketService(
        database,
        "latex-renderer",
        "latex-render",
        { kid: "v1", secret: Buffer.alloc(32, 9) },
        [],
      ),
      access = {
        verify: () =>
          Promise.resolve({ subject: "subject", payload: { sub: "subject" } }),
      } as unknown as AccessJwtVerifier;
    let freeStorageBytes = 1;
    const storageRoot = await mkdtemp(join(tmpdir(), "admin-web-render-job-"));
    onTestFinished(() => rm(storageRoot, { recursive: true, force: true }));
    const app = createAdminApp({
      database,
      apiKeys: new ApiKeyService(
        database,
        new Map([["v1", Buffer.alloc(32, 1)]]),
        "v1",
      ),
      browserAuth: legacyTestBrowserAuth(database, access),
      deploymentMode: "cloudflare",
      publicOrigin: "https://latex.example.com",
      allowedOrigins: new Set(),
      writeEnabled: true,
      storageRoot,
      rendererVersion: "test",
      maxOutputBytes: 1,
      maxQueueLength: 5,
      maxUserStorageBytes: 1024,
      minFreeStorageBytes: 1,
      readFreeStorageBytes: () => freeStorageBytes,
      activeTicketKid: "v1",
      verificationTicketKids: [],
      renderTickets: {
        tickets,
        rendererPublicUrl: "https://latex.example.com",
      },
    });
    const accessHeaders = { "Cf-Access-Jwt-Assertion": "test" };
    const targets = await app.request("/admin/api/v1/jobs/render-targets", {
      headers: accessHeaders,
    });
    expect(targets.status).toBe(200);
    const targetsBody = await targets.text();
    expect(JSON.parse(targetsBody)).toEqual({
      sourceLimits: DEFAULT_RESOURCE_LIMITS,
      items: [
        {
          apiKeyId: "key_web",
          apiKeyName: "Browser jobs",
          serviceAccountId: "sa_web",
          serviceAccountName: "Web render",
          userId: "user_owner",
          userLabel: "owner@example.test",
        },
      ],
    });
    expect(targetsBody).not.toContain("secret-hash");
    const request = {
      method: "POST",
      headers: {
        ...accessHeaders,
        "X-CSRF-Token": "1",
        "Content-Type": "application/json",
        "Idempotency-Key": "admin-web-render-123456",
      },
      body: JSON.stringify({
        apiKeyId: "key_web",
        size: 10,
        sha256: "a".repeat(64),
      }),
    } as const;
    const created = await app.request(
      "/admin/api/v1/jobs/render-tickets",
      request,
    );
    expect(created.status).toBe(201);
    const value = (await created.json()) as {
      jobId: string;
      uploadTicket: string;
      jobTicket: string;
      uploadUrl: string;
    };
    expect(value.uploadUrl).toBe(
      `https://latex.example.com/api/v1/jobs/${value.jobId}/source`,
    );
    expect(database.jobs.get(value.jobId)).toMatchObject({
      user_id: "user_owner",
      service_account_id: "sa_web",
      api_key_id: "key_web",
      status: "reserved",
      engine: "lualatex",
    });
    await expect(
      tickets.verify(value.uploadTicket, "upload", value.jobId),
    ).resolves.toMatchObject({
      api_key_id: "key_web",
      size: 10,
      sha256: "a".repeat(64),
    });
    const repeated = await app.request("/admin/api/v1/jobs/render-tickets", {
      ...request,
      body: JSON.stringify({
        apiKeyId: "key_web",
        size: 10,
        sha256: "a".repeat(64),
        outputs: ["pdf"],
      }),
    });
    expect(repeated.status).toBe(200);
    await expect(repeated.json()).resolves.toMatchObject({
      jobId: value.jobId,
    });
    expect(database.jobs.list()).toHaveLength(1);

    const sourceResponse = await app.request(
      "/admin/api/v1/jobs/source-tickets",
      {
        method: "POST",
        headers: {
          ...accessHeaders,
          "X-CSRF-Token": "1",
          "Content-Type": "application/json",
          "Idempotency-Key": "admin-web-source-123456",
        },
        body: JSON.stringify({
          apiKeyId: "key_web",
          size: 12,
          sha256: "b".repeat(64),
        }),
      },
    );
    expect(sourceResponse.status).toBe(201);
    const sourceTicket = (await sourceResponse.json()) as {
      sourceId: string;
      uploadRequired: boolean;
      uploadTicket: string;
    };
    expect(sourceTicket.uploadRequired).toBe(true);
    await expect(
      tickets.verifySourceUpload(
        sourceTicket.uploadTicket,
        sourceTicket.sourceId,
      ),
    ).resolves.toMatchObject({ source_id: sourceTicket.sourceId, size: 12 });
    database.raw
      .prepare(
        "UPDATE sources SET status='ready',paths_json=?,uploaded_at=?,expires_at=? WHERE id=?",
      )
      .run(
        JSON.stringify(["reports/a.tex"]),
        now,
        new Date(Date.now() + 3_600_000).toISOString(),
        sourceTicket.sourceId,
      );
    const sourceRefResponse = await app.request(
      "/admin/api/v1/jobs/source-refs",
      {
        method: "POST",
        headers: {
          ...accessHeaders,
          "X-CSRF-Token": "1",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          apiKeyId: "key_web",
          sourceId: sourceTicket.sourceId,
        }),
      },
    );
    expect(sourceRefResponse.status).toBe(201);
    const sourceRef = (await sourceRefResponse.json()) as {
      sourceRef: string;
      expiresAt: string;
    };
    expect(sourceRef.sourceRef).toMatch(/^source_ref_[a-f0-9]{32}$/);
    expect(
      database.sources.sourceRef(sourceRef.sourceRef, "user_owner", now),
    ).toMatchObject({ source_id: sourceTicket.sourceId });
    expect(
      database.sources.sourceRef(sourceRef.sourceRef, "another_user", now),
    ).toBeUndefined();
    const sourceJob = await app.request("/admin/api/v1/jobs/render-tickets", {
      method: "POST",
      headers: {
        ...accessHeaders,
        "X-CSRF-Token": "1",
        "Content-Type": "application/json",
        "Idempotency-Key": "admin-source-job-123456",
      },
      body: JSON.stringify({
        apiKeyId: "key_web",
        sourceId: sourceTicket.sourceId,
        entrypoint: "reports/a.tex",
        engine: "xelatex",
      }),
    });
    expect(sourceJob.status).toBe(201);
    const sourceJobValue = (await sourceJob.json()) as {
      jobId: string;
      jobTicket: string;
    };
    expect(sourceJobValue).not.toHaveProperty("uploadTicket");
    for (const scope of ["status", "download"] as const) {
      await expect(
        tickets.verify(sourceJobValue.jobTicket, scope, sourceJobValue.jobId),
      ).resolves.toMatchObject({
        api_key_id: "key_web",
        auth_scope: "render:create",
      });
    }
    expect(database.jobs.get(sourceJobValue.jobId)).toMatchObject({
      status: "queued",
      source_id: sourceTicket.sourceId,
      entrypoint: "reports/a.tex",
      engine: "xelatex",
    });
    for (const [path, expected] of [
      [`/jobs/${sourceJobValue.jobId}`, { engine: "xelatex" }],
      [
        `/jobs?sourceId=${sourceTicket.sourceId}`,
        {
          items: [{ id: sourceJobValue.jobId, engine: "xelatex" }],
        },
      ],
      [
        `/sources/${sourceTicket.sourceId}`,
        {
          jobs: [{ id: sourceJobValue.jobId, engine: "xelatex" }],
        },
      ],
    ] as const) {
      const history = await app.request(`/admin/api/v1${path}`, {
        headers: accessHeaders,
      });
      expect(history.status).toBe(200);
      await expect(history.json()).resolves.toMatchObject(expected);
    }
    const renew = (
      headers: Record<string, string> = {
        ...accessHeaders,
        "X-CSRF-Token": "1",
      },
    ) =>
      app.request(`/admin/api/v1/jobs/${sourceJobValue.jobId}/access-ticket`, {
        method: "POST",
        headers,
      });
    expect((await renew({})).status).toBe(401);
    expect((await renew(accessHeaders)).status).toBe(403);
    const renewed = await renew();
    expect(renewed.status).toBe(200);
    const renewedValue = (await renewed.json()) as {
      jobId: string;
      jobTicket: string;
    };
    expect(renewedValue.jobId).toBe(sourceJobValue.jobId);
    expect(
      database.raw
        .prepare(
          "SELECT actor_id FROM audit_logs WHERE action='web.job_ticket.issued' AND target_id=?",
        )
        .get(sourceJobValue.jobId),
    ).toMatchObject({ actor_id: "user_owner" });
    expect(database.jobs.get(sourceJobValue.jobId)).toMatchObject({
      user_id: "user_owner",
      api_key_id: "key_web",
    });
    await expect(
      tickets.verify(renewedValue.jobTicket, "status", sourceJobValue.jobId),
    ).resolves.toMatchObject({
      api_key_id: "key_web",
      auth_scope: "render:create",
    });
    database.raw
      .prepare("UPDATE api_keys SET revoked_at=? WHERE id='key_web'")
      .run(now);
    expect((await renew()).status).toBe(403);
    database.raw
      .prepare("UPDATE api_keys SET revoked_at=NULL WHERE id='key_web'")
      .run();
    database.raw
      .prepare("UPDATE users SET role='user' WHERE id='user_owner'")
      .run();
    expect((await renew()).status).toBe(403);
    database.raw
      .prepare("UPDATE users SET role='owner' WHERE id='user_owner'")
      .run();
    const retentionHours = database.jobs.get(
      sourceJobValue.jobId,
    )?.artifact_retention_hours;
    if (retentionHours == null) throw new Error("Missing job retention policy");
    database.raw
      .prepare("UPDATE jobs SET status='succeeded',completed_at=? WHERE id=?")
      .run(
        new Date(Date.now() - (retentionHours + 1) * 3_600_000).toISOString(),
        sourceJobValue.jobId,
      );
    expect((await renew()).status).toBe(410);

    database.raw.exec(`
      INSERT INTO users(id,email,display_name,role,status,security_version,created_by,created_at,updated_at)
        VALUES ('user_target','target@example.test','Target','user','active',1,'test',datetime('now'),datetime('now'));
      INSERT INTO service_accounts(id,owner_user_id,name,client_type,status,security_version,created_at,updated_at)
        VALUES ('sa_target','user_target','Target','generic','active',1,datetime('now'),datetime('now'));
      INSERT INTO api_keys(id,service_account_id,name,prefix,secret_hash,pepper_id,scopes_json,created_at,created_by)
        VALUES ('key_target','sa_target','Target key','lrk_target','target-hash','v1','["render:create"]',datetime('now'),'test');
    `);
    const post = (path: string, key: string, body: unknown) =>
      app.request(`/admin/api/v1${path}`, {
        method: "POST",
        headers: {
          ...accessHeaders,
          "X-CSRF-Token": "1",
          "Content-Type": "application/json",
          "Idempotency-Key": key,
        },
        body: JSON.stringify(body),
      });
    const metadata = { size: 12, sha256: "c".repeat(64) };
    const sourceTicketPath = "/jobs/source-tickets";
    const registrationKey = "admin-register-only-fixture";
    expect(
      (await post(sourceTicketPath, registrationKey, metadata)).status,
    ).toBe(400);
    const register = () =>
      post(sourceTicketPath, registrationKey, {
        apiKeyId: "key_target",
        ...metadata,
      });
    freeStorageBytes = 0;
    const storagePressure = await register();
    expect(storagePressure.status).toBe(503);
    expect(await storagePressure.json()).toMatchObject({
      error: { code: "STORAGE_PRESSURE" },
    });
    freeStorageBytes = 1;
    const registration = await register();
    expect(registration.status).toBe(201);
    const { sourceId, uploadTicket } = (await registration.json()) as {
      sourceId: string;
      uploadTicket: string;
    };
    await expect(
      tickets.verifySourceUpload(uploadTicket, sourceId),
    ).resolves.toMatchObject({
      user_id: "user_target",
      service_account_id: "sa_target",
      api_key_id: "key_target",
    });
    expect(database.sources.get(sourceId)?.owner_user_id).toBe("user_target");
    const directory = join(storageRoot, "sources", sourceId);
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, "source.zip"), Buffer.alloc(metadata.size));
    database.sources.transition(sourceId, ["reserved"], "ready", now, {
      paths_json: JSON.stringify(["main.tex"]),
      uploaded_at: now,
    });
    expect(
      database.sources.getOwnedReady(sourceId, "user_owner", now),
    ).toBeUndefined();
    const detail = await app.request(`/admin/api/v1/sources/${sourceId}`, {
      headers: accessHeaders,
    });
    expect(await detail.json()).toMatchObject({
      owner_user_id: "user_target",
      jobs: [],
    });
    const render = (
      apiKeyId: string,
      key: string,
      entrypoint = "main.tex",
      engine?: string,
    ) =>
      post(`/sources/${sourceId}/render`, key, {
        apiKeyId,
        entrypoint,
        outputs: ["pdf"],
        engine,
      });
    expect(
      (await render("key_target", "first-source-invalid-entry", "missing.tex"))
        .status,
    ).toBe(422);
    expect((await render("key_web", "other-user-source-fixture")).status).toBe(
      409,
    );
    expect(
      (
        await render(
          "key_target",
          "invalid-engine-fixture",
          "main.tex",
          "latex",
        )
      ).status,
    ).toBe(400);
    const renderRegistered = () =>
      render(
        "key_target",
        "first-source-render-fixture",
        "main.tex",
        "xelatex",
      );
    freeStorageBytes = 0;
    expect((await renderRegistered()).status).toBe(503);
    freeStorageBytes = 1;
    const rendered = await renderRegistered();
    expect(rendered.status).toBe(201);
    const { jobId, jobTicket } = (await rendered.json()) as {
      jobId: string;
      jobTicket: string;
    };
    await expect(
      tickets.verify(jobTicket, "status", jobId),
    ).resolves.toMatchObject({
      api_key_id: "key_target",
      auth_scope: "render:create",
    });
    expect(database.jobs.get(jobId)).toMatchObject({
      user_id: "user_target",
      service_account_id: "sa_target",
      api_key_id: "key_target",
      source_id: sourceId,
      engine: "xelatex",
    });
    expect(database.sources.get(sourceId)?.owner_user_id).toBe("user_target");
    freeStorageBytes = 0;
    const duplicate = await renderRegistered();
    expect(duplicate.status).toBe(200);
    expect(await duplicate.json()).toMatchObject({ jobId });
    const changedEngine = await render(
      "key_target",
      "first-source-render-fixture",
      "main.tex",
      "pdflatex",
    );
    expect(changedEngine.status).toBe(409);
    const replay = await register();
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({
      sourceId,
      uploadRequired: false,
    });
    freeStorageBytes = 1;
    const defaultRender = await render("key_target", "default-source-render");
    expect(defaultRender.status).toBe(201);
    const defaultJob = (await defaultRender.json()) as { jobId: string };
    expect(database.jobs.get(defaultJob.jobId)?.engine).toBe("lualatex");
    const retry = await post(
      `/jobs/${sourceJobValue.jobId}/retry`,
      "admin-retry-same-engine",
      {},
    );
    expect(retry.status).toBe(202);
    const retried = (await retry.json()) as { id: string };
    expect(database.jobs.get(retried.id)).toMatchObject({
      engine: "xelatex",
      entrypoint: "reports/a.tex",
      retry_of_job_id: sourceJobValue.jobId,
    });
  });
});
