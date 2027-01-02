import { tmpdir } from "node:os";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createAdminApp } from "../apps/admin-api/src/app.js";
import gateway from "../apps/gateway-worker/src/index.js";
import { createInternalApp } from "../apps/internal-api/src/app.js";
import {
  openApiOperations,
  readOpenApi,
} from "./helpers/http-route-contract.js";

const adminFile = "openapi/admin.openapi.yaml";
const gatewayFile = "openapi/gateway.openapi.yaml";
const id = "0".repeat(32);

/** Records the scopes requested by a route while admitting the caller. */
const enforced = new Set<string>();
const settings = {
  value: (key: string, fallback: unknown) =>
    key === "maintenance_mode" ? "normal" : fallback,
};
const identity = {
  apiKeyId: "key_fixture",
  serviceAccountId: "sa_fixture",
  userId: "user_fixture",
  scopes: {
    includes(scope: string) {
      enforced.add(scope);
      return true;
    },
  },
};
const authenticate = (_token: string, scope?: string) => {
  if (scope !== undefined) enforced.add(scope);
  return identity;
};

function operation(file: string, method: string, path: string) {
  const { paths } = readOpenApi(file) as {
    paths: Record<
      string,
      Record<string, { description?: string; requestBody?: object }>
    >;
  };
  return paths[path]?.[method.toLowerCase()] ?? {};
}

function documentedScopes(
  description: string | undefined,
  kind: "admin" | "render",
) {
  const names = description?.match(/\b(?:admin|render)(?::[a-z][a-z-]*)+/g);
  return [...new Set(names)]
    .filter((name) => name.startsWith(`${kind}:`))
    .sort();
}

beforeEach(() => {
  enforced.clear();
  // Handlers run against an incomplete database after the authorization check.
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", () => Promise.reject(new Error("Unexpected fetch")));
  return () => {
    errors.mockRestore();
    vi.unstubAllGlobals();
  };
});

describe("Admin OpenAPI authorization", () => {
  // Owner-only operations whose role check follows the body validation.
  const reason = "fixture";
  const bodies: Readonly<Record<string, object>> = {
    "POST /users/{id}/identities/{identityId}/unlink": { reason },
    "POST /users/{id}/password": {
      loginName: "fixture",
      password: "p".repeat(12),
      reason,
    },
    "POST /system/ticket-keys/{kid}/revoke": {
      reason,
      expiresAt: "2099-01-01T00:00:00Z",
    },
  };
  const app = createAdminApp({
    database: {
      settings,
      users: {
        get: () => ({ id: identity.userId, status: "active", role: "admin" }),
      },
    },
    apiKeys: {
      authenticate: (token: string, scope: string) => ({
        ...authenticate(token, scope),
        keyKind: "admin",
      }),
    },
    allowedOrigins: new Set(),
    writeEnabled: true,
    storageRoot: tmpdir(),
  } as never);

  it.each(openApiOperations(adminFile))(
    "$method $path documents the enforced scope and role",
    async ({ method, path }) => {
      const body = bodies[`${method} ${path}`];
      const response = await app.request(
        "/admin/api/v1" + path.replace(/\{\w+\}/g, "fixture"),
        {
          method,
          headers: { Authorization: "Bearer fixture" },
          ...(body && { body: JSON.stringify(body) }),
        },
      );
      const reply = (await response.json().catch(() => undefined)) as
        { error?: { code?: string } } | undefined;
      const { description = "" } = operation(adminFile, method, path);
      expect(documentedScopes(description, "admin")).toEqual(
        [...enforced].sort(),
      );
      if (path !== "/session") expect(enforced.size).toBeGreaterThan(0);
      expect(/\bowner (?:session|actor)\b/.test(description)).toBe(
        reply?.error?.code === "OWNER_REQUIRED",
      );
    },
  );
});

describe("Gateway OpenAPI authorization", () => {
  const internal = createInternalApp({
    database: {
      settings,
      readSnapshot: (read: () => unknown) => read(),
      apiKeys: { jobOwnerId: () => undefined },
      drafts: { isOwnedProjectPreview: () => false },
    },
    apiKeys: {
      authenticate: (token: string, scope?: string) => ({
        ...authenticate(token, scope),
        keyKind: "render",
      }),
    },
    storageRoot: tmpdir(),
  } as never);
  const env = {
    INTERNAL_API: {
      fetch: (input: string | URL | Request, init?: RequestInit) =>
        internal.request(input, init),
    },
  };
  const token = `lrk_${"a".repeat(32)}_${"a".repeat(43)}`;

  it.each(openApiOperations(gatewayFile, true))(
    "$method $path documents the enforced scope",
    async ({ method, path }) => {
      // Source file downloads require a path before they authorize the caller.
      const url =
        path.replace(
          /\{(project|revision|job|source|font)Id\}/g,
          (_, kind: string) => `${kind}_${id}`,
        ) + (path.endsWith("/{sourceId}/file") ? "?path=main.tex" : "");
      const { requestBody } = operation(gatewayFile, method, path);
      const body =
        path === "/api/v1/fonts/preparation"
          ? JSON.stringify({ action: "available" })
          : "{}";
      const response = await gateway.request(
        url,
        {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            "Idempotency-Key": "authorization-contract",
            ...(requestBody && {
              "Content-Type": [
                "/api/v1/fonts",
                "/api/v1/fonts/import",
              ].includes(path)
                ? "application/octet-stream"
                : "application/json",
              "Content-Length": String(Buffer.byteLength(body)),
            }),
          },
          ...(requestBody && { body }),
        },
        env,
      );
      await response.body?.cancel();
      const documented = documentedScopes(
        operation(gatewayFile, method, path).description,
        "render",
      );
      expect(documented).toEqual([...enforced].sort());
      if (path !== "/api/v1/health") expect(enforced.size).toBeGreaterThan(0);
    },
  );
});
