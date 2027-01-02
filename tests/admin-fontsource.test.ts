import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  AccessJwtVerifier,
  ApiKeyService,
  BrowserAuthenticationService,
  CSRF_COOKIE,
  SESSION_COOKIE,
} from "@latex-renderer/auth";
import {
  FontUpdates,
  fontFetchAccess,
  fontFetchPolicyKey,
  bindInspectedFontsource,
  checkFontsourcePin,
  fontsourceContinuity,
  RendererDatabase,
} from "@latex-renderer/database";
import { sha256Hex } from "@latex-renderer/shared";
import { createAdminApp } from "../apps/admin-api/src/app.js";
import { beginFontRetirementCheck } from "../packages/database/src/font-retirement-deferral.js";
import { fontGeneration } from "./fixtures/font-generation.js";
import { retireFixture } from "./fixtures/font-retirement.js";
import { fontUpdateWorker, registration } from "./helpers/font-evidence.js";
import { responseContract } from "./helpers/openapi-response.js";

const conform = responseContract("admin");
const origin = "https://example.test";
const path = "@fontsource/demo@1.2.3/files/demo-latin-400-normal.woff2";
const blob = { sha256: sha256Hex("old"), size: 3 };
const previewPath = "/system/fontsource/preview";
const confirmPath = "/system/fontsource/confirm";
type Headers = Record<string, string>;

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "admin-fontsource-"));
  const db = new RendererDatabase(join(root, "db.sqlite"));
  onTestFinished(() => {
    vi.restoreAllMocks();
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  db.migrate();
  vi.spyOn(console, "error").mockImplementation(() => {});
  const timestamp = new Date().toISOString();
  const apiKeys = new ApiKeyService(
    db,
    new Map([["test", Buffer.alloc(32, 1)]]),
    "test",
  );
  const access = new AccessJwtVerifier("https://team.example.test", "test");
  vi.spyOn(access, "verify").mockResolvedValue({
    provider: "cloudflare-access",
    issuer: access.issuer,
    subject: "owner",
    payload: { sub: "owner" },
  });
  const browserAuth = new BrowserAuthenticationService({
    database: db,
    mode: "cloudflare-access",
    publicOrigin: origin,
    access,
  });
  for (const role of ["owner", "admin", "user"] as const) {
    const id = "user_" + role;
    db.users.insertInvitation({
      id,
      displayName: role,
      role,
      createdBy: "fixture",
      timestamp,
    });
    db.serviceAccounts.insert({
      id: "sa_" + role,
      ownerUserId: id,
      name: role,
      clientType: "generic",
      timestamp,
    });
  }
  browserAuth.createExternalIdentity({
    userId: "user_owner",
    subject: "owner",
  });
  async function session() {
    const { token, csrfToken } = await browserAuth.establishSession(
      new Request(origin + "/auth/session", {
        headers: { "Cf-Access-Jwt-Assertion": "fixture" },
      }),
    );
    return {
      Origin: origin,
      Cookie: `${SESSION_COOKIE}=${token}; ${CSRF_COOKIE}=${csrfToken}`,
      "X-CSRF-Token": csrfToken,
    };
  }
  function key(
    role = "admin",
    scope = "admin:system:write",
    kind: "admin" | "render" = "admin",
  ) {
    const credential = apiKeys.create(kind);
    db.apiKeys.insert({
      ...credential,
      serviceAccountId: "sa_" + role,
      name: credential.id,
      scopes: [scope],
      createdAt: timestamp,
      createdBy: "fixture",
    });
    return {
      id: credential.id,
      headers: { Authorization: "Bearer " + credential.token },
    };
  }
  const writer = key();
  const reader = key("admin", "admin:system:read");
  const deps = {
    database: db,
    apiKeys,
    browserAuth,
    deploymentMode: "cloudflare" as const,
    publicOrigin: origin,
    allowedOrigins: new Set([origin]),
    writeEnabled: true,
    storageRoot: root,
    rendererVersion: "fixture",
    maxOutputBytes: 1024,
    maxQueueLength: 20,
    maxUserStorageBytes: 1024,
    minFreeStorageBytes: 1,
    activeTicketKid: "test",
    verificationTicketKids: [],
  };
  const app = createAdminApp(deps);
  bindInspectedFontsource(db.raw, path, blob, "a".repeat(64), () => true);
  db.raw.exec("UPDATE fontsource_continuity SET paused=1");
  mkdirSync(join(root, "fonts"));
  const file = join(root, "fonts", blob.sha256);
  writeFileSync(file, "old");
  const post = (route: string, headers: Headers, body: object = {}) =>
    app.request("/admin/api/v1" + route, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
  const patch = (body: object, headers: Headers = writer.headers) =>
    app.request(updatePath, {
      method: "PATCH",
      headers,
      body: JSON.stringify(body),
    });
  const saves = () =>
    db.raw
      .prepare(
        "SELECT actor_type,actor_id,target_id,metadata_json FROM audit_logs WHERE action='font_update.preferences_saved'",
      )
      .all();
  const preview = async (headers: Headers = writer.headers) => {
    const response = await post(previewPath, headers);
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    return (await conform("POST " + previewPath, response, 200)) as {
      previewToken: string;
    };
  };
  const confirm = (body: object, headers: Headers = writer.headers) =>
    post(confirmPath, headers, body);
  const status = () =>
    app.request("/admin/api/v1/system/status", { headers: reader.headers });
  const audits = () =>
    db.raw
      .prepare(
        "SELECT actor_type,actor_id,result,metadata_json FROM audit_logs WHERE action='fontsource.continuity.confirmed'",
      )
      .all();
  return {
    db,
    app,
    apiKeys,
    browserAuth,
    deps,
    writer,
    reader,
    key,
    session,
    file,
    patch,
    saves,
    post,
    status,
    preview,
    confirm,
    audits,
  };
}

function policyFixture() {
  const f = fixture();
  const route = "/admin/api/v1/system/font-fetch-policy";
  const read = (headers: Headers = f.reader.headers) =>
    f.app.request(route, { headers });
  const save = (body: object, headers: Headers = f.writer.headers) =>
    f.app.request(route, {
      method: "PATCH",
      headers,
      body: JSON.stringify(body),
    });
  const changes = () =>
    f.db.raw
      .prepare(
        "SELECT actor_type,actor_id,metadata_json FROM audit_logs WHERE action='system.config_updated' AND target_type='system_setting' AND target_id=?",
      )
      .all(fontFetchPolicyKey);
  return { ...f, read, save, changes };
}
const policyInput = {
  expectedRevision: 0,
  enabled: true,
  providers: ["google-fonts", "github-releases", "fontsource"],
  allowUsers: true,
};

it.each([true, false])(
  "keeps legacy selections inert on policy reads and writes (Debian only: %s)",
  async (only) => {
    const f = policyFixture();
    const visible = only ? [] : ["google-fonts", "github-releases"];
    const providers = only
      ? ["debian-main"]
      : ["google-fonts", "debian-main", "github-releases"];
    const stored = { enabled: true, providers, allowUsers: false, revision: 7 };
    f.db.settings.upsert(
      fontFetchPolicyKey,
      stored,
      "user_owner",
      new Date().toISOString(),
    );
    const view = {
      enabled: !only,
      providers: visible,
      allowUsers: false,
      revision: 7,
      fontsourcePaused: true,
    };
    expect(await (await f.read()).json()).toEqual(view);
    expect(f.db.settings.value(fontFetchPolicyKey, null)).toEqual(stored);
    for (const enabled of [true, false])
      expect(
        (
          await f.save({
            ...policyInput,
            enabled,
            providers,
            expectedRevision: 7,
          })
        ).status,
      ).toBe(400);
    expect(f.changes()).toEqual([]);
    const saved = await f.save({
      enabled: !only,
      providers: visible,
      allowUsers: true,
      expectedRevision: 7,
    });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({
      ...view,
      allowUsers: true,
      revision: 8,
    });
    expect(f.db.settings.value(fontFetchPolicyKey, null)).toEqual({
      ...stored,
      enabled: !only,
      allowUsers: true,
      revision: 8,
    });
    const edit = {
      ...policyInput,
      providers: ["google-fonts"],
      expectedRevision: 8,
    };
    expect((await f.save(edit)).status).toBe(200);
    expect((await f.save(edit)).status).toBe(409);
    expect(await (await f.read()).json()).toMatchObject({
      enabled: true,
      providers: ["google-fonts"],
      revision: 9,
    });
    expect(f.db.settings.value(fontFetchPolicyKey, null)).toMatchObject({
      providers: only
        ? ["debian-main", "google-fonts"]
        : ["google-fonts", "debian-main"],
    });
    expect(f.changes()).toHaveLength(2);
  },
);

it("reads without initializing existing servers and saves the entire policy with a single audit", async () => {
  const f = policyFixture();
  const original = {
    enabled: false,
    providers: ["google-fonts"],
    allowUsers: false,
    revision: 0,
  };
  const old = await f.read();
  const tag = old.headers.get("ETag") ?? "";
  const conditional = { ...f.reader.headers, "If-None-Match": tag };
  expect(await old.json()).toEqual({ ...original, fontsourcePaused: true });
  expect((await f.read(conditional)).status).toBe(304);
  expect(f.db.settings.get(fontFetchPolicyKey)).toBeUndefined();
  const scopes = () =>
    f.db.raw.prepare("SELECT id,scopes_json FROM api_keys ORDER BY id").all();
  const before = scopes();
  const attempts = await Promise.all([
    f.save(policyInput),
    f.save(policyInput),
  ]);
  expect(attempts.map((r) => r.status).sort()).toEqual([200, 409]);
  const next = {
    enabled: true,
    providers: policyInput.providers,
    allowUsers: true,
    revision: 1,
  };
  const view = { ...next, fontsourcePaused: true };
  expect(await (await f.read(conditional)).json()).toEqual(view);
  expect(f.db.settings.value(fontFetchPolicyKey, null)).toEqual(next);
  expect(f.changes()).toMatchObject([
    { actor_type: "admin_key", actor_id: f.writer.id },
  ]);
  expect(JSON.parse(String(f.changes()[0]?.metadata_json))).toEqual({
    oldValue: JSON.stringify(original),
    newValue: JSON.stringify(next),
    restartRequired: false,
  });
  expect(scopes()).toEqual(before);
  const updates = await f.app.request(updatePath, {
    headers: f.reader.headers,
  });
  expect(await updates.json()).toMatchObject({
    targets: [],
    effective: {
      acquisition: "disabled",
      normalUpdates: "disabled",
      securityUpdates: "disabled",
    },
  });
  const web = {
    kind: "web",
    scope: "private",
    userId: "user_admin",
    securityVersion: 1,
    connectionId: "session",
  } as const;
  const access = fontFetchAccess(f.db, () => web);
  expect(access.enabled).toEqual(["google-fonts", "github-releases"]);
  expect(access.current("fontsource")).toBe(false);
  expect(access.current("google-fonts")).toBe(true);
  expect(
    (await f.save({ ...policyInput, expectedRevision: 1, allowUsers: false }))
      .status,
  ).toBe(200);
  expect(access.current("google-fonts")).toBe(false);
});

it("requires separate read and write permissions and rechecks the page actor before returning cached policy", async () => {
  const f = policyFixture();
  const session = await f.session();
  const mismatched = {
    ...session,
    "X-Expected-Admin-Actor": "admin:user_owner",
  };
  const tag = (await f.read(session)).headers.get("ETag") ?? "";
  for (const headers of [
    f.key("user", "admin:system:read").headers,
    f.writer.headers,
    { ...mismatched, "If-None-Match": tag },
    f.key("admin", "render:create", "render").headers,
  ])
    expect((await f.read(headers)).status).toBe(403);
  for (const headers of [
    f.key("user").headers,
    f.reader.headers,
    mismatched,
    { ...session, "X-CSRF-Token": "wrong" },
    f.key("admin", "render:create", "render").headers,
  ])
    expect((await f.save(policyInput, headers)).status).toBe(403);
  expect((await f.read({})).status).toBe(401);
  expect((await f.save(policyInput, {})).status).toBe(401);
  for (const fields of [
    { providers: ["google-fonts", "google-fonts"] },
    { providers: [] },
    { providers: ["https://example.test"] },
    { providers: ["debian-main"] },
    { providers: ["google-fonts", "debian-main"], enabled: false },
    { allowUsers: 1 },
    { enabled: "false" },
    { allowUsers: undefined },
    { expectedRevision: -1 },
    { fontsourcePaused: false },
    { scopes: ["mcp:fonts:prepare", "render:fonts:prepare"] },
  ])
    expect((await f.save({ ...policyInput, ...fields })).status).toBe(400);
  expect(f.changes()).toEqual([]);
  expect(f.db.settings.get(fontFetchPolicyKey)).toBeUndefined();
  expect((await f.save(policyInput, session)).status).toBe(200);
  expect(f.changes()).toMatchObject([
    { actor_type: "user", actor_id: "user_owner" },
  ]);
});

it("revalidates write authority under lock and rolls back on audit failure", async () => {
  const f = policyFixture();
  const authenticate = f.apiKeys.authenticate.bind(f.apiKeys);
  const auth = vi
    .spyOn(f.apiKeys, "authenticate")
    .mockImplementation((token, scope, options) => {
      if (options?.recordUsage === false) {
        expect(f.db.inWriteTransaction).toBe(true);
        f.db.raw
          .prepare("UPDATE api_keys SET scopes_json='[]' WHERE id=?")
          .run(f.writer.id);
      }
      return authenticate(token, scope, options);
    });
  expect((await f.save(policyInput)).status).toBe(403);
  auth.mockRestore();
  f.db.raw.exec(
    "CREATE TEMP TRIGGER deny_log BEFORE INSERT ON audit_logs BEGIN SELECT RAISE(ABORT,'audit failure'); END",
  );
  expect((await f.save(policyInput)).status).toBe(500);
  f.db.raw.exec("DROP TRIGGER deny_log");
  for (const mode of ["read-only", "lockdown"]) {
    f.db.settings.upsert(
      "maintenance_mode",
      mode,
      "test",
      new Date().toISOString(),
    );
    expect((await f.save(policyInput)).status).toBe(503);
  }
  expect(f.db.settings.get(fontFetchPolicyKey)).toBeUndefined();
  expect(f.changes()).toEqual([]);
});

it("requires an active administrator with write scope or a CSRF-protected session for each step", async () => {
  const f = fixture();
  const session = await f.session();
  const invalidSession = { ...session, "X-CSRF-Token": "wrong" };
  const approval = await f.preview(session);
  for (const headers of [
    invalidSession,
    { ...session, Origin: "https://other.test" },
    f.reader.headers,
    f.key("user").headers,
    f.key("admin", "render:create", "render").headers,
  ]) {
    expect((await f.post(previewPath, headers)).status).toBe(403);
    expect((await f.confirm(approval, headers)).status).toBe(403);
  }
  expect((await f.post(previewPath, {})).status).toBe(401);
  expect((await f.confirm(approval, await f.session())).status).toBe(409);
  expect((await f.confirm(approval)).status).toBe(409);
  f.deps.writeEnabled = false;
  expect((await f.confirm(approval, session)).status).toBe(503);
  f.deps.writeEnabled = true;
  for (const mode of ["lockdown", "read-only"]) {
    f.db.settings.upsert(
      "maintenance_mode",
      mode,
      "test",
      new Date().toISOString(),
    );
    expect((await f.post(previewPath, session)).status).toBe(503);
    expect((await f.confirm(approval, session)).status).toBe(503);
  }
  expect(f.audits()).toEqual([]);
  expect(fontsourceContinuity(f.db.raw).paused).toBe(true);
});

it("rejects a mismatch, file replacement, new generation or override without disclosing files", async () => {
  const f = fixture();
  const approval = await f.preview();
  expect(f.audits()).toEqual([]);
  writeFileSync(f.file, "bad");
  for (const response of [
    await f.post(previewPath, f.writer.headers),
    await f.confirm(approval),
  ]) {
    expect(response.status).toBe(409);
    expect(await response.text()).not.toContain(blob.sha256);
  }
  expect((await f.confirm({ ...approval, override: true })).status).toBe(400);
  expect(
    (await f.post(previewPath, f.writer.headers, { root: "other" })).status,
  ).toBe(400);
  expect((await f.confirm({})).status).toBe(400);
  rmSync(f.file);
  const absent = await f.preview();
  writeFileSync(f.file, "old");
  expect((await f.confirm(absent)).status).toBe(409);
  const stale = await f.preview();
  f.db.raw
    .prepare("UPDATE fontsource_continuity SET generation=?")
    .run(sha256Hex(fontsourceContinuity(f.db.raw).generation));
  expect((await f.confirm(stale)).status).toBe(409);
  expect(f.audits()).toEqual([]);
  expect(fontsourceContinuity(f.db.raw).paused).toBe(true);
});

it("checks the key scope again under the commit lock", async () => {
  const f = fixture();
  const approval = await f.preview();
  const authenticate = f.apiKeys.authenticate.bind(f.apiKeys);
  let checks = 0;
  vi.spyOn(f.apiKeys, "authenticate").mockImplementation(
    (token, scope, options) => {
      if (options?.recordUsage === false && ++checks === 2) {
        expect(f.db.raw.isTransaction).toBe(true);
        f.db.raw
          .prepare("UPDATE api_keys SET scopes_json='[]' WHERE id=?")
          .run(f.writer.id);
      }
      return authenticate(token, scope, options);
    },
  );
  expect((await f.confirm(approval)).status).toBe(403);
  expect(checks).toBe(2);
  expect(f.audits()).toEqual([]);
  expect(fontsourceContinuity(f.db.raw).paused).toBe(true);
});

it("checks the live session through commit and rolls back if the audit fails", async () => {
  const f = fixture();
  const headers = await f.session();
  const approval = await f.preview(headers);
  const authenticate = f.browserAuth.authenticateSession.bind(f.browserAuth);
  let checks = 0;
  const spy = vi
    .spyOn(f.browserAuth, "authenticateSession")
    .mockImplementation((request) => {
      if (f.db.raw.isTransaction && ++checks === 2)
        f.browserAuth.logout(request);
      return authenticate(request);
    });
  expect((await f.confirm(approval, headers)).status).toBe(409);
  expect(checks).toBe(2);
  spy.mockRestore();
  f.db.raw.exec(
    "CREATE TEMP TRIGGER no_audit BEFORE INSERT ON audit_logs BEGIN SELECT RAISE(ABORT,'audit failed'); END",
  );
  expect((await f.confirm(approval, headers)).status).toBe(409);
  expect(fontsourceContinuity(f.db.raw).paused).toBe(true);
  expect(f.audits()).toEqual([]);
  f.db.raw.exec("DROP TRIGGER no_audit");
  expect((await f.confirm(await f.preview(headers), headers)).status).toBe(200);
  expect(f.audits()).toMatchObject([
    { actor_type: "user", actor_id: "user_owner", result: "success" },
  ]);
});

it("commits one concurrent approval, clears status and keeps every previous hash binding", async () => {
  const f = fixture();
  await expect(
    conform("GET /system/status", await f.status(), 200),
  ).resolves.toMatchObject({ fontsourcePaused: true });
  const approval = await f.preview();
  expect((await f.confirm(approval, f.key().headers)).status).toBe(409);
  const replies = await Promise.all([f.confirm(approval), f.confirm(approval)]);
  expect(replies.map((r) => r.status).sort()).toEqual([200, 409]);
  for (const response of replies)
    await conform("POST " + confirmPath, response, response.status);
  expect((await f.confirm(approval)).status).toBe(409);
  expect((await f.post(previewPath, f.writer.headers)).status).toBe(409);
  await expect(
    conform("GET /system/status", await f.status(), 200),
  ).resolves.not.toHaveProperty("fontsourcePaused");
  const audits = f.audits();
  expect(audits).toMatchObject([
    { actor_type: "admin_key", actor_id: f.writer.id, result: "success" },
  ]);
  expect(JSON.parse(String(audits[0]?.metadata_json))).toEqual({
    generation: fontsourceContinuity(f.db.raw).generation,
    checkedFiles: 1,
  });
  expect(checkFontsourcePin(f.db.raw, path, blob)).toBe(true);
  expect(() =>
    checkFontsourcePin(f.db.raw, path, { ...blob, sha256: sha256Hex("bad") }),
  ).toThrow();
});

const updatePath = "/admin/api/v1/system/font-updates";

it("checks the expected page actor before returning a snapshot or a 304", async () => {
  const { app, db, session, reader } = fixture();
  new FontUpdates(db.raw).create("user_owner", "fontsource", "personal");
  const owner = await session();
  const get = (headers: Headers, expected: string, tag?: string) =>
    app.request(updatePath, {
      headers: {
        ...headers,
        "X-Expected-Admin-Actor": expected,
        ...(tag && { "If-None-Match": tag }),
      },
    });
  expect((await get({}, "owner:user_owner")).status).toBe(401);
  const first = await get(owner, "owner:user_owner");
  expect(first.status).toBe(200);
  expect(await first.json()).toMatchObject({
    targets: [{ provider: "fontsource" }],
  });
  const tag = first.headers.get("ETag") ?? "";
  expect(tag).not.toBe("");
  expect((await get(owner, "owner:user_owner", tag)).status).toBe(304);
  for (const expected of ["owner:user_other", "admin:user_owner", ""]) {
    for (const condition of [undefined, tag]) {
      const denied = await get(owner, expected, condition);
      expect(denied.status).toBe(403);
      expect(denied.headers.has("ETag")).toBe(false);
      expect(await denied.text()).not.toMatch(
        /targets|capacity|user_owner|user_other/,
      );
    }
  }
  expect((await get(reader.headers, "owner:user_owner", tag)).status).toBe(403);
  expect((await get(reader.headers, "admin:user_admin", tag)).status).toBe(200);
});

it("scopes the snapshot to the administrator even for owners and conditional reads", async () => {
  const { app, db, reader, writer, key, session, deps } = fixture();
  const get = (headers: Headers) => app.request(updatePath, { headers });
  const updates = new FontUpdates(db.raw);
  const target = updates.create("user_admin", "debian-main", "personal");
  updates.create("user_owner", "fontsource", "other");
  expect((await get({})).status).toBe(401);
  for (const headers of [
    writer.headers,
    key("user", "admin:system:read").headers,
    key("admin", "render:create", "render").headers,
  ])
    expect((await get(headers)).status).toBe(403);
  deps.writeEnabled = false;
  const result = await get(reader.headers);
  const tag = result.headers.get("ETag") ?? "";
  expect(tag).not.toBe("");
  expect(await conform("GET /system/font-updates", result, 200)).toMatchObject({
    targets: [
      {
        id: target,
        provider: "debian-main",
        activeRevision: null,
        lastGoodRevision: null,
        retirement: { collection: "disabled", lastDeferral: null },
        history: [],
      },
    ],
    truncated: false,
    fontsourcePaused: true,
    sources: "unconfigured",
    readiness: "unknown",
    updateAvailability: "unknown",
  });
  expect((await get({ ...reader.headers, "If-None-Match": tag })).status).toBe(
    304,
  );
  expect((await get({ ...writer.headers, "If-None-Match": tag })).status).toBe(
    403,
  );
  const owner = await get({ ...(await session()), "If-None-Match": tag });
  expect(await owner.json()).toMatchObject({
    targets: [{ provider: "fontsource" }],
  });
});

it("uses the enforced account quota including only live holds, even over the limit", async () => {
  const { app, db, reader, deps } = fixture();
  const limitBytes = 100 * 1024 ** 2;
  deps.maxUserStorageBytes = 2 * limitBytes;
  const capacity = async (): Promise<unknown> =>
    (await app.request(updatePath, { headers: reader.headers })).json();
  const actor = "user_admin";
  db.settings.setUserLimit(actor, "max_user_storage_bytes", limitBytes, false);
  db.fonts.reserve({
    ...registration("1", actor),
    filename: "private-name.ttf",
  });
  db.fonts.reserve(registration("2", "user_owner"));
  const insert = db.raw.prepare(
    "INSERT INTO font_preparation_claims(preparation_hash,plan_hash,owner_user_id,reserved_bytes,lockdown_generation,expires_at,released) VALUES (?,?,?,?,?,?,?)",
  );
  const future = Date.now() + 60000;
  for (const [index, owner, generation, expires, released] of [
    ["1", actor, "", future, 0],
    ["2", actor, "", 0, 0],
    ["3", actor, "", future, 1],
    ["4", actor, "old", future, 0],
    ["5", "user_owner", "", future, 0],
  ] as const)
    insert.run(
      index.repeat(64),
      "f".repeat(64),
      owner,
      limitBytes - 450,
      generation,
      expires,
      released,
    );
  const view = await capacity();
  expect(view).toMatchObject({
    capacity: { usedBytes: limitBytes + 50, limitBytes, remainingBytes: 0 },
    targets: [],
  });
  expect(JSON.stringify(view)).not.toMatch(
    /private-name|user_admin|Test.ttf|Licence/,
  );
  db.raw.exec("UPDATE font_preparation_claims SET released=1");
  expect(await capacity()).toMatchObject({
    capacity: { usedBytes: 500, limitBytes, remainingBytes: limitBytes - 500 },
  });
});

async function retainedSource() {
  const context = fixture();
  const { db, deps } = context;
  const root = deps.storageRoot;
  writeFileSync(join(root, "snapshot.lock"), "");
  const provider = fontGeneration(db, root, "user_admin");
  const { updates, start, revision, target } = provider;
  let expectedActive: string | null = null;
  for (const version of [1, 2, 3]) {
    const op = start(version);
    await op.stage();
    await updates.switchSelection(
      root,
      { id: op.id, revision: revision(), expectedActive, action: "activate" },
      fontUpdateWorker(),
    );
    expectedActive = op.id;
  }
  const old = updates.history(target)[2];
  if (!old || old.role !== "retained")
    throw new Error("Missing retained generation");
  return { ...context, ...provider, root, old, id: String(old.id) };
}

it("revalidates only the caller's target when a check outside recent history changes", async () => {
  const { app, db, reader, session, updates, prepare, revision, target, id } =
    await retainedSource();
  const { request } = prepare(4);
  for (let i = 0; i < 10; i++) {
    const retry = `updop_retry_${i}`;
    updates.start(target, revision(), { id: retry, ...request });
    updates.fail(retry, "validation");
  }
  const get = (tag = "") =>
    app.request(updatePath, {
      headers: { ...reader.headers, ...(tag && { "If-None-Match": tag }) },
    });
  const before = await get();
  const initial = before.headers.get("ETag") ?? "";
  expect(initial).not.toBe("");
  const prior = await conform("GET /system/font-updates", before, 200);
  expect(prior).toHaveProperty("targets.0.retirement", {
    collection: "disabled",
    lastDeferral: null,
  });
  const begin = () => beginFontRetirementCheck(db, "user_admin", target, id);
  begin()("backup_running");
  const checkedAt = db.settings.get(
    `font_retirement_deferral:${target}`,
  )?.updated_at;
  expect(checkedAt).toBeDefined();
  const changed = await get(initial);
  const tag = changed.headers.get("ETag") ?? "";
  expect(tag).not.toBe("");
  expect(tag).not.toBe(initial);
  const view = await conform("GET /system/font-updates", changed, 200);
  expect(view).toHaveProperty("targets.0.historyTruncated", true);
  expect(view).toHaveProperty("targets.0.retirement", {
    collection: "disabled",
    lastDeferral: { reason: "backup_running", checkedAt },
  });
  expect(JSON.stringify(view)).not.toMatch(
    /updop_|sha256|user_admin|font_retirement|snapshot.lock/,
  );
  expect((await get(tag)).status).toBe(304);
  const other = await app.request(updatePath, {
    headers: { ...(await session()), "If-None-Match": tag },
  });
  expect(await conform("GET /system/font-updates", other, 200)).toMatchObject({
    targets: [],
  });
  const read = db.settings.get.bind(db.settings);
  let inSnapshot = false;
  const spy = vi.spyOn(db.settings, "get").mockImplementation((key) => {
    if (key !== `font_retirement_deferral:${target}`) return read(key);
    inSnapshot = db.raw.isTransaction;
    throw new Error("private/path");
  });
  const missing = await conform(
    "GET /system/font-updates",
    await get(tag),
    200,
  );
  spy.mockRestore();
  expect(inSnapshot).toBe(true);
  expect(missing).toHaveProperty("targets.0.id", target);
  expect(missing).not.toHaveProperty("targets.0.retirement");
  expect(JSON.stringify(missing)).not.toContain("private/path");
  begin();
  expect(
    await conform("GET /system/font-updates", await get(tag), 200),
  ).toEqual(prior);
});

it("revalidates a retired generation only for the administrator who owns it", async () => {
  const { app, db, reader, session, updates, root, target, old, id } =
    await retainedSource();
  const digest = db.raw
    .prepare(
      "SELECT registrations_sha256 FROM font_update_operations WHERE id=?",
    )
    .get(id)?.registrations_sha256;
  const get = (tag?: string) =>
    app.request(updatePath, {
      headers: { ...reader.headers, ...(tag && { "If-None-Match": tag }) },
    });
  const before = await get();
  const tag = before.headers.get("ETag") ?? "";
  expect(tag).not.toBe("");
  const original = await conform("GET /system/font-updates", before, 200);
  expect(JSON.stringify(original)).not.toContain("retired");
  const success = {
    type: old.type,
    status: "succeeded",
    role: "retained",
    startedAt: old.startedAt,
    finishedAt: old.finishedAt,
    failure: null,
  };
  expect(original).toHaveProperty("targets.0.history.2", success);
  expect(await retireFixture(db, root, id)).toBe("retired");
  expect(
    db.raw
      .prepare(
        "SELECT original_sha256 FROM font_generation_retirements WHERE operation_id=?",
      )
      .get(id)?.original_sha256,
  ).toBe(digest);
  const next = await get(tag);
  const current = next.headers.get("ETag") ?? "";
  expect(current).not.toBe("");
  expect(current).not.toBe(tag);
  const view = await conform("GET /system/font-updates", next, 200);
  expect(view).toHaveProperty("targets.0.history", [
    expect.objectContaining({ role: "active", status: "succeeded" }),
    expect.objectContaining({ role: "last_good", status: "succeeded" }),
    { ...success, retired: true },
  ]);
  // Only the public policy key may match the private provider name.
  expect(view).toHaveProperty("targets.0.retirement.collection", "disabled");
  expect(
    JSON.stringify(view).replace('"collection":"disabled"', ""),
  ).not.toMatch(/updop_|collection|sha256|retiredAt/);
  expect((await get(current)).status).toBe(304);
  const other = await app.request(updatePath, {
    headers: { ...(await session()), "If-None-Match": current },
  });
  expect(other.status).toBe(200);
  expect(await other.json()).toMatchObject({ targets: [] });
  // Retired rows are immutable. Inject a contradictory read at the service boundary.
  const history = updates.history(target);
  vi.spyOn(FontUpdates.prototype, "history").mockReturnValueOnce(
    history.map((row) => (row.retired ? { ...row, error: "validation" } : row)),
  );
  const invalid = await get(current);
  expect(invalid.status).toBe(503);
  expect(await invalid.text()).not.toMatch(/updop_|collection|sha256/);
});

it("returns only the recorded storage cancellation reason to its owner and revalidates the history", async () => {
  const { app, db, reader, session } = fixture();
  const updates = new FontUpdates(db.raw);
  const target = updates.create("user_admin", "debian-main", "private_name");
  const pin = {
    source: "debian-main",
    itemId: "private_name",
    version: "credential",
    artifact: blob,
  } as const;
  updates.configure(target, 0, {
    enabled: true,
    normal: false,
    security: false,
    pin,
  });
  const startedAt = "2026-12-01T01:00:00.000Z";
  const finishedAt = "2026-12-01T01:00:01.000Z";
  const cancel = (id: string, reason: "storage_changed" | null) => {
    updates.start(
      target,
      updates.target(target).revision,
      {
        id,
        type: "apply",
        priority: "normal",
        pin,
        directoryId: "123/456",
      },
      startedAt,
    );
    updates.fail(id, "cancelled", finishedAt, reason);
  };
  const get = (tag?: string) =>
    app.request(updatePath, {
      headers: { ...reader.headers, ...(tag && { "If-None-Match": tag }) },
    });
  cancel("updop_legacy", null);
  const first = await get();
  const tag = first.headers.get("ETag") ?? "";
  expect(tag).not.toBe("");
  expect(await first.text()).not.toContain("cancellationReason");
  cancel("updop_private", "storage_changed");
  const next = await get(tag);
  const current = next.headers.get("ETag") ?? "";
  expect(current).not.toBe(tag);
  const view = await conform("GET /system/font-updates", next, 200);
  const cancelled = {
    type: "apply",
    status: "failed",
    failure: "cancelled",
    role: null,
    startedAt,
    finishedAt,
  };
  expect(view).toHaveProperty("targets.0.history", [
    { ...cancelled, cancellationReason: "storage_changed" },
    cancelled,
  ]);
  expect(JSON.stringify(view)).not.toMatch(
    /123\/456|directory|updop_|credential|private_name/,
  );
  expect((await get(current)).status).toBe(304);
  const other = await app.request(updatePath, {
    headers: { ...(await session()), "If-None-Match": current },
  });
  expect(await other.json()).toMatchObject({ targets: [] });
  db.raw.exec(
    "PRAGMA ignore_check_constraints=ON; UPDATE font_update_operations SET error='validation' WHERE id='updop_private'",
  );
  const invalid = await get(current);
  expect(invalid.status).toBe(503);
  expect(await invalid.text()).not.toMatch(/storage_changed|updop_|123\/456/);
});

it("bounds both windows after ownership filtering and never treats stored opt-ins as effective", async () => {
  const { app, db, reader } = fixture();
  const updates = new FontUpdates(db.raw);
  for (let i = 0; i < 10; i++)
    updates.create("user_admin", "fontsource", `item${i}`);
  const target = updates.create("user_admin", "debian-main", "private_name");
  updates.create("user_owner", "github-releases", "hidden");
  const pin = {
    source: "debian-main",
    itemId: "private_name",
    version: "credential",
    artifact: blob,
  } as const;
  updates.configure(target, 0, {
    enabled: true,
    security: true,
    normal: true,
    pin,
  });
  for (let i = 0; i < 11; i++) {
    const id = `updop_document${i}`;
    updates.start(target, updates.target(target).revision, {
      id,
      type: "apply",
      priority: "normal",
      pin,
    });
    updates.fail(id, i === 10 ? "interrupted" : "validation");
  }
  // Selection records alone are not a fresh load, even outside the history window.
  db.raw
    .prepare(
      "UPDATE font_update_operations SET status='succeeded',role='active',registrations_sha256=?,error=NULL WHERE id=?",
    )
    .run("a".repeat(64), "updop_document0");
  const get = () => app.request(updatePath, { headers: reader.headers });
  const result = (await conform(
    "GET /system/font-updates",
    await get(),
    200,
  )) as { targets: { history: unknown[] }[] };
  expect(result).toMatchObject({
    truncated: true,
    readiness: "unknown",
    updateAvailability: "unknown",
    effective: {
      acquisition: "disabled",
      normalUpdates: "disabled",
      securityUpdates: "disabled",
      automaticRepair: "disabled",
      activation: "disabled",
    },
  });
  expect(result.targets).toHaveLength(10);
  expect(result.targets[0]).toMatchObject({
    id: target,
    activeRevision: 2,
    historyTruncated: true,
    configured: {
      enabled: true,
      normalUpdates: true,
      securityUpdates: true,
      pinned: true,
    },
  });
  expect(result.targets[0]?.history).toHaveLength(10);
  expect(result.targets[0]?.history[0]).toMatchObject({
    failure: "interrupted",
    status: "failed",
  });
  expect(JSON.stringify(result)).not.toMatch(
    /credential|private_name|document|github-releases|user_admin|sha256/,
  );
  db.raw.exec("UPDATE font_update_operations SET finished_at='secret/path'");
  const invalid = await get();
  expect(invalid.status).toBe(503);
  expect(await invalid.text()).not.toMatch(/secret|path|credential|document/);
});

const choice = {
  expectedRevision: 0,
  enabled: true,
  normalUpdates: false,
  securityUpdates: true,
  reason: " Review ",
};

it("saves one revision and audit across races and retries, then reloads the paused policy", async () => {
  const f = fixture();
  const updates = new FontUpdates(f.db.raw);
  const id = updates.create("user_admin", "fontsource", "private_item");
  const get = (tag?: string) =>
    f.app.request(updatePath, {
      headers: {
        ...f.reader.headers,
        ...(tag ? { "If-None-Match": tag } : {}),
      },
    });
  const initial = await get();
  const tag = initial.headers.get("ETag");
  expect(await initial.json()).toMatchObject({
    targets: [
      {
        id,
        revision: 0,
        configured: {
          enabled: false,
          normalUpdates: false,
          securityUpdates: false,
          pinned: false,
        },
      },
    ],
  });
  const body = { id, ...choice };
  const replies = await Promise.all([f.patch(body), f.patch(body)]);
  expect(replies.map((r) => r.status).sort()).toEqual([200, 409]);
  for (const r of replies) {
    const value = await conform("PATCH /system/font-updates", r, r.status);
    if (r.status === 200)
      expect(value).toMatchObject({
        id,
        revision: 1,
        fontsourcePaused: true,
        configured: {
          enabled: true,
          normalUpdates: false,
          securityUpdates: true,
          pinned: false,
        },
        effective: { normalUpdates: "disabled", securityUpdates: "disabled" },
      });
  }
  expect((await f.patch(body)).status).toBe(409);
  expect(f.saves()).toMatchObject([
    { actor_type: "admin_key", actor_id: f.writer.id, target_id: String(id) },
  ]);
  expect(JSON.parse(String(f.saves()[0]?.metadata_json))).toEqual({
    ...choice,
    reason: "Review",
    revision: 1,
  });
  const read = await get(tag ?? "");
  expect(read.status).toBe(200);
  expect(await read.json()).toMatchObject({
    fontsourcePaused: true,
    targets: [
      {
        id,
        revision: 1,
        history: [],
        configured: {
          enabled: true,
          normalUpdates: false,
          securityUpdates: true,
        },
      },
    ],
  });
  expect(
    (
      await f.patch({
        ...body,
        expectedRevision: 1,
        enabled: false,
        normalUpdates: true,
        securityUpdates: false,
      })
    ).status,
  ).toBe(200);
  expect(updates.target(id)).toMatchObject({
    enabled: 0,
    normal_updates: 1,
    security_updates: 0,
    revision: 2,
  });
  expect(fontsourceContinuity(f.db.raw).paused).toBe(true);
});

it("rejects invalid inputs and unauthorized callers without exposing other targets", async () => {
  const f = fixture();
  const updates = new FontUpdates(f.db.raw);
  const id = updates.create("user_owner", "debian-main", "private_pack");
  const body = { id, ...choice };
  const owner = await f.session();
  expect((await f.patch(body, {})).status).toBe(401);
  for (const headers of [
    f.reader.headers,
    f.key("user").headers,
    f.key("admin", "render:create", "render").headers,
    { ...owner, "X-CSRF-Token": "bad" },
    { ...owner, "X-Expected-Admin-Actor": "admin:user_admin" },
  ]) {
    expect((await f.patch(body, headers)).status).toBe(403);
  }
  expect(
    (
      await f.app.request(updatePath + "?userId=user_admin", {
        method: "PATCH",
        headers: owner,
        body: JSON.stringify(body),
      })
    ).status,
  ).toBe(400);
  for (const extra of [
    { id: "1" },
    { id: 1.5 },
    { expectedRevision: -1 },
    { userId: "user_owner" },
    { pin: null },
    { provider: "manual" },
    { enabled: "true" },
    { normalUpdates: null },
    { securityUpdates: 1 },
    { reason: "  " },
  ])
    expect((await f.patch({ ...body, ...extra }, owner)).status).toBe(400);
  for (const target of [id, id + 1]) {
    const r = await f.patch({ ...body, id: target });
    expect(r.status).toBe(409);
    const value: unknown = await r.json();
    expect(value).toMatchObject({
      error: {
        code: "FONT_PREFERENCES_CONFLICT",
        message: "Check the status before retrying.",
      },
    });
    expect(JSON.stringify(value)).not.toMatch(
      /private_pack|debian-main|user_owner|configured/,
    );
  }
  f.deps.writeEnabled = false;
  expect((await f.patch(body, owner)).status).toBe(503);
  f.deps.writeEnabled = true;
  for (const mode of ["lockdown", "read-only", "normal"]) {
    f.db.settings.upsert(
      "maintenance_mode",
      mode,
      "test",
      new Date().toISOString(),
    );
    if (mode !== "normal")
      expect((await f.patch(body, owner)).status).toBe(503);
  }
  expect(f.saves()).toEqual([]);
  f.db.raw.exec(
    "CREATE TEMP TRIGGER no_save BEFORE INSERT ON audit_logs BEGIN SELECT RAISE(ABORT,'private audit failure'); END",
  );
  const failed = await f.patch(body, owner);
  expect(failed.status).toBe(500);
  expect(await failed.text()).not.toContain("private");
  expect(updates.target(id)).toMatchObject({
    revision: 0,
    enabled: 0,
    security_updates: 0,
  });
  expect(f.saves()).toEqual([]);
  f.db.raw.exec("DROP TRIGGER no_save");
  expect((await f.patch(body, owner)).status).toBe(200);
  expect(f.saves()).toMatchObject([
    { actor_type: "user", actor_id: "user_owner" },
  ]);
});

it("rejects a running operation and never writes the pin or changes selection", async () => {
  const f = fixture();
  const updates = new FontUpdates(f.db.raw);
  const id = updates.create("user_admin", "debian-main", "private_item");
  const pin = {
    source: "debian-main",
    itemId: "private_item",
    version: "secret",
    artifact: blob,
  } as const;
  const target = updates.configure(id, 0, {
    enabled: true,
    normal: true,
    security: false,
    pin,
  });
  const operation = "updop_preferences";
  updates.start(id, target.revision, {
    id: operation,
    type: "apply",
    priority: "normal",
    pin,
  });
  const body = {
    id,
    ...choice,
    expectedRevision: updates.target(id).revision,
    enabled: false,
  };
  expect((await f.patch(body)).status).toBe(409);
  expect(f.saves()).toEqual([]);
  updates.fail(operation, "validation");
  f.db.raw
    .exec(`UPDATE font_update_operations SET status='succeeded',role='active',registrations_sha256='${"a".repeat(64)}',error=NULL;
 CREATE TEMP TRIGGER no_pin BEFORE UPDATE OF pin_json ON font_update_targets BEGIN SELECT RAISE(ABORT,'pin update'); END`);
  const response = await f.patch(body);
  expect(response.status).toBe(200);
  const value: unknown = await response.json();
  expect(value).toMatchObject({ configured: { pinned: true, enabled: false } });
  expect(JSON.stringify([value, f.saves()])).not.toMatch(
    /secret|private_item|updop_/,
  );
  expect(updates.target(id).pin_json).toBe(target.pin_json);
  expect(updates.history(id)).toMatchObject([{ role: "active" }]);
});

it("checks write scope inside the transaction before configuring the target", async () => {
  const f = fixture();
  const updates = new FontUpdates(f.db.raw);
  const id = updates.create("user_admin", "fontsource", "personal");
  const authenticate = f.apiKeys.authenticate.bind(f.apiKeys);
  vi.spyOn(f.apiKeys, "authenticate").mockImplementation(
    (token, scope, options) => {
      if (options?.recordUsage === false) {
        expect(f.db.raw.isTransaction).toBe(true);
        f.db.raw
          .prepare("UPDATE api_keys SET scopes_json='[]' WHERE id=?")
          .run(f.writer.id);
      }
      return authenticate(token, scope, options);
    },
  );
  expect((await f.patch({ id, ...choice })).status).toBe(403);
  expect(updates.target(id).revision).toBe(0);
  expect(f.saves()).toEqual([]);
});

it("binds a Web save to the session and rejects a stale second editor before any further audit", async () => {
  const f = fixture();
  const updates = new FontUpdates(f.db.raw);
  const id = updates.create("user_owner", "debian-main", "private_pack");
  const headers = {
    ...(await f.session()),
    "X-Expected-Admin-Actor": "owner:user_owner",
  };
  const get = () => f.app.request(updatePath, { headers });
  const before = await get();
  expect(await before.json()).toMatchObject({ targets: [{ id, revision: 0 }] });
  const input = { ...choice, id, enabled: false, normalUpdates: true };
  expect(
    (
      await f.patch(input, {
        ...headers,
        "X-Expected-Admin-Actor": "admin:user_owner",
      })
    ).status,
  ).toBe(403);
  expect(
    (await f.patch({ ...input, reason: "a".repeat(501) }, headers)).status,
  ).toBe(400);
  expect(f.saves()).toEqual([]);
  const configured = {
    enabled: false,
    normalUpdates: true,
    securityUpdates: true,
    pinned: false,
  };
  const saved = await f.patch(input, headers);
  expect(saved.status).toBe(200);
  expect(await saved.json()).toMatchObject({
    id,
    revision: 1,
    configured,
    fontsourcePaused: true,
  });
  const stale = await f.patch({ ...choice, id }, headers);
  expect(stale.status).toBe(409);
  expect(await stale.json()).toMatchObject({
    error: { code: "FONT_PREFERENCES_CONFLICT" },
  });
  expect(await (await get()).json()).toMatchObject({
    targets: [{ id, revision: 1, configured }],
    fontsourcePaused: true,
  });
  expect(f.saves()).toMatchObject([
    { actor_type: "user", actor_id: "user_owner", target_id: String(id) },
  ]);
});
