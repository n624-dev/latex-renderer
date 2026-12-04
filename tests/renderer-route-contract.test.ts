import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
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
