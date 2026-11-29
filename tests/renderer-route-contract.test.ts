import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createRendererApp } from "../apps/renderer-api/src/app.js";
import { createRendererV1Router } from "../apps/renderer-api/src/routes/index.js";
import {
  gatewayRoute,
  gatewayRoutes,
} from "../packages/gateway-core/src/index.js";
import {
  normalizedRoute,
  openApiOperations,
} from "./helpers/http-route-contract.js";

describe("renderer route contract", () => {
  it("matches the documented public Renderer routes in both directions", () => {
    const actual = createRendererV1Router({} as never)
      .routes.map(
        ({ method, path }) => `${method} /api/v1${normalizedRoute(path)}`,
      )
      .sort();
    const expected = openApiOperations("openapi/renderer.openapi.yaml")
      .map(({ method, path }) => `${method} ${normalizedRoute(path)}`)
      .sort();
    expect(actual).toEqual(expected);
  });

  it("matches the documented canonical Gateway operations in both directions", () => {
    const documented = openApiOperations(gatewayOpenApi);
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
    const document = readFileSync(gatewayOpenApi, "utf8");
    const documented = Array.from(
      document.matchAll(/^ {2}(\/[^:]+):\n {4}\$ref: "#\/paths\/([^"]+)"$/gm),
      ([, alias, pointer]) => [
        alias,
        decodeURIComponent(pointer ?? "")
          .replaceAll("~1", "/")
          .replaceAll("~0", "~"),
      ],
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
      storageRoot: "/tmp",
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
      storageRoot: "/tmp",
      maxUploadBytes: 1,
      minFreeStorageBytes: 1,
      artifactRetentionHours: 24,
    });
    expect((await app.request("/client/")).status).toBe(404);
  });
});

const gatewayOpenApi = "openapi/gateway.openapi.yaml";
const gatewayIds: Record<string, string> = {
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
