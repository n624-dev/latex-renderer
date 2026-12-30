import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import type { ConnectionAuthorization } from "../apps/public-mcp-gateway/src/connections.js";
import { fontCancellationAfterDisconnect } from "../apps/public-mcp-gateway/src/font-preparation-cancellation.js";
import { trackFontRelay } from "../apps/public-mcp-gateway/src/font-relay-cancellation.js";
import {
  agentFontAvailability,
  fontRelayHeader,
  type FontRelayBinding,
} from "../apps/public-mcp-gateway/src/font-relay-correlation.js";
import {
  createFontRegistrationReplies,
  observeFontRegistration,
  type FontRegistrationBinding,
} from "../apps/remote-mcp/src/font-preparation-receipt.js";
import { defined } from "./helpers/assert-defined.js";

const originalRpcId = randomUUID();
const call = { jsonrpc: "2.0", id: originalRpcId, result: { content: [] } };
const revoke = { revoked: true };
const pending = { started: true, outcome: "unknown" };
const unconfirmed = { started: false, outcome: "unknown" };

function fixture(kind: FontRegistrationBinding["kind"]) {
  const owner: FontRegistrationBinding = {
    kind,
    instanceId: "renderer",
    userId: "alice",
    securityVersion: 1,
    connectionId: "original-connection",
    grantId: "local-grant",
    requestId: randomUUID(),
    operationId: "original-operation",
    apiId: "original-api",
    apiEpoch: randomUUID(),
    planDigest: "a".repeat(64),
    issuedAt: 0,
    deadline: 30_000,
    receiptExpiresAt: 60_000,
  };
  const fields = createFontRegistrationReplies(owner.apiEpoch);
  let now = 1;
  const clock = () => now;
  const dir = mkdtempSync(join(tmpdir(), "font-receipts-"));
  const path = join(dir, "receipts.db");
  const api = new DatabaseSync(path);
  const peer = new DatabaseSync(path);
  onTestFinished(() => {
    peer.close();
    api.close();
    rmSync(dir, { recursive: true, force: true });
  });
  peer.exec("PRAGMA busy_timeout=0");
  // No uniqueness constraint on the effect itself. A replay must not enter it.
  api.exec(`CREATE TABLE attempts (
      operation_id TEXT PRIMARY KEY, request_id TEXT NOT NULL UNIQUE,
      binding TEXT NOT NULL, state TEXT NOT NULL
    ) STRICT;
    CREATE TABLE registrations (operation_id TEXT NOT NULL) STRICT`);

  function start(op = owner) {
    return api
      .prepare(
        `INSERT INTO attempts VALUES (?, ?, ?, 'started')
      ON CONFLICT DO NOTHING`,
      )
      .run(op.operationId, op.requestId, JSON.stringify(op)).changes;
  }
  function read() {
    const row = peer
      .prepare("SELECT binding, state FROM attempts WHERE operation_id=?")
      .get(owner.operationId);
    if (typeof row?.binding !== "string") return;
    return { binding: JSON.parse(row.binding) as unknown, state: row.state };
  }
  function settle(
    db: DatabaseSync,
    state: "committed" | "cancelled-before-commit",
    afterCheck?: () => void,
  ) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const { changes } = db
        .prepare(
          `UPDATE attempts SET state=?
        WHERE operation_id=? AND binding=? AND state='started'`,
        )
        .run(state, owner.operationId, JSON.stringify(owner));
      if (changes === 1 && state === "committed") {
        db.prepare("INSERT INTO registrations VALUES (?)").run(
          owner.operationId,
        );
        if (clock() >= owner.deadline) throw new Error("expired");
        afterCheck?.();
      }
      db.exec("COMMIT");
      return changes;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  return {
    owner,
    fields,
    clock,
    read,
    start,
    setTime: (ms: number) => {
      now = ms;
    },
    register: (afterCheck?: () => void) => settle(api, "committed", afterCheck),
    cancel: () => settle(peer, "cancelled-before-commit"),
    registrations: () => peer.prepare("SELECT * FROM registrations").all(),
    reply: () => fields(owner, read, clock),
    observe: (original: unknown, ...replies: unknown[]) =>
      observeFontRegistration(
        original,
        replies,
        { ...owner, originalRpcId },
        now,
      ),
  };
}

describe.each(["https", "agent"] as const)(
  "offline %s registration replies",
  (kind) => {
    it("omits the extension for legacy peers, missing records and other owners", () => {
      const { owner, fields, read, clock, start, reply, observe } =
        fixture(kind);
      const absent = reply();
      expect(absent).toEqual({});
      expect(start()).toBe(1);
      expect({ ...call, ...fields(undefined, read, clock) }).toStrictEqual(
        call,
      );
      expect({ ...revoke, ...fields(undefined, read, clock) }).toStrictEqual(
        revoke,
      );
      expect(observe(call, revoke)).toEqual(unconfirmed);
      for (const change of [
        { kind: kind === "https" ? "agent" : "https" } as const,
        { instanceId: "other" },
        { userId: "bob" },
        { securityVersion: 2 },
        { connectionId: "reconnected" },
        { grantId: "another-grant" },
        { requestId: randomUUID() },
        { operationId: "other" },
        { apiId: "other" },
        { apiEpoch: randomUUID() },
        { planDigest: "b".repeat(64) },
        { issuedAt: 1 },
        { deadline: 30_001 },
        { receiptExpiresAt: 60_001 },
      ]) {
        expect(fields({ ...owner, ...change }, read, clock)).toStrictEqual(
          absent,
        );
      }
      expect(
        createFontRegistrationReplies(randomUUID())(owner, read, clock),
      ).toEqual(absent);
      expect(
        fields(
          owner,
          () => {
            throw new Error("private");
          },
          clock,
        ),
      ).toEqual(absent);
      expect(
        fields(owner, () => ({ binding: owner, state: "revoked" }), clock),
      ).toEqual(absent);
      expect(fields(owner, () => [read(), read()], clock)).toEqual(absent);
    });

    it("pins an opaque reference only on the original call and rejects conflicting decisions", () => {
      const { start, reply, observe, owner, fields, clock } = fixture(kind);
      start();
      const original = { ...call, ...reply() };
      const first = defined(original.fontRegistration);
      expect(first).toStrictEqual({
        version: 1,
        reference: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) as unknown,
        state: "started",
      });
      const terminal = (binding: FontRegistrationBinding, state: string) => ({
        ...revoke,
        ...fields(binding, () => ({ binding, state }), clock),
      });
      const committed = terminal(owner, "committed");
      const cancelled = terminal(owner, "cancelled-before-commit");
      expect(observe(original)).toEqual(pending);
      expect(observe(original, revoke)).toEqual(pending);
      expect(observe(committed)).toEqual(unconfirmed);
      expect(observe(call, cancelled)).toEqual(unconfirmed);
      expect(observe(original, committed, cancelled)).toEqual(pending);
      expect(observe(original, cancelled, committed)).toEqual(pending);
      for (const change of [
        { requestId: randomUUID() },
        { operationId: "second" },
        { connectionId: "renewed" },
        { grantId: "replacement" },
        { userId: "bob" },
      ]) {
        const other = terminal({ ...owner, ...change }, "committed");
        expect(defined(other.fontRegistration).reference).not.toBe(
          first.reference,
        );
        expect(observe(original, other)).toEqual(pending);
      }
      const result = defined(committed.fontRegistration);
      for (const invalid of [
        undefined,
        null,
        [],
        {},
        { ...result, version: 2 },
        { ...result, reference: owner.operationId },
        { ...result, reference: "x".repeat(43) },
        { ...result, state: "revoked" },
        { ...result, state: undefined },
        { ...result, plan: owner.planDigest },
        { reference: first.reference, state: "committed" },
        { version: 1, state: "cancelled-before-commit" },
      ]) {
        expect(observe({ ...call, fontRegistration: invalid })).toEqual(
          unconfirmed,
        );
        expect(
          observe(original, { ...revoke, fontRegistration: invalid }),
        ).toEqual(pending);
      }
      expect(observe({ ...original, result: { isError: true } })).toEqual(
        unconfirmed,
      );
      expect(observe(original, { ...committed, revoked: false })).toEqual(
        pending,
      );
    });

    it("rejects another call's valid start and decision even if their references agree", () => {
      const f = fixture(kind);
      const retryRpcId = randomUUID();
      const otherCall = { ...call, id: retryRpcId };
      f.start();
      const start = { ...otherCall, ...f.reply() };
      f.register();
      const committed = { ...otherCall, ...f.reply() };
      expect(f.observe(start)).toEqual(unconfirmed);
      expect(f.observe(start, committed)).toEqual(unconfirmed);
      expect(f.observe(committed)).toEqual(unconfirmed);
      expect(f.observe({ ...committed, id: f.owner.requestId })).toEqual(
        unconfirmed,
      );

      const original = { ...start, id: originalRpcId };
      expect(f.observe(original, committed)).toEqual(pending);
      const tracked = { ...f.owner, originalRpcId, retryRpcIds: [retryRpcId] };
      expect(
        observeFontRegistration(committed, [], tracked, f.clock()),
      ).toEqual(unconfirmed);
      expect(
        observeFontRegistration(original, [committed], tracked, f.clock()),
      ).toEqual({
        started: true,
        outcome: "committed",
      });
    });

    it("returns the durable result on replay without a second registration or renewed window", () => {
      const f = fixture(kind);
      expect(f.start()).toBe(1);
      const original = { ...call, ...f.reply() };
      expect(f.register()).toBe(1);
      // Lose the first reply. Retry even with a replacement request or API.
      expect(f.start()).toBe(0);
      expect(
        f.start({
          ...f.owner,
          requestId: randomUUID(),
          apiEpoch: randomUUID(),
        }),
      ).toBe(0);
      expect(f.start({ ...f.owner, operationId: "new" })).toBe(0);
      expect(f.register()).toBe(0);
      expect(f.registrations()).toHaveLength(1);
      const replay = { ...call, ...f.reply() };
      expect(f.observe(original, replay, replay)).toEqual({
        started: true,
        outcome: "committed",
      });
      expect(f.observe(replay)).toEqual({
        started: true,
        outcome: "committed",
      });
      f.setTime(f.owner.receiptExpiresAt);
      expect(f.reply()).toEqual({});
      expect(f.observe(original, replay)).toEqual(unconfirmed);
      expect(f.start()).toBe(0);
    });

    it("cannot undo a cancellation or infer it from expiry and a rolled-back write", () => {
      const f = fixture(kind);
      f.start();
      const original = { ...call, ...f.reply() };
      f.setTime(f.owner.deadline);
      expect(() => f.register()).toThrow("expired");
      expect(f.observe(original, { ...revoke, ...f.reply() })).toEqual(pending);
      expect(f.cancel()).toBe(1);
      expect(f.start()).toBe(0);
      expect(f.register()).toBe(0);
      expect(f.observe(original, { ...revoke, ...f.reply() })).toEqual({
        started: true,
        outcome: "cancelled-before-commit",
      });
      expect(f.registrations()).toHaveLength(0);
    });

    it("reconciles a writer paused after its 29.999 s check and resumed at 31 s", () => {
      const f = fixture(kind);
      f.start();
      const original = { ...call, ...f.reply() };
      f.setTime(29_999);
      expect(
        f.register(() => {
          f.setTime(30_000);
          expect(() => f.cancel()).toThrow(/locked/);
          expect(f.registrations()).toHaveLength(0);
          expect(f.observe(original, { ...revoke, ...f.reply() })).toEqual(
            pending,
          );
          f.setTime(31_000);
        }),
      ).toBe(1);
      expect(f.cancel()).toBe(0);
      expect(f.observe(original, revoke)).toEqual(pending);
      expect(f.observe(original, { ...revoke, ...f.reply() })).toEqual({
        started: true,
        outcome: "committed",
      });
      expect(f.registrations()).toHaveLength(1);
    });
  },
);

describe.each(["https", "agent"] as const)(
  "offline %s disconnect with registration receipts",
  (kind) => {
    const connection: ConnectionAuthorization = {
      id: "consent",
      instanceId: `instance_${"a".repeat(32)}`,
      profileId: "profile",
      transportId: "route",
      localGrantId: "local-grant",
      clientId: null,
      expiresAt: 60_000,
      reauthRequired: false,
      scopes: ["mcp:read", "mcp:fonts:prepare"],
      revokedAt: 30_000,
    };
    async function dispatch(operationId = "one") {
      const f = fixture(kind);
      const { id, instanceId, profileId, transportId, localGrantId } =
        connection;
      const source: FontRelayBinding = {
        kind,
        id,
        instanceId,
        profileId,
        transportId,
        localGrantId,
        operationId,
        connectionId: "a".repeat(32),
      };
      Object.assign(f.owner, {
        instanceId,
        operationId,
        connectionId: source.connectionId,
      });
      const available = { available: true, fontRpc: 1 };
      const controller = new AbortController();
      const relay = defined(
        await trackFontRelay({
          request: {
            version: 1,
            instanceId,
            grant: localGrantId,
            scopes: ["mcp:read", "mcp:fonts:prepare"],
            operation: {
              method: "tools/call",
              name: "prepare_personal_fonts",
              arguments: {},
            },
          },
          current: () => source,
          probe: () =>
            Promise.resolve({
              source,
              reply:
                kind === "https"
                  ? available
                  : agentFontAvailability(
                      available,
                      new Headers({ [fontRelayHeader]: "1" }),
                      source.connectionId,
                    ),
            }),
          signal: controller.signal,
          clock: f.clock,
          issuedAt: f.owner.issuedAt,
          expiresAt: connection.expiresAt,
          receiptExpiresAt: f.owner.receiptExpiresAt,
        }),
      );
      const first = defined(relay.send());
      const rpc = (rpcId = first.request.fontRpcId) => ({
        ...call,
        id: rpcId,
        ...f.reply(),
      });
      expect(f.start()).toBe(1);
      return {
        ...f,
        source,
        relay,
        first,
        rpc,
        controller,
        pin: () => first.accept(source, rpc()),
        reconcile: () => relay.revoked(source, { ...revoke, ...f.reply() }),
      };
    }

    type Session = Awaited<ReturnType<typeof dispatch>>;
    function decision(...sessions: Session[]) {
      const snapshots = sessions.map(({ relay }) => relay.evidence());
      return fontCancellationAfterDisconnect(connection, {
        complete: true,
        attempts: snapshots.flatMap((s) => s.attempts),
        results: snapshots.flatMap((s) => s.results),
      });
    }
    const waiting = {
      state: "cancelling",
      pending: "outcome-unknown",
      adviseOwnerDeletion: false,
    };
    const forwarded = { ...waiting, state: "unchanged" };
    const registered = {
      state: "registered",
      pending: null,
      adviseOwnerDeletion: true,
    };
    const cancelled = {
      state: "cancelled",
      pending: null,
      adviseOwnerDeletion: false,
    };

    it.each(["lost", "legacy", "malformed"])(
      "never replaces a %s original with a retry or revocation",
      async (reason) => {
        const s = await dispatch();
        expect(decision(s)).toEqual(forwarded);
        if (reason === "lost") s.first.end();
        else
          s.first.accept(s.source, {
            ...call,
            id: s.first.request.fontRpcId,
            ...(reason === "legacy"
              ? {}
              : { fontRegistration: { state: "started" } }),
          });
        s.pin();
        expect(s.relay.send()).toBeUndefined();
        expect(s.cancel()).toBe(1);
        s.reconcile();
        expect(decision(s)).toEqual(forwarded);
      },
    );

    it("pins only the original in-flight reply, retaining only opaque evidence", async () => {
      const s = await dispatch();
      const reply = s.rpc();
      for (const key of Object.keys(s.source))
        s.first.accept({ ...s.source, [key]: "other" }, reply);
      s.first.accept(s.source, s.rpc(randomUUID()));
      expect(decision(s)).toEqual(forwarded);
      s.first.accept(s.source, reply);
      const reference = defined(reply.fontRegistration).reference;
      defined(reply.fontRegistration).reference = "changed";
      expect(s.relay.evidence().attempts).toStrictEqual([
        {
          phase: "started",
          destination: {
            ...s.source,
            issuedAt: 0,
            deadline: 30_000,
            receiptExpiresAt: 60_000,
            originalRpcId: s.first.request.fontRpcId,
            reference,
          },
        },
      ]);
      expect(s.cancel()).toBe(1);
      s.pin();
      s.relay.revoked(s.source, s.rpc());
      s.relay.revoked(s.source, revoke);
      expect(decision(s)).toEqual(waiting);
      for (const key of Object.keys(s.source))
        s.relay.revoked(
          { ...s.source, [key]: "other" },
          { ...revoke, ...s.reply() },
        );
      const other = { ...s.owner, userId: "bob" };
      s.relay.revoked(s.source, {
        ...revoke,
        ...s.fields(
          other,
          () => ({ binding: other, state: "committed" }),
          s.clock,
        ),
      });
      expect(decision(s)).toEqual(waiting);
      s.reconcile();
      s.reconcile();
      expect(decision(s)).toEqual(cancelled);
      const conflict = {
        ...revoke,
        ...s.fields(
          s.owner,
          () => ({ binding: s.owner, state: "committed" }),
          s.clock,
        ),
      };
      s.relay.revoked(s.source, conflict);
      s.reconcile();
      expect(decision(s)).toEqual({ ...waiting, adviseOwnerDeletion: true });
    });

    it("keeps a known start after both deadlines even when delivery fails", async () => {
      const s = await dispatch();
      s.pin();
      s.relay.unreachable();
      expect(s.cancel()).toBe(1);
      const late = { ...revoke, ...s.reply() };
      s.setTime(60_000);
      s.relay.revoked(s.source, late);
      s.setTime(1);
      s.relay.revoked(s.source, late);
      expect(decision(s)).toEqual({ ...waiting, pending: "unreachable" });
      expect(
        fontCancellationAfterDisconnect(
          { ...connection, id: "other" },
          {
            complete: true,
            ...s.relay.evidence(),
          },
        ),
      ).toEqual({
        state: "unchanged",
        pending: null,
        adviseOwnerDeletion: false,
      });
    });

    it("requires each concurrent operation and preserves the first commit on replay", async () => {
      const a = await dispatch();
      const b = await dispatch("two");
      a.pin();
      b.pin();
      expect(a.register()).toBe(1);
      const retry = defined(a.relay.send());
      const reference = defined(a.reply().fontRegistration).reference;
      const matches = () =>
        a.relay.matchesRetry(
          retry.request.fontRpcId,
          a.first.request.fontRpcId,
          reference,
        );
      expect(matches()).toBe(true);
      expect(
        a.relay.matchesRetry(
          retry.request.fontRpcId,
          b.first.request.fontRpcId,
          reference,
        ),
      ).toBe(false);
      expect(
        a.relay.matchesRetry(
          retry.request.fontRpcId,
          a.first.request.fontRpcId,
          "other",
        ),
      ).toBe(false);
      expect(retry.request.fontRpcId).not.toBe(a.first.request.fontRpcId);
      expect(a.start()).toBe(0);
      expect(a.register()).toBe(0);
      retry.accept(a.source, a.rpc());
      expect(decision(a, b)).toEqual(waiting);
      retry.accept(a.source, a.rpc(retry.request.fontRpcId));
      expect(matches()).toBe(false);
      expect(a.registrations()).toHaveLength(1);
      b.relay.revoked(b.source, { ...revoke, ...a.reply() });
      expect(decision(a, b)).toEqual({ ...waiting, adviseOwnerDeletion: true });
      expect(b.cancel()).toBe(1);
      b.reconcile();
      expect(decision(a, b)).toEqual(registered);
      const c = await dispatch("three");
      expect(decision(b, c)).toEqual(forwarded);
      expect(c.cancel()).toBe(1);
      c.pin();
      expect(decision(b, c)).toEqual(cancelled);
    });

    it("advises owner deletion only after the paused writer commits at 31 seconds", async () => {
      const s = await dispatch();
      s.pin();
      const late = defined(s.relay.send());
      s.setTime(29_999);
      expect(
        s.register(() => {
          s.setTime(30_000);
          s.controller.abort();
          expect(() => s.cancel()).toThrow(/locked/);
          s.reconcile();
          expect(decision(s)).toEqual(waiting);
          s.setTime(31_000);
        }),
      ).toBe(1);
      late.accept(s.source, s.rpc(late.request.fontRpcId));
      expect(s.relay.send()).toBeUndefined();
      expect(s.cancel()).toBe(0);
      s.relay.revoked(s.source, revoke);
      expect(decision(s)).toEqual(waiting);
      s.reconcile();
      s.setTime(60_000);
      expect(decision(s)).toEqual(registered);
      expect(s.registrations()).toHaveLength(1);
    });
  },
);
