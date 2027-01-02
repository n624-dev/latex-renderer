import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import {
  AccessJwtVerifier,
  ApiKeyService,
  BrowserAuthenticationService,
  OidcClient,
  SESSION_COOKIE,
  type AccessIdentity,
} from "@latex-renderer/auth";
import {
  rendererRelayAgentDownloadPath,
  rendererRelayVersion,
} from "../packages/contracts/src/renderer-relay.js";
import { RendererDatabase } from "@latex-renderer/database";
import { TicketService } from "@latex-renderer/ticket";
import { RemoteOAuthService } from "../packages/remote-mcp-core/src/index.js";
import { createAdminApp } from "../apps/admin-api/src/app.js";
import { createLocalRelay } from "../apps/remote-mcp/src/relay-agent.js";
import { LocalRelayGrants } from "../apps/remote-mcp/src/relay-grants.js";
import { legacyTestBrowserAuth } from "./helpers/browser-auth.js";

const origin = "https://latex.example.com";
const resource = `${origin}/mcp`;
const redirectUri = "http://127.0.0.1:49152/callback";
const relayInstanceId = `instance_${"1".repeat(32)}`;
const relaySecret = "test-shared-loopback-credential";
const jobId = `job_${"2".repeat(32)}`;
const databases: RendererDatabase[] = [];
const relayGrantStores: LocalRelayGrants[] = [];

afterEach(() => {
  for (const grants of relayGrantStores.splice(0)) grants.close();
  for (const database of databases.splice(0)) database.close();
});

// Browser sessions, Remote MCP OAuth codes and tokens, local relay grants and
// job tickets are bound to the user's security_version. Only
// permission-relevant attributes may advance it.
describe("user security version and profile edits", () => {
  it.each([
    ["a display-name change", { displayName: "Renamed Target" }],
    ["an unchanged email", { email: "target@example.test" }],
    ["an unchanged role", { role: "user" }],
    [
      "a display-name change with unchanged email and role",
      {
        displayName: "Renamed Again",
        email: "target@example.test",
        role: "user",
      },
    ],
  ])("keeps sessions and OAuth grants after %s", async (_name, body) => {
    const f = fixture();
    const grants = await issueGrants(f);

    const response = await f.app.request("/admin/api/v1/users/target", {
      method: "PATCH",
      headers: mutationHeaders("owner"),
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(200);
    if ("displayName" in body)
      expect(f.database.users.get("target")?.display_name).toBe(
        body.displayName,
      );
    expect(f.database.users.get("target")?.security_version).toBe(1);
    await expectGrantsValid(f, grants);
  });

  it.each([
    [
      "a name change with an unchanged role",
      { displayName: "Renamed", email: "target@example.test", role: "user" },
      [["user.updated", { displayName: "Renamed" }]],
    ],
    [
      "a role change with an unchanged profile",
      { email: "target@example.test", role: "admin" },
      [["user.role_changed", { role: "admin" }]],
    ],
    [
      "a role change together with a new email",
      { email: "new@example.test", role: "admin" },
      [
        ["user.role_changed", { role: "admin" }],
        ["user.updated", { email: "new@example.test" }],
      ],
    ],
    ["a save without changes", { role: "user" }, [["user.updated", {}]]],
  ])("records what changed after %s", async (_name, body, expected) => {
    const f = fixture();
    const response = await f.app.request("/admin/api/v1/users/target", {
      method: "PATCH",
      headers: mutationHeaders("owner"),
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(200);
    expect(
      f.database.raw
        .prepare(
          "SELECT action,metadata_json FROM audit_logs WHERE target_type='user' AND target_id='target' ORDER BY action",
        )
        .all()
        .map((row) => [
          row.action,
          JSON.parse(String(row.metadata_json)) as unknown,
        ]),
    ).toEqual(expected);
  });

  it("keeps sessions and OAuth grants after a display-locale change", async () => {
    const f = fixture();
    const grants = await issueGrants(f);

    expect(f.database.users.setDisplayLocale("target", "en")).toBe(true);
    expect(f.database.users.displayLocale("target")).toBe("en");
    expect(f.database.users.get("target")?.security_version).toBe(1);
    await expectGrantsValid(f, grants);
  });

  it.each([
    ["a role change", { role: "admin" }],
    ["an email change", { email: "changed@example.test" }],
    ["an email removal", { email: null }],
    [
      "a role change combined with a display-name change",
      { role: "admin", displayName: "Promoted Target" },
    ],
  ])("invalidates sessions and OAuth grants after %s", async (_name, body) => {
    const f = fixture();
    const grants = await issueGrants(f);

    const response = await f.app.request("/admin/api/v1/users/target", {
      method: "PATCH",
      headers: mutationHeaders("owner"),
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(200);
    expect(f.database.users.get("target")?.security_version).toBe(2);
    await expectGrantsInvalid(f, grants);
  });

  it("invalidates an email that was previously unset when one is added", async () => {
    const f = fixture();
    f.database.raw
      .prepare("UPDATE users SET email=NULL WHERE id='target'")
      .run();
    const grants = await issueGrants(f);
    expect(
      f.database.users.update(
        "target",
        { email: "added@example.test" },
        new Date().toISOString(),
      ),
    ).toBe(1);
    expect(f.database.users.get("target")?.security_version).toBe(2);
    await expectGrantsInvalid(f, grants);
  });

  it("keeps a cleared email cleared without invalidating", async () => {
    const f = fixture();
    f.database.raw
      .prepare("UPDATE users SET email=NULL WHERE id='target'")
      .run();
    const grants = await issueGrants(f);
    f.database.users.update(
      "target",
      { email: null, displayName: "No Email" },
      new Date().toISOString(),
    );
    expect(f.database.users.get("target")).toMatchObject({
      email: null,
      display_name: "No Email",
      security_version: 1,
    });
    await expectGrantsValid(f, grants);
  });

  it("stores a case-only email change without invalidating (users.email is COLLATE NOCASE)", async () => {
    const f = fixture();
    const grants = await issueGrants(f);

    const response = await f.app.request("/admin/api/v1/users/target", {
      method: "PATCH",
      headers: mutationHeaders("owner"),
      body: JSON.stringify({ email: "Target@Example.TEST" }),
    });
    expect(response.status).toBe(200);
    expect(f.database.users.get("target")).toMatchObject({
      email: "Target@Example.TEST",
      security_version: 1,
    });
    await expectGrantsValid(f, grants);
  });

  it("lets a non-owner admin resend an unchanged role without invalidating", async () => {
    const f = fixture();
    const grants = await issueGrants(f);

    const unchanged = await f.app.request("/admin/api/v1/users/target", {
      method: "PATCH",
      headers: mutationHeaders("admin"),
      body: JSON.stringify({ role: "user", displayName: "Edited By Admin" }),
    });
    expect(unchanged.status).toBe(200);
    expect(f.database.users.get("target")).toMatchObject({
      role: "user",
      display_name: "Edited By Admin",
      security_version: 1,
    });

    const changed = await f.app.request("/admin/api/v1/users/target", {
      method: "PATCH",
      headers: mutationHeaders("admin"),
      body: JSON.stringify({ role: "admin" }),
    });
    expect(changed.status).toBe(403);
    await expect(changed.json()).resolves.toMatchObject({
      error: { code: "OWNER_REQUIRED" },
    });
    expect(f.database.users.get("target")).toMatchObject({
      role: "user",
      security_version: 1,
    });
    await expectGrantsValid(f, grants);
  });

  it("invalidates sessions and OAuth grants after an account-state change", async () => {
    const f = fixture();
    const grants = await issueGrants(f);

    for (const action of ["disable", "enable"]) {
      const response = await f.app.request(
        `/admin/api/v1/users/target/${action}`,
        { method: "POST", headers: mutationHeaders("owner") },
      );
      expect(response.status).toBe(200);
    }
    expect(f.database.users.get("target")).toMatchObject({
      status: "active",
      security_version: 3,
    });
    await expectGrantsInvalid(f, grants);
  });

  it("invalidates sessions and OAuth grants after an external identity is unlinked", async () => {
    const f = fixture();
    const now = new Date().toISOString();
    f.database.browserAuth.insertIdentity({
      id: "identity_target",
      user_id: "target",
      provider: "cloudflare-access",
      issuer: "https://team.cloudflareaccess.com",
      subject: "subject-target-external",
      preferred_username: null,
      email_at_provider: null,
      linked_at: now,
      last_seen_at: now,
    });
    const grants = await issueGrants(f);

    const response = await f.app.request(
      "/admin/api/v1/users/target/identities/identity_target/unlink",
      {
        method: "POST",
        headers: mutationHeaders("owner"),
        body: JSON.stringify({ reason: "Identity replaced" }),
      },
    );
    expect(response.status).toBe(200);
    expect(f.database.users.get("target")?.security_version).toBe(2);
    await expectGrantsInvalid(f, grants);
  });
});

interface Fixture {
  app: ReturnType<typeof createAdminApp>;
  database: RendererDatabase;
  browser: BrowserAuthenticationService;
  oauth: RemoteOAuthService;
  tickets: TicketService;
  relayGrants: LocalRelayGrants;
  relay: ReturnType<typeof createLocalRelay>;
}

interface Grants {
  sessionLabel: string;
  authorizationCode: string;
  clientId: string;
  accessToken: string;
  refreshToken: string;
  relayGrant: string;
  jobTicket: string;
}

const codeVerifier = "v".repeat(64);
let grantCounter = 0;

function fixture(): Fixture {
  const database = new RendererDatabase(":memory:");
  databases.push(database);
  database.migrate();
  seedUser(database, "owner", "owner@example.test", "owner", "subject-owner");
  seedUser(database, "admin", "admin@example.test", "admin", "subject-admin");
  seedUser(database, "target", "target@example.test", "user");
  seedRunningJob(database);
  const identities: Record<
    string,
    Pick<AccessIdentity, "subject" | "email">
  > = {
    owner: { subject: "subject-owner", email: "owner@example.test" },
    admin: { subject: "subject-admin", email: "admin@example.test" },
  };
  const access = {
    verify: (assertion: string) => {
      const identity = identities[assertion];
      if (identity === undefined) throw new Error("Unexpected test assertion");
      return Promise.resolve({
        provider: "cloudflare-access" as const,
        issuer: "https://team.cloudflareaccess.com",
        ...identity,
        payload: { sub: identity.subject, email: identity.email },
      });
    },
  } as unknown as AccessJwtVerifier;
  const browserAuth = legacyTestBrowserAuth(database, access);
  const app = createAdminApp({
    database,
    apiKeys: new ApiKeyService(
      database,
      new Map([["v1", Buffer.alloc(32, 1)]]),
      "v1",
    ),
    browserAuth,
    deploymentMode: "cloudflare",
    publicOrigin: origin,
    allowedOrigins: new Set(),
    writeEnabled: true,
    storageRoot: "/nonexistent",
    rendererVersion: "sha256:" + "0".repeat(64),
    maxOutputBytes: 1,
    maxQueueLength: 100,
    maxUserStorageBytes: 1024,
    minFreeStorageBytes: 1,
    activeTicketKid: "v1",
    verificationTicketKids: [],
  });
  const browser = new BrowserAuthenticationService({
    database,
    publicOrigin: origin,
    passwordPepper: Buffer.alloc(32, 7),
    scryptLogN: 12,
    oidc: new OidcClient({
      issuer: "https://id.example.test/tenant",
      clientId: "fixture",
      clientSecret: "synthetic-fixture-secret",
      publicOrigin: origin,
    }),
    access: new AccessJwtVerifier(
      "https://fixture.cloudflareaccess.com",
      "fixture-audience",
    ),
    mode: "password",
  });
  const oauth = new RemoteOAuthService(database, origin, resource);
  const tickets = new TicketService(
    database,
    "latex-renderer",
    "latex-render",
    { kid: "v1", secret: Buffer.alloc(32, 9) },
    [],
  );
  const relayGrants = new LocalRelayGrants(":memory:");
  relayGrantStores.push(relayGrants);
  const relay = createLocalRelay(
    {
      database,
      browserAuth,
      // Only the local download path is exercised; it never reaches MCP.
      get mcp(): never {
        throw new Error("Unexpected MCP dispatch");
      },
      publicOrigin: origin,
      relayDownload: (_identity, target, offset) =>
        Promise.resolve({
          sha256: target.sha256,
          size: 4,
          offset,
          mimeType: "application/pdf",
          data: "JVBERg==",
        }),
    },
    {
      grants: relayGrants,
      secret: relaySecret,
      instanceId: relayInstanceId,
      agentOrigin: "http://127.0.0.1:3111",
    },
  );
  return { app, database, browser, oauth, tickets, relayGrants, relay };
}

// Issues a browser session, an unused authorization code, an access / refresh
// token pair, a local relay grant and a job ticket for the target user at its
// current security version.
async function issueGrants(f: Fixture): Promise<Grants> {
  grantCounter += 1;
  const sessionLabel = `session-${String(grantCounter)}`;
  const user = f.database.users.get("target");
  if (user === undefined) throw new Error("Missing target user");
  const now = Date.now();
  f.database.browserAuth.insertSession({
    token_hash: hash(sessionLabel),
    user_id: "target",
    auth_mode: "password",
    identity_id: null,
    user_security_version: user.security_version,
    csrf_hash: "c".repeat(64),
    created_at: new Date(now).toISOString(),
    last_seen_at: new Date(now).toISOString(),
    idle_expires_at: new Date(now + 60 * 60 * 1000).toISOString(),
    absolute_expires_at: new Date(now + 8 * 60 * 60 * 1000).toISOString(),
    revoked_at: null,
  });
  const client = f.oauth.registerClient({
    clientName: "Test MCP client",
    redirectUris: [redirectUri],
  });
  const authorize = () => {
    const request = f.oauth.validateAuthorizationRequest(
      new URLSearchParams({
        response_type: "code",
        client_id: client.clientId,
        redirect_uri: redirectUri,
        scope: "mcp:render mcp:read",
        resource,
        code_challenge: createHash("sha256")
          .update(codeVerifier)
          .digest("base64url"),
        code_challenge_method: "S256",
      }),
    );
    const code = f.oauth.authorize("target", request).searchParams.get("code");
    if (code === null) throw new Error("Authorization code was not issued");
    return code;
  };
  const tokens = f.oauth.exchangeAuthorizationCode({
    code: authorize(),
    clientId: client.clientId,
    redirectUri,
    codeVerifier,
    resource,
  });
  return {
    sessionLabel,
    authorizationCode: authorize(),
    clientId: client.clientId,
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    relayGrant: f.relayGrants.create(
      "target",
      user.security_version,
      ["mcp:read"],
      now,
    ),
    jobTicket: await f.tickets.issueJob(
      {
        jobId,
        userId: "target",
        serviceAccountId: "sa_target",
        apiKeyId: "key_target",
        userSecurityVersion: user.security_version,
        serviceAccountSecurityVersion: 1,
      },
      "render:create",
    ),
  };
}

function relayDownload(f: Fixture, grant: string): Promise<Response> {
  return f.relay.handle(
    new Request(`http://127.0.0.1:3104${rendererRelayAgentDownloadPath}`, {
      method: "POST",
      headers: {
        Host: "127.0.0.1:3104",
        Authorization: `Bearer ${relaySecret}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        version: rendererRelayVersion,
        instanceId: relayInstanceId,
        grant,
        target: {
          kind: "artifact",
          jobId,
          path: "result.pdf",
          sha256: "a".repeat(64),
        },
        offset: 0,
        limit: 4,
      }),
    }),
  );
}

async function expectGrantsValid(f: Fixture, grants: Grants): Promise<void> {
  expect(
    f.browser.authenticateSession(sessionRequest(grants.sessionLabel))?.user.id,
  ).toBe("target");
  expect(f.oauth.verifyAccessToken(grants.accessToken)).toMatchObject({
    userId: "target",
  });
  expect(
    f.oauth.exchangeAuthorizationCode({
      code: grants.authorizationCode,
      clientId: grants.clientId,
      redirectUri,
      codeVerifier,
      resource,
    }).access_token,
  ).toEqual(expect.any(String));
  expect(
    f.oauth.refresh({
      refreshToken: grants.refreshToken,
      clientId: grants.clientId,
      resource,
    }).refresh_token,
  ).not.toBe(grants.refreshToken);
  const relayed = await relayDownload(f, grants.relayGrant);
  expect(relayed.status).toBe(200);
  await expect(relayed.json()).resolves.toMatchObject({ data: "JVBERg==" });
  await expect(
    f.tickets.verify(grants.jobTicket, "status", jobId),
  ).resolves.toMatchObject({ job_id: jobId, user_id: "target" });
}

async function expectGrantsInvalid(f: Fixture, grants: Grants): Promise<void> {
  expect(
    f.browser.authenticateSession(sessionRequest(grants.sessionLabel)),
  ).toBeUndefined();
  expect(() => f.oauth.verifyAccessToken(grants.accessToken)).toThrow();
  expect(() =>
    f.oauth.exchangeAuthorizationCode({
      code: grants.authorizationCode,
      clientId: grants.clientId,
      redirectUri,
      codeVerifier,
      resource,
    }),
  ).toThrow("User authorization changed");
  expect(() =>
    f.oauth.refresh({
      refreshToken: grants.refreshToken,
      clientId: grants.clientId,
      resource,
    }),
  ).toThrow("User authorization changed");
  const relayed = await relayDownload(f, grants.relayGrant);
  expect(relayed.status).toBe(401);
  await expect(relayed.json()).resolves.toEqual({
    error: "local_grant_revoked",
  });
  await expect(
    f.tickets.verify(grants.jobTicket, "status", jobId),
  ).rejects.toMatchObject({ code: "TICKET_SECURITY_VERSION_CHANGED" });
}

// A running job owned by the target user, with the service account and API
// key its job ticket is bound to.
function seedRunningJob(database: RendererDatabase): void {
  const now = new Date().toISOString();
  database.raw
    .prepare(
      `INSERT INTO service_accounts(id,owner_user_id,name,client_type,status,security_version,created_at,updated_at)
       VALUES ('sa_target','target','Target','generic','active',1,?,?)`,
    )
    .run(now, now);
  database.raw
    .prepare(
      `INSERT INTO api_keys(id,service_account_id,name,prefix,secret_hash,pepper_id,scopes_json,created_at,created_by)
       VALUES ('key_target','sa_target','Target key','lrk_target','hash','v1','["render:create"]',?,'test')`,
    )
    .run(now);
  database.raw
    .prepare(
      `INSERT INTO jobs
       (id,user_id,service_account_id,api_key_id,status,renderer_version,source_size,source_sha256,created_at,updated_at,queued_at,started_at)
       VALUES (?,'target','sa_target','key_target','running','test',100,?,?,?,?,?)`,
    )
    .run(jobId, "a".repeat(64), now, now, now, now);
}

function seedUser(
  database: RendererDatabase,
  id: string,
  email: string | null,
  role: "owner" | "admin" | "user",
  subject: string | null = null,
): void {
  const now = new Date().toISOString();
  database.raw
    .prepare(
      `INSERT INTO users
       (id,access_subject,access_subject_linked_at,access_subject_generation,email,display_name,role,status,security_version,created_by,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,'active',1,'test',?,?)`,
    )
    .run(
      id,
      subject,
      subject === null ? null : now,
      subject === null ? 0 : 1,
      email,
      id,
      role,
      now,
      now,
    );
}

function token(label: string): string {
  return createHash("sha256").update(label).digest("base64url");
}

function hash(label: string): string {
  return createHash("sha256").update(token(label)).digest("hex");
}

function sessionRequest(label: string): Request {
  return new Request(`${origin}/app/`, {
    headers: { Cookie: `${SESSION_COOKIE}=${token(label)}` },
  });
}

function mutationHeaders(assertion: string): Record<string, string> {
  return {
    "Cf-Access-Jwt-Assertion": assertion,
    "X-CSRF-Token": "1",
    "Content-Type": "application/json",
  };
}
