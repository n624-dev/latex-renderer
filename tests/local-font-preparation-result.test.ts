import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { ApiKeyService } from "@latex-renderer/auth";
import { localFontPreparationScopes } from "../packages/contracts/src/index.js";
import { RendererDatabase } from "@latex-renderer/database";
import {
  DEFAULT_RESOURCE_LIMITS,
  nowIso,
  sha256Hex,
} from "@latex-renderer/shared";
import { AdminApiKeysService } from "../apps/admin-api/src/services/api-keys.js";
import {
  observeLocalFontPreparationResult,
  readLocalFontPreparationResult,
} from "../apps/internal-api/src/local-font-preparation-result.js";
import {
  bindLocalPersonalFontPreparation,
  type LocalFontOperation,
} from "../apps/internal-api/src/local-personal-font-preparation.js";

const reference = () => randomBytes(32).toString("base64url");

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "local-result-"));
  const path = join(root, "renderer.db");
  const db = new RendererDatabase(path);
  db.migrate();
  db.raw.exec(`
    CREATE TABLE test_registrations(requestId TEXT PRIMARY KEY);
    CREATE TABLE test_results(
      requestId TEXT PRIMARY KEY REFERENCES test_registrations,
      referenceHash TEXT NOT NULL UNIQUE, digest TEXT NOT NULL,
      ownerUserId TEXT NOT NULL, serviceAccountId TEXT NOT NULL, apiKeyId TEXT NOT NULL,
      userSecurityVersion INTEGER NOT NULL, serviceAccountSecurityVersion INTEGER NOT NULL,
      scope TEXT NOT NULL, thirdParty INTEGER NOT NULL, state TEXT NOT NULL,
      readableUntil INTEGER NOT NULL
    );
  `);
  const open = () => new RendererDatabase(path, { readonly: true });
  let reader = open();
  let closed = false;
  const start = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(start);
  onTestFinished(() => {
    clock.mockRestore();
    reader.close();
    if (!closed) db.close();
    rmSync(root, { recursive: true, force: true });
  });
  function reconnect() {
    reader.close();
    reader = open();
  }
  function restart() {
    db.close();
    closed = true;
    reconnect();
  }
  const timestamp = nowIso();
  const userId = "alice";
  const owner = { type: "user", userId, id: userId, role: "owner" } as const;
  const peppers = new Map([["v1", Buffer.alloc(32, 7)]]);
  const apiKeys = new ApiKeyService(db, peppers, "v1");
  const keys = new AdminApiKeysService({ database: db, apiKeys });
  function issue(id: string) {
    return keys.create(owner, id, {
      name: randomUUID(),
      scopes: [...localFontPreparationScopes],
    });
  }
  for (const id of [userId, "bob"]) {
    db.users.insertInvitation({
      id,
      displayName: id,
      role: id === userId ? "owner" : "user",
      createdBy: "test",
      timestamp,
    });
    db.serviceAccounts.insert({
      id,
      name: id,
      ownerUserId: id,
      clientType: "mcp",
      timestamp,
    });
  }
  const key = issue(userId);
  const identity = apiKeys.authenticate(key.apiKey, undefined, {
    recordUsage: false,
  });
  const sourceId = "source_" + "a".repeat(32);
  db.sources.insertReserved({
    id: sourceId,
    ownerUserId: userId,
    size: 1,
    sha256: sha256Hex("x"),
    storageKey: "source.zip",
    timestamp,
    expiresAt: new Date(start + 3600000).toISOString(),
  });
  db.sources.transition(sourceId, ["reserved"], "ready", timestamp, {
    paths_json: JSON.stringify(["main.tex"]),
  });
  const request = { reference: reference(), digest: sha256Hex("plan") };
  const requestId = randomUUID();
  const deadline = start + 60000;
  const readableUntil = deadline + 60000;
  const op: LocalFontOperation = {
    connectionId: "original",
    authorization: "Bearer " + key.apiKey,
    planDigest: request.digest,
    deadline,
    request: {
      actor: { type: "service_account", userId, id: identity.serviceAccountId },
      ownerUserId: userId,
      scope: "private",
      thirdParty: false,
      policy: "confirm",
      engine: "lualatex",
      input: { sourceId, entrypoint: "main.tex", engine: "lualatex" },
      selected: [],
    },
  };
  const controller = new AbortController();
  const begin = bindLocalPersonalFontPreparation({
    database: db,
    peppers,
    activePepperId: "v1",
    storageRoot: root,
    sourceLimits: DEFAULT_RESOURCE_LIMITS,
    maxUserStorageBytes: 1024 ** 2,
    current: () => op,
    signal: controller.signal,
  });
  const final = begin();
  function write(id = requestId, ref = request.reference) {
    db.raw.prepare("INSERT INTO test_registrations VALUES (?)").run(id);
    db.raw
      .prepare(
        "INSERT INTO test_results VALUES (?,?,?,?,?,?,?,?,'private',0,'committed',?)",
      )
      .run(
        id,
        sha256Hex(ref),
        request.digest,
        userId,
        identity.serviceAccountId,
        key.id,
        identity.userSecurityVersion,
        identity.serviceAccountSecurityVersion,
        readableUntil,
      );
  }
  function commit(pause?: () => void) {
    db.transaction(() => {
      final(db);
      pause?.();
      write();
    });
  }
  function read(
    token = key.apiKey,
    query: unknown = request,
    database = reader,
  ) {
    return readLocalFontPreparationResult({
      database,
      peppers,
      activePepperId: "v1",
      authorization: "Bearer " + token,
      request: query,
      readReceipt(store, hash) {
        const row = store.raw
          .prepare(
            `SELECT referenceHash,digest,ownerUserId,serviceAccountId,apiKeyId,
          userSecurityVersion,serviceAccountSecurityVersion,scope,thirdParty,state,readableUntil
          FROM test_results WHERE referenceHash=?`,
          )
          .get(hash);
        return row && { ...row, thirdParty: row.thirdParty !== 0 };
      },
    });
  }
  const registrations = () =>
    reader.raw.prepare("SELECT count(*) AS n FROM test_registrations").get()?.n;
  return {
    db,
    reader,
    clock,
    deadline,
    readableUntil,
    request,
    issue,
    key,
    keys,
    owner,
    read,
    begin,
    commit,
    write,
    controller,
    reconnect,
    restart,
    registrations,
  };
}

it("keeps a paused final check unknown across expiry until the original transaction commits", () => {
  const f = fixture();
  f.clock.mockReturnValue(f.deadline - 1);
  expect(f.read()).toBe("unknown");
  f.commit(() => {
    f.controller.abort();
    expect(
      observeLocalFontPreparationResult({
        status: "unknown",
        reason: "cancelled",
      }),
    ).toBe("unknown");
    expect(f.read()).toBe("unknown");
    f.clock.mockReturnValue(f.deadline + 1000);
    f.reconnect();
    expect(f.read()).toBe("unknown");
    expect(f.registrations()).toBe(0);
  });
  // Drop the reply. Only a fresh authenticated read observes the commit.
  expect(observeLocalFontPreparationResult(undefined)).toBe("unknown");
  f.reconnect();
  expect(observeLocalFontPreparationResult(f.read())).toBe("committed");
  expect(f.begin).toThrow();
  expect(() => f.commit()).toThrow();
  expect(() =>
    f.db.transaction(() => f.write(undefined, reference())),
  ).toThrow();
  expect(() => f.db.transaction(() => f.write(randomUUID()))).toThrow();
  f.restart();
  expect(f.read()).toBe("committed");
  expect(f.read()).toBe("committed");
  expect(f.registrations()).toBe(1);
  f.clock.mockReturnValue(f.readableUntil);
  expect(f.read()).toBe("unknown");
  expect(f.registrations()).toBe(1);
});

it("never treats an unpublished inspection as registration", () => {
  expect(
    observeLocalFontPreparationResult({
      status: "attempted",
      publication: "unpublished",
    }),
  ).toBe("unknown");
});

it("cannot read uncommitted writes or recover an interrupted commit after restart", () => {
  const f = fixture();
  expect(() =>
    f.commit(() => {
      f.write();
      expect(f.read()).toBe("unknown");
      expect(f.read(undefined, undefined, f.db)).toBe("unknown");
      throw new Error("API stopped");
    }),
  ).toThrow("API stopped");
  f.restart();
  expect(f.read()).toBe("unknown");
  expect(f.registrations()).toBe(0);
});

it("does not extend the plan when expiry precedes the last check", () => {
  const f = fixture();
  f.clock.mockReturnValue(f.deadline);
  expect(() => f.commit()).toThrow();
  expect(f.read()).toBe("unknown");
  expect(f.registrations()).toBe(0);
});

it("does not disclose another user's result or accept another key, plan or stale snapshot", () => {
  const f = fixture();
  f.commit();
  const other = f.issue("bob").apiKey;
  const missing = { ...f.request, reference: reference() };
  expect(f.read(other)).toBe("unknown");
  expect(f.read(other, missing)).toBe(f.read(other));
  expect(f.read(undefined, missing)).toBe("unknown");
  expect(f.read(f.issue("alice").apiKey)).toBe("unknown");
  expect(f.read(undefined, { ...f.request, digest: sha256Hex("other") })).toBe(
    "unknown",
  );
  expect(f.reader.readSnapshot(() => f.read())).toBe("unknown");
  expect(f.read()).toBe("committed");
  expect(f.db.apiKeys.get(f.key.id)?.last_used_at).toBeNull();
  const next = f.keys.rotate(f.owner, f.key.id);
  expect(f.read(next.apiKey)).toBe("unknown");
  expect(f.read()).toBe("unknown");
});

it.each([
  "UPDATE api_keys SET scopes_json='[]'",
  "UPDATE api_keys SET expires_at='2000-01-01T00:00:00.000Z'",
  "UPDATE api_keys SET revoked_at='2000-01-01T00:00:00.000Z'",
  "UPDATE users SET security_version=security_version+1",
  "UPDATE service_accounts SET security_version=security_version+1",
  "UPDATE service_accounts SET status='disabled'",
  "UPDATE users SET status='disabled'",
  "UPDATE test_results SET state='consumed'",
  "UPDATE test_results SET state='attempted'",
  "UPDATE test_results SET scope='shared'",
  "UPDATE test_results SET thirdParty=1",
  "DROP TABLE test_results",
])("returns only unknown after %s", (sql) => {
  const f = fixture();
  f.commit();
  expect(f.read()).toBe("committed");
  f.db.raw.exec(sql);
  f.reconnect();
  expect(f.read()).toBe("unknown");
  expect(f.registrations()).toBe(1);
});
