import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { RendererDatabase } from "@latex-renderer/database";
import { ServiceAccountsService } from "../apps/admin-api/src/services/service-accounts.js";

const databases: RendererDatabase[] = [];
const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const db of databases.splice(0)) db.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true });
});
function fixture(path = ":memory:") {
  const database = new RendererDatabase(path);
  databases.push(database);
  database.migrate();
  for (const id of ["owner", "other"])
    database.users.insertInvitation({
      id,
      displayName: id,
      role: "owner",
      createdBy: "fixture",
      timestamp: new Date().toISOString(),
    });
  const service = new ServiceAccountsService({
    database,
  } as ConstructorParameters<typeof ServiceAccountsService>[0]);
  const actor = {
    type: "user",
    id: "owner",
    userId: "owner",
    role: "owner",
  } as const;
  const create = (name: string, ownerUserId = "owner") =>
    service.create(actor, { ownerUserId, name, clientType: "generic" });
  return { database, service, actor, create };
}
it("returns 409 for duplicate create/rename without changing rows or success audits", () => {
  const f = fixture(),
    first = f.create("first"),
    second = f.create("second");
  const before = f.database.raw
    .prepare("SELECT * FROM service_accounts ORDER BY id")
    .all();
  const audits = f.database.raw
    .prepare("SELECT * FROM audit_logs ORDER BY id")
    .all();
  for (const operation of [
    () => f.create("first"),
    () =>
      f.service.update(f.actor, second, { name: "first", clientType: "mcp" }),
  ])
    expect(operation).toThrow(
      expect.objectContaining({
        code: "SERVICE_ACCOUNT_NAME_CONFLICT",
        status: 409,
      }),
    );
  expect(
    f.database.raw.prepare("SELECT * FROM service_accounts ORDER BY id").all(),
  ).toEqual(before);
  expect(
    f.database.raw.prepare("SELECT * FROM audit_logs ORDER BY id").all(),
  ).toEqual(audits);
  expect(f.database.serviceAccounts.get(first)?.name).toBe("first");
});
it("permits the same name for another owner and idempotent self-renames", () => {
  const f = fixture(),
    id = f.create("same");
  expect(() => f.create("same", "other")).not.toThrow();
  expect(() => f.service.update(f.actor, id, { name: "same" })).not.toThrow();
  f.service.changeStatus(f.actor, id, "disable");
  expect(() => f.create("same")).toThrow(
    expect.objectContaining({ status: 409 }),
  );
  expect(() => f.service.update(f.actor, "missing", { name: "same" })).toThrow(
    expect.objectContaining({ status: 404 }),
  );
});
it("does not relabel unexpected database failures as name conflicts", () => {
  const f = fixture(),
    id = f.create("old"),
    failure = new Error("fixture disk error");
  vi.spyOn(f.database.serviceAccounts, "insert").mockImplementation(() => {
    throw failure;
  });
  expect(() => f.create("new")).toThrow(failure);
  vi.spyOn(f.database.serviceAccounts, "update").mockImplementation(() => {
    throw failure;
  });
  expect(() => f.service.update(f.actor, id, { name: "new" })).toThrow(failure);
  expect(f.database.serviceAccounts.get(id)?.name).toBe("old");
});

it.each(["active", "disabled"])(
  "provisions Web alongside an existing %s Web account",
  (status) => {
    const { database, service, actor, create } = fixture();
    const id = create("Web");
    if (status === "disabled") service.changeStatus(actor, id, "disable");
    const before = service.get(id);
    expect(database.transaction(() => database.webPrincipals.ensureAll())).toBe(
      2,
    );
    const principal = database.webPrincipals.ensure("owner");
    expect(database.webPrincipals.ensureAll()).toBe(0);
    expect(principal.service_account_id).not.toBe(id);
    expect(database.serviceAccounts.list()).toEqual([before]);
    expect(database.serviceAccounts.listPage({ query: "Web" })).toMatchObject({
      items: [before],
      total: 1,
    });
    expect(database.apiKeys.list()).toEqual([]);
    expect(
      database.apiKeys.renderIdentity(
        principal.api_key_id,
        new Date().toISOString(),
      ),
    ).toMatchObject({
      service_account_name: "Web",
      service_account_id: principal.service_account_id,
    });
    expect(() => create("Web")).toThrow(
      expect.objectContaining({ status: 409 }),
    );
  },
);

it.each(["create", "rename"])(
  "allows %s to claim a legacy Web principal name and its replacement",
  (operation) => {
    const { database, service, actor, create } = fixture();
    const principal = database.webPrincipals.ensure("owner");
    const accountId = principal.service_account_id;
    database.raw
      .prepare("UPDATE service_accounts SET name='Web' WHERE id=?")
      .run(accountId);
    const internal = () =>
      database.raw
        .prepare("SELECT * FROM service_accounts WHERE id=?")
        .get(accountId);
    const before = internal();
    const occupied = create(`Web (${accountId})`);
    const id = create(operation === "create" ? "Web" : "old");
    if (operation === "rename") service.update(actor, id, { name: "Web" });
    expect(service.get(id).name).toBe("Web");
    const replacement = internal()?.name as string;
    expect(replacement).not.toBe("Web");
    expect(replacement).not.toBe(service.get(occupied).name);
    expect(database.serviceAccounts.nameExists("owner", replacement)).toBe(
      false,
    );
    const next = create(replacement);
    expect(service.get(next).name).toBe(replacement);
    const after = internal();
    expect(after?.name).not.toBe(replacement);
    expect(after).toEqual({ ...before, name: after?.name });
    expect(database.webPrincipals.ensure("owner")).toEqual(principal);
    expect(database.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(
      database.raw
        .prepare(
          "SELECT action FROM audit_logs WHERE target_id=? ORDER BY rowid",
        )
        .all(id),
    ).toEqual(
      operation === "create"
        ? [{ action: "service_account.created" }]
        : [
            { action: "service_account.created" },
            { action: "service_account.updated" },
          ],
    );
    expect(
      database.raw
        .prepare("SELECT 1 FROM audit_logs WHERE target_id=?")
        .get(accountId),
    ).toBeUndefined();
  },
);

it("rolls back the internal name and ordinary account together if auditing fails", () => {
  const { database, create } = fixture();
  const principal = database.webPrincipals.ensure("owner");
  const rows = () =>
    database.raw.prepare("SELECT * FROM service_accounts").all();
  const before = rows();
  vi.spyOn(database, "audit").mockImplementation(() => {
    throw new Error("audit unavailable");
  });
  expect(() => create(before[0]?.name as string)).toThrow("audit unavailable");
  expect(rows()).toEqual(before);
  expect(database.webPrincipals.get("owner")).toEqual(principal);
});

it("restores the principal name when the caller catches an insertion failure", () => {
  const { database } = fixture();
  const principal = database.transaction(() => {
    const principal = database.webPrincipals.ensure("owner");
    const id = principal.service_account_id;
    database.raw
      .prepare("UPDATE service_accounts SET name='Web' WHERE id=?")
      .run(id);
    expect(() =>
      database.serviceAccounts.insert({
        id,
        ownerUserId: "owner",
        name: "Web",
        clientType: "generic",
        timestamp: new Date().toISOString(),
      }),
    ).toThrow("UNIQUE constraint failed: service_accounts.id");
    return principal;
  });
  expect(database.webPrincipals.get("owner")).toEqual(principal);
  expect(
    database.raw
      .prepare("SELECT name FROM service_accounts WHERE id=?")
      .get(principal.service_account_id),
  ).toEqual({ name: "Web" });
});

it("serializes standalone Web provisioning with another writer", () => {
  const root = mkdtempSync(join(tmpdir(), "web-principal-"));
  roots.push(root);
  const path = join(root, "renderer.sqlite3");
  const { database, create } = fixture(path);
  const id = create("Web");
  const peer = new RendererDatabase(path);
  databases.push(peer);
  peer.raw.exec("PRAGMA busy_timeout=0");
  const principal = database.transaction(() => {
    const principal = database.webPrincipals.ensure("owner");
    expect(peer.webPrincipals.get("owner")).toBeUndefined();
    const lookup = vi.spyOn(peer.webPrincipals, "get");
    expect(() => peer.webPrincipals.ensure("owner")).toThrow(
      expect.objectContaining({ errcode: 5 }), // SQLITE_BUSY
    );
    expect(lookup).not.toHaveBeenCalled();
    return principal;
  });
  expect(peer.webPrincipals.ensure("owner")).toEqual(principal);
  expect(database.serviceAccounts.list().map((account) => account.id)).toEqual([
    id,
  ]);
  expect(
    database.raw.prepare("SELECT COUNT(*) AS n FROM service_accounts").get()?.n,
  ).toBe(2);
  expect(
    database.raw.prepare("SELECT COUNT(*) AS n FROM api_keys").get()?.n,
  ).toBe(1);
});
