import { inspect } from "node:util";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { sha256Hex } from "@latex-renderer/shared";
import { loadRuntime, start } from "./helpers/font-load-reader.js";
import {
  fontLeaseId,
  withFontLease,
} from "../apps/renderer-worker/src/font-recovery.js";
import {
  claimFontPreparation,
  RendererDatabase,
} from "../packages/database/src/index.js";
import {
  acquirePreparationLoad,
  fontSupplyGeneration,
  preparationRegistrations,
  startPreparationApi,
  type PreparationLoadBatch,
  type PreparationWorkerGrant,
} from "../packages/database/src/font-handoff.js";
import {
  createPreparationDispatch,
  preparationCandidate,
  presentPreparationLease,
  purgePreparationDispatches,
} from "../packages/database/src/font-preparation-dispatch.js";
import { bindPreparationSession } from "../packages/database/src/font-preparation-session.js";
import { defined } from "./helpers/assert-defined.js";
import { blob, evidenceFor, registration } from "./helpers/font-evidence.js";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "dispatch-"));
  const file = join(root, "renderer.db");
  const db = new RendererDatabase(file);
  db.migrate();
  const worker = new RendererDatabase(file);
  const peer = new RendererDatabase(file);
  onTestFinished(() => {
    peer.close();
    worker.close();
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  const now = Date.now();
  const timestamp = new Date(now).toISOString();
  const expires = new Date(now + 60_000).toISOString();
  const sessionHash = sha256Hex("private session");
  db.users.insertInvitation({
    id: "alice",
    role: "user",
    displayName: "Alice",
    createdBy: "test",
    timestamp,
  });
  db.browserAuth.insertSession({
    token_hash: sessionHash,
    user_id: "alice",
    user_security_version: 1,
    auth_mode: "password",
    identity_id: null,
    csrf_hash: sha256Hex("csrf"),
    created_at: timestamp,
    last_seen_at: timestamp,
    revoked_at: null,
    idle_expires_at: expires,
    absolute_expires_at: expires,
  });
  const apiId = "api-a";
  const api = startPreparationApi(db, root, apiId);
  const epoch = String(
    db.raw.prepare("SELECT epoch FROM font_preparation_epochs").get()?.epoch,
  );
  const preparationId = "private preparation";
  const planDigest = sha256Hex("ordered plan");
  const selected = ["4", "3"].map((digit) => {
    const row = registration(digit);
    db.fonts.reserve(row);
    db.fonts.finish(row.id, "ready");
    return { id: row.id, output: blob("output") };
  });
  const files = ["2", "1"].map((digit) => {
    const row = registration(digit);
    return { row, record: evidenceFor(row), chargedBytes: 4096 };
  });
  const hold = defined(
    claimFontPreparation(
      db,
      {
        storageRoot: root,
        maxUserStorageBytes: 1024 ** 2,
        readFreeStorageBytes: () => 1024 ** 2,
      },
      preparationId,
      { digest: planDigest, userId: "alice", charge: 8192 },
      () => true,
    ),
  );
  db.transaction(() => hold.exchange(db, planDigest, files));
  const added = files.map(({ row }) => ({
    id: row.id,
    output: blob("output"),
    faceIndices: [0],
  }));
  const runtimeDigest = "sha256:" + sha256Hex("runtime");
  const batch: PreparationLoadBatch = {
    preparationId,
    actor: { id: "alice", userId: "alice", type: "user" },
    planDigest,
    selected,
    added,
    runtimeDigest,
    engine: "lualatex",
    expiresAt: now + 50_000,
    registrationDigest: preparationRegistrations(
      db,
      [...selected, ...added].map(({ id }) => id),
    ).registrationDigest,
  };
  const grant = {
    apiId,
    preparationId,
    planDigest,
    runtimeDigest,
    userId: "alice",
    securityVersion: 1,
    credential: { type: "user" as const, sessionHash },
    connectionId: "live connection",
    operationId: "live operation",
    generation: fontSupplyGeneration(db),
    deadline: now + 45_000,
    reviewExpiresAt: now + 25_000,
  };
  const controller = new AbortController();
  const recheck = vi.fn(() => Promise.resolve());
  const validateLocked = vi.fn<() => void>();
  const bind = () =>
    hold.bindLoad(batch, controller.signal, recheck, validateLocked);
  const issue = () => {
    bind();
    return createPreparationDispatch(
      db,
      root,
      epoch,
      batch,
      controller.signal,
      recheck,
      () => grant,
    );
  };
  const rows = () =>
    worker.raw.prepare("SELECT * FROM font_preparation_dispatches").all();
  const candidate = () => defined(preparationCandidate(worker));
  const current = () => ({
    workerId: "worker-b",
    leaseId: randomUUID(),
    runtimeDigest,
  });
  return {
    db,
    worker,
    peer,
    root,
    now,
    batch,
    grant,
    epoch,
    controller,
    issue,
    api,
    bind,
    recheck,
    validateLocked,
    rows,
    candidate,
    current,
  };
}

it("cannot substitute a Remote digest for a Web session on inspection dispatch", async () => {
  const f = fixture();
  f.bind();
  const present = vi.fn(() => Promise.resolve());
  await expect(
    f.api.dispatch(
      f.batch,
      f.controller.signal,
      f.recheck,
      () => ({
        ...f.grant,
        credential: { type: "user", remoteDigest: sha256Hex("unverified") },
      }),
      present,
    ),
  ).rejects.toThrow();
  expect(present).not.toHaveBeenCalled();
  expect(f.rows()).toEqual([]);
});

it("takes one real lease on the issuing stack and never issues inspection authority", async () => {
  const f = fixture();
  const { config } = loadRuntime(f.root, f.grant.runtimeDigest);
  const pending = f.issue();
  const request = f.candidate();
  const other = defined(preparationCandidate(f.peer));
  expect(request.id).toBe(pending.id);
  expect(pending.take()).toBeUndefined();
  expect(request.batch.selected).toEqual(f.batch.selected);
  expect(request.batch.added).toEqual(f.batch.added);
  await withFontLease(config, (journal) => {
    const current = () => {
      const leaseId = fontLeaseId(config, journal);
      return leaseId
        ? { workerId: config.workerId, leaseId, runtimeDigest: config.image }
        : undefined;
    };
    const held = defined(current());
    const acquire = () =>
      acquirePreparationLoad(
        f.worker,
        {
          id: request.id,
          apiId: f.grant.apiId,
          epoch: f.epoch,
          batch: f.batch,
        },
        () => ({ ...f.grant, ...held }),
        f.controller.signal,
      );
    expect(acquire).toThrow();
    presentPreparationLease(f.worker, request, current);
    expect(preparationCandidate(f.peer)).toBeUndefined();
    expect(() => presentPreparationLease(f.worker, request, current)).toThrow();
    expect(() => presentPreparationLease(f.peer, other, f.current)).toThrow();
    expect(acquire).toThrow();
    expect(pending.take()).toEqual({
      workerId: held.workerId,
      leaseId: held.leaseId,
    });
    expect(acquire).toThrow();
    expect(pending.take).toThrow();
    expect(() => presentPreparationLease(f.peer, other, f.current)).toThrow();
    return Promise.resolve();
  });
  expect(start).not.toHaveBeenCalled();
  expect(f.rows()).toEqual([]);
  expect(
    f.db.raw.prepare("SELECT * FROM font_preparation_approvals").all(),
  ).toEqual([]);
  expect(
    f.db.raw.prepare("SELECT * FROM font_preparation_claims").get(),
  ).toMatchObject({ released: 1, exchanged: 1, dispatched: 1 });
  expect(f.issue).toThrow();
});

it("keeps credentials, operation data and confirmation references off the dispatch row", () => {
  const f = fixture();
  Object.assign(f.grant, {
    apiKey: "private key",
    reference: "confirmation reference",
    token: "private token",
    body: "private document",
  });
  const pending = f.issue();
  presentPreparationLease(f.worker, f.candidate(), f.current);
  const stored = JSON.stringify(f.rows());
  for (const secret of [
    f.grant.credential.sessionHash,
    f.grant.connectionId,
    f.grant.operationId,
    f.batch.preparationId,
    "private key",
    "confirmation reference",
    "private token",
    "private document",
    "token_hash",
    "sessionHash",
    "credential",
  ])
    expect(stored).not.toContain(secret);
  f.controller.abort();
  expect(f.rows()).toEqual([]);
  expect(pending.take).toThrow();
});

it.each([
  "extra",
  "nested",
  "faces",
  "duplicate",
  "owner",
  "epoch",
  "released",
  "plan",
  "spent",
])("refuses %s before creating a candidate", (fault) => {
  const f = fixture();
  if (fault === "extra") Object.assign(f.batch, { token_hash: "forbidden" });
  if (fault === "nested")
    Object.assign(defined(f.batch.added[0]).output, { reference: "forbidden" });
  if (fault === "faces") defined(f.batch.added[0]).faceIndices = [1];
  if (fault === "duplicate")
    f.batch.selected = [
      defined(f.batch.selected[0]),
      defined(f.batch.selected[0]),
    ];
  if (fault === "owner") f.batch.actor.id = "another";
  if (fault === "epoch") startPreparationApi(f.peer, f.root, f.grant.apiId);
  if (fault === "released")
    f.peer.raw.exec("UPDATE font_preparation_claims SET exchanged=0");
  if (fault === "plan") f.grant.planDigest = sha256Hex("another plan");
  if (fault === "spent")
    f.peer.raw.exec("UPDATE font_preparation_claims SET dispatched=1");
  expect(f.issue).toThrow();
  expect(f.rows()).toEqual([]);
});

it("rejects substituted requests and unheld or mismatched leases without winning the slot", () => {
  const f = fixture();
  const pending = f.issue();
  const candidate = f.candidate();
  for (const change of [
    { id: randomUUID() },
    { epoch: randomUUID() },
    { deadline: candidate.deadline + 1 },
    {
      batch: {
        ...candidate.batch,
        selected: [...candidate.batch.selected].reverse(),
      },
    },
    {
      batch: {
        ...candidate.batch,
        added: [...candidate.batch.added].reverse(),
      },
    },
    { batch: { ...candidate.batch, planDigest: sha256Hex("changed") } },
    {
      batch: {
        ...candidate.batch,
        actor: { ...candidate.batch.actor, id: "other" },
      },
    },
  ])
    expect(() =>
      presentPreparationLease(f.worker, { ...candidate, ...change }, f.current),
    ).toThrow();
  expect(() =>
    presentPreparationLease(f.worker, candidate, () => undefined),
  ).toThrow();
  expect(() =>
    presentPreparationLease(f.worker, candidate, () => ({
      ...f.current(),
      runtimeDigest: "other",
    })),
  ).toThrow();
  expect(() =>
    presentPreparationLease(f.worker, candidate, () => ({
      ...f.current(),
      leaseId: "old",
    })),
  ).toThrow();
  expect(pending.take()).toBeUndefined();
  pending.revoke();
  expect(f.rows()).toEqual([]);
  expect(() =>
    presentPreparationLease(f.worker, candidate, f.current),
  ).toThrow();
});

it("caps renewals at the original review deadline and never revives an expired offer", () => {
  const f = fixture();
  const clock = vi.spyOn(Date, "now").mockReturnValue(f.now);
  const pending = f.issue();
  expect(f.rows()[0]?.expires_at).toBe(f.now + 15_000);
  clock.mockReturnValue(f.now + 12_000);
  pending.renew();
  expect(f.rows()[0]?.expires_at).toBe(f.grant.reviewExpiresAt);
  presentPreparationLease(f.worker, f.candidate(), f.current);
  clock.mockReturnValue(f.grant.reviewExpiresAt);
  expect(pending.renew).toThrow();
  expect(pending.take).toThrow();
  expect(f.rows()).toEqual([]);
});

it("rejects a missed window and sweeps an orphan without reclaiming its claim", () => {
  const f = fixture();
  const pending = f.issue();
  const candidate = f.candidate();
  vi.spyOn(Date, "now").mockReturnValue(Number(f.rows()[0]?.expires_at));
  expect(preparationCandidate(f.worker)).toBeUndefined();
  expect(() =>
    presentPreparationLease(f.worker, candidate, f.current),
  ).toThrow();
  expect(purgePreparationDispatches(f.peer)).toBe(1);
  expect(pending.renew).toThrow();
  expect(
    f.db.raw.prepare("SELECT dispatched FROM font_preparation_claims").get()
      ?.dispatched,
  ).toBe(1);
});

it.each([
  "restart",
  "restore",
  "connection",
  "identity",
  "payload",
  "claim",
  "request",
])("rejects an offered lease after %s changes", (fault) => {
  const f = fixture();
  const pending = f.issue();
  presentPreparationLease(f.worker, f.candidate(), f.current);
  if (fault === "restart") {
    startPreparationApi(f.peer, f.root, f.grant.apiId);
    expect(f.rows()).toEqual([]);
  }
  if (fault === "restore")
    f.peer.settings.upsert("lockdown_generation", "restored", "test", "date");
  if (fault === "connection") f.grant.connectionId = "reconnected";
  if (fault === "identity")
    f.peer.raw.exec("UPDATE users SET security_version=security_version+1");
  if (fault === "payload")
    f.peer.raw.exec(
      "UPDATE font_preparation_dispatches SET request_json=json_set(request_json,'$.extra',1)",
    );
  if (fault === "claim")
    f.peer.raw.exec("UPDATE font_preparation_claims SET exchanged=0");
  if (fault === "request")
    f.peer.raw.exec(
      "UPDATE font_preparation_dispatches SET request_hash=lower(hex(zeroblob(32)))",
    );
  expect(pending.take).toThrow();
  expect(f.rows()).toEqual([]);
});

it("discards a restored copy even with identical UUID, epoch and claim", () => {
  const f = fixture();
  const pending = f.issue();
  const candidate = f.candidate();
  const path = join(f.root, "restored.db");
  f.db.raw.prepare("VACUUM INTO ?").run(path);
  const copy = new RendererDatabase(path);
  try {
    expect(preparationCandidate(copy)).toBeUndefined();
    expect(() => presentPreparationLease(copy, candidate, f.current)).toThrow();
    expect(purgePreparationDispatches(copy)).toBe(1);
    expect(purgePreparationDispatches(f.peer)).toBe(0);
    expect(f.candidate()).toEqual(candidate);
  } finally {
    copy.close();
    pending.revoke();
  }
});

it("sweeps another issuer's old generation at startup on the same database file", () => {
  const f = fixture();
  const pending = f.issue();
  const request = f.candidate();
  f.peer.settings.upsert("lockdown_generation", "changed", "test", "date");
  expect(preparationCandidate(f.worker)).toBeUndefined();
  expect(() => presentPreparationLease(f.worker, request, f.current)).toThrow();
  expect(f.rows()).toHaveLength(1);
  startPreparationApi(f.peer, f.root, "api-b");
  expect(f.rows()).toEqual([]);
  expect(pending.take).toThrow();
  expect(
    f.db.raw.prepare("SELECT dispatched FROM font_preparation_claims").get()
      ?.dispatched,
  ).toBe(1);
});

it("rolls back the new API epoch if cleanup fails and refuses cleanup in a read snapshot", () => {
  const f = fixture();
  const pending = f.issue();
  f.peer.settings.upsert("lockdown_generation", "changed", "test", "date");
  expect(() =>
    f.peer.readSnapshot(() => purgePreparationDispatches(f.peer)),
  ).toThrow();
  f.peer.raw
    .exec(`CREATE TEMP TRIGGER interrupt BEFORE DELETE ON font_preparation_dispatches
    BEGIN SELECT RAISE(ABORT,'cleanup interrupted'); END`);
  expect(() => startPreparationApi(f.peer, f.root, "api-b")).toThrow(
    "cleanup interrupted",
  );
  expect(
    f.db.raw.prepare("SELECT api_id,epoch FROM font_preparation_epochs").all(),
  ).toEqual([{ api_id: f.grant.apiId, epoch: f.epoch }]);
  expect(f.rows()).toHaveLength(1);
  pending.revoke();
});

function dispatchFixture(
  service?: Extract<
    PreparationWorkerGrant["credential"],
    { type: "service_account" }
  >,
) {
  const f = fixture();
  const { db, worker, peer, grant, batch, controller, recheck } = f;
  if (service)
    batch.actor = { type: service.type, id: service.id, userId: grant.userId };
  const held = f.current();
  const live: PreparationWorkerGrant = {
    apiId: "api-a",
    operationId: "live operation",
    connectionId: "live connection",
    preparationId: "private preparation",
    planDigest: sha256Hex("ordered plan"),
    generation: fontSupplyGeneration(worker),
    securityVersion: 1,
    userId: "alice",
    credential: service ?? { type: "user" },
    deadline: f.now + 45_000,
    reviewExpiresAt: f.now + 25_000,
    ...held,
  };
  f.bind();
  const row = () => defined(f.rows()[0]);
  const receipt = () =>
    defined(peer.raw.prepare("SELECT * FROM font_preparation_approvals").get());
  let presentation: AbortSignal | undefined;
  const run = (
    test: (
      request: ReturnType<typeof f.candidate>,
      signal: AbortSignal,
    ) => Promise<string> | Promise<void>,
  ) => {
    let request: ReturnType<typeof f.candidate>;
    return f.api.dispatch(
      batch,
      controller.signal,
      recheck,
      () => (service ? { ...grant, credential: service } : grant),
      (stop) => {
        presentation = stop;
        request = f.candidate();
        presentPreparationLease(worker, request, () => held);
        return Promise.resolve();
      },
      (signal) => test(request, signal),
    );
  };
  const swapSession = (request: ReturnType<typeof f.candidate>) => {
    const other = sha256Hex("second session");
    const session = defined(
      db.browserAuth.getSession(grant.credential.sessionHash),
    );
    peer.browserAuth.insertSession({ ...session, token_hash: other });
    peer.transaction(() => {
      const { proof } = bindPreparationSession(
        peer,
        {
          id: request.id,
          userId: live.userId,
          securityVersion: 1,
          deadline: request.deadline,
        },
        other,
      );
      peer.raw
        .prepare(
          "UPDATE font_preparation_dispatches SET session_binding=?,session_expires_at=?",
        )
        .run(proof.binding, proof.expiresAt);
    });
  };
  const stopped = () => defined(presentation).aborted;
  return { ...f, row, receipt, live, run, swapSession, stopped };
}

it("rejects a live snapshot before startup and preserves the other API's original approval", async () => {
  const f = dispatchFixture();
  await f.run(async (request, signal) => {
    const original = f.row();
    const path = join(f.root, "snapshot.db");
    f.db.raw.prepare("VACUUM INTO ?").run(path);
    const copy = new RendererDatabase(path);
    try {
      const receipt = () =>
        copy.raw
          .prepare("SELECT state,result_hash FROM font_preparation_approvals")
          .get();
      expect(receipt()).toMatchObject({ state: "pending" });
      expect(Number(original.session_expires_at)).toBeGreaterThan(Date.now());
      const generation = fontSupplyGeneration(copy);
      expect(generation).not.toBe(request.generation);
      for (const live of [f.live, { ...f.live, generation }])
        expect(() =>
          acquirePreparationLoad(copy, request, () => live, signal),
        ).toThrow();
      expect(
        copy.raw.prepare("SELECT * FROM font_preparation_dispatches").get(),
      ).toEqual(original);
      startPreparationApi(copy, f.root, "api-b");
      expect(
        copy.raw.prepare("SELECT * FROM font_preparation_dispatches").all(),
      ).toEqual([]);
      expect(receipt()).toEqual({ state: "revoked", result_hash: null });
      expect(
        copy.raw
          .prepare(
            "SELECT released,exchanged,dispatched FROM font_preparation_claims",
          )
          .get(),
      ).toEqual({ released: 1, exchanged: 1, dispatched: 1 });
    } finally {
      copy.close();
    }

    startPreparationApi(f.peer, f.root, "api-b");
    expect(f.row()).toEqual(original);
    expect(f.receipt().state).toBe("pending");
    const load = acquirePreparationLoad(
      f.worker,
      request,
      () => f.live,
      signal,
    );
    return load(() => Promise.resolve());
  });
  expect(f.receipt().state).toBe("consumed");
});

it("pins the original UUID, epoch, lease and session through consumption, without exposing the issuer", async () => {
  const spies = (["log", "warn", "info", "error"] as const).map((name) =>
    vi.spyOn(console, name).mockImplementation(() => {}),
  );
  const f = dispatchFixture();
  const secrets = [
    "Bearer private-token",
    "private body",
    "private confirmation",
    f.grant.credential.sessionHash,
    "token_hash",
    "sessionHash",
  ];
  Object.assign(f.grant, {
    authorization: secrets[0],
    body: secrets[1],
    reference: secrets[2],
  });
  const lookup = vi.spyOn(f.worker.browserAuth, "getSession");
  const observed: unknown[] = [];
  await f.run(async (request, signal) => {
    expect(f.stopped()).toBe(false);
    const row = f.row();
    expect(row).toMatchObject({
      request_id: request.id,
      epoch: f.epoch,
      worker_id: f.live.workerId,
      lease_id: f.live.leaseId,
    });
    expect(row.session_binding).toMatch(/^[0-9a-f]{64}$/);
    expect(f.receipt()).toMatchObject({
      state: "pending",
      epoch: request.epoch,
      deadline: row.session_expires_at,
    });
    expect(preparationCandidate(f.peer)).toBeUndefined();
    const acquire = (change: Partial<PreparationWorkerGrant> = {}) =>
      acquirePreparationLoad(
        f.worker,
        request,
        () => ({ ...f.live, ...change }),
        signal,
      );
    expect(() => acquire({ leaseId: randomUUID() })).toThrow();
    expect(() => acquire({ workerId: "another" })).toThrow();
    expect(() => acquire({ connectionId: "another" })).toThrow();
    expect(() =>
      acquirePreparationLoad(
        f.peer,
        { ...request, id: randomUUID() },
        () => f.live,
        signal,
      ),
    ).toThrow();
    expect(() =>
      acquirePreparationLoad(
        f.peer,
        { ...request, epoch: randomUUID() },
        () => f.live,
        signal,
      ),
    ).toThrow();
    const load = acquire();
    expect(() =>
      acquirePreparationLoad(f.peer, request, () => f.live, signal),
    ).toThrow();
    const result = await load((check) => {
      check();
      return Promise.resolve();
    });
    expect(f.receipt().state).toBe("inspected");
    expect(f.row()).toEqual({ ...row, result_id: result });
    await expect(f.run(() => Promise.resolve(result))).rejects.toThrow();
    await expect(load(() => Promise.resolve())).rejects.toThrow();
    expect(() =>
      acquirePreparationLoad(f.peer, request, () => f.live, signal),
    ).toThrow();
    observed.push(
      request,
      result,
      f.row(),
      f.receipt(),
      f.peer.raw.prepare("SELECT * FROM font_preparation_claims").all(),
    );
  });
  expect(f.receipt()).toMatchObject({ state: "consumed", result_hash: null });
  await expect(f.run(() => Promise.resolve())).rejects.toThrow();
  expect(f.recheck).toHaveBeenCalledOnce();
  expect(f.stopped()).toBe(true);
  expect(f.rows()).toEqual([]);
  expect(f.issue).toThrow();
  expect(lookup).not.toHaveBeenCalled();
  const output = inspect(
    [...observed, f.receipt(), spies.map((spy) => spy.mock.calls)],
    { depth: null },
  );
  for (const secret of [...secrets, f.batch.preparationId])
    expect(output.includes(secret)).toBe(false);
});

it.each(["acquisition", "inspection", "submission", "consumption"] as const)(
  "checks the live dispatch on logout before %s",
  async (stage) => {
    const f = dispatchFixture();
    const logout = () =>
      f.peer.raw.exec("UPDATE web_sessions SET revoked_at='now'");
    const run = vi.fn(() => {
      if (stage === "submission") logout();
      return Promise.resolve();
    });
    let reached = "";
    await expect(
      f.run(async (request, signal) => {
        const stop = () => {
          reached = String(f.receipt().state);
          logout();
        };
        if (stage === "acquisition") stop();
        const load = acquirePreparationLoad(
          f.worker,
          request,
          () => f.live,
          signal,
        );
        if (stage === "inspection") stop();
        const result = await load(run);
        if (stage === "consumption") stop();
        return result;
      }),
    ).rejects.toThrow("Font inspection unavailable");
    expect(reached).toBe(
      {
        acquisition: "pending",
        inspection: "running",
        submission: "",
        consumption: "inspected",
      }[stage],
    );
    expect(run).toHaveBeenCalledTimes(
      stage === "consumption" || stage === "submission" ? 1 : 0,
    );
    expect(f.receipt()).toMatchObject({ state: "revoked", result_hash: null });
    expect(f.rows()).toEqual([]);
  },
);

it.each([
  "disabled",
  "security version",
  "connection",
  "review",
  "claim",
  "reply",
  "hash alone",
  "wrong UUID",
  "wrong hash",
  "approval expiry",
  "dispatch expiry",
  "idle expiry",
  "proof expiry",
  "swap before acquisition",
  "swap before commit",
  "epoch",
  "restore",
  "cancel",
  "rollback",
  "error",
])("discards a dispatched approval on %s", async (fault) => {
  const f = dispatchFixture();
  const secret = "Bearer private-failure";
  let reached = false;
  const result = f.run(async (request, signal) => {
    if (fault === "swap before acquisition") {
      f.swapSession(request);
      reached = true;
    }
    const load = acquirePreparationLoad(
      f.worker,
      request,
      () => f.live,
      signal,
    );
    if (fault === "swap before acquisition") {
      reached = false;
      throw new Error("unexpected acquisition");
    }
    const reply = await load(() => Promise.resolve());
    const sql = f.peer.raw;
    if (fault === "hash alone")
      sql.exec("UPDATE font_preparation_dispatches SET result_id=NULL");
    if (fault === "wrong UUID")
      sql
        .prepare("UPDATE font_preparation_dispatches SET result_id=?")
        .run(randomUUID());
    if (fault === "wrong hash")
      sql
        .prepare("UPDATE font_preparation_approvals SET result_hash=?")
        .run(sha256Hex(reply));
    if (fault === "approval expiry")
      sql
        .prepare("UPDATE font_preparation_approvals SET expires_at=?")
        .run(Date.now());
    if (fault === "dispatch expiry")
      sql
        .prepare("UPDATE font_preparation_dispatches SET expires_at=?")
        .run(Date.now());
    if (fault === "connection") f.grant.connectionId = "reconnected";
    if (fault === "review") f.grant.reviewExpiresAt++;
    if (fault === "claim")
      sql.exec("UPDATE font_preparation_claims SET exchanged=0");
    if (fault === "disabled") sql.exec("UPDATE users SET status='disabled'");
    if (fault === "security version")
      sql.exec("UPDATE users SET security_version=2");
    if (fault === "idle expiry")
      sql.exec(
        "UPDATE web_sessions SET idle_expires_at='2000-01-01T00:00:00.000Z'",
      );
    if (fault === "proof expiry")
      vi.spyOn(Date, "now").mockReturnValue(Number(f.row().session_expires_at));
    if (fault === "swap before commit") f.swapSession(request);
    if (fault === "epoch") startPreparationApi(f.peer, f.root, f.live.apiId);
    if (fault === "restore")
      f.peer.settings.upsert("lockdown_generation", "restore", "test", "date");
    if (fault === "cancel") f.controller.abort(new Error(secret));
    if (fault === "rollback")
      f.db.raw
        .exec(`CREATE TEMP TRIGGER interrupt AFTER DELETE ON font_preparation_dispatches
      WHEN EXISTS(SELECT 1 FROM font_preparation_approvals WHERE state='consumed')
      BEGIN SELECT RAISE(ABORT,'failed deletion'); END`);
    reached = true;
    if (fault === "error") throw new Error(secret);
    return fault === "reply" ? "other receipt" : reply;
  });
  const failure: unknown = await result.catch((error: unknown) => error);
  expect(reached).toBe(true);
  expect(failure).toMatchObject({
    code: "FONT_UNAVAILABLE",
    message: "Font inspection unavailable",
  });
  expect(inspect(failure, { depth: null })).not.toContain(secret);
  expect(f.receipt()).toMatchObject({ state: "revoked", result_hash: null });
  expect(f.rows()).toEqual([]);
  expect(
    f.peer.raw.prepare("SELECT dispatched FROM font_preparation_claims").get()
      ?.dispatched,
  ).toBe(1);
  expect(f.issue).toThrow();
});

it("rejects another request's complete receipt even with its matching digest", async () => {
  const other = dispatchFixture();
  const f = dispatchFixture();
  await other.run(async (original, stop) => {
    const submit = acquirePreparationLoad(
      other.worker,
      original,
      () => other.live,
      stop,
    );
    const result = await submit(() => Promise.resolve());
    let swapped = false;
    await expect(
      f.run(async (request, signal) => {
        const load = acquirePreparationLoad(
          f.worker,
          request,
          () => f.live,
          signal,
        );
        await load(() => Promise.resolve());
        f.peer.transaction(() => {
          f.peer.raw
            .prepare("UPDATE font_preparation_dispatches SET result_id=?")
            .run(result);
          f.peer.raw
            .prepare("UPDATE font_preparation_approvals SET result_hash=?")
            .run(String(other.receipt().result_hash));
        });
        swapped = true;
      }),
    ).rejects.toThrow();
    expect(swapped).toBe(true);
    expect(f.recheck).not.toHaveBeenCalled();
    expect(f.rows()).toEqual([]);
    expect(f.receipt()).toMatchObject({ state: "revoked", result_hash: null });
  });
  expect(other.receipt().state).toBe("consumed");
});

it.each(["receipt", "permission", "session", "cancel", "restart"])(
  "pins the SQLite result and rechecks %s after the asynchronous file check",
  async (fault) => {
    const f = dispatchFixture();
    let changed = false;
    f.recheck.mockImplementation(async () => {
      await Promise.resolve();
      if (fault === "receipt") {
        // Even a self-consistent replacement on the same approval is late.
        const next = randomUUID();
        const hash = sha256Hex(
          JSON.stringify([
            "font-preparation-result-v1",
            f.receipt().binding_hash,
            next,
          ]),
        );
        f.peer.transaction(() => {
          f.peer.raw
            .prepare("UPDATE font_preparation_dispatches SET result_id=?")
            .run(next);
          f.peer.raw
            .prepare("UPDATE font_preparation_approvals SET result_hash=?")
            .run(hash);
        });
      }
      if (fault === "permission")
        f.validateLocked.mockImplementation(() => {
          throw new Error("withdrawn");
        });
      if (fault === "session")
        f.peer.raw.exec("UPDATE web_sessions SET revoked_at='now'");
      if (fault === "cancel") f.controller.abort();
      if (fault === "restart")
        startPreparationApi(f.peer, f.root, f.grant.apiId);
      changed = true;
    });
    await expect(
      f.run(async (request, signal) => {
        const load = acquirePreparationLoad(
          f.worker,
          request,
          () => f.live,
          signal,
        );
        await load(() => Promise.resolve());
      }),
    ).rejects.toThrow();
    expect(changed).toBe(true);
    expect(f.receipt()).toMatchObject({ state: "revoked", result_hash: null });
    expect(f.rows()).toEqual([]);
  },
);

it("rolls back inspection together with a failed receipt write", async () => {
  const f = dispatchFixture();
  f.worker.raw
    .exec(`CREATE TEMP TRIGGER interrupt BEFORE UPDATE OF result_id ON font_preparation_dispatches
    BEGIN SELECT RAISE(ABORT,'failed receipt'); END`);
  let cleaned = false;
  await expect(
    f.run(async (request, signal) => {
      const load = acquirePreparationLoad(
        f.worker,
        request,
        () => f.live,
        signal,
      );
      await expect(load(() => Promise.resolve())).rejects.toThrow();
      // The winner can discard only a running approval. A partial commit
      // would still be visible here, before the issuer has begun cleanup.
      expect(f.receipt()).toMatchObject({
        state: "revoked",
        result_hash: null,
      });
      expect(f.rows()).toEqual([]);
      cleaned = true;
    }),
  ).rejects.toThrow();
  expect(cleaned).toBe(true);
  expect(f.recheck).not.toHaveBeenCalled();
});

it.each(["cancel", "expiry", "restart", "restore", "lease loss"])(
  "rejects a delayed Worker submission after %s without relying on a shared signal",
  async (fault) => {
    const f = dispatchFixture();
    let late: Promise<string> | undefined;
    const result = f.run((request) => {
      const load = acquirePreparationLoad(
        f.worker,
        request,
        () => f.live,
        new AbortController().signal,
      );
      // The Worker has entered running but has not resumed from the probe.
      late = load(() => Promise.resolve());
      if (fault === "cancel") f.controller.abort();
      if (fault === "expiry")
        vi.spyOn(Date, "now").mockReturnValue(Number(f.row().expires_at));
      if (fault === "restart")
        startPreparationApi(f.peer, f.root, f.grant.apiId);
      if (fault === "restore")
        f.peer.settings.upsert(
          "lockdown_generation",
          "changed",
          "owner",
          "date",
        );
      if (fault === "lease loss") f.live.leaseId = randomUUID();
      return late;
    });
    await expect(result).rejects.toThrow();
    await expect(defined(late)).rejects.toThrow();
    expect(f.receipt()).toMatchObject({ state: "revoked", result_hash: null });
    expect(f.rows()).toEqual([]);
    expect(f.recheck).not.toHaveBeenCalled();
  },
);

it.each(["valid", "scope lost", "expired"])(
  "checks a service account receipt after heartbeats (%s)",
  async (stage) => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const f = dispatchFixture({
      type: "service_account",
      id: "account",
      apiKeyId: "key",
    });
    const timestamp = new Date(f.now).toISOString();
    f.db.serviceAccounts.insert({
      id: "account",
      ownerUserId: "alice",
      name: "Test",
      clientType: "generic",
      timestamp,
    });
    f.db.apiKeys.insert({
      id: "key",
      serviceAccountId: "account",
      name: "Test",
      prefix: "test",
      kind: "render",
      secretHash: "private key hash",
      pepperId: "test",
      createdAt: timestamp,
      createdBy: "alice",
      scopes: [
        "render:create",
        "render:project:read",
        "render:fonts:read",
        "render:fonts:write",
      ],
    });
    let submitted = false;
    const outcome = f.run(async (request, signal) => {
      const load = acquirePreparationLoad(
        f.worker,
        request,
        () => f.live,
        signal,
      );
      vi.advanceTimersByTime(5000);
      const result = await load(() => Promise.resolve());
      vi.advanceTimersByTime(5000);
      expect(f.row()).toMatchObject({
        session_binding: null,
        session_expires_at: null,
        result_id: result,
        expires_at: f.now + 20_000,
      });
      expect(JSON.stringify(f.row())).not.toContain("private key hash");
      if (stage === "scope lost")
        f.peer.raw.exec(`UPDATE api_keys SET scopes_json='["render:create"]'`);
      if (stage === "expired") vi.setSystemTime(f.now + 20_000);
      submitted = true;
    });
    if (stage === "valid") await outcome;
    else await expect(outcome).rejects.toThrow();
    expect(submitted).toBe(true);
    expect(f.rows()).toEqual([]);
    expect(f.receipt()).toMatchObject({
      state: stage === "valid" ? "consumed" : "revoked",
      result_hash: null,
    });
  },
);

it("keeps the signed deadline fixed through heartbeats and purges the orphaned receipt", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const f = dispatchFixture();
  let swept = false;
  await expect(
    f.run(async (request, signal) => {
      const load = acquirePreparationLoad(
        f.worker,
        request,
        () => f.live,
        signal,
      );
      const result = await load(() => Promise.resolve());
      const before = f.row();
      vi.advanceTimersByTime(10_000);
      expect(f.row()).toMatchObject({
        session_binding: before.session_binding,
        session_expires_at: f.now + 15_000,
        result_id: result,
        expires_at: before.expires_at,
      });
      expect(f.receipt().expires_at).toBe(f.now + 15_000);
      vi.setSystemTime(f.now + 15_000);
      expect(purgePreparationDispatches(f.peer)).toBe(1);
      expect(f.receipt()).toMatchObject({
        state: "revoked",
        result_hash: null,
      });
      swept = true;
      return result;
    }),
  ).rejects.toThrow();
  expect(swept).toBe(true);
  expect(f.rows()).toEqual([]);
});
