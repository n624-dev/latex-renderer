import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { ApiKeyService } from "@latex-renderer/auth";
import { RendererDatabase } from "@latex-renderer/database";
import {
  DEFAULT_RESOURCE_LIMITS,
  nowIso,
  sha256Hex,
} from "@latex-renderer/shared";
import { AdminApiKeysService } from "../apps/admin-api/src/services/api-keys.js";
import { createLocalFontLifetimes } from "../apps/internal-api/src/local-font-lifetime.js";
import { startLocalFontRenewal } from "../apps/mcp-server/src/local-font-renewal.js";
import {
  bindLocalPersonalFontPreparation,
  type LocalFontOperation,
} from "../apps/internal-api/src/local-personal-font-preparation.js";
import { localFontPreparationTiming } from "../packages/contracts/src/font-preparation.js";
import { localFontPreparationScopes } from "../packages/contracts/src/index.js";
import { defined } from "./helpers/assert-defined.js";
import { registration } from "./helpers/font-evidence.js";

const userId = "alice";
const owner = { type: "user", userId, id: userId, role: "owner" } as const;
const account = "local";
const sourceId = "source_" + "a".repeat(32);
const forbidden = expect.objectContaining({ code: "FORBIDDEN" }) as Error;
type FinalCheck = ReturnType<
  ReturnType<typeof bindLocalPersonalFontPreparation>
>;

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "local-font-check-"));
  const path = join(root, "renderer.db");
  const db = new RendererDatabase(path);
  const peer = new RendererDatabase(path);
  onTestFinished(() => {
    peer.close();
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  db.migrate();
  db.raw.exec(`
    PRAGMA busy_timeout=0;
    CREATE TABLE test_commits(id INTEGER PRIMARY KEY);
    CREATE TRIGGER reject_usage BEFORE UPDATE OF last_used_at ON api_keys
    BEGIN SELECT RAISE(ABORT,'Unexpected key usage write'); END;
  `);
  peer.raw.exec("PRAGMA busy_timeout=0");
  const timestamp = nowIso();
  for (const id of [userId, "bob"])
    db.users.insertInvitation({
      id,
      displayName: id,
      role: id === userId ? "owner" : "user",
      createdBy: "test",
      timestamp,
    });
  for (const id of [account, "second"])
    db.serviceAccounts.insert({
      id,
      name: id,
      ownerUserId: userId,
      clientType: "mcp",
      timestamp,
    });
  const peppers = new Map([["v1", Buffer.alloc(32, 7)]]);
  const keys = new AdminApiKeysService({
    database: peer,
    apiKeys: new ApiKeyService(peer, peppers, "v1"),
  });
  const key = keys.create(owner, account, {
    name: "test",
    scopes: [...localFontPreparationScopes],
  });
  db.sources.insertReserved({
    id: sourceId,
    ownerUserId: userId,
    size: 1,
    sha256: sha256Hex("x"),
    storageKey: "source.zip",
    timestamp,
    expiresAt: new Date(Date.now() + 3600000).toISOString(),
  });
  db.sources.transition(sourceId, ["reserved"], "ready", timestamp, {
    paths_json: JSON.stringify(["main.tex", "other.tex"]),
  });
  function file(digit: string, user = userId) {
    const row = registration(digit, user);
    row.filename = digit + ".ttf";
    row.faces = row.faces.replaceAll("Test", "Test" + digit);
    peer.fonts.reserve(row);
    peer.fonts.finish(row.id, "ready");
    return { id: row.id, output: { sha256: row.sha256, size: row.size } };
  }
  const first = file("1"),
    second = file("2");
  const input = {
    sourceId,
    entrypoint: "main.tex",
    engine: "lualatex" as const,
    fontIds: [first.id, second.id],
  };
  const op: LocalFontOperation = {
    authorization: "Bearer " + key.apiKey,
    connectionId: "connection",
    planDigest: sha256Hex("plan"),
    deadline: Date.now() + 60000,
    request: {
      actor: { type: "service_account", userId, id: account },
      ownerUserId: userId,
      scope: "private",
      thirdParty: false,
      policy: "confirm",
      engine: input.engine,
      input,
      selected: [first, second],
    },
  };
  const controller = new AbortController();
  const locks: boolean[] = [];
  const live = { current: (): LocalFontOperation | undefined => op };
  const settings = {
    database: db,
    peppers,
    activePepperId: "v1",
    storageRoot: root,
    maxUserStorageBytes: 1024 ** 2,
    sourceLimits: DEFAULT_RESOURCE_LIMITS,
  };
  const bind = () =>
    bindLocalPersonalFontPreparation({
      ...settings,
      signal: controller.signal,
      current() {
        locks.push(db.inWriteTransaction);
        return live.current();
      },
    });
  const receipts = () => peer.raw.prepare("SELECT id FROM test_commits").all();
  function commit(check: FinalCheck, store = db) {
    store.transaction(() => {
      store.raw.exec("INSERT INTO test_commits DEFAULT VALUES");
      check(store);
    });
  }
  // The same change falls before acquisition for one preview and between
  // acquisition and the final transaction for a second, independent preview.
  function reject(change: () => void, error = forbidden) {
    const pending = bind();
    const final = bind()();
    change();
    expect(pending).toThrow(error);
    expect(() => commit(final)).toThrow(error);
    expect(receipts()).toEqual([]);
  }
  return {
    settings,
    db,
    peer,
    key,
    keys,
    file,
    first,
    second,
    op,
    live,
    controller,
    locks,
    bind,
    commit,
    receipts,
    reject,
  };
}

it("rechecks without recording key usage and keeps the write lock through the single receipt", () => {
  const f = fixture();
  const begin = f.bind();
  const final = begin();
  expect(f.receipts()).toEqual([]);
  f.peer.raw.exec("BEGIN IMMEDIATE; ROLLBACK");
  f.db.transaction(() => {
    f.db.raw.exec("INSERT INTO test_commits DEFAULT VALUES");
    final(f.db);
    expect(f.receipts()).toEqual([]);
    expect(() => f.peer.apiKeys.revoke(f.key.id, nowIso())).toThrow(/locked/);
  });
  expect(f.locks).toEqual([false, true, true]);
  expect(begin).toThrow(forbidden);
  expect(() => f.commit(final)).toThrow(forbidden);
  expect(f.receipts()).toEqual([{ id: 1 }]);
  expect(defined(f.peer.apiKeys.get(f.key.id)).last_used_at).toBeNull();
});

it("rejects revocation from another connection at both boundaries", () => {
  const f = fixture();
  f.reject(() => f.keys.revoke(owner, f.key.id));
});

it("sees a revocation visible only on the original writer and rolls back both writes", () => {
  const f = fixture();
  const final = f.bind()();
  expect(() =>
    f.db.transaction(() => {
      f.db.raw.exec("INSERT INTO test_commits DEFAULT VALUES");
      expect(f.db.apiKeys.revoke(f.key.id, nowIso())).toBe(1);
      expect(defined(f.peer.apiKeys.get(f.key.id)).revoked_at).toBeNull();
      final(f.db);
    }),
  ).toThrow(forbidden);
  expect(defined(f.db.apiKeys.get(f.key.id)).revoked_at).toBeNull();
  expect(() => f.commit(final)).toThrow(forbidden);
  expect(f.receipts()).toEqual([]);
});

it("does not follow a valid rotation successor of the same account", () => {
  const f = fixture();
  f.reject(() => {
    const next = f.keys.rotate(owner, f.key.id);
    expect(f.peer.apiKeys.matchesJobOwner(f.key.id, next.id)).toBe(true);
    f.op.authorization = "Bearer " + next.apiKey;
  });
  expect(f.bind).not.toThrow();
});

it.each(localFontPreparationScopes)(
  "preserves the existing missing-scope guidance for %s",
  (missing) => {
    const f = fixture();
    f.reject(
      () => {
        const reduced = localFontPreparationScopes.filter(
          (scope) => scope !== missing,
        );
        f.peer.raw
          .prepare("UPDATE api_keys SET scopes_json=? WHERE id=?")
          .run(JSON.stringify(reduced), f.key.id);
      },
      expect.objectContaining({
        code: "INSUFFICIENT_SCOPE",
        status: 403,
        details: expect.objectContaining({
          missingScopes: [missing],
        }) as unknown,
      }) as Error,
    );
  },
);

it.each([
  "UPDATE users SET security_version=security_version+1 WHERE id='alice'",
  "UPDATE service_accounts SET security_version=security_version+1 WHERE id='local'",
  "UPDATE users SET status='disabled' WHERE id='alice'",
  "UPDATE service_accounts SET status='disabled' WHERE id='local'",
  "UPDATE api_keys SET service_account_id='second'",
  "UPDATE api_keys SET expires_at='2000-01-01T00:00:00.000Z'",
  "UPDATE sources SET owner_user_id='bob'",
])("refuses a committed change on the peer connection: %s", (sql) => {
  const f = fixture();
  f.reject(() => expect(f.peer.raw.prepare(sql).run().changes).toBe(1));
});

it("requires a verifiable key expiry and a live confirmation deadline even for a fresh preview", () => {
  const f = fixture();
  const deadline = f.op.deadline;
  f.op.deadline = Date.now() - 1;
  expect(f.bind).toThrow(forbidden);
  f.op.deadline = deadline;
  f.reject(() => f.peer.raw.exec("UPDATE api_keys SET expires_at='unknown'"));
  expect(f.bind).toThrow(forbidden);
});

it("checks even the second selected registration when it becomes shared", () => {
  const f = fixture();
  f.reject(() => {
    f.peer.raw
      .prepare("UPDATE font_versions SET scope='shared' WHERE id=?")
      .run(f.second.id);
  });
  expect(f.bind).toThrow(forbidden);
});

it("refuses another owner's registration with the same output", () => {
  const f = fixture();
  f.reject(() => {
    const foreign = f.file("3", "bob");
    expect(foreign.output).toEqual(f.second.output);
    f.op.request.selected = [f.first, foreign];
    f.op.request.input = {
      sourceId,
      engine: "lualatex",
      entrypoint: "main.tex",
      fontIds: [f.first.id, foreign.id],
    };
  });
  expect(f.bind).toThrow(forbidden);
});

it("binds the original connection, plan and complete server target", () => {
  const f = fixture();
  const original = structuredClone(f.op);
  for (const change of [
    () => (f.op.connectionId = "replacement"),
    () => (f.op.planDigest = sha256Hex("other")),
    () => (f.op.request.ownerUserId = "bob"),
    () => (f.op.request.scope = "shared"),
    () => (f.op.request.thirdParty = true),
    () => (f.op.request.selected = [f.first]),
    () => Object.assign(f.op.request.input, { entrypoint: "other.tex" }),
  ]) {
    f.reject(change);
    Object.assign(f.op, structuredClone(original));
  }
  f.reject(() => f.controller.abort());
});

it("rejects a lost or unreadable operation without leaking its error", () => {
  const f = fixture();
  f.reject(() => {
    f.live.current = () => undefined;
  });
  f.live.current = () => f.op;
  f.reject(
    () => {
      f.live.current = () => {
        throw new Error(f.op.authorization);
      };
    },
    expect.objectContaining({
      code: "FORBIDDEN",
      message: "Personal font access denied",
    }) as Error,
  );
});

it("does not fall back to a read when acquisition cannot take the lock", () => {
  const f = fixture();
  const begin = f.bind();
  f.peer.transaction(() => expect(begin).toThrow(forbidden));
  expect(begin).toThrow(forbidden);
  expect(f.receipts()).toEqual([]);
});

it("rejects another writer, deferred snapshots and checks outside the originating transaction", () => {
  const f = fixture();
  const pending = f.bind();
  const wrong = f.bind()();
  const idle = f.bind()();
  const stale = f.bind()();
  expect(() => f.commit(wrong, f.peer)).toThrow(forbidden);
  expect(() => idle(f.db)).toThrow(forbidden);
  f.db.readSnapshot(() => {
    expect(defined(f.db.apiKeys.get(f.key.id)).revoked_at).toBeNull();
    f.keys.revoke(owner, f.key.id);
    expect(defined(f.db.apiKeys.get(f.key.id)).revoked_at).toBeNull();
    expect(f.bind).toThrow(forbidden);
    expect(pending).toThrow(forbidden);
    expect(() => stale(f.db)).toThrow(forbidden);
  });
  expect(() => f.commit(stale)).toThrow(forbidden);
  expect(f.receipts()).toEqual([]);
});

const { renewEveryMs, lifetimeMs } = localFontPreparationTiming;

function lifetimeFixture() {
  vi.useFakeTimers();
  const start = Date.now();
  const f = fixture();
  const api = createLocalFontLifetimes(f.settings);
  const connection = api.connect();
  const observed: { preparationId?: string } = {};
  onTestFinished(() => {
    api.dispose();
    vi.useRealTimers();
  });

  function prepare(origin = connection) {
    const preview = new AbortController();
    const confirmation = new AbortController();
    const { authorization } = f.op;
    const operation = origin.prepare(
      authorization,
      preview.signal,
      (preparationId) => {
        f.locks.push(f.db.inWriteTransaction);
        const value = f.live.current();
        if (value)
          return {
            ...value,
            preparationId: observed.preparationId ?? preparationId,
          };
      },
    );
    const proof = { ...operation.ticket, authorization };
    const renew = (sequence = 1) => api.renew({ ...proof, sequence });
    const begin = (request = proof) =>
      operation.begin(request, confirmation.signal);
    return {
      ...operation,
      preview,
      confirmation,
      proof,
      renew,
      begin,
      acquire() {
        const final = begin();
        return (db: RendererDatabase) => final(db, proof);
      },
    };
  }
  function waiting() {
    const operation = prepare();
    operation.previewDelivered();
    return operation;
  }
  return {
    ...f,
    api,
    connection,
    observed,
    prepare,
    waiting,
    at: (ms: number) => vi.setSystemTime(start + ms),
  };
}

it("keeps one delivered preview across request completion and renews through acquisition", async () => {
  expect(localFontPreparationTiming).toEqual({
    renewEveryMs: 5000,
    lifetimeMs: 15000,
  });
  const f = lifetimeFixture();
  const op = f.waiting();
  expect(op.ticket.connectionId).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(Object.keys(op.ticket).sort()).toEqual([
    "connectionId",
    "planDigest",
    "preparationId",
  ]);
  op.preview.abort();
  const send = vi.fn((sequence: number) => {
    op.renew(sequence);
    return Promise.resolve();
  });
  const client = startLocalFontRenewal(op.signal, send);
  await vi.advanceTimersByTimeAsync(renewEveryMs - 1);
  expect(send).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(send).toHaveBeenCalledWith(1, client.signal);
  const final = op.acquire();
  expect(op.begin).toThrow(forbidden);
  await vi.advanceTimersByTimeAsync(lifetimeMs);
  expect(send).toHaveBeenCalledTimes(4);
  f.commit(final);
  client.finish();
  expect(f.locks).toEqual([false, false, true, false, false, false, true]);
  expect(f.receipts()).toEqual([{ id: 1 }]);
  expect(op.renew).toThrow(forbidden);
  expect(() => f.commit(final)).toThrow(forbidden);
  expect(f.receipts()).toEqual([{ id: 1 }]);
  expect(vi.getTimerCount()).toBe(0);
});

it("never overlaps updates or retries a failed renewal", async () => {
  const f = lifetimeFixture();
  const op = f.waiting();
  const send = vi.fn(
    () =>
      new Promise<void>((_, reject) => {
        setTimeout(
          () => reject(new Error("delivery failed")),
          renewEveryMs + 1,
        );
      }),
  );
  const client = startLocalFontRenewal(op.signal, send);
  await vi.advanceTimersByTimeAsync(2 * renewEveryMs);
  expect(send).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1);
  expect(client.signal.aborted).toBe(true);
  expect(op.signal.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(renewEveryMs);
  expect(op.signal.aborted).toBe(true);
  expect(send).toHaveBeenCalledOnce();
  expect(op.renew).toThrow(forbidden);
});

it("isolates the exact connection, operation, plan and actual bearer even for the same owner", () => {
  const f = lifetimeFixture();
  const a = f.waiting();
  const b = f.waiting();
  expect(a.ticket.preparationId).not.toBe(b.ticket.preparationId);
  const other = f.api.connect();
  expect(other.connectionId).not.toBe(a.ticket.connectionId);
  const second = f.keys.create(owner, account, {
    name: "second",
    scopes: [...localFontPreparationScopes],
  });
  f.at(renewEveryMs);
  for (const mismatch of [
    { connectionId: other.connectionId },
    { preparationId: "missing" },
    { planDigest: sha256Hex("other") },
    { authorization: "Bearer " + second.apiKey },
    { authorization: "" },
  ]) {
    const request = { ...a.proof, ...mismatch };
    expect(() => f.api.renew({ ...request, sequence: 1 })).toThrow(forbidden);
    expect(() => a.begin(request)).toThrow(forbidden);
  }
  b.renew();
  f.at(lifetimeMs);
  expect(a.begin).toThrow(forbidden);
  f.commit(b.acquire());
  expect(f.receipts()).toEqual([{ id: 1 }]);
});

it("refuses skipped or replayed updates without extending the last valid lease", () => {
  const f = lifetimeFixture();
  const op = f.waiting();
  f.at(lifetimeMs - 1);
  op.renew();
  f.at(lifetimeMs + renewEveryMs);
  expect(() => op.renew(1)).toThrow(forbidden);
  expect(() => op.renew(3)).toThrow(forbidden);
  f.at(2 * lifetimeMs - 1);
  expect(() => op.renew(2)).toThrow(forbidden);
  expect(op.begin).toThrow(forbidden);
});

it.each(["renew", "begin", "final"] as const)(
  "expires at equality even before the timer fires at %s",
  (step) => {
    const f = lifetimeFixture();
    const op = f.waiting();
    const final = step === "final" ? op.acquire() : undefined;
    f.at(lifetimeMs);
    const attempt = final
      ? () => f.commit(final)
      : step === "begin"
        ? op.begin
        : op.renew;
    expect(attempt).toThrow(forbidden);
    expect(op.signal.aborted).toBe(true);
    expect(op.renew).toThrow(forbidden);
    expect(f.receipts()).toEqual([]);
  },
);

it("caps every renewal at the original deadline including during acquisition", () => {
  const f = lifetimeFixture();
  f.op.deadline = Date.now() + lifetimeMs + 1;
  const a = f.waiting();
  const b = f.waiting();
  f.at(renewEveryMs);
  a.renew();
  const final = b.acquire();
  b.renew();
  f.at(lifetimeMs);
  f.commit(a.acquire());
  f.at(lifetimeMs + 1);
  expect(() => f.commit(final)).toThrow(forbidden);
  expect(() => b.renew(2)).toThrow(forbidden);
  expect(f.receipts()).toEqual([{ id: 1 }]);
});

it("charges elapsed time against the original plan even when observed wall time stalls", () => {
  const f = lifetimeFixture();
  f.op.deadline = Date.now() + 2 * renewEveryMs;
  const op = f.waiting();
  vi.advanceTimersByTime(renewEveryMs);
  f.at(0);
  op.renew();
  vi.advanceTimersByTime(renewEveryMs);
  expect(op.signal.aborted).toBe(true);
  expect(op.begin).toThrow(forbidden);
});

it("stops all original operations after a clock rollback even when wall time recovers", () => {
  const f = lifetimeFixture();
  const a = f.waiting();
  const b = f.waiting();
  const final = b.acquire();
  f.at(renewEveryMs);
  a.renew();
  f.at(renewEveryMs - 1);
  expect(() => f.commit(final)).toThrow(forbidden);
  f.at(renewEveryMs + 1);
  expect(() => a.renew(2)).toThrow(forbidden);
  expect(a.begin).toThrow(forbidden);
  expect(f.api.connect).toThrow(forbidden);
  expect(f.receipts()).toEqual([]);
});

it("separates delivery failure, individual cancellation and loss of the whole connection", () => {
  const f = lifetimeFixture();
  const pending = f.prepare();
  expect(pending.begin).toThrow(forbidden);
  expect(pending.renew).toThrow(forbidden);
  pending.preview.abort();
  expect(pending.previewDelivered).toThrow(forbidden);
  const a = f.waiting();
  const b = f.waiting();
  const c = f.waiting();
  a.cancel();
  expect(a.renew).toThrow(forbidden);
  expect(a.begin).toThrow(forbidden);
  b.renew();
  const final = c.acquire();
  f.connection.disconnect();
  expect(b.signal.aborted).toBe(true);
  expect(c.signal.aborted).toBe(true);
  expect(() => b.renew(2)).toThrow(forbidden);
  expect(() => f.commit(final)).toThrow(forbidden);
  expect(f.prepare).toThrow(forbidden);
  const next = f.prepare(f.api.connect());
  next.previewDelivered();
  expect(() => next.begin(b.proof)).toThrow(forbidden);
  expect(() =>
    f.api.renew({
      ...b.proof,
      connectionId: next.ticket.connectionId,
      sequence: 2,
    }),
  ).toThrow(forbidden);
  expect(f.receipts()).toEqual([]);
});

it("starts empty on restart and fences old handles even before expiry", () => {
  const f = lifetimeFixture();
  const op = f.waiting();
  const pending = f.waiting();
  op.renew();
  const final = op.acquire();
  f.api.dispose();
  expect(pending.begin).toThrow(forbidden);
  expect(pending.renew).toThrow(forbidden);
  const restarted = createLocalFontLifetimes(f.settings);
  expect(restarted.connect().connectionId).not.toBe(op.ticket.connectionId);
  expect(() => restarted.renew({ ...op.proof, sequence: 2 })).toThrow(
    forbidden,
  );
  expect(() => op.renew(2)).toThrow(forbidden);
  expect(() => f.commit(final)).toThrow(forbidden);
  expect(f.receipts()).toEqual([]);
});

it("requires the live server observation to identify this exact preparation", () => {
  const f = lifetimeFixture();
  const a = f.waiting();
  const b = f.waiting();
  const c = f.waiting();
  const final = c.acquire();
  f.observed.preparationId = f.waiting().ticket.preparationId;
  expect(f.prepare).toThrow(forbidden);
  expect(a.renew).toThrow(forbidden);
  expect(b.begin).toThrow(forbidden);
  expect(() => f.commit(final)).toThrow(forbidden);
  expect(f.receipts()).toEqual([]);
});

it.each(["renew", "acquire"] as const)(
  "cannot cross the lease deadline during %s",
  (step) => {
    const f = lifetimeFixture();
    const op = f.waiting();
    f.at(lifetimeMs - 1);
    f.live.current = () => {
      f.at(lifetimeMs);
      return f.op;
    };
    expect(step === "renew" ? op.renew : op.begin).toThrow(forbidden);
    expect(op.signal.aborted).toBe(true);
    expect(op.renew).toThrow(forbidden);
  },
);

it("stops a cancelled confirmation before acquisition and during its live read", () => {
  const f = lifetimeFixture();
  const a = f.waiting();
  const b = f.waiting();
  a.confirmation.abort();
  expect(a.begin).toThrow(forbidden);
  f.live.current = () => {
    b.confirmation.abort();
    return f.op;
  };
  expect(b.begin).toThrow(forbidden);
  expect(a.renew).toThrow(forbidden);
  expect(b.renew).toThrow(forbidden);
  expect(f.receipts()).toEqual([]);
});

it.each(localFontPreparationScopes)(
  "checks %s on renewal and never restores a failed operation",
  (missing) => {
    const f = lifetimeFixture();
    const op = f.waiting();
    const scopes = f.peer.raw.prepare(
      "UPDATE api_keys SET scopes_json=? WHERE id=?",
    );
    scopes.run(
      JSON.stringify(
        localFontPreparationScopes.filter((scope) => scope !== missing),
      ),
      f.key.id,
    );
    expect(op.renew).toThrow(
      expect.objectContaining({
        code: "INSUFFICIENT_SCOPE",
        details: expect.objectContaining({
          missingScopes: [missing],
        }) as unknown,
      }) as Error,
    );
    scopes.run(JSON.stringify(localFontPreparationScopes), f.key.id);
    expect(op.renew).toThrow(forbidden);
    expect(op.begin).toThrow(forbidden);
  },
);

it.each([
  "UPDATE users SET security_version=security_version+1 WHERE id='alice'",
  "UPDATE service_accounts SET security_version=security_version+1 WHERE id='local'",
  "UPDATE api_keys SET service_account_id='second'",
  "UPDATE api_keys SET revoked_at='2020-01-01T00:00:00.000Z'",
  "UPDATE sources SET owner_user_id='bob'",
  "UPDATE font_versions SET scope='shared'",
])(
  "rechecks the original grant and ownership at all three boundaries: %s",
  (sql) => {
    const f = lifetimeFixture();
    const updating = f.waiting();
    const waiting = f.waiting();
    const final = f.waiting().acquire();
    f.peer.raw.exec(sql);
    expect(updating.renew).toThrow(forbidden);
    expect(waiting.begin).toThrow(forbidden);
    expect(() => f.commit(final)).toThrow(forbidden);
    expect(f.receipts()).toEqual([]);
  },
);

it("does not replace the live plan, its deadline or a missing observation", () => {
  const f = lifetimeFixture();
  const original = { ...f.op };
  for (const change of [
    () => {
      f.op.planDigest = sha256Hex("another");
    },
    () => {
      f.op.deadline += 1;
    },
    () => {
      f.live.current = () => undefined;
    },
  ]) {
    const op = f.waiting();
    change();
    expect(op.renew).toThrow(forbidden);
    Object.assign(f.op, original);
    f.live.current = () => f.op;
    expect(op.renew).toThrow(forbidden);
    expect(op.begin).toThrow(forbidden);
  }
});

it.each(["cancel", "expire", "revoke", "disconnect"] as const)(
  "rolls back on %s during the final write check",
  (fault) => {
    const f = lifetimeFixture();
    const op = f.waiting();
    const final = op.acquire();
    f.live.current = () => {
      expect(f.db.inWriteTransaction).toBe(true);
      if (fault === "cancel") op.confirmation.abort();
      if (fault === "disconnect") f.connection.disconnect();
      if (fault === "expire") f.at(lifetimeMs);
      if (fault === "revoke") f.db.apiKeys.revoke(f.key.id, nowIso());
      return f.op;
    };
    expect(() => f.commit(final)).toThrow(forbidden);
    expect(f.locks).toEqual([false, true, true]);
    expect(defined(f.db.apiKeys.get(f.key.id)).revoked_at).toBeNull();
    expect(f.receipts()).toEqual([]);
    expect(op.renew).toThrow(forbidden);
    expect(op.responseLost()).toBeUndefined();
  },
);

it("rejects another writer and a substituted operation inside the transaction", () => {
  const f = lifetimeFixture();
  const wrong = f.waiting().acquire();
  expect(() => f.commit(wrong, f.peer)).toThrow(forbidden);
  const a = f.waiting();
  const b = f.waiting();
  const final = a.begin();
  expect(() => f.commit((db) => final(db, b.proof))).toThrow(forbidden);
  expect(() => f.commit((db) => final(db, a.proof))).toThrow(forbidden);
  expect(f.receipts()).toEqual([]);
});

it("keeps the lookup indeterminate even if a later write rolls back", () => {
  const f = lifetimeFixture();
  const op = f.waiting();
  const final = op.acquire();
  expect(() =>
    f.commit((db) => {
      final(db);
      throw new Error("receipt failed");
    }),
  ).toThrow("receipt failed");
  expect(op.responseLost()?.status).toBe("unknown");
  expect(() => f.commit(final)).toThrow(forbidden);
  expect(f.receipts()).toEqual([]);
});

it("hands off only an unknown outcome if the connection stops just after the final check", () => {
  const f = lifetimeFixture();
  const op = f.waiting();
  const final = op.acquire();
  f.commit((db) => {
    final(db);
    f.connection.disconnect();
  });
  f.api.dispose();
  expect(op.responseLost()).toEqual({
    status: "unknown",
    lookup: {
      userId,
      preparationId: op.ticket.preparationId,
      planDigest: f.op.planDigest,
    },
  });
  expect(op.renew).toThrow(forbidden);
  expect(op.begin).toThrow(forbidden);
  expect(() => f.commit(final)).toThrow(forbidden);
  expect(f.receipts()).toEqual([{ id: 1 }]);
});
