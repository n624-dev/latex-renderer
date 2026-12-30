import {
  cpSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import {
  FontUpdates,
  openStorageDirectory,
  pinnedFontIds,
  revisionFontIds,
  storedFontReviews,
  RendererDatabase,
} from "@latex-renderer/database";
import { fontInspectionSchema } from "../packages/contracts/src/font-supply.js";
import { sha256Hex } from "@latex-renderer/shared";
import { renderFonts } from "../apps/renderer-worker/src/render-fonts.js";
import { fontBackupRows } from "../deploy/scripts/backup-boundary.mjs";
import { acquireMutationLockOnHandle } from "../deploy/scripts/mutation-lock.mjs";
import { pinRenderFonts } from "../packages/database/src/font-selection.js";
import {
  reconcileFontUpdate,
  withFontUpdateOwner,
  withFontUpdateWorker,
  type FontRetryReview,
  type FontUpdateAttempt,
} from "../packages/database/src/font-update-restart.js";
import { localFontCatalogue } from "../packages/renderer-core/src/font-catalogue.js";
import {
  admitScheduledFontUpdate,
  reconcileScheduledFontUpdate,
} from "../packages/renderer-core/src/font-update-admission.js";
import {
  idle,
  operationId,
  policy,
  start as now,
  tick,
  validity,
} from "./fixtures/scheduled-font-update.js";
import { fontReviewStore } from "../packages/renderer-core/src/font-review-store.js";
import { RendererFontStore } from "../packages/renderer-core/src/font-store.js";
import { decoded, good } from "./fixtures/official-font-pack.js";
import { defined } from "./helpers/assert-defined.js";
import {
  blob,
  fontUpdateWorker,
  unpackedRegistration,
  type WorkerAdapter,
} from "./helpers/font-evidence.js";
import {
  approvalFor,
  encode,
  fontsource,
  insertArchivedReview,
  release,
} from "./helpers/font-review.js";
import { authority } from "./helpers/fontsource.js";

const week = 7 * 86400000;
const scheduled = {
  type: "automatic-apply",
  operationId,
} as const;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
});
afterEach(() => {
  vi.useRealTimers();
});

function item(digit: string, version = digit) {
  const entry = unpackedRegistration("owner", digit);
  const pin = { ...defined(entry.record.source), version: version.repeat(40) };
  entry.record.source = pin;
  const output = "output version " + version;
  entry.contents[0] = output;
  entry.record.output = blob(output);
  Object.assign(entry.row, entry.record.output);
  return { ...entry, pin };
}

function fixture() {
  const store = authority();
  const root = dirname(store.path);
  const updates = () => new FontUpdates(store.db.raw);
  const targetId = updates().create("owner", "google-fonts", "sample");
  updates().configure(targetId, 0, policy);
  const candidate = (entry: ReturnType<typeof item>) => ({
    targetId,
    revision: updates().target(targetId).revision,
    ownerId: "owner",
    securityVersion: 1,
    type: "apply" as const,
    pin: entry.pin,
    reviewSha256: blob("current review").sha256,
    packFilesSha256: null,
    observedAt: now - 1,
    expiresAt: now + 2 * week,
    requestedBytes: 4096,
    maxUserStorageBytes: 2 ** 30,
    minFreeStorageBytes: 0,
  });
  const admit =
    (plan: FontUpdateAttempt, db = store.db) =>
    (id: string, at: string, _grantId?: string, directoryId?: string) => {
      new FontUpdates(db.raw).start(
        plan.targetId,
        plan.revision,
        {
          id,
          ...(directoryId ? { directoryId } : {}),
          type: plan.type,
          pin: plan.pin,
          priority: "normal",
        },
        at,
      );
      return id;
    };
  const own = (plan: FontUpdateAttempt, work: (id: string) => Promise<void>) =>
    withFontUpdateOwner(store.db, root, plan, admit(plan), work);
  const stage = (id: string, entry: ReturnType<typeof item>, stop = "") => {
    updates().stage(id, [entry]);
    if (stop === "reserved") throw new Error("stop");
    for (const text of entry.contents) {
      writeFileSync(join(root, "fonts", blob(text).sha256), text);
      if (stop === "partial") throw new Error("stop");
    }
    if (stop === "written") throw new Error("stop");
    updates().finishStage(id, [entry.row.id]);
  };
  const activate = (
    id: string,
    expectedActive: string | null,
    worker = fontUpdateWorker(),
  ) =>
    updates().switchSelection(
      root,
      {
        id,
        expectedActive,
        action: "activate",
        revision: updates().target(targetId).revision,
      },
      worker,
    );
  const latest = () => defined(updates().history(targetId)[0]);
  const interrupt = async (
    plan: FontUpdateAttempt,
    work?: (id: string) => void,
  ) => {
    await expect(
      own(plan, (id) => {
        work?.(id);
        return Promise.reject(new Error("stop"));
      }),
    ).rejects.toThrow("stop");
    return String(defined(updates().history(plan.targetId)[0]).id);
  };
  return {
    store,
    root,
    targetId,
    updates,
    candidate,
    admit,
    own,
    stage,
    activate,
    latest,
    interrupt,
  };
}

function queue(db: RendererDatabase, font: string) {
  db.transaction(() => {
    db.raw.exec(`
      INSERT INTO service_accounts(id,owner_user_id,name,client_type,created_at,updated_at)
        VALUES ('account','owner','Test','generic','date','date');
      INSERT INTO api_keys(id,service_account_id,name,prefix,secret_hash,pepper_id,scopes_json,created_at,created_by)
        VALUES ('key','account','Test','prefix','hash','v1','[]','date','test');
      INSERT INTO sources(id,owner_user_id,size,sha256,storage_key,status,created_at,updated_at,expires_at)
        VALUES ('source','owner',0,printf('%064d',0),'storage','ready','date','date','expiry');
      INSERT INTO jobs(id,user_id,service_account_id,api_key_id,status,renderer_version,source_size,source_sha256,created_at,updated_at,source_id,queued_at)
        VALUES ('job','owner','account','key','queued','test',0,printf('%064d',0),'date','date','source','date');
    `);
    pinRenderFonts(db, {
      id: "job",
      userId: "owner",
      engine: "lualatex",
      fontIds: [font],
    });
  });
}

function scheduledReview(entry: ReturnType<typeof item>) {
  const { original, output, license } = entry.record;
  // This catalogue serves the WOFF2 directly.
  entry.pin.artifact = original;
  const catalogue = localFontCatalogue({
    records: [
      {
        entry: {
          source: entry.pin,
          original,
          license,
          filename: "Test.woff2",
          version: entry.row.version,
          faces: [
            {
              index: 0,
              family: "Test",
              style: "Regular",
              weight: 400,
              postScriptName: "Test-Regular",
            },
          ],
          engines: ["lualatex"],
        },
        path: "ofl/test/Test.woff2",
        member: null,
        releaseAssetPath: null,
        chargedBytes: 4096,
        output,
      },
    ],
    complete: true,
    enabledSources: ["google-fonts"],
  })(() => "acquire");
  return {
    ...validity,
    catalogue,
    reviewSha256: defined(catalogue.repairBinding(entry.pin)).review,
  };
}

function runUpdate(
  { store, root, own, candidate }: ReturnType<typeof fixture>,
  entry: ReturnType<typeof item>,
  review: ReturnType<typeof scheduledReview> | undefined,
  work: (id: string) => Promise<void>,
  event = tick,
) {
  if (!review) return own(candidate(entry), work);
  const plan = {
    ...candidate(entry),
    ...scheduled,
    operationId: "updop_font_" + event.id,
    priority: "normal" as const,
    reviewSha256: review.reviewSha256,
  };
  return admitScheduledFontUpdate(
    {
      database: store.db,
      root,
      updateManager: {
        state: () => Promise.resolve({ ...idle, refreshEvents: [event] }),
      },
    },
    plan,
    () => ({ ...plan, ...review }),
    work,
  );
}

const stops = [
  "admitted",
  "reserved",
  "partial",
  "written",
  "prepared",
  "loaded",
  "commit",
  "reply",
];
it.each(
  stops.flatMap((stop) => [
    { stop, mode: "manual" },
    { stop, mode: "scheduled" },
  ]),
)(
  "reopens $mode after stopping at $stop and preserves the Job's exact original files",
  async ({ stop, mode }) => {
    const f = fixture();
    const { store, root, own, candidate, stage, activate, latest } = f;
    const first = item("1");
    await own(candidate(first), (id) => {
      stage(id, first);
      return activate(id, null);
    });
    const active = String(latest().id);
    queue(store.db, first.row.id);
    const next = item("2");
    const review = mode === "scheduled" ? scheduledReview(next) : undefined;
    const worker = fontUpdateWorker();
    const load = vi.fn(worker.loadAndVerify.bind(worker));
    let reachedReply = false;
    await expect(
      runUpdate(f, next, review, async (id) => {
        if (stop === "admitted") throw new Error("stop");
        stage(id, next, stop);
        if (stop === "prepared") throw new Error("stop");
        if (stop === "commit")
          store.db.raw
            .exec(`CREATE TEMP TRIGGER before_commit AFTER UPDATE OF status ON font_update_operations
          WHEN NEW.status='succeeded' BEGIN SELECT RAISE(ABORT,'stop'); END`);
        await activate(id, active, {
          ...worker,
          loadAndVerify: load,
          recheckHandoff: () =>
            stop === "loaded"
              ? Promise.reject(new Error("stop"))
              : Promise.resolve(),
        });
        reachedReply = true;
        throw new Error("stop");
      }),
    ).rejects.toThrow("stop");
    const id = String(latest().id);
    if (review) expect(id.startsWith(operationId + "_")).toBe(true);
    const published = stop === "reply";
    expect(reachedReply).toBe(published);
    expect(load).toHaveBeenCalledTimes(
      ["loaded", "commit", "reply"].includes(stop) ? 1 : 0,
    );
    store.restart();
    const checkDrawing = async () => {
      expect(store.db.fonts.list("owner").map((row) => row.id)).toEqual([
        published ? next.row.id : first.row.id,
      ]);
      expect(pinnedFontIds(store.db, "job")).toEqual([first.row.id]);
      expect(await renderFonts(store.db, root, "job")).toMatchObject([
        { sha256: first.row.sha256 },
      ]);
      expect(
        store.db.raw.prepare("SELECT status FROM jobs WHERE id='job'").get()
          ?.status,
      ).toBe("queued");
    };
    await checkDrawing();
    const resolve = vi.fn(() => candidate(next));
    const reconcile = (expectedId?: string) =>
      review
        ? reconcileScheduledFontUpdate(
            { database: store.db, root },
            () => ({ ...resolve(), ...scheduled, ...review }),
            expectedId,
          )
        : reconcileFontUpdate(store.db, root, resolve, expectedId);
    const result = { id, status: published ? "completed" : "retry" };
    if (review && published)
      expect(await reconcile(operationId)).toEqual({ status: "blocked" });
    expect(await reconcile(published ? id : undefined)).toEqual(result);
    const history = f.updates().history(f.targetId);
    expect(history).toHaveLength(2);
    expect(latest()).toMatchObject(
      published
        ? { status: "succeeded", role: "active" }
        : { status: "failed", role: null, error: "interrupted" },
    );
    vi.setSystemTime(now + 1000);
    store.restart();
    expect(await reconcile(id)).toEqual(result);
    expect(await reconcile()).toEqual({
      status: "idle",
    });
    expect(f.updates().history(f.targetId)).toEqual(history);
    expect(resolve).toHaveBeenCalledTimes(published ? 0 : 2);
    await checkDrawing();
  },
);

it("requires a new weekly admission and rejects an earlier load on the same Worker", async () => {
  const { store, root, candidate, own, stage, activate, latest, admit } =
    fixture();
  const entry = item("1");
  const plan = { ...candidate(entry), ...scheduled };
  const worker = fontUpdateWorker();
  let prior: Awaited<ReturnType<WorkerAdapter["loadAndVerify"]>> | undefined;
  await expect(
    own(plan, (id) => {
      stage(id, entry);
      return activate(id, null, {
        ...worker,
        async loadAndVerify(...args) {
          prior = await worker.loadAndVerify(...args);
          throw new Error("stop");
        },
      });
    }),
  ).rejects.toThrow("stop");
  const old = String(latest().id);
  store.restart();
  const fresh = item("2", "1");
  const next = {
    ...candidate(fresh),
    type: plan.type,
    operationId: "updop_font_" + "2".repeat(32),
  };
  expect(await reconcileFontUpdate(store.db, root, () => next)).toEqual({
    id: old,
    status: "retry",
  });
  await expect(own(next, () => Promise.resolve())).rejects.toThrow();
  vi.setSystemTime(now + week);
  const work = vi.fn(async () => {});
  await expect(
    withFontUpdateOwner(
      store.db,
      root,
      next,
      () => {
        throw new Error("revoked");
      },
      work,
    ),
  ).rejects.toThrow("revoked");
  expect(work).not.toHaveBeenCalled();
  const review = vi.fn(admit(next));
  await withFontUpdateOwner(store.db, root, next, review, async (id) => {
    expect(id).not.toBe(old);
    stage(id, fresh);
    const current = fontUpdateWorker();
    await expect(
      activate(id, null, {
        ...current,
        loadAndVerify: (challenge) => {
          expect(challenge.nonce).not.toBe(defined(prior).nonce);
          return Promise.resolve(defined(prior));
        },
      }),
    ).rejects.toThrow(/stale/);
    await activate(id, null, current);
  });
  expect(review).toHaveBeenCalledOnce();
  expect(latest().status).toBe("succeeded");
});

it("spends the refresh in the admission transaction across targets, reviews and restarts", async () => {
  const { store, root, candidate, admit, interrupt, updates, targetId } =
    fixture();
  const first = { ...candidate(item("1")), ...scheduled };
  const work = vi.fn(() => Promise.resolve());
  const start = vi.fn(admit(first));
  for (const operationId of [
    "",
    "updop_font_bad",
    scheduled.operationId + "_copy",
  ]) {
    await expect(
      withFontUpdateOwner(
        store.db,
        root,
        { ...first, operationId },
        start,
        work,
      ),
    ).rejects.toThrow();
  }
  expect(start).not.toHaveBeenCalled();
  const prepare = () => {
    expect(store.db.raw.isTransaction).toBe(false);
    return Promise.resolve(first);
  };
  await expect(
    withFontUpdateOwner(
      store.db,
      root,
      prepare,
      (id, at, grantId, directoryId) => {
        expect(store.db.raw.isTransaction).toBe(true);
        expect(grantId).toBe(first.operationId);
        expect(id.startsWith(grantId + "_")).toBe(true);
        start(id, at, grantId, directoryId);
        throw new Error("rollback");
      },
      work,
    ),
  ).rejects.toThrow("rollback");
  expect(updates().target(targetId).revision).toBe(1);
  const id = await interrupt(first);
  expect(id).toBe(start.mock.calls[0]?.[0]);
  expect(id.startsWith(scheduled.operationId + "_")).toBe(true);
  expect(id.length).toBeLessThanOrEqual(86);
  store.restart();
  expect(await reconcileFontUpdate(store.db, root, () => "denied")).toEqual({
    id,
    status: "cancelled",
  });
  store.restart();
  const other = updates().create("owner", "google-fonts", "other");
  updates().configure(other, 0, policy);
  const replacement = {
    ...first,
    targetId: other,
    pin: { ...first.pin, itemId: "other" },
  };
  const replay = async (plan: FontUpdateAttempt) => {
    const retry = vi.fn(admit(plan));
    await expect(
      withFontUpdateOwner(store.db, root, plan, retry, work),
    ).rejects.toThrow("Unconfirmed");
    expect(retry).not.toHaveBeenCalled();
    expect(work).not.toHaveBeenCalled();
  };
  await replay(replacement);
  expect(updates().target(other).revision).toBe(1);
  vi.setSystemTime(now + week);
  await replay({
    ...first,
    revision: 2,
    reviewSha256: blob("new review").sha256,
  });
  expect(updates().target(targetId).revision).toBe(2);
  const manual = await interrupt(candidate(item("1")));
  expect(manual.startsWith("updop_f1_")).toBe(true);
});

it("admits a single writer for competing grants on the same refresh", async () => {
  const { store, root, candidate, admit, updates } = fixture();
  const other = updates().create("owner", "google-fonts", "other");
  updates().configure(other, 0, policy);
  const a = { ...candidate(item("1")), ...scheduled };
  const b = {
    ...a,
    targetId: other,
    pin: { ...a.pin, itemId: "other" },
    reviewSha256: blob("other").sha256,
  };
  const peer = store.open();
  try {
    const run = (db: RendererDatabase, plan: FontUpdateAttempt) =>
      withFontUpdateOwner(db, root, plan, admit(plan, db), (id) => {
        // Release the running slot before the next writer, leaving only the refresh fence.
        new FontUpdates(db.raw).fail(id, "cancelled");
        return Promise.resolve();
      });
    const results = await Promise.allSettled([run(store.db, a), run(peer, b)]);
    expect(results.map((r) => r.status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    expect([
      ...updates().history(a.targetId),
      ...updates().history(other),
    ]).toHaveLength(1);
  } finally {
    peer.close();
  }
});

it("preserves an interrupted operation whose refresh no longer matches its binding", async () => {
  const { store, root, candidate, interrupt, latest } = fixture();
  const id = await interrupt({ ...candidate(item("1")), ...scheduled });
  const changed = id.replace(
    scheduled.operationId,
    "updop_font_" + "2".repeat(32),
  );
  store.db.raw.exec("DROP TRIGGER immutable_font_update_request");
  store.db.raw
    .prepare("UPDATE font_update_operations SET id=? WHERE id=?")
    .run(changed, id);
  store.restart();
  const resolve = vi.fn(() => "denied" as const);
  expect(await reconcileFontUpdate(store.db, root, resolve)).toEqual({
    status: "blocked",
  });
  expect(resolve).not.toHaveBeenCalled();
  expect(latest()).toMatchObject({ id: changed, status: "running" });
});

function barrier() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
}

it("excludes recovery from admission through handoff, including a Worker surviving its owner", async () => {
  const { store, root, own, candidate, stage, latest, admit } = fixture();
  const other = store.open();
  const entry = item("1");
  const resolve = vi.fn(() => candidate(entry));
  const probe = () => reconcileFontUpdate(other, root, resolve);
  const joined = barrier();
  const finish = barrier();
  let worker: Promise<void> | undefined;
  try {
    await expect(
      own(candidate(entry), async (id) => {
        vi.setSystemTime(now + week);
        expect(await probe()).toEqual({ status: "busy" });
        const start = vi.fn(admit(candidate(entry), other));
        await expect(
          withFontUpdateOwner(other, root, candidate(entry), start, () =>
            Promise.resolve(),
          ),
        ).rejects.toThrow();
        expect(start).not.toHaveBeenCalled();
        stage(id, entry);
        expect(await probe()).toEqual({ status: "busy" });
        worker = withFontUpdateWorker(
          other,
          root,
          id,
          () => true,
          () => {
            joined.release();
            return finish.wait;
          },
        );
        await Promise.race([joined.wait, worker]);
        throw new Error("owner lost");
      }),
    ).rejects.toThrow("owner lost");
    store.restart();
    expect(await reconcileFontUpdate(store.db, root, resolve)).toEqual({
      status: "busy",
    });
    expect(resolve).not.toHaveBeenCalled();
    const id = String(latest().id);
    finish.release();
    await worker;
    expect(await probe()).toEqual({ status: "retry", id });
    await expect(
      withFontUpdateWorker(
        other,
        root,
        id,
        () => true,
        () => Promise.resolve(),
      ),
    ).rejects.toThrow();
  } finally {
    finish.release();
    await worker;
    other.close();
  }
});

it.each([
  "denied",
  "expired",
  "review",
  "revision",
  "version",
  "artifact",
  "disabled",
  "credentials",
  "quota",
  "free",
  "lockdown",
  "owner",
  "type",
])("cancels on current %s without creating any replacement", async (reason) => {
  const { store, root, candidate, interrupt, latest, targetId, updates } =
    fixture();
  const entry = item("1");
  const id = await interrupt(candidate(entry));
  store.restart();
  const grant: FontRetryReview = candidate(entry);
  if (reason === "expired") grant.expiresAt = now;
  if (reason === "review") grant.reviewSha256 = blob("replacement").sha256;
  if (reason === "revision") grant.revision++;
  if (reason === "version") grant.pin = item("2").pin;
  if (reason === "artifact")
    grant.pin = { ...entry.pin, artifact: blob("different") };
  if (reason === "owner") grant.ownerId = "other";
  if (reason === "type") grant.type = "automatic-apply";
  if (reason === "quota") grant.maxUserStorageBytes = 1;
  if (reason === "free") grant.minFreeStorageBytes = 2 ** 52;
  if (reason === "disabled")
    store.db.raw.exec("UPDATE users SET status='disabled'");
  if (reason === "credentials") {
    store.db.raw.exec("UPDATE users SET security_version=2");
    grant.securityVersion = 2;
  }
  if (reason === "lockdown")
    store.db.raw.exec(
      `UPDATE system_settings SET value_json='"lockdown"' WHERE key='maintenance_mode'`,
    );
  expect(
    await reconcileFontUpdate(store.db, root, () =>
      reason === "denied" ? "denied" : grant,
    ),
  ).toEqual({ id, status: "cancelled" });
  expect(latest()).toMatchObject({ status: "failed", error: "cancelled" });
  expect(updates().history(targetId)).toHaveLength(1);
});

function providerReview(
  f: ReturnType<typeof fixture>,
  source: "github-releases" | "fontsource",
) {
  const input = {
    ...(source === "fontsource" ? fontsource() : release()),
    observedAt: now,
    expiresAt: now + week,
  };
  const approval = approvalFor(input);
  const { pin, sha256 } = approval;
  const peer = f.store.open();
  onTestFinished(() => peer.close());
  const writer = fontReviewStore(peer, {
    now: () => Date.now(),
    current: () => ({ complete: true, approvals: [approval] }),
  });
  const store = writer.forActor(() => "acquire", [source]);
  const targetId = f.updates().create("owner", source, pin.itemId);
  f.updates().configure(targetId, 0, policy);
  const plan = {
    ...f.candidate(item("1")),
    pin,
    targetId,
    reviewSha256: sha256,
  };
  return {
    plan,
    store,
    save: () => writer.add(pin, encode(input)),
    revoke: () => writer.revoke(pin, sha256),
    reviewed: () => store.reviewed(pin),
  };
}

for (const source of ["github-releases", "fontsource"] as const) {
  it(`requires the complete saved ${source} approval and the live actor view`, async () => {
    const f = fixture();
    const { plan, save, reviewed } = providerReview(f, source);
    const attempt = { ...plan, ...scheduled };
    const start = vi.fn(f.admit(attempt));
    const run = (reviewSha256: string) =>
      withFontUpdateOwner(
        f.store.db,
        f.root,
        { ...attempt, reviewSha256 },
        start,
        () => Promise.reject(new Error("stop")),
      );
    expect(reviewed()).toBeUndefined();
    await expect(run(plan.reviewSha256)).rejects.toThrow("Unconfirmed");
    save();
    const saved = defined(storedFontReviews(f.store.db.raw)[0]);
    const live = defined(reviewed());
    expect(live.reviewSha256).toBe(plan.reviewSha256);
    expect(saved.sha256).toBe(live.reviewSha256);
    await expect(run(sha256Hex(encode(saved.record)))).rejects.toThrow(
      "Unconfirmed",
    );
    expect(start).not.toHaveBeenCalled();
    await expect(run(live.reviewSha256)).rejects.toThrow("stop");
    f.store.restart();
    const result = await reconcileFontUpdate(f.store.db, f.root, () => ({
      ...attempt,
      revision: 2,
      reviewSha256: defined(reviewed()).reviewSha256,
    }));
    expect(result.status).toBe("retry");
    expect(start).toHaveBeenCalledOnce();
  });

  it.each(["withdrawal", "expiry", "loss"])(
    `checks ${source} %s against a stale positive grant after restart`,
    async (reason) => {
      const f = fixture();
      const { plan, save, revoke, reviewed } = providerReview(f, source);
      save();
      const grant = {
        ...plan,
        ...scheduled,
        reviewSha256: defined(reviewed()).reviewSha256,
      };
      await expect(
        f.own(grant, () => Promise.reject(new Error("stop"))),
      ).rejects.toThrow("stop");
      if (reason === "withdrawal") revoke();
      if (reason === "expiry") vi.setSystemTime(now + week);
      if (reason === "loss") {
        // Simulate an incomplete restore with intact schema and no review row.
        const db = f.store.db.raw;
        const trigger = db
          .prepare(
            "SELECT sql FROM sqlite_schema WHERE name='retain_catalogue_review'",
          )
          .get();
        db.exec(
          "DROP TRIGGER retain_catalogue_review; DELETE FROM font_catalogue_reviews",
        );
        db.exec(String(defined(trigger).sql));
      }
      f.store.restart();
      expect(reviewed()).toBeUndefined();
      const result = await reconcileFontUpdate(f.store.db, f.root, () => ({
        ...grant,
        revision: 2,
      }));
      expect(result.status).toBe(reason === "loss" ? "blocked" : "cancelled");
      expect(f.updates().history(plan.targetId)[0]).toMatchObject(
        reason === "loss"
          ? { status: "running", error: null }
          : { status: "failed", error: "cancelled" },
      );
      if (reason === "loss") {
        replaceDirectory(f.root);
        expect(
          await reconcileFontUpdate(f.store.db, f.root, () => "denied"),
        ).toEqual({ status: "blocked" });
        expect(f.updates().history(plan.targetId)[0]?.status).toBe("running");
      }
    },
  );
}

it("cancels a pack with a changed ordered plan even for the same release", async () => {
  const { store, root, updates, candidate } = fixture();
  const pin = good.pin.subject;
  const targetId = updates().create("owner", "official-pack", pin.id);
  updates().configure(targetId, 0, { ...policy, pin });
  const grant = {
    ...candidate(item("1")),
    pin,
    targetId,
    packFilesSha256: sha256Hex(JSON.stringify(decoded.files)),
  };
  await expect(
    withFontUpdateOwner(
      store.db,
      root,
      grant,
      (id, at, _grantId, directoryId) => {
        updates().start(
          targetId,
          1,
          {
            id,
            directoryId,
            type: "apply",
            priority: "normal",
            pin,
            files: decoded.files,
          },
          at,
        );
        return id;
      },
      () => Promise.reject(new Error("stop")),
    ),
  ).rejects.toThrow("stop");
  store.restart();
  expect(
    await reconcileFontUpdate(store.db, root, () => ({
      ...grant,
      revision: 2,
      packFilesSha256: blob("other files").sha256,
    })),
  ).toMatchObject({ status: "cancelled" });
});

it("acknowledges a superseded success without rotating it again and blocks on a broken digest", async () => {
  const { store, root, own, stage, activate, candidate, latest } = fixture();
  let active: string | null = null;
  const ids: string[] = [];
  for (const digit of ["1", "2", "3"]) {
    const entry = item(digit);
    await own(candidate(entry), async (id) => {
      stage(id, entry);
      await activate(id, active);
      active = id;
      ids.push(id);
    });
  }
  store.restart();
  const resolve = vi.fn(() => undefined);
  for (const id of ids)
    expect(await reconcileFontUpdate(store.db, root, resolve, id)).toEqual({
      status: "completed",
      id,
    });
  expect(latest()).toMatchObject({ id: ids[2], role: "active" });
  store.db.raw.exec(
    "UPDATE font_update_operations SET registrations_sha256=printf('%064d',0) WHERE role='active'",
  );
  expect(await reconcileFontUpdate(store.db, root, resolve, ids[2])).toEqual({
    status: "blocked",
  });
  expect(latest()).toMatchObject({ id: ids[2], role: "active" });
  expect(resolve).not.toHaveBeenCalled();
});

it("rolls back a lost admission and never takes over a paused live provider", async () => {
  const f = fixture();
  const { store, root, updates, candidate, own, admit } = f;
  const next = candidate(item("1"));
  const run = vi.fn(async () => {});
  await expect(
    withFontUpdateOwner(
      store.db,
      root,
      next,
      (id, at, grantId, directoryId) => {
        admit(next)(id, at, grantId, directoryId);
        throw new Error("stop");
      },
      run,
    ),
  ).rejects.toThrow("stop");
  expect(run).not.toHaveBeenCalled();
  expect(await reconcileFontUpdate(store.db, root, () => next)).toEqual({
    status: "idle",
  });
  const { plan, save, reviewed } = providerReview(f, "fontsource");
  save();
  const { targetId } = plan;
  const grant = { ...plan, reviewSha256: defined(reviewed()).reviewSha256 };
  const peer = store.open();
  try {
    await expect(
      own(grant, async () => {
        peer.raw.exec("UPDATE fontsource_continuity SET paused=1");
        expect(() =>
          admit(next, peer)("updop_other", new Date(now).toISOString()),
        ).toThrow();
        await expect(
          withFontUpdateOwner(peer, root, next, admit(next, peer), run),
        ).rejects.toThrow();
        expect(updates().history(targetId)[0]?.status).toBe("running");
        expect(await reconcileFontUpdate(peer, root, () => "denied")).toEqual({
          status: "busy",
        });
        throw new Error("stop");
      }),
    ).rejects.toThrow("stop");
    expect(
      await reconcileFontUpdate(peer, root, () => ({ ...grant, revision: 2 })),
    ).toMatchObject({ status: "cancelled" });
    expect(run).not.toHaveBeenCalled();
  } finally {
    peer.close();
  }
});

it("keeps a live scheduled Fontsource operation after a pause and cancels only after release", async () => {
  const f = fixture();
  const { store, root, candidate } = f;
  const provider = providerReview(f, "fontsource");
  provider.save();
  const plan = { ...provider.plan, ...scheduled, priority: "normal" as const };
  const peer = store.open();
  onTestFinished(() => peer.close());
  const updateManager = { state: () => Promise.resolve(idle) };
  const deps = { database: peer, root, updateManager };
  const resolve = vi.fn(() => undefined);
  const next = item("2");
  const review = scheduledReview(next);
  const other = {
    ...candidate(next),
    ...scheduled,
    priority: "normal" as const,
    reviewSha256: review.reviewSha256,
    operationId: "updop_font_" + "2".repeat(32),
  };
  const grant = vi.fn(() => ({ ...other, ...review }));
  await expect(
    admitScheduledFontUpdate(
      { ...deps, database: store.db },
      plan,
      () => ({ ...plan, store: provider.store, revoked: false }),
      async (id) => {
        peer.raw.exec("UPDATE fontsource_continuity SET paused=1");
        const state = () =>
          Promise.resolve({
            ...idle,
            refreshEvents: [{ ...tick, id: "2".repeat(32) }],
          });
        await expect(
          admitScheduledFontUpdate(
            { ...deps, updateManager: { state } },
            other,
            grant,
            () => Promise.resolve(),
          ),
        ).rejects.toThrow();
        expect(grant).not.toHaveBeenCalled();
        expect(await reconcileScheduledFontUpdate(deps, resolve)).toEqual({
          status: "busy",
        });
        expect(f.updates().history(plan.targetId)).toMatchObject([
          { id, status: "running" },
        ]);
        throw new Error("stop");
      },
    ),
  ).rejects.toThrow("stop");
  store.restart();
  expect(await reconcileScheduledFontUpdate(deps, resolve)).toMatchObject({
    status: "cancelled",
  });
  expect(resolve).not.toHaveBeenCalled();
  expect(f.updates().history(plan.targetId)).toMatchObject([
    { status: "failed", error: "cancelled" },
  ]);
  expect(f.updates().history(other.targetId)).toHaveLength(0);
});

it("serializes two startup scans and never redirects a late reply to a new attempt", async () => {
  const { store, root, interrupt, candidate, latest } = fixture();
  const entry = item("1");
  const old = await interrupt(candidate(entry));
  const peer = store.open();
  try {
    const resolve = vi.fn(() => candidate(entry));
    const scans = await Promise.all(
      [store.db, peer].map((db) => reconcileFontUpdate(db, root, resolve)),
    );
    expect(scans.filter((result) => result.status === "retry")).toEqual([
      { status: "retry", id: old },
    ]);
    expect(
      scans.some(
        (result) => result.status === "busy" || result.status === "idle",
      ),
    ).toBe(true);
    expect(resolve).toHaveBeenCalledOnce();
    expect(await reconcileFontUpdate(peer, root, () => "denied", old)).toEqual({
      status: "cancelled",
      id: old,
    });
    const next = await interrupt(candidate(entry));
    expect(await reconcileFontUpdate(peer, root, resolve, old)).toEqual({
      status: "cancelled",
      id: old,
    });
    expect(latest()).toMatchObject({ id: next, status: "running" });
  } finally {
    peer.close();
  }
});

function replaceDirectory(root: string) {
  const directory = join(root, "fonts");
  const old = join(root, "original");
  renameSync(directory, old);
  cpSync(old, directory, { recursive: true });
  return () =>
    [old, directory].map((path) =>
      readdirSync(path)
        .sort()
        .map((file) => {
          const name = join(path, file);
          return [
            file,
            statSync(name, { bigint: true }).ino,
            readFileSync(name),
          ];
        }),
    );
}

// A different directory used to block forever. The saved, immutable
// identity now lets us prove the whole original binding before cancellation.
it.each(["manual", "scheduled"])(
  "retires only the unpublished %s generation on a storage change",
  async (mode) => {
    const f = fixture();
    const {
      store,
      root,
      targetId,
      updates,
      candidate,
      own,
      stage,
      activate,
      latest,
    } = f;
    const first = item("1");
    await own(candidate(first), (id) => {
      stage(id, first);
      return activate(id, null);
    });
    const active = latest();
    queue(store.db, first.row.id);
    store.db.raw
      .exec(`INSERT INTO projects(id,owner_user_id,display_name,created_at,updated_at)
    VALUES ('project','owner','Document','date','date')`);
    store.db.raw
      .prepare(
        `INSERT INTO project_revisions(id,project_id,source_id,revision_number,display_name,original_filename,entrypoint,created_at,font_selection)
    VALUES ('rev','project','source',1,'Document','main.tex','main.tex','date',?)`,
      )
      .run(first.row.id);
    store.db.raw
      .prepare("INSERT INTO revision_fonts VALUES ('rev',?)")
      .run(first.row.id);
    const next = item("2");
    const review = mode === "scheduled" ? scheduledReview(next) : undefined;
    await expect(
      runUpdate(f, next, review, (id) => {
        stage(id, next);
        return Promise.reject(new Error("stop"));
      }),
    ).rejects.toThrow("stop");
    const id = String(latest().id);
    const target = updates().target(targetId);
    const original = statSync(join(root, "fonts"), { bigint: true });
    expect(
      store.db.raw
        .prepare("SELECT directory_id FROM font_update_operations WHERE id=?")
        .get(id),
    ).toEqual({
      directory_id: String(original.dev) + "/" + String(original.ino),
    });
    expect(() =>
      store.db.raw.exec("UPDATE font_update_operations SET directory_id=NULL"),
    ).toThrow(/immutable/);
    expect(fontBackupRows(store.db.raw)).toContainEqual(
      expect.objectContaining({ sha256: next.row.sha256 }),
    );
    const files = replaceDirectory(root);
    const before = files();
    store.restart();
    const current = vi.fn(() => undefined);
    const reconcile = (expectedId?: string) =>
      reconcileScheduledFontUpdate(
        { database: store.db, root },
        current,
        expectedId,
      );
    expect(await reconcile(String(active.id))).toEqual({
      status: "completed",
      id: active.id,
    });
    expect(latest().status).toBe("running");
    expect(await reconcile()).toEqual({ status: "cancelled", id });
    const history = updates().history(targetId);
    expect(history).toEqual([
      expect.objectContaining({
        id,
        status: "failed",
        role: null,
        error: "cancelled",
        cancellationReason: "storage_changed",
        interrupted: false,
      }),
      active,
    ]);
    vi.setSystemTime(now + 1000);
    store.restart();
    expect(await reconcile(id)).toEqual({ status: "cancelled", id });
    expect(await reconcile()).toEqual({ status: "idle" });
    expect(current).not.toHaveBeenCalled();
    expect(updates().history(targetId)).toEqual(history);
    expect(updates().target(targetId)).toEqual(target);
    expect(
      store.db.raw
        .prepare("SELECT state,expires_at FROM font_versions WHERE id=?")
        .get(next.row.id),
    ).toEqual({ state: "deleting", expires_at: null });
    expect(
      store.db.raw
        .prepare("SELECT 1 FROM font_update_registrations WHERE operation_id=?")
        .get(id),
    ).toBeUndefined();
    expect(fontBackupRows(store.db.raw).map((row) => row.sha256)).not.toContain(
      next.row.sha256,
    );
    expect(files()).toEqual(before);
    expect(store.db.fonts.list("owner").map((row) => row.id)).toEqual([
      first.row.id,
    ]);
    expect(revisionFontIds(store.db, "rev")).toEqual([first.row.id]);
    expect(pinnedFontIds(store.db, "job")).toEqual([first.row.id]);
    expect(await renderFonts(store.db, root, "job")).toMatchObject([
      { sha256: first.row.sha256 },
    ]);

    const fresh = item("3", "2");
    const renewed = review ? scheduledReview(fresh) : undefined;
    if (renewed) {
      await expect(
        runUpdate(f, fresh, renewed, () => Promise.resolve()),
      ).rejects.toThrow("Unconfirmed");
      vi.setSystemTime(now + week);
    }
    await runUpdate(
      f,
      fresh,
      renewed,
      async (newId) => {
        expect(newId).not.toBe(id);
        expect(() => updates().fail(id, "preparation")).toThrow();
        expect(latest()).toMatchObject({ id: newId, status: "running" });
        stage(newId, fresh);
        await activate(newId, String(active.id));
      },
      { ...tick, id: "2".repeat(32), at: new Date().toISOString() },
    );
    expect(latest().role).toBe("active");
    expect(await reconcile(id)).toEqual({ status: "cancelled", id });
    expect(updates().history(targetId)[1]).toEqual(history[0]);
    expect(await renderFonts(store.db, root, "job")).toMatchObject([
      { sha256: first.row.sha256 },
    ]);
  },
);

it("serializes the replacement scan with a surviving Worker's final switch in either order", async () => {
  for (const first of ["cancel", "switch"]) {
    const { store, root, candidate, interrupt, stage, latest, targetId } =
      fixture();
    const worker = store.open();
    onTestFinished(() => worker.close());
    const entry = item("1");
    const id = await interrupt(candidate(entry), (id) => stage(id, entry));
    const review = vi.fn(() => undefined);
    const probe = () => reconcileFontUpdate(store.db, root, review, id);
    const load = fontUpdateWorker();
    const updates = new FontUpdates(worker.raw);
    await withFontUpdateWorker(
      worker,
      root,
      id,
      () => true,
      async (recheck) => {
        const switchNow = () =>
          updates.switchSelection(
            root,
            {
              id,
              expectedActive: null,
              revision: updates.target(targetId).revision,
              action: "activate",
            },
            {
              ...load,
              current() {
                recheck();
                return load.current();
              },
              async recheckHandoff() {
                expect(await probe()).toEqual({ status: "busy" });
                if (first === "cancel") {
                  replaceDirectory(root);
                  expect(await probe()).toEqual({ status: "cancelled", id });
                }
              },
            },
          );
        if (first === "cancel") {
          await expect(switchNow()).rejects.toThrow();
          expect(recheck).toThrow();
          expect(latest()).toMatchObject({
            status: "failed",
            cancellationReason: "storage_changed",
          });
          expect(store.db.fonts.list("owner")).toEqual([]);
        } else {
          await switchNow();
          replaceDirectory(root);
          expect(await probe()).toEqual({ status: "completed", id });
          expect(latest()).toMatchObject({
            status: "succeeded",
            role: "active",
            cancellationReason: null,
          });
          expect(store.db.fonts.list("owner").map((row) => row.id)).toEqual([
            entry.row.id,
          ]);
        }
      },
    );
    expect(review).not.toHaveBeenCalled();
  }
});

it("fences the old store between syncing a private write and renaming it to a digest", async () => {
  const { store, root, candidate, own, latest, updates } = fixture();
  const peer = store.open();
  onTestFinished(() => peer.close());
  const entry = item("1");
  const { original, output, unpack, license } = entry.record;
  const inspection = fontInspectionSchema.parse({
    original,
    output,
    unpack,
    filename: entry.row.filename,
    faces: JSON.parse(entry.row.faces) as unknown,
  });
  const writer = new RendererFontStore(store.db, root, 2 ** 30, 0);
  let cancelled: string | undefined;
  await expect(
    own(candidate(entry), async (id) => {
      const probe = await openStorageDirectory(root, ["fonts"]);
      const proto = Object.getPrototypeOf(probe) as Pick<FileHandle, "sync">;
      await probe.close();
      const sync = proto.sync;
      const spy = vi
        .spyOn(proto, "sync")
        .mockImplementationOnce(async function (this: FileHandle) {
          await sync.call(this);
          renameSync(join(root, "fonts"), join(root, "original"));
          mkdirSync(join(root, "fonts"));
          expect(
            await reconcileFontUpdate(peer, root, () => undefined),
          ).toEqual({ status: "cancelled", id });
          cancelled = id;
        });
      try {
        await writer.stageUpdate(
          "owner",
          id,
          [
            {
              inspection,
              version: entry.row.version,
              license,
              source: entry.pin,
            },
          ],
          (hash) =>
            Buffer.from(
              defined(entry.contents.find((text) => sha256Hex(text) === hash)),
            ),
          new AbortController().signal,
          () => true,
        );
      } finally {
        spy.mockRestore();
      }
    }),
  ).rejects.toThrow();
  expect(cancelled).toBeDefined();
  const row = defined(
    store.db.raw.prepare("SELECT id,state FROM font_versions").get(),
  );
  expect(row.state).toBe("deleting");
  expect(readdirSync(join(root, "original"))).toEqual([row.id]);
  expect(readdirSync(join(root, "fonts"))).toEqual([]);
  expect(() =>
    updates().finishStage(defined(cancelled), [String(row.id)]),
  ).toThrow();
  expect(() => updates().stage(defined(cancelled), [entry])).toThrow();
  expect(latest()).toMatchObject({
    id: cancelled,
    error: "cancelled",
    cancellationReason: "storage_changed",
  });
});

it("retires the copied DB only, even with the identical live operation and old Worker", async () => {
  const {
    store,
    root,
    candidate,
    interrupt,
    stage,
    activate,
    latest,
    targetId,
  } = fixture();
  const entry = item("1");
  const id = await interrupt(candidate(entry), (id) => stage(id, entry));
  const copy = join(root, "copy");
  mkdirSync(copy);
  cpSync(join(root, "fonts"), join(copy, "fonts"), { recursive: true });
  const path = join(copy, "db");
  store.db.raw.prepare("VACUUM INTO ?").run(path);
  const other = new RendererDatabase(path);
  onTestFinished(() => other.close());
  await withFontUpdateWorker(
    store.db,
    root,
    id,
    () => true,
    async (recheck) => {
      expect(await reconcileFontUpdate(other, copy, () => undefined)).toEqual({
        status: "cancelled",
        id,
      });
      expect(latest()).toMatchObject({ id, status: "running" });
      recheck();
      await activate(id, null);
    },
  );
  expect(latest()).toMatchObject({ id, role: "active" });
  expect(new FontUpdates(other.raw).history(targetId)).toMatchObject([
    { id, status: "failed", cancellationReason: "storage_changed" },
  ]);
});

it("requires both the replacement directory lock and an independent DB writer before cancelling", async () => {
  const { store, root, candidate, interrupt, latest } = fixture();
  const id = await interrupt(candidate(item("1")));
  renameSync(join(root, "fonts"), join(root, "original"));
  const probe = () => reconcileFontUpdate(store.db, root, () => undefined);
  expect(await probe()).toEqual({ status: "blocked" });
  mkdirSync(join(root, "fonts"));
  const lock = await acquireMutationLockOnHandle(
    await openStorageDirectory(root, ["fonts"]),
    { shared: true },
  );
  try {
    expect(await probe()).toEqual({ status: "busy" });
  } finally {
    await lock.release();
  }
  const peer = store.open();
  store.db.raw.exec("PRAGMA busy_timeout=0");
  peer.raw.exec("BEGIN IMMEDIATE");
  try {
    expect(await probe()).toEqual({ status: "blocked" });
    expect(latest()).toMatchObject({ id, status: "running" });
  } finally {
    peer.raw.exec("ROLLBACK");
    peer.close();
  }
  expect(await probe()).toEqual({ status: "cancelled", id });
});

it("rejects a different intact archived review for the same pin after relocation", async () => {
  const f = fixture();
  const { plan, save } = providerReview(f, "github-releases");
  save();
  const id = await f.interrupt({ ...plan, ...scheduled });
  const db = f.store.db.raw;
  const trigger = defined(
    db
      .prepare(
        "SELECT sql FROM sqlite_schema WHERE name='retain_catalogue_review'",
      )
      .get(),
  );
  db.exec(
    "DROP TRIGGER retain_catalogue_review; DELETE FROM font_catalogue_reviews",
  );
  insertArchivedReview(db, {
    ...release(),
    observedAt: now,
    expiresAt: now + week + 1,
  });
  db.exec(String(trigger.sql));
  expect(storedFontReviews(db)).toHaveLength(1);
  replaceDirectory(f.root);
  expect(await reconcileFontUpdate(f.store.db, f.root, () => "denied")).toEqual(
    { status: "blocked" },
  );
  expect(f.updates().history(plan.targetId)[0]).toMatchObject({
    id,
    status: "running",
  });
});

it.each([
  "directory_id=NULL",
  "directory_id='not-a-directory'",
  "directory_id='1/2'",
  "started_at='2026-01-01T00:00:01.000Z'",
  "id=replace(id,'updop_font_', 'updop_fake_')",
  "id=substr(id,1,length(id)-1)||CASE substr(id,-1) WHEN 'a' THEN 'b' ELSE 'a' END",
  "type='apply'",
  "security_updates=1",
])("rejects %s even if the current directory has changed", async (change) => {
  const { store, root, candidate, interrupt, latest } = fixture();
  await interrupt({ ...candidate(item("1")), ...scheduled });
  const db = store.db.raw;
  const trigger = defined(
    db
      .prepare(
        "SELECT sql FROM sqlite_schema WHERE name='immutable_font_update_request'",
      )
      .get(),
  );
  db.exec("DROP TRIGGER immutable_font_update_request");
  db.exec(
    (change.startsWith("security")
      ? "UPDATE font_update_targets SET "
      : "UPDATE font_update_operations SET ") + change,
  );
  db.exec(String(trigger.sql));
  const before = latest();
  replaceDirectory(root);
  const review = vi.fn(() => "denied" as const);
  expect(() => fontBackupRows(db)).toThrow();
  expect(await reconcileFontUpdate(store.db, root, review)).toEqual({
    status: "blocked",
  });
  expect(review).not.toHaveBeenCalled();
  expect(latest()).toEqual(before);
  expect(latest().status).toBe("running");
});

it.each([
  "unknown",
  "incomplete",
  "abort",
  "binding",
  "orphan",
  "configuration",
  "missing",
  "foreign",
])(
  "keeps all evidence on %s and leaves unrelated writes available",
  async (reason) => {
    const { store, root, interrupt, stage, candidate, updates, admit, latest } =
      fixture();
    const entry = item("1");
    if (reason === "foreign") {
      mkdirSync(join(root, "fonts"));
      admit(candidate(entry))(
        "updop_unowned",
        new Date(now - week).toISOString(),
      );
      stage("updop_unowned", entry);
    } else await interrupt(candidate(entry), (id) => stage(id, entry));
    store.restart();
    const { db } = store;
    if (reason === "abort")
      db.raw
        .exec(`CREATE TEMP TRIGGER stop_failure BEFORE UPDATE OF status ON font_update_operations
      WHEN NEW.status='failed' BEGIN SELECT RAISE(ABORT,'stop'); END`);
    if (reason === "binding")
      db.raw.exec(
        "UPDATE font_update_operations SET registrations_sha256=printf('%064d',0)",
      );
    if (reason === "orphan")
      db.raw.exec(`DELETE FROM font_update_registrations;
        UPDATE font_update_operations SET role=NULL,registrations_sha256=NULL,stage_prepared=0,stage_expires_at=NULL`);
    if (reason === "configuration")
      db.raw.exec(
        "UPDATE font_update_targets SET enabled=0, revision=revision+1",
      );
    const snapshot = () =>
      [
        "font_update_operations",
        "font_versions",
        "font_registration_evidence",
        "font_update_registrations",
      ].map((table) => db.raw.prepare("SELECT * FROM " + table).all());
    const before = snapshot();
    const resolve = () => {
      if (reason === "unknown") return;
      const grant = candidate(entry);
      if (reason === "incomplete") grant.requestedBytes = NaN;
      return grant;
    };
    expect(
      await reconcileFontUpdate(
        db,
        root,
        resolve,
        reason === "missing" ? "updop_unknown" : undefined,
      ),
    ).toEqual({ status: "blocked" });
    expect(snapshot()).toEqual(before);
    expect(latest().status).toBe("running");
    if (
      [
        "abort",
        "binding",
        "orphan",
        "configuration",
        "missing",
        "foreign",
      ].includes(reason)
    ) {
      const files = replaceDirectory(root);
      const inventory = files();
      expect(
        await reconcileFontUpdate(
          db,
          root,
          resolve,
          reason === "missing" ? "updop_unknown" : undefined,
        ),
      ).toEqual({ status: "blocked" });
      expect(snapshot()).toEqual(before);
      expect(files()).toEqual(inventory);
      renameSync(join(root, "fonts"), join(root, "replacement"));
      renameSync(join(root, "original"), join(root, "fonts"));
    }
    db.transaction(() =>
      db.raw.exec("UPDATE users SET display_name='Changed'"),
    );
    if (reason === "abort") {
      db.raw.exec("DROP TRIGGER stop_failure");
      expect(await reconcileFontUpdate(db, root, resolve)).toMatchObject({
        status: "retry",
      });
      expect(updates().history(candidate(entry).targetId)).toHaveLength(1);
    }
  },
);
