import { lookup, replies, requests, sent } from "./fixtures/font-provider.js";
// Install the offline reader before transferFixture imports Worker inspection.
import { start as startReader } from "./helpers/font-load-reader.js";
import {
  displayLocales,
  type DisplayLocale,
} from "@latex-renderer/shared/locale";
import {
  prepareFontsScope,
  rendererMcpScopes,
  rendererMcpToolPolicies,
} from "../packages/contracts/src/index.js";
import { createNativeUploads } from "../apps/public-mcp-gateway/src/native-uploads.js";
import { GatewayOAuthTokens } from "../apps/public-mcp-gateway/src/oauth-tokens.js";
import { publicGatewaySession } from "./helpers/public-mcp.js";
import { createPublicMcp } from "../apps/public-mcp-gateway/src/public-mcp.js";
import { RelayReferences } from "../apps/public-mcp-gateway/src/relay-references.js";
import { fontPreparationViewSchema } from "../packages/contracts/src/font-preparation.js";
import {
  fontRpc,
  reviewFixture,
  checkFontCatalogue,
  toolName,
} from "./helpers/font-mcp.js";
import { createPersonalFontRelay } from "../apps/public-mcp-gateway/src/personal-font-relay.js";
import { createRemoteMcpRuntime } from "../apps/remote-mcp/src/runtime.js";
import { transferFixture } from "./helpers/font-transfer.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_RESOURCE_LIMITS, sha256Hex } from "@latex-renderer/shared";
import { createFontPreparationViews } from "../packages/renderer-core/src/font-preparation-view.js";
import { previewRemoteRegistration } from "../apps/remote-mcp/src/font-registration.js";
import { releaseTime } from "./fixtures/font-release.js";
import { remoteSupply } from "./helpers/local-font-registration.js";
import { randomUUID } from "node:crypto";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { lockdownGeneration, RendererDatabase } from "@latex-renderer/database";
import {
  rendererRelayOperationPath,
  rendererRelayAgentOperationPath,
  type RendererRelayOperation,
} from "../packages/contracts/src/renderer-relay.js";
import {
  extendedFontRelay,
  fontRelayHeader,
} from "../packages/contracts/src/font-preparation.js";
import { RelayRpc } from "@latex-renderer/shared/relay-rpc";
import { createAgent } from "../apps/public-mcp-agent/src/agent.js";
import { createAgentEnrollmentKeys } from "../apps/public-mcp-agent/src/enrollment.js";
import { ConnectedAgents } from "../apps/public-mcp-gateway/src/agent-channels.js";
import { GatewayAgentPairing } from "../apps/public-mcp-gateway/src/agent-pairing.js";
import {
  agentFlow,
  createGatewayAgentSockets,
} from "../apps/public-mcp-gateway/src/agent-sockets.js";
import { offlineFontTransport } from "../apps/public-mcp-gateway/src/font-relay-transport.js";
import { HttpsCredentialKeys } from "../apps/public-mcp-gateway/src/https-credential-keys.js";
import { createHttpsDispatch } from "../apps/public-mcp-gateway/src/https-dispatch.js";
import { HttpsResponseError } from "../apps/public-mcp-gateway/src/https-json.js";
import { dispatchLimits } from "../apps/public-mcp-gateway/src/dispatch-capacity.js";
import { RendererDispatch } from "../apps/public-mcp-gateway/src/renderer-dispatch.js";
import { SqliteConnectionStore } from "../apps/public-mcp-gateway/src/sqlite-connections.js";
import { createRemoteMcpApp } from "../apps/remote-mcp/src/app.js";
import { offlineRemoteFonts } from "../apps/remote-mcp/src/font-relay.js";
import { createRemoteMcpHandler } from "../apps/remote-mcp/src/mcp.js";
import { createLocalRelay } from "../apps/remote-mcp/src/relay-agent.js";
import { LocalRelayGrants } from "../apps/remote-mcp/src/relay-grants.js";
import {
  RemoteOAuthService,
  RemoteRenderService,
} from "../packages/remote-mcp-core/src/index.js";
import { defined } from "./helpers/assert-defined.js";
import { legacyTestBrowserAuth } from "./helpers/browser-auth.js";
import {
  issueToken,
  scopes,
  userId,
  publicOrigin,
} from "./helpers/remote-font-grant.js";

const origin = "https://gateway.example.com";
const mcpUrl = publicOrigin + "/mcp";
const key = Buffer.alloc(32, 7);
const limits = { capacity: 2, timeoutMs: 2000 };
const maximumBytes = 8192;
type Kind = "https" | "agent";
type Channel = {
  flow: ReturnType<typeof agentFlow>;
  rpc: RelayRpc;
  generation: string;
  close(): void;
  productionDownloads: boolean;
  sourceDownloads: boolean;
  jobArchives: boolean;
  attachmentRelay: boolean;
};

function fixture(
  kind: Kind,
  renderer = true,
  updated = true,
  scenario?: "register" | "cancel" | "lost" | "tool" | "catalogue",
  live?: Awaited<ReturnType<typeof transferFixture>>,
) {
  // Discovery needs the live grant and transport, but no registration supply.
  const fullCatalogue = scenario === "catalogue";
  const relayLimits = live ? { ...limits, timeoutMs: 15000 } : limits;
  const mode = fullCatalogue ? undefined : scenario;
  if (mode) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(releaseTime);
    onTestFinished(() => {
      vi.useRealTimers();
    });
  }
  const now = Date.now();
  let time = now;
  vi.spyOn(Date, "now").mockImplementation(() => time);
  const expiresAt = now + 120000;
  const receiptExpiresAt = now + 60000;
  const timestamp = new Date(now).toISOString();
  const storageRoot = mode
    ? mkdtempSync(join(tmpdir(), "relay-registration-"))
    : "";
  const database =
    live?.db ??
    new RendererDatabase(mode ? join(storageRoot, "renderer.db") : ":memory:");
  const sourceId = "source_" + "a".repeat(32);
  const grants = new LocalRelayGrants(":memory:");
  const store = new SqliteConnectionStore(":memory:");
  onTestFinished(() => {
    vi.restoreAllMocks();
    if (!live) database.close();
    grants.close();
    store.close();
    if (storageRoot) rmSync(storageRoot, { recursive: true, force: true });
  });
  if (!live) database.migrate();
  if (!live)
    database.users.insertInvitation({
      id: userId,
      displayName: userId,
      role: "user",
      createdBy: "test",
      timestamp,
    });
  database.sources.insertReserved({
    id: sourceId,
    ownerUserId: userId,
    size: 1,
    sha256: "a".repeat(64),
    storageKey: "input.zip",
    timestamp,
    expiresAt: new Date(now + 3600000).toISOString(),
  });
  database.sources.transition(sourceId, ["reserved"], "ready", timestamp, {
    paths_json: JSON.stringify(["main.tex"]),
  });
  const granted = fullCatalogue ? rendererMcpScopes : scopes;
  const access = issueToken(database, granted);
  const grant =
    kind === "agent"
      ? grants.create(
          userId,
          defined(database.users.get(userId)).security_version,
          granted,
          now,
        )
      : access.grantId;
  const instance = createAgentEnrollmentKeys();
  const { instanceId } = instance;
  store.putVerifiedInstance({ id: instanceId, publicKey: "instance" });
  const transport = store.addTransport(
    instanceId,
    kind === "https" ? { kind, mcpUrl } : { kind, publicKey: "agent" },
  );
  const keys = new HttpsCredentialKeys("test", new Map([["test", key]]));
  const profileId = store.profileFor(instanceId, userId).id;
  const seal = (id: string) =>
    keys.seal(id, {
      clientId: access.clientId,
      accessToken: access.token,
      refreshToken: null,
      scopes: [...granted],
      expiresAt,
    });
  const token = store.createAuthorization(
    {
      profileId,
      localGrantId: grant,
      transportId: transport.id,
      scopes: granted,
      expiresAt,
    },
    now,
    kind === "https" ? seal : undefined,
  );
  const binding = {
    kind,
    instanceId,
    userId,
    securityVersion: 1,
    grantId: grant,
    connectionId: "local-connection",
    requestId: randomUUID(),
    operationId: "private-operation",
    apiId: "api",
    apiEpoch: randomUUID(),
    planDigest: "b".repeat(64),
    issuedAt: now,
    deadline: now + 30000,
    receiptExpiresAt,
  };
  const target = {
    ownerUserId: userId,
    scope: "private" as const,
    thirdParty: false,
  };
  const document = { kind: "source" as const, sourceId };
  const settings = {
    database,
    storageRoot,
    input: {
      sourceId,
      entrypoint: "main.tex",
      engine: "lualatex" as const,
      fontIds: [],
    },
    maxUserStorageBytes: 1024 ** 2,
  };
  let registration:
    Awaited<ReturnType<typeof previewRemoteRegistration>> | undefined;
  const supply =
    mode &&
    remoteSupply(settings, false, () => {
      if (mode === "cancel") registration?.cancel();
    });
  if (supply) binding.apiEpoch = supply.epoch;
  async function preview() {
    if (!supply) throw new Error("Missing offline supply");
    const views = createFontPreparationViews({ capacity: 1 });
    onTestFinished(() => views.dispose());
    const relay = { instanceId, forwardedScopes: granted };
    registration = await previewRemoteRegistration({
      ...settings,
      views,
      signal,
      operationId: binding.operationId,
      sourceLimits: DEFAULT_RESOURCE_LIMITS,
      open: supply.open,
      endpoint:
        kind === "agent"
          ? { kind, instanceId, grants }
          : { kind, publicOrigin, instanceId },
      current: () => ({
        ...binding,
        document,
        target,
        credential:
          kind === "agent"
            ? { kind, ...relay, approved: true }
            : {
                kind,
                ...relay,
                accessToken: access.token,
                clientId: access.clientId,
              },
      }),
    });
    Object.assign(binding, registration.binding);
    return registration;
  }
  const record = structuredClone(binding);
  const state = { value: "started", known: true };
  const readRecord = vi.fn(() => ({ binding: record, state: state.value }));
  const inner: unknown[] = [];
  const review = reviewFixture();
  const fonts = offlineRemoteFonts(
    database,
    binding.apiEpoch,
    () =>
      state.known
        ? {
            binding,
            document,
            target,
            ...(registration ? { registration } : { read: readRecord }),
          }
        : undefined,
    async (request, confirm) => {
      const body = (await request.json()) as { id: string };
      inner.push(body);
      if (registration) await defined(confirm)(registration.view);
      return Response.json({ jsonrpc: "2.0", id: body.id, result: {} });
    },
    (rpcId, originalRpcId, reference) =>
      history.matchesRetry(rpcId, originalRpcId, reference),
    mode === "tool" || fullCatalogue ? { review, preview } : undefined,
  );
  const runtime =
    live &&
    createRemoteMcpRuntime({
      ...live.deps,
      publicOrigin,
      rendererVersion: live.config.image,
      maxQueueLength: 100,
      maxOutputBytes: 1024 * 1024,
      artifactRetentionHours: 24,
      storageRoot: live.config.storageRoot,
    });
  if (runtime) onTestFinished(() => runtime.personalFonts.dispose());
  const mcp =
    runtime?.mcp ??
    createRemoteMcpHandler(
      new RemoteRenderService(database, ".", "renderer:test", publicOrigin),
      "test",
    );
  if (!live)
    vi.spyOn(mcp, "fetch").mockImplementation(() =>
      Promise.resolve(
        Response.json({
          result:
            mode === "tool"
              ? {
                  structuredContent: {
                    success: true,
                    result: {
                      capabilities: {
                        connection: { operations: ["get_profile"] },
                      },
                    },
                  },
                }
              : {},
        }),
      ),
    );
  const deps = {
    database,
    publicOrigin,
    mcp,
    browserAuth: legacyTestBrowserAuth(database, {
      verify: () => Promise.reject(new Error("Unexpected session")),
    }),
    ...(runtime
      ? { personalFonts: runtime.personalFonts }
      : renderer && { offlineFonts: fonts }),
  };
  const local = createLocalRelay(deps, {
    grants,
    secret: "local",
    agentOrigin: "http://127.0.0.1:3105",
    instanceId,
  });
  const app = createRemoteMcpApp({
    ...deps,
    oauth: new RemoteOAuthService(database, publicOrigin, mcpUrl),
    relayIdentity: {
      instance: { id: instanceId, publicKey: "instance" },
      proof() {
        throw new Error("Unexpected proof");
      },
    },
    localRelay: local.handle,
  });
  const bodies: string[] = [];
  const hooks: {
    response?: (response: Response) => Promise<Response>;
    request?: (input: Request) => void;
  } = {};
  async function post(url: URL, init: RequestInit) {
    if (typeof init.body !== "string") throw new Error("Missing POST");
    bodies.push(init.body);
    const headers = new Headers(init.headers);
    headers.set("Host", url.host);
    const forwarded = new Request(url, { ...init, headers });
    hooks.request?.(forwarded);
    const received = await app.fetch(forwarded);
    const response = new Response(await received.arrayBuffer(), received);
    return hooks.response ? hooks.response(response) : response;
  }
  const https = createHttpsDispatch({
    store,
    keys,
    maxResponseBytes: maximumBytes,
    timeoutMs: relayLimits.timeoutMs,
    request: async ({ url, body, bearer, signal }): Promise<unknown> => {
      const response = await post(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + defined(bearer),
        },
        body: defined(body).text,
        signal,
      });
      if (!response.ok) throw new HttpsResponseError(response.status);
      return response.json();
    },
  });
  const { connection } = createAgent({
    ...relayLimits,
    ...(!live && { offlineFonts: updated }),
    origin,
    instanceId,
    transportId: transport.id,
    key: instance.agentPrivateKey,
    maximumBytes,
    localPort: 0,
    secret: "local",
    adminSecret: "admin",
    localFetch: (url, init) => {
      if (typeof url !== "string") throw new Error("Expected a local URL");
      return post(new URL(url), defined(init));
    },
  });
  const frames: unknown[] = [];
  function channel(files: boolean): Channel {
    const gateway: RelayRpc = new RelayRpc(
      (wire) => {
        frames.push(JSON.parse(wire) as unknown);
        void agent.receive(wire);
      },
      maximumBytes,
      limits.capacity,
      () => Promise.reject(new Error("Unexpected call")),
    );
    const agent = new RelayRpc(
      (wire) => {
        void gateway.receive(wire);
      },
      maximumBytes,
      limits.capacity,
      (method, payload, signal) =>
        connection.receive(
          method,
          payload,
          signal,
          files ? generation : null,
          false,
        ),
    );
    return {
      flow: agentFlow({ pause: vi.fn(), resume: vi.fn(), ping: vi.fn() }),
      rpc: gateway,
      close() {
        this.flow.close();
        gateway.close();
        agent.close();
      },
      generation: "",
      productionDownloads: false,
      sourceDownloads: false,
      jobArchives: false,
      attachmentRelay: false,
    };
  }
  const channels = new ConnectedAgents<Channel, Channel>(store);
  const identity = {
    instanceId,
    transportId: transport.id,
    publicKey: "agent",
  };
  const control = channel(false);
  const generation =
    kind === "agent" ? defined(channels.attachControl(identity, control)) : "";
  control.generation = generation;
  function attach() {
    const files = channel(true);
    files.generation = generation;
    if (kind === "agent")
      expect(channels.attachFiles(identity, generation, files)).toBe(true);
    return files;
  }
  const files = attach();
  const sockets = createGatewayAgentSockets({
    ...relayLimits,
    origin,
    store,
    offlineChannels: channels,
    maxFrameBytes: maximumBytes,
    maxSockets: 2,
    heartbeatMs: 1000,
    pairing: new GatewayAgentPairing(store.agentPairing, key, {
      perTransport: 1,
      perInstance: 1,
      total: 2,
    }),
  });
  onTestFinished(() => {
    control.close();
    files.close();
    sockets.close();
  });
  const dispatch = new RendererDispatch(
    store,
    { https: https.dispatch.bind(https), agent: sockets.dispatch },
    // Reversed replies require two simultaneous operations on one profile.
    dispatchLimits({
      GATEWAY_MAX_OPERATIONS: "2",
      GATEWAY_MAX_OPERATIONS_PER_PROFILE: "2",
    }),
  );
  const history = offlineFontTransport(store, dispatch, token, Date.now);
  const cancel = new AbortController();
  const signal = cancel.signal;
  const route = () =>
    kind === "https"
      ? https.fontRoute(token.id, grant, mcpUrl)
      : sockets.fontRoute(transport.id, grant);
  const open = (id = binding.operationId) =>
    history.open(route(), id, {}, signal, expiresAt, receiptExpiresAt);
  function replace() {
    if (kind === "https") {
      const stored = defined(store.httpsCredentials(token.id, time));
      vi.spyOn(store, "httpsCredentials").mockReturnValue({
        ...stored,
        envelope: seal(token.id),
      });
    } else {
      channels.detachFiles(transport.id, generation, files);
      attach();
    }
  }
  async function disconnect(
    session: NonNullable<Awaited<ReturnType<typeof open>>>,
  ) {
    const pending =
      kind === "https"
        ? https.revoke(token.id, mcpUrl, undefined, session.revoked)
        : undefined;
    expect(store.disconnect(token.id, time, false)).toBe(true);
    const first = history.cancellation(true);
    await (pending ??
      sockets.deliverRevocations(transport.id, session.revoked));
    return { first, last: history.cancellation(true) };
  }
  function envelope(operation: RendererRelayOperation) {
    return { version: 1, instanceId, grant, scopes: [...granted], operation };
  }
  function raw(payload: unknown) {
    const url =
      kind === "agent"
        ? new URL(rendererRelayAgentOperationPath, "http://127.0.0.1:3104")
        : new URL(rendererRelayOperationPath, publicOrigin);
    return post(url, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + (kind === "agent" ? "local" : access.token),
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });
  }
  const tokens = new GatewayOAuthTokens(origin, store.oauth, key, 300000);
  function gateway() {
    const session = publicGatewaySession(tokens, token, undefined, [
      prepareFontsScope,
    ]);
    const references = new RelayReferences(key);
    const transportHistory = offlineFontTransport(
      store,
      dispatch,
      session.auth,
      Date.now,
    );
    const maxSourceBytes = fullCatalogue ? 20 * 1024 ** 2 : 1024 ** 2;
    const handle = createPublicMcp({
      version: "test",
      tokens,
      references,
      dispatch,
      transport: (id) => store.transport(id),
      maxRequestBytes: 1024 * 1024,
      maxResponseBytes: 1024 * 1024,
      maxSourceBytes,
      ...(fullCatalogue && {
        nativeUploadsAllowed: () => true,
        uploads: createNativeUploads({
          origin,
          store,
          dispatch,
          maxBytes: maxSourceBytes,
          maxFrameBytes: 1024 * 1024,
          pending: 16,
          concurrency: 2,
        }),
      }),
      ...(live
        ? {
            personalFonts: createPersonalFontRelay(
              store,
              dispatch,
              references,
              tokens,
              route,
            ),
          }
        : {
            offlineFonts: () => ({ history: transportHistory, route: route() }),
          }),
    });
    return {
      review,
      references,
      auth: session.auth,
      call: (args?: object, name?: string) =>
        fontRpc(handle, origin, session.token, args, name),
      catalogue: (locale: DisplayLocale) =>
        fontRpc(handle, origin, session.token, undefined, toolName, locale),
      input: {
        ...settings.input,
        sourceId: references.seal(session.auth, "object", sourceId),
      },
    };
  }
  return {
    gateway,
    removeAuthorization: () => store.disconnect(token.id, time, false),
    revokeGrant: () =>
      kind === "agent"
        ? grants.revoke(grant)
        : database.remoteMcp.revokeFamily(grant, new Date(time).toISOString()),
    tokens,
    preview,
    bodies,
    frames,
    inner,
    cancel,
    history,
    open,
    signal,
    dispatch,
    token,
    envelope,
    binding,
    state,
    readRecord,
    hooks,
    replace,
    disconnect,
    raw,
    connection,
    generation,
    database,
    advance(ms: number) {
      time = now + ms;
    },
    replaceControl() {
      const replacement = channel(false);
      replacement.generation = defined(
        channels.attachControl(identity, replacement),
      );
      onTestFinished(() => replacement.close());
    },
  };
}

const prepare = {
  method: "tools/call",
  name: "prepare_personal_fonts",
  arguments: {},
} as const;
const probe = {
  method: "tools/call",
  name: "check_renderer_availability",
  arguments: {},
} as const;
const search = {
  method: "tools/call",
  name: "search_fonts",
  arguments: { query: "test" },
} as const;
const read = { method: "resources/read", uri: "renderer://fonts" } as const;

it.each([
  { kind: "https", renderer: false, updated: false },
  { kind: "https", renderer: true, updated: false },
  { kind: "agent", renderer: false, updated: false },
  { kind: "agent", renderer: false, updated: true },
  { kind: "agent", renderer: true, updated: false },
  { kind: "agent", renderer: true, updated: true },
] as const)(
  "$kind with Renderer support $renderer and Agent support $updated",
  async ({ kind, renderer, updated }) => {
    const f = fixture(kind, renderer, updated);
    const calls = vi.spyOn(f.dispatch, "call");
    const session = await f.open();
    expect(calls).toHaveBeenCalledTimes(1);
    await expect(defined(calls.mock.results[0]).value).resolves.toStrictEqual({
      available: true,
      generation: defined(lockdownGeneration(f.database)),
      scopes: [...scopes],
      ...(renderer && { fontRpc: 1 }),
      ...(kind === "agent" &&
        renderer &&
        updated && { agentFontRpc: f.generation }),
    });
    const expected: unknown[] = [f.envelope(probe)];
    if (renderer && (kind === "https" || updated)) {
      await defined(session).send();
      const { fontRpcId } = extendedFontRelay.parse(
        JSON.parse(defined(f.bodies[1])),
      );
      expect(fontRpcId).not.toBe(f.binding.requestId);
      expected.push({ ...f.envelope(prepare), fontRpcId });
      expect(f.inner).toEqual([
        {
          id: fontRpcId,
          jsonrpc: "2.0",
          method: "tools/call",
          params: { name: prepare.name, arguments: {} },
        },
      ]);
      expect(session?.evidence().attempts).toMatchObject([
        { phase: "started", destination: { originalRpcId: fontRpcId } },
      ]);
    } else expect(session).toBeUndefined();
    await expect(
      f.dispatch.call(f.token, prepare, f.signal),
    ).rejects.toMatchObject({ code: "invalid_operation" });
    for (const operation of [search, read]) {
      await f.dispatch.call(f.token, operation, f.signal);
      expected.push(f.envelope(operation));
    }
    expect(f.bodies).toEqual(expected.map((body) => JSON.stringify(body)));
    if (kind === "agent")
      expect(f.frames).toEqual(
        expected.map((payload) => ({
          id: expect.any(String) as unknown,
          method: "renderer.call",
          payload,
        })),
      );
  },
);

describe.each(["agent", "https"] as const)(
  "%s offline registration",
  (kind) => {
    it.each(["register", "cancel", "lost"] as const)(
      "uses the original SQLite operation for %s",
      async (mode) => {
        const f = fixture(kind, true, true, mode);
        const registration = await f.preview();
        const session = defined(await f.open());
        if (mode === "lost") {
          f.hooks.response = () => Promise.reject(new Error("lost"));
          await expect(session.send()).rejects.toBeDefined();
          delete f.hooks.response;
        } else await session.send();
        await session.send();
        expect(f.inner).toHaveLength(1);
        expect(startReader).toHaveBeenCalledOnce();
        expect(f.readRecord).not.toHaveBeenCalled();
        const outcome =
          mode === "cancel" ? "cancelled-before-commit" : "committed";
        expect(registration.read(registration.binding)?.state).toBe(outcome);
        expect(f.database.fonts.list(userId)).toHaveLength(
          mode === "cancel" ? 0 : 1,
        );
        expect(session.evidence().results).toMatchObject(
          mode === "lost" ? [] : [{ outcome }],
        );
        const { last } = await f.disconnect(session);
        if (mode === "lost") expect(last.pending).toBe("outcome-unknown");
        else
          expect(last.state).toBe(
            mode === "cancel" ? "cancelled" : "registered",
          );
      },
    );

    it("does not enable the extension on an ordinary Renderer", async () => {
      const f = fixture(kind, false);
      const response = await f.raw({
        ...f.envelope(prepare),
        fontRpcId: randomUUID(),
      });
      expect(response.status).toBe(400);
      expect(f.inner).toEqual([]);
    });
    it("rejects a replaced file channel or same-generation reseal before sending", async () => {
      const f = fixture(kind);
      const session = defined(await f.open());
      f.replace();
      await session.send();
      expect(f.bodies).toHaveLength(1);
      expect(f.inner).toEqual([]);
    });
    it("discards the probe if the actual connection changes", async () => {
      const f = fixture(kind);
      f.hooks.response = (response) => {
        f.replace();
        return Promise.resolve(response);
      };
      expect(await f.open()).toBeUndefined();
      expect(f.bodies).toHaveLength(1);
    });
    it("ignores a late reply after replacement", async () => {
      const f = fixture(kind);
      const session = defined(await f.open());
      f.hooks.response = (response) => {
        f.replace();
        return Promise.resolve(response);
      };
      await expect(session.send()).rejects.toBeDefined();
      expect(session.evidence().attempts).toMatchObject([
        { phase: "forwarded" },
      ]);
    });
    it("disconnects during dispatch without accepting the delayed original", async () => {
      const f = fixture(kind);
      const session = defined(await f.open());
      f.state.value = "committed";
      let disconnected: ReturnType<typeof f.disconnect> | undefined;
      f.hooks.response = (response) => {
        delete f.hooks.response;
        disconnected = f.disconnect(session);
        return Promise.resolve(response);
      };
      await expect(session.send()).rejects.toBeDefined();
      expect((await defined(disconnected)).last.pending).toBe(
        "outcome-unknown",
      );
      expect(session.evidence().results).toEqual([]);
      expect(await f.open("later")).toBeUndefined();
    });
    it("ends a pending send on cancellation and ignores its delayed result", async () => {
      const f = fixture(kind);
      const session = defined(await f.open());
      f.state.value = "committed";
      f.hooks.response = (response) => {
        f.cancel.abort();
        return Promise.resolve(response);
      };
      await expect(session.send()).rejects.toBeDefined();
      await session.send();
      expect(f.bodies).toHaveLength(2);
      expect(session.evidence()).toMatchObject({
        attempts: [{ phase: "forwarded" }],
        results: [],
      });
    });
    it("does not infer authority from support", async () => {
      const f = fixture(kind);
      f.hooks.response = async (response) =>
        Response.json(
          { ...((await response.json()) as object), scopes: ["mcp:read"] },
          { headers: response.headers },
        );
      expect(await f.open()).toBeUndefined();
      expect(f.bodies).toHaveLength(1);
    });
    it("rechecks the local owner independently of availability", async () => {
      const f = fixture(kind);
      const session = defined(await f.open());
      f.database.users.incrementSecurityVersion(
        userId,
        new Date().toISOString(),
      );
      await expect(session.send()).rejects.toBeDefined();
      expect(f.inner).toEqual([]);
    });
    it("rejects invalid extensions and repeated delivery at the authenticated handler", async () => {
      const f = fixture(kind);
      const extended = { ...f.envelope(prepare), fontRpcId: randomUUID() };
      for (const invalid of [
        { ...extended, fontRpcId: "bad" },
        { ...extended, operation: search },
        { ...extended, extra: true },
        { ...extended, attachmentRelay: 1 },
      ]) {
        expect((await f.raw(invalid)).status).toBe(400);
        if (kind === "agent")
          await expect(
            f.connection.receive(
              "renderer.call",
              invalid,
              f.signal,
              f.generation,
              false,
            ),
          ).rejects.toBeDefined();
      }
      expect((await f.raw(extended)).status).toBe(200);
      expect((await f.raw(extended)).ok).toBe(false);
      f.binding.operationId = "reused-approval";
      expect((await f.raw({ ...extended, fontRpcId: randomUUID() })).ok).toBe(
        false,
      );
      expect(f.inner).toHaveLength(1);
    });
    it("keeps the first ID, refuses concurrent sends and observes retries without executing twice", async () => {
      const f = fixture(kind);
      const session = defined(await f.open());
      await Promise.all([session.send(), session.send()]);
      const first = session.evidence();
      expect(first.attempts).toMatchObject([{ phase: "started" }]);
      expect(f.bodies).toHaveLength(2);
      f.state.value = "committed";
      await session.send();
      await session.send();
      expect(session.evidence().attempts).toEqual(first.attempts);
      expect(session.evidence().results).toMatchObject([
        { outcome: "committed" },
      ]);
      expect(f.inner).toHaveLength(1);
      const ids = f.bodies
        .slice(1)
        .map((text) => extendedFontRelay.parse(JSON.parse(text)).fontRpcId);
      expect(new Set(ids).size).toBe(3);
      expect(await f.open()).toBeUndefined();
    });
    it.each(["received", "lost", "reversed"])(
      "does not pin one Remote operation to a second Gateway operation when the first reply is %s",
      async (order) => {
        const f = fixture(kind);
        const first = defined(await f.open());
        const second = defined(await f.open("different"));
        let notify!: () => void;
        let release!: () => void;
        const ready = new Promise<void>((resolve) => {
          notify = resolve;
        });
        const held = new Promise<void>((resolve) => {
          release = resolve;
        });
        f.hooks.response = async (response) => {
          delete f.hooks.response;
          notify();
          if (order === "lost") throw new Error("lost original");
          if (order === "reversed") await held;
          return response;
        };
        const pending = first.send();
        if (order === "lost") await expect(pending).rejects.toBeDefined();
        else if (order === "reversed") await Promise.race([ready, pending]);
        else await pending;
        expect(f.inner).toHaveLength(1);
        expect(f.readRecord).toHaveBeenCalledTimes(1);
        f.state.value = "committed";
        let duplicate: unknown;
        f.hooks.response = async (response) => {
          duplicate = await response.clone().json();
          return response;
        };
        try {
          await second.send();
          if (order === "reversed")
            expect(first.evidence()).toMatchObject({
              attempts: [{ phase: "forwarded" }],
              results: [],
            });
          expect(duplicate).toStrictEqual({
            jsonrpc: "2.0",
            id: extendedFontRelay.parse(JSON.parse(defined(f.bodies.at(-1))))
              .fontRpcId,
            result: {},
          });
          expect(f.readRecord).toHaveBeenCalledTimes(1);
          const count = f.bodies.length;
          await second.send();
          expect(f.bodies).toHaveLength(count);
        } finally {
          delete f.hooks.response;
          release();
          if (order === "reversed") await pending;
        }
        expect(second.evidence()).toMatchObject({
          attempts: [{ phase: "forwarded" }],
          results: [],
        });
        expect(f.inner).toHaveLength(1);
        await first.send();
        if (order === "lost") {
          expect(first.evidence()).toMatchObject({
            attempts: [{ phase: "forwarded" }],
            results: [],
          });
          expect(f.readRecord).toHaveBeenCalledTimes(1);
          return;
        }
        expect(first.evidence().results).toMatchObject([
          { outcome: "committed" },
        ]);
      },
    );
    it("cannot substitute a retry or revocation for a lost original", async () => {
      const f = fixture(kind);
      const session = defined(await f.open());
      f.hooks.response = () => Promise.reject(new Error("response lost"));
      await expect(session.send()).rejects.toBeDefined();
      expect(f.bodies).toHaveLength(2);
      delete f.hooks.response;
      f.state.value = "committed";
      await session.send();
      expect(f.bodies).toHaveLength(2);
      expect(f.inner).toHaveLength(1);
      const { last } = await f.disconnect(session);
      expect(last.pending).toBe("outcome-unknown");
      expect(session.evidence().results).toEqual([]);
    });
    it.each(["id", "reference", "error"])(
      "ignores a wrong %s on a retry",
      async (field) => {
        const f = fixture(kind);
        const session = defined(await f.open());
        await session.send();
        f.state.value = "committed";
        f.hooks.response = async (response) => {
          const body = (await response.json()) as {
            id: string;
            fontRegistration: { reference: string };
            error?: string;
          };
          if (field === "id")
            body.id = extendedFontRelay.parse(
              JSON.parse(defined(f.bodies[1])),
            ).fontRpcId;
          else if (field === "error") body.error = "failed";
          else body.fontRegistration.reference = "A".repeat(43);
          return Response.json(body);
        };
        await session.send();
        expect(session.evidence().results).toEqual([]);
      },
    );
    it.each(["committed", "cancelled-before-commit"])(
      "accepts a verified late %s only through revocation",
      async (value) => {
        const f = fixture(kind);
        const session = defined(await f.open());
        await session.send();
        f.advance(31000);
        f.state.value = value;
        const { first, last } = await f.disconnect(session);
        expect(first.state).toBe("cancelling");
        expect(last.state).toBe(
          value === "committed" ? "registered" : "cancelled",
        );
        const count = f.bodies.length;
        await session.send();
        expect(await f.open("another")).toBeUndefined();
        expect(f.bodies).toHaveLength(count);
        expect(f.history.cancellation(false).pending).toBe("outcome-unknown");
      },
    );
    it.each(["unknown", "owner", "operation", "expired", "grant"])(
      "keeps cancellation pending for %s evidence",
      async (fault) => {
        const f = fixture(kind);
        const session = defined(await f.open());
        await session.send();
        if (fault !== "grant") f.state.value = "committed";
        if (fault === "unknown") f.state.known = false;
        if (fault === "owner") f.binding.userId = "other";
        if (fault === "operation") f.binding.operationId = "other";
        if (fault === "expired") f.advance(60000);
        const { last } = await f.disconnect(session);
        expect(last.state).toBe("cancelling");
        expect(last.pending).toBe("outcome-unknown");
      },
    );
  },
);

it("rejects a different control generation", async () => {
  const f = fixture("agent");
  const session = defined(await f.open());
  f.replaceControl();
  await session.send();
  expect(f.bodies).toHaveLength(1);
});
it.each(["missing", "wrong", "reflected"])(
  "does not trust a %s Agent marker",
  async (fault) => {
    const f = fixture("agent");
    f.hooks.response = async (response) => {
      const body = (await response.json()) as object;
      return Response.json(
        fault === "reflected" ? { ...body, agentFontRpc: f.generation } : body,
        {
          headers:
            fault === "missing"
              ? {}
              : { [fontRelayHeader]: fault === "wrong" ? "2" : "1" },
        },
      );
    };
    expect(await f.open()).toBeUndefined();
  },
);

describe.each(["agent", "https"] as const)("%s public font tool", (kind) => {
  it("rejects the requested font scope without a separate Renderer choice", () => {
    const f = fixture(kind);
    expect(f.token.scopes).toContain(prepareFontsScope);
    expect(() => publicGatewaySession(f.tokens, f.token)).toThrow(
      "OAuth approval exceeds the allowed scopes",
    );
  });

  it.each(displayLocales)(
    "checks the full injected public catalogue with native uploads in %s",
    async (locale) => {
      const f = fixture(kind, true, true, "catalogue");
      const g = f.gateway();
      checkFontCatalogue(await g.catalogue(locale), {
        locale,
        existing: [
          ...Object.keys(rendererMcpToolPolicies).filter(
            (name) => name !== "verify_attachment_delivery_origin",
          ),
          "import_attached_source_files",
          "import_attached_tex_zip",
          "inspect_attached_pdf",
        ],
      });
      expect(f.inner).toEqual([]);
    },
  );
  it("requires the authenticated tool marker even on a peer supporting correlation", async () => {
    const f = fixture(kind);
    const g = f.gateway();
    expect(JSON.stringify(await g.call())).not.toContain(toolName);
    await g.call({ action: "preview", input: g.input });
    expect(f.inner).toEqual([]);
  });
  it("uses sealed document references and independent approval over the existing connection", async () => {
    const f = fixture(kind, true, true, "tool");
    const g = f.gateway();
    checkFontCatalogue(await g.call());
    expect(await g.call({}, "get_renderer_capabilities")).toHaveProperty(
      "structuredContent.result.capabilities.connection.operations",
      ["get_profile", toolName],
    );
    const view = fontPreparationViewSchema.parse(
      (await g.call({ action: "preview", input: g.input })).structuredContent
        ?.result,
    );
    const { reference, digest } = view;
    const confirm = { action: "confirm", reference, digest };
    await g.call(confirm);
    expect(f.database.fonts.list(userId)).toHaveLength(0);
    expect(startReader).not.toHaveBeenCalled();
    g.review.approve(view);
    await g.call(confirm);
    await g.call(confirm);
    expect(startReader).toHaveBeenCalledOnce();
    expect(f.database.fonts.list(userId)).toHaveLength(1);
    f.advance(31000);
    expect(
      (await g.call({ action: "result", reference, digest })).structuredContent
        ?.result,
    ).toEqual({ status: "committed" });
    expect(f.inner).toEqual([]);
    f.hooks.response = async (response) => {
      const body = (await response.json()) as { available?: boolean };
      return Response.json(
        body.available ? { ...body, scopes: ["mcp:read", "mcp:render"] } : body,
        { headers: response.headers },
      );
    };
    expect(JSON.stringify(await g.call())).not.toContain(toolName);
    expect(await g.call({}, "get_renderer_capabilities")).toHaveProperty(
      "structuredContent.result.capabilities.connection.operations",
      ["get_profile"],
    );
    expect(await g.call(confirm)).toMatchObject({
      isError: true,
      _meta: {
        "mcp/www_authenticate": [expect.stringContaining("mcp:fonts:prepare")],
      },
    });
  });
});

const liveSearch = {
  action: "search",
  source: "github-releases",
  query: "Example/Demo",
};

let providerTime = 0;
function githubProvider() {
  // Give each case its own provider rate window while keeping deadlines live.
  const now = performance.now.bind(performance);
  providerTime += 120_000;
  vi.spyOn(performance, "now").mockImplementation(() => now() + providerTime);
  const bytes = Buffer.from("opaque");
  const base = "https://api.github.com/repos/" + liveSearch.query;
  const asset = {
    id: 91,
    state: "uploaded",
    url: base + "/releases/assets/91",
    name: "Example.ttf",
    size: bytes.length,
    digest: "sha256:" + sha256Hex(bytes),
  };
  const row = {
    id: 23,
    url: base + "/releases/23",
    immutable: true,
    draft: false,
    prerelease: false,
    tag_name: "v1.0",
    assets: [asset],
  };
  const repo = { id: 45, full_name: liveSearch.query, private: false };
  for (const value of [repo, row, [row], repo, row])
    replies.push({ body: Buffer.from(JSON.stringify(value)) });
  replies.push({ body: bytes });
}

async function liveFixture(kind: Kind) {
  const worker = await transferFixture();
  githubProvider();
  const f = fixture(kind, true, true, undefined, worker);
  const g = f.gateway();
  async function prepare() {
    worker.policy(2);
    const page = (await g.call(liveSearch)).structuredContent?.result as {
      reference: string;
      digest: string;
    };
    const repo = "/repos/" + liveSearch.query;
    expect(sent).toEqual([repo, repo + "/releases/latest", repo + "/releases"]);
    expect(page).toMatchObject({ status: "candidates", total: 1 });
    expect(page.reference).toMatch(/^lrref_/);
    const selecting = g.call({
      action: "select",
      reference: page.reference,
      digest: page.digest,
      index: 0,
    });
    await worker.processNext();
    const selected = (await selecting).structuredContent?.result as typeof page;
    expect(sent.slice(3)).toEqual([
      repo,
      repo + "/releases/23",
      repo + "/releases/assets/91",
    ]);
    for (const request of requests)
      expect(request.servername).toBe("api.github.com");
    expect(selected).toMatchObject({
      status: "confirmation_required",
      names: ["Test"],
    });
    expect(selected.digest).not.toBe(page.digest);
    expect(
      await g.call({
        action: "confirm",
        reference: page.reference,
        digest: selected.digest,
      }),
    ).toMatchObject({ isError: true });
    expect(worker.db.fonts.list(userId)).toEqual([]);
    return {
      action: "confirm",
      reference: selected.reference,
      digest: selected.digest,
    };
  }
  return { worker, f, g, prepare };
}

describe.each(["agent", "https"] as const)("%s personal font relay", (kind) => {
  it("requires both settings and lists the additive schema in every locale", async () => {
    const { g, worker } = await liveFixture(kind);
    for (const locale of displayLocales) {
      const catalog = await g.catalogue(locale);
      checkFontCatalogue(catalog);
      const { tools } = catalog as unknown as { tools: { name: string }[] };
      expect(tools.find((tool) => tool.name === toolName)).toHaveProperty(
        "inputSchema.properties.action.enum",
        ["preview", "confirm", "cancel", "result", "search", "select"],
      );
    }
    for (const input of [
      { ...liveSearch, source: "debian-main" },
      { ...liveSearch, query: "https://example.org" },
    ])
      expect(await g.call(input)).toMatchObject({ isError: true });
    expect((await g.call(liveSearch)).structuredContent?.result).toEqual({
      status: "stopped",
    });
    worker.policy(1, false);
    expect((await g.call(liveSearch)).structuredContent?.result).toEqual({
      status: "stopped",
    });
    expect(lookup).not.toHaveBeenCalled();
    expect(requests).toEqual([]);
  });
  it("recovers a lost confirmation once and creates a render with the sealed private ID", async () => {
    const { g, worker, f, prepare } = await liveFixture(kind);
    const confirm = await prepare();
    for (const change of [
      { digest: "0".repeat(64) },
      { reference: "A".repeat(43) },
      { userId: "owner" },
      { scope: "shared" },
      { index: 1 },
    ])
      expect(await g.call({ ...confirm, ...change })).toMatchObject({
        isError: true,
      });
    expect(worker.load).not.toHaveBeenCalled();
    let lost: unknown;
    f.hooks.response = async (response) => {
      const body = (await response.clone().json()) as {
        result?: { value?: { status?: string } };
      };
      if (body.result?.value?.status !== "committed") return response;
      lost = body.result.value;
      throw new Error("Lost reply");
    };
    const missing = g.call(confirm);
    await worker.processNext();
    expect((await missing).structuredContent?.result).toEqual({
      status: "unknown",
    });
    delete f.hooks.response;
    const result = (await g.call({ ...confirm, action: "result" }))
      .structuredContent?.result as { fontIds: string[] };
    expect(result).toMatchObject({ status: "committed" });
    expect(result.fontIds).toHaveLength(1);
    expect(result.fontIds[0]).toMatch(/^lrref_/);
    expect((await g.call(confirm)).structuredContent?.result).toEqual(result);
    expect(worker.load).toHaveBeenCalledOnce();
    expect(worker.fetched).toHaveBeenCalledOnce();
    expect(worker.db.fonts.list(userId)).toMatchObject([{ scope: "private" }]);
    expect(worker.db.fonts.list("owner")).toEqual([]);
    const id = defined(worker.db.fonts.list(userId)[0]).id;
    expect(lost).toEqual({ status: "committed", fontIds: [id] });
    expect(sent).toHaveLength(6);
    const render = await g.call(
      {
        inlineSource: String.raw`\documentclass{article}
\usepackage{fontspec}
\setmainfont{Test}
\begin{document}Test\end{document}`,
        engine: "lualatex",
        fontIds: result.fontIds,
      },
      "create_render",
    );
    expect(JSON.stringify(render)).not.toContain(id);
    const job = (
      render.structuredContent?.result as { job: { fontIds: string[] } }
    ).job;
    expect(
      worker.db.raw.prepare("SELECT font_id FROM job_fonts").all(),
    ).toEqual([{ font_id: id }]);
    expect(job.fontIds).toHaveLength(1);
    expect(
      g.references.open(g.auth, "object", defined(job.fontIds[0])),
    ).toEqual(id);
    for (const changed of [
      { id: "other" },
      { localGrantId: "other" },
      { profileId: "other" },
      { clientId: "other" },
      { transportId: "other" },
    ])
      expect(() =>
        g.references.arguments(
          { ...g.auth, ...changed },
          { fontIds: result.fontIds },
        ),
      ).toThrow();
    const calls = f.bodies
      .map((body) => extendedFontRelay.safeParse(JSON.parse(body)).data)
      .filter((v) => v !== undefined);
    expect(calls).toHaveLength(5);
    expect(new Set(calls.map((call) => call.fontRpcId)).size).toBe(
      calls.length,
    );
    for (const call of calls) {
      expect(call.fontDeadline).toBeGreaterThan(Date.now());
      expect(call.fontDeadline).toBeLessThanOrEqual(Date.now() + 15000);
    }
  });
  it("caps the forwarded deadline at the public authorization expiry", async () => {
    const { f, g } = await liveFixture(kind);
    f.advance(119000);
    await g.call(liveSearch);
    const call = extendedFontRelay.parse(JSON.parse(defined(f.bodies.at(-1))));
    expect(call.fontDeadline).toBe(g.auth.expiresAt);
  });
  it("rejects expired or missing deadlines before any provider request", async () => {
    const { worker, f } = await liveFixture(kind);
    worker.policy();
    const input = {
      ...f.envelope({ ...prepare, arguments: liveSearch }),
      fontRpcId: randomUUID(),
    };
    expect((await f.raw(input)).status).toBe(400);
    expect((await f.raw({ ...input, fontDeadline: Date.now() })).status).toBe(
      412,
    );
    expect(lookup).not.toHaveBeenCalled();
    expect(requests).toEqual([]);
  });
  it.each([
    "replace",
    "cancel",
    "expire",
    "revoke",
    "owner",
    "policy",
    "disconnect",
  ] as const)("blocks publication on %s", async (failure) => {
    const { g, worker, f, prepare } = await liveFixture(kind);
    const confirm = await prepare();
    if (failure === "replace") {
      f.replace();
      expect(await g.call(confirm)).toMatchObject({ isError: true });
      expect(worker.load).not.toHaveBeenCalled();
    } else if (failure === "cancel") {
      expect(
        (await g.call({ ...confirm, action: "cancel" })).structuredContent
          ?.result,
      ).toEqual({ status: "cancellation_requested" });
      expect((await g.call(confirm)).structuredContent?.result).toEqual({
        status: "unknown",
      });
      expect(worker.load).not.toHaveBeenCalled();
    } else {
      let signal: AbortSignal | undefined;
      f.hooks.request = (request) => {
        signal = request.signal;
      };
      const pending = g.call(confirm);
      if (failure === "disconnect") {
        const original = defined(worker.load.getMockImplementation());
        worker.load.mockImplementationOnce(async (...args) => {
          expect(f.removeAuthorization()).toBe(true);
          await vi.waitFor(() => expect(signal?.aborted).toBe(true));
          return original(...args);
        });
      } else
        worker.hook.mockImplementationOnce(() => {
          if (failure === "expire") f.advance(31000);
          else if (failure === "owner")
            worker.db.raw.exec(
              "UPDATE users SET security_version=security_version+1 WHERE id='alice'",
            );
          else if (failure === "policy") worker.policy(3, false);
          else f.revokeGrant();
        });
      await worker.processNext();
      await pending;
      if (failure === "disconnect") {
        expect(signal?.aborted).toBe(true);
        if (kind === "agent")
          expect(f.frames).toContainEqual(
            expect.objectContaining({ cancel: true }),
          );
      } else expect(worker.hook).toHaveBeenCalledOnce();
    }
    expect(worker.db.fonts.list(userId)).toEqual([]);
    expect(worker.db.fonts.list("owner")).toEqual([]);
    expect(
      worker.db.raw.prepare("SELECT 1 FROM font_family_lookups").get(),
    ).toBeUndefined();
  });
});
