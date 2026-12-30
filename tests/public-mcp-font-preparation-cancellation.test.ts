import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import type { ConnectionAuthorization } from "../apps/public-mcp-gateway/src/connections.js";
import {
  fontCancellationAfterDisconnect,
  fontRegistrationDeadline,
  observeFontRegistrationDeadline,
  type FontCancellationEvidence,
  type FontRegistrationStart,
} from "../apps/public-mcp-gateway/src/font-preparation-cancellation.js";
import { RendererDispatch } from "../apps/public-mcp-gateway/src/renderer-dispatch.js";
import { SqliteConnectionStore } from "../apps/public-mcp-gateway/src/sqlite-connections.js";

const issuedAt = 100_000;
const window = fontRegistrationDeadline({
  issuedAt,
  expiresAt: issuedAt + 60_000,
});
const apiEpoch = "original-api";
function clock(elapsed: number) {
  return {
    apiEpoch,
    wallMs: issuedAt + elapsed,
    continuousMs: 500_000 + elapsed,
    maxSkewMs: 0,
  };
}

describe("one non-renewable public registration window", () => {
  it("caps the original limits before forwarding, even with a live renewed approval", () => {
    const issue = { issuedAt, expiresAt: issuedAt + 7_000 };
    const short = fontRegistrationDeadline(issue);
    issue.expiresAt += 60_000;
    expect(short.deadline).toBe(issuedAt + 7_000);
    expect(observeFontRegistrationDeadline(short, apiEpoch)(clock(7_000))).toBe(
      false,
    );
    expect(window.deadline).toBe(issuedAt + 30_000);
    const check = observeFontRegistrationDeadline(window, apiEpoch);
    let leaseEnd = issuedAt + 15_000;
    for (let elapsed = 5_000; elapsed <= 25_000; elapsed += 5_000) {
      expect(check(clock(elapsed))).toBe(true);
      leaseEnd = issuedAt + elapsed + 15_000;
    }
    expect(leaseEnd).toBeGreaterThan(window.deadline);
    expect(check(clock(29_999))).toBe(true);
    expect(check(clock(30_000))).toBe(false);
    expect(check(clock(1))).toBe(false);
  });

  it("charges transfer delay and subtracts clock uncertainty instead of adding tolerance", () => {
    const check = observeFontRegistrationDeadline(window, apiEpoch);
    const slow = {
      ...clock(29_999),
      wallMs: issuedAt + 27_999,
      maxSkewMs: 2_000,
    };
    expect(check(slow)).toBe(true);
    // Shrinking the bound cannot recover spent time.
    expect(
      check({ ...slow, continuousMs: slow.continuousMs + 1, maxSkewMs: 0 }),
    ).toBe(false);
    for (const first of [
      { ...clock(30_000), wallMs: issuedAt + 28_000, maxSkewMs: 2_000 },
      { ...clock(26_000), wallMs: issuedAt + 28_000, maxSkewMs: 2_000 },
      clock(31_000),
      { ...clock(1), wallMs: issuedAt - 2_001, maxSkewMs: 2_000 },
    ])
      expect(observeFontRegistrationDeadline(window, apiEpoch)(first)).toBe(
        false,
      );
  });

  it("stays closed on restart, suspension past expiry, rollback or loss of a trusted reading", () => {
    const first = clock(100);
    for (const sample of [
      undefined,
      { ...first, apiEpoch: "replacement" },
      { ...first, wallMs: window.deadline },
      { ...first, continuousMs: first.continuousMs + 30_000 },
      { ...first, wallMs: first.wallMs - 1 },
      { ...first, continuousMs: first.continuousMs - 1 },
      { ...first, maxSkewMs: null },
      { ...first, maxSkewMs: -1 },
      { ...first, continuousMs: NaN },
      { ...first, wallMs: Infinity },
    ]) {
      const check = observeFontRegistrationDeadline(window, apiEpoch);
      expect(check(first)).toBe(true);
      expect(check(sample)).toBe(false);
      expect(check(clock(101))).toBe(false);
    }
    expect(
      observeFontRegistrationDeadline(
        window,
        apiEpoch,
      )({ ...first, apiEpoch: "replacement" }),
    ).toBe(false);
  });

  it("rejects malformed or overlong bounds", () => {
    for (const expiresAt of [
      issuedAt,
      issuedAt - 1,
      NaN,
      Infinity,
      issuedAt + 0.5,
    ])
      expect(() => fontRegistrationDeadline({ issuedAt, expiresAt })).toThrow(
        RangeError,
      );
    expect(
      observeFontRegistrationDeadline(
        { ...window, deadline: window.deadline + 1 },
        apiEpoch,
      )(clock(1)),
    ).toBe(false);
    expect(observeFontRegistrationDeadline(window, "")(clock(1))).toBe(false);
  });
});

function started(
  connection: ConnectionAuthorization,
  kind: "https" | "agent",
): FontRegistrationStart {
  const { id, instanceId, profileId, transportId, localGrantId } = connection;
  return {
    id,
    instanceId,
    profileId,
    transportId,
    localGrantId,
    kind,
    connectionId: "original-connection",
    operationId: "one",
    planDigest: "a".repeat(64),
    apiEpoch,
    ...window,
  };
}

describe.each(["https", "agent"] as const)(
  "offline %s font cancellation",
  (kind) => {
    const connection: ConnectionAuthorization = {
      id: "authorization",
      instanceId: "renderer",
      profileId: "profile",
      transportId: "route",
      localGrantId: "grant",
      clientId: null,
      expiresAt: issuedAt + 60_000,
      reauthRequired: false,
      scopes: ["mcp:read", "mcp:render", "mcp:fonts:prepare"],
      revokedAt: issuedAt + 1_000,
    };
    const start = started(connection, kind);
    const attempt = { phase: "started", destination: start } as const;
    function decision(
      results: FontCancellationEvidence["results"],
      attempts: FontCancellationEvidence["attempts"] = [attempt],
      complete = true,
    ) {
      return fontCancellationAfterDisconnect(connection, {
        complete,
        attempts,
        results,
      });
    }

    it("rejects fresh calls with a cached authorization before any downstream reply", async () => {
      const store = new SqliteConnectionStore(":memory:");
      try {
        store.putVerifiedInstance({
          id: connection.instanceId,
          publicKey: "instance-key",
        });
        const transport = store.addTransport(
          connection.instanceId,
          kind === "https"
            ? { kind, mcpUrl: "https://renderer.example.com/mcp" }
            : { kind, publicKey: "agent-key" },
        );
        const profile = store.profileFor(connection.instanceId, "user");
        const approve = (localGrantId: string) =>
          store.createAuthorization(
            {
              profileId: profile.id,
              transportId: transport.id,
              localGrantId,
              scopes: connection.scopes,
              expiresAt: connection.expiresAt,
            },
            issuedAt,
            kind === "https" ? () => "fixture" : undefined,
          );
        const active = approve("first");
        const other = approve("second");
        const relay = vi.fn(() => Promise.resolve({ available: true }));
        const dispatch = new RendererDispatch(
          store,
          { https: relay, agent: relay },
          2,
          () => issuedAt + 1,
        );
        const call = (token: ConnectionAuthorization) =>
          dispatch.call(
            token,
            {
              method: "tools/call",
              name: "check_renderer_availability",
              arguments: {},
            },
            new AbortController().signal,
          );
        const evidence: FontCancellationEvidence = {
          complete: true,
          attempts: [{ phase: "started", destination: started(active, kind) }],
          results: [],
        };
        expect(() =>
          fontCancellationAfterDisconnect(active, evidence),
        ).toThrow();
        expect(store.disconnect(active.id, issuedAt + 1, false)).toBe(true);
        await expect(call(active)).rejects.toMatchObject({
          code: "connection_revoked",
        });
        expect(relay).not.toHaveBeenCalled();
        if (kind === "agent")
          expect(
            store.pendingAgentRevocations(transport.id, issuedAt + 1),
          ).toEqual(["first"]);
        await expect(call(other)).resolves.toEqual({ available: true });
        expect(store.disconnect(other.id, issuedAt + 1, false)).toBe(true);
        const disconnected = store.authorization(active.id);
        const ordinary = store.authorization(other.id);
        if (!disconnected || !ordinary) throw new Error("Missing approval");
        expect(
          fontCancellationAfterDisconnect(disconnected, evidence).state,
        ).toBe("cancelling");
        expect(fontCancellationAfterDisconnect(ordinary, evidence)).toEqual({
          state: "unchanged",
          pending: null,
          adviseOwnerDeletion: false,
        });
      } finally {
        store.close();
      }
    });

    it("does not infer a start from forwarding, consent or lost history", () => {
      expect(decision([], []).state).toBe("unchanged");
      expect(
        decision([], [{ phase: "forwarded", destination: connection }]),
      ).toMatchObject({
        state: "unchanged",
        pending: "outcome-unknown",
      });
      expect(decision([], [], false)).toMatchObject({
        state: "unchanged",
        pending: "outcome-unknown",
      });
      expect(decision([], [attempt])).toMatchObject({
        state: "cancelling",
        pending: "outcome-unknown",
      });
    });

    it("keeps a delivery failure distinct from an unknown registration order", () => {
      const check = observeFontRegistrationDeadline(start, apiEpoch);
      expect(check(clock(100))).toBe(true);
      const offline = () => decision([{ start, outcome: "unreachable" }]);
      expect(offline()).toMatchObject({
        state: "cancelling",
        pending: "unreachable",
      });
      expect(check(clock(30_000))).toBe(false);
      expect(offline()).toMatchObject({
        state: "cancelling",
        pending: "unreachable",
      });
      for (const outcome of ["grant-revoked", "unknown"] as const)
        expect(decision([{ start, outcome }])).toMatchObject({
          state: "cancelling",
          pending: "outcome-unknown",
        });
      expect(
        decision([
          { start, outcome: "unreachable" },
          { start, outcome: "cancelled-before-commit" },
        ]),
      ).toEqual({
        state: "cancelled",
        pending: null,
        adviseOwnerDeletion: false,
      });
    });

    it("requires the original binding, including across a route change", () => {
      for (const field of Object.keys(start)) {
        const stale = { ...start, [field]: "other" };
        expect(
          decision([{ start: stale, outcome: "cancelled-before-commit" }])
            .state,
        ).toBe("cancelling");
      }
      const switched = {
        ...connection,
        transportId: "replacement",
        localGrantId: "replacement-grant",
      };
      expect(
        fontCancellationAfterDisconnect(switched, {
          complete: true,
          attempts: [attempt],
          results: [{ start: started(switched, kind), outcome: "committed" }],
        }),
      ).toEqual({
        state: "cancelling",
        pending: "outcome-unknown",
        adviseOwnerDeletion: false,
      });
    });

    it("requires every result and preserves a winning registration across late revocation", () => {
      const second = { ...start, operationId: "two" };
      const both = [attempt, { ...attempt, destination: second }] as const;
      const committed = { start, outcome: "committed" } as const;
      const cancelled = {
        start: second,
        outcome: "cancelled-before-commit",
      } as const;
      expect(decision([committed], both)).toEqual({
        state: "cancelling",
        pending: "outcome-unknown",
        adviseOwnerDeletion: true,
      });
      expect(decision([cancelled], both)).toMatchObject({
        state: "cancelling",
        adviseOwnerDeletion: false,
      });
      expect(
        decision(
          [cancelled, committed, { start, outcome: "grant-revoked" }],
          both,
        ),
      ).toEqual({
        state: "registered",
        pending: null,
        adviseOwnerDeletion: true,
      });
      expect(decision([cancelled, committed], both, false)).toEqual({
        state: "unchanged",
        pending: "outcome-unknown",
        adviseOwnerDeletion: true,
      });
      expect(
        decision(
          [cancelled],
          [both[1], { phase: "forwarded", destination: connection }],
        ),
      ).toMatchObject({
        state: "unchanged",
        pending: "outcome-unknown",
      });
      expect(
        decision([committed, { start, outcome: "cancelled-before-commit" }]),
      ).toMatchObject({
        state: "cancelling",
        pending: "outcome-unknown",
        adviseOwnerDeletion: true,
      });
    });

    it("retains a commit before disconnect and rolls back a second write if expiry is observed", () => {
      const db = new DatabaseSync(":memory:");
      try {
        db.exec("CREATE TABLE test_commits(id TEXT PRIMARY KEY)");
        const insert = db.prepare("INSERT INTO test_commits VALUES (?)");
        const other = { ...start, operationId: "two" };
        const attempts = [attempt, { ...attempt, destination: other }];
        const first = observeFontRegistrationDeadline(start, apiEpoch);
        const second = observeFontRegistrationDeadline(other, apiEpoch);
        expect(first(clock(10))).toBe(true);
        expect(second(clock(10))).toBe(true);
        db.exec("BEGIN IMMEDIATE");
        insert.run(start.operationId);
        expect(first(clock(500))).toBe(true);
        db.exec("COMMIT");
        // The reply is lost. The public disconnect at +1s cannot undo this row.
        expect(decision([{ start, outcome: "unknown" }], attempts).state).toBe(
          "cancelling",
        );
        db.exec("BEGIN IMMEDIATE");
        insert.run(other.operationId);
        db.exec(second(clock(30_000)) ? "COMMIT" : "ROLLBACK");
        expect(decision([{ start, outcome: "committed" }], attempts)).toEqual({
          state: "cancelling",
          pending: "outcome-unknown",
          adviseOwnerDeletion: true,
        });
        expect(db.prepare("SELECT id FROM test_commits").all()).toEqual([
          { id: start.operationId },
        ]);
      } finally {
        db.close();
      }
    });

    it("can still commit after the last check if the issuer pauses inside SQLite", () => {
      const db = new DatabaseSync(":memory:");
      try {
        db.exec("CREATE TABLE test_commits(id TEXT PRIMARY KEY)");
        const check = observeFontRegistrationDeadline(start, apiEpoch);
        expect(check(clock(100))).toBe(true);
        db.exec("BEGIN IMMEDIATE");
        db.prepare("INSERT INTO test_commits VALUES (?)").run(
          start.operationId,
        );
        expect(check(clock(29_999))).toBe(true);
        // The issuer is paused after its last read. Disconnect and expiry
        // cannot interrupt this transaction on a different machine.
        const late = { ...connection, revokedAt: window.deadline };
        const after = (results: FontCancellationEvidence["results"]) =>
          fontCancellationAfterDisconnect(late, {
            complete: true,
            attempts: [attempt],
            results,
          });
        expect(after([{ start, outcome: "unreachable" }]).state).toBe(
          "cancelling",
        );
        const resumed = clock(31_000);
        db.exec("COMMIT");
        expect(check(resumed)).toBe(false);
        expect(after([{ start, outcome: "grant-revoked" }]).state).toBe(
          "cancelling",
        );
        expect(after([{ start, outcome: "committed" }])).toEqual({
          state: "registered",
          pending: null,
          adviseOwnerDeletion: true,
        });
        expect(db.prepare("SELECT id FROM test_commits").all()).toEqual([
          { id: start.operationId },
        ]);
      } finally {
        db.close();
      }
    });
  },
);
