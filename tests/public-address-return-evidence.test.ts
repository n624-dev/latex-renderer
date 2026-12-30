import { createHash } from "node:crypto";
import {
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  existsSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  ApiKeyService,
  BrowserAuthenticationService,
  hostnameEvidenceEndpoint,
  oidcStateCookieName,
  OidcClient,
  SESSION_COOKIE,
} from "@latex-renderer/auth";
import { RendererDatabase } from "@latex-renderer/database";
import { createAdminApp } from "../apps/admin-api/src/app.js";
import { hostnameEvidence } from "../apps/admin-api/src/services/hostname-evidence.js";
import { hostnameEvidenceReader } from "../deploy/scripts/public-address-return-evidence.mjs";
import { verifyReturnDestination } from "../deploy/scripts/public-address-return-health.mjs";
import type { HostnameTerminal } from "../deploy/scripts/public-address-return-terminal.mjs";
import { hostnameOperation } from "../deploy/scripts/public-address-return-host.mjs";
import {
  baselineWorker,
  installationDestinationObserver,
} from "../deploy/scripts/public-address-return-observer.mjs";
import type {
  ConfirmDestination,
  DestinationChallenge,
  OwnerProbe,
} from "../deploy/scripts/public-address-return-store.mjs";
import { generateManagedIngressFiles } from "../packages/server-setup-core/src/ingress-management.mjs";
import {
  account,
  installationTransport,
} from "./fixtures/installation-destination.js";
import { installation, pendingReturn } from "./fixtures/installation-return.js";
import { custom } from "./fixtures/online-ingress.js";
import { retainedProvider } from "./fixtures/retained-oidc.js";
import { certificate } from "./fixtures/return-destination.js";
import { defined } from "./helpers/assert-defined.js";

const origin = "https://new.example.test:8443";
const host = new URL(origin).host;
const issuer = "https://identity.example.test/tenant";
const clientId = "fixture";
const secret = "fixture-client-secret";
const password = "fixture isolated test password 42";
const me = "/admin/api/v1/me";
const probeHeader = "X-Latex-Renderer-Hostname-Probe";
const now = Date.UTC(2026, 1, 1);
const challenge: DestinationChallenge = {
  origin,
  accessScope: "local",
  generation: "a".repeat(48),
  issuedAt: now,
  expiresAt: now + 300000,
  challengeSha256: "d".repeat(64),
};

function cookie(response: Response) {
  const entry = response.headers
    .getSetCookie()
    .find((line) => line.startsWith(SESSION_COOKIE + "="));
  return defined(entry?.split(";")[0]);
}

async function fixture(
  mode: "password" | "oidc" | "both" | "split" = "password",
) {
  const passwordEnabled = mode !== "oidc";
  const oidcEnabled = mode !== "password";
  const differentOwner = mode === "split";
  const run = realpathSync(mkdtempSync(join(tmpdir(), "he-")));
  const { uid, gid } = statSync(run);
  const endpoint = hostnameEvidenceEndpoint(gid, { run, uid });
  const guard = vi.fn(endpoint.guard);
  const databasePath = join(run, "auth.db");
  const database = new RendererDatabase(databasePath);
  onTestFinished(() => {
    database.close();
    rmSync(run, { recursive: true, force: true });
  });
  database.migrate();
  const userId = "user_owner";
  database.users.insertInvitation({
    id: userId,
    role: "owner",
    displayName: "Fixture Owner",
    createdBy: "fixture",
    timestamp: new Date().toISOString(),
  });
  const provider = await retainedProvider(
    { issuer, clientId },
    secret,
    "",
    origin,
  );
  function create() {
    const browserAuth = new BrowserAuthenticationService({
      database,
      publicOrigin: origin,
      passwordPepper: Buffer.alloc(32, 7),
      scryptLogN: 12,
      selection: { backend: "native", passwordEnabled, oidcEnabled },
      oidc: new OidcClient({
        issuer,
        clientId,
        publicOrigin: origin,
        clientSecret: secret,
        fetchImpl: provider.fetchImpl,
      }),
    });
    const evidence = hostnameEvidence(browserAuth, null, {
      ...endpoint,
      guard,
    });
    const app = createAdminApp({
      database,
      browserAuth,
      publicOrigin: origin,
      deploymentMode: "standalone",
      allowedOrigins: new Set([origin]),
      writeEnabled: true,
      hostnameEvidence: evidence,
      apiKeys: new ApiKeyService(
        database,
        new Map([["v1", Buffer.alloc(32, 3)]]),
        "v1",
      ),
      storageRoot: "/nonexistent",
      rendererVersion: "fixture",
      maxOutputBytes: 1,
      maxQueueLength: 1,
      maxUserStorageBytes: 1,
      minFreeStorageBytes: 1,
      activeTicketKid: "test",
      verificationTicketKids: [],
    });
    return { app, browserAuth, evidence };
  }
  const { app, browserAuth, evidence } = create();
  if (passwordEnabled)
    await browserAuth.createPasswordCredential({
      userId,
      loginName: "owner",
      password,
    });
  if (differentOwner)
    database.users.insertInvitation({
      id: "another_owner",
      role: "owner",
      displayName: "Another Owner",
      createdBy: "fixture",
      timestamp: new Date().toISOString(),
    });
  if (oidcEnabled)
    browserAuth.createExternalIdentity({
      userId: differentOwner ? "another_owner" : userId,
      subject: "fixture-owner",
    });
  let current = app;
  function request(
    path: string,
    headers: Record<string, string> = {},
    init: RequestInit = {},
  ) {
    return current.request("http://" + host + path, {
      ...init,
      headers: {
        Host: host,
        "X-Forwarded-Host": host,
        "X-Forwarded-Proto": "https",
        "X-Latex-Renderer-Client-IP": "192.0.2.1",
        ...headers,
      },
    });
  }
  async function login(headers: Record<string, string> = {}) {
    const response = await request(
      "/auth/password/login",
      { "Content-Type": "application/json", Origin: origin, ...headers },
      {
        method: "POST",
        body: JSON.stringify({ loginName: "owner", password }),
      },
    );
    expect(response.status).toBe(200);
    return cookie(response);
  }
  async function begin(existingSession?: string) {
    const started = await request("/auth/oidc/start");
    const { code, state } = await provider.interact(
      defined(started.headers.get("location")),
    );
    return async (headers: Record<string, string> = {}) => {
      const response = await request(
        "/auth/oidc/callback?" +
          new URLSearchParams({ code, state }).toString(),
        {
          Cookie: [oidcStateCookieName(state) + "=" + state, existingSession]
            .filter(Boolean)
            .join("; "),
          ...headers,
        },
      );
      expect(response.status).toBe(303);
      return cookie(response);
    };
  }
  const lock = vi.fn(() => Promise.resolve());
  const reader = () =>
    hostnameEvidenceReader({ databasePath, uid, gid }, lock, endpoint);
  const attest = reader();
  const controller = new AbortController();
  onTestFinished(() => controller.abort());
  const probe: OwnerProbe = async (nonce) => {
    const response = await request("/auth/config", { [probeHeader]: nonce });
    expect(response.status).toBe(200);
    expect(JSON.stringify(await response.json())).not.toContain(nonce);
    return "fixture-leaf";
  };
  async function collect(attempt = attest, binding = challenge) {
    guard.mockClear();
    let announce!: () => void;
    const ready = new Promise<void>((resolve) => {
      announce = resolve;
    });
    const transport: OwnerProbe = async (nonce, signal) => {
      const result = await probe(nonce, signal);
      announce();
      return result;
    };
    const read = (operation: "collect" | "recheck", target = binding) =>
      attempt(target, controller.signal, operation, transport);
    const done = read("collect");
    await Promise.race([ready, done]);
    expect(guard).toHaveBeenCalledOnce();
    expect(evidence.busyUntil()).toBe(binding.expiresAt);
    return { read, done };
  }
  return {
    endpoint,
    identity: { uid, gid, databasePath, release: "/fixture/release" },
    guard,
    database,
    login,
    begin,
    request,
    reader,
    attest,
    lock,
    collect,
    controller,
    provider,
    restart() {
      current = create().app;
    },
  };
}

describe.skipIf(process.platform !== "linux")("hostname owner evidence", () => {
  beforeEach(() => {
    // Every login has the same timestamp, including sessions from before arm.
    vi.useFakeTimers({ now, toFake: ["Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("uses both real sign-ins, a verified callback and the successful Admin read through gate A", async () => {
    const f = await fixture("both");
    const base = installation();
    for (const files of [base.before, base.after]) {
      files.environment = files.environment.replace(
        "AUTH_MODE=password",
        [
          "AUTH_BACKEND=native",
          "AUTH_PASSWORD_ENABLED=true",
          "AUTH_OIDC_ENABLED=true",
          "OIDC_ISSUER=" + issuer,
          "OIDC_CLIENT_ID=" + clientId,
        ].join("\n"),
      );
      Object.assign(files, { oidcSecret: secret, certificate });
    }
    Object.assign(
      base.after,
      generateManagedIngressFiles({ ...custom, publicOrigin: origin }),
    );
    const journal = {
      ...(await pendingReturn(base)),
      phase: "owner-ready" as const,
    };
    const slot = (name: string) => ({
      path: "/fixture/" + name,
      mode: 0o640,
      gid: 901,
      maximum: 65536,
    });
    const setup = {
      slot,
      read: () => Promise.resolve(journal.before.environment),
      snapshot: () => Promise.resolve({ ...journal.before, lanConfig: null }),
      journal: () => Promise.resolve(journal),
      snapshotFiles: () => Promise.resolve(journal.after),
    };
    const probes = new Set<string>();
    const t = installationTransport(
      origin,
      slot("nginx").path,
      "",
      async (nonce) => {
        const response = await f.request(
          "/auth/config",
          nonce ? { [probeHeader]: nonce } : {},
        );
        if (nonce) probes.add(nonce);
        return response;
      },
    );
    const old = "https://old.example.test:8443";
    let announce!: () => void;
    const armed = new Promise<void>((resolve) => {
      announce = resolve;
    });
    const ready = vi.fn<HostnameTerminal["ready"]>(() => announce());
    const signal = f.controller.signal;
    const installed = hostnameOperation(
      setup,
      f.identity,
      { check: vi.fn(), ready, signal },
      {
        endpoint: f.endpoint,
        current: () => f.identity.release,
        checkChannel: vi.fn(),
        addresses: () => Promise.resolve("same-local-address"),
        baselineWorker: (store, _, files, signal) =>
          baselineWorker(
            store,
            account,
            files,
            signal,
            installationTransport(old, slot("nginx").path).io,
          ),
      },
    );
    const observer = installationDestinationObserver(
      setup,
      f.lock,
      account,
      installed.attest,
      t.io,
    );
    const stages: (string | null)[] = [];
    const host = {
      assertReturnLock: f.lock,
      returnDestination: observer,
      activationStage: (stage: string | null) => stages.push(stage),
    };
    installed.bind(host);
    await expect(
      installed.available({ origin, generation: journal.id }, signal),
    ).resolves.toBe(true);
    const confirm = vi.fn<ConfirmDestination>((decision) =>
      Promise.resolve(decision.confirmationSha256),
    );
    const pendingGate = verifyReturnDestination(
      journal,
      {
        observer,
        ownerSha256: "f".repeat(64),
        confirm,
      },
      { wall: Date.now(), monotonic: performance.now() },
      f.lock,
    );
    await Promise.race([armed, pendingGate]);
    expect(ready).toHaveBeenCalledOnce();
    expect(stages).toEqual([
      "attest",
      "addresses",
      "reader",
      "listen",
      "probe",
      "armed",
      "ready",
      null,
    ]);
    const first = await f.login();
    await f.request(me, { Cookie: first });
    expect(f.guard).toHaveBeenCalledOnce();
    // Separate cookie jars keep the password session alive through the callback.
    const second = await (await f.begin())();
    expect((await f.request(me, { Cookie: second })).status).toBe(200);
    const gate = await pendingGate;
    if (!gate) throw new Error("Missing commit guard");
    await gate.beforeRename();
    gate.atRename();
    expect(probes.size).toBe(4);
    expect(t.io.tlsConnect.mock.results.length).toBeGreaterThan(4);
    for (const result of t.io.tlsConnect.mock.results) {
      if (result.type !== "return") throw new Error("Missing TLS socket");
      expect(result.value.getPeerX509Certificate).toHaveBeenCalledOnce();
    }
    expect(ready).toHaveBeenCalledExactlyOnceWith({
      origin,
      generation: journal.id,
      accessScope: "local",
      expiresAt: now + 300000,
      committed: false,
      methods: ["password", "oidc"],
    });
    expect(f.provider.requests).toEqual(["discovery", "retained", "keys"]);
    expect(confirm).toHaveBeenCalledOnce();
    expect(JSON.stringify(confirm.mock.calls)).not.toMatch(
      /fixture-owner|user_owner|sessionSha256|token_hash|fixture-client-secret/,
    );
    expect(existsSync(f.endpoint.path)).toBe(false);
  });

  it.each([
    "release",
    "lock",
    "worker",
    "DNS",
    "generation",
    "target",
    "socket",
  ])(
    "invalidates hostname admission on changed %s before arming the reader",
    async (fault) => {
      const identity = {
        ...account,
        release: "/fixture/release",
        databasePath: "/fixture/database",
      };
      const endpoint = hostnameEvidenceEndpoint(account.gid, {
        run: "/fixture",
        uid: account.uid,
      });
      const lock = vi.fn(() => Promise.resolve());
      const { before, id } = installation();
      const setup = {
        slot: (name: string) => ({
          path: "/fixture/" + name,
          mode: 0o640,
          gid: 901,
          maximum: 65536,
        }),
        read: () => Promise.resolve(before.environment),
        snapshot: () => Promise.resolve({ ...before, lanConfig: null }),
        snapshotFiles: () => Promise.resolve(before),
        journal: () => Promise.resolve(null),
      };
      const current = vi.fn(() => identity.release);
      const addresses = vi.fn(() => Promise.resolve("local"));
      const worker = vi.fn(() => Promise.resolve("a".repeat(64)));
      const checkChannel = vi.fn<() => void>();
      const signal = new AbortController().signal;
      const ready = vi.fn<HostnameTerminal["ready"]>();
      const provider = hostnameOperation(
        setup,
        identity,
        { signal, ready, check: vi.fn() },
        {
          endpoint,
          current,
          addresses,
          checkChannel,
          baselineWorker: worker,
        },
      );
      const observer = installationDestinationObserver(
        setup,
        lock,
        account,
        provider.attest,
      );
      provider.bind({ assertReturnLock: lock, returnDestination: observer });
      const plan = { origin, generation: id };
      await expect(provider.available(plan, signal)).resolves.toBe(true);
      if (fault === "release") current.mockReturnValue("/fixture/other");
      if (fault === "lock") lock.mockRejectedValue(new Error());
      if (fault === "worker") worker.mockResolvedValue("b".repeat(64));
      if (fault === "DNS") addresses.mockResolvedValue("other");
      if (fault === "generation") plan.generation = "a".repeat(48);
      if (fault === "target") plan.origin = "https://other.example.test:8443";
      if (fault === "socket")
        checkChannel.mockImplementation(() => {
          throw new Error();
        });
      await expect(provider.available(plan, signal)).rejects.toThrow();
      expect(ready).not.toHaveBeenCalled();
    },
  );

  it("accepts an OIDC-only owner after the normal callback, without a password", async () => {
    const f = await fixture("oidc");
    const { done, read } = await f.collect();
    const session = await (await f.begin())();
    expect((await f.request(me, { Cookie: session })).status).toBe(200);
    expect(await done).toMatchObject({
      password: null,
      oidc: { event: "oidc-callback" },
    });
    await expect(read("recheck")).resolves.toEqual(await done);
  });

  it("requires new login events after a fresh challenge for the same owner, time and origin", async () => {
    const f = await fixture();
    const first = await f.collect();
    const session = await f.login();
    await f.request(me, { Cookie: session });
    const report = await first.done;
    const second = await f.collect(f.reader(), {
      ...challenge,
      challengeSha256: "e".repeat(64),
    });
    expect((await f.request(me, { Cookie: session })).status).toBe(200);
    expect(f.guard).toHaveBeenCalledOnce();
    await f.request(me, { Cookie: await f.login() });
    expect(await second.done).not.toEqual(report);
    await expect(first.read("recheck")).rejects.toThrow(
      "Unavailable hostname owner evidence",
    );
  });

  it("rejects two sign-ins in one cookie jar when the normal callback retires the password session", async () => {
    const f = await fixture("both");
    const { done } = await f.collect();
    const passwordSession = await f.login();
    const oidcSession = await (await f.begin(passwordSession))();
    expect((await f.request(me, { Cookie: passwordSession })).status).toBe(401);
    const refused = expect(done).rejects.toThrow(
      "Unavailable hostname owner evidence",
    );
    expect((await f.request(me, { Cookie: oidcSession })).status).toBe(200);
    await refused;
  });

  it("rejects a revoked password session even on the first read after an OIDC callback", async () => {
    const f = await fixture("both");
    const { done } = await f.collect();
    await f.login();
    f.database.raw.exec("UPDATE web_sessions SET revoked_at=created_at");
    const session = await (await f.begin())();
    const refused = expect(done).rejects.toThrow(
      "Unavailable hostname owner evidence",
    );
    expect((await f.request(me, { Cookie: session })).status).toBe(200);
    await refused;
  });

  it.each(["fabricated nonce", "wrong origin", "wrong port"])(
    "does not arm a collector from %s",
    async (fault) => {
      const f = await fixture();
      const attempt = f.attest(
        fault === "wrong origin"
          ? { ...challenge, origin: "https://other.example.test:8443" }
          : challenge,
        f.controller.signal,
        "collect",
        async (nonce) => {
          const response = await f.request("/auth/config", {
            [probeHeader]:
              fault === "fabricated nonce" ? "0".repeat(64) : nonce,
            ...(fault === "wrong port" ? { Host: "new.example.test" } : {}),
          });
          expect(response.status).toBe(200);
          return "fixture-leaf";
        },
      );
      await expect(attempt).rejects.toThrow(
        "Unavailable hostname owner evidence",
      );
      expect(existsSync(f.endpoint.path)).toBe(false);
      f.guard.mockClear();
      const response = await f.request(me, { Cookie: await f.login() });
      expect(response.status).toBe(200);
      expect(f.guard).not.toHaveBeenCalled();
    },
  );

  it.each([
    "stale",
    "unrelated session",
    "wrong host",
    "wrong scheme",
    "legacy",
    "HEAD",
    "304",
    "background",
    "prior OIDC start",
    "wrong callback origin",
    "different owners",
    "restart before read",
  ])("keeps ordinary responses but emits no proof for %s", async (fault) => {
    const f = await fixture(
      fault === "different owners"
        ? "split"
        : ["prior OIDC start", "wrong callback origin"].includes(fault)
          ? "both"
          : "password",
    );
    const stale = await f.login();
    let flow = fault === "prior OIDC start" ? await f.begin() : undefined;
    const { done } = await f.collect();
    try {
      if (fault === "different owners" || fault === "wrong callback origin")
        flow = await f.begin();
      if (flow || fault === "unrelated session") await f.login();
      const session = flow
        ? await flow(
            fault === "wrong callback origin"
              ? { "X-Forwarded-Host": "other.example" }
              : {},
          )
        : ["stale", "unrelated session"].includes(fault)
          ? stale
          : await f.login(
              fault === "wrong host"
                ? { "X-Forwarded-Host": "other.example" }
                : {},
            );
      if (fault === "restart before read") f.restart();
      const response = await f.request(
        fault === "legacy" ? "/admin/v1/me" : me,
        {
          Cookie: session,
          ...(fault === "304" ? { "If-None-Match": "*" } : {}),
          ...(fault === "wrong scheme" ? { "X-Forwarded-Proto": "http" } : {}),
          ...(fault === "background" ? { "X-Background-Refresh": "1" } : {}),
        },
        { method: fault === "HEAD" ? "HEAD" : "GET" },
      );
      expect(response.status).toBe(fault === "304" ? 304 : 200);
      expect(f.guard).toHaveBeenCalledOnce();
    } finally {
      f.controller.abort();
      await expect(done).rejects.toThrow("Unavailable hostname owner evidence");
    }
    expect(existsSync(f.endpoint.path)).toBe(false);
  });

  it.each([
    "revoked",
    "other method revoked",
    "security version",
    "disabled",
    "role",
    "idle",
    "absolute",
    "identity",
    "restart",
    "target",
    "challenge",
    "replay",
    "expired",
    "lock",
  ])("invalidates the sealed report on %s", async (fault) => {
    const both = fault === "identity" || fault === "other method revoked";
    const f = await fixture(both ? "both" : "password");
    const { read, done } = await f.collect();
    const first = await f.login();
    const session = both ? await (await f.begin())() : first;
    const response = await f.request(me, { Cookie: session });
    expect(response.status).toBe(200);
    const events = await done;
    const text = JSON.stringify(events);
    const token = defined(session.split("=")[1]);
    expect(text).not.toContain(token);
    expect(text).not.toContain(
      createHash("sha256").update(token).digest("hex"),
    );
    expect(text).not.toMatch(
      /user_owner|fixture-owner|token_hash|csrf|fixture-client-secret/,
    );
    await expect(read("recheck")).resolves.toEqual(events);
    const db = f.database.raw;
    if (fault === "revoked")
      db.exec("UPDATE web_sessions SET revoked_at=created_at");
    if (fault === "other method revoked")
      db.exec(
        "UPDATE web_sessions SET revoked_at=created_at WHERE auth_mode='password'",
      );
    if (fault === "security version")
      db.exec("UPDATE users SET security_version=security_version+1");
    if (fault === "disabled") db.exec("UPDATE users SET status='disabled'");
    if (fault === "role") db.exec("UPDATE users SET role='admin'");
    if (fault === "idle")
      db.exec("UPDATE web_sessions SET idle_expires_at=created_at");
    if (fault === "absolute")
      db.exec("UPDATE web_sessions SET absolute_expires_at=created_at");
    if (fault === "identity")
      db.exec("UPDATE user_identities SET subject='changed'");
    if (fault === "restart") f.restart();
    if (fault === "expired") vi.setSystemTime(now + 300000);
    if (fault === "lock") f.lock.mockRejectedValueOnce(new Error("private"));
    await expect(
      read(fault === "replay" ? "collect" : "recheck", {
        ...challenge,
        ...(fault === "target" ? { origin: "https://old.example.test" } : {}),
        ...(fault === "challenge" ? { challengeSha256: "c".repeat(64) } : {}),
      }),
    ).rejects.toThrow("Unavailable hostname owner evidence");
    expect(existsSync(f.endpoint.path)).toBe(false);
  });
});
