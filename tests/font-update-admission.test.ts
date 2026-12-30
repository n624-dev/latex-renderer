import { dirname } from "node:path";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { FontUpdates, type RendererDatabase } from "@latex-renderer/database";
import { sha256Hex } from "@latex-renderer/shared";
import type { UpdateManagerClient } from "../apps/admin-api/src/services/update-manager.js";
import { localFontCatalogue } from "../packages/renderer-core/src/font-catalogue.js";
import { preparePackEvidence } from "../packages/renderer-core/src/font-pack-evidence.js";
import { fontReviewStore } from "../packages/renderer-core/src/font-review-store.js";
import {
  admitScheduledFontUpdate,
  reconcileScheduledFontUpdate,
} from "../packages/renderer-core/src/font-update-admission.js";
import { fixture } from "./fixtures/google-fonts.js";
import {
  contents,
  decoded,
  good,
  runtime,
  verifyFixture,
} from "./fixtures/official-font-pack.js";
import { defined } from "./helpers/assert-defined.js";
import { authority } from "./helpers/fontsource.js";
import { blob } from "./helpers/font-evidence.js";
import {
  approvalFor,
  encode,
  fontsource,
  release,
} from "./helpers/font-review.js";
import {
  day,
  idle,
  operationId,
  policy,
  retry,
  slotId,
  start,
  tick,
  updater,
  validity,
} from "./fixtures/scheduled-font-update.js";
import { debianFixture } from "./helpers/debian-font.js";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(start);
});
afterEach(() => {
  vi.useRealTimers();
});

function cancelWork(database: RendererDatabase) {
  return (id: string) => {
    new FontUpdates(database.raw).fail(id, "cancelled");
    return Promise.resolve();
  };
}

const interrupt = () => Promise.reject(new Error("stop"));

function checkId(id: string, grantId = operationId) {
  expect(id).toMatch(new RegExp("^" + grantId + "_[A-Za-z0-9_-]{42}$"));
}

function setup(row = defined(fixture().review.styles[0]).record) {
  const store = authority();
  const updates = new FontUpdates(store.db.raw);
  const pin = row.entry.source;
  const targetId = updates.create("owner", pin.source, pin.itemId);
  const view = (allowed = true) =>
    localFontCatalogue({
      records: [row],
      complete: true,
      enabledSources: [pin.source],
    })(() => (allowed ? "acquire" : "read"));
  const catalogue = view();
  const candidate = {
    operationId,
    ownerId: "owner",
    securityVersion: 1,
    targetId,
    revision: 1,
    priority: "normal" as const,
    pin,
    packFilesSha256: null,
    reviewSha256: defined(catalogue.repairBinding(pin)).review,
  };
  const state = vi.fn<UpdateManagerClient["state"]>().mockResolvedValue(idle);
  const deps = {
    database: store.db,
    root: dirname(store.path),
    updateManager: { state },
  };
  const current = vi.fn(() => ({ ...candidate, ...validity, catalogue }));
  const run = (work = cancelWork(store.db)) =>
    admitScheduledFontUpdate(deps, candidate, current, work);
  return {
    store,
    updates,
    targetId,
    catalogue,
    candidate,
    row,
    view,
    deps,
    state,
    current,
    run,
  };
}

it("reads application state before the writer transaction and refuses active, nominated or uncertain states without spending the week", async () => {
  const { store, updates, targetId, candidate, state, current, run } = setup();
  updates.configure(targetId, 0, policy);
  const database = store.db;
  await expect(
    admitScheduledFontUpdate(
      { database, root: dirname(store.path) },
      candidate,
      current,
      cancelWork(database),
    ),
  ).rejects.toThrow();
  state.mockRejectedValueOnce(new Error("unavailable"));
  await expect(run()).rejects.toThrow();
  for (const value of [
    null,
    {},
    { ...idle, version: 2 },
    { ...idle, activeOperationId: "updop_apply" },
    { ...idle, activeOperationId: undefined },
    {
      ...idle,
      lastOperationId: "updop_recovery",
      lastOperationOutcome: "running",
    },
    {
      ...idle,
      lastOperationId: "updop_lost",
      lastOperationOutcome: "unconfirmed",
    },
    { ...idle, lastOperationId: "updop_missing" },
    { ...idle, persistenceError: "sync" },
    { ...idle, lastError: "interrupted" },
    { ...idle, updater: undefined },
    ...[
      { status: "activating", candidateSlotId: "d".repeat(64) },
      { status: "activating" },
      { status: "unavailable" },
      { candidateSlotId: "d".repeat(64) },
      { candidateSlotId: undefined },
      { pending: true },
      { bootstrap: true },
      { running: null },
      { running: { slotId } },
      { running: { ...updater.running, version: "unknown" } },
      { selectedSlotId: "d".repeat(64) },
    ].map((patch) => ({ ...idle, updater: { ...updater, ...patch } })),
  ]) {
    state.mockResolvedValueOnce(value);
    await expect(run()).rejects.toThrow();
  }
  expect(current).not.toHaveBeenCalled();
  expect(updates.history(targetId)).toEqual([]);
  expect(updates.target(targetId).revision).toBe(1);
  state.mockImplementationOnce(() => {
    expect(database.raw.isTransaction).toBe(false);
    return Promise.resolve({
      ...idle,
      lastOperationId: "updop_previous",
      lastOperationOutcome: "succeeded",
    });
  });
  checkId(await run());
  expect(current).toHaveBeenCalledOnce();
});

it("rechecks owner authority after the asynchronous application read", async () => {
  const { store, state, run, updates, targetId } = setup();
  updates.configure(targetId, 0, policy);
  state.mockImplementationOnce(() => {
    store.db.raw.exec("UPDATE users SET security_version=security_version+1");
    return Promise.resolve(idle);
  });
  await expect(run()).rejects.toThrow();
  expect(updates.history(targetId)).toEqual([]);
  expect(updates.target(targetId).revision).toBe(1);
});

it("requires the latest successful scheduled check, a matching attempt and less than one day of age", async () => {
  const { updates, targetId, state, run } = setup();
  updates.configure(targetId, 0, policy);
  for (const refreshEvents of [
    undefined,
    [],
    [tick, tick],
    [{ ...tick, id: "invalid" }],
    [tick, { ...tick, id: "2".repeat(32) }],
    [tick, { ...tick, id: "2".repeat(32), result: "failure" }],
    [{ ...tick, result: "failure" }],
    [{ ...tick, at: new Date(start + 1).toISOString() }],
    [{ ...tick, at: new Date(start - day).toISOString() }],
  ]) {
    state.mockResolvedValueOnce({ ...idle, refreshEvents });
    await expect(run()).rejects.toThrow();
  }
  expect(updates.history(targetId)).toEqual([]);
  vi.setSystemTime(start + day - 1);
  checkId(await run());
});

it("keeps a running attempt in SQLite across restart and counts the week from admission even after interruption", async () => {
  const { store, updates, targetId, catalogue, candidate, run, state } =
    setup();
  updates.configure(targetId, 0, policy);
  await expect(run(interrupt)).rejects.toThrow("stop");
  const old = String(updates.history(targetId)[0]?.id);
  checkId(old);
  store.restart();
  const reopened = new FontUpdates(store.db.raw);
  expect(reopened.history(targetId)).toMatchObject([
    { id: old, status: "running", role: null, startedAt: tick.at },
  ]);
  const deps = {
    database: store.db,
    root: dirname(store.path),
    updateManager: { state },
  };
  const resolve = vi.fn(() => ({
    ...candidate,
    ...validity,
    catalogue,
    ...retry,
    revision: 2,
  }));
  expect(await reconcileScheduledFontUpdate(deps, resolve)).toEqual({
    status: "retry",
    id: old,
  });
  expect(resolve).toHaveBeenCalledWith(targetId);
  const other = reopened.create("owner", candidate.pin.source, "other");
  reopened.configure(other, 0, policy);
  const row = defined(fixture().review.styles[0]).record;
  row.entry.source.itemId = "other";
  const view = localFontCatalogue({
    records: [row],
    complete: true,
    enabledSources: [candidate.pin.source],
  })(() => "acquire");
  const replay = {
    ...candidate,
    targetId: other,
    pin: row.entry.source,
    reviewSha256: defined(view.repairBinding(row.entry.source)).review,
  };
  await expect(
    admitScheduledFontUpdate(
      deps,
      replay,
      () => ({
        ...replay,
        ...validity,
        catalogue: view,
      }),
      cancelWork(store.db),
    ),
  ).rejects.toThrow();
  expect(reopened.target(other).revision).toBe(1);
  const id = "2".repeat(32);
  const next = { ...candidate, revision: 2, operationId: "updop_font_" + id };
  const current = vi.fn(() => ({ ...next, ...validity, catalogue }));
  const refresh = (offset: number) => {
    vi.setSystemTime(start + offset);
    state.mockResolvedValue({
      ...idle,
      refreshEvents: [tick, { ...tick, id, at: new Date().toISOString() }],
    });
  };
  refresh(7 * day - 1);
  await expect(
    admitScheduledFontUpdate(deps, next, current, cancelWork(store.db)),
  ).rejects.toThrow();
  expect(reopened.target(targetId).revision).toBe(2);
  expect(current).toHaveBeenCalledOnce();
  refresh(7 * day);
  await expect(
    admitScheduledFontUpdate(deps, next, () => undefined, cancelWork(store.db)),
  ).rejects.toThrow();
  await expect(
    admitScheduledFontUpdate(deps, next, current, interrupt),
  ).rejects.toThrow("stop");
  expect(current).toHaveBeenCalledTimes(2);
  expect(await reconcileScheduledFontUpdate(deps, resolve, old)).toEqual({
    status: "cancelled",
    id: old,
  });
  expect(resolve).toHaveBeenCalledOnce();
  const nextId = String(reopened.history(targetId)[0]?.id);
  checkId(nextId, next.operationId);
  expect(reopened.history(targetId)).toMatchObject([
    { id: nextId, status: "running" },
    { id: old, interrupted: true, status: "failed" },
  ]);
});

it.each([
  "default",
  "security only",
  "priority",
  "hold",
  "revision",
  "revoked",
  "owner",
  "other target owner",
  "missing grant",
  "operation",
  "review",
  "manual",
  "pin",
  "version",
  "disabled",
  "denied",
  "expired",
  "future",
  "withdrawn",
  "missing revocation status",
])("refuses %s without consuming the weekly slot", async (reason) => {
  const {
    store,
    updates,
    targetId,
    candidate: original,
    row,
    view,
    deps,
  } = setup();
  const { db } = store;
  const candidate = {
    ...original,
    priority:
      reason === "priority" ? ("security" as const) : ("normal" as const),
  };
  if (reason === "default") candidate.revision = 0;
  else
    updates.configure(targetId, 0, {
      ...policy,
      normal: reason !== "security only",
      security: true,
      pin:
        reason === "hold"
          ? { ...candidate.pin, version: "b".repeat(40) }
          : null,
    });
  if (reason === "revision") updates.configure(targetId, 1, policy);
  if (reason === "revoked")
    db.raw.exec("UPDATE users SET security_version=security_version+1");
  if (reason === "disabled") db.raw.exec("UPDATE users SET status='disabled'");
  if (reason === "manual") defined(row.entry.license).basis = "declaration";
  if (reason === "review") row.path = "ofl/test/Other.ttf";
  if (reason === "other target owner") {
    db.users.insertInvitation({
      id: "other",
      displayName: "Other",
      role: "admin",
      createdBy: "test",
      timestamp: tick.at,
    });
    candidate.ownerId = "other";
  }
  const current = {
    ...candidate,
    ...validity,
    catalogue: view(reason !== "denied"),
  };
  if (reason === "owner") current.ownerId = "other";
  if (reason === "operation") current.operationId = "updop_other";
  if (reason === "pin")
    current.pin = { ...candidate.pin, artifact: blob("different") };
  if (reason === "version")
    current.pin = { ...candidate.pin, version: "b".repeat(40) };
  if (reason === "expired") current.expiresAt = start;
  if (reason === "future") current.observedAt = start + 1;
  if (reason === "withdrawn") current.revoked = true;
  if (reason === "missing revocation status")
    Reflect.deleteProperty(current, "revoked");
  const before = updates.target(targetId).revision;
  await expect(
    admitScheduledFontUpdate(
      deps,
      candidate,
      () => (reason === "missing grant" ? undefined : current),
      cancelWork(db),
    ),
  ).rejects.toThrow();
  expect(updates.history(targetId)).toEqual([]);
  expect(updates.target(targetId).revision).toBe(before);
});

it("rechecks cancellation and expiry after resolving the live grant under the writer lock", async () => {
  const { updates, targetId, deps, candidate, current } = setup();
  updates.configure(targetId, 0, policy);
  for (const reason of ["cancel", "expire approval", "expire check"]) {
    const stop = new AbortController();
    let locked = false;
    await expect(
      admitScheduledFontUpdate(
        deps,
        candidate,
        () => {
          locked = deps.database.raw.isTransaction;
          if (reason === "cancel") stop.abort();
          if (reason === "expire check") vi.setSystemTime(start + day);
          if (reason === "expire approval") {
            vi.setSystemTime(start + 1);
            return { ...current(), expiresAt: start + 1 };
          }
          return current();
        },
        cancelWork(deps.database),
        stop.signal,
      ),
    ).rejects.toThrow();
    expect(locked).toBe(true);
  }
  expect(updates.history(targetId)).toEqual([]);
});

it.each(["github-releases", "fontsource"] as const)(
  "checks live %s approval, expiry and revocation on an independent connection",
  async (source) => {
    const file = authority();
    const peer = file.open();
    onTestFinished(() => peer.close());
    const input = {
      ...(source === "fontsource" ? fontsource() : release()),
      observedAt: start,
      expiresAt: start + 8 * day,
    };
    const approval = approvalFor(input);
    const { pin, sha256 } = approval;
    const approvals = [approval];
    const trust = {
      now: () => Date.now(),
      current: () => ({ complete: true, approvals }),
    };
    const writer = fontReviewStore(file.db, trust);
    writer.add(pin, encode(input));
    const store = fontReviewStore(peer, trust).forActor(
      () => "acquire",
      [source],
    );
    const updates = new FontUpdates(file.db.raw);
    const targetId = updates.create("owner", source, pin.itemId);
    updates.configure(targetId, 0, policy);
    const run = (revision = 1, id = tick.id, reviewSha256 = sha256) => {
      const candidate = {
        targetId,
        operationId: "updop_font_" + id,
        ownerId: "owner",
        securityVersion: 1,
        revision,
        priority: "normal" as const,
        pin,
        packFilesSha256: null,
        reviewSha256,
      };
      const state = () =>
        Promise.resolve({
          ...idle,
          refreshEvents: [{ ...tick, id, at: new Date().toISOString() }],
        });
      return admitScheduledFontUpdate(
        {
          database: file.db,
          root: dirname(file.path),
          updateManager: { state },
        },
        candidate,
        () => ({
          ...candidate,
          ...validity,
          expiresAt: start + 9 * day,
          store,
        }),
        (id) => {
          updates.fail(id, "interrupted");
          return Promise.resolve();
        },
      );
    };
    if (source === "fontsource") {
      file.db.raw.exec("UPDATE fontsource_continuity SET paused=1");
      await expect(run()).rejects.toThrow();
      file.db.raw.exec("UPDATE fontsource_continuity SET paused=0");
    }
    await expect(
      run(1, tick.id, sha256Hex(encode(input.record))),
    ).rejects.toThrow();
    // Matching archived bytes alone cannot replace the independent register.
    approvals.pop();
    await expect(run()).rejects.toThrow();
    approvals.push(approval);
    vi.setSystemTime(input.expiresAt);
    await expect(run()).rejects.toThrow();
    vi.setSystemTime(start);
    expect(updates.history(targetId)).toEqual([]);
    checkId(await run());
    vi.setSystemTime(start + 7 * day);
    expect(store.reviewed(pin)).toBeDefined();
    writer.revoke(pin, sha256);
    await expect(run(2, "2".repeat(32))).rejects.toThrow();
    expect(updates.target(targetId).revision).toBe(2);
  },
);

it("binds the ordered pack plan to the reviewed release", async () => {
  const file = authority();
  const { db } = file;
  const { evidence } = await preparePackEvidence(
    {
      pins: [good.pin],
      packs: new Map([[good.pin.subject.id, good.detached]]),
      runtimeDigest: runtime,
      verify: verifyFixture,
    },
    (hash) => Buffer.from(defined(contents.get(hash))),
    () => {},
  );
  const updates = new FontUpdates(db.raw);
  const pin = good.pin.subject;
  const targetId = updates.create("owner", "official-pack", pin.id);
  updates.configure(targetId, 0, policy);
  const candidate = {
    targetId,
    ownerId: "owner",
    revision: 1,
    securityVersion: 1,
    priority: "normal" as const,
    operationId,
    pin,
    packFilesSha256: evidence.filesSha256,
    reviewSha256: sha256Hex(JSON.stringify(evidence)),
  };
  for (const changed of ["files", "digest", "review", ""]) {
    const files = structuredClone(decoded.files);
    if (changed === "files") defined(files[0]).filename = "Other.ttf";
    const attempt = { ...candidate };
    if (changed === "digest")
      attempt.packFilesSha256 = blob("wrong plan").sha256;
    if (changed === "review")
      attempt.reviewSha256 = blob("other evidence").sha256;
    const run = admitScheduledFontUpdate(
      {
        database: db,
        root: dirname(file.path),
        updateManager: { state: () => Promise.resolve(idle) },
      },
      attempt,
      () => ({
        ...attempt,
        ...validity,
        evidence,
        files,
      }),
      cancelWork(db),
    );
    if (changed) await expect(run).rejects.toThrow();
    else checkId(await run);
  }
});

it("checks Debian approval against the full review including the archive member", async () => {
  const { candidate, row, view, updates, targetId, deps, run } = setup(
    debianFixture(start).record,
  );
  updates.configure(targetId, 0, policy);
  row.member = "usr/share/fonts/truetype/axis/Other.ttf";
  await expect(
    admitScheduledFontUpdate(
      deps,
      candidate,
      () => ({
        ...candidate,
        ...validity,
        catalogue: view(),
      }),
      cancelWork(deps.database),
    ),
  ).rejects.toThrow();
  expect(updates.history(targetId)).toEqual([]);
  checkId(await run());
});

it("holds the share across state, committed work and asynchronous error cleanup", async () => {
  const { store, state, deps, updates, targetId, run } = setup();
  updates.configure(targetId, 0, policy);
  const peer = store.open();
  onTestFinished(() => peer.close());
  const current = vi.fn(() => "denied" as const);
  const probe = (id: string) =>
    reconcileScheduledFontUpdate(
      { database: peer, root: deps.root },
      current,
      id,
    );
  state.mockImplementationOnce(async () => {
    expect(store.db.raw.isTransaction).toBe(false);
    // Naming an ID forces the exclusive lock even with an empty history.
    expect(await probe(operationId)).toEqual({ status: "busy" });
    return idle;
  });
  await expect(
    run(async (id) => {
      checkId(id);
      expect(new FontUpdates(peer.raw).history(targetId)).toMatchObject([
        { id, status: "running" },
      ]);
      try {
        expect(await probe(id)).toEqual({ status: "busy" });
        throw new Error("lost owner");
      } finally {
        vi.setSystemTime(start + 10 * day);
        expect(await probe(id)).toEqual({ status: "busy" });
      }
    }),
  ).rejects.toThrow("lost owner");
  expect(current).not.toHaveBeenCalled();
  const id = String(updates.history(targetId)[0]?.id);
  expect(await probe(id)).toEqual({ status: "cancelled", id });
});

it("rolls back a failed insertion and spends one check across simultaneous targets", async () => {
  const { store, deps, updates, targetId, candidate, current, run } = setup();
  updates.configure(targetId, 0, policy);
  const work = vi.fn(cancelWork(store.db));
  store.db.raw
    .exec(`CREATE TEMP TRIGGER stop_start AFTER INSERT ON font_update_operations
    BEGIN UPDATE users SET security_version=security_version+1; END`);
  await expect(run(work)).rejects.toThrow("Unconfirmed");
  expect(current).toHaveBeenCalledOnce();
  expect(store.db.users.get("owner")?.security_version).toBe(1);
  expect(work).not.toHaveBeenCalled();
  expect(updates.target(targetId).revision).toBe(1);
  expect(updates.history(targetId)).toEqual([]);
  store.db.raw.exec("DROP TRIGGER stop_start");
  const peer = store.open();
  onTestFinished(() => peer.close());
  const row = defined(fixture().review.styles[1]).record;
  const pin = row.entry.source;
  const other = updates.create("owner", pin.source, pin.itemId);
  updates.configure(other, 0, policy);
  const catalogue = localFontCatalogue({
    records: [row],
    complete: true,
    enabledSources: [pin.source],
  })(() => "acquire");
  const plan = {
    ...candidate,
    targetId: other,
    pin,
    reviewSha256: defined(catalogue.repairBinding(pin)).review,
  };
  const grant = vi.fn(() => ({ ...plan, ...validity, catalogue }));
  current.mockClear();
  // Both writers end their operation synchronously, so only the refresh
  // history can keep the second target out after the first commit.
  const results = await Promise.allSettled([
    run(work),
    admitScheduledFontUpdate(
      { ...deps, database: peer },
      plan,
      grant,
      cancelWork(peer),
    ),
  ]);
  expect(results.map((r) => r.status).sort()).toEqual([
    "fulfilled",
    "rejected",
  ]);
  expect(current.mock.calls.length + grant.mock.calls.length).toBe(1);
  const history = [...updates.history(targetId), ...updates.history(other)];
  expect(history).toHaveLength(1);
  checkId(String(history[0]?.id));
});

it.each(["expired", "revoked", "disabled", "unknown"])(
  "reopens an automatic operation with %s approval",
  async (reason) => {
    const { store, updates, targetId, current, run } = setup();
    updates.configure(targetId, 0, policy);
    await expect(run(interrupt)).rejects.toThrow("stop");
    const id = String(updates.history(targetId)[0]?.id);
    store.restart();
    const database = store.db;
    const grant = { ...current(), ...retry, revision: 2 };
    if (reason === "expired") vi.setSystemTime(grant.expiresAt);
    if (reason === "revoked") grant.revoked = true;
    if (reason === "disabled")
      database.raw.exec("UPDATE users SET status='disabled'");
    const result = await reconcileScheduledFontUpdate(
      { database, root: dirname(store.path) },
      () => (reason === "unknown" ? undefined : grant),
    );
    expect(result).toEqual(
      reason === "unknown"
        ? { status: "blocked" }
        : { status: "cancelled", id },
    );
    expect(new FontUpdates(database.raw).history(targetId)).toMatchObject([
      { id, status: reason === "unknown" ? "running" : "failed" },
    ]);
  },
);
