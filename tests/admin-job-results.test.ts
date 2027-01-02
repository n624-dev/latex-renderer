import { zipFiles } from "../packages/renderer-core/src/source-archive.js";
import { readZipBytes } from "./fixtures/zip-text-files.mjs";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiKeyService, type AccessJwtVerifier } from "@latex-renderer/auth";
import {
  ProjectDraftOperations,
  RendererDatabase,
} from "@latex-renderer/database";
import { TicketService } from "@latex-renderer/ticket";
import { createAdminApp } from "../apps/admin-api/src/app.js";
import { AdminApiKeysService } from "../apps/admin-api/src/services/api-keys.js";
import { runAdminCli } from "../apps/admin-cli/src/index.js";
import { RenderTicketsService } from "../apps/internal-api/src/services/render-tickets.js";
import { createRendererApp } from "../apps/renderer-api/src/app.js";
import { createRemoteMcpHandler } from "../apps/remote-mcp/src/mcp.js";
import { RemoteRenderService } from "../packages/remote-mcp-core/src/index.js";
import { legacyTestBrowserAuth } from "./helpers/browser-auth.js";
import { readOpenApi } from "./helpers/http-route-contract.js";
import { responseContract } from "./helpers/openapi-response.js";
import { measuredShortage } from "./helpers/resource-shortage.js";

const adminResponse = responseContract("admin");
const appResponse = responseContract("app");

const databases: RendererDatabase[] = [],
  roots: string[] = [];
afterEach(async () => {
  for (const database of databases.splice(0)) database.close();
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

describe("administrator Job results and Sources", () => {
  it("limits Job labels to a matching identity and an administrator session", async () => {
    const fixture = await setup();
    const { database, app, headers } = fixture;
    const id = "job_" + "a".repeat(32);
    const timestamp = new Date().toISOString();
    database.jobs.insertReserved({
      id,
      userId: "user_owner",
      serviceAccountId: "sa_web",
      apiKeyId: "key_web",
      rendererVersion: "test",
      sourceSize: 1,
      sourceSha256: "a".repeat(64),
      reservedOutputBytes: 1,
      timestamp,
    });
    const { apiKey } = new AdminApiKeysService(fixture).create(
      { type: "user", id: "user_owner", userId: "user_owner", role: "owner" },
      "sa_web",
      { name: "Read jobs", scopes: ["admin:jobs:read"] },
    );
    const bearer = { Authorization: `Bearer ${apiKey}` };
    const read = async (
      detail: boolean,
      credentials: Record<string, string>,
    ) => {
      const response = await app.request(
        "/admin/api/v1/jobs" + (detail ? "/" + id : ""),
        { headers: credentials },
      );
      expect(response.status).toBe(200);
      const body = (await response.json()) as { items?: unknown[] };
      return detail ? body : body.items?.[0];
    };
    for (const detail of [false, true]) {
      const item = await read(detail, headers);
      expect(item).toMatchObject({ job_user_name: "Browser" });
      expect(JSON.stringify(item)).not.toMatch(
        /lrk_public|key_web|owner@example|secret_hash|pepper_id/,
      );
      const scoped = await read(detail, bearer);
      expect(scoped).not.toHaveProperty("job_user_name");
      expect(scoped).not.toHaveProperty("job_user_deleted");
    }
    database.raw
      .prepare("UPDATE api_keys SET revoked_at=? WHERE id='key_web'")
      .run(timestamp);
    database.raw.exec(
      "UPDATE service_accounts SET status='disabled' WHERE id='sa_web'",
    );
    expect(await read(false, headers)).toMatchObject({
      job_user_name: "Browser",
    });
    database.raw.exec("UPDATE jobs SET status='deleted'");
    expect(await read(false, headers)).toMatchObject({
      job_user_name: "Browser",
    });
    for (const table of ["web_principals", "remote_mcp_principals"]) {
      database.raw
        .prepare(
          `INSERT INTO ${table}(user_id,service_account_id,api_key_id,created_at) VALUES ('user_owner','sa_web','key_web',?)`,
        )
        .run(timestamp);
      expect(await read(false, headers)).toMatchObject({
        job_user_name: "Owner",
      });
      database.raw.exec(`DELETE FROM ${table}`);
    }
    database.users.insertInvitation({
      id: "other",
      displayName: "Other",
      role: "user",
      createdBy: "test",
      timestamp,
    });
    database.serviceAccounts.insert({
      id: "sa_other",
      ownerUserId: "other",
      name: "Other account",
      clientType: "generic",
      timestamp,
    });
    database.raw.exec(
      "UPDATE api_keys SET service_account_id='sa_other' WHERE id='key_web'",
    );
    expect(await read(false, headers)).toMatchObject({ job_user_name: "Web" });
    database.raw.exec("UPDATE jobs SET service_account_id='sa_other'");
    expect(await read(false, headers)).toMatchObject({
      job_user_name: "Owner",
    });
    // Simulate an orphaned historical row, which normal foreign keys prevent.
    database.raw.exec(
      "PRAGMA foreign_keys=OFF; UPDATE jobs SET user_id='missing'; PRAGMA foreign_keys=ON",
    );
    expect(await read(false, headers)).toMatchObject({
      job_user_name: null,
      job_user_deleted: true,
    });
  });

  it("reports both output protections during bulk deletion and accepts other terminal Jobs", async () => {
    const { app, database, headers } = await setup();
    const timestamp = new Date().toISOString();
    const projectId = `project_${"a".repeat(32)}`;
    const finalId = `job_${"a".repeat(32)}`;
    const eligibleId = `job_${"b".repeat(32)}`;
    const activeId = `job_${"c".repeat(32)}`;
    const missingId = `job_${"d".repeat(32)}`;
    const heldId = `job_${"e".repeat(32)}`;
    database.projects.insert({
      id: projectId,
      ownerUserId: "user_owner",
      displayName: "Final version",
      timestamp,
    });
    for (const id of [finalId, heldId, eligibleId, activeId]) {
      database.jobs.insertReserved({
        id,
        userId: "user_owner",
        serviceAccountId: "sa_web",
        apiKeyId: "key_web",
        rendererVersion: "test",
        sourceSize: 1,
        sourceSha256: "a".repeat(64),
        reservedOutputBytes: 1,
        timestamp,
      });
    }
    database.raw
      .prepare("UPDATE jobs SET status='succeeded' WHERE id IN (?,?,?)")
      .run(finalId, eligibleId, heldId);
    database.raw
      .prepare(
        "INSERT INTO project_kept_jobs(job_id, project_id, reason, policy_id, kept_at) VALUES (?, ?, 'individual', ?, ?)",
      )
      .run(heldId, projectId, "policy_test", timestamp);

    const transaction = database.transaction.bind(database);
    const startingDeletion = vi
      .spyOn(database, "transaction")
      .mockImplementationOnce((work) => {
        transaction(() =>
          database.raw
            .prepare("INSERT INTO project_final_versions VALUES (?,?,?)")
            .run(projectId, finalId, timestamp),
        );
        return transaction(work);
      });
    try {
      const response = await app.request("/admin/api/v1/jobs/bulk-delete", {
        method: "POST",
        headers: {
          ...headers,
          "Accept-Language": "de",
          "Content-Type": "application/json",
          "X-CSRF-Token": "1",
        },
        body: JSON.stringify({
          ids: [finalId, eligibleId, activeId, missingId, finalId, heldId],
        }),
      });
      const result = await adminResponse(
        "POST /jobs/bulk-delete",
        response,
        202,
      );
      expect(result).toEqual({
        accepted: [eligibleId],
        rejected: [
          {
            id: finalId,
            code: "FINAL_VERSION_PROTECTED",
            message:
              "Heben Sie die Auswahl der Endfassung des Projekts auf, bevor Sie diesen Auftrag löschen.",
          },
          {
            id: heldId,
            code: "OUTPUTS_PROTECTED",
            message:
              "Geben Sie die gespeicherten Projektergebnisse frei, bevor Sie diesen Auftrag löschen.",
          },
        ],
      });
      expect(database.jobs.get(heldId)?.deletion_status).toBe("retained");
    } finally {
      startingDeletion.mockRestore();
    }
    expect(database.jobs.get(finalId)).toMatchObject({
      status: "succeeded",
      deletion_status: "retained",
    });
    expect(database.jobs.get(eligibleId)).toMatchObject({
      status: "deleting",
      deletion_status: "pending",
    });
    expect(database.jobs.get(activeId)?.status).toBe("reserved");
    expect(
      database.auditLogs
        .list()
        .filter(({ action }) => action === "render.deleted")
        .map(({ target_id }) => target_id),
    ).toEqual([eligibleId]);
  });

  it("matches the Admin Jobs OpenAPI request, response, status and auth contracts", async () => {
    const fixture = await setup();
    const check = jobSourceContract(fixture);
    const sourceId = `source_${"a".repeat(32)}`;
    seedSource(fixture.database, sourceId, new Date().toISOString(), [
      "main.tex",
    ]);
    const apiKeyId = "key_web";
    const upload = { apiKeyId, size: 100, sha256: "b".repeat(64) };
    const render = { apiKeyId, sourceId, engine: "xelatex" };

    await check("post /jobs/render-tickets", 201, upload);
    await check("post /jobs/render-tickets", 400, {
      ...render,
      outputs: ["svg"],
    });
    const created = await check("post /jobs/render-tickets", 201, render);
    const { jobId } = created as { jobId: string };
    await check("post /jobs/render-tickets", 200, render);
    await check("post /jobs/source-tickets", 201, upload);
    const directory = join(fixture.root, "sources", sourceId);
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, "source.zip"), Buffer.alloc(upload.size));
    await check("post /jobs/source-tickets", 200, {
      ...upload,
      sha256: "1".repeat(64),
    });
    await check("post /jobs/source-refs", 201, { apiKeyId, sourceId });
    await check("get /jobs", 200);
    await check("get /jobs/render-targets", 200);
    await expect(check("get /jobs/render-capabilities", 200)).resolves.toEqual({
      engines: ["lualatex"],
      engineVerification: "unknown",
    });
    await check("get /jobs/{id}", 200, jobId);
    await check("post /jobs/{id}/access-ticket", 200, jobId);
    await check("get /jobs/{id}/artifacts/{path}", 404, jobId);
    await check("get /jobs/{id}/archive", 404, jobId);
    await check("get /jobs/{id}/previews/{name}", 404, jobId);
    await check("post /jobs/{id}/retry-svg", 409, jobId);
    await check("post /jobs/{id}/cancel", 202, jobId);
    fixture.database.raw
      .prepare("UPDATE jobs SET status='failed' WHERE id=?")
      .run(jobId);
    await check("post /jobs/{id}/retry", 202, jobId);
    await check("post /jobs/{id}/retry", 200, jobId);
    await check("delete /jobs/{id}", 202, jobId);
    await check("post /jobs/bulk-delete", 202, { ids: [jobId] });

    const { jobId: svgJobId } = (await check("post /jobs/render-tickets", 201, {
      ...render,
      outputs: ["pdf", "svg"],
    })) as { jobId: string };
    const now = new Date().toISOString(),
      sha256 = "e".repeat(64);
    fixture.database.raw
      .prepare("UPDATE jobs SET status='failed', completed_at=? WHERE id=?")
      .run(now, svgJobId);
    fixture.database.raw
      .prepare(
        `
      INSERT INTO job_output_stages
        (job_id,source_sha256,source_id,entrypoint,project_revision_id,renderer_image,
         pdf_status,svg_status,pdf_generation,pdf_sha256,synctex_sha256,pdf_completed_at)
      SELECT id,source_sha256,source_id,entrypoint,project_revision_id,?,
             'succeeded','failed',1,?,?,?
      FROM jobs WHERE id=?
    `,
      )
      .run(
        process.env.RENDERER_IMAGE ?? "fixture",
        sha256,
        "f".repeat(64),
        now,
        svgJobId,
      );
    fixture.database.artifacts.insert({
      id: "artifact_svg_retry_pdf",
      job_id: svgJobId,
      type: "pdf",
      relative_path: "result.pdf",
      storage_generation: 1,
      size: 5,
      sha256,
      created_at: now,
    });
    await expect(
      check("post /jobs/{id}/retry-svg", 202, svgJobId),
    ).resolves.toEqual({ id: svgJobId, reused: false });
    await expect(
      check("post /jobs/{id}/retry-svg", 200, svgJobId),
    ).resolves.toEqual({ id: svgJobId, reused: true });
  });

  it("reports the same verified render capabilities to the browser and scoped Admin API keys", async () => {
    const rendererVersion = `example/runtime@sha256:${"a".repeat(64)}`;
    const fixture = await setup(undefined, rendererVersion);
    const { app, environmentRoot, headers } = fixture;
    const engineOutputs = [
      { engine: "lualatex", pdf: true, svg: true, placement: true },
      { engine: "xelatex", pdf: true, svg: false, placement: false },
    ];
    await mkdir(environmentRoot);
    await writeFile(
      join(environmentRoot, "engines.json"),
      JSON.stringify({
        schemaVersion: 1,
        runtimeImage: rendererVersion,
        engines: engineOutputs,
      }),
    );
    const keys = new AdminApiKeysService(fixture);
    const owner = {
      type: "user",
      id: "user_owner",
      userId: "user_owner",
      role: "owner",
    } as const;
    const read = keys.create(owner, "sa_web", {
      name: "Job reader",
      scopes: ["admin:jobs:read"],
    });
    const write = keys.create(owner, "sa_web", {
      name: "Job operator",
      scopes: ["admin:jobs:write"],
    });
    const path = "/admin/api/v1/jobs/render-capabilities";
    const authorize = (apiKey: string) => ({
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    expect((await app.request(path, authorize(read.apiKey))).status).toBe(403);
    const expected = {
      engines: ["lualatex", "xelatex"],
      engineVerification: "verified",
      engineOutputs,
    };
    const web = await app.request("/app/api/v1/environment", { headers });
    expect(web.status).toBe(200);
    await expect(web.json()).resolves.toMatchObject(expected);
    for (const options of [{ headers }, authorize(write.apiKey)]) {
      const admin = await app.request(path, options);
      await expect(
        adminResponse("GET /jobs/render-capabilities", admin, 200),
      ).resolves.toEqual(expected);
    }
  });

  it("rejects fresh CLI renders for unavailable engines and replays accepted jobs after a Runtime change", async () => {
    const origin = "https://latex.example.com";
    const rendererVersion = `example/runtime@sha256:${"b".repeat(64)}`;
    const reducedVersion = `example/runtime@sha256:${"c".repeat(64)}`;
    const readFreeStorageBytes = () => 100_000_000;
    const fixture = await setup(readFreeStorageBytes, rendererVersion);
    const { database, environmentRoot, root, tickets } = fixture;
    const credential = new AdminApiKeysService(fixture).create(
      { type: "user", id: "user_owner", userId: "user_owner", role: "owner" },
      "sa_web",
      { name: "Job operator", scopes: ["admin:jobs:write"] },
    );
    const renderer = createRendererApp({
      database,
      tickets,
      storageRoot: root,
      minFreeStorageBytes: 1,
      readFreeStorageBytes,
      maxUploadBytes: 1_000_000,
      artifactRetentionHours: 24,
    });
    const input = join(root, "input");
    await mkdir(input);
    await writeFile(join(input, "main.tex"), "Fixture input\n");
    await mkdir(environmentRoot);
    const inventory = (runtimeImage: string, engines: string[]) =>
      writeFile(
        join(environmentRoot, "engines.json"),
        JSON.stringify({
          schemaVersion: 1,
          runtimeImage,
          engines: engines.map((engine) => ({
            engine,
            pdf: true,
            svg: false,
            placement: false,
          })),
        }),
      );
    const available = ["lualatex", "pdflatex", "xelatex"];
    const reducedAdmin = createAdminApp({
      ...fixture.deps,
      rendererVersion: reducedVersion,
    });
    let admin = reducedAdmin;
    await inventory(reducedVersion, available);
    const requests: string[] = [];
    vi.stubEnv("LATEX_RENDER_BASE_URL", origin);
    vi.stubEnv("LATEX_RENDER_TRUSTED_ADMIN_ORIGINS", origin);
    vi.stubEnv("LATEX_RENDER_ADMIN_API_KEY", credential.apiKey);
    vi.stubEnv("CF_ACCESS_CLIENT_ID", "");
    vi.stubEnv("CF_ACCESS_CLIENT_SECRET", "");
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const path = new URL(request.url).pathname;
      requests.push(`${request.method} ${path}`);
      return Promise.resolve(
        path.startsWith("/admin/")
          ? admin.fetch(request)
          : renderer.fetch(request),
      );
    });
    const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const run = (...args: string[]) => {
      stdout.mockClear();
      stderr.mockClear();
      return runAdminCli([
        process.execPath,
        "admin",
        "--json",
        "sources",
        ...args,
        "--yes",
      ]);
    };
    const create = (engine: string, key: string) =>
      run(
        "create",
        input,
        "--key",
        "key_web",
        "--render",
        "--engine",
        engine,
        "--idempotency-key",
        key,
      );
    const counts = () =>
      database.raw
        .prepare(
          "SELECT (SELECT COUNT(*) FROM sources) AS sources, (SELECT COUNT(*) FROM jobs) AS jobs",
        )
        .get();
    const expectUnavailable = () => {
      expect(stdout).not.toHaveBeenCalled();
      expect(
        stderr.mock.calls.map(([line]) => String(line)).join(""),
      ).toContain('"code":"RENDER_ENGINE_UNAVAILABLE"');
    };
    try {
      for (const engine of ["platex", "uplatex"]) {
        expect(await create(engine, `unavailable-engine-${engine}`)).toBe(1);
        expectUnavailable();
      }
      expect(counts()).toEqual({ sources: 0, jobs: 0 });
      expect(
        requests.some((request) => /^(PUT |POST .*\/render$)/.test(request)),
      ).toBe(false);

      admin = fixture.app;
      await inventory(rendererVersion, [...available, "platex", "uplatex"]);
      const acceptedKey = "accepted-before-runtime-change";
      expect(await create("platex", acceptedKey)).toBe(0);
      const receipt = String(stdout.mock.calls.at(-1)?.[0]);
      const { sourceId, jobId } = JSON.parse(receipt) as {
        sourceId: string;
        jobId: string;
      };
      expect(database.jobs.get(jobId)?.engine).toBe("platex");
      const sourceOnlyKey = "source-only-before-runtime-change";
      expect(
        await run(
          "create",
          input,
          "--key",
          "key_web",
          "--idempotency-key",
          sourceOnlyKey,
        ),
      ).toBe(0);

      admin = reducedAdmin;
      await inventory(reducedVersion, available);
      expect(await create("platex", sourceOnlyKey)).toBe(1);
      expectUnavailable();
      for (const engine of ["platex", "uplatex"]) {
        expect(
          await run(
            "render",
            sourceId,
            "--api-key-id",
            "key_web",
            "--engine",
            engine,
          ),
        ).toBe(1);
        expectUnavailable();
      }
      requests.length = 0;
      expect(await create("platex", acceptedKey)).toBe(0);
      expect(stdout.mock.calls.at(-1)?.[0]).toBe(receipt);
      expect(requests.some((request) => request.startsWith("PUT "))).toBe(
        false,
      );
      expect(counts()).toEqual({ sources: 1, jobs: 1 });
    } finally {
      stdout.mockRestore();
      stderr.mockRestore();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it("matches the Admin Sources OpenAPI request, response, status and auth contracts", async () => {
    const fixture = await setup();
    const check = jobSourceContract(fixture);
    const id = `source_${"a".repeat(32)}`;
    const removable = `source_${"c".repeat(32)}`;
    for (const sourceId of [id, removable])
      seedSource(fixture.database, sourceId, new Date().toISOString(), [
        "main.tex",
      ]);
    const body = { apiKeyId: "key_web" };

    await check("post /sources/{id}/render", 201, id, body);
    await check("post /sources/{id}/render", 200, id, body);
    await check("post /sources/{id}/render", 400, id, {
      ...body,
      entrypoint: "",
    });
    await check("post /sources/{id}/source-ref", 201, id, body);
    await check("get /sources", 200);
    await check("get /sources/{id}", 200, id);
    await check("delete /sources/{id}", 409, id);
    await check("delete /sources/{id}", 202, removable);
  });

  it("exposes first-page recovery through Web Job detail only while the PDF is retained", async () => {
    const { database, app, headers } = await setup();
    const id = `job_${"a".repeat(32)}`,
      now = new Date().toISOString();
    database.raw
      .prepare(
        `INSERT INTO jobs
      (id,user_id,service_account_id,api_key_id,status,renderer_version,source_size,source_sha256,created_at,updated_at,completed_at)
      VALUES (?,'user_owner','sa_web','key_web','succeeded','test',100,?,?,?,?)`,
      )
      .run(id, "a".repeat(64), now, now, now);
    database.artifacts.insert({
      id: "artifact_pdf",
      job_id: id,
      type: "pdf",
      relative_path: "result.pdf",
      size: 100,
      sha256: "b".repeat(64),
      created_at: now,
    });
    database.previews.register({
      job_id: id,
      pdf_artifact_id: "artifact_pdf",
      pdf_sha256: "b".repeat(64),
      page_count: 1,
      runtime_image: "test",
      created_at: now,
    });
    const appJob = () => app.request(`/app/api/v1/jobs/${id}`, { headers });
    const retryUrl = `/app/api/v1/jobs/${id}/previews/page-1.png`;
    expect(
      await appResponse("GET /jobs/{id}", await appJob(), 200),
    ).toMatchObject({
      status: "succeeded",
      previewRecovery: {
        page: 1,
        state: "missing",
        errorCode: null,
        retryable: true,
        retryUrl,
      },
    });
    const adminJob = await app.request(`/admin/api/v1/jobs/${id}`, { headers });
    expect(await adminJob.json()).toMatchObject({
      status: "succeeded",
      preview_recovery: {
        state: "missing",
        retryUrl: `/admin/api/v1/jobs/${id}/previews/page-1.png`,
      },
    });

    database.transaction(() => database.previews.request(id, 1, now));
    expect(await (await appJob()).json()).not.toHaveProperty("previewRecovery");
    database.raw
      .prepare(
        `UPDATE job_preview_requests
      SET status='failed',attempt=3,error_code='PREVIEW_CONVERSION_FAILED' WHERE job_id=?`,
      )
      .run(id);
    expect(
      await appResponse("GET /jobs/{id}", await appJob(), 200),
    ).toMatchObject({
      status: "succeeded",
      previewRecovery: {
        page: 1,
        state: "failed",
        errorCode: "PREVIEW_CONVERSION_FAILED",
        retryable: false,
        retryUrl: null,
      },
    });
    database.raw
      .prepare(
        "UPDATE jobs SET completed_at='2000-01-01T00:00:00.000Z' WHERE id=?",
      )
      .run(id);
    expect(await (await appJob()).json()).not.toHaveProperty("previewRecovery");
  });

  it("hides internal smoke resources before pagination and blocks direct user/Admin access", async () => {
    const { database, app, headers } = await setup(),
      timestamp = new Date().toISOString(),
      sourceId = `source_${"d".repeat(32)}`,
      jobId = `job_${"d".repeat(32)}`;
    database.raw.exec(`INSERT INTO service_accounts
      (id,owner_user_id,name,client_type,created_at,updated_at,purpose)
      VALUES ('sa_smoke','user_owner','production-smoke-sa_smoke','ci','2026-10-01','2026-10-01','production-smoke');
      INSERT INTO api_keys(id,service_account_id,name,prefix,secret_hash,pepper_id,scopes_json,created_at,created_by)
      VALUES ('key_smoke','sa_smoke','production-smoke','smoke_prefix','hash','v1','["render:create"]','2026-10-01','local-smoke-test');`);
    database.sources.insertReserved({
      id: sourceId,
      ownerUserId: "user_owner",
      serviceAccountId: "sa_smoke",
      size: 100,
      sha256: "d".repeat(64),
      storageKey: `sources/${sourceId}/source.zip`,
      timestamp,
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
    });
    database.jobs.insertReserved({
      id: jobId,
      userId: "user_owner",
      serviceAccountId: "sa_smoke",
      apiKeyId: "key_smoke",
      rendererVersion: "test",
      sourceSize: 100,
      sourceSha256: "d".repeat(64),
      sourceId,
      timestamp,
      reservedOutputBytes: 50,
    });
    database.audit({
      actorType: "local",
      actorId: "0",
      action: "api_key.created",
      targetType: "api_key",
      targetId: "key_smoke",
      result: "success",
      metadata: { smokeTest: true },
    });
    database.audit({
      actorType: "service_account",
      actorId: "sa_smoke",
      action: "render.created",
      targetType: "job",
      targetId: jobId,
      result: "success",
    });

    for (const [path, total] of [
      ["service-accounts", 1],
      ["api-keys", 1],
      ["jobs", 0],
      ["sources", 0],
    ] as const) {
      const response = await app.request(`/admin/api/v1/${path}?pageSize=1`, {
        headers,
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ total, hasMore: false });
      const search = await app.request(
        `/admin/api/v1/${path}?query=production-smoke`,
        { headers },
      );
      expect(await search.json()).toMatchObject({ items: [], total: 0 });
    }
    for (const path of [
      "/admin/api/v1/service-accounts/sa_smoke",
      "/admin/api/v1/api-keys/key_smoke",
      `/admin/api/v1/jobs/${jobId}`,
      `/admin/api/v1/sources/${sourceId}`,
      `/app/api/v1/jobs/${jobId}`,
    ])
      expect((await app.request(path, { headers })).status).toBe(404);
    for (const action of ["cancel", "retry"]) {
      expect(
        (
          await app.request(`/admin/api/v1/jobs/${jobId}/${action}`, {
            method: "POST",
            headers: {
              ...headers,
              "X-CSRF-Token": "1",
              "Idempotency-Key": `internal-${action}-123456789`,
            },
          })
        ).status,
      ).toBe(404);
    }
    expect(
      (
        await app.request(`/admin/api/v1/jobs/${jobId}`, {
          method: "DELETE",
          headers: { ...headers, "X-CSRF-Token": "1" },
        })
      ).status,
    ).toBe(404);
    expect(
      await (await app.request("/app/api/v1/jobs", { headers })).json(),
    ).toMatchObject({ items: [] });
    expect(
      database.apiKeys
        .listRenderIdentities(timestamp)
        .map((row) => row.api_key_id),
    ).toEqual(["key_web"]);
    expect(database.auditLogs.list()).toEqual([]);
    expect(database.auditLogs.search({ page: 1, pageSize: 10 }).total).toBe(0);
    // Internal diagnostics still consume space and admission capacity, and remain
    // available to worker cleanup and their own authenticated ticket operations.
    expect(database.jobs.getOwned(jobId, "user_owner", "sa_smoke")?.id).toBe(
      jobId,
    );
    expect(database.jobs.countActive()).toBe(1);
    expect(database.jobs.countActiveForUser("user_owner")).toBe(1);
    expect(database.jobs.storageUsageForUser("user_owner")).toBe(150);
    expect(
      database.raw.prepare("SELECT COUNT(*) AS count FROM audit_logs").get(),
    ).toEqual({ count: 2 });
    expect(database.jobs.get(jobId)?.status).toBe("reserved");
    database.audit({
      actorType: "system",
      actorId: "fixture-worker",
      action: "render.fixture_finished",
      targetType: "job",
      targetId: jobId,
      result: "success",
    });
    database.audit({
      actorType: "system",
      actorId: "fixture-worker",
      action: "user.unrelated",
      targetType: "job",
      targetId: `job_${"f".repeat(32)}`,
      result: "success",
    });
    // Physical history retention must not make Worker-authored smoke records
    // reappear after the join to the original Job becomes impossible.
    database.raw.prepare("DELETE FROM jobs WHERE id=?").run(jobId);
    expect(database.auditLogs.list().map((row) => row.action)).toEqual([
      "user.unrelated",
    ]);
    expect(database.auditLogs.search({ page: 1, pageSize: 10 }).total).toBe(1);
    expect(
      database.raw
        .prepare("SELECT id FROM internal_resource_tombstones WHERE kind='job'")
        .get(),
    ).toEqual({ id: jobId });
    expect(
      database.raw.prepare("SELECT COUNT(*) AS count FROM audit_logs").get(),
    ).toEqual({ count: 4 });
  });

  it("retries a failed Job using retained input after its orphan deadline", async () => {
    const fixture = await setup(),
      sourceId = `source_${"f".repeat(32)}`,
      jobId = `job_${"f".repeat(32)}`,
      timestamp = new Date().toISOString();
    seedSource(fixture.database, sourceId, timestamp, ["main.tex"]);
    expect(
      fixture.database.jobs.insertQueued({
        id: jobId,
        userId: "user_owner",
        serviceAccountId: "sa_web",
        apiKeyId: "key_web",
        rendererVersion: "test",
        sourceId,
        entrypoint: "main.tex",
        timestamp,
        reservedOutputBytes: 1,
      }),
    ).toBe(1);
    fixture.database.raw
      .prepare("UPDATE jobs SET status='failed' WHERE id=?")
      .run(jobId);
    fixture.database.raw
      .prepare(
        "UPDATE sources SET expires_at='2000-01-01T00:00:00.000Z' WHERE id=?",
      )
      .run(sourceId);
    const response = await fixture.app.request(
      `/admin/api/v1/jobs/${jobId}/retry`,
      {
        method: "POST",
        headers: {
          ...fixture.headers,
          "X-CSRF-Token": "1",
          "Idempotency-Key": "retained-source-admin-retry-123456",
        },
      },
    );
    expect(response.status).toBe(202);
    const body = (await response.json()) as { id: string };
    expect(fixture.database.jobs.get(body.id)).toMatchObject({
      status: "queued",
      source_id: sourceId,
      retry_of_job_id: jobId,
    });
  });

  it("checks storage on ready renders, audits their options, and retries expired Jobs with ready Sources", async () => {
    const f = await registrationFixture();
    const {
      database,
      sourceId,
      project,
      internal,
      remote,
      post,
      actor,
      identity,
    } = f;
    const pressure = { code: "STORAGE_PRESSURE", status: 503 };
    const key = "registration-test-1234567890";
    const request = {
      sourceId,
      engine: "xelatex" as const,
      outputs: ["pdf", "svg"] as ("pdf" | "svg")[],
    };
    const internalReady = () =>
      internal.create(actor, { ...request, project }, key);
    const adminReady = () =>
      post("/admin/api/v1/jobs/render-tickets", key, {
        ...request,
        apiKeyId: actor.apiKeyId,
      });
    const webReady = () =>
      post(
        `/app/api/v1/projects/${project.projectId}/revisions/${project.revisionId}/render`,
        "web-" + key,
      );
    const remoteReady = () =>
      remote.renderProjectRevision(
        identity,
        project.projectId,
        project.revisionId,
        undefined,
        key,
      );

    await expect(internalReady()).rejects.toMatchObject(pressure);
    await expectStoragePressure(await adminReady());
    await expectStoragePressure(await webReady());
    await expect(remoteReady()).rejects.toMatchObject(pressure);
    expect(database.jobs.countActive()).toBe(0);

    f.setFreeBytes(1);
    const {
      value: { jobId },
    } = await internalReady();
    expect((await adminReady()).status).toBe(201);
    expect((await webReady()).status).toBe(201);
    const remoteJob = await remoteReady();
    const audits = database.raw
      .prepare(
        "SELECT action, metadata_json FROM audit_logs WHERE action IN ('render.queued','remote_mcp.render.queued') ORDER BY rowid",
      )
      .all();
    expect(audits).toEqual(
      [true, false, true, true].map((hasRevision, index) => ({
        action: index === 3 ? "remote_mcp.render.queued" : "render.queued",
        metadata_json: JSON.stringify({
          sourceId,
          entrypoint: "main.tex",
          outputs: request.outputs,
          engine: "xelatex",
          fontIds: [],
          ...(hasRevision ? { projectRevisionId: project.revisionId } : {}),
        }),
      })),
    );

    f.setFreeBytes(0);
    await expect(internalReady()).resolves.toMatchObject({ status: 200 });
    expect((await adminReady()).status).toBe(200);
    expect((await webReady()).status).toBe(200);
    await expect(remoteReady()).resolves.toMatchObject({ id: remoteJob.id });
    await expect(
      internal.create(actor, { retrySvgJobId: jobId }, key),
    ).rejects.toMatchObject(pressure);
    const denied = await post(`/admin/api/v1/jobs/${jobId}/retry-svg`, key);
    await expect(
      adminResponse("POST /jobs/{id}/retry-svg", denied, 503),
    ).resolves.toMatchObject({ error: { code: "STORAGE_PRESSURE" } });
    await expectStoragePressure(denied);
    await expectStoragePressure(
      await post(`/app/api/v1/jobs/${jobId}/retry-svg`, key),
    );
    expect(() => remote.retrySvgRender(identity, remoteJob.id, key)).toThrow(
      expect.objectContaining(pressure),
    );

    database.raw
      .prepare(
        "UPDATE jobs SET status='expired',render_status='expired' WHERE id IN (?,?)",
      )
      .run(jobId, remoteJob.id);
    const adminRetry = () => post(`/admin/api/v1/jobs/${jobId}/retry`, key);
    const webRetry = () =>
      post(`/app/api/v1/jobs/${jobId}/retry`, "web-" + key);
    const remoteRetry = () => remote.retryRender(identity, remoteJob.id, key);
    await expectStoragePressure(await adminRetry());
    await expectStoragePressure(await webRetry());
    expect(remoteRetry).toThrow(expect.objectContaining(pressure));

    f.setFreeBytes(1);
    const setSourceStatus = database.raw.prepare(
      "UPDATE sources SET status=? WHERE id=?",
    );
    setSourceStatus.run("expired", sourceId);
    await adminResponse("POST /jobs/{id}/retry", await adminRetry(), 410);
    expect(remoteRetry).toThrow(
      expect.objectContaining({ code: "SOURCE_NOT_READY", status: 409 }),
    );
    setSourceStatus.run("ready", sourceId);
    await expect(
      adminResponse("POST /jobs/{id}/retry", await adminRetry(), 202),
    ).resolves.toMatchObject({ retryOfJobId: jobId });
    await expect(
      appResponse("POST /jobs/{id}/retry", await webRetry(), 202),
    ).resolves.toMatchObject({ retryOfJobId: jobId });
    await expect(
      appResponse("POST /jobs/{id}/retry", await webRetry(), 200),
    ).resolves.toMatchObject({ retryOfJobId: jobId });
    expect(remoteRetry()).toMatchObject({
      retryOf: remoteJob.id,
      status: "queued",
    });
  });

  it("audits each new draft preview once across Internal, web, and MCP", async () => {
    const f = await registrationFixture();
    const {
      database,
      project: { projectId },
      drafts,
      internal,
      remote,
      post,
      actor,
      identity,
    } = f;
    const pressure = { code: "STORAGE_PRESSURE", status: 503 };
    const preview = (
      version: number,
      key = `draft-preview-1234567890-${version}`,
    ) =>
      post(`/app/api/v1/projects/${projectId}/draft/preview`, key, { version });
    const queue = [
      () => internal.createDraftPreview(actor, projectId, 1),
      async () => {
        const response = await preview(2);
        expect(response.status).toBe(202);
        return (await response.json()) as { jobId: string };
      },
      () => remote.queueSharedDraftPreview(identity, projectId, 3),
    ];
    const expected = [];
    for (const [index, create] of queue.entries()) {
      const version = index + 1;
      if (version > 1)
        drafts.update(f.projectActor, projectId, {
          version: version - 1,
          files: [],
        });
      f.setFreeBytes(0);
      if (version === 2) await expectStoragePressure(await preview(version));
      else if (version === 1)
        await expect(create()).rejects.toMatchObject(pressure);
      else expect(create).toThrow(expect.objectContaining(pressure));
      f.setFreeBytes(1);
      const { jobId } = await create();
      f.setFreeBytes(0);
      if (version === 2) {
        const replay = await preview(version);
        expect(replay.status).toBe(202);
        await expect(replay.json()).resolves.toEqual({
          jobId,
          version,
          reused: false,
        });
      }
      await expect(
        (await preview(version, `draft-preview-reuse-${version}`)).json(),
      ).resolves.toMatchObject({
        jobId,
        reused: true,
      });
      expected.push({
        target_id: jobId,
        metadata_json: JSON.stringify({
          projectId,
          draftVersion: version,
          jobId,
        }),
      });
    }
    expect(
      database.raw
        .prepare(
          "SELECT target_id, metadata_json FROM audit_logs WHERE action='render.draft_preview.queued' ORDER BY rowid",
        )
        .all(),
    ).toEqual(expected);
  });

  it("limits every new Job during a long shortage without touching accepted ones", async () => {
    const f = await registrationFixture();
    const {
      database,
      sourceId,
      project,
      internal,
      remote,
      post,
      actor,
      identity,
    } = f;
    const { projectId, revisionId } = project;
    f.setFreeBytes(1);
    const shortage = { code: "RESOURCE_SHORTAGE", status: 503 };
    const limited = async (response: Response) => {
      expect(response.status).toBe(503);
      const body = (await response.json()) as { error: object };
      expect(body).toMatchObject({ error: { code: "RESOURCE_SHORTAGE" } });
      expect(body.error).not.toHaveProperty("details");
      // The time of the recovery is unknown.
      expect(response.headers.has("Retry-After")).toBe(false);
    };
    const key = ["shortage", "test", "request"].join("-");
    const upload = { size: 1, sha256: hash(Buffer.from("x")) };
    const ready = {
      sourceId,
      engine: "xelatex" as const,
      outputs: ["pdf", "svg"] as ("pdf" | "svg")[],
    };
    // Each entry adds one Job through a different client path.
    const http = (
      suffix: string,
    ): Record<string, () => Response | Promise<Response>> => ({
      adminReserved: () =>
        post("/admin/api/v1/jobs/render-tickets", `a-${key}${suffix}`, {
          ...upload,
          apiKeyId: actor.apiKeyId,
        }),
      adminReady: () =>
        post("/admin/api/v1/jobs/render-tickets", `b-${key}${suffix}`, {
          ...ready,
          apiKeyId: actor.apiKeyId,
        }),
      webProject: () =>
        post(
          `/app/api/v1/projects/${projectId}/revisions/${revisionId}/render`,
          `c-${key}${suffix}`,
        ),
    });
    const api = (suffix: string): Record<string, () => Promise<unknown>> => ({
      reserved: () => internal.create(actor, upload, `d-${key}${suffix}`),
      ready: () =>
        internal.create(actor, { ...ready, project }, `e-${key}${suffix}`),
      remoteSource: () =>
        remote.createRender(identity, { sourceId }, `f-${key}${suffix}`),
      remoteProject: () =>
        remote.renderProjectRevision(
          identity,
          projectId,
          revisionId,
          undefined,
          `g-${key}${suffix}`,
        ),
    });
    const draft = (previewKey: string) =>
      post(`/app/api/v1/projects/${projectId}/draft/preview`, previewKey, {
        version: 1,
      });
    database.settings.upsert(
      "max_service_account_active_jobs",
      100,
      "test",
      new Date().toISOString(),
    );

    for (const create of Object.values(http("")))
      expect((await create()).status).toBe(201);
    for (const create of Object.values(api(""))) await create();
    const { jobId: draftId } = (await (await draft(`draft-${key}`)).json()) as {
      jobId: string;
    };
    const { jobId } = (
      await internal.create(actor, { ...ready, project }, `e-${key}`)
    ).value;
    const { id: remoteId } = await remote.createRender(
      identity,
      { sourceId },
      `f-${key}`,
    );
    const { id: retried } = await remote.createRender(
      identity,
      { sourceId },
      `r-${key}`,
    );
    database.raw
      .prepare(
        "UPDATE jobs SET status='failed',render_status='failed' WHERE id=?",
      )
      .run(retried);
    const counts = () =>
      database.raw
        .prepare(
          "SELECT (SELECT COUNT(*) FROM jobs) AS jobs, (SELECT COUNT(*) FROM sources) AS sources, (SELECT COUNT(*) FROM audit_logs) AS audits",
        )
        .get();
    const before = counts(),
      active = database.jobs.countActive();

    measuredShortage(database);
    for (const create of Object.values(http("-new")))
      await limited(await create());
    for (const [name, create] of Object.entries(api("-new")))
      await expect(create(), name).rejects.toMatchObject(shortage);
    await expect(
      remote.createRender(
        identity,
        { inlineSource: "\\documentclass{article}" },
        `i-${key}`,
      ),
    ).rejects.toMatchObject(shortage);
    await limited(await post(`/admin/api/v1/jobs/${retried}/retry`, key));
    await limited(
      await post(`/app/api/v1/jobs/${retried}/retry`, `web-${key}`),
    );
    expect(() => remote.retryRender(identity, retried, key)).toThrow(
      expect.objectContaining(shortage),
    );
    await limited(await post(`/admin/api/v1/jobs/${jobId}/retry-svg`, key));
    expect(() => remote.retrySvgRender(identity, remoteId, key)).toThrow(
      expect.objectContaining(shortage),
    );
    expect(counts()).toEqual(before);
    expect(database.jobs.countActive()).toBe(active);

    // Replays and reused results are not new admissions.
    for (const create of Object.values(http("")))
      expect((await create()).status).toBe(200);
    for (const create of Object.values(api(""))) await create();
    await expect((await draft(`draft-${key}`)).json()).resolves.toMatchObject({
      jobId: draftId,
    });
    await expect(
      (await draft(`draft-reuse-${key}`)).json(),
    ).resolves.toMatchObject({ jobId: draftId, reused: true });
    expect(database.jobs.countActive()).toBe(active);

    // Saving a Draft continues, while a preview of its new version adds a Job.
    f.drafts.update(f.projectActor, projectId, { version: 1, files: [] });
    await limited(
      await post(
        `/app/api/v1/projects/${projectId}/draft/preview`,
        `draft-new-${key}`,
        { version: 2 },
      ),
    );
    expect(() =>
      remote.queueSharedDraftPreview(identity, projectId, 2),
    ).toThrow(expect.objectContaining(shortage));
    expect(database.jobs.get(draftId)?.status).toBe("queued");
    await expect(
      internal.create(actor, { ...ready, project }, `e-${key}-new`),
    ).rejects.toMatchObject(shortage);

    // Accepted Jobs can still be read and canceled.
    expect(
      remote.job({ ...identity, scopes: ["mcp:read"] }, remoteId),
    ).toMatchObject({ status: "queued" });
    expect(
      (await post(`/admin/api/v1/jobs/${jobId}/cancel`, `cancel-${key}`))
        .status,
    ).toBe(202);
    expect(database.jobs.get(jobId)?.status).toBe("canceled");

    database.settings.upsert(
      "worker_admission",
      {
        state: "ready",
        reasons: [],
        checkedAt: new Date().toISOString(),
        shortageSince: null,
      },
      "system",
      new Date().toISOString(),
    );
    expect(
      (await post(`/admin/api/v1/jobs/${retried}/retry`, key)).status,
    ).toBe(202);
  });

  it("defers storage admission for both legacy reservations until upload", async () => {
    const { internal, actor, post, database, renderer } =
      await registrationFixture();
    const request = { size: 1, sha256: hash(Buffer.from("x")) };
    const reserved = await internal.create(
      actor,
      request,
      "legacy-registration-123456",
    );
    expect(reserved.status).toBe(201);
    expect(
      (
        await post(
          "/admin/api/v1/jobs/render-tickets",
          "legacy-registration-123456",
          { ...request, apiKeyId: actor.apiKeyId },
        )
      ).status,
    ).toBe(201);
    const { jobId } = reserved.value;
    if (
      !("uploadTicket" in reserved.value) ||
      typeof reserved.value.uploadTicket !== "string"
    )
      throw new Error("Expected an upload ticket");
    await expectStoragePressure(
      await renderer.request(`/api/v1/jobs/${jobId}/source`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${reserved.value.uploadTicket}`,
          "Content-Type": "application/zip",
          "Content-Length": "1",
        },
        body: "x",
      }),
    );
    expect(database.jobs.get(jobId)?.status).toBe("reserved");
  });

  it.each(["page-1.png", "page-01.png", "page-001.png"])(
    "shows retained metadata and streams authenticated, integrity-labelled artifacts (%s)",
    async (previewName) => {
      const fixture = await setup(),
        jobId = `job_${"a".repeat(32)}`,
        sourceId = `source_${"b".repeat(32)}`,
        now = new Date(),
        started = new Date(now.getTime() - 3_000).toISOString(),
        completed = now.toISOString(),
        pdf = new TextEncoder().encode("%PDF-test"),
        log = new TextEncoder().encode("compile output"),
        errors = new TextEncoder().encode(
          JSON.stringify({ errors: [], warnings: [] }),
        ),
        svg = new TextEncoder().encode(
          '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0"/></svg>',
        );
      seedSource(fixture.database, sourceId, now.toISOString(), [
        "main.tex",
        "images/a.png",
      ]);
      fixture.database.raw
        .prepare(
          `INSERT INTO jobs
      (id,user_id,service_account_id,api_key_id,status,renderer_version,source_size,source_sha256,source_id,entrypoint,created_at,updated_at,queued_at,started_at,completed_at,exit_code,output_size)
      VALUES (?,'user_owner','sa_web','key_web','succeeded','test',100,?,?,? ,?,?,?,?,?,0,?)`,
        )
        .run(
          jobId,
          "1".repeat(64),
          sourceId,
          "main.tex",
          started,
          completed,
          started,
          started,
          completed,
          pdf.length,
        );
      await mkdir(join(fixture.root, "jobs", jobId, "output", "previews"), {
        recursive: true,
      });
      await mkdir(
        join(fixture.root, "jobs", jobId, "output", "svg", "objects"),
        {
          recursive: true,
        },
      );
      await Promise.all([
        store(fixture, jobId, "pdf", "result.pdf", pdf, "artifact_pdf"),
        store(fixture, jobId, "log", "compile.log", log, "artifact_log"),
        store(
          fixture,
          jobId,
          "errors",
          "errors.json",
          errors,
          "artifact_errors",
        ),
        store(
          fixture,
          jobId,
          "svg",
          "svg/objects/math-000001.svg",
          svg,
          "artifact_svg",
        ),
        store(
          fixture,
          jobId,
          "preview",
          `previews/${previewName}`,
          new Uint8Array([1, 2, 3]),
          "artifact_preview",
        ),
      ]);
      const detail = await fixture.app.request(`/admin/api/v1/jobs/${jobId}`, {
        headers: fixture.headers,
      });
      const listed = async (query: string) => {
        const response = await fixture.app.request(
          "/admin/api/v1/jobs" + query,
          { headers: fixture.headers },
        );
        const page = (await adminResponse("GET /jobs", response, 200)) as {
          items: { id: string }[];
        };
        return page.items.find((item) => item.id === jobId);
      };
      expect(await listed("")).not.toHaveProperty("artifacts_available");
      expect(await listed("?includeAvailability=true")).toMatchObject({
        artifacts_available: true,
        pdf_available: true,
      });
      const detailBody = (await adminResponse(
        "GET /jobs/{id}",
        detail,
        200,
      )) as {
        artifacts: Array<{ relative_path: string; size: number }>;
        previews: Array<{ relative_path: string }>;
        [key: string]: unknown;
      };
      expect(detailBody).toMatchObject({
        id: jobId,
        source_id: sourceId,
        entrypoint: "main.tex",
        duration_ms: 3000,
        artifacts_available: true,
        previews: [{ relative_path: `previews/${previewName}` }],
      });
      expect(
        detailBody.artifacts.find(
          (item) => item.relative_path === "result.pdf",
        ),
      ).toMatchObject({ size: pdf.length });
      const download = await fixture.app.request(
        `/admin/api/v1/jobs/${jobId}/artifacts/result.pdf`,
        { headers: fixture.headers },
      );
      expect(download.status).toBe(200);
      expect(download.headers.get("content-disposition")).toContain(
        "attachment",
      );
      expect(download.headers.get("x-artifact-sha256")).toBe(hash(pdf));
      expect(download.headers.get("cache-control")).toContain("no-store");
      await expect(
        adminResponse("GET /jobs/{id}/artifacts/{path}", download, 200),
      ).resolves.toEqual(Buffer.from(pdf));
      const svgDownload = await fixture.app.request(
        `/admin/api/v1/jobs/${jobId}/artifacts/svg/objects/math-000001.svg?disposition=inline`,
        { headers: fixture.headers },
      );
      expect(svgDownload.status).toBe(200);
      expect(svgDownload.headers.get("content-type")).toBe("image/svg+xml");
      expect(svgDownload.headers.get("content-disposition")).toContain(
        "attachment",
      );
      expect(svgDownload.headers.get("x-content-type-options")).toBe("nosniff");
      await expect(
        adminResponse("GET /jobs/{id}/artifacts/{path}", svgDownload, 200),
      ).resolves.toEqual(Buffer.from(svg));
      const logDownload = await fixture.app.request(
        `/app/api/v1/jobs/${jobId}/artifacts/compile.log`,
        { headers: fixture.headers },
      );
      expect(logDownload.headers.has("etag")).toBe(false);
      expect(logDownload.headers.get("content-digest")).toBe(
        `sha-256=:${Buffer.from(hash(log), "hex").toString("base64")}:`,
      );
      await expect(
        appResponse("GET /jobs/{id}/artifacts/{path}", logDownload, 200),
      ).resolves.toEqual(Buffer.from(log));
      const archive = await fixture.app.request(
        `/admin/api/v1/jobs/${jobId}/archive`,
        { headers: fixture.headers },
      );
      expect(archive.status).toBe(200);
      expect(archive.headers.get("content-type")).toBe("application/zip");
      expect(archive.headers.get("cache-control")).toContain("no-store");
      const archiveBytes = (await adminResponse(
        "GET /jobs/{id}/archive",
        archive,
        200,
      )) as Buffer;
      expect(archiveBytes.subarray(0, 4).toString("hex")).toBe("504b0304");
      for (const name of [
        "result.pdf",
        "compile.log",
        "errors.json",
        "svg/objects/math-000001.svg",
        `previews/${previewName}`,
      ])
        expect(archiveBytes.includes(Buffer.from(name))).toBe(true);
      for (const prefix of ["/admin/api/v1", "/app/api/v1"])
        for (const name of new Set([previewName, "page-1.png"])) {
          const response = await fixture.app.request(
            `${prefix}/jobs/${jobId}/previews/${name}`,
            { headers: fixture.headers },
          );
          const conform =
            prefix === "/admin/api/v1" ? adminResponse : appResponse;
          await expect(
            conform("GET /jobs/{id}/previews/{name}", response, 200),
          ).resolves.toEqual(Buffer.from([1, 2, 3]));
        }
      expect(
        fixture.database.raw
          .prepare(
            "SELECT COUNT(*) AS count FROM artifact_download_leases WHERE job_id=?",
          )
          .get(jobId),
      ).toEqual({ count: 0 });
      const inline = await fixture.app.request(
        `/admin/api/v1/jobs/${jobId}/artifacts/result.pdf?disposition=inline`,
        { headers: fixture.headers },
      );
      expect(inline.headers.get("content-disposition")).toContain("inline");
      await inline.arrayBuffer();
      const auditActions = fixture.database.raw
        .prepare(
          "SELECT action FROM audit_logs ORDER BY created_at DESC LIMIT 20",
        )
        .all() as Array<{ action: string }>;
      expect(auditActions.map((row) => row.action)).toEqual(
        expect.arrayContaining([
          "admin.artifact.downloaded",
          "admin.artifact.viewed",
          "admin.artifacts.archive_downloaded",
        ]),
      );
      fixture.database.raw
        .prepare("UPDATE jobs SET completed_at=?,updated_at=? WHERE id=?")
        .run("2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z", jobId);
      const expiredDetail = await fixture.app.request(
        `/admin/api/v1/jobs/${jobId}`,
        { headers: fixture.headers },
      );
      expect(await listed("?includeAvailability=true")).toMatchObject({
        artifacts_available: false,
        pdf_available: false,
      });
      await expect(expiredDetail.json()).resolves.toMatchObject({
        artifacts_available: false,
        artifacts: [],
        previews: [],
      });
      const expiredDownload = await fixture.app.request(
        `/admin/api/v1/jobs/${jobId}/artifacts/result.pdf`,
        { headers: fixture.headers },
      );
      await adminResponse(
        "GET /jobs/{id}/artifacts/{path}",
        expiredDownload,
        410,
      );
      for (const prefix of ["/admin/api/v1", "/app/api/v1"]) {
        const preview = await fixture.app.request(
          `${prefix}/jobs/${jobId}/previews/${previewName}`,
          { headers: fixture.headers },
        );
        expect(preview.status).toBe(410);
        expect(preview.headers.get("Retry-After")).toBeNull();
        const conform =
          prefix === "/admin/api/v1" ? adminResponse : appResponse;
        await expect(
          conform("GET /jobs/{id}/previews/{name}", preview, 410),
        ).resolves.toMatchObject({
          error: { code: "PREVIEW_EXPIRED", retryable: false },
        });
      }
    },
  );

  it("lists, reuses, references, and safely deletes Sources", async () => {
    const fixture = await setup(),
      now = new Date().toISOString(),
      reusable = `source_${"c".repeat(32)}`,
      removable = `source_${"d".repeat(32)}`,
      expiredOnly = `source_${"e".repeat(32)}`;
    seedSource(fixture.database, reusable, now, [
      "main.tex",
      "chapters/one.tex",
    ]);
    seedSource(fixture.database, removable, now, ["main.tex"]);
    seedSource(fixture.database, expiredOnly, now, ["main.tex"]);
    fixture.database.jobs.insertReserved({
      id: `job_${"e".repeat(32)}`,
      userId: "user_owner",
      serviceAccountId: "sa_web",
      apiKeyId: "key_web",
      rendererVersion: "test",
      sourceSize: 100,
      sourceSha256: "1".repeat(64),
      timestamp: now,
      sourceId: expiredOnly,
      reservedOutputBytes: 1,
    });
    fixture.database.raw
      .prepare(
        "UPDATE jobs SET status='expired',render_status='expired',completed_at=?,updated_at=? WHERE source_id=?",
      )
      .run(now, now, expiredOnly);
    const list = await fixture.app.request("/admin/api/v1/sources", {
      headers: fixture.headers,
    });
    expect(list.status).toBe(200);
    expect(((await list.json()) as { items: unknown[] }).items).toHaveLength(3);
    const render = await fixture.app.request(
      `/admin/api/v1/sources/${reusable}/render`,
      {
        method: "POST",
        headers: {
          ...fixture.headers,
          "Content-Type": "application/json",
          "X-CSRF-Token": "1",
          "Idempotency-Key": "source-render-test-123456",
        },
        body: JSON.stringify({
          apiKeyId: "key_web",
          entrypoint: "chapters/one.tex",
          engine: "platex",
        }),
      },
    );
    expect(render.status).toBe(201);
    const rendered = (await render.json()) as { jobId: string };
    expect(fixture.database.jobs.get(rendered.jobId)).toMatchObject({
      source_id: reusable,
      entrypoint: "chapters/one.tex",
      engine: "platex",
    });
    const queued = fixture.database.auditLogs
      .list()
      .find(
        (row) =>
          row.action === "render.queued" && row.target_id === rendered.jobId,
      );
    expect(queued?.metadata_json).toContain('"engine":"platex"');
    const reference = await fixture.app.request(
      `/admin/api/v1/sources/${reusable}/source-ref`,
      {
        method: "POST",
        headers: {
          ...fixture.headers,
          "Content-Type": "application/json",
          "X-CSRF-Token": "1",
        },
        body: JSON.stringify({ apiKeyId: "key_web" }),
      },
    );
    expect(reference.status).toBe(201);
    const referenceBody = (await reference.json()) as { sourceRef: string };
    expect(referenceBody.sourceRef).toMatch(/^source_ref_/);
    const blocked = await fixture.app.request(
      `/admin/api/v1/sources/${reusable}`,
      {
        method: "DELETE",
        headers: { ...fixture.headers, "X-CSRF-Token": "1" },
      },
    );
    expect(blocked.status).toBe(409);
    const deleted = await fixture.app.request(
      `/admin/api/v1/sources/${removable}`,
      {
        method: "DELETE",
        headers: { ...fixture.headers, "X-CSRF-Token": "1" },
      },
    );
    expect(deleted.status).toBe(202);
    expect(fixture.database.sources.get(removable)).toMatchObject({
      status: "deleting",
    });
    const expiredDetail = await fixture.app.request(
      `/admin/api/v1/sources/${expiredOnly}`,
      { headers: fixture.headers },
    );
    await expect(expiredDetail.json()).resolves.toMatchObject({
      deletable: true,
      jobs: [{ status: "expired" }],
    });
    const expiredDeleted = await fixture.app.request(
      `/admin/api/v1/sources/${expiredOnly}`,
      {
        method: "DELETE",
        headers: { ...fixture.headers, "X-CSRF-Token": "1" },
      },
    );
    expect(expiredDeleted.status).toBe(202);
  });
});

describe("shared Runtime inventory", () => {
  it("refreshes warm Web and MCP searches after atomic inventory replacement", async () => {
    const { app, database, root, environmentRoot, headers } = await setup();
    const resource = new URL("https://latex.example.com/mcp");
    const mcp = createRemoteMcpHandler(
      new RemoteRenderService(
        database,
        root,
        "test",
        resource.origin,
        20,
        1_000_000,
        environmentRoot,
      ),
      "test",
    );
    const inventories = ["packages", "fonts"] as const;
    const query = "fixture";
    let id = 0;
    async function expectSearch(
      inventory: (typeof inventories)[number],
      match: string,
    ) {
      const expected = {
        query,
        matches: [match],
        nextCursor: null,
        state: "not_checked",
      };
      const web = await app.request(
        `/app/api/v1/environment/${inventory}/search?query=${query}`,
        { headers },
      );
      expect(web.status).toBe(200);
      await expect(web.json()).resolves.toEqual({
        ...expected,
        ...(inventory === "packages" && {
          check: {
            name: query,
            available: false,
            state: "not_checked",
            reason: "no_matching_runtime_inventory",
          },
        }),
      });

      const response = await mcp.fetch(
        new Request(resource, {
          method: "POST",
          headers: {
            Accept: "application/json, text/event-stream",
            "Content-Type": "application/json",
            "MCP-Protocol-Version": "2025-06-18",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: ++id,
            method: "tools/call",
            params: { name: `search_${inventory}`, arguments: { query } },
          }),
        }),
        {
          authInfo: {
            token: "fixture",
            clientId: "inventory-test",
            scopes: ["mcp:read"],
            resource,
            extra: { userId: "user_owner" },
          },
        },
      );
      expect(response.status).toBe(200);
      const data = (await response.text())
        .split(/\r?\n/)
        .find((line) => line.startsWith("data: "));
      if (data === undefined) throw new Error("MCP response has no data event");
      const result: unknown = JSON.parse(data.slice(6));
      expect(result).toMatchObject({
        result: {
          structuredContent: { success: true, result: { search: expected } },
        },
      });
    }

    await mkdir(environmentRoot);
    for (const inventory of inventories)
      await writeFile(
        join(environmentRoot, `${inventory}.txt`),
        `${query}-${inventory}-old\n`,
      );

    // Keep both readers within the cache TTL while each file is replaced.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      for (const inventory of inventories)
        await expectSearch(inventory, `${query}-${inventory}-old`);
      for (const inventory of inventories) {
        const path = join(environmentRoot, `${inventory}.txt`);
        const replacement = `${query}-${inventory}-new`;
        await writeFile(`${path}.next`, `${replacement}\n`);
        await rename(`${path}.next`, path);
        await expectSearch(inventory, replacement);
      }
    } finally {
      vi.useRealTimers();
    }
  });
});

async function setup(
  readFreeStorageBytes?: () => number,
  rendererVersion = "test",
) {
  const database = new RendererDatabase(":memory:");
  databases.push(database);
  database.migrate();
  const root = await mkdtemp(join(tmpdir(), "admin-results-"));
  const environmentRoot = join(root, "environment");
  roots.push(root);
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
    VALUES ('sa_web','user_owner','Web','generic','active',1,?,?)`,
    )
    .run(now, now);
  database.raw
    .prepare(
      `INSERT INTO api_keys(id,service_account_id,name,prefix,secret_hash,pepper_id,scopes_json,created_at,created_by)
    VALUES ('key_web','sa_web','Browser','lrk_public','hash','v1','["render:create"]',?,'test')`,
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
      verify: (assertion: string) => {
        const subject = assertion === "other-owner" ? assertion : "subject";
        return Promise.resolve({ subject, payload: { sub: subject } });
      },
    } as unknown as AccessJwtVerifier,
    apiKeys = new ApiKeyService(
      database,
      new Map([["v1", Buffer.alloc(32, 1)]]),
      "v1",
    ),
    deps = {
      database,
      apiKeys,
      browserAuth: legacyTestBrowserAuth(database, access),
      deploymentMode: "cloudflare",
      publicOrigin: "https://latex.example.com",
      allowedOrigins: new Set(),
      writeEnabled: true,
      storageRoot: root,
      environmentRoot,
      rendererVersion,
      maxOutputBytes: 1,
      maxQueueLength: 20,
      maxUserStorageBytes: 1_000_000,
      minFreeStorageBytes: 1,
      readFreeStorageBytes,
      activeTicketKid: "v1",
      verificationTicketKids: [],
      artifactRetentionHours: 24,
      renderTickets: {
        tickets,
        rendererPublicUrl: "https://latex.example.com",
      },
    } satisfies Parameters<typeof createAdminApp>[0],
    app = createAdminApp(deps);
  return {
    database,
    deps,
    root,
    environmentRoot,
    app,
    tickets,
    apiKeys,
    headers: { "Cf-Access-Jwt-Assertion": "test" },
  };
}

type OpenApiOperation = {
  security?: object[];
  description: string;
  parameters?: { $ref?: string }[];
  requestBody?: {
    required: boolean;
    content?: { "application/json"?: { schema: object } };
  };
};

function jobSourceContract(fixture: Awaited<ReturnType<typeof setup>>) {
  const { app, apiKeys, headers } = fixture;
  const doc = readOpenApi("openapi/admin.openapi.yaml") as {
    security: object[];
    paths: Record<string, Record<string, OpenApiOperation>>;
    components: {
      parameters: Record<string, { required?: boolean }>;
    };
  };
  const ajv = new Ajv2020({ strict: false });
  addFormats.default(ajv);
  expect(doc.security).toEqual([{ browserSession: [] }, { adminKey: [] }]);
  expect(doc.components.parameters.BrowserCsrf?.required).not.toBe(true);
  expect(doc.components.parameters.JobIdempotencyKey?.required).toBe(true);
  const { apiKey } = new AdminApiKeysService(fixture).create(
    { type: "user", id: "user_owner", userId: "user_owner", role: "owner" },
    "sa_web",
    { name: "Contract test", scopes: ["admin:jobs:read", "admin:jobs:write"] },
  );
  const authenticate = vi.spyOn(apiKeys, "authenticate");

  return async (
    operation: string,
    status: number,
    target?: string | object,
    input?: object,
  ) => {
    const [method = "", path = ""] = operation.split(" ");
    const op = doc.paths[path]?.[method];
    if (!op) throw new Error(`Missing OpenAPI operation ${operation}`);
    const body = typeof target === "string" ? input : target;
    const json = body === undefined ? undefined : JSON.stringify(body);
    const route = path
      .replace("{id}", typeof target === "string" ? target : "missing")
      .replace("{path}", "result.pdf")
      .replace("{name}", "page-1.png");
    const send = (credentials: Record<string, string>) =>
      app.request(`/admin/api/v1${route}`, {
        method: method.toUpperCase(),
        headers: {
          ...credentials,
          ...(json && { "Content-Type": "application/json" }),
        },
        body: json ?? null,
      });
    const hasHeader = (name: string) =>
      op.parameters?.some(
        ({ $ref }) => $ref === `#/components/parameters/${name}`,
      ) ?? false;
    const validate = (
      schema: object | undefined,
      value: unknown,
      valid: boolean,
    ) => {
      const matches = ajv.validate(
        { components: doc.components, allOf: [schema] },
        value,
      );
      expect(matches, `${operation}: ${ajv.errorsText()}`).toBe(valid);
    };
    expect(op.security ?? doc.security, operation).toEqual(doc.security);
    expect((await send({})).status, operation).toBe(401);
    const csrf = hasHeader("BrowserCsrf");
    expect(csrf, operation).toBe(method !== "get");
    if (csrf) expect((await send(headers)).status, operation).toBe(403);
    if (body !== undefined) {
      expect(op.requestBody?.required, operation).toBe(true);
      validate(
        op.requestBody?.content?.["application/json"]?.schema,
        body,
        status !== 400,
      );
    }
    authenticate.mockClear();
    const credentials: Record<string, string> = {
      Authorization: `Bearer ${apiKey}`,
    };
    if (hasHeader("JobIdempotencyKey")) {
      // Same request, same key: a deterministic, non-secret value.
      credentials["Idempotency-Key"] = `contract-${Buffer.from(
        path + (json ?? ""),
      ).toString("base64url")}`.slice(0, 200);
    }
    const response = await send(credentials);
    const scopes = authenticate.mock.calls.map(([, scope]) => scope);
    expect(scopes, operation).toEqual(op.description.match(/admin:jobs:\w+/g));
    return adminResponse(`${method.toUpperCase()} ${path}`, response, status);
  };
}

async function registrationFixture() {
  let freeBytes = 0;
  const readFreeStorageBytes = () => freeBytes;
  const { database, app, root, tickets, apiKeys, headers } =
    await setup(readFreeStorageBytes);
  database.raw.exec(
    "UPDATE service_accounts SET name='External renderer' WHERE id='sa_web'",
  );
  const storage = {
    storageRoot: root,
    minFreeStorageBytes: 1,
    readFreeStorageBytes,
  };
  const origin = "https://latex.example.com";
  const renderer = createRendererApp({
    database,
    tickets,
    ...storage,
    maxUploadBytes: 100,
    artifactRetentionHours: 24,
  });
  const internal = new RenderTicketsService({
    database,
    tickets,
    apiKeys,
    ...storage,
    rendererPublicUrl: origin,
    rendererVersion: "test",
    maxOutputBytes: 1,
    maxQueueLength: 20,
    maxUserStorageBytes: 1_000_000,
  });
  const remote = new RemoteRenderService(
    database,
    root,
    "test",
    origin,
    20,
    1_000_000,
    undefined,
    undefined,
    1,
    24,
    storage,
  );
  const userId = "user_owner",
    serviceAccountId = "sa_web",
    apiKeyId = "key_web";
  const actor = {
    userId,
    serviceAccountId,
    apiKeyId,
    userSecurityVersion: 1,
    serviceAccountSecurityVersion: 1,
    keyKind: "render",
    scopes: ["render:create"],
  } as const;
  const identity = { userId, scopes: ["mcp:render"] } as const;
  const projectActor = { userId, type: "user", id: userId };
  const sourceId = `source_${"a".repeat(32)}`,
    projectId = `project_${"a".repeat(32)}`,
    revisionId = `revision_${"a".repeat(32)}`,
    timestamp = new Date().toISOString();
  seedSource(database, sourceId, timestamp, ["main.tex"]);
  database.projects.insert({
    id: projectId,
    ownerUserId: userId,
    displayName: "Example",
    timestamp,
  });
  database.projects.insertRevision({
    id: revisionId,
    projectId,
    sourceId,
    entrypoint: "main.tex",
    engine: "xelatex",
    displayName: "Example",
    originalFilename: "example.zip",
    outputs: ["pdf", "svg"],
    timestamp,
  });
  const drafts = new ProjectDraftOperations(database);
  drafts.open(projectActor, projectId, revisionId);
  const post = (path: string, key: string, body: object = {}) =>
    app.request(path, {
      method: "POST",
      headers: {
        ...headers,
        "X-CSRF-Token": "1",
        "Idempotency-Key": key,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
  return {
    database,
    sourceId,
    project: { projectId, revisionId },
    projectActor,
    renderer,
    drafts,
    internal,
    remote,
    post,
    actor,
    identity,
    setFreeBytes: (value: number) => {
      freeBytes = value;
    },
  };
}

async function expectStoragePressure(response: Response) {
  expect(response.status).toBe(503);
  await expect(response.json()).resolves.toMatchObject({
    error: { code: "STORAGE_PRESSURE" },
  });
}

function seedSource(
  database: RendererDatabase,
  id: string,
  timestamp: string,
  paths: string[],
) {
  database.sources.insertReserved({
    id,
    ownerUserId: "user_owner",
    size: 100,
    sha256: "1".repeat(64),
    storageKey: `sources/${id}/source.zip`,
    timestamp,
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    dedupeEligible: true,
    oneOffDownload: true,
  });
  database.raw
    .prepare(
      "UPDATE sources SET status='ready',paths_json=?,uploaded_at=? WHERE id=?",
    )
    .run(JSON.stringify(paths), timestamp, id);
}

async function store(
  fixture: Awaited<ReturnType<typeof setup>>,
  jobId: string,
  type: string,
  relativePath: string,
  bytes: Uint8Array,
  id: string,
) {
  await writeFile(
    join(fixture.root, "jobs", jobId, "output", relativePath),
    bytes,
  );
  fixture.database.artifacts.insert({
    id,
    job_id: jobId,
    type,
    relative_path: relativePath,
    size: bytes.length,
    sha256: hash(bytes),
    created_at: new Date().toISOString(),
  });
}

function hash(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function reviewedFixture(
  extraFiles: { path: string; bytes: Buffer }[] = [],
) {
  const fixture = await setup();
  const { database, root, app, headers } = fixture;
  const timestamp = new Date().toISOString();
  for (const role of ["admin", "user"] as const)
    database.users.insertInvitation({
      id: role,
      displayName: role,
      role,
      createdBy: "test",
      timestamp,
    });
  database.serviceAccounts.insert({
    id: "sa_admin",
    ownerUserId: "admin",
    name: "Review",
    clientType: "generic",
    timestamp,
  });
  const keys = new AdminApiKeysService(fixture);
  const owner = {
    type: "user",
    id: "user_owner",
    userId: "user_owner",
    role: "owner",
  } as const;
  database.serviceAccounts.insert({
    id: "sa_user",
    ownerUserId: "user",
    name: "Rendering",
    clientType: "generic",
    timestamp,
  });
  const renderKey = keys.create(owner, "sa_user", {
    name: "Rendering",
    scopes: ["render:create"],
  });
  const key = keys.create(owner, "sa_admin", {
    name: "Review",
    scopes: ["admin:*"],
  });
  const bearer = { Authorization: "Bearer " + key.apiKey };
  const browser = { ...headers, "X-CSRF-Token": "1" };
  const source = "source_" + "e".repeat(32);
  const job = "job_" + "c".repeat(32);
  const bytes = randomBytes(256 * 1024);
  const files = [
    { path: "main.tex", bytes: Buffer.from("test") },
    { path: "画像/data.png", bytes },
    ...extraFiles,
  ];
  const zip = await zipFiles(files, {
    maxArchiveBytes: 1_000_000,
    maxFileBytes: 1_000_000,
    maxExtractedBytes: 1_000_000,
    maxEntries: 10,
    maxFiles: 10,
    maxDepth: 10,
    maxNameLength: 200,
  });
  seedSource(
    database,
    source,
    timestamp,
    files.map(({ path }) => path),
  );
  database.raw
    .prepare(
      "UPDATE sources SET size=?,sha256=?,owner_user_id='user' WHERE id=?",
    )
    .run(zip.length, hash(zip), source);
  await mkdir(join(root, "sources", source), { recursive: true });
  await writeFile(join(root, "sources", source, "source.zip"), zip);
  database.raw
    .prepare(
      `INSERT INTO jobs(id,user_id,service_account_id,api_key_id,status,renderer_version,source_size,source_sha256,source_id,entrypoint,created_at,updated_at,completed_at)
    VALUES (?,'user','sa_user',?,'succeeded','test',?,?,?,'main.tex',?,?,?)`,
    )
    .run(
      job,
      renderKey.id,
      zip.length,
      hash(zip),
      source,
      timestamp,
      timestamp,
      timestamp,
    );
  await mkdir(join(root, "jobs", job, "output"), { recursive: true });
  await store(fixture, job, "pdf", "result.pdf", bytes, "artifact_review");
  const post = (
    path: string,
    body: object,
    credentials: Record<string, string> = bearer,
  ) =>
    app.request("/admin/api/v1/" + path, {
      method: "POST",
      headers: { ...credentials, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const subject = { type: "admin_key", id: key.id };
  const inspect = async (target: typeof subject, credentials = browser) =>
    (await adminResponse(
      "POST /content-access",
      await post("content-access", target, credentials),
      200,
    )) as { enabled: boolean; version: string };
  const changeGrant = async (
    target: typeof subject,
    enabled: boolean,
    credentials = browser,
  ) => {
    const { version } = await inspect(target, credentials);
    return post(
      "content-access",
      { ...target, enabled, expectedVersion: version },
      credentials,
    );
  };
  const grant = (enabled = true) => changeGrant(subject, enabled);
  const download = (data: object = {}) =>
    post("sources/" + source + "/download", { reason: "case 42", ...data });
  const bundle = () =>
    post("jobs/" + job + "/download", {
      reason: "case 42",
      includeSource: true,
    });
  return {
    ...fixture,
    keys,
    owner,
    renderKey,
    subject,
    inspect,
    changeGrant,
    grant,
    post,
    browser,
    bearer,
    source,
    job,
    bytes,
    zip,
    download,
    bundle,
  };
}

describe("separately authorized administration downloads", () => {
  async function keyPage(
    f: Awaited<ReturnType<typeof reviewedFixture>>,
    query = "",
    headers: Record<string, string> = f.browser,
  ) {
    const response = await f.app.request("/admin/api/v1/api-keys" + query, {
      headers,
    });
    const tag = response.headers.get("ETag");
    const page = (await adminResponse("GET /api-keys", response, 200)) as {
      items: { id: string; canReviewContentAccess?: boolean }[];
      nextCursor: string | null;
    };
    return { ...page, tag };
  }

  it("resolves content access per key page and refreshes when only the account owner changes role", async () => {
    const f = await reviewedFixture();
    const regular = f.keys.create(f.owner, "sa_user", {
      name: "Review regular",
      scopes: ["admin:*"],
    });
    const target = { type: "admin_key", id: regular.id };
    f.database.raw
      .prepare(
        "UPDATE api_keys SET created_at='2000-01-01T00:00:00.000Z' WHERE id=?",
      )
      .run(f.subject.id);
    const path = "?query=Review&pageSize=1";
    const first = await keyPage(f, path);
    expect(first.items).toEqual([
      { ...f.database.apiKeys.get(regular.id), canReviewContentAccess: false },
    ]);
    expect(await f.inspect(target)).toMatchObject({
      enabled: false,
      canEnable: false,
    });
    expect((await f.changeGrant(target, true)).status).toBe(403);
    expect(first.nextCursor).toBeTruthy();
    const second = await keyPage(
      f,
      path + "&cursor=" + encodeURIComponent(String(first.nextCursor)),
    );
    expect(second.items).toEqual([
      { ...f.database.apiKeys.get(f.subject.id), canReviewContentAccess: true },
    ]);
    expect(await f.inspect(f.subject)).toMatchObject({
      enabled: false,
      canEnable: true,
    });
    expect(first.tag).toBeTruthy();
    f.database.raw.exec("UPDATE users SET role='admin' WHERE id='user'");
    const refreshed = await keyPage(f, path, {
      ...f.browser,
      "If-None-Match": String(first.tag),
    });
    expect(refreshed.items[0]?.canReviewContentAccess).toBe(true);
    expect(refreshed.tag).not.toBe(first.tag);
    f.database.raw.exec("UPDATE users SET status='disabled' WHERE id='user'");
    expect((await keyPage(f, path)).items[0]?.canReviewContentAccess).toBe(
      false,
    );
    for (const subject of [target, { type: "user", id: "user" }]) {
      expect(await f.inspect(subject)).toMatchObject({
        enabled: false,
        canEnable: false,
      });
      expect((await f.changeGrant(subject, true)).status).toBe(403);
    }
  });

  it.each(["account", "expired", "revoked"])(
    "keeps only revocation available for an existing grant after deactivation (%s)",
    async (reason) => {
      const f = await reviewedFixture();
      expect((await f.grant()).status).toBe(200);
      const now = new Date().toISOString();
      if (reason === "account")
        f.database.serviceAccounts.setStatus("sa_admin", "disabled", now);
      else if (reason === "expired")
        f.database.raw
          .prepare("UPDATE api_keys SET expires_at=? WHERE id=?")
          .run(now, f.subject.id);
      else f.keys.revoke(f.owner, f.subject.id);
      const menu = async () =>
        (await keyPage(f, "?serviceAccountId=sa_admin")).items[0]
          ?.canReviewContentAccess;
      expect(await menu()).toBe(true);
      expect(await f.inspect(f.subject)).toMatchObject({
        enabled: true,
        canEnable: false,
      });
      expect((await f.grant()).status).toBe(403);
      expect((await f.grant(false)).status).toBe(200);
      expect(await menu()).toBe(false);
      expect(await f.inspect(f.subject)).toMatchObject({
        enabled: false,
        canEnable: false,
      });
    },
  );

  it("omits owner menu data for bearer keys and administrator sessions", async () => {
    const f = await reviewedFixture();
    await f.grant();
    f.database.raw.exec("UPDATE users SET role='owner' WHERE id='admin'");
    f.database.raw.exec("UPDATE users SET role='admin' WHERE id='user_owner'");
    for (const headers of [f.bearer, f.browser]) {
      const page = await keyPage(f, "", headers);
      expect(page.items.find((row) => row.id === f.subject.id)).toEqual(
        f.database.apiKeys.get(f.subject.id),
      );
    }
  });

  it.each(["user", "admin_key"])(
    "rejects stale Allow and Revoke confirmations for %s even after a round trip",
    async (type) => {
      const f = await reviewedFixture();
      const target = type === "user" ? { type, id: "admin" } : f.subject;
      f.database.users.insertInvitation({
        id: "other-owner",
        displayName: "Other owner",
        role: "owner",
        createdBy: "test",
        timestamp: new Date().toISOString(),
      });
      f.database.raw.exec(
        "UPDATE users SET access_subject='other-owner' WHERE id='other-owner'",
      );
      const other = { ...f.browser, "Cf-Access-Jwt-Assertion": "other-owner" };
      const changes = () =>
        f.database.raw
          .prepare(
            "SELECT actor_id,action FROM audit_logs WHERE target_id=? AND result='success' AND action IN ('admin.content.granted','admin.content.revoked')",
          )
          .all(target.id);
      const confirm = (enabled: boolean, expectedVersion?: string) =>
        f.post(
          "content-access",
          { ...target, enabled, expectedVersion },
          f.browser,
        );

      const initial = await f.inspect(target);
      expect(initial.enabled).toBe(false);
      await adminResponse("POST /content-access", await confirm(true), 400);
      expect(await f.inspect(target)).toEqual(initial);
      expect(changes()).toEqual([]);

      const granted = await adminResponse(
        "POST /content-access",
        await f.changeGrant(target, true, other),
        200,
      );
      const active = await f.inspect(target);
      expect(active).toEqual(granted);
      expect(active.enabled).toBe(true);
      await adminResponse("POST /content-access", await confirm(false), 400);
      expect(await f.inspect(target)).toEqual(active);
      const revoked = await adminResponse(
        "POST /content-access",
        await f.changeGrant(target, false, other),
        200,
      );
      const disabled = await f.inspect(target);
      expect(disabled).toEqual(revoked);
      expect(disabled.enabled).toBe(false);
      expect(disabled.version).not.toBe(initial.version);

      expect(
        await adminResponse(
          "POST /content-access",
          await confirm(true, initial.version),
          409,
        ),
      ).toMatchObject({ error: { code: "CONTENT_ACCESS_CONFLICT" } });
      expect(await f.inspect(target)).toEqual(disabled);
      expect(changes()).toHaveLength(2);
      expect(changes().every((row) => row.actor_id === "other-owner")).toBe(
        true,
      );
      if (type === "admin_key") expect((await f.download()).status).toBe(403);

      await adminResponse(
        "POST /content-access",
        await confirm(true, disabled.version),
        200,
      );
      const restored = await f.inspect(target);
      expect(restored.enabled).toBe(true);
      expect(restored.version).not.toBe(active.version);
      await adminResponse(
        "POST /content-access",
        await confirm(false, active.version),
        409,
      );
      expect(await f.inspect(target)).toEqual(restored);
      expect(changes()).toHaveLength(3);
      await adminResponse(
        "POST /content-access",
        await confirm(false, restored.version),
        200,
      );
      // An earlier revocation must also expire, even if both reviews show disabled.
      await adminResponse(
        "POST /content-access",
        await confirm(true, disabled.version),
        409,
      );
      expect((await f.inspect(target)).enabled).toBe(false);
      expect(changes()).toHaveLength(4);
    },
  );

  it("checks the reviewed version after acquiring the write transaction", async () => {
    const f = await reviewedFixture();
    await f.grant();
    const { version } = await f.inspect(f.subject);
    const transaction = f.database.transaction.bind(f.database);
    const replacement = vi
      .spyOn(f.database, "transaction")
      .mockImplementationOnce((work) => {
        // Another owner replaces the active grant just before this writer gets the lock.
        transaction(() =>
          f.database.raw
            .prepare(
              "UPDATE admin_content_grants SET grant_id=? WHERE actor_type=? AND actor_id=?",
            )
            .run("grant_replacement", f.subject.type, f.subject.id),
        );
        return transaction(work);
      });
    try {
      const result = await f.post(
        "content-access",
        { ...f.subject, enabled: false, expectedVersion: version },
        f.browser,
      );
      await adminResponse("POST /content-access", result, 409);
    } finally {
      replacement.mockRestore();
    }
    const current = await f.inspect(f.subject);
    expect(current.enabled).toBe(true);
    expect(current.version).not.toBe(version);
  });

  it("binds an empty review to its subject and requires owner session CSRF", async () => {
    const f = await reviewedFixture();
    const { version } = await f.inspect(f.subject);
    const change = { ...f.subject, enabled: true, expectedVersion: version };
    expect((await f.post("content-access", change)).status).toBe(403);
    // Even a wildcard key belonging to an owner must be refused.
    f.database.raw.exec("UPDATE users SET role='owner' WHERE id='admin'");
    for (const body of [f.subject, change]) {
      expect((await f.post("content-access", body, f.headers)).status).toBe(
        403,
      );
      expect((await f.post("content-access", body)).status).toBe(403);
    }
    const wrongTarget = { ...change, type: "user", id: "admin" };
    await adminResponse(
      "POST /content-access",
      await f.post("content-access", wrongTarget, f.browser),
      409,
    );
  });

  it("keeps wildcard keys and user grants separate for input downloads", async () => {
    const f = await reviewedFixture();
    expect(
      (await f.post("content-access", { ...f.subject, enabled: true })).status,
    ).toBe(403);
    expect(
      (await f.changeGrant({ type: "user", id: "admin" }, true)).status,
    ).toBe(200);
    expect((await f.download()).status).toBe(403);
    expect((await f.bundle()).status).toBe(403);
    await adminResponse("POST /content-access", await f.grant(), 200);
    for (const data of [
      {},
      { includeSource: false },
      { includeSource: true, artifact: "result.pdf" },
    ])
      expect(
        (
          await f.post("jobs/" + f.job + "/download", {
            reason: "Support",
            ...data,
          })
        ).status,
      ).toBe(400);
    expect((await f.download({ reason: "  " })).status).toBe(400);
    expect((await f.post("jobs/" + f.job + "/download", {})).status).toBe(400);
    f.database.raw.exec("UPDATE users SET role='owner' WHERE id='user'");
    expect((await f.download()).status).toBe(403);
    const pdf = await f.app.request(
      "/admin/api/v1/jobs/" + f.job + "/artifacts/result.pdf",
      { headers: f.bearer },
    );
    expect(Buffer.from(await pdf.arrayBuffer())).toEqual(f.bytes);
    expect((await f.bundle()).status).toBe(403);
  });

  it("protects owner credentials even from a granted administrator", async () => {
    const f = await reviewedFixture();
    await f.grant();
    expect(
      (
        await f.post("service-accounts/sa_web/api-keys", {
          name: "Review",
          scopes: ["render:create"],
        })
      ).status,
    ).toBe(403);
    expect((await f.post("api-keys/key_web/rotate", {})).status).toBe(403);
    expect(f.database.apiKeys.get("key_web")?.revoked_at).toBeNull();
  });

  it("keeps results, audit entries and tickets available without an input grant", async () => {
    const f = await reviewedFixture();
    const base = "/admin/api/v1/jobs/" + f.job;
    const get = (path: string) =>
      f.app.request(base + path, { headers: f.bearer });
    expect(
      Buffer.from(await (await get("/artifacts/result.pdf")).arrayBuffer()),
    ).toEqual(f.bytes);
    const results = await readZipBytes(
      Buffer.from(await (await get("/archive")).arrayBuffer()),
    );
    expect(results.get("result.pdf")).toEqual(f.bytes);
    expect(results.has("source.zip")).toBe(false);
    for (const action of [
      "admin.artifacts.archive_downloaded",
      "admin.artifact.downloaded",
    ])
      expect(
        f.database.raw
          .prepare(
            "SELECT result FROM audit_logs WHERE action=? AND target_id=?",
          )
          .get(action, f.job),
      ).toEqual({ result: "success" });
    const access = await f.post("jobs/" + f.job + "/access-ticket", {});
    const { jobTicket } = (await access.json()) as { jobTicket: string };
    await expect(
      f.tickets.verify(jobTicket, "download", f.job),
    ).resolves.toBeDefined();
  });

  it("keeps render tickets and their replays valid for downloading results", async () => {
    const f = await reviewedFixture();
    for (const status of [201, 200]) {
      const response = await f.post(
        "sources/" + f.source + "/render",
        { apiKeyId: f.renderKey.id, entrypoint: "main.tex", outputs: ["pdf"] },
        { ...f.bearer, "Idempotency-Key": "reviewed-render-ticket" },
      );
      expect(response.status).toBe(status);
      const ticket = (await response.json()) as {
        jobId: string;
        jobTicket: string;
      };
      await expect(
        f.tickets.verify(ticket.jobTicket, "download", ticket.jobId),
      ).resolves.toBeDefined();
    }
  });

  it("requires an explicit owner session grant and keeps it separate from keys", async () => {
    const f = await reviewedFixture();
    const browser = { ...f.browser, Cookie: "test_browser_session=1" };
    await f.app.request("/admin/api/v1/session", { headers: browser });
    const get = () =>
      f.post(
        "sources/" + f.source + "/download",
        { reason: "Support" },
        browser,
      );
    expect((await get()).status).toBe(403);
    expect(
      (await f.changeGrant({ type: "user", id: "user_owner" }, true, browser))
        .status,
    ).toBe(200);
    f.database.raw.exec("UPDATE users SET role='owner' WHERE id='user'");
    expect(Buffer.from(await (await get()).arrayBuffer())).toEqual(f.zip);
    expect((await f.download()).status).toBe(403);
  });

  it("selects individual Source files by their full path beyond 512 characters", async () => {
    const prefix = ("d".repeat(180) + "/").repeat(3);
    expect(prefix.length).toBeGreaterThan(512);
    const files = [
      { path: prefix + "one/data.png", bytes: Buffer.from([0, 255, 1]) },
      { path: prefix + "two/data.png", bytes: Buffer.from([2, 0, 128]) },
    ];
    const f = await reviewedFixture(files);
    await f.grant();
    for (const { path, bytes } of files) {
      const response = await f.download({ file: path, sha256: hash(f.zip) });
      expect(response.headers.get("Content-Type")).toBe(
        "application/octet-stream",
      );
      expect(
        await adminResponse("POST /sources/{id}/download", response, 200),
      ).toEqual(bytes);
    }
    for (const [file, status, code] of [
      [prefix + "One/data.png", 404, "SOURCE_FILE_NOT_FOUND"],
      [prefix + "../main.tex", 422, "ZIP_DOT_PATH"],
      [prefix + "one\\data.png", 422, "INVALID_SOURCE_PATH"],
      ["", 400, "INVALID_REQUEST"],
      ["a".repeat(2_561), 400, "INVALID_REQUEST"],
    ] as const) {
      const response = await f.download({ file });
      expect(response.status).toBe(status);
      await expect(response.json()).resolves.toMatchObject({ error: { code } });
    }
  });

  it("delivers exact files and a matching bundle and records access before delivery", async () => {
    const f = await reviewedFixture();
    await f.grant();
    const response = await f.download({ file: "画像/data.png" });
    const start = f.database.raw
      .prepare("SELECT * FROM audit_logs WHERE action='admin.content.download'")
      .get();
    expect(start).toMatchObject({
      actor_id: f.subject.id,
      target_id: f.source,
      result: "requested",
    });
    expect(JSON.parse(String(start?.metadata_json))).toMatchObject({
      ownerUserId: "user",
      actorUserId: "admin",
      file: "画像/data.png",
      reason: "case 42",
    });
    expect(
      await adminResponse("POST /sources/{id}/download", response, 200),
    ).toEqual(f.bytes);
    expect(
      f.database.raw
        .prepare("SELECT result FROM audit_logs WHERE id=?")
        .get("audit_end_" + String(start?.id)),
    ).toEqual({ result: "success" });
    expect(Buffer.from(await (await f.download()).arrayBuffer())).toEqual(
      f.zip,
    );
    const bytes = (await adminResponse(
      "POST /jobs/{id}/download",
      await f.bundle(),
      200,
    )) as Buffer;
    const entries = await readZipBytes(bytes);
    expect(
      JSON.parse(entries.get("manifest.json")?.toString() ?? ""),
    ).toMatchObject({
      jobId: f.job,
      sourceId: f.source,
      files: expect.arrayContaining([
        expect.objectContaining({ path: "source.zip", sha256: hash(f.zip) }),
        expect.objectContaining({ path: "result.pdf", sha256: hash(f.bytes) }),
      ]) as unknown,
    });
    expect(entries.get("source.zip")).toEqual(f.zip);
    expect(entries.get("result.pdf")).toEqual(f.bytes);
  });

  it.each(["revoke", "disable", "expire", "stop", "disconnect"])(
    "records interruption on %s",
    async (cause) => {
      const f = await reviewedFixture();
      await f.grant();
      const response =
        cause === "revoke" ? await f.download() : await f.bundle();
      expect(response.status).toBe(200);
      if (!response.body) throw new Error("Expected a download stream");
      const reader = response.body.getReader();
      expect((await reader.read()).done).toBe(false);
      if (cause === "disconnect") await reader.cancel();
      else {
        if (cause === "revoke") {
          await f.grant(false);
          await f.grant();
        }
        if (cause === "disable")
          f.database.raw.exec(
            "UPDATE users SET status='disabled' WHERE id='admin'",
          );
        if (cause === "expire")
          f.database.raw.exec(
            "UPDATE jobs SET completed_at='2000-01-01T00:00:00.000Z'",
          );
        if (cause === "stop")
          f.database.settings.upsert(
            "maintenance_mode",
            "lockdown",
            "test",
            new Date().toISOString(),
          );
        await expect(reader.read()).rejects.toBeDefined();
      }
      expect(
        f.database.raw
          .prepare(
            "SELECT result FROM audit_logs WHERE action='admin.content.download' AND result!='requested'",
          )
          .all(),
      ).toEqual([{ result: "canceled" }]);
    },
  );

  it("rejects an expired input for both reviewed routes", async () => {
    const f = await reviewedFixture();
    await f.grant();
    f.database.raw
      .prepare("UPDATE sources SET status='expired' WHERE id=?")
      .run(f.source);
    expect((await f.download()).status).toBe(410);
    expect((await f.bundle()).status).toBe(410);
  });

  it("fails closed on audit failure and rejects stale or changed objects", async () => {
    const f = await reviewedFixture();
    await f.grant();
    const audit = vi.spyOn(f.database, "audit").mockImplementationOnce(() => {
      throw new Error("offline");
    });
    const failure = await f.download();
    expect(failure.status).toBe(500);
    expect(failure.headers.has("Content-Disposition")).toBe(false);
    audit.mockRestore();
    expect((await f.download({ sha256: "0".repeat(64) })).status).toBe(410);
    await writeFile(
      join(f.root, "jobs", f.job, "output", "result.pdf"),
      Buffer.alloc(f.bytes.length),
    );
    expect((await f.bundle()).status).toBe(410);
  });
});

describe("reviewed Job ZIPs for saved project revisions", () => {
  async function savedJob() {
    const f = await reviewedFixture();
    const timestamp = new Date().toISOString();
    const projectId = "project_" + "b".repeat(32);
    const revisionId = "revision_" + "b".repeat(32);
    f.database.projects.insert({
      id: projectId,
      ownerUserId: "user",
      displayName: "Paper",
      timestamp,
    });
    f.database.projects.insertRevision({
      id: revisionId,
      projectId,
      sourceId: f.source,
      entrypoint: "main.tex",
      displayName: "Original",
      originalFilename: "paper.zip",
      timestamp,
    });
    f.database.raw
      .prepare("UPDATE jobs SET project_revision_id=? WHERE id=?")
      .run(revisionId, f.job);
    return { ...f, revisionId };
  }

  it("delivers the owner's exact Source and result and audits the reviewing key", async () => {
    const f = await savedJob();
    await f.grant();
    const bytes = (await adminResponse(
      "POST /jobs/{id}/download",
      await f.bundle(),
      200,
    )) as Buffer;
    const entries = await readZipBytes(bytes);
    expect([...entries.keys()].sort()).toEqual([
      "manifest.json",
      "result.pdf",
      "source.zip",
    ]);
    expect(entries.get("source.zip")).toEqual(f.zip);
    expect(entries.get("result.pdf")).toEqual(f.bytes);
    expect(
      JSON.parse(entries.get("manifest.json")?.toString() ?? ""),
    ).toMatchObject({
      jobId: f.job,
      projectRevisionId: f.revisionId,
      sourceId: f.source,
      inputSha256: hash(f.zip),
      files: [
        { path: "source.zip", size: f.zip.length, sha256: hash(f.zip) },
        { path: "result.pdf", size: f.bytes.length, sha256: hash(f.bytes) },
      ],
    });
    const audit = f.database.raw
      .prepare(
        "SELECT actor_type,actor_id,metadata_json FROM audit_logs WHERE action='admin.content.download' AND target_id=? AND result='success'",
      )
      .get(f.job);
    expect(audit).toMatchObject({
      actor_type: f.subject.type,
      actor_id: f.subject.id,
    });
    expect(JSON.parse(String(audit?.metadata_json))).toMatchObject({
      actorUserId: "admin",
      ownerUserId: "user",
    });
  });

  it("requires a separate content grant for the saved revision", async () => {
    const f = await savedJob();
    await expect(
      adminResponse("POST /jobs/{id}/download", await f.bundle(), 403),
    ).resolves.toMatchObject({ error: { code: "ADMIN_FORBIDDEN" } });
  });

  it("stops streaming when the original grant is replaced", async () => {
    const f = await savedJob();
    await f.grant();
    const response = await f.bundle();
    expect(response.status).toBe(200);
    if (!response.body) throw new Error("Expected a download stream");
    const reader = response.body.getReader();
    expect((await reader.read()).done).toBe(false);
    await f.grant(false);
    await f.grant();
    await expect(reader.read()).rejects.toBeDefined();
  });

  it("rejects a Job whose entrypoint differs from the saved revision", async () => {
    const f = await savedJob();
    await f.grant();
    f.database.raw
      .prepare("UPDATE jobs SET entrypoint='another.tex' WHERE id=?")
      .run(f.job);
    await expect(
      adminResponse("POST /jobs/{id}/download", await f.bundle(), 409),
    ).resolves.toMatchObject({ error: { code: "DELIVERY_TARGET_MISMATCH" } });
  });
});
