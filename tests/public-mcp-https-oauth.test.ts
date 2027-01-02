import type { RendererMcpScope } from "@latex-renderer/contracts";

import { RendererDispatch } from "../apps/public-mcp-gateway/src/renderer-dispatch.js";
import { dispatchLimits } from "../apps/public-mcp-gateway/src/dispatch-capacity.js";
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createDownloads } from "../apps/public-mcp-gateway/src/downloads.js";
import {
  HttpsAcceptanceExpired,
  HttpsResponseError,
  type HttpsJsonClient,
} from "../apps/public-mcp-gateway/src/https-json.js";
import { createHttpsDispatch } from "../apps/public-mcp-gateway/src/https-dispatch.js";
import { HttpsCredentialKeys } from "../apps/public-mcp-gateway/src/https-credential-keys.js";
import { RelayReferences } from "../apps/public-mcp-gateway/src/relay-references.js";
import { SqliteConnectionStore } from "../apps/public-mcp-gateway/src/sqlite-connections.js";
import type { RendererHttpsConnection } from "../apps/public-mcp-gateway/src/renderer-https-discovery.js";
import { RendererHttpsOAuth } from "../apps/public-mcp-gateway/src/renderer-https-oauth.js";
import {
  rendererRelayDownloadPath,
  rendererRelayDownloadRequestSchema,
  rendererRelayRevokePath,
  type RendererRelayDownloadTarget,
} from "../packages/contracts/src/renderer-relay.js";

const origin = "https://renderer.example.com";
const gatewayOrigin = "https://gateway.example.com";
const redirect = `${gatewayOrigin}/callback`;
const clientId = "mcp_client_local";
const signal = new AbortController().signal;
const connection: RendererHttpsConnection = {
  issuer: origin,
  resource: `${origin}/mcp`,
  responseIncludesIssuer: true,
  authorizationEndpoint: `${origin}/oauth/authorize`,
  tokenEndpoint: `${origin}/oauth/token`,
  registrationEndpoint: `${origin}/oauth/register`,
};
const approved = {
  token_type: "Bearer",
  access_token: "test-access",
  refresh_token: "test-refresh",
  scope: "mcp:read",
  expires_in: 600,
};

const originalExpiry = 50_000;
const pdf = Buffer.from("%PDF-fixture");
const downloadTarget = {
  kind: "artifact",
  jobId: `job_${"a".repeat(32)}`,
  path: "result.pdf",
  sha256: createHash("sha256").update(pdf).digest("hex"),
} satisfies RendererRelayDownloadTarget;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function dispatchFixture(
  request: HttpsJsonClient,
  clock: () => number,
  monotonicClock = () => 0,
  allowFonts = false,
) {
  const store = new SqliteConnectionStore(":memory:");
  const instanceId = `instance_${"a".repeat(32)}`;
  store.putVerifiedInstance({ id: instanceId, publicKey: "fixture" });
  const profile = store.profileFor(instanceId, "user");
  const transport = store.addTransport(instanceId, {
    kind: "https",
    mcpUrl: connection.resource,
  });
  const key = Buffer.alloc(32, 4);
  const keys = new HttpsCredentialKeys("test", new Map([["test", key]]));
  const scopes: RendererMcpScope[] = ["mcp:read", "mcp:render"];
  if (allowFonts) scopes.push("mcp:fonts:prepare");
  const authorization = store.createAuthorization(
    {
      profileId: profile.id,
      transportId: transport.id,
      localGrantId: "fixture",
      expiresAt: 2_000_000,
      scopes,
    },
    0,
    (id) =>
      keys.seal(id, {
        clientId,
        accessToken: "stale-token",
        refreshToken: "test-refresh",
        scopes,
        expiresAt: originalExpiry,
      }),
  );
  const dispatcher = createHttpsDispatch({
    store,
    keys,
    request,
    maxResponseBytes: 8192,
    timeoutMs: 2000,
    clock,
    monotonicClock,
  });
  const downloads = createDownloads({
    origin: gatewayOrigin,
    store,
    references: new RelayReferences(key),
    capacity: 1,
    maxBytes: 8192,
    clock,
    pull: (auth, transport, input, signal) =>
      dispatcher.download(auth.id, transport, input, signal),
  });
  return {
    store,
    authorization,
    dispatcher,
    lastContact: () => store.transport(transport.id)?.lastContactAt,
    call: (name = "get_renderer_capabilities") =>
      dispatcher.dispatch({
        authorization,
        transport,
        signal,
        operation: { method: "tools/call", name, arguments: {} },
      }),
    revoke: () => dispatcher.revoke(authorization.id, connection.resource),
    downloads,
    issueDownload: () => {
      const url = downloads.link(authorization, downloadTarget);
      if (!url) throw new Error("Missing fixture download link");
      return url;
    },
    credentials: () => {
      const stored = store.httpsCredentials(authorization.id, clock());
      if (!stored) throw new Error("Missing stored HTTPS credentials");
      return {
        generation: stored.generation,
        ...keys.open(authorization.id, stored.envelope),
      };
    },
    [Symbol.dispose]: () => store.close(),
  };
}

describe("downstream HTTPS OAuth", () => {
  it("requires the current peer and the refreshed HTTPS token to confirm font access", async () => {
    let now = 1000;
    const all = ["mcp:read", "mcp:render", "mcp:fonts:prepare"];
    const request = vi
      .fn<HttpsJsonClient>()
      .mockResolvedValueOnce({ available: true })
      .mockResolvedValueOnce({ available: true, scopes: all })
      .mockResolvedValueOnce(approved)
      .mockResolvedValueOnce({ available: true, scopes: all });
    using f = dispatchFixture(request, () => now, undefined, true);
    const probe = () => f.call("check_renderer_availability");
    expect(await probe()).toEqual({
      available: true,
      scopes: ["mcp:read", "mcp:render"],
    });
    expect(await probe()).toEqual({ available: true, scopes: all });
    now = originalExpiry + 1;
    expect(await probe()).toEqual({ available: true, scopes: ["mcp:read"] });
  });

  it("delivers concurrent writes over HTTPS after budget waits without replay", async () => {
    const start = deferred<undefined>();
    const crossed = deferred<undefined>();
    let arrivals = 0;
    const request = vi.fn<HttpsJsonClient>(
      async ({ reply, maxResponseBytes, signal }) => {
        await start.promise;
        if (!reply) throw new Error("Missing response accounting");
        expect(maxResponseBytes).toBe(8192);
        const wait = reply.read(512, 8192, signal);
        if (++arrivals === 3) crossed.resolve(undefined);
        if (wait) await wait;
        reply.complete(8192);
        return { accepted: true };
      },
    );
    using fixture = dispatchFixture(request, () => 1000);
    const dispatch = new RendererDispatch(
      fixture.store,
      {
        https: (input) => fixture.dispatcher.dispatch(input),
        agent: () => Promise.reject(new Error("unexpected agent")),
      },
      dispatchLimits(
        {
          GATEWAY_ORDINARY_RESPONSE_BYTES: "128",
          GATEWAY_LARGE_BUDGET_BYTES: "8192",
          GATEWAY_QUEUE_WAIT_MS: "0",
        },
        8192,
      ),
      () => 1000,
    );
    const call = () =>
      dispatch.serve(fixture.authorization, signal, async () =>
        Response.json(
          await dispatch.call(
            fixture.authorization,
            { method: "tools/call", name: "create_project", arguments: {} },
            signal,
          ),
        ),
      );
    const answers = [call(), call(), call()];
    start.resolve(undefined);
    await crossed.promise;
    expect(dispatch.responseBytes).toBe(8192 + 2 * 512);
    for (const answer of answers)
      expect(await (await answer).json()).toEqual({ accepted: true });
    expect(request).toHaveBeenCalledTimes(3);
    expect(dispatch.responseBytes).toBe(0);
  });

  it("records reported maintenance and recovers on normal contact without requiring sign-in", async () => {
    let now = 1000;
    const request = vi
      .fn<HttpsJsonClient>()
      .mockImplementationOnce(({ onMaintenance }) => {
        onMaintenance?.(true);
        return Promise.resolve({ result: { isError: true } });
      })
      .mockRejectedValueOnce(new HttpsResponseError(503))
      .mockImplementationOnce(({ onMaintenance }) => {
        onMaintenance?.(false);
        return Promise.resolve({ accepted: true });
      });
    using fixture = dispatchFixture(request, () => now);
    const { store, authorization } = fixture;
    const status = () =>
      store.transport(authorization.transportId)?.httpsMaintenance;
    await fixture.call();
    expect(status()).toBe(true);
    now++;
    await expect(fixture.call()).rejects.toMatchObject({ status: 503 });
    expect(status()).toBe(true);
    expect(fixture.lastContact()).toBe(now - 1);
    now++;
    await fixture.call();
    expect(status()).toBe(false);
    expect(store.authorization(authorization.id)?.reauthRequired).toBe(false);
  });

  it("reports a confirmed rejection at the acceptance deadline without replaying the operation", async () => {
    const request = vi
      .fn<HttpsJsonClient>()
      .mockRejectedValueOnce(new HttpsAcceptanceExpired());
    using fixture = dispatchFixture(request, () => 1000);
    await expect(fixture.call("create_project")).rejects.toMatchObject({
      code: "operation_expired",
    });
    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.calls[0]?.[0].acceptance?.before).toBe(3000);
    expect(fixture.lastContact()).toBeNull();
  });

  it.each([750, 2_000])(
    "counts %i ms of credential refresh against the acceptance window",
    async (refreshTime) => {
      let elapsed = 0;
      let wallTime = originalExpiry;
      const request = vi
        .fn<HttpsJsonClient>()
        .mockImplementationOnce(() => {
          elapsed += refreshTime;
          wallTime -= 5_000;
          return Promise.resolve({ ...approved, scope: "mcp:read mcp:render" });
        })
        .mockImplementationOnce(({ acceptance }) => {
          expect(acceptance?.before).toBe(originalExpiry + 2_000);
          expect(acceptance?.remainingMs()).toBe(1_250);
          return Promise.resolve({ accepted: true });
        });
      using fixture = dispatchFixture(
        request,
        () => wallTime,
        () => elapsed,
      );
      if (refreshTime < 2_000) {
        await expect(fixture.call("create_project")).resolves.toEqual({
          accepted: true,
        });
        expect(request).toHaveBeenCalledTimes(2);
        expect(fixture.lastContact()).toBe(wallTime);
      } else {
        await expect(fixture.call("create_project")).rejects.toMatchObject({
          code: "operation_expired",
        });
        expect(request).toHaveBeenCalledOnce();
        expect(fixture.lastContact()).toBeNull();
      }
    },
  );

  it.each([true, false])(
    "refreshes after a stale access token and only repeats reads (%s)",
    async (readOnly) => {
      const request = vi
        .fn<HttpsJsonClient>()
        .mockRejectedValueOnce(new HttpsResponseError(401))
        .mockResolvedValueOnce({ ...approved, scope: "mcp:read mcp:render" })
        .mockResolvedValueOnce({ accepted: true });
      using fixture = dispatchFixture(request, () => 1000);
      const { store, authorization } = fixture;
      const outcome = fixture.call(
        readOnly ? "get_renderer_capabilities" : "create_project",
      );
      if (readOnly) {
        await expect(outcome).resolves.toEqual({ accepted: true });
        expect(request.mock.calls[2]?.[0].bearer).toBe(approved.access_token);
      } else {
        await expect(outcome).rejects.toMatchObject({
          code: "outcome_unknown",
        });
        expect(request).toHaveBeenCalledTimes(2);
      }
      expect(request.mock.calls[1]?.[0].url.href).toBe(
        connection.tokenEndpoint,
      );
      expect(store.authorization(authorization.id)?.reauthRequired).toBe(false);
    },
  );
  it("uses the old token one millisecond before expiry and refreshes at the request-time boundary", async () => {
    let now = originalExpiry - 1;
    const request = vi
      .fn<HttpsJsonClient>()
      .mockResolvedValueOnce({ accepted: true })
      .mockImplementationOnce(() => {
        now += 20_000;
        return Promise.resolve({
          ...approved,
          expires_in: 30,
          refresh_token: "rotated-refresh",
        });
      })
      .mockResolvedValueOnce({ accepted: true })
      .mockResolvedValueOnce({ accepted: true })
      .mockResolvedValueOnce({ ...approved, access_token: "next-access" })
      .mockResolvedValueOnce({ accepted: true });
    using fixture = dispatchFixture(request, () => now);
    await expect(fixture.call()).resolves.toEqual({ accepted: true });
    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.calls[0]?.[0].bearer).toBe("stale-token");

    now++;
    await expect(fixture.call()).resolves.toEqual({ accepted: true });
    expect(request.mock.calls[1]?.[0].url.href).toBe(connection.tokenEndpoint);
    expect(request.mock.calls[2]?.[0].bearer).toBe(approved.access_token);
    expect(fixture.credentials()).toMatchObject({
      generation: 2,
      expiresAt: originalExpiry + 30_000,
      refreshToken: "rotated-refresh",
    });

    now = originalExpiry + 30_000 - 1;
    await expect(fixture.call()).resolves.toEqual({ accepted: true });
    expect(request.mock.calls[3]?.[0].bearer).toBe(approved.access_token);
    now++;
    await expect(fixture.call()).resolves.toEqual({ accepted: true });
    expect(request.mock.calls[4]?.[0].url.href).toBe(connection.tokenEndpoint);
    expect(
      new URLSearchParams(request.mock.calls[4]?.[0].body?.text).get(
        "refresh_token",
      ),
    ).toBe("rotated-refresh");
    expect(request.mock.calls[5]?.[0].bearer).toBe("next-access");
    expect(
      fixture.store.authorization(fixture.authorization.id)?.reauthRequired,
    ).toBe(false);
  });

  it.each([
    ["renewed", { ...approved, scope: "mcp:read mcp:render" }],
    ["temporarily unavailable", new HttpsResponseError(503)],
    ["revoked", new HttpsResponseError(400, "invalid_grant")],
  ] as const)(
    "renews before a write when its token could expire in transit (%s)",
    async (outcome, reply) => {
      let now = originalExpiry - 2_000;
      const operations: unknown[] = [];
      const request = vi
        .fn<HttpsJsonClient>()
        .mockImplementation(({ url, bearer }) => {
          if (url.href === connection.tokenEndpoint)
            return reply instanceof Error
              ? Promise.reject(reply)
              : Promise.resolve(reply);
          operations.push(bearer);
          // The request reaches the Renderer after a transfer delay.
          now += 1_999;
          return Promise.resolve({ accepted: true });
        });
      using fixture = dispatchFixture(request, () => now);
      const call = fixture.call("create_project");
      if (outcome === "revoked")
        await expect(call).rejects.toMatchObject({
          code: "reauthentication_required",
        });
      else await expect(call).resolves.toEqual({ accepted: true });
      expect(operations).toEqual(
        outcome === "revoked"
          ? []
          : [outcome === "renewed" ? approved.access_token : "stale-token"],
      );
      expect(
        request.mock.calls.filter(
          ([input]) => input.url.href === connection.tokenEndpoint,
        ),
      ).toHaveLength(1);
      expect(
        fixture.store.authorization(fixture.authorization.id)?.reauthRequired,
      ).toBe(outcome === "revoked");
    },
  );

  it("coalesces overlapping 401 recoveries and commits the rotated credentials once", async () => {
    const rejected = deferred<undefined>();
    const refresh = deferred<typeof approved>();
    const refreshing = deferred<undefined>();
    const request = vi
      .fn<HttpsJsonClient>()
      .mockImplementation(async ({ url, bearer }) => {
        if (url.href === connection.tokenEndpoint) {
          refreshing.resolve(undefined);
          return refresh.promise;
        }
        if (bearer === "stale-token") {
          await rejected.promise;
          throw new HttpsResponseError(401);
        }
        return { accepted: bearer === approved.access_token };
      });
    using fixture = dispatchFixture(request, () => 1000);
    const calls = [fixture.call(), fixture.call()];
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    rejected.resolve(undefined);
    await refreshing.promise;
    refresh.resolve({ ...approved, refresh_token: "rotated-refresh" });
    await expect(Promise.all(calls)).resolves.toEqual([
      { accepted: true },
      { accepted: true },
    ]);
    expect(request.mock.calls.map(([input]) => input.bearer)).toEqual([
      "stale-token",
      "stale-token",
      undefined,
      approved.access_token,
      approved.access_token,
    ]);
    expect(
      request.mock.calls.filter(
        ([input]) => input.url.href === connection.tokenEndpoint,
      ),
    ).toHaveLength(1);
    expect(fixture.credentials()).toMatchObject({
      generation: 2,
      refreshToken: "rotated-refresh",
    });
    expect(
      fixture.store.authorization(fixture.authorization.id)?.reauthRequired,
    ).toBe(false);
  });

  it.each([
    [400, "invalid_grant"],
    [401, "invalid_client"],
  ] as const)(
    "requires reauthentication after a rejected refresh (HTTP %i, %s) without another dispatch",
    async (status, code) => {
      const request = vi
        .fn<HttpsJsonClient>()
        .mockRejectedValueOnce(new HttpsResponseError(401))
        .mockRejectedValueOnce(new HttpsResponseError(status, code));
      using fixture = dispatchFixture(request, () => 1000);
      await expect(fixture.call()).rejects.toMatchObject({
        code: "reauthentication_required",
      });
      expect(request.mock.calls[1]?.[0].url.href).toBe(
        connection.tokenEndpoint,
      );
      expect(
        fixture.store.authorization(fixture.authorization.id)?.reauthRequired,
      ).toBe(true);
      expect(
        fixture.store.httpsCredentials(fixture.authorization.id, 1000),
      ).toBeUndefined();
      await expect(fixture.call()).rejects.toMatchObject({
        code: "reauthentication_required",
      });
      expect(request).toHaveBeenCalledTimes(2);
    },
  );

  it("discards a refresh reply if the connection is revoked while the request is in flight", async () => {
    const refresh = deferred<typeof approved>();
    const request = vi
      .fn<HttpsJsonClient>()
      .mockReturnValueOnce(refresh.promise);
    using fixture = dispatchFixture(request, () => originalExpiry);
    const call = fixture.call();
    expect(request.mock.calls[0]?.[0].url.href).toBe(connection.tokenEndpoint);
    expect(
      fixture.store.revokeAuthorization(
        fixture.authorization.id,
        originalExpiry,
      ),
    ).toBe(true);
    refresh.resolve(approved);
    await expect(call).rejects.toMatchObject({ code: "connection_revoked" });
    expect(request).toHaveBeenCalledOnce();
    expect(
      fixture.store.httpsCredentials(fixture.authorization.id, originalExpiry),
    ).toBeUndefined();
  });

  it("delivers a pending revocation when local access ends during the token refresh", async () => {
    const refresh = deferred<typeof approved>();
    const request = vi
      .fn<HttpsJsonClient>()
      .mockReturnValueOnce(refresh.promise)
      .mockResolvedValueOnce({ revoked: true });
    using fixture = dispatchFixture(request, () => originalExpiry);
    const revoked = fixture.revoke();
    expect(request.mock.calls[0]?.[0].url.href).toBe(connection.tokenEndpoint);
    expect(
      fixture.store.disconnect(fixture.authorization.id, originalExpiry, false),
    ).toBe(true);
    refresh.resolve(approved);
    await expect(revoked).resolves.toBeUndefined();
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1]?.[0].url.href).toBe(
      `${origin}${rendererRelayRevokePath}`,
    );
    expect(request.mock.calls[1]?.[0].bearer).toBe(approved.access_token);
    // The renewed credentials are not stored for the ended connection.
    expect(
      fixture.store.httpsCredentials(fixture.authorization.id, originalExpiry),
    ).toBeUndefined();
    expect(
      fixture.store.authorization(fixture.authorization.id)?.revokedAt,
    ).toBe(originalExpiry);
    await expect(fixture.call()).rejects.toMatchObject({
      code: "reauthentication_required",
    });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it.each([
    { cause: "expiry", now: originalExpiry, rejected: false },
    { cause: "a rejected token", now: 1000, rejected: true },
  ])(
    "sends a revocation with the result of a refresh already in flight after $cause",
    async ({ now, rejected }) => {
      const refresh = deferred<typeof approved>();
      const request = vi.fn<HttpsJsonClient>();
      if (rejected) request.mockRejectedValueOnce(new HttpsResponseError(401));
      request
        .mockReturnValueOnce(refresh.promise)
        .mockResolvedValueOnce({ revoked: true });
      using fixture = dispatchFixture(request, () => now);
      const call = fixture.call();
      const settled = call.catch((error: unknown) => error);
      await vi.waitFor(() =>
        expect(request.mock.lastCall?.[0].url.href).toBe(
          connection.tokenEndpoint,
        ),
      );
      const revoked = fixture.revoke();
      expect(
        fixture.store.disconnect(fixture.authorization.id, now, true),
      ).toBe(true);
      refresh.resolve(approved);
      // The operation waiting for the same refresh is not served.
      expect(await settled).toMatchObject({ code: "connection_revoked" });
      await expect(revoked).resolves.toBeUndefined();
      expect(request.mock.lastCall?.[0].url.href).toBe(
        `${origin}${rendererRelayRevokePath}`,
      );
      expect(request.mock.lastCall?.[0].bearer).toBe(approved.access_token);
      expect(request).toHaveBeenCalledTimes(rejected ? 3 : 2);
      expect(
        fixture.store.authorization(fixture.authorization.id),
      ).toBeUndefined();
    },
  );

  it("requires reauthentication if the renewed token also returns 401", async () => {
    const request = vi
      .fn<HttpsJsonClient>()
      .mockRejectedValueOnce(new HttpsResponseError(401))
      .mockResolvedValueOnce(approved)
      .mockRejectedValueOnce(new HttpsResponseError(401));
    using fixture = dispatchFixture(request, () => 1000);
    await expect(fixture.call()).rejects.toMatchObject({
      code: "reauthentication_required",
    });
    expect(request).toHaveBeenCalledTimes(3);
    expect(request.mock.calls[2]?.[0].bearer).toBe(approved.access_token);
    expect(
      fixture.store.authorization(fixture.authorization.id)?.reauthRequired,
    ).toBe(true);
  });

  it.each([400, 401, 503])(
    "keeps the refresh grant after an unclassified token endpoint HTTP %i",
    async (status) => {
      const request = vi
        .fn<HttpsJsonClient>()
        .mockRejectedValueOnce(new HttpsResponseError(401))
        .mockRejectedValueOnce(new HttpsResponseError(status))
        .mockRejectedValueOnce(new HttpsResponseError(401))
        .mockResolvedValueOnce(approved)
        .mockResolvedValueOnce({ accepted: true });
      using fixture = dispatchFixture(request, () => originalExpiry - 1);
      await expect(fixture.call()).rejects.toMatchObject({
        code: "connection_offline",
      });
      expect(request).toHaveBeenCalledTimes(2);
      expect(fixture.credentials()).toMatchObject({
        generation: 1,
        refreshToken: "test-refresh",
      });
      expect(
        fixture.store.authorization(fixture.authorization.id)?.reauthRequired,
      ).toBe(false);
      await expect(fixture.call()).resolves.toEqual({ accepted: true });
      expect(fixture.credentials().generation).toBe(2);
    },
  );

  it("applies narrowed permissions before retrying a read and only forwards the remaining scopes", async () => {
    const request = vi
      .fn<HttpsJsonClient>()
      .mockRejectedValueOnce(new HttpsResponseError(401))
      .mockResolvedValueOnce({ ...approved, scope: "mcp:render" })
      .mockResolvedValueOnce({ accepted: true });
    using fixture = dispatchFixture(request, () => 1000);
    await expect(fixture.call()).rejects.toMatchObject({
      code: "insufficient_scope",
    });
    expect(request).toHaveBeenCalledTimes(2);
    expect(fixture.credentials()).toMatchObject({
      generation: 2,
      scopes: ["mcp:render"],
    });
    expect(
      fixture.store.authorization(fixture.authorization.id)?.reauthRequired,
    ).toBe(false);

    await expect(fixture.call("create_project")).resolves.toEqual({
      accepted: true,
    });
    expect(request.mock.calls[2]?.[0].bearer).toBe(approved.access_token);
    expect(
      JSON.parse(request.mock.calls[2]?.[0].body?.text ?? "{}"),
    ).toMatchObject({
      scopes: ["mcp:render"],
    });
  });

  it("returns 404 for GET and HEAD on an issued link after renewal removes read access", async () => {
    const request = vi
      .fn<HttpsJsonClient>()
      .mockRejectedValueOnce(new HttpsResponseError(401))
      .mockResolvedValueOnce({ ...approved, scope: "mcp:render" });
    using fixture = dispatchFixture(request, () => 1000);
    const url = fixture.issueDownload();
    for (const method of ["GET", "HEAD"]) {
      const response = await fixture.downloads.handle(
        new Request(url, { method }),
      );
      expect(response?.status).toBe(404);
    }
    expect(request.mock.calls.map(([input]) => input.url.pathname)).toEqual([
      rendererRelayDownloadPath,
      "/oauth/token",
    ]);
    expect(fixture.credentials()).toMatchObject({
      generation: 2,
      scopes: ["mcp:render"],
    });
    expect(
      fixture.store.authorization(fixture.authorization.id)?.reauthRequired,
    ).toBe(false);
  });

  it.each([true, false])(
    "keeps an issued link usable after a temporary token-endpoint 401 (local expiry: %s)",
    async (expired) => {
      let now = originalExpiry - 1;
      let refreshUnavailable = true;
      const request = vi.fn<HttpsJsonClient>(({ url, bearer, body }) => {
        if (url.href === connection.tokenEndpoint) {
          expect(new URLSearchParams(body?.text).get("refresh_token")).toBe(
            "test-refresh",
          );
          return refreshUnavailable
            ? Promise.reject(new HttpsResponseError(401))
            : Promise.resolve({
                ...approved,
                refresh_token: "rotated-refresh",
              });
        }
        expect(url.pathname).toBe(rendererRelayDownloadPath);
        if (bearer === "stale-token")
          return Promise.reject(new HttpsResponseError(401));
        expect(bearer).toBe(approved.access_token);
        const { offset, limit } = rendererRelayDownloadRequestSchema.parse(
          JSON.parse(body?.text ?? "{}"),
        );
        return Promise.resolve({
          sha256: downloadTarget.sha256,
          mimeType: "application/pdf",
          size: pdf.length,
          offset,
          data: pdf.subarray(offset, offset + limit).toString("base64"),
        });
      });
      using fixture = dispatchFixture(request, () => now);
      const url = fixture.issueDownload();
      if (expired) now = originalExpiry;

      const unavailable = await fixture.downloads.handle(new Request(url));
      expect(unavailable?.status).toBe(503);
      expect(request.mock.calls.map(([input]) => input.url.pathname)).toEqual(
        expired
          ? ["/oauth/token"]
          : [rendererRelayDownloadPath, "/oauth/token"],
      );
      expect(fixture.credentials()).toMatchObject({
        generation: 1,
        refreshToken: "test-refresh",
      });
      expect(
        fixture.store.authorization(fixture.authorization.id)?.reauthRequired,
      ).toBe(false);

      refreshUnavailable = false;
      const recovered = await fixture.downloads.handle(new Request(url));
      expect(recovered?.status).toBe(200);
      expect(await recovered?.text()).toBe(pdf.toString("utf8"));
      expect(fixture.credentials()).toMatchObject({
        generation: 2,
        refreshToken: "rotated-refresh",
      });
    },
  );

  it.each([
    [403, "insufficient_scope"],
    [404, "renderer_upgrade_required"],
  ])(
    "keeps the operation error after refreshing and retrying a read (HTTP %i)",
    async (status, code) => {
      const request = vi
        .fn<HttpsJsonClient>()
        .mockRejectedValueOnce(new HttpsResponseError(401))
        .mockResolvedValueOnce(approved)
        .mockRejectedValueOnce(new HttpsResponseError(status));
      using fixture = dispatchFixture(request, () => 1000);
      await expect(fixture.call()).rejects.toMatchObject({ code });
      expect(request).toHaveBeenCalledTimes(3);
      expect(
        fixture.store.authorization(fixture.authorization.id)?.reauthRequired,
      ).toBe(false);
    },
  );

  it("registers the gateway callback and exchanges a bound code for scoped credentials", async () => {
    let now = 0;
    const request = vi
      .fn<HttpsJsonClient>()
      .mockResolvedValueOnce({
        client_id: clientId,
        redirect_uris: [redirect],
        token_endpoint_auth_method: "none",
      })
      .mockImplementationOnce(() => {
        now = 30_000;
        return Promise.resolve(approved);
      });
    const oauth = new RendererHttpsOAuth(connection, 8192, request, () => now);
    expect(await oauth.registerClient(redirect, signal)).toBe(clientId);
    const attempt = oauth.authorize(clientId, redirect, [
      "mcp:read",
      "mcp:render",
    ]);
    const authorization = new URL(attempt.authorizationUrl);
    expect(authorization.origin + authorization.pathname).toBe(
      connection.authorizationEndpoint,
    );
    expect(authorization.searchParams.get("code_challenge")).toBe(
      createHash("sha256").update(attempt.verifier).digest("base64url"),
    );
    expect(authorization.searchParams.get("scope")).toBe("mcp:read mcp:render");
    expect(attempt.verifier).not.toBe(attempt.state);
    const callback = new URL(redirect);
    callback.search = new URLSearchParams({
      state: attempt.state,
      iss: origin,
      code: "test-code",
    }).toString();
    const result = await oauth.exchange(attempt, callback, signal);
    expect(result).toEqual({
      clientId,
      accessToken: "test-access",
      refreshToken: "test-refresh",
      expiresAt: 600_000,
      scopes: ["mcp:read"],
    });
    const tokenRequest = request.mock.calls[1]?.[0];
    expect(tokenRequest).toMatchObject({
      trustedOrigin: origin,
      url: new URL(connection.tokenEndpoint),
    });
    expect(tokenRequest?.bearer).toBeUndefined();
    expect(
      Object.fromEntries(new URLSearchParams(tokenRequest?.body?.text)),
    ).toEqual({
      grant_type: "authorization_code",
      redirect_uri: redirect,
      code_verifier: attempt.verifier,
      code: "test-code",
      client_id: clientId,
      resource: connection.resource,
    });
  });

  it.each(["state", "iss", "callback"])(
    "rejects a mismatched %s before calling the token endpoint",
    async (field) => {
      const request = vi.fn<HttpsJsonClient>();
      const oauth = new RendererHttpsOAuth(connection, 8192, request);
      const attempt = oauth.authorize(clientId, redirect, ["mcp:read"]);
      const callback = new URL(
        field === "callback" ? `${redirect}/other` : redirect,
      );
      callback.search = new URLSearchParams({
        state: attempt.state,
        iss: origin,
        code: "test-code",
      }).toString();
      if (field !== "callback") callback.searchParams.set(field, "different");
      await expect(oauth.exchange(attempt, callback, signal)).rejects.toThrow();
      expect(request).not.toHaveBeenCalled();
    },
  );

  it.each(["mcp:delete", "mcp:fonts:prepare"])(
    "does not let the downstream OAuth response add %s",
    async (extra) => {
      const request = vi
        .fn<HttpsJsonClient>()
        .mockResolvedValue({ ...approved, scope: "mcp:read " + extra });
      const oauth = new RendererHttpsOAuth(connection, 8192, request);
      await expect(
        oauth.refresh(
          {
            clientId,
            accessToken: "test-access",
            refreshToken: "test-refresh",
            expiresAt: 0,
            scopes: ["mcp:read"],
          },
          signal,
        ),
      ).rejects.toThrow("invalid permissions");
    },
  );

  it.each([null, 42, {}, " \u200b "])(
    "ignores an unusable optional profile name %j",
    async (displayName) => {
      const request = vi
        .fn<HttpsJsonClient>()
        .mockImplementation(({ body }) => {
          const rpc = JSON.parse(body?.text ?? "{}") as { id: string };
          return Promise.resolve({
            jsonrpc: "2.0",
            id: rpc.id,
            result: {
              structuredContent: {
                id: "user-local",
                displayName,
                email: "private@example.com",
              },
            },
          });
        });
      const oauth = new RendererHttpsOAuth(connection, 8192, request);
      expect(
        await oauth.getProfile("test-access", "2025-11-25", signal),
      ).toEqual({ id: "user-local" });
    },
  );

  it("uses the renderer access token for get_profile and validates the matching reply", async () => {
    const request = vi.fn<HttpsJsonClient>().mockImplementation(({ body }) => {
      const rpc = JSON.parse(body?.text ?? "{}") as { id: string };
      return Promise.resolve({
        jsonrpc: "2.0",
        id: rpc.id,
        result: { structuredContent: { id: "user-local" } },
      });
    });
    const oauth = new RendererHttpsOAuth(connection, 8192, request);
    expect(await oauth.getProfile("test-access", "2025-11-25", signal)).toEqual(
      { id: "user-local" },
    );
    expect(request.mock.calls[0]?.[0]).toMatchObject({
      bearer: "test-access",
      trustedOrigin: origin,
      url: new URL(connection.resource),
    });
    request.mockResolvedValueOnce({
      jsonrpc: "2.0",
      id: "other",
      result: { structuredContent: { id: "user-other" } },
    });
    await expect(
      oauth.getProfile("test-access", "2025-11-25", signal),
    ).rejects.toThrow("verified profile");
  });
});
