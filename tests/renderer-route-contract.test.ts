import { tmpdir } from "node:os";
import {
  gatewayForwardingHeader,
  movedGatewayOperations,
  movedGatewayRoutes,
  standaloneGatewayHeader,
  standaloneProbeAuthorization,
} from "@latex-renderer/shared";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { fontUploadTimeoutMs } from "../packages/contracts/src/font-upload.js";
import { createInternalApp } from "../apps/internal-api/src/app.js";
import { normalDatabase } from "./helpers/normal-database.js";
import { createRendererApp } from "../apps/renderer-api/src/app.js";
import {
  createGatewayForwardingLimit,
  forwardingClientAddress,
  readLoopbackProxyTrust,
} from "../apps/renderer-api/src/gateway-forwarding-limit.js";
import {
  gatewayRoute,
  gatewayRoutes,
  proxyGatewayJson,
} from "../packages/gateway-core/src/index.js";
import {
  normalizedRoute,
  openApiOperations,
  openApiPathItems,
  registeredOperations,
  routeMapOperations,
  routeMapRows,
} from "./helpers/http-route-contract.js";

describe("renderer route contract", () => {
  it("links the canonical contracts and browser inventory in the route map", () => {
    expect(
      routeMapRows()
        .filter(([surface]) => surface?.startsWith("`"))
        .map(([surface, contract]) => [surface, contract]),
    ).toEqual([
      [
        "`/api/v1` control plane",
        "[Gateway OpenAPI](../openapi/gateway.openapi.yaml)",
      ],
      [
        "`/api/v1` transfers",
        "[Renderer OpenAPI](../openapi/renderer.openapi.yaml)",
      ],
      ["`/admin/api/v1`", "[Admin OpenAPI](../openapi/admin.openapi.yaml)"],
      ["`/app/api/v1`", "[App API route inventory](app-api-routes.md)"],
    ]);
  });

  it("matches the documented public Renderer routes in both directions", () => {
    const actual = registeredOperations(
      createRendererApp({ database: normalDatabase() } as never),
    );
    const canonical = actual.filter((operation) =>
      operation.includes(" /api/v1/"),
    );
    const aliases = actual.filter((operation) => operation.includes(" /v1/"));
    const expected = openApiOperations("openapi/renderer.openapi.yaml")
      .map(({ method, path }) => `${method} ${normalizedRoute(path)}`)
      .sort();
    expect(canonical.map(normalizedRoute).sort()).toEqual(expected);
    expect(aliases).toEqual(
      canonical.map((route) => route.replace(" /api/v1/", " /v1/")),
    );
    expect(
      actual.filter(
        (route) => !canonical.includes(route) && !aliases.includes(route),
      ),
    ).toEqual(routeMapOperations("Renderer"));
  });

  it("limits the shared forwarding burst per trusted client and keeps its response shape", async () => {
    const upstream = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response(null, {
          status: 204,
          headers: { [standaloneGatewayHeader]: "1" },
        }),
      ),
    );
    vi.stubGlobal("fetch", upstream);
    vi.spyOn(performance, "now").mockReturnValue(0);
    onTestFinished(() => {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });
    const app = createRendererApp(
      { database: normalDatabase() } as never,
      true,
      true,
    );
    const request = (path: string, address: string) =>
      app.request(
        path,
        {
          method: "HEAD",
          headers: { "X-Latex-Renderer-Client-IP": address },
        },
        { incoming: { socket: { remoteAddress: "127.0.0.1" } } },
      );
    const paths = [
      "/api/v1/environment",
      "/api/v1/environment/profiles",
      "/api/v1/pdf-inspections/compare",
    ] as const;
    for (let round = 0; round < 7; round++) {
      for (const path of paths) {
        const response = await request(path, "192.0.2.15");
        expect(response.status).toBe(204);
        expect(response.headers.get(gatewayForwardingHeader)).toBe("1");
        expect(response.headers.has(standaloneGatewayHeader)).toBe(false);
      }
    }
    const blocked = await app.request(
      "/api/v1/sources/downloads/source_test/archive",
      {
        headers: { "X-Latex-Renderer-Client-IP": "::ffff:192.0.2.15" },
      },
      { incoming: { socket: { remoteAddress: "::1" } } },
    );
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).toBe("1");
    expect(blocked.headers.get(gatewayForwardingHeader)).toBe("1");
    await expect(blocked.json()).resolves.toEqual({
      error: {
        code: "RATE_LIMITED",
        message: "Too many requests",
        requestId: blocked.headers.get("X-Request-Id"),
      },
    });
    expect(upstream).toHaveBeenCalledTimes(21);
    for (const path of ["/api/v1/fonts", "/api/v1/fonts/import"]) {
      const limited = await request(path, "192.0.2.15");
      expect(limited.status).toBe(429);
      expect(limited.headers.get("Retry-After")).toBe("1");
      expect(limited.headers.get(gatewayForwardingHeader)).toBe("1");
      expect((await request(path, "192.0.2.16")).status).toBe(204);
    }
    expect((await request(paths[0], "192.0.2.16")).status).toBe(204);
    expect(
      (await app.request("/health")).headers.has(gatewayForwardingHeader),
    ).toBe(false);
  });

  it("refills a request every half second without delaying or penalizing rejected requests", () => {
    let now = 0;
    const wait = createGatewayForwardingLimit(() => now);
    for (let count = 0; count < 21; count++) expect(wait("client")).toBe(0);
    expect(wait("client")).toBe(500);
    now = 499;
    expect(wait("client")).toBe(1);
    now = 500;
    expect(wait("client")).toBe(0);
    expect(wait("client")).toBe(500);
    now = 11_000;
    for (let count = 0; count < 21; count++) expect(wait("client")).toBe(0);
    expect(wait("client")).toBe(500);
  });

  it("returns the wait until a client entry expires when the table is full", () => {
    let now = 0;
    const wait = createGatewayForwardingLimit(() => now);
    expect(wait("oldest")).toBe(0);
    now = 250;
    for (let count = 1; count < 65_536; count++) {
      if (wait(String(count)) !== 0)
        throw new Error("Client table filled early");
    }
    expect(wait("new")).toBe(10_250);
    expect(wait("1")).toBe(0);
    now = 10_499;
    expect(wait("new")).toBe(1);
    now = 10_500;
    expect(wait("new")).toBe(0);
    expect(wait("another")).toBe(250);
  });

  it("shares the socket peer budget across untrusted forwarded addresses", async () => {
    vi.stubGlobal("fetch", (request: Request) =>
      Promise.resolve(
        new Response(null, {
          status:
            request.headers.get("Authorization") ===
            standaloneProbeAuthorization
              ? 401
              : 204,
        }),
      ),
    );
    vi.spyOn(performance, "now").mockReturnValue(0);
    onTestFinished(() => {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });
    const app = createRendererApp(
      { database: normalDatabase() } as never,
      true,
    );
    const request = (
      remoteAddress: string,
      forwarded: string,
      authorization = "Bearer fixture",
    ) =>
      app.request(
        "/api/v1/environment",
        {
          headers: {
            "X-Latex-Renderer-Client-IP": forwarded,
            Authorization: authorization,
          },
        },
        { incoming: { socket: { remoteAddress } } },
      );
    for (let count = 1; count <= 21; count++)
      expect(
        (await request("127.0.0.1", "192.0.2.1", standaloneProbeAuthorization))
          .status,
      ).toBe(401);
    expect(
      (await request("127.0.0.1", "192.0.2.2", standaloneProbeAuthorization))
        .status,
    ).toBe(429);
    for (let count = 1; count <= 21; count++)
      expect((await request("127.0.0.1", `192.0.2.${count}`)).status).toBe(204);
    const blocked = await request("127.0.0.1", "192.0.2.22");
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).toBe("1");
    expect((await request("127.0.0.2", "192.0.2.22")).status).toBe(204);
  });

  it.each([
    [undefined, false, 0],
    ["false", false, 0],
    ["true", true, 0],
    ["", false, 1],
    ["TRUE", false, 1],
    [" true ", false, 1],
    ['"true"', false, 1],
    ["tr\\ue", false, 1],
  ] as const)(
    "loads loopback proxy trust from %j",
    (value, trusted, warnings) => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      onTestFinished(() => {
        warn.mockRestore();
      });
      expect(readLoopbackProxyTrust(value)).toBe(trusted);
      expect(warn).toHaveBeenCalledTimes(warnings);
      if (warnings)
        expect(warn).toHaveBeenCalledWith(
          "STANDALONE_TRUST_LOOPBACK_PROXY must be true or false. Loopback proxy trust is disabled.",
        );
    },
  );

  it.each([
    ["192.0.2.10", "198.51.100.10", "192.0.2.10"],
    ["127.0.0.1", "198.51.100.10, 198.51.100.11", "127.0.0.1"],
    ["::ffff:127.0.0.1", "2001:0DB8:0:0::1", "[2001:db8::1]"],
    ["127.0.0.1", undefined, "127.0.0.1"],
    [undefined, "198.51.100.10", "unavailable"],
  ])(
    "keys requests from peer %s with client header %s as %s",
    (peer, forwarded, address) => {
      expect(forwardingClientAddress(peer, forwarded, true)).toBe(address);
    },
  );

  it("probes every Gateway operation covered by the forwarding shim", () => {
    const expected = gatewayRoutes
      .filter(({ path }) =>
        movedGatewayRoutes.some((route) =>
          route.endsWith("*")
            ? path.startsWith(route.slice(0, -1))
            : path === route,
        ),
      )
      .flatMap(({ path, methods }) =>
        methods.map((method) => `${method} ${path}`),
      )
      .sort();
    expect(
      movedGatewayOperations
        .map(
          ([method, path]) =>
            `${method} ${path.split("?", 1)[0]?.replace(/(source|font)_[a-f0-9]{32}/, "{$1Id}") ?? ""}`,
        )
        .sort(),
    ).toEqual(expected);
  });

  it("forwards all font methods only in Standalone and preserves Gateway errors", async () => {
    const forward = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        Response.json(
          { error: { code: "UNAUTHORIZED" } },
          {
            status: 401,
            headers: { [standaloneGatewayHeader]: "direct" },
          },
        ),
      ),
    );
    vi.stubGlobal("fetch", forward);
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const deps = { database: normalDatabase() } as never;
    const standalone = createRendererApp(deps, true);
    const cloudflare = createRendererApp(deps);
    for (const { path, methods } of gatewayRoutes.filter(({ path }) =>
      path.startsWith("/api/v1/fonts"),
    )) {
      for (const method of methods) {
        const url =
          gatewayPathFixture(path) +
          (method === "GET" && path === "/api/v1/fonts"
            ? "?cursor=a%2Fb&pageSize=2"
            : "");
        const response = await standalone.request(url, { method });
        expect(response.status).toBe(401);
        expect(await response.json()).toEqual({
          error: { code: "UNAUTHORIZED" },
        });
        expect(response.headers.get(gatewayForwardingHeader)).toBe("1");
        expect(response.headers.has(standaloneGatewayHeader)).toBe(false);
        expect(forward.mock.lastCall?.[0]).toMatchObject({
          url: `http://127.0.0.1:3105${url}`,
          method,
          redirect: "manual",
        });
        expect((await cloudflare.request(url, { method })).status).toBe(404);
      }
    }
    forward.mockClear();
    expect((await standalone.request("/api/v1/fonts-other")).status).toBe(404);
    const loop = await standalone.request("/api/v1/fonts", {
      headers: { [gatewayForwardingHeader]: "1" },
    });
    expect(loop.status).toBe(502);
    expect(loop.headers.get(gatewayForwardingHeader)).toBe("1");
    expect(forward).not.toHaveBeenCalled();
  });

  it("forwards Gateway routes that v1.7.2 sent to the Renderer only in Standalone", async () => {
    const forward = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        Response.json({ error: { code: "UNAUTHORIZED" } }, { status: 401 }),
      ),
    );
    vi.stubGlobal("fetch", forward);
    try {
      const standalone = createRendererApp(
        { database: normalDatabase() } as never,
        true,
      );
      const cloudflare = createRendererApp({
        database: normalDatabase(),
      } as never);
      const routes = gatewayRoutes.filter(({ path }) =>
        /^\/api\/v1\/(?:environment(?:\/|$)|pdf-inspections\/compare$|sources\/downloads\/)/.test(
          path,
        ),
      );
      for (const { path, methods } of routes) {
        const url = path.replace("{sourceId}", `source_${"a".repeat(32)}`);
        for (const method of methods) {
          expect((await standalone.request(url, { method })).status).toBe(401);
          const [upstream] = forward.mock.lastCall ?? [];
          expect(upstream).toMatchObject({
            url: `http://127.0.0.1:3105${url}`,
            method,
            redirect: "manual",
          });
          expect((await cloudflare.request(url, { method })).status).toBe(404);
        }
      }

      const file = `/api/v1/sources/downloads/source_${"a".repeat(32)}/file?path=chapters%2Fmain.tex`;
      const bytes = Uint8Array.of(0, 1, 255);
      forward.mockResolvedValueOnce(
        new Response(bytes, {
          headers: {
            "Content-Type": "application/octet-stream",
            "X-Accel-Buffering": "no",
          },
        }),
      );
      const download = await standalone.request(file, {
        headers: {
          Authorization: "Bearer fixture-key",
          Cookie: "unused=session",
        },
      });
      const [fileRequest] = forward.mock.lastCall ?? [];
      expect(fileRequest).toBeInstanceOf(Request);
      expect((fileRequest as Request).url).toBe(`http://127.0.0.1:3105${file}`);
      expect((fileRequest as Request).headers.get("Authorization")).toBe(
        "Bearer fixture-key",
      );
      expect((fileRequest as Request).headers.has("Cookie")).toBe(false);
      expect(download.headers.get("X-Accel-Buffering")).toBe("no");
      expect(new Uint8Array(await download.arrayBuffer())).toEqual(bytes);

      const body = JSON.stringify({ packages: ["amsmath"] });
      await standalone.request("/api/v1/environment/packages/check", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": String(body.length),
        },
        body,
      });
      const [check] = forward.mock.lastCall ?? [];
      expect((check as Request).headers.get("Content-Length")).toBe(
        String(body.length),
      );
      expect(await (check as Request).text()).toBe(body);

      // The body is buffered before forwarding, within the Gateway JSON limit.
      forward.mockClear();
      const oversized = "x".repeat(64 * 1024 + 1);
      const tooLarge = await standalone.request(
        "/api/v1/environment/requirements/check",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: oversized,
        },
      );
      expect(tooLarge.status).toBe(413);
      expect(await tooLarge.json()).toMatchObject({
        error: { code: "REQUEST_TOO_LARGE" },
      });
      expect(forward).not.toHaveBeenCalled();

      forward.mockClear();
      expect((await standalone.request("/health")).status).toBe(200);
      expect(
        (await standalone.request("/api/v1/environment-other")).status,
      ).toBe(404);
      expect(forward).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([
    ["ECONNREFUSED", 502, "GATEWAY_ERROR"],
    ["UND_ERR_CONNECT_TIMEOUT", 504, "GATEWAY_TIMEOUT"],
    ["UND_ERR_HEADERS_TIMEOUT", 504, "GATEWAY_TIMEOUT"],
    ["ETIMEDOUT", 504, "GATEWAY_TIMEOUT"],
  ])(
    "maps Gateway transport failure %s to %i",
    async (code, status, errorCode) => {
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>().mockRejectedValue(
          new TypeError("fetch failed", {
            cause: Object.assign(new Error(), { code }),
          }),
        ),
      );
      onTestFinished(() => {
        vi.unstubAllGlobals();
      });
      const app = createRendererApp(
        { database: normalDatabase() } as never,
        true,
      );
      const response = await app.request("/api/v1/environment");
      expect(response.status).toBe(status);
      expect(await response.json()).toMatchObject({
        error: { code: errorCode },
      });
    },
  );

  it.each([
    ["GET", "/api/v1/environment"],
    ["POST", "/api/v1/pdf-inspections/compare"],
    ["POST", "/api/v1/fonts/preparation"],
  ])(
    "propagates a Renderer client abort to Internal API for %s %s",
    async (method, path) => {
      const auth = `Bearer lrk_${"a".repeat(32)}_${"a".repeat(43)}`;
      const client = new AbortController();
      let upstreamSignal: AbortSignal | null | undefined;
      vi.stubGlobal(
        "fetch",
        vi.fn((request: Request, init: RequestInit) => {
          const route = gatewayRoute(path, method);
          if (!route || typeof route === "string")
            throw new Error("Missing Gateway route");
          return proxyGatewayJson({
            request: new Request(request, init),
            requestId: "renderer-cancel",
            ...route,
            fetchUpstream: (_url, upstream) => {
              if (upstream.method === "HEAD")
                return Promise.resolve(
                  new Response(null, {
                    headers: {
                      "X-Renderer-Access": "open",
                      "X-Renderer-Generation": "initial",
                    },
                  }),
                );
              upstreamSignal = upstream.signal;
              return new Promise((_resolve, reject) => {
                upstream.signal?.addEventListener(
                  "abort",
                  () =>
                    reject(
                      new Error("Internal API fetch aborted", {
                        cause: upstream.signal?.reason,
                      }),
                    ),
                  { once: true },
                );
              });
            },
          });
        }),
      );
      onTestFinished(() => {
        vi.unstubAllGlobals();
      });
      const response = createRendererApp(
        { database: normalDatabase() } as never,
        true,
      ).request(path, {
        method,
        signal: client.signal,
        headers: {
          Authorization: auth,
          ...(method === "POST"
            ? { "Content-Type": "application/json", "Content-Length": "2" }
            : {}),
        },
        ...(method === "POST" ? { body: "{}" } : {}),
      });
      await expect.poll(() => Boolean(upstreamSignal)).toBe(true);
      client.abort();
      expect(upstreamSignal?.aborted).toBe(true);
      await response;
    },
  );

  it.each(["headers", "body"])(
    "returns Gateway 504 when the Internal API stalls at %s",
    async (stage) => {
      const deadline = new AbortController();
      const timeout = vi
        .spyOn(AbortSignal, "timeout")
        .mockReturnValue(deadline.signal);
      onTestFinished(() => {
        timeout.mockRestore();
      });
      const authorization = `Bearer lrk_${"a".repeat(32)}_${"a".repeat(43)}`;
      let started = false;
      const pending = proxyGatewayJson({
        request: new Request("http://gateway.local/api/v1/environment", {
          headers: { authorization },
        }),
        upstreamPath: "/internal/v1/environment",
        requestId: "private-timeout",
        bodyRequired: false,
        fetchUpstream: (_url, init) => {
          started = true;
          if (stage === "headers")
            return new Promise((_resolve, reject) => {
              init.signal?.addEventListener(
                "abort",
                () =>
                  reject(
                    new Error("Internal API fetch aborted", {
                      cause: init.signal?.reason,
                    }),
                  ),
                { once: true },
              );
            });
          return Promise.resolve(
            new Response(
              new ReadableStream({
                start(controller) {
                  init.signal?.addEventListener(
                    "abort",
                    () => controller.error(init.signal?.reason),
                    { once: true },
                  );
                },
              }),
              { headers: { "Content-Type": "application/json" } },
            ),
          );
        },
      });
      await expect.poll(() => started).toBe(true);
      deadline.abort(
        new DOMException("Private fetch timed out", "TimeoutError"),
      );
      const response = await pending;
      expect(response.status).toBe(504);
      expect(await response.json()).toMatchObject({
        error: { code: "GATEWAY_TIMEOUT" },
      });
      expect(timeout).toHaveBeenCalledWith(10_000);
    },
  );

  it("bounds stalled Gateway headers and forwards client cancellation while waiting", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>((_request, init) => {
        const signal = init?.signal;
        if (!signal) throw new Error("Missing upstream signal");
        return new Promise((_resolve, reject) => {
          signal.addEventListener(
            "abort",
            () => reject(new Error("Request aborted")),
            {
              once: true,
            },
          );
        });
      }),
    );
    onTestFinished(() => {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    });
    const app = createRendererApp(
      { database: normalDatabase() } as never,
      true,
    );
    const pending = app.request("/api/v1/environment");
    await vi.advanceTimersByTimeAsync(30_000);
    const timeout = await pending;
    expect(timeout.status).toBe(504);
    expect(await timeout.json()).toMatchObject({
      error: { code: "GATEWAY_TIMEOUT" },
    });
    expect(vi.getTimerCount()).toBe(0);

    const preparation = app.request("/api/v1/fonts/preparation", {
      method: "POST",
      body: JSON.stringify({ action: "available" }),
    });
    await vi.advanceTimersByTimeAsync(30_000 + fontUploadTimeoutMs - 1);
    // Both the header deadline and the request watcher must still be active.
    expect(vi.getTimerCount()).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    const preparationTimeout = await preparation;
    expect(preparationTimeout.status).toBe(504);
    // The watcher owns the response until its body is read or cancelled.
    expect(await preparationTimeout.json()).toMatchObject({
      error: { code: "GATEWAY_TIMEOUT" },
    });
    expect(vi.getTimerCount()).toBe(0);

    const client = new AbortController();
    const canceled = app.request("/api/v1/environment", {
      signal: client.signal,
    });
    await vi.advanceTimersByTimeAsync(0);
    client.abort();
    const response = await canceled;
    expect(response.status).toBe(500);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("clears the Gateway header deadline for streamed downloads and retains client cancellation", async () => {
    vi.useFakeTimers();
    const { readable, writable } = new TransformStream<Uint8Array>();
    const forward = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(readable));
    vi.stubGlobal("fetch", forward);
    onTestFinished(() => {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    });
    const client = new AbortController();
    const app = createRendererApp(
      { database: normalDatabase() } as never,
      true,
    );
    const response = await app.request(
      `/api/v1/sources/downloads/source_${"a".repeat(32)}/archive`,
      { signal: client.signal },
    );
    const signal = forward.mock.lastCall?.[1]?.signal;
    expect(signal).toBeInstanceOf(AbortSignal);
    // Only the active stream maintenance watcher remains.
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(signal?.aborted).toBe(false);
    const writer = writable.getWriter();
    const read = response.arrayBuffer();
    const bytes = Uint8Array.of(0, 1, 255);
    await writer.write(bytes);
    await writer.close();
    expect(new Uint8Array(await read)).toEqual(bytes);
    client.abort();
    expect(signal?.aborted).toBe(true);
  });

  it("maps Gateway OpenAPI operations to the mounted Internal API in both directions", () => {
    const upstreamOperations = openApiOperations(gatewayOpenApi, true).flatMap(
      ({ method, path }) => {
        const route = gatewayRoute(gatewayPathFixture(path), method);
        if (route === "health") return [];
        if (typeof route !== "object")
          throw new Error(`Missing Gateway target for ${method} ${path}`);
        let upstream = route.upstreamPath;
        for (const id of Object.values(gatewayIds))
          upstream = upstream.replaceAll(id, "{}");
        return `${method} ${upstream}`;
      },
    );
    expect(
      registeredOperations(createInternalApp({} as never))
        .map(normalizedRoute)
        .sort(),
    ).toEqual(
      [...upstreamOperations, ...routeMapOperations("Internal")].sort(),
    );
  });

  it("matches the documented canonical Gateway operations in both directions", () => {
    const documented = openApiOperations(gatewayOpenApi, true);
    expect(
      gatewayRoutes
        .flatMap(({ methods, path }) =>
          methods.map((method) => `${method} ${path}`),
        )
        .sort(),
    ).toEqual(documented.map(({ method, path }) => `${method} ${path}`).sort());

    for (const { method, path } of documented) {
      const route = gatewayRoute(gatewayPathFixture(path), method);
      expect(route, `${method} ${path}`).not.toBeUndefined();
      expect(route, `${method} ${path}`).not.toBe("method-not-allowed");
      expect(route, `${method} ${path}`).not.toBe("invalid-job");
    }
  });

  it("documents all Gateway compatibility aliases and dispatches them like their canonical paths", () => {
    // Path Item references inherit the methods and contracts of their targets.
    const documented = openApiPathItems(gatewayOpenApi).flatMap(
      ([alias, item]) => {
        if (typeof item.$ref !== "string") return [];
        expect(item.$ref, alias).toMatch(/^#\/paths\//);
        expect(
          Object.keys(item).filter(
            (key) =>
              !["$ref", "summary", "description"].includes(key) &&
              !key.startsWith("x-"),
          ),
          alias,
        ).toEqual([]);
        return [
          [
            alias,
            decodeURIComponent(item.$ref.slice("#/paths/".length))
              .replaceAll("~1", "/")
              .replaceAll("~0", "~"),
          ],
        ];
      },
    );
    const aliases = gatewayRoutes.flatMap(({ path, aliases = [] }) =>
      aliases.map((alias) => [alias, path]),
    );
    expect(aliases.sort()).toEqual(documented.sort());

    for (const { path, methods, aliases = [] } of gatewayRoutes) {
      for (const alias of aliases) {
        for (const method of methods) {
          expect(
            gatewayRoute(gatewayPathFixture(alias), method),
            `${method} ${alias}`,
          ).toEqual(gatewayRoute(gatewayPathFixture(path), method));
        }
        expect(gatewayRoute(gatewayPathFixture(alias), "PUT")).toBe(
          "method-not-allowed",
        );
      }
    }
  });

  it("preserves Gateway rejection behavior at the route boundary", () => {
    expect(
      gatewayRoute(
        gatewayPathFixture(
          "/api/v1/projects/{projectId}/revisions/{revisionId}",
        ),
        "GET",
      ),
    ).toBe("method-not-allowed");
    expect(gatewayRoute("/v1/jobs/invalid/ticket", "POST")).toBe("invalid-job");
    expect(gatewayRoute("/v1/jobs/invalid", "POST")).toBeUndefined();
    expect(gatewayRoute("/internal/v1/source-tickets", "POST")).toBeUndefined();
  });
  it("supports canonical and legacy prefixes", async () => {
    const app = createRendererApp({
      database: normalDatabase(),
      tickets: {} as never,
      storageRoot: tmpdir(),
      maxUploadBytes: 1,
      minFreeStorageBytes: 1,
      artifactRetentionHours: 24,
    });
    for (const path of ["/api/v1/jobs/not-a-job", "/v1/jobs/not-a-job"]) {
      const response = await app.request(path);
      expect(response.status).toBe(400);
    }
  });
  it("does not expose client distribution from renderer API", async () => {
    const app = createRendererApp({
      database: normalDatabase(),
      tickets: {} as never,
      storageRoot: tmpdir(),
      maxUploadBytes: 1,
      minFreeStorageBytes: 1,
      artifactRetentionHours: 24,
    });
    expect((await app.request("/client/")).status).toBe(404);
  });
});

const gatewayOpenApi = "openapi/gateway.openapi.yaml";
const gatewayIds: Record<string, string> = {
  fontId: `font_${"e".repeat(32)}`,
  sourceId: `source_${"d".repeat(32)}`,
  projectId: `project_${"a".repeat(32)}`,
  revisionId: `revision_${"b".repeat(32)}`,
  jobId: `job_${"c".repeat(32)}`,
};

function gatewayPathFixture(path: string): string {
  return path.replace(
    /\{([^}]+)\}/g,
    (_, name: string) => gatewayIds[name] ?? "fixture",
  );
}
