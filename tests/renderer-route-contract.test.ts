import { tmpdir } from "node:os";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createInternalApp } from "../apps/internal-api/src/app.js";
import { createRendererApp } from "../apps/renderer-api/src/app.js";
import {
  gatewayRoute,
  gatewayRoutes,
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
    const actual = registeredOperations(createRendererApp({} as never));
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

  it("forwards Gateway routes that v1.7.2 sent to the Renderer only in Standalone", async () => {
    const forward = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        Response.json({ error: { code: "UNAUTHORIZED" } }, { status: 401 }),
      ),
    );
    vi.stubGlobal("fetch", forward);
    try {
      const standalone = createRendererApp({} as never, true);
      const cloudflare = createRendererApp({} as never);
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
        vi
          .fn<typeof fetch>()
          .mockRejectedValue(
            new TypeError("fetch failed", {
              cause: Object.assign(new Error(), { code }),
            }),
          ),
      );
      onTestFinished(() => {
        vi.unstubAllGlobals();
      });
      const app = createRendererApp({} as never, true);
      const response = await app.request("/api/v1/environment");
      expect(response.status).toBe(status);
      expect(await response.json()).toMatchObject({
        error: { code: errorCode },
      });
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
        signal.addEventListener("abort", () => reject(new Error("Request aborted")), {
            once: true,
          });
        });
      }),
    );
    onTestFinished(() => {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    });
    const app = createRendererApp({} as never, true);
    const pending = app.request("/api/v1/environment");
    await vi.advanceTimersByTimeAsync(30_000);
    const timeout = await pending;
    expect(timeout.status).toBe(504);
    expect(await timeout.json()).toMatchObject({
      error: { code: "GATEWAY_TIMEOUT" },
    });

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
    const app = createRendererApp({} as never, true);
    const response = await app.request(
      `/api/v1/sources/downloads/source_${"a".repeat(32)}/archive`,
      { signal: client.signal },
    );
    const signal = forward.mock.lastCall?.[1]?.signal;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(vi.getTimerCount()).toBe(0);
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
        expect(Object.keys(item).filter((key) =>
          !["$ref", "summary", "description"].includes(key) && !key.startsWith("x-"),
        ), alias).toEqual([]);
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
      database: {} as never,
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
      database: {} as never,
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
