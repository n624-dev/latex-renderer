import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { AppError } from "@latex-renderer/shared";
import { createAdminApp } from "../apps/admin-api/src/app.js";
import { AdminSystemService } from "../apps/admin-api/src/services/system.js";
import { RendererDatabase } from "@latex-renderer/database";
import {
  normalizedRoute,
  openApiOperations,
  readOpenApi,
  registeredOperations,
  routeMapOperations,
} from "./helpers/http-route-contract.js";

import { responseContract } from "./helpers/openapi-response.js";

const conform = responseContract("admin");

describe("admin route contract", () => {
  it("reports the host queue limit and any SQLite override", () => {
    const database = new RendererDatabase(":memory:");
    try {
      database.migrate();
      const admin = new AdminSystemService({
        database,
        maxQueueLength: 77,
        maxUserStorageBytes: 2 * 1024 ** 3,
      } as never);
      expect(admin.config().effective).toContainEqual(
        expect.objectContaining({
          key: "max_queue_length",
          value: 77,
          source: "host",
          environment: "MAX_QUEUE_LENGTH",
        }),
      );
      database.settings.upsert(
        "max_queue_length",
        31,
        "fixture",
        new Date().toISOString(),
      );
      expect(admin.config().effective).toContainEqual(
        expect.objectContaining({
          key: "max_queue_length",
          value: 31,
          source: "database",
          fallback: 77,
        }),
      );
    } finally {
      database.close();
    }
  });

  it("documents both directions of the canonical Admin HTTP route inventory", () => {
    // Actions validated from an enum at runtime have individual OpenAPI paths
    // because the accepted inputs differ (e.g. maintenance enable vs. disable).
    const actionRoutes: Readonly<Record<string, readonly string[]>> = {
      "/service-accounts/:id/:action": [
        "/service-accounts/:id/enable",
        "/service-accounts/:id/disable",
      ],
      "/system/maintenance/:action": [
        "/system/maintenance/enable",
        "/system/maintenance/disable",
      ],
    };
    const spec = "openapi/admin.openapi.yaml";
    const { servers } = readOpenApi(spec) as { servers: object[] };
    expect(servers).toEqual([
      { url: "/admin/api/v1", "x-deprecated-aliases": ["/admin/v1"] },
    ]);
    const actual = registeredOperations(
      createAdminApp({
        storageRoot: tmpdir(),
        maxOutputBytes: 1,
      } as never),
    );
    const canonical = actual.filter((route) =>
      route.includes(" /admin/api/v1/"),
    );
    const aliases = actual.filter((route) => route.includes(" /admin/v1/"));
    const browserApp = actual.filter((route) =>
      route.includes(" /app/api/v1/"),
    );
    expect(
      canonical
        .flatMap((route) => {
          const [method, path] = route
            .replace(" /admin/api/v1", " ")
            .split(" ");
          if (!method || !path)
            throw new Error(`Invalid registered operation ${route}`);
          return (actionRoutes[path] ?? [path]).map(
            (path) => `${method} ${normalizedRoute(path)}`,
          );
        })
        .sort(),
    ).toEqual(
      openApiOperations(spec)
        .map(({ method, path }) => `${method} ${normalizedRoute(path)}`)
        .sort(),
    );
    expect(aliases).toEqual(
      canonical.map((route) => route.replace(" /admin/api/v1/", " /admin/v1/")),
    );
    expect(
      actual.filter(
        (route) =>
          !canonical.includes(route) &&
          !aliases.includes(route) &&
          !browserApp.includes(route),
      ),
    ).toEqual(routeMapOperations("Admin service"));
  });

  it("serves the deprecated Standalone alias with the same responses as the canonical API", async () => {
    const app = createAdminApp({
      database: {
        users: {
          get: () => ({ display_name: "Test administrator" }),
          displayLocale: () => null,
        },
      } as never,
      apiKeys: {} as never,
      browserAuth: {
        authenticate: () =>
          Promise.resolve({
            user: { id: "user_test", role: "admin", status: "active" },
            authMode: "password",
          }),
      } as never,
      deploymentMode: "standalone",
      publicOrigin: "https://latex.example.com",
      allowedOrigins: new Set(["https://latex.example.com"]),
      writeEnabled: true,
      storageRoot: tmpdir(),
      rendererVersion: "test",
      maxOutputBytes: 1,
      maxQueueLength: 1,
      maxUserStorageBytes: 1,
      minFreeStorageBytes: 1,
      activeTicketKid: "v2",
      verificationTicketKids: ["v1"],
    });

    const canonicalPath = "/admin/api/v1/me";
    const aliasPath = "/admin/v1/me";
    for (const { init, status } of [
      { init: {}, status: 200 },
      {
        init: { headers: { Origin: "https://other.example.com" } },
        status: 403,
      },
      {
        init: {
          method: "OPTIONS",
          headers: { Origin: "https://latex.example.com" },
        },
        status: 204,
      },
    ]) {
      // Same request ID on both, so the bodies compare byte for byte.
      const sameId = {
        ...init,
        headers: { ...init.headers, "X-Request-Id": "route-contract" },
      };
      const canonical = await app.request(canonicalPath, sameId);
      const alias = await app.request(aliasPath, sameId);
      expect(canonical.status).toBe(status);
      expect(alias.status).toBe(status);
      expect(await alias.text()).toBe(await canonical.text());
      expect(alias.headers.get("Deprecation")).toBe("@1795910400");
      expect(canonical.headers.has("Deprecation")).toBe(false);
    }
  });

  it("rejects oversized administration bodies before route parsing", async () => {
    const app = createAdminApp({
      database: {} as never,
      apiKeys: {} as never,
      browserAuth: {} as never,
      deploymentMode: "standalone",
      publicOrigin: "https://latex.example.com",
      allowedOrigins: new Set(["https://latex.example.com"]),
      writeEnabled: true,
      storageRoot: "/tmp",
      rendererVersion: "test",
      maxOutputBytes: 1,
      maxQueueLength: 1,
      maxUserStorageBytes: 1,
      minFreeStorageBytes: 1,
      activeTicketKid: "v2",
      verificationTicketKids: ["v1"],
    });
    const response = await app.request("/admin/api/v1/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "x".repeat(64 * 1024 + 1),
    });
    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "REQUEST_TOO_LARGE" },
    });
  });

  it("documents every required Admin mutation body in OpenAPI", () => {
    const document = readFileSync(
      resolve(process.cwd(), "openapi/admin.openapi.yaml"),
      "utf8",
    );
    for (const [path, schema] of [
      ["/service-accounts/{id}", "UpdateServiceAccount"],
      ["/jobs/source-tickets", "AdminSourceTicketRequest"],
      ["/jobs/bulk-delete", "BulkDeleteJobsRequest"],
      ["/sources/{id}/render", "SourceRenderRequest"],
      ["/sources/{id}/source-ref", "SourceReferenceRequest"],
      ["/system/config", "UpdateSystemConfigRequest"],
      ["/system/config/reset", "ResetSystemConfigRequest"],
      ["/system/maintenance/enable", "EnableMaintenanceRequest"],
      ["/backups/retention", "ConfirmBackupRetention"],
    ] as const) {
      const operation = openApiPathBlock(document, path);
      expect(operation, `${path} is present in OpenAPI`).toContain(
        "requestBody:",
      );
      expect(operation).toContain(`#/components/schemas/${schema}`);
    }
  });

  it("keeps the public Gateway OpenAPI aligned with runtime request bodies", () => {
    const document = readFileSync(
      resolve(process.cwd(), "openapi/gateway.openapi.yaml"),
      "utf8",
    );
    const renewal = openApiPathBlock(document, "/api/v1/job-tickets/{jobId}");
    expect(renewal).not.toContain("requestBody:");
    const sourceRequest = openApiPathBlock(document, "/api/v1/source-tickets");
    expect(sourceRequest).toContain("#/components/schemas/SourceTicketRequest");
    expect(sourceRequest).not.toContain("outputs:");
    const renderRequest = openApiPathBlock(document, "/api/v1/render-tickets");
    expect(renderRequest).toContain('"200":');
  });

  it("keeps application-update and TeX-environment authority separate from system scopes", () => {
    const root = resolve(process.cwd());
    const updates = readFileSync(
      resolve(root, "apps/admin-api/src/routes/updates.ts"),
      "utf8",
    );
    const tex = readFileSync(
      resolve(root, "apps/admin-api/src/routes/tex-environment.ts"),
      "utf8",
    );
    const contracts = readFileSync(
      resolve(root, "packages/contracts/src/index.ts"),
      "utf8",
    );
    const openapi = readFileSync(
      resolve(root, "openapi/admin.openapi.yaml"),
      "utf8",
    );

    expect(contracts).toContain('"admin:update:read"');
    expect(contracts).toContain('"admin:update:write"');
    expect(contracts).toContain('"admin:tex-environment:read"');
    expect(contracts).toContain('"admin:tex-environment:write"');
    expect(contracts).toContain("z.string().trim().min(1).max(500)");

    expect(updates).toContain('"admin:update:read"');
    expect(updates).toContain('"admin:update:write"');
    expect(updates).toContain("requireOwnerActor");
    expect(updates).toContain("adminMutationReasonSchema");
    expect(updates).toContain("{ reason: input.reason }");
    expect(updates).not.toContain('"admin:system:');
    expect(tex).toContain('"admin:tex-environment:read"');
    expect(tex).toContain('"admin:tex-environment:write"');
    expect(tex).toContain("requireOwnerActor");
    expect(tex).toContain("adminMutationReasonSchema");
    expect(tex).toContain("{ reason: input.reason }");
    expect(tex).not.toContain('"admin:system:');

    for (const path of [
      "/tex-environment/apply",
      "/tex-environment/update-policy",
      "/tex-environment/rollback",
      "/tex-environment/revalidate",
      "/tex-environment/cleanup",
      "/tex-environment/refresh",
      "/updates/policy",
      "/updates/refresh",
      "/updates/apply",
      "/updates/rollback",
    ]) {
      const operation = openApiPathBlock(openapi, path);
      expect(operation).toContain("reason");
      expect(operation).toContain("owner actor");
    }
  });

  it("enforces dedicated mutation scopes, owner role, reason, and manager payloads at runtime", async () => {
    const audits: Array<Record<string, unknown>> = [];
    const operation = {
      type: "apply",
      status: "running",
      startedAt: "2026-11-30T00:00:00Z",
      finishedAt: null,
      error: null,
    };
    const updateApply = vi.fn(() =>
      Promise.resolve({ id: "updop_test", ...operation }),
    );
    const updatePolicy = vi.fn<(mode: string) => Promise<unknown>>();
    const refresh = vi.fn<() => Promise<unknown>>();
    const imageApply = vi.fn(() =>
      Promise.resolve({ id: "imgop_test", ...operation }),
    );
    const imageRollback = vi.fn(() =>
      Promise.resolve({ ...operation, id: "imgop_rollback", type: "rollback" }),
    );
    const texPolicy = {
      normalAutoUpdateMode: "monthly",
      effectiveNormalAutoUpdateMode: "monthly",
      securityAutoUpdateEnabled: false,
      securityAutoUpdateStatus: "disabled",
    };
    const imagePolicy = vi.fn(() => Promise.resolve(texPolicy));
    let role: "owner" | "admin" = "admin";
    let maintenanceMode = "normal";
    let scopes = new Set(["admin:update:write", "admin:tex-environment:write"]);
    const authenticate = vi.fn((_token: string, requiredScope?: string) => {
      if (requiredScope !== undefined && !scopes.has(requiredScope)) {
        throw new AppError(
          "INSUFFICIENT_SCOPE",
          "API key lacks the required scope",
          403,
        );
      }
      return {
        apiKeyId: "key_admin",
        serviceAccountId: "sa_admin",
        userId: "user_owner",
        userSecurityVersion: 1,
        serviceAccountSecurityVersion: 1,
        scopes: [...scopes],
        keyKind: "admin" as const,
      };
    });
    const app = createAdminApp({
      database: {
        users: {
          get: () => ({ id: "user_owner", status: "active", role }),
        },
        settings: {
          value: () => maintenanceMode,
        },
        audit: (entry: Record<string, unknown>) => audits.push(entry),
      } as never,
      apiKeys: { authenticate } as never,
      browserAuth: {} as never,
      deploymentMode: "standalone",
      publicOrigin: "https://latex.example.com",
      allowedOrigins: new Set(["https://latex.example.com"]),
      writeEnabled: true,
      storageRoot: "/tmp",
      rendererVersion: "test",
      maxOutputBytes: 1,
      maxQueueLength: 1,
      maxUserStorageBytes: 1,
      minFreeStorageBytes: 1,
      activeTicketKid: "v2",
      verificationTicketKids: ["v1"],
      updateManager: {
        apply: updateApply,
        refresh,
        policy: updatePolicy,
        state: vi.fn(() => Promise.resolve({})),
      } as never,
      imageManager: {
        apply: imageApply,
        rollback: imageRollback,
        updatePolicy: imagePolicy,
      } as never,
    });
    const post = (path: string, body: unknown) =>
      app.request(`/admin/api/v1${path}`, {
        method: "POST",
        headers: {
          Authorization: "Bearer test-token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });

    await expect(
      conform(
        "POST /updates/apply",
        await post("/updates/apply", { reason: "planned" }),
        403,
      ),
    ).resolves.toMatchObject({ error: { code: "OWNER_REQUIRED" } });
    expect(updateApply).not.toHaveBeenCalled();

    role = "owner";
    await conform("POST /updates/apply", await post("/updates/apply", {}), 400);
    expect(updateApply).not.toHaveBeenCalled();
    maintenanceMode = "reject-new-jobs";
    const blocked = await post("/updates/apply", {
      version: "v1.2.3",
      reason: "planned maintenance",
    });
    await expect(
      conform("POST /updates/apply", blocked, 409),
    ).resolves.toMatchObject({
      error: { code: "UPDATE_MAINTENANCE_ACTIVE" },
    });
    expect(updateApply).not.toHaveBeenCalled();
    maintenanceMode = "normal";
    const accepted = await post("/updates/apply", {
      version: "v1.2.3",
      reason: "  planned maintenance  ",
    });
    await expect(
      conform("POST /updates/apply", accepted, 202),
    ).resolves.toMatchObject({ id: "updop_test" });
    expect(updateApply).toHaveBeenCalledWith("v1.2.3");
    expect(authenticate).toHaveBeenCalledWith(
      "test-token",
      "admin:update:write",
    );
    expect(audits.at(-1)).toMatchObject({
      action: "application_update.apply_requested",
      targetId: "updop_test",
      metadata: { reason: "planned maintenance" },
    });

    refresh
      .mockResolvedValueOnce({ status: "available" })
      .mockRejectedValueOnce(
        new AppError("UPDATE_CHECK_FAILED", "Failed to read releases", 503),
      );
    for (const [code, result] of [
      [200, "success"],
      [503, "failed"],
    ] as const) {
      expect(
        (await post("/updates/refresh", { reason: "Check releases" })).status,
      ).toBe(code);
      expect(audits.at(-1)).toMatchObject({
        action: "application_update.refresh_requested",
        result,
      });
    }
    const policy = { mode: "automatic", reason: "  Confirm policy  " };
    const auditCount = audits.length;
    for (const [status, code, message] of [
      [
        409,
        "UPDATE_OPERATION_ACTIVE",
        "Update policy cannot change while an operation is running",
      ],
      [
        503,
        "UPDATE_STATE_WRITE_FAILED",
        "Update Manager could not commit the change",
      ],
      [
        503,
        "UPDATE_STATE_RECOVERY_REQUIRED",
        "Update Manager could not confirm durable storage. Restart the Update Manager and verify its state before retrying",
      ],
    ] as const) {
      updatePolicy.mockRejectedValueOnce(new AppError(code, message, status));
      const result = await post("/updates/policy", policy);
      await expect(
        conform("POST /updates/policy", result, status),
      ).resolves.toMatchObject({
        error: { code, message },
      });
      expect(audits).toHaveLength(auditCount);
    }
    updatePolicy.mockResolvedValueOnce({
      channel: "stable",
      mode: "automatic",
    });
    expect((await post("/updates/policy", policy)).status).toBe(200);
    expect(updatePolicy).toHaveBeenLastCalledWith("automatic");
    expect(audits).toHaveLength(auditCount + 1);
    expect(audits.at(-1)).toMatchObject({
      action: "application_update.policy_updated",
      targetId: "stable:automatic",
      result: "success",
      metadata: { reason: "Confirm policy" },
    });

    const applyTex = () =>
      post("/tex-environment/apply", {
        selector: { mode: "latest" },
        languages: [],
        autoUpdate: false,
        overrideSecurityUpdate: true,
        reason: "  refresh runtime  ",
      });
    await conform("POST /tex-environment/apply", await applyTex(), 202);
    role = "admin";
    await expect(
      conform("POST /tex-environment/apply", await applyTex(), 403),
    ).resolves.toMatchObject({ error: { code: "OWNER_REQUIRED" } });
    expect(imageApply).toHaveBeenCalledWith({
      selector: { mode: "latest" },
      languages: [],
      autoUpdate: false,
      overrideSecurityUpdate: true,
      rebuildIfMissing: true,
    });
    expect(authenticate).toHaveBeenCalledWith(
      "test-token",
      "admin:tex-environment:write",
    );
    expect(audits.at(-1)).toMatchObject({
      action: "tex_environment.apply_requested",
      metadata: { reason: "refresh runtime", overrideSecurityUpdate: true },
    });

    const rollbackPath = "/tex-environment/rollback";
    const rollback = { reason: "  Recover prior Runtime  " };
    const override = { ...rollback, overrideSecurityUpdate: true };
    expect((await post(rollbackPath, override)).status).toBe(403);
    expect(imageRollback).not.toHaveBeenCalled();
    role = "owner";
    expect(
      (
        await post(rollbackPath, {
          ...rollback,
          overrideSecurityUpdate: "true",
        })
      ).status,
    ).toBe(400);
    await conform(
      `POST ${rollbackPath}`,
      await post(rollbackPath, rollback),
      202,
    );
    expect(imageRollback).toHaveBeenLastCalledWith({});
    await conform(
      `POST ${rollbackPath}`,
      await post(rollbackPath, override),
      202,
    );
    expect(imageRollback).toHaveBeenLastCalledWith({
      overrideSecurityUpdate: true,
    });
    expect(audits.at(-1)).toMatchObject({
      action: "tex_environment.rollback_requested",
      targetId: "imgop_rollback",
      metadata: {
        reason: "Recover prior Runtime",
        overrideSecurityUpdate: true,
      },
    });

    const imagePolicyPath = "/tex-environment/update-policy";
    const imagePolicyInput = {
      normalAutoUpdateMode: "monthly",
      securityAutoUpdateEnabled: false,
      reason: "  planned cadence  ",
    };
    const postImagePolicy = () => post(imagePolicyPath, imagePolicyInput);
    const auditsBeforeImagePolicy = audits.length;
    role = "admin";
    await expect(
      conform(`POST ${imagePolicyPath}`, await postImagePolicy(), 403),
    ).resolves.toMatchObject({ error: { code: "OWNER_REQUIRED" } });
    role = "owner";
    expect((await post(imagePolicyPath, { reason: "no setting" })).status).toBe(
      400,
    );
    expect(audits).toHaveLength(auditsBeforeImagePolicy);
    expect(imagePolicy).not.toHaveBeenCalled();
    await expect(
      conform(`POST ${imagePolicyPath}`, await postImagePolicy(), 200),
    ).resolves.toEqual(texPolicy);
    expect(imagePolicy).toHaveBeenCalledWith({
      normalAutoUpdateMode: "monthly",
      securityAutoUpdateEnabled: false,
    });
    expect(authenticate).toHaveBeenLastCalledWith(
      "test-token",
      "admin:tex-environment:write",
    );
    expect(audits.at(-1)).toMatchObject({
      action: "tex_environment.update_policy_updated",
      result: "success",
      metadata: { ...imagePolicyInput, reason: "planned cadence" },
    });

    scopes = new Set(["admin:system:read"]);
    const response = await app.request("/admin/api/v1/updates/state", {
      headers: { Authorization: "Bearer test-token" },
    });
    expect(response.status).toBe(403);
  });
});

function openApiPathBlock(document: string, path: string): string {
  const marker = `\n  ${path}:`;
  const start = document.indexOf(marker);
  if (start < 0) return "";
  const nextPath = document.indexOf("\n  /", start + marker.length);
  return document.slice(start, nextPath < 0 ? document.length : nextPath);
}
