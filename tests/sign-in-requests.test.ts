import { expect, it, onTestFinished, vi } from "vitest";
import {
  AccessJwtVerifier,
  ApiKeyService,
  BrowserAuthenticationService,
  OidcClient,
  oidcStateCookieName,
} from "@latex-renderer/auth";
import {
  RendererDatabase,
  SignInRequests,
  expireSignInRequests,
} from "@latex-renderer/database";
import {
  createAdminApp,
  type AdminDependencies,
} from "../apps/admin-api/src/app.js";
import { decideRequest } from "../apps/admin-api/src/services/sign-in-requests.js";
import { defined } from "./helpers/assert-defined.js";

const origin = "https://example.test";
const path = "/admin/api/v1/users/requests";
const day = 86400000;
function fixture(
  mode: "cloudflare-access" | "oidc" = "cloudflare-access",
  enabled?: boolean,
) {
  const database = new RendererDatabase(":memory:");
  onTestFinished(() => database.close());
  database.migrate();
  const now = new Date();
  const access = new AccessJwtVerifier("https://team.example.test", "test");
  const oidc = new OidcClient({
    issuer: "https://issuer.example.test",
    publicOrigin: origin,
    clientId: "example",
    clientSecret: "a".repeat(32),
  });
  const identity = {
    provider: mode,
    issuer: mode === "oidc" ? oidc.issuer : access.issuer,
    subject: "private-subject",
    name: "Sam\n\u202e",
    email: "sam@example.test",
    expiresAt: new Date(+now + day).toISOString(),
    payload: {},
  };
  vi.spyOn(access, "verify").mockResolvedValue(identity);
  vi.spyOn(oidc, "callback").mockResolvedValue({ identity, returnTo: "/app/" });
  const browserAuth = new BrowserAuthenticationService({
    mode,
    database,
    access,
    oidc,
    publicOrigin: origin,
    now: () => now,
    ...(enabled === undefined ? {} : { requestsEnabled: enabled }),
  });
  const apiKeys = new ApiKeyService(
    database,
    new Map([["test", Buffer.alloc(32, 1)]]),
    "test",
  );
  for (const role of ["owner", "admin", "user"] as const)
    database.users.insertInvitation({
      id: role,
      displayName: role,
      email: role === "user" ? "SAM@example.test" : null,
      role,
      createdBy: "fixture",
      timestamp: now.toISOString(),
    });
  vi.spyOn(apiKeys, "authenticate").mockImplementation((token) => ({
    apiKeyId: "key",
    keyKind: "admin",
    serviceAccountId: "sa",
    userId: token,
    userSecurityVersion: 1,
    serviceAccountSecurityVersion: 1,
    scopes: ["admin:*"],
  }));
  const deps: AdminDependencies = {
    database,
    browserAuth,
    apiKeys,
    deploymentMode: "cloudflare",
    publicOrigin: origin,
    allowedOrigins: new Set([origin]),
    writeEnabled: true,
    storageRoot: ".",
    rendererVersion: "test",
    maxOutputBytes: 1024,
    maxQueueLength: 20,
    maxUserStorageBytes: 1024,
    minFreeStorageBytes: 1,
    activeTicketKid: "test",
    verificationTicketKids: [],
  };
  const app = createAdminApp(deps);
  const headers = {
    "Cf-Access-Jwt-Assertion": "fixture",
    "Content-Type": "application/json",
    Origin: origin,
  };
  const submit = (extra: Record<string, string> = {}, body = {}) =>
    app.request("/auth/request", {
      method: "POST",
      headers: { ...headers, ...extra },
      body: JSON.stringify(body),
    });
  const admin = (suffix = "", body?: object, role = "owner") =>
    app.request(path + suffix, {
      headers: {
        Authorization: "Bearer " + role,
        "Content-Type": "application/json",
      },
      ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
    });
  const queue = new SignInRequests(database);
  const id = () => defined(queue.list(now.toISOString()).items[0]).id;
  const logs = () =>
    JSON.stringify(database.raw.prepare("SELECT * FROM audit_logs").all());
  return {
    app,
    headers,
    now,
    access,
    identity,
    submit,
    admin,
    database,
    deps,
    queue,
    id,
    logs,
  };
}

it("tells the browser when the request instructions apply", async () => {
  for (const [mode, enabled] of [
    ["cloudflare-access", true],
    ["oidc", false],
  ] as const) {
    for (const setting of [undefined, !enabled]) {
      const { app } = fixture(mode, setting);
      expect(await (await app.request("/auth/config")).json()).toMatchObject({
        requestsEnabled: setting ?? enabled,
      });
    }
  }
});

it("does not provision, expose users, or persist before a verified same-origin POST", async () => {
  const { app, headers, submit, admin, database, logs } = fixture();
  expect(
    await (await app.request("/auth/request", { headers })).json(),
  ).toEqual({ state: "available" });
  for (const url of ["/auth/session", "/app/api/v1/me", path])
    expect((await app.request(url, { headers })).status).toBe(403);
  expect((await admin("", undefined, "user")).status).toBe(403);
  expect((await submit({ Origin: "https://other.test" })).status).toBe(403);
  expect((await submit({ "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
  expect((await submit({ "Content-Type": "text/plain" })).status).toBe(400);
  for (const field of ["name", "email", "issuer", "subject", "provider"])
    expect((await submit({}, { [field]: "forged" })).status).toBe(400);
  expect(
    (
      await app.request("/auth/request", {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: "{}",
      })
    ).status,
  ).toBe(401);
  expect(
    database.raw.prepare("SELECT 1 FROM sign_in_requests").get(),
  ).toBeUndefined();
  expect(
    database.raw.prepare("SELECT 1 FROM web_sessions").get(),
  ).toBeUndefined();
  expect(logs()).not.toContain("private-subject");
});
it("approves once under a write lock and never merges by email", async () => {
  const { submit, admin, id, database, logs, app, headers } = fixture();
  for (const response of await Promise.all([submit(), submit()])) {
    expect(response.headers.has("Set-Cookie")).toBe(false);
    expect(await response.json()).toEqual({ state: "waiting" });
  }
  const list: unknown = await (await admin()).json();
  expect(list).toMatchObject({
    count: 1,
    items: [{ emailConflict: true, displayName: "Sam" }],
  });
  expect(JSON.stringify(list)).not.toContain("private-subject");
  const url = "/" + id();
  expect(await (await admin(url)).json()).toMatchObject({
    subject: "private-subject",
  });
  expect(
    (await admin(url + "/approve", { role: "owner" }, "admin")).status,
  ).toBe(403);
  expect(
    (await admin(url + "/approve", { userId: "owner" }, "admin")).status,
  ).toBe(403);
  expect(
    (await admin(url + "/approve", { role: "user", subject: "fake" })).status,
  ).toBe(400);
  const results = await Promise.all([
    admin(url + "/approve", { role: "user" }),
    admin(url + "/approve", { role: "user" }),
  ]);
  expect(results.map((r) => r.status).sort()).toEqual([200, 404]);
  expect(database.users.list()).toHaveLength(4);
  expect(database.browserAuth.identitiesForUser("user")).toEqual([]);
  expect((await app.request("/auth/session", { headers })).status).toBe(200);
  expect(logs()).toContain("sign-in.approved");
  expect(logs()).not.toContain("private-subject");
});
it("rejects a stale actor, unavailable target and changed issuer, then links by explicit ID", async () => {
  const { submit, admin, id, database, deps } = fixture();
  await submit();
  const request = id(),
    url = "/" + request + "/approve";
  expect(() =>
    decideRequest(
      deps,
      { id: "admin", userId: "admin", role: "owner", type: "user" },
      request,
      { role: "owner" },
    ),
  ).toThrow();
  database.raw.exec("UPDATE users SET status='disabled' WHERE id='user'");
  expect((await admin(url, { userId: "user" })).status).toBe(409);
  database.raw.exec(
    "UPDATE users SET status='active' WHERE id='user'; UPDATE sign_in_requests SET issuer='https://other.test'",
  );
  expect((await admin(url, { userId: "user" })).status).toBe(409);
  database.raw.exec(
    "UPDATE sign_in_requests SET issuer='https://team.example.test'",
  );
  expect((await admin(url, { userId: "user" })).status).toBe(200);
  expect(database.browserAuth.identitiesForUser("user")).toMatchObject([
    { subject: "private-subject" },
  ]);
  database.raw.exec("UPDATE users SET status='disabled' WHERE id='user'");
  expect(await (await submit()).json()).toMatchObject({
    error: { code: "ACCOUNT_DISABLED" },
  });
});
it("retires pending approval on a racing manual link and permits manual registration during cooldown", async () => {
  const { submit, admin, deps, id, identity, logs, app, headers, database } =
    fixture();
  await submit();
  const stale = id();
  deps.browserAuth.createExternalIdentity({
    userId: "user",
    subject: identity.subject,
  });
  expect((await admin("/" + stale + "/approve", { role: "user" })).status).toBe(
    404,
  );
  identity.subject = "another";
  await submit();
  const url = "/" + id();
  expect((await admin(url + "/approve", { userId: "user" })).status).toBe(409);
  expect((await admin(url + "/decline", {})).status).toBe(200);
  expect(await (await submit()).json()).toEqual({ state: "cooldown" });
  const retryAt = database.raw
    .prepare(
      "SELECT retry_at FROM sign_in_limits ORDER BY retry_at DESC LIMIT 1",
    )
    .get()?.retry_at;
  expect(retryAt).toBeTypeOf("string");
  expect(
    await (await app.request("/auth/request", { headers })).json(),
  ).toEqual({ state: "cooldown", retryAt });
  deps.browserAuth.createExternalIdentity({
    userId: "admin",
    subject: identity.subject,
  });
  expect(logs()).toContain("sign-in.declined");
});
it("enforces seven days, fourteen days, expiry audit and per-identity limits", () => {
  const { queue, identity, database, now, logs } = fixture();
  const key = { ...identity, displayName: "Test" };
  const submit = (t: number) =>
    database.transaction(() => queue.submit(key, new Date(+now + t)));
  submit(0);
  const first = defined(queue.list(now.toISOString()).items[0]);
  database.transaction(() =>
    queue.decline(queue.get(first.id, now.toISOString()), now),
  );
  expect(submit(7 * day - 1)).toBe("cooldown");
  expect(submit(7 * day)).toBe("waiting");
  const at = new Date(+now + 21 * day).toISOString();
  expect(queue.list(at).count).toBe(0);
  database.transaction(() => expireSignInRequests(database.raw, at));
  expect(logs()).toContain("sign-in.expired");
  expect(logs()).not.toContain(identity.subject);
  expect(submit(21 * day)).toBe("waiting");
  database.raw.exec("DELETE FROM sign_in_requests");
  expect(submit(21 * day + 1)).toBe("busy");
});
it("bounds the rolling hour and total queue", () => {
  const { queue, identity, database, now } = fixture();
  database.transaction(() => {
    for (let i = 0; i <= 500; i++) {
      const at = new Date(+now + Math.floor(i / 60) * 3600000);
      const input = { ...identity, subject: String(i), displayName: "Fixture" };
      if (i === 60) expect(queue.submit(input, now)).toBe("busy");
      expect(queue.submit(input, at)).toBe(i === 500 ? "full" : "waiting");
    }
  });
});
it("respects maintenance, write policy, expiry and provider defaults", async () => {
  for (const mode of ["lockdown", "read-only"]) {
    const { database, submit } = fixture();
    database.settings.upsert(
      "maintenance_mode",
      mode,
      "system",
      new Date().toISOString(),
    );
    expect((await submit()).status).toBe(503);
  }
  const { deps, submit, identity } = fixture();
  deps.writeEnabled = false;
  expect((await submit()).status).toBe(503);
  deps.writeEnabled = true;
  identity.expiresAt = "2000-01-01T00:00:00.000Z";
  expect((await submit()).status).toBe(401);
  expect((await fixture("cloudflare-access", false).submit()).status).toBe(404);
  expect((await fixture("oidc").submit()).status).toBe(404);
});
it("keeps verified OIDC claims server-side and consumes the opaque proof once", async () => {
  const { app, submit, now, database } = fixture("oidc", true);
  const state = "a".repeat(43);
  const callback = () =>
    app.request("/auth/oidc/callback?code=test&state=" + state, {
      headers: { Cookie: oidcStateCookieName(state) + "=" + state },
    });
  const response = await callback();
  expect(response.status).toBe(303);
  expect(response.headers.get("location")).toContain("/login/?request=1");
  const cookie = defined(
    response.headers
      .getSetCookie()
      .find((v) => v.startsWith("__Host-latex_renderer_request=")),
  );
  expect(cookie).toContain("HttpOnly");
  expect(cookie).not.toContain("private-subject");
  const Cookie = defined(cookie.split(";")[0]);
  expect((await submit({ Cookie: Cookie + "x" })).status).toBe(401);
  expect((await submit({ Cookie: Cookie + "; " + Cookie })).status).toBe(401);
  // A request that could not be saved leaves the proof usable.
  database.raw.exec(
    "CREATE TEMP TRIGGER refuse BEFORE INSERT ON main.sign_in_requests BEGIN SELECT RAISE(ABORT,'refused'); END",
  );
  expect((await submit({ Cookie })).status).toBe(500);
  database.raw.exec("DROP TRIGGER refuse");
  expect((await submit({ Cookie })).status).toBe(200);
  expect((await submit({ Cookie })).status).toBe(401);
  expect(
    await (await app.request("/auth/request", { headers: { Cookie } })).json(),
  ).toEqual({ state: "waiting" });
  const next = defined(
    (await callback()).headers
      .getSetCookie()
      .find((v) => v.startsWith("__Host-latex_renderer_request=")),
  );
  now.setMinutes(now.getMinutes() + 6);
  expect((await submit({ Cookie: defined(next.split(";")[0]) })).status).toBe(
    401,
  );
});
it("migrates idempotently with exact triple uniqueness", async () => {
  const { database, submit } = fixture();
  database.migrate();
  expect((await submit()).status).toBe(200);
  expect(() =>
    database.raw.exec(
      "INSERT INTO sign_in_requests SELECT 'second',provider,issuer,subject,display_name,email,requested_at,expires_at FROM sign_in_requests",
    ),
  ).toThrow(/UNIQUE/);
});

it("rolls back provisioning on a link error and rejects browser reviews without a session", async () => {
  const { submit, app, headers, id, deps, database, admin, identity } =
    fixture();
  await submit();
  const url = "/" + id() + "/approve";
  deps.browserAuth.createExternalIdentity({
    userId: "owner",
    subject: "reviewer",
  });
  identity.subject = "reviewer";
  expect(
    (
      await app.request(path + url, {
        method: "POST",
        headers,
        body: JSON.stringify({ role: "user" }),
      })
    ).status,
  ).toBe(401);
  vi.spyOn(deps.browserAuth, "createExternalIdentity").mockImplementationOnce(
    () => {
      throw new Error("link failed");
    },
  );
  expect((await admin(url, { role: "user" })).status).toBe(500);
  expect(database.users.list()).toHaveLength(3);
  expect((await admin(url, { role: "admin" }, "admin")).status).toBe(200);
  expect(database.users.list()).toHaveLength(4);
});
