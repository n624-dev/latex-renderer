import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { RendererDatabase, SecurityRepository } from "@latex-renderer/database";
import { AdminJobsService } from "../apps/admin-api/src/services/jobs.js";
import { applyMigrationsThrough } from "./fixtures/database-migrations.js";

const draftReceipt = {
  actorType: "oauth",
  actorId: "user_first",
  operation: "remote_mcp.apply_project_changes",
  draftOwnerUserId: "user_first",
  keyHash: "key",
  requestHash: "request",
  resourceId: "2",
  responseCode: 202,
  responseJson: '{"version":2}',
  createdAt: "2026-09-16T00:00:00.000Z",
  expiresAt: "2026-09-17T00:00:00.000Z",
};

describe("idempotency resource lifecycle", () => {
  it("measures Draft replies in UTF-8 bytes", () => {
    const database = new RendererDatabase(":memory:");
    try {
      database.migrate();
      const records = new SecurityRepository(database.raw, {
        replyBytes: 5_000,
        userBytes: 8_192,
        totalBytes: 8_192,
      });
      const writeReply = (responseJson: string) =>
        database.transaction(() =>
          records.insertIdempotency({ ...draftReceipt, responseJson }),
        );
      expect(() => writeReply(JSON.stringify("字".repeat(1667)))).toThrow(
        expect.objectContaining({ code: "DRAFT_REPLY_TOO_LARGE", status: 422 }),
      );
      writeReply(JSON.stringify("字".repeat(1666)));
      expect(
        database.raw
          .prepare(
            "SELECT draft_retained_bytes AS bytes FROM idempotency_records",
          )
          .get(),
      ).toEqual({ bytes: 5_512 });
    } finally {
      database.close();
    }
  });

  it("shares the Draft reply budget across credentials and credits an expired key on replacement", () => {
    const database = new RendererDatabase(":memory:");
    try {
      database.migrate();
      const records = new SecurityRepository(database.raw, {
        replyBytes: 8_192,
        userBytes: 8_192,
        totalBytes: 12_288,
      });
      const write = (overrides: Partial<typeof draftReceipt> = {}) =>
        database.transaction(() =>
          records.insertIdempotency({ ...draftReceipt, ...overrides }),
        );
      write();
      write({ actorType: "api_key", actorId: "key_first" });
      const quota = {
        code: "DRAFT_REPLY_STORAGE_QUOTA",
        status: 429,
      };
      expect(() => write({ keyHash: "same-owner" })).toThrow(
        expect.objectContaining(quota),
      );
      write({ actorId: "user_second", draftOwnerUserId: "user_second" });
      expect(() =>
        write({ actorId: "user_third", draftOwnerUserId: "user_third" }),
      ).toThrow(expect.objectContaining(quota));
      expect(() => write()).toThrow(
        expect.objectContaining({ code: "IDEMPOTENCY_CONFLICT" }),
      );

      const renewal = {
        createdAt: draftReceipt.expiresAt,
        expiresAt: "2026-09-18T00:00:00.000Z",
      };
      expect(
        records.hasDraftReplyCapacity(
          {
            actorType: draftReceipt.actorType,
            actorId: draftReceipt.actorId,
            ownerUserId: draftReceipt.draftOwnerUserId,
            keyHash: draftReceipt.keyHash,
          },
          renewal.createdAt,
        ),
      ).toBe(true);
      write({ ...renewal, resourceId: "3" });
      expect(
        records.idempotency(
          "oauth",
          draftReceipt.actorId,
          draftReceipt.operation,
          draftReceipt.keyHash,
          renewal.createdAt,
        ),
      ).toMatchObject({ resource_id: "3" });
      expect(
        database.raw
          .prepare(
            "SELECT SUM(draft_retained_bytes) AS bytes FROM idempotency_records",
          )
          .get(),
      ).toEqual({ bytes: 12_288 });
    } finally {
      database.close();
    }
  });

  it("accounts for previously accepted Draft replies after upgrading from schema 38", () => {
    const database = new RendererDatabase(":memory:");
    try {
      applyMigrationsThrough(database, 38);
      database.users.insertInvitation({
        id: draftReceipt.actorId,
        displayName: "Owner",
        role: "user",
        createdBy: "test",
        timestamp: draftReceipt.createdAt,
      });
      database.serviceAccounts.insert({
        id: "service_first",
        ownerUserId: draftReceipt.actorId,
        name: "Editor",
        clientType: "generic",
        timestamp: draftReceipt.createdAt,
      });
      database.raw
        .prepare(
          `INSERT INTO api_keys(id,service_account_id,name,prefix,secret_hash,pepper_id,scopes_json,created_at,created_by)
         VALUES ('api_first','service_first','Editor','example','hash','pepper','[]',?,'test')`,
        )
        .run(draftReceipt.createdAt);
      const insert = database.raw.prepare(
        `INSERT INTO idempotency_records(actor_type,actor_id,operation,key_hash,request_hash,resource_id,response_code,response_json,expires_at,created_at)
         VALUES (?,?,?,'key','request','2',202,?,?,?)`,
      );
      for (const [type, id, operation] of [
        ["oauth", draftReceipt.actorId, draftReceipt.operation],
        ["api_key", "api_first", draftReceipt.operation],
        ["api_key", "previous_key", draftReceipt.operation],
        ["oauth", draftReceipt.actorId, "render.retry"],
      ] as const)
        insert.run(
          type,
          id,
          operation,
          draftReceipt.responseJson,
          draftReceipt.expiresAt,
          draftReceipt.createdAt,
        );

      database.migrate();
      expect(
        database.raw
          .prepare(
            `SELECT actor_id AS actor, draft_owner_user_id AS owner, draft_retained_bytes AS bytes
         FROM idempotency_records ORDER BY actor_id, operation`,
          )
          .all(),
      ).toEqual([
        { actor: "api_first", owner: draftReceipt.actorId, bytes: 4096 },
        { actor: "previous_key", owner: null, bytes: 4096 },
        {
          actor: draftReceipt.actorId,
          owner: draftReceipt.actorId,
          bytes: 4096,
        },
        { actor: draftReceipt.actorId, owner: null, bytes: null },
      ]);
      expect(
        database.security.idempotency(
          "api_key",
          "api_first",
          draftReceipt.operation,
          draftReceipt.keyHash,
          draftReceipt.createdAt,
        ),
      ).toMatchObject({ response_json: draftReceipt.responseJson });
      const records = new SecurityRepository(database.raw, {
        replyBytes: 8_192,
        userBytes: 8_192,
        totalBytes: 8_192,
      });
      expect(() =>
        database.transaction(() =>
          records.insertIdempotency({
            ...draftReceipt,
            keyHash: "next-key",
          }),
        ),
      ).toThrow(expect.objectContaining({ code: "DRAFT_REPLY_STORAGE_QUOTA" }));
    } finally {
      database.close();
    }
  });

  it.each([
    { budget: "owner", userBytes: 8_192, totalBytes: 256_000 },
    { budget: "total", userBytes: 256_000, totalBytes: 8_192 },
  ])(
    "reclaims a second batch of expired Draft replies under $budget pressure",
    ({ userBytes, totalBytes }) => {
      const database = new RendererDatabase(":memory:");
      try {
        database.migrate();
        const now = draftReceipt.expiresAt;
        const active = {
          ...draftReceipt,
          keyHash: "active",
          createdAt: now,
          expiresAt: "2026-09-18T00:00:00.000Z",
        };
        database.transaction(() => {
          for (let i = 0; i < 34; i += 1)
            database.security.insertIdempotency({
              ...draftReceipt,
              keyHash: `previous-${i}`,
            });
          database.security.insertIdempotency(active);
          database.security.insertIdempotency({
            ...draftReceipt,
            operation: "render.retry",
          });
        });
        const records = new SecurityRepository(database.raw, {
          replyBytes: 8_192,
          userBytes,
          totalBytes,
        });
        const retained = () =>
          database.raw
            .prepare(
              "SELECT key_hash AS key FROM idempotency_records ORDER BY key_hash",
            )
            .all()
            .map((row) => row.key);

        database.transaction(() =>
          records.insertIdempotency({
            ...active,
            keyHash: "fresh",
          }),
        );
        expect(retained()).toEqual(["active", "fresh", "key"]);
        expect(
          records.idempotency(
            active.actorType,
            active.actorId,
            active.operation,
            active.keyHash,
            now,
          ),
        ).toMatchObject({ resource_id: active.resourceId });
      } finally {
        database.close();
      }
    },
  );

  it("returns a retryable result and retains cleanup progress when the batch limit is reached", () => {
    const database = new RendererDatabase(":memory:");
    try {
      database.migrate();
      database.transaction(() => {
        for (let i = 0; i < 129; i += 1)
          database.security.insertIdempotency({
            ...draftReceipt,
            keyHash: `previous-${i}`,
          });
      });
      const records = new SecurityRepository(database.raw, {
        replyBytes: 8_192,
        userBytes: 4_096,
        totalBytes: 4_096,
      });
      const key = {
        ownerUserId: draftReceipt.draftOwnerUserId,
        actorType: draftReceipt.actorType,
        actorId: draftReceipt.actorId,
        keyHash: "fresh",
      };
      const now = draftReceipt.expiresAt;
      const retained = database.raw.prepare(
        "SELECT key_hash AS key FROM idempotency_records",
      );

      expect(
        database.transaction(() => records.makeDraftReplyRoom(key, now)),
      ).toMatchObject({ code: "DRAFT_REPLY_STORAGE_RETRY", status: 503 });
      expect(retained.all()).toHaveLength(1);

      database.transaction(() =>
        records.insertIdempotency({
          ...draftReceipt,
          keyHash: key.keyHash,
          createdAt: now,
          expiresAt: "2026-09-18T00:00:00.000Z",
        }),
      );
      expect(retained.all()).toEqual([{ key: key.keyHash }]);
    } finally {
      database.close();
    }
  });

  it("atomically replaces only expired keys, without renewing active requests or crossing actor boundaries", () => {
    const database = new RendererDatabase(":memory:");
    database.migrate();
    try {
      const start = "2026-09-16T00:00:00.000Z",
        deadline = "2026-09-17T00:00:00.000Z";
      const record = {
        actorType: "user",
        actorId: "first",
        operation: "source.create",
        keyHash: "key",
        requestHash: "request",
        resourceId: "source_first",
        responseCode: 200,
        createdAt: start,
        expiresAt: deadline,
      };
      database.security.insertIdempotency(record);
      expect(() =>
        database.security.insertIdempotency({
          ...record,
          resourceId: "source_second",
          createdAt: "2026-09-16T23:59:59.999Z",
          expiresAt: "2026-09-18T00:00:00.000Z",
        }),
      ).toThrow(/already active/);
      expect(
        database.raw
          .prepare(
            "SELECT created_at,expires_at,resource_id FROM idempotency_records",
          )
          .get(),
      ).toMatchObject({
        created_at: start,
        expires_at: deadline,
        resource_id: "source_first",
      });
      database.security.insertIdempotency({ ...record, actorId: "second" });
      database.security.insertIdempotency({
        ...record,
        operation: "another.operation",
      });
      expect(
        database.security.idempotency(
          "user",
          "first",
          "source.create",
          "key",
          deadline,
        ),
      ).toBeUndefined();
      database.security.insertIdempotency({
        ...record,
        resourceId: "source_second",
        createdAt: deadline,
        expiresAt: "2026-09-18T00:00:00.000Z",
      });
      expect(
        database.security.idempotency(
          "user",
          "first",
          "source.create",
          "key",
          deadline,
        )?.resource_id,
      ).toBe("source_second");
      expect(
        database.raw
          .prepare("SELECT COUNT(*) AS n FROM idempotency_records")
          .get()?.n,
      ).toBe(3);
      expect(() =>
        database.security.insertIdempotency({ ...record, createdAt: deadline }),
      ).toThrow(/lifetime/);
    } finally {
      database.close();
    }
  });

  it("does not replay a deleted Admin Retry Job as a success", async () => {
    const database = new RendererDatabase(":memory:");
    database.migrate();
    try {
      const actor = {
          type: "user" as const,
          id: "user_owner",
          userId: "user_owner",
          role: "owner" as const,
          scopes: ["admin:jobs:write"],
        },
        idempotencyKey = "retry-resource-gone-123456";
      database.security.insertIdempotency({
        actorType: actor.type,
        actorId: actor.id,
        operation: "render.retry",
        keyHash: createHash("sha256").update(idempotencyKey).digest("hex"),
        requestHash: createHash("sha256").update("job_original").digest("hex"),
        resourceId: "job_deleted",
        responseCode: 202,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        createdAt: new Date().toISOString(),
      });

      await expect(
        new AdminJobsService({ database } as never).retry(
          actor,
          "job_original",
          idempotencyKey,
        ),
      ).rejects.toMatchObject({
        code: "IDEMPOTENT_RESOURCE_GONE",
        status: 410,
      });
    } finally {
      database.close();
    }
  });

  it("purges old Remote render keys and other expired keys in bounded batches", () => {
    const database = new RendererDatabase(":memory:");
    try {
      database.migrate();
      const now = "2026-09-08T00:00:00.000Z";
      const store = (
        actorType: string,
        operation: string,
        keyHash: string,
        createdAt: string,
        expiresAt: string,
      ) =>
        database.security.insertIdempotency({
          actorType,
          actorId: "owner",
          operation,
          keyHash,
          requestHash: "request",
          resourceId: "fixture",
          responseCode: 202,
          createdAt,
          expiresAt,
        });
      const accepted = "2026-09-01T00:00:00.000Z";
      const expired = "2026-09-02T00:00:00.000Z";
      store("oauth", "remote_mcp.create_render", "create", accepted, expired);
      store(
        "oauth",
        "remote_mcp.render_project_revision",
        "revision",
        accepted,
        expired,
      );
      store("oauth", "remote_mcp.retry_render", "retry", accepted, expired);
      store(
        "oauth",
        "remote_mcp.create_render",
        "recent",
        "2026-09-01T00:00:00.001Z",
        "2026-09-02T00:00:00.001Z",
      );
      database.transaction(() =>
        database.security.insertIdempotency({
          ...draftReceipt,
          keyHash: "edit",
          createdAt: accepted,
          expiresAt: now,
        }),
      );
      store("user", "render.retry", "local", accepted, expired);
      store("user", "render.retry", "active", now, "2026-09-09T00:00:00.000Z");

      expect(database.security.deleteExpiredIdempotency(now, 2)).toBe(4);
      expect(database.security.deleteExpiredIdempotency(now, 2)).toBe(1);
      expect(database.security.deleteExpiredIdempotency(now, 2)).toBe(0);
      expect(
        database.raw
          .prepare("SELECT key_hash FROM idempotency_records ORDER BY key_hash")
          .all(),
      ).toEqual([{ key_hash: "active" }, { key_hash: "recent" }]);
    } finally {
      database.close();
    }
  });

  it("counts logically expired Sources until physical deletion completes", () => {
    const database = new RendererDatabase(":memory:");
    database.migrate();
    try {
      const timestamp = new Date().toISOString();
      database.users.insertInvitation({
        id: "user_owner",
        displayName: "Owner",
        role: "owner",
        createdBy: "test",
        timestamp,
      });
      database.sources.insertReserved({
        id: "source_expired",
        ownerUserId: "user_owner",
        size: 123,
        sha256: "a".repeat(64),
        storageKey: "sources/source_expired/source.zip",
        timestamp,
        expiresAt: timestamp,
      });
      database.sources.transition(
        "source_expired",
        ["reserved"],
        "expired",
        timestamp,
      );
      expect(database.sources.storageUsageForUser("user_owner")).toBe(123);
      expect(database.jobs.storageUsageForUser("user_owner")).toBe(123);
    } finally {
      database.close();
    }
  });
});
