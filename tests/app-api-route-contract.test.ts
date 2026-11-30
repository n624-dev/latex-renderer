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
      for (const { method, path } of appRoutes(app)) {
        // Keep this independent of the production mutation classifier.
        if (["GET", "HEAD", "OPTIONS"].includes(method)) continue;
        for (const { name, headers, status, code } of cases) {
          const response = await app.request(requestPath(path), {
            method,
            headers: { ...headers, Origin: origin },
          });
          const detail = `${method} ${path} (${name})`;
          expect.soft(response.status, detail).toBe(status);
          await expect.soft(response.json(), detail).resolves.toMatchObject({
            error: { code },
          });
        }
      }
    } finally {
      log.mockRestore();
    }
  });

  it("accepts a mutation with a valid session and matching CSRF token", async () => {
    const response = await app.request("/app/api/v1/me/locale", {
      method: "PATCH",
      headers: {
        Origin: origin,
        Cookie: `${SESSION_COOKIE}=${session.token}; ${CSRF_COOKIE}=${session.csrfToken}`,
        "X-CSRF-Token": session.csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ locale: "en" }),
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ displayLocale: "en" });
  });

  it("limits Web storage details to the signed-in Project owner", async () => {
    if (!database) throw new Error("Missing database");
    const projects = new ProjectOperations(database);
    const project = projects.create(
      { id: userId, userId, type: "user" },
      "Storage",
    );
    const path = `/app/api/v1/projects/${project.id}/storage-usage`;
    expect((await app.request(path)).status).toBe(401);

    const headers = { Cookie: `${SESSION_COOKIE}=${session.token}` };
    const owned = await app.request(path, { headers });
    expect(owned.status).toBe(200);
    await expect(owned.json()).resolves.toMatchObject({
      projectId: project.id,
      project: { sourceAttribution: [], sourceCount: 0 },
      user: { quotaUsedBytes: 0, quotaBytes: 1024 * 1024 },
      physicalBytes: null,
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
    expect(rejected.status).toBe(404);
  });
});
