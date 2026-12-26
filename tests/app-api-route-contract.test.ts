import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  AccessJwtVerifier,
  ApiKeyService,
  BrowserAuthenticationService,
  CSRF_COOKIE,
  SESSION_COOKIE,
  type CreatedBrowserSession,
} from "@latex-renderer/auth";
import { ProjectOperations, RendererDatabase } from "@latex-renderer/database";
import { createAdminApp } from "../apps/admin-api/src/app.js";
import { storageDiagnosticsPreference } from "../packages/contracts/src/index.js";

import {
  normalizedRoute,
  openApiOperations,
} from "./helpers/http-route-contract.js";
import { responseContract } from "./helpers/openapi-response.js";
import { expectLegacyStorageOutput } from "./helpers/storage-diagnostics.js";

const conform = responseContract("app");
const origin = "https://latex.example.test";
const accessHeaders = { "Cf-Access-Jwt-Assertion": "verified-test-assertion" };
const sampleId = "0".repeat(32);
const userId = "user_app_route_contract";

function appRoutes(app: ReturnType<typeof createAdminApp>) {
  return app.routes.filter(({ path }) => /^\/app\/api(?:\/|$)/.test(path));
}

function requestPath(path: string): string {
  return path
    .replace("/jobs/:id", `/jobs/job_${sampleId}`)
    .replace("/projects/:id", `/projects/project_${sampleId}`)
    .replace(":revisionId", `revision_${sampleId}`)
    .replace(/:\w+|\*/g, "sample");
}

describe("App API route contract", () => {
  let database: RendererDatabase | undefined;
  let app: ReturnType<typeof createAdminApp>;
  let session: CreatedBrowserSession;

  beforeAll(async () => {
    database = new RendererDatabase(":memory:");
    database.migrate();
    const subject = "app-route-contract-subject";
    database.users.insertInvitation({
      id: userId,
      displayName: "Route contract user",
      role: "user",
      createdBy: "test",
      timestamp: new Date().toISOString(),
    });
    const access = new AccessJwtVerifier("https://team.example.test", "test");
    vi.spyOn(access, "verify").mockResolvedValue({
      provider: "cloudflare-access",
      issuer: access.issuer,
      subject,
      payload: { sub: subject },
    });
    const browserAuth = new BrowserAuthenticationService({
      database,
      mode: "cloudflare-access",
      publicOrigin: origin,
      access,
    });
    browserAuth.createExternalIdentity({ userId, subject });
    session = await browserAuth.establishSession(
      new Request(`${origin}/auth/session`, { headers: accessHeaders }),
    );
    app = createAdminApp({
      database,
      apiKeys: new ApiKeyService(
        database,
        new Map([["v1", Buffer.alloc(32, 1)]]),
        "v1",
      ),
      browserAuth,
      deploymentMode: "cloudflare",
      publicOrigin: origin,
      allowedOrigins: new Set([origin]),
      writeEnabled: true,
      storageRoot: "/nonexistent",
      rendererVersion: "test",
      maxOutputBytes: 1,
      maxQueueLength: 1,
      maxUserStorageBytes: 1024 * 1024,
      minFreeStorageBytes: 1,
      activeTicketKid: "v1",
      verificationTicketKids: [],
    });
  });

  afterAll(() => {
    vi.restoreAllMocks();
    database?.close();
  });

  it("replaces issued session and CSRF cookies in the request ID header", async () => {
    expect(session.cookies).toHaveLength(2);
    for (const cookie of session.cookies) {
      const pair = cookie.slice(0, cookie.indexOf(";"));
      const reply = await app.request("/health", {
        headers: { "X-Request-Id": pair },
      });
      expect(reply.headers.get("X-Request-Id")).toMatch(/^[a-f0-9-]{36}$/);
    }
  });

  it("matches the documented method and path inventory in both directions", () => {
    const document = readFileSync(
      new URL("../docs/app-api-routes.md", import.meta.url),
      "utf8",
    );
    const inventory = /^```text\r?\n([\s\S]+?)\r?\n```$/m.exec(document)?.[1];
    if (inventory === undefined) throw new Error("Missing App API inventory");
    const actual = new Set(
      appRoutes(app).map(({ method, path }) => `${method} ${path}`),
    );
    expect([...actual].sort()).toEqual(inventory.split(/\r?\n/).sort());
  });

  it("matches the OpenAPI response operations in both directions", () => {
    const operations = openApiOperations("openapi/app.openapi.yaml");
    const expected = operations
      .map(
        ({ method, path }) =>
          `${method} ${normalizedRoute("/app/api/v1" + path)}`,
      )
      .sort();
    const actual = appRoutes(app)
      .map(({ method, path }) => `${method} ${normalizedRoute(path)}`)
      .sort();
    expect(actual).toEqual(expected);
  });

  it("requires a session and validates CSRF on every registered mutation", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const sessionCookie = `${SESSION_COOKIE}=${session.token}`;
    const csrfCookie = `${CSRF_COOKIE}=${session.csrfToken}`;
    const cookie = `${sessionCookie}; ${csrfCookie}`;
    const cases = [
      {
        name: "Access assertion without a session cookie",
        headers: {
          ...accessHeaders,
          Cookie: csrfCookie,
          "X-CSRF-Token": session.csrfToken,
        },
        status: 401,
        code: "SESSION_REQUIRED",
      },
      {
        name: "missing CSRF header",
        headers: { Cookie: cookie },
        status: 403,
        code: "CSRF_TOKEN_REQUIRED",
      },
      {
        name: "missing CSRF cookie",
        headers: {
          Cookie: sessionCookie,
          "X-CSRF-Token": session.csrfToken,
        },
        status: 403,
        code: "CSRF_TOKEN_REQUIRED",
      },
      {
        name: "mismatched CSRF header and cookie",
        headers: { Cookie: cookie, "X-CSRF-Token": "wrong-token" },
        status: 403,
        code: "CSRF_TOKEN_REQUIRED",
      },
      {
        name: "matching CSRF values that do not belong to the session",
        headers: {
          Cookie: `${sessionCookie}; ${CSRF_COOKIE}=wrong-token`,
          "X-CSRF-Token": "wrong-token",
        },
        status: 403,
        code: "CSRF_TOKEN_REQUIRED",
      },
    ];
    try {
      for (const { method, path } of openApiOperations(
        "openapi/app.openapi.yaml",
      )) {
        // Keep this independent of the production mutation classifier.
        if (["GET", "HEAD", "OPTIONS"].includes(method)) continue;
        for (const { name, headers, status, code } of cases) {
          const honoPath = path
            .replace(/\{path\}/g, "*")
            .replace(/\{([^}]+)\}/g, ":$1");
          const response = await app.request(
            requestPath("/app/api/v1" + honoPath),
            {
              method,
              headers: { ...headers, Origin: origin },
            },
          );
          const detail = `${method} ${path} (${name})`;
          await expect
            .soft(conform(`${method} ${path}`, response, status), detail)
            .resolves.toMatchObject({
              error: { code },
            });
        }
      }
    } finally {
      log.mockRestore();
    }
  });

  it("accepts a mutation with a valid session and matching CSRF token", async () => {
    const headers = {
      Cookie: `${SESSION_COOKIE}=${session.token}; ${CSRF_COOKIE}=${session.csrfToken}`,
      "X-CSRF-Token": session.csrfToken,
      "Content-Type": "application/json",
    };
    const setLocale = (requestHeaders: HeadersInit) =>
      app.request("/app/api/v1/me/locale", {
        method: "PATCH",
        headers: requestHeaders,
        body: JSON.stringify({ locale: "en" }),
      });
    const missingOrigin = await setLocale(headers);
    await expect(
      conform("PATCH /me/locale", missingOrigin, 403),
    ).resolves.toMatchObject({
      error: { code: "ORIGIN_REJECTED" },
    });
    const crossSite = await setLocale({
      ...headers,
      Origin: origin,
      "Sec-Fetch-Site": "same-site",
    });
    await expect(
      conform("PATCH /me/locale", crossSite, 403),
    ).resolves.toMatchObject({
      error: { code: "CROSS_SITE_REJECTED" },
    });
    const response = await setLocale({ ...headers, Origin: origin });
    await expect(conform("PATCH /me/locale", response, 200)).resolves.toEqual({
      displayLocale: "en",
    });
    await conform(
      "GET /me",
      await app.request("/app/api/v1/me", {
        headers: { Cookie: `${SESSION_COOKIE}=${session.token}` },
      }),
      200,
    );
  });

  it("enforces pagination and ticket headers with a valid browser session", async () => {
    const cookie = `${SESSION_COOKIE}=${session.token}`;
    const getProjects = (query: string) =>
      app.request(`/app/api/v1/projects?${query}`, {
        headers: { Cookie: cookie },
      });
    await conform("GET /projects", await getProjects("pageSize=100"), 200);
    await expect(
      conform("GET /projects", await getProjects("pageSize=101"), 400),
    ).resolves.toMatchObject({ error: { code: "INVALID_PAGE_SIZE" } });
    await expect(
      conform("GET /projects", await getProjects("cursor=%3F"), 400),
    ).resolves.toMatchObject({ error: { code: "INVALID_CURSOR" } });

    const createSource = (extraHeaders: Record<string, string>, size: number) =>
      app.request("/app/api/v1/source-tickets", {
        method: "POST",
        headers: {
          Cookie: `${cookie}; ${CSRF_COOKIE}=${session.csrfToken}`,
          "X-CSRF-Token": session.csrfToken,
          Origin: origin,
          "Content-Type": "application/json",
          ...extraHeaders,
        },
        body: JSON.stringify({ size, sha256: "0".repeat(64) }),
      });
    await expect(
      conform("POST /source-tickets", await createSource({}, 1), 400),
    ).resolves.toMatchObject({ error: { code: "IDEMPOTENCY_KEY_REQUIRED" } });
    const invalidSize = await createSource(
      { "Idempotency-Key": "source-size-fixture" },
      0,
    );
    await expect(
      conform("POST /source-tickets", invalidSize, 400),
    ).resolves.toMatchObject({ error: { code: "INVALID_REQUEST" } });
  });

  it("limits Web storage details to the signed-in Project owner", async () => {
    if (!database) throw new Error("Missing database");
    const projects = new ProjectOperations(database);
    const project = projects.create(
      { id: userId, userId, type: "user" },
      "Storage",
    );
    const path = `/app/api/v1/projects/${project.id}/storage-usage`;
    const operation = "GET /projects/{id}/storage-usage";
    await conform(operation, await app.request(path), 401);

    const headers = { Cookie: `${SESSION_COOKIE}=${session.token}` };
    const owned = await app.request(path, { headers });
    const result = await conform(operation, owned, 200);
    expect(result).toMatchObject({
      projectId: project.id,
      project: { sourceAttribution: [], sourceCount: 0 },
      user: { quotaUsedBytes: 0, quotaBytes: 1024 * 1024 },
      physicalBytes: null,
    });
    expectLegacyStorageOutput("get_project_storage_usage", {
      success: true,
      operation: "get_project_storage_usage",
      result,
    });
    const extended = await app.request(path, {
      headers: { ...headers, Prefer: storageDiagnosticsPreference },
    });
    await expect(conform(operation, extended, 200)).resolves.toMatchObject({
      project: { jobMetadataBytes: 0 },
      user: {
        jobMetadataBytes: 0,
        quotaOnly: { retainedJobMetadataBytes: 0, otherInternalBytes: 0 },
        draftReplyQuota: { usedBytes: 0, quotaBytes: 32 * 1024 ** 2 },
      },
    });

    const other = "other-owner";
    database.users.insertInvitation({
      id: other,
      displayName: other,
      role: "user",
      createdBy: userId,
      timestamp: new Date().toISOString(),
    });
    const foreign = projects.create(
      { id: other, userId: other, type: "user" },
      "Foreign",
    );
    const rejected = await app.request(
      `/app/api/v1/projects/${foreign.id}/storage-usage`,
      { headers },
    );
    await conform(operation, rejected, 404);
    const write = {
      Origin: origin,
      Cookie: headers.Cookie + "; " + CSRF_COOKIE + "=" + session.csrfToken,
      "X-CSRF-Token": session.csrfToken,
      "Content-Type": "application/json",
    };
    const revisionId = "revision_" + "1".repeat(32),
      revisionIds = [revisionId];
    for (const [route, body] of Object.entries({
      "revision-protection": { revisionId, protected: true },
      "revision-cleanup/plan": { revisionIds },
      "revision-cleanup/apply": { revisionIds, planHash: "0".repeat(64) },
      ["revision-cleanup/status?planHash=" + "0".repeat(64)]: null,
    })) {
      const reply = await app.request(
        `/app/api/v1/projects/${foreign.id}/${route}`,
        body
          ? { method: "POST", headers: write, body: JSON.stringify(body) }
          : { headers },
      );
      expect(reply.status).toBe(404);
    }
    const summary = await app.request("/app/api/v1/storage-usage", { headers });
    expect(await summary.text()).not.toContain(foreign.id);
  });

  it("checks the reviewed plan under the write lock and replays only the same cleanup", async () => {
    if (!database) throw new Error("Missing database");
    const db = database,
      actor = { type: "user", userId, id: userId },
      project = new ProjectOperations(db).create(actor, "Cleanup");
    const timestamp = new Date().toISOString(),
      sourceId = "source_" + "a".repeat(32);
    db.sources.insertReserved({
      id: sourceId,
      ownerUserId: userId,
      size: 123,
      sha256: "a".repeat(64),
      storageKey: "sources/" + sourceId + "/source.zip",
      timestamp,
      expiresAt: "2099-01-01T00:00:00.000Z",
    });
    db.raw
      .prepare("UPDATE sources SET status='ready' WHERE id=?")
      .run(sourceId);
    const [first, second] = ["1", "2", "3"].map((n) => {
      const id = "revision_" + n.repeat(32);
      db.projects.insertRevision({
        id,
        projectId: project.id,
        sourceId,
        displayName: n,
        originalFilename: "main.tex",
        entrypoint: n + ".tex",
        timestamp,
      });
      return id;
    });
    const path = "/app/api/v1/projects/" + project.id + "/revision-";
    const headers = {
      Origin: origin,
      Cookie:
        SESSION_COOKIE +
        "=" +
        session.token +
        "; " +
        CSRF_COOKIE +
        "=" +
        session.csrfToken,
      "X-CSRF-Token": session.csrfToken,
      "Content-Type": "application/json",
    };
    const post = (route: string, body: object) =>
      app.request(path + route, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      });
    const revisionIds = [first, second];
    for (const ids of [[], [first, first], Array(51).fill(first)])
      expect((await post("cleanup/plan", { revisionIds: ids })).status).toBe(
        400,
      );
    const plan = (await (
      await post("cleanup/plan", { revisionIds })
    ).json()) as { planHash: string };
    expect(plan).toMatchObject({
      estimatedSourceBytes: 0,
      sharedSourceBytes: 123,
    });
    const apply = () =>
      post("cleanup/apply", { revisionIds, planHash: plan.planHash });
    const status = () =>
      app.request(path + "cleanup/status?planHash=" + plan.planHash, {
        headers,
      });
    expect(await (await status()).json()).toEqual({ cleanup: null });
    expect(
      (await post("protection", { revisionId: first, protected: true })).status,
    ).toBe(200);
    const conflict = await apply();
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({
      error: {
        code: "REVISION_CLEANUP_CHANGED",
        cleanupRetention: {
          retainedRevisions: [
            { revisionId: first, reasons: ["protected"] },
            { revisionId: second, reasons: ["plan_changed"] },
          ],
        },
      },
    });
    expect(db.projects.revisionCount(project.id)).toBe(3);
    await post("protection", { revisionId: first, protected: false });
    const [a, b] = await Promise.all([apply(), apply()]);
    expect([a.status, b.status]).toEqual([200, 200]);
    const receipt: unknown = await a.json();
    expect(await b.json()).toEqual(receipt);
    expect(await (await status()).json()).toEqual({ cleanup: receipt });
    expect(db.projects.revisionCount(project.id)).toBe(1);
    expect(
      (
        await post("cleanup/apply", {
          revisionIds: [first],
          planHash: plan.planHash,
        })
      ).status,
    ).toBe(409);
  });
});
