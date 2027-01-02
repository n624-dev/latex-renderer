import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import {
  AccessJwtVerifier,
  ApiKeyService,
  BrowserAuthenticationService,
} from "@latex-renderer/auth";
import { RendererDatabase, SignInRequests } from "@latex-renderer/database";
import { expect, it, onTestFinished, vi } from "vitest";
import type { WaitingWork } from "../deploy/scripts/management-work.mjs";
import { createAdminApp } from "../apps/admin-api/src/app.js";
import { createReverseProxyStatus } from "../apps/admin-api/src/services/reverse-proxy-status.js";
import { Notifications } from "../apps/admin-api/src/services/notifications.js";
import { ImageManagerClient } from "../apps/admin-api/src/services/image-manager.js";
import { UpdateManagerClient } from "../apps/admin-api/src/services/update-manager.js";
import {
  AppError,
  gatewayForwardingHeader,
  movedGatewayOperations,
  standaloneGatewayHeader,
  standaloneGatewayMarker,
  standaloneProbeAuthorization,
} from "@latex-renderer/shared";
import { openApiOperations } from "./helpers/http-route-contract.js";
import { responseContract } from "./helpers/openapi-response.js";
import { defined } from "./helpers/assert-defined.js";

const conform = responseContract("admin");

async function directRoute(method: string, target: string) {
  return new Response(null, {
    status: 401,
    headers: {
      [standaloneGatewayHeader]: await standaloneGatewayMarker(method, target),
    },
  });
}

it("gives later proxy checks a fresh timeout after slow initial replies and the refill delay", async () => {
  const initialReplies = delay(2_000);
  const request = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    await initialReplies;
    init?.signal?.throwIfAborted();
    return directRoute(init?.method ?? "GET", url.pathname + url.search);
  });
  const status = createReverseProxyStatus(
    "https://proxy.example.test",
    request,
  );
  expect(await status()).toBeNull();
  expect(request).toHaveBeenCalledTimes(movedGatewayOperations.length);
  const initial = request.mock.calls[0]?.[1]?.signal;
  expect(initial).toBeInstanceOf(AbortSignal);
  for (const [, init] of request.mock.calls.slice(12)) {
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(init?.signal).not.toBe(initial);
  }
});

it("bounds overlapping proxy probes when only one initial route replies promptly", async () => {
  let release = () => {};
  const slow = new Promise<void>((resolve) => {
    release = resolve;
  });
  let active = 0;
  let peak = 0;
  const routes: string[][] = [];
  const request = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const method = init?.method ?? "GET";
    const target = url.pathname + url.search;
    routes.push([method, target]);
    peak = Math.max(peak, ++active);
    try {
      if (routes.length === 13) release();
      if (routes.length > 1 && routes.length <= 12) await slow;
      return await directRoute(method, target);
    } finally {
      active--;
    }
  });
  const status = createReverseProxyStatus(
    "https://proxy.example.test",
    request,
  );
  expect(await status()).toBeNull();
  expect(peak).toBeLessThanOrEqual(20);
  expect(routes).toEqual(movedGatewayOperations);
});

it("validates authenticated Admin response schemas and enforces scopes and ownership", async () => {
  const logs = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => {
    logs.mockRestore();
  });
  const environmentRoot = await mkdtemp(join(tmpdir(), "admin-inventory-"));
  onTestFinished(() => rm(environmentRoot, { recursive: true, force: true }));
  await writeFile(
    join(environmentRoot, "document-requirements.json"),
    JSON.stringify({
      version: 1,
      runtime: "fixture",
      entries: "class\tarticle\npackage\tstyle\ndistribution\tother\n",
    }),
  );
  const database = new RendererDatabase(":memory:");
  onTestFinished(() => database.close());
  database.migrate();
  const now = new Date().toISOString();
  const apiKeys = new ApiKeyService(
    database,
    new Map([["test", Buffer.alloc(32, 1)]]),
    "test",
  );
  function key(role: "owner" | "admin", scopes: string[], name: string = role) {
    const userId = `user_${name}`,
      account = `sa_${name}`;
    database.users.insertInvitation({
      id: userId,
      displayName: role,
      role,
      createdBy: "fixture",
      timestamp: now,
    });
    database.serviceAccounts.insert({
      id: account,
      ownerUserId: userId,
      name: role,
      clientType: "generic",
      timestamp: now,
    });
    const credential = apiKeys.create("admin");
    database.apiKeys.insert({
      ...credential,
      serviceAccountId: account,
      name: role,
      scopes,
      createdAt: now,
      createdBy: "fixture",
    });
    return credential.token;
  }
  const owner = key("owner", ["admin:*"]);
  const admin = key("admin", ["admin:api-keys:write"]);
  const scopedAdmin = key(
    "admin",
    ["admin:tex-environment:write", "admin:update:write"],
    "scoped-admin",
  );
  const publicOrigin = "https://example.test";
  const access = new AccessJwtVerifier("https://team.example.test", "test");
  vi.spyOn(access, "verify").mockResolvedValue({
    provider: "cloudflare-access",
    issuer: access.issuer,
    subject: "owner",
    payload: { sub: "owner" },
  });
  const browserAuth = new BrowserAuthenticationService({
    database,
    mode: "cloudflare-access",
    publicOrigin,
    access,
  });
  browserAuth.createExternalIdentity({
    userId: "user_owner",
    subject: "owner",
  });
  const imageManager = new ImageManagerClient(
    "http://127.0.0.1:8071",
    "fixture".repeat(5),
  );
  const updateManager = new UpdateManagerClient(
    "/run/latex-renderer/fixture.sock",
    "fixture".repeat(5),
  );
  const operation = {
    id: "fixture",
    type: "apply",
    status: "running",
    startedAt: now,
    finishedAt: null,
    error: null,
  };
  const policy = { channel: "stable", mode: "notify" };
  const release = { version: "1.2.3", installable: true };
  vi.spyOn(imageManager, "state").mockResolvedValue({
    desired: { languages: [] },
    activeOperationId: null,
  });
  const images = vi.spyOn(imageManager, "images").mockResolvedValue({
    repository: "fixture",
    latest: true,
    daily: [],
    weekly: [],
  });
  vi.spyOn(imageManager, "languages").mockResolvedValue({
    items: [{ id: "collection-langjapanese", name: "Japanese" }],
  });
  vi.spyOn(imageManager, "country").mockResolvedValue({
    countryOverride: "JP",
  });
  vi.spyOn(imageManager, "updatePolicy").mockResolvedValue({
    normalAutoUpdateMode: "weekly",
    effectiveNormalAutoUpdateMode: "weekly",
    securityAutoUpdateEnabled: true,
    securityAutoUpdateStatus: "awaiting-trusted-evidence",
  });
  vi.spyOn(imageManager, "inventory").mockResolvedValue({
    items: ["test"],
    total: 1,
    truncated: false,
  });
  vi.spyOn(imageManager, "operations").mockResolvedValue({
    items: [{ ...operation, updateReason: "manual" }],
  });
  vi.spyOn(imageManager, "operation").mockResolvedValue({
    ...operation,
    log: "",
  });
  for (const method of [
    "apply",
    "rollback",
    "refresh",
    "cleanup",
    "revalidate",
  ] as const)
    vi.spyOn(imageManager, method).mockResolvedValue(operation);
  const updateState = vi.spyOn(updateManager, "state").mockResolvedValue({
    activeOperationId: null,
    policy,
  });
  vi.spyOn(updateManager, "check").mockResolvedValue(release);
  vi.spyOn(updateManager, "policy").mockResolvedValue(policy);
  vi.spyOn(updateManager, "refresh").mockResolvedValue({
    status: "available",
    release,
  });
  vi.spyOn(updateManager, "operation").mockResolvedValue({
    ...operation,
    log: "",
  });
  vi.spyOn(updateManager, "apply").mockResolvedValue(operation);
  vi.spyOn(updateManager, "rollback").mockResolvedValue(operation);

  const sourceFilePath = `/api/v1/sources/downloads/source_${"0".repeat(32)}/file`;
  const comparePath = "/api/v1/pdf-inspections/compare";
  let forwardedPath = sourceFilePath;
  let failure:
    | "tls"
    | "method"
    | "missing-marker"
    | "rate-limited"
    | "rewritten-path"
    | "rewritten-query"
    | "rewritten-method"
    | undefined;
  const proxy = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.pathname === comparePath && failure === "tls")
      return Promise.reject(
        new Error("fixture offline route /private/tls.key token=fixture"),
      );
    if (url.pathname === comparePath && failure === "method")
      return Promise.resolve(new Response(null, { status: 405 }));
    const headers = new Headers();
    if (url.pathname !== comparePath || failure !== "missing-marker") {
      const target =
        url.pathname === sourceFilePath && failure === "rewritten-path"
          ? sourceFilePath.replace(/file$/, "archive")
          : url.pathname + (failure === "rewritten-query" ? "" : url.search);
      const method =
        failure === "rewritten-method" && url.pathname === comparePath
          ? "GET"
          : (init?.method ?? "GET");
      headers.set(
        standaloneGatewayHeader,
        await standaloneGatewayMarker(method, target),
      );
    }
    if (url.pathname === forwardedPath)
      headers.set(gatewayForwardingHeader, "1");
    return Promise.resolve(
      new Response(null, {
        status:
          url.pathname === comparePath && failure === "rate-limited"
            ? 429
            : 401,
        headers,
      }),
    );
  });
  vi.stubGlobal("fetch", proxy);
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const managementWork: WaitingWork[] = [
    {
      work: "tex_update",
      reasons: ["io_pressure", "management_work_active"],
      since: "2026-12-24T00:00:00.000Z",
      until: "2026-12-25T00:00:00.000Z",
      checkedAt: "2026-12-24T01:00:00.000Z",
    },
  ];
  const generation = "f".repeat(64);
  const readHttps = vi
    .fn<(nonce: string) => Promise<string | null>>()
    .mockResolvedValue(null);
  const app = createAdminApp({
    httpsStatusSource: {
      generation: () => Promise.resolve(generation),
      read: readHttps,
    },
    healthComponents: () =>
      Promise.resolve({
        checkedAt: "2026-11-27T00:00:00.000Z",
        api: { state: "idle" },
        authentication: { state: "running" },
        gateway: { state: "running" },
        worker: { state: "unavailable", reason: "health_outdated" },
        docker: { state: "ready", checkedAt: "2026-11-27T00:00:00.000Z" },
        jobIntake: {
          state: "blocked",
          reasons: ["storage_low", "configuration"],
        },
        renderStart: { state: "unavailable", reasons: ["worker_unavailable"] },
        metrics: { enabled: false, access: "host-administrator" },
      }),
    managementWork: () => managementWork,
    database,
    apiKeys,
    browserAuth,
    imageManager,
    updateManager,
    deploymentMode: "standalone",
    publicOrigin,
    allowedOrigins: new Set(),
    writeEnabled: true,
    storageRoot: process.cwd(),
    rendererVersion: "fixture",
    environmentRoot,
    maxOutputBytes: 1024,
    maxQueueLength: 20,
    maxUserStorageBytes: 1024,
    minFreeStorageBytes: 1,
    activeTicketKid: "test",
    verificationTicketKids: ["old"],
  });
  function call(method: string, path: string, token: string, body?: object) {
    return app.request(`/admin/api/v1${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body && { "Content-Type": "application/json" }),
      },
      ...(body && { body: JSON.stringify(body) }),
    });
  }
  for (const { method, path } of openApiOperations(
    "openapi/admin.openapi.yaml",
  )) {
    if (path === "/session") continue; // Browser-only bootstrap ignores bearer keys.
    const url = path.replace(/\{[^}]+\}/g, "sample");
    const reply = await call(method, url, "bad-key");
    await expect(
      conform(`${method} ${path}`, reply, 401),
    ).resolves.toMatchObject({
      error: { code: "INVALID_API_KEY" },
    });
  }
  await conform(
    "GET /session",
    await app.request("/admin/api/v1/session"),
    401,
  );
  await conform(
    "GET /session",
    await app.request("/admin/api/v1/session", {
      headers: { "Cf-Access-Jwt-Assertion": "fixture" },
    }),
    200,
  );
  for (const path of ["/users", "/service-accounts", "/jobs", "/sources"]) {
    await conform(`GET ${path}`, await call("GET", path, owner), 200);
    await expect(
      conform(`GET ${path}`, await call("GET", path, admin), 403),
    ).resolves.toMatchObject({ error: { code: "INSUFFICIENT_SCOPE" } });
  }
  // A page cursor is accepted only by the list that issued it.
  const userPage = (await conform(
    "GET /users",
    await call("GET", "/users?pageSize=1", owner),
    200,
  )) as { nextCursor: string | null };
  expect(userPage.nextCursor).toEqual(expect.any(String));
  const userCursor = encodeURIComponent(userPage.nextCursor ?? "");
  await expect(
    conform(
      "GET /service-accounts",
      await call("GET", `/service-accounts?cursor=${userCursor}`, owner),
      400,
    ),
  ).resolves.toMatchObject({ error: { code: "INVALID_CURSOR" } });
  await conform(
    "GET /users",
    await call("GET", `/users?pageSize=1&cursor=${userCursor}`, owner),
    200,
  );
  // API keys can be listed for one service account.
  const accountKeys = (await conform(
    "GET /api-keys",
    await call("GET", "/api-keys?serviceAccountId=sa_admin", owner),
    200,
  )) as { items: Array<{ service_account_id: string }>; total: number };
  expect(accountKeys.items.map((item) => item.service_account_id)).toEqual([
    "sa_admin",
  ]);
  expect(accountKeys.total).toBe(1);
  await conform("GET /me", await call("GET", "/me", owner), 200);

  const issue = "POST /service-accounts/{id}/api-keys";
  const issuePath = "/service-accounts/sa_owner/api-keys";
  const privateFonts = {
    name: "Private fonts",
    scopes: ["render:fonts:prepare"],
  };
  await expect(
    conform(issue, await call("POST", issuePath, admin, privateFonts), 403),
  ).resolves.toMatchObject({ error: { code: "OWNER_REQUIRED" } });
  const explicit = (await conform(
    issue,
    await call("POST", issuePath, owner, privateFonts),
    201,
  )) as { apiKey: string };
  expect(apiKeys.authenticate(explicit.apiKey)).toMatchObject({
    keyKind: "render",
    userId: "user_owner",
    scopes: privateFonts.scopes,
  });
  const issueInput = { name: "operation fixture", scopes: ["admin:jobs:read"] };
  await expect(
    conform(issue, await call("POST", issuePath, admin, issueInput), 403),
  ).resolves.toMatchObject({ error: { code: "OWNER_REQUIRED" } });
  const issued = (await conform(
    issue,
    await call("POST", issuePath, owner, issueInput),
    201,
  )) as { id: string; apiKey: string };
  await conform(
    "POST /api-keys/{id}/rotate",
    await call("POST", `/api-keys/${issued.id}/rotate`, owner),
    201,
  );

  const branding = "POST /system/branding";
  const school = { name: "School", reason: "New term" };
  await conform(
    branding,
    await call("POST", "/system/branding", admin, school),
    403,
  );
  await conform(
    branding,
    await call("POST", "/system/branding", owner, school),
    200,
  );
  await conform(
    branding,
    await call("POST", "/system/branding", owner, {
      reset: true,
      reason: "Reset",
    }),
    200,
  );
  const reset = "POST /system/config/reset";
  await conform(
    reset,
    await call("POST", "/system/config/reset", owner, {
      key: "max_queue_length",
      reason: "Restore default",
    }),
    200,
  );
  await conform(
    reset,
    await call("POST", "/system/config/reset", owner, {
      key: "max_queue_length",
    }),
    400,
  );
  for (const [action, mode] of [
    ["pause", "paused"],
    ["drain", "draining"],
    ["resume", "running"],
  ] as const) {
    const path = "/worker/" + action;
    await expect(
      conform("POST /worker/{action}", await call("POST", path, owner), 200),
    ).resolves.toMatchObject({ mode });
    expect(database.settings.value("worker_mode", null)).toBe(mode);
    await conform(
      "POST /worker/{action}",
      await call("POST", path, admin),
      403,
    );
  }
  await conform(
    "GET /audit-logs",
    await call("GET", "/audit-logs", owner),
    200,
  );
  const grouped = await call(
    "GET",
    "/audit-logs?view=operations&outcome=succeeded&pageSize=1",
    owner,
  );
  expect(grouped.status).toBe(200);
  await expect(grouped.json()).resolves.toMatchObject({
    pageSize: 1,
    items: [{ outcome: "succeeded" }],
  });
  await conform(
    "GET /audit-logs",
    await call("GET", "/audit-logs", admin),
    403,
  );
  async function check(
    method: string,
    path: string,
    status: number,
    body?: object,
    target = path,
  ) {
    return conform(
      `${method} ${path}`,
      await call(method, target, owner, body),
      status,
    );
  }

  const input = {
    displayName: "Fixture user",
    role: "user",
    authentication: { type: "external", subject: "fixture-user" },
  };
  const { id } = (await check("POST", "/users", 201, input)) as { id: string };
  await check("POST", "/users", 409, input);
  const user = "/users/" + id;
  const detail = (await check("GET", "/users/{id}", 200, undefined, user)) as {
    identities: { id: string }[];
  };
  const userLimit = {
    userId: id,
    key: "max_user_active_jobs",
    reason: "Lab capacity",
  };
  expect(
    await check("PATCH", "/system/config", 200, { ...userLimit, value: 4 }),
  ).toMatchObject({ value: 4, source: "user", used: 0 });
  expect(
    await check("POST", "/system/config/reset", 200, userLimit),
  ).toMatchObject({ source: "host", override: null });
  await check("PATCH", "/users/{id}", 200, { displayName: "Updated" }, user);
  await check("POST", "/users/{id}/disable", 200, undefined, user + "/disable");
  await check("POST", "/users/{id}/enable", 200, undefined, user + "/enable");
  await check(
    "POST",
    "/users/{id}/password",
    409,
    { loginName: "user-fixture", password: "fixture-password", reason: "test" },
    user + "/password",
  );
  const [identity] = detail.identities;
  if (!identity) throw new Error("Expected an external identity");
  await check(
    "POST",
    "/users/{id}/identities/{identityId}/unlink",
    200,
    { reason: "test" },
    user + "/identities/" + identity.id + "/unlink",
  );

  const { id: accountId } = (await check("POST", "/service-accounts", 201, {
    ownerUserId: id,
    name: "Fixture account",
    clientType: "generic",
  })) as { id: string };
  const account = "/service-accounts/" + accountId;
  await check("GET", "/service-accounts/{id}", 200, undefined, account);
  await check(
    "PATCH",
    "/service-accounts/{id}",
    200,
    { name: "Updated" },
    account,
  );
  await check(
    "POST",
    "/service-accounts/{id}/disable",
    200,
    undefined,
    account + "/disable",
  );
  await check(
    "POST",
    "/service-accounts/{id}/enable",
    200,
    undefined,
    account + "/enable",
  );
  await check("DELETE", "/service-accounts/{id}", 204, undefined, account);
  await check(
    "GET",
    "/service-accounts/{id}",
    404,
    undefined,
    "/service-accounts/missing",
  );

  await check("GET", "/api-keys", 200);
  const { id: renderKeyId } = (await check(
    "POST",
    "/service-accounts/{id}/api-keys",
    201,
    {
      name: "Renderer fixture",
      scopes: ["render:create", "render:read:own"],
    },
    "/service-accounts/sa_owner/api-keys",
  )) as { id: string };
  await check(
    "GET",
    "/api-keys/{id}",
    200,
    undefined,
    "/api-keys/" + renderKeyId,
  );
  await check("GET", "/jobs/render-targets", 200);
  await check("POST", "/jobs/bulk-delete", 202, {
    ids: ["job_" + "0".repeat(32)],
  });
  await check(
    "POST",
    "/api-keys/{id}/revoke",
    200,
    undefined,
    "/api-keys/" + renderKeyId + "/revoke",
  );
  for (const suffix of ["/cancel", "/retry", "/retry-svg", "/access-ticket"]) {
    const response = await app.request("/admin/api/v1/jobs/missing" + suffix, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${owner}`,
        "Idempotency-Key": "contract-missing-job",
      },
    });
    await conform("POST /jobs/{id}" + suffix, response, 404);
  }
  await check(
    "GET",
    "/sources/{id}",
    404,
    undefined,
    "/sources/source_" + "0".repeat(32),
  );

  await check("GET", "/system/font-fetch-policy", 200);
  await check("PATCH", "/system/font-fetch-policy", 200, {
    expectedRevision: 0,
    enabled: false,
    providers: ["google-fonts"],
    allowUsers: false,
  });
  await check("GET", "/system/font-updates", 200);
  await conform(
    "GET /system/status",
    await call("GET", "/system/status", admin),
    403,
  );
  expect(proxy).not.toHaveBeenCalled();
  expect(readHttps).not.toHaveBeenCalled();
  let monotonicTime = 0;
  const clock = vi
    .spyOn(performance, "now")
    .mockImplementation(() => monotonicTime);
  onTestFinished(() => clock.mockRestore());
  const [outdatedStatus, concurrentStatus] = await Promise.all([
    check("GET", "/system/status", 200),
    check("GET", "/system/status", 200),
  ]);
  expect(concurrentStatus).toEqual(outdatedStatus);
  const httpsManagement = {
    policy: "unavailable",
    eligibility: "unavailable",
    recovery: "unavailable",
  };
  expect(outdatedStatus).toMatchObject({
    httpsManagement,
    managementWork,
    reverseProxyWarning: {
      code: "REVERSE_PROXY_OUTDATED",
      message: "reverse proxy configuration is outdated",
    },
  });
  expect(JSON.stringify(outdatedStatus)).toMatch(
    /server setup --web --ingress.*deploy\/reverse-proxy\//,
  );
  expect(proxy.mock.calls.map(([url, init]) => [init?.method, url])).toEqual(
    movedGatewayOperations.map(([method, path]) => [
      method,
      new URL(path, publicOrigin),
    ]),
  );
  for (const [, init] of proxy.mock.calls) {
    expect(init).toMatchObject({
      redirect: "error",
      credentials: "omit",
      headers: { Authorization: standaloneProbeAuthorization },
    });
  }
  monotonicTime = 14_999;
  expect(await check("GET", "/system/status", 200)).toEqual(outdatedStatus);
  expect(proxy).toHaveBeenCalledTimes(movedGatewayOperations.length);

  const refreshStatus = () => {
    monotonicTime += 15_000;
    return check("GET", "/system/status", 200);
  };
  for (forwardedPath of ["/api/v1/fonts", "/api/v1/fonts/import"])
    await expect(refreshStatus()).resolves.toMatchObject({
      reverseProxyWarning: { code: "REVERSE_PROXY_OUTDATED" },
    });
  forwardedPath = comparePath;
  await expect(refreshStatus()).resolves.toMatchObject({
    reverseProxyWarning: { code: "REVERSE_PROXY_OUTDATED" },
  });
  failure = "tls";
  forwardedPath = sourceFilePath;
  await expect(refreshStatus()).resolves.toMatchObject({
    reverseProxyWarning: { code: "REVERSE_PROXY_OUTDATED" },
  });
  forwardedPath = "";
  for (failure of [
    "tls",
    "method",
    "missing-marker",
    "rate-limited",
    "rewritten-path",
    "rewritten-query",
    "rewritten-method",
  ] as const) {
    const result = await refreshStatus();
    expect(result).toMatchObject({
      httpsManagement,
      reverseProxyWarning: { code: "REVERSE_PROXY_UNKNOWN" },
    });
    expect(JSON.stringify(result)).not.toMatch(/private\/tls|token=fixture/);
  }
  failure = undefined;
  await expect(refreshStatus()).resolves.toMatchObject({
    httpsManagement,
    reverseProxyWarning: null,
  });
  failure = "tls";
  await expect(check("GET", "/system/status", 200)).resolves.toMatchObject({
    reverseProxyWarning: null,
  });
  const reader = key("admin", ["admin:system:read"], "https-reader");
  for (const status of [
    { policy: "managed", eligibility: "host-unproven", recovery: "none" },
    {
      policy: "confirmation-required",
      eligibility: "management-unconfirmed",
      recovery: "none",
    },
    { policy: "disabled", eligibility: "disabled", recovery: "none" },
    {
      policy: "unmanaged",
      eligibility: "configuration-changed",
      recovery: "none",
    },
    { ...httpsManagement, recovery: "setup-pending" },
    { ...httpsManagement, recovery: "reload-pending" },
  ]) {
    readHttps.mockImplementationOnce((nonce) =>
      Promise.resolve(
        JSON.stringify({
          version: 1,
          nonce,
          generation,
          checkedAt: Date.now(),
          status,
        }),
      ),
    );
    const result = await conform(
      "GET /system/status",
      await call("GET", "/system/status", reader),
      200,
    );
    expect(result).toMatchObject({
      httpsManagement: status,
      reverseProxyWarning: null,
    });
    expect(JSON.stringify(result)).not.toContain(generation);
  }
  readHttps.mockRejectedValueOnce(new Error("/private/record"));
  const lost = await check("GET", "/system/status", 200);
  expect(lost).toMatchObject({ httpsManagement, reverseProxyWarning: null });
  expect(JSON.stringify(lost)).not.toContain("/private/record");
  clock.mockRestore();
  await check("GET", "/system/config", 200);
  const plan = (await check("POST", "/system/retention", 200, {
    kind: "outputs",
  })) as { planHash: string };
  const apply = { kind: "outputs", planHash: plan.planHash, reason: "Space" };
  const result = await check("POST", "/system/retention", 200, apply);
  expect(result).toMatchObject({ applied: true, freedBytes: 0 });
  expect(await check("POST", "/system/retention", 200, apply)).toEqual(result);
  const jobAdmin = key("admin", ["admin:jobs:write"], "cleanup");
  expect(
    (
      await call("POST", "/system/retention", jobAdmin, {
        kind: "sources",
        userId: "user_owner",
      })
    ).status,
  ).toBe(403);
  expect(
    (await call("POST", "/system/retention", admin, { kind: "outputs" }))
      .status,
  ).toBe(403);
  const preview = await call(
    "GET",
    "/system/config/preview?key=source_retention_hours&value=336",
    owner,
  );
  await conform("GET /system/config/preview", preview, 200);
  const logPreview = await call(
    "GET",
    "/system/config/preview?key=log_retention_hours&value=24",
    owner,
  );
  await conform("GET /system/config/preview", logPreview, 200);
  await check("PATCH", "/system/config", 200, {
    key: "max_queue_length",
    value: 32,
    reason: "test",
  });
  await check("POST", "/system/maintenance/enable", 200, {
    mode: "reject-new-jobs",
    reason: "test",
  });
  await check("POST", "/system/maintenance/disable", 200);
  await check("GET", "/system/ticket-keys", 200);
  const revocation = {
    reason: "test",
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  };
  await check(
    "POST",
    "/system/ticket-keys/{kid}/revoke",
    409,
    revocation,
    "/system/ticket-keys/test/revoke",
  );
  await check(
    "POST",
    "/system/ticket-keys/{kid}/revoke",
    200,
    revocation,
    "/system/ticket-keys/old/revoke",
  );

  for (const path of [
    "/updates/apply",
    "/tex-environment/apply",
    "/tex-environment/update-policy",
  ]) {
    await expect(
      conform("POST " + path, await call("POST", path, scopedAdmin, {}), 403),
    ).resolves.toMatchObject({ error: { code: "OWNER_REQUIRED" } });
  }
  await expect(
    conform(
      "POST /updates/apply",
      await call("POST", "/updates/apply", owner, {
        reason: "X".repeat(65_536),
      }),
      413,
    ),
  ).resolves.toMatchObject({ error: { code: "REQUEST_TOO_LARGE" } });
  for (const action of ["state", "images", "languages"])
    await check("GET", "/tex-environment/" + action, 200);
  images.mockRejectedValueOnce(
    new AppError("REGISTRY_UNAVAILABLE", "Fixture registry failure", 502),
  );
  await expect(
    check("GET", "/tex-environment/images", 200),
  ).resolves.toMatchObject({ registryUnavailable: true });
  await check(
    "GET",
    "/tex-environment/inventory/{kind}",
    200,
    undefined,
    "/tex-environment/inventory/fonts",
  );
  await expect(
    check(
      "GET",
      "/tex-environment/inventory/{kind}",
      200,
      undefined,
      "/tex-environment/inventory/packages",
    ),
  ).resolves.toMatchObject({
    items: ["article", "style"],
    total: 2,
    truncated: false,
  });
  await rm(join(environmentRoot, "document-requirements.json"));
  for (const kind of ["packages", "fonts"])
    await expect(
      check(
        "GET",
        "/tex-environment/inventory/{kind}",
        200,
        undefined,
        `/tex-environment/inventory/${kind}`,
      ),
    ).resolves.toMatchObject({
      items: ["test"],
      total: 1,
      truncated: false,
      state: "not_checked",
    });
  await check("GET", "/tex-environment/operations", 200);
  await check("POST", "/tex-environment/country", 200, { country: "JP" });
  await check("POST", "/tex-environment/update-policy", 200, {
    normalAutoUpdateMode: "weekly",
    securityAutoUpdateEnabled: true,
    reason: "test",
  });
  await check(
    "GET",
    "/tex-environment/operations/{id}",
    200,
    undefined,
    "/tex-environment/operations/fixture",
  );
  await check("POST", "/tex-environment/apply", 202, {
    selector: { mode: "latest" },
    languages: [],
    autoUpdate: false,
    reason: "test",
  });
  for (const action of ["rollback", "refresh", "cleanup", "revalidate"])
    await check("POST", "/tex-environment/" + action, 202, { reason: "test" });
  await check("GET", "/updates/state", 200);
  updateState.mockRejectedValueOnce(
    new AppError("UPDATE_MANAGER_TIMEOUT", "Fixture timeout", 504),
  );
  await check("GET", "/updates/state", 504);
  await check(
    "GET",
    "/updates/operations/{id}",
    200,
    undefined,
    "/updates/operations/updop_fixture",
  );
  await check("POST", "/updates/check", 200, {});
  await check("POST", "/updates/policy", 200, {
    mode: "notify",
    reason: "test",
  });
  await check("POST", "/updates/refresh", 200, { reason: "test" });
  await check("POST", "/updates/apply", 202, { reason: "test" });
  await check("POST", "/updates/rollback", 202, { reason: "test" });
  const queue = new SignInRequests(database);
  for (const action of ["decline", "approve"]) {
    database.transaction(() =>
      queue.submit(
        {
          provider: "cloudflare-access",
          issuer: access.issuer,
          subject: "fixture-" + action,
          displayName: "New user",
          email: null,
        },
        new Date(),
      ),
    );
    const pending = (await check("GET", "/users/requests", 200)) as {
      items: { id: string }[];
    };
    const url = "/users/requests/" + defined(pending.items[0]).id;
    await check("GET", "/users/requests/{id}", 200, undefined, url);
    await check(
      "POST",
      "/users/requests/{id}/" + action,
      200,
      action === "approve" ? { role: "user" } : undefined,
      url + "/" + action,
    );
  }
  const notifications = new Notifications(database);
  notifications.observe(notifications.beginPoll(), {
    storage_low: true,
    fonts: [
      {
        cause: "font_update_available",
        target: "font-1",
        result: "available",
        at: "2026-01-01T00:00:00.000Z",
      },
    ],
  });
  const list = (await conform(
    "GET /notifications",
    await call("GET", "/notifications", owner),
    200,
  )) as { items: { id: string }[] };
  if (!list.items[0]) throw new Error("Expected a storage notification");
  const notice = `/notifications/${list.items[0].id}`;
  await conform(
    "GET /notifications/{id}",
    await call("GET", notice, owner),
    200,
  );
  await conform(
    "POST /notifications/{id}/seen",
    await call("POST", notice + "/seen", owner),
    200,
  );
  conform.expectComplete([
    // admin-fontsource.test.ts uses a file-backed database for these operations.
    "PATCH /system/font-updates",
    "POST /system/fontsource/preview",
    "POST /system/fontsource/confirm",
    // browser-auth-method-policy.test.ts
    "POST /users/{id}/password",
    // admin-backup-retention.test.ts
    "GET /backups/status",
    "POST /backups/create",
    "POST /backups/verify",
    "GET /backups/retention",
    "POST /backups/retention",
    // admin-job-results.test.ts
    "POST /content-access",
    "POST /jobs/{id}/download",
    "POST /sources/{id}/download",
    "GET /jobs/render-capabilities",
    "POST /jobs/render-tickets",
    "POST /jobs/source-tickets",
    "POST /jobs/source-refs",
    "GET /jobs/{id}",
    "DELETE /jobs/{id}",
    "POST /jobs/{id}/cancel",
    "POST /jobs/{id}/retry",
    "POST /jobs/{id}/access-ticket",
    "POST /jobs/{id}/retry-svg",
    "GET /jobs/{id}/artifacts/{path}",
    "GET /jobs/{id}/archive",
    "GET /jobs/{id}/previews/{name}",
    "GET /sources/{id}",
    "DELETE /sources/{id}",
    "POST /sources/{id}/render",
    "POST /sources/{id}/source-ref",
  ]);
});

it("limits issued and rotated admin API key scopes to the calling key's scopes", async () => {
  const database = new RendererDatabase(":memory:");
  onTestFinished(() => database.close());
  database.migrate();
  const now = new Date().toISOString();
  const apiKeys = new ApiKeyService(
    database,
    new Map([["test", Buffer.alloc(32, 1)]]),
    "test",
  );
  database.users.insertInvitation({
    id: "user_owner",
    displayName: "owner",
    role: "owner",
    createdBy: "fixture",
    timestamp: now,
  });
  database.serviceAccounts.insert({
    id: "sa_owner",
    ownerUserId: "user_owner",
    name: "owner",
    clientType: "generic",
    timestamp: now,
  });
  function key(scopes: string[]) {
    const credential = apiKeys.create("admin");
    database.apiKeys.insert({
      ...credential,
      serviceAccountId: "sa_owner",
      name: "fixture",
      scopes,
      createdAt: now,
      createdBy: "fixture",
    });
    return credential.token;
  }
  const publicOrigin = "https://example.test";
  const app = createAdminApp({
    database,
    apiKeys,
    browserAuth: new BrowserAuthenticationService({
      database,
      mode: "cloudflare-access",
      publicOrigin,
      access: new AccessJwtVerifier("https://team.example.test", "test"),
    }),
    deploymentMode: "standalone",
    publicOrigin,
    allowedOrigins: new Set(),
    writeEnabled: true,
    storageRoot: process.cwd(),
    rendererVersion: "fixture",
    maxOutputBytes: 1024,
    maxQueueLength: 20,
    maxUserStorageBytes: 1024,
    minFreeStorageBytes: 1,
    activeTicketKid: "test",
    verificationTicketKids: [],
  });
  const post = (path: string, token: string, body?: object) =>
    app.request(`/admin/api/v1${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body && { "Content-Type": "application/json" }),
      },
      ...(body && { body: JSON.stringify(body) }),
    });
  const issue = "POST /service-accounts/{id}/api-keys";
  const issuePath = "/service-accounts/sa_owner/api-keys";
  const rotate = "POST /api-keys/{id}/rotate";
  const all = key(["admin:*"]);
  const scoped = key(["admin:api-keys:write", "admin:jobs:read"]);

  for (const scopes of [["admin:*"], ["admin:jobs:read", "admin:users:write"]])
    await expect(
      conform(
        issue,
        await post(issuePath, scoped, { name: "outside", scopes }),
        403,
      ),
    ).resolves.toMatchObject({ error: { code: "INSUFFICIENT_SCOPE" } });
  expect(database.apiKeys.listPage({}).items).toHaveLength(2);

  const held = (await conform(
    issue,
    await post(issuePath, scoped, {
      name: "held",
      scopes: ["admin:jobs:read"],
    }),
    201,
  )) as { id: string };
  await conform(rotate, await post(`/api-keys/${held.id}/rotate`, scoped), 201);

  // Render keys need only the key-management scope.
  const render = (await conform(
    issue,
    await post(issuePath, scoped, {
      name: "render",
      scopes: ["render:create", "render:read:own"],
    }),
    201,
  )) as { id: string };
  await conform(
    rotate,
    await post(`/api-keys/${render.id}/rotate`, scoped),
    201,
  );

  for (const scopes of [["admin:users:write"], ["admin:*"]]) {
    const wider = (await conform(
      issue,
      await post(issuePath, all, { name: "wider", scopes }),
      201,
    )) as { id: string };
    await expect(
      conform(rotate, await post(`/api-keys/${wider.id}/rotate`, scoped), 403),
    ).resolves.toMatchObject({ error: { code: "INSUFFICIENT_SCOPE" } });
    expect(database.apiKeys.get(wider.id)?.revoked_at).toBeNull();
    await conform(rotate, await post(`/api-keys/${wider.id}/rotate`, all), 201);
  }
});

it("allows optional backup details only on an open backup failure", async () => {
  const notice = {
    id: "2ef2f219-3037-4250-b33e-000000000001",
    cause: "backup_failed",
    severity: "critical",
    openedAt: "2026-12-04T10:00:00.000Z",
    seenAt: "2026-12-04T10:03:00.000Z",
    closedAt: null,
    backupFailure: "mismatch",
    nextBackupAt: "2030-01-01T02:27:43.000Z",
  };
  const validate = responseContract("admin");
  const check = (fields: object) =>
    validate(
      "POST /notifications/{id}/seen",
      Response.json({ ...notice, ...fields }),
      200,
    );
  await expect(check({})).resolves.toEqual(notice);
  const growth = { backupFailure: "data_growth" };
  await expect(check(growth)).resolves.toEqual({ ...notice, ...growth });
  await expect(check({ ...growth, closedAt: notice.seenAt })).rejects.toThrow();
  await expect(check({ ...growth, cause: "backup_stale" })).rejects.toThrow();
  for (const fields of [
    { cause: "backup_stale" },
    { closedAt: notice.seenAt },
    { backupFailure: "private" },
    { nextBackupAt: "2030-01-01T02:27:43Z" },
  ])
    await expect(check(fields)).rejects.toThrow();
});
