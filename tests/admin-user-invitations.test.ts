import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { ApiKeyService, type AccessJwtVerifier } from "@latex-renderer/auth";
import { RendererDatabase } from "@latex-renderer/database";
import { createAdminApp } from "../apps/admin-api/src/app.js";
import { adminSource as adminScript } from "./helpers/admin-ui-source.js";
import { legacyTestBrowserAuth } from "./helpers/browser-auth.js";

const databases: RendererDatabase[] = [];

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
});

describe("administrator user provisioning", () => {
  it("can demote an already disabled owner while preserving the last active owner", async () => {
    const { app, database } = adminApp();
    seedUser(database, {
      id: "disabled_owner",
      subject: null,
      email: "disabled@example.test",
      role: "owner",
      status: "disabled",
    });
    const response = await app.request("/admin/api/v1/users/disabled_owner", {
      method: "PATCH",
      headers: mutationHeaders("subject-owner"),
      body: JSON.stringify({ role: "user" }),
    });
    expect(response.status).toBe(200);
    expect(database.users.get("disabled_owner")?.role).toBe("user");
    expect(database.users.countActiveOwners()).toBe(1);
    const denied = await app.request("/admin/api/v1/users/user_owner", {
      method: "PATCH",
      headers: mutationHeaders("subject-owner"),
      body: JSON.stringify({ role: "user" }),
    });
    await expectError(denied, 409, "LAST_OWNER");
  });
  it("lets an admin provision an active administrator identity", async () => {
    const { app, database } = adminApp();
    const response = await createUser(app, "subject-admin", {
      email: "INVITED@example.test",
      displayName: "Invited Admin",
      role: "admin",
    });

    expect(response.status).toBe(201);
    const { id } = (await response.json()) as { id: string };
    expect(database.users.get(id)).toMatchObject({
      email: "INVITED@example.test",
      display_name: "Invited Admin",
      role: "admin",
      status: "active",
      access_subject: null,
      access_subject_linked_at: null,
      access_subject_generation: 0,
      security_version: 1,
    });
    expect(database.browserAuth.identitiesForUser(id)).toHaveLength(1);
    const principal = database.webPrincipals.get(id);
    expect(principal).toBeDefined();
    const account = await app.request("/admin/api/v1/service-accounts", {
      method: "POST",
      headers: mutationHeaders("subject-admin"),
      body: JSON.stringify({
        ownerUserId: id,
        name: "Web",
        clientType: "generic",
      }),
    });
    expect(account.status).toBe(201);
    expect(database.webPrincipals.get(id)).toEqual(principal);
    const audit = database.raw
      .prepare(
        "SELECT metadata_json FROM audit_logs WHERE action='user.created' AND target_id=?",
      )
      .get(id) as { metadata_json: string };
    expect(JSON.parse(audit.metadata_json)).toEqual({
      role: "admin",
      authenticationType: "external",
    });
  });

  it("allows only an owner to register another owner", async () => {
    const { app, database } = adminApp();
    const denied = await createUser(app, "subject-admin", {
      email: "denied-owner@example.test",
      displayName: "Denied Owner",
      role: "owner",
    });
    await expectError(denied, 403, "OWNER_REQUIRED");

    const allowed = await createUser(app, "subject-owner", {
      email: "new-owner@example.test",
      displayName: "New Owner",
      role: "owner",
    });
    expect(allowed.status).toBe(201);
    const { id } = (await allowed.json()) as { id: string };
    expect(database.users.get(id)).toMatchObject({
      role: "owner",
      access_subject: null,
    });
  });

  it("allows duplicate optional email attributes because identity keys are authoritative", async () => {
    const { app, database } = adminApp();
    seedUser(database, {
      id: "user_disabled",
      subject: null,
      email: "existing@example.test",
      role: "admin",
      status: "disabled",
    });

    const response = await createUser(app, "subject-owner", {
      email: "EXISTING@example.test",
      displayName: "Duplicate",
      role: "admin",
    });
    expect(response.status).toBe(201);
    expect(
      database.users
        .list()
        .filter(
          (user) => user.email?.toLowerCase() === "existing@example.test",
        ),
    ).toHaveLength(2);
  });

  it("rejects legacy request-body accessSubject input", async () => {
    const { app } = adminApp();
    const response = await createUser(app, "subject-owner", {
      email: "legacy@example.test",
      displayName: "Legacy Input",
      role: "admin",
      accessSubject: "untrusted-subject",
    });
    await expectError(response, 400, "INVALID_REQUEST");
  });

  it("retains final-owner protection", async () => {
    const { app } = adminApp();
    const response = await app.request(
      "/admin/api/v1/users/user_owner/disable",
      {
        method: "POST",
        headers: mutationHeaders("subject-owner"),
      },
    );
    await expectError(response, 409, "LAST_OWNER");
  });

  it.each([
    ["enable", "disabled", "active"],
    ["disable", "active", "disabled"],
  ] as const)(
    "requires an owner to %s an owner account",
    async (action, before, after) => {
      const { app, database } = adminApp();
      seedUser(database, {
        id: "other_owner",
        subject: null,
        email: "other-owner@example.test",
        role: "owner",
        status: before,
      });
      const change = (subject: string) =>
        app.request(`/admin/api/v1/users/other_owner/${action}`, {
          method: "POST",
          headers: mutationHeaders(subject),
          body: "{}",
        });
      const audits = () =>
        database.raw
          .prepare(
            "SELECT actor_id,action,result FROM audit_logs WHERE target_id='other_owner' AND action IN ('user.enabled','user.disabled')",
          )
          .all();
      const securityVersion =
        database.users.get("other_owner")?.security_version;

      await expectError(await change("subject-admin"), 403, "OWNER_REQUIRED");
      expect(database.users.get("other_owner")).toMatchObject({
        role: "owner",
        status: before,
        security_version: securityVersion,
      });
      expect(audits()).toEqual([]);

      const allowed = await change("subject-owner");
      expect(allowed.status).toBe(200);
      await expect(allowed.json()).resolves.toEqual({
        id: "other_owner",
        status: after,
      });
      expect(database.users.get("other_owner")).toMatchObject({
        role: "owner",
        status: after,
      });
      expect(audits()).toEqual([
        {
          actor_id: "user_owner",
          action: `user.${action}d`,
          result: "success",
        },
      ]);
    },
  );

  it.each(["admin", "user"] as const)(
    "lets an administrator enable and disable a %s account",
    async (role) => {
      const { app, database } = adminApp();
      seedUser(database, {
        id: "managed_account",
        subject: null,
        email: "managed@example.test",
        role,
        status: "disabled",
      });
      for (const [action, status] of [
        ["enable", "active"],
        ["disable", "disabled"],
      ] as const) {
        const response = await app.request(
          `/admin/api/v1/users/managed_account/${action}`,
          {
            method: "POST",
            headers: mutationHeaders("subject-admin"),
            body: "{}",
          },
        );
        expect(response.status).toBe(200);
        expect(database.users.get("managed_account")?.status).toBe(status);
      }
      expect(
        database.raw
          .prepare(
            "SELECT actor_id,action FROM audit_logs WHERE target_id='managed_account' ORDER BY rowid",
          )
          .all(),
      ).toEqual([
        { actor_id: "user_admin", action: "user.enabled" },
        { actor_id: "user_admin", action: "user.disabled" },
      ]);
    },
  );

  it.each(["\u0000Leading", "Embedded\u0000Name"])(
    "rejects a display name containing NUL (%j) before writing a user",
    async (displayName) => {
      const { app, database } = adminApp();
      const count = () =>
        (
          database.raw.prepare("SELECT COUNT(*) AS count FROM users").get() as {
            count: number;
          }
        ).count;
      const before = count();
      await expectError(
        await createUser(app, "subject-admin", {
          email: "nul@example.test",
          displayName,
          role: "user",
        }),
        400,
        "INVALID_REQUEST",
      );
      expect(count()).toBe(before);

      const target = database.users.get("user_owner");
      await expectError(
        await app.request("/admin/api/v1/users/user_owner", {
          method: "PATCH",
          headers: mutationHeaders("subject-owner"),
          body: JSON.stringify({ displayName }),
        }),
        400,
        "INVALID_REQUEST",
      );
      expect(database.users.get("user_owner")).toEqual(target);

      // Callers that bypass the HTTP schema receive the same client error.
      expect(() =>
        database.users.update(
          "user_owner",
          { displayName },
          "2026-01-01T00:00:00.000Z",
        ),
      ).toThrow(
        expect.objectContaining({ code: "INVALID_REQUEST", status: 400 }),
      );
      expect(() =>
        database.users.insertInvitation({
          id: "user_nul",
          displayName,
          role: "user",
          createdBy: "test",
          timestamp: "2026-01-01T00:00:00.000Z",
        }),
      ).toThrow(
        expect.objectContaining({ code: "INVALID_REQUEST", status: 400 }),
      );
      expect(database.users.get("user_owner")).toEqual(target);
      expect(count()).toBe(before);
    },
  );

  it("uses explicit provider-neutral authentication input in the Web UI", () => {
    expect(adminScript).toContain(
      '"externalUserIdentifierSubject":"連携先のユーザーID"',
    );
    expect(adminScript).toContain(
      'adminMessage("externalUserIdentifierSubject"))}<input name="subject" required',
    );
    expect(adminScript).toContain("ログイン名");
    expect(adminScript).toContain("ログインに使う認証情報を登録します");
    expect(adminScript).not.toContain('name="accessSubject"');
    const cli = readFileSync("apps/admin-cli/src/index.ts", "utf8");
    expect(cli).not.toContain("--access-subject");
  });
});

function adminApp(): {
  app: ReturnType<typeof createAdminApp>;
  database: RendererDatabase;
} {
  const database = new RendererDatabase(":memory:");
  databases.push(database);
  database.migrate();
  seedUser(database, {
    id: "user_owner",
    subject: "subject-owner",
    email: "owner@example.test",
    role: "owner",
    status: "active",
  });
  seedUser(database, {
    id: "user_admin",
    subject: "subject-admin",
    email: "admin@example.test",
    role: "admin",
    status: "active",
  });
  const access = {
    verify: (assertion: string) =>
      Promise.resolve({ subject: assertion, payload: { sub: assertion } }),
  } as unknown as AccessJwtVerifier;
  return {
    database,
    app: createAdminApp({
      database,
      apiKeys: new ApiKeyService(
        database,
        new Map([["v1", Buffer.alloc(32, 1)]]),
        "v1",
      ),
      browserAuth: legacyTestBrowserAuth(database, access),
      deploymentMode: "cloudflare",
      publicOrigin: "https://latex.example.com",
      allowedOrigins: new Set(),
      writeEnabled: true,
      storageRoot: "/nonexistent",
      rendererVersion: "sha256:" + "0".repeat(64),
      maxOutputBytes: 1,
      maxQueueLength: 100,
      maxUserStorageBytes: 1024,
      minFreeStorageBytes: 1,
      activeTicketKid: "v1",
      verificationTicketKids: [],
    }),
  };
}

function seedUser(
  database: RendererDatabase,
  input: {
    id: string;
    subject: string | null;
    email: string;
    role: "owner" | "admin" | "user";
    status: "active" | "disabled";
  },
): void {
  const now = new Date().toISOString();
  database.raw
    .prepare(
      `INSERT INTO users
    (id,access_subject,access_subject_linked_at,access_subject_generation,email,display_name,role,status,security_version,created_by,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,1,'test',?,?)`,
    )
    .run(
      input.id,
      input.subject,
      input.subject === null ? null : now,
      input.subject === null ? 0 : 1,
      input.email,
      input.id,
      input.role,
      input.status,
      now,
      now,
    );
}

function createUser(
  app: ReturnType<typeof createAdminApp>,
  subject: string,
  body: Record<string, unknown>,
): Response | Promise<Response> {
  const identityLabel =
    typeof body.email === "string" ? body.email.toLowerCase() : "user";
  return app.request("/admin/api/v1/users", {
    method: "POST",
    headers: mutationHeaders(subject),
    body: JSON.stringify({
      ...body,
      authentication: body.authentication ?? {
        type: "external",
        subject: `provisioned-${identityLabel}`,
      },
    }),
  });
}

function mutationHeaders(subject: string): Record<string, string> {
  return {
    "Cf-Access-Jwt-Assertion": subject,
    "X-CSRF-Token": "1",
    "Content-Type": "application/json",
  };
}

async function expectError(
  response: Response,
  status: number,
  code: string,
): Promise<void> {
  expect(response.status).toBe(status);
  await expect(response.json()).resolves.toMatchObject({ error: { code } });
}
