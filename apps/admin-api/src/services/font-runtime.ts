import { lstatSync } from "node:fs";
import { RESTORE_STATE } from "../../../../deploy/scripts/mutation-lock.mjs";
import { isDeepStrictEqual } from "node:util";
import {
  assertSourceWritable,
  fontFetchAccess,
  FontGenerationRetention,
  isFamilyItem,
  lockdownGeneration,
  readFontFetchPolicy,
  reconcileFontUpdate,
  readFontFamilyLookup,
  type OfflineActivity,
} from "@latex-renderer/database";
import {
  dispatchFetchedFont,
  RendererFontStore,
  scheduledCheck,
  type DebianFetchPolicy,
  type FamilyGrant,
  type FontAcquisition,
} from "@latex-renderer/renderer-core";
import type { AdminDependencies } from "../types.js";
import { fontFetchService } from "./font-fetch-service.js";
import { fontObservations } from "./font-observations.js";

type Target = Parameters<
  NonNullable<AdminDependencies["fontUpdateActivity"]>
>[0];
type Check = ReturnType<typeof scheduledCheck>;

export interface FontRuntime {
  debian?: DebianFetchPolicy;
  trustCurrent?(): boolean;
  updates?: boolean;
  retirement?:
    | OfflineActivity
    | ((run: (activity: OfflineActivity) => Promise<void>) => Promise<void>);
  close?(): Promise<void>;
}

const minute = 60000;
function fresh(check: Check, now = Date.now()) {
  return check.refreshedAt <= now && now - check.refreshedAt < 24 * 60 * minute;
}

type Dependencies = Pick<
  AdminDependencies,
  | "database"
  | "storageRoot"
  | "fontInspection"
  | "fontFamilyIntake"
  | "fontUpdateActivity"
  | "writeEnabled"
  | "maxUserStorageBytes"
  | "minFreeStorageBytes"
  | "updateManager"
>;
export function connectFontRuntime(
  deps: Dependencies,
  approved: FontRuntime | undefined,
  coordination?: string,
) {
  const { database: db, storageRoot: root, updateManager } = deps;
  const workerUid = deps.fontInspection?.workerUid;
  if (!approved || !deps.writeEnabled || db.readOnly) return;
  const { updates, retirement, debian } = approved;
  const trustCurrent = approved.trustCurrent?.bind(approved);
  const close = approved.close?.bind(approved);
  const floor = debian?.minimumReleaseDate;
  const controller = new AbortController();
  const { signal } = controller;
  const service = fontFetchService(deps);
  let transfers = 0;
  const intake = {
    get debian() {
      return debian &&
        Date.now() < debian.trustExpiresAt &&
        (trustCurrent?.() ?? true)
        ? debian
        : undefined;
    },
    service,
    current(): boolean {
      try {
        writable();
        return deps.fontFamilyIntake === intake;
      } catch {
        return false;
      }
    },
    hold() {
      transfers++;
      return () => {
        transfers--;
      };
    },
  };
  if (workerUid) deps.fontFamilyIntake = intake;
  let timer: ReturnType<typeof setInterval> | undefined;
  let running: Promise<void> | undefined;
  let observed: { check: Check; at: number } | undefined;
  let previousGeneration: string | undefined;
  const observers = new Map<string, FontGenerationRetention>();

  function writable() {
    signal.throwIfAborted();
    // The unprivileged restore marker exists from before the first
    // journal write through publication. Unknown access also stops work.
    if (lstatSync(RESTORE_STATE + ".stage", { throwIfNoEntry: false }))
      throw new Error("Restore in progress");
    if (!deps.writeEnabled || db.readOnly)
      throw new Error("Font writes disabled");
    assertSourceWritable(db);
  }
  function lookup(target: Target, check: Check, admitted?: string) {
    writable();
    if (
      !updates ||
      !workerUid ||
      deps.fontInspection?.workerUid !== workerUid ||
      deps.fontFamilyIntake !== intake ||
      deps.updateManager !== updateManager ||
      !fresh(check) ||
      (target.provider === "debian-main" &&
        (!debian ||
          intake.debian !== debian ||
          debian.minimumReleaseDate !== floor))
    )
      return "denied";
    const policy = readFontFetchPolicy(db);
    const actor = db.users.get(target.ownerId);
    if (
      !actor ||
      (actor.role !== "admin" && actor.role !== "owner") ||
      actor.status !== "active" ||
      !policy.enabled ||
      !policy.providers.includes(target.provider) ||
      policy.revision !== target.policyRevision
    )
      return "denied";
    const row = db.raw
      .prepare(
        `SELECT t.item_id,a.id AS operation_id FROM font_update_targets t
      JOIN font_update_operations a ON a.target_id=t.id AND a.role='active'
      JOIN font_update_registrations r ON r.operation_id=a.id AND r.position=0
      JOIN font_versions f ON f.id=r.font_id
      WHERE t.id=? AND t.owner_user_id=? AND t.provider=? AND t.revision=?
      AND t.enabled=1 AND t.normal_updates=1 AND t.pin_json IS NULL
      AND f.id=? AND f.scope=? AND f.state='ready' AND f.owner_user_id=t.owner_user_id
      AND NOT EXISTS (SELECT 1 FROM font_update_registrations m
        LEFT JOIN font_versions v ON v.id=m.font_id
        WHERE m.operation_id=a.id AND (v.owner_user_id IS NOT t.owner_user_id
          OR v.scope IS NOT f.scope OR v.state IS NOT 'ready'))
      AND (? IS NULL OR EXISTS (SELECT 1 FROM font_update_operations o WHERE o.id=?
        AND o.target_id=t.id AND o.revision=t.revision AND o.status='running'))`,
      )
      .get(
        target.targetId,
        target.ownerId,
        target.provider,
        target.revision + (admitted ? 1 : 0),
        target.fontId,
        target.scope,
        admitted ?? null,
        admitted ?? null,
      );
    if (!row || !isFamilyItem(String(row.item_id))) return "denied";
    const saved = readFontFamilyLookup(db.raw, String(row.operation_id));
    if (!saved || saved.key.source !== target.provider) return;
    return {
      ...saved,
      securityVersion: actor.security_version,
      connectionId: JSON.stringify([
        check.operationId,
        saved.digest,
        target.revision,
      ]),
    };
  }

  const scheduler = updates && updateManager && workerUid;
  if (scheduler)
    deps.fontUpdateActivity = (target) => {
      if (!timer || signal.aborted) return false;
      const now = Date.now();
      if (
        !observed ||
        now < observed.at ||
        now - observed.at > 2 * minute ||
        !fresh(observed.check, now)
      )
        return null;
      const grant = lookup(target, observed.check);
      if (!grant || grant === "denied")
        return grant === "denied" ? false : null;
      return fontFetchAccess(db, () => ({
        kind: "update",
        userId: target.ownerId,
        securityVersion: grant.securityVersion,
        connectionId: grant.connectionId,
        scope: target.scope,
        provider: target.provider,
      })).current(target.provider);
    };

  async function reconcile(id?: string) {
    return reconcileFontUpdate(
      db,
      root,
      (targetId) => {
        writable();
        // Once the exclusive lock proves the writer has gone, the live
        // download and Worker challenge cannot be resumed. Cancel only
        // family attempts. A future tick must start with fresh evidence.
        const target = db.raw
          .prepare("SELECT item_id FROM font_update_targets WHERE id=?")
          .get(targetId);
        return target && isFamilyItem(String(target.item_id))
          ? "denied"
          : undefined;
      },
      id,
    );
  }

  async function update(
    target: Target,
    check: Check,
    initial: Exclude<ReturnType<typeof lookup>, "denied" | undefined>,
  ) {
    if (!updateManager || !workerUid) return;
    let admitted: string | undefined;
    const cancel = new AbortController();
    const active = AbortSignal.any([signal, cancel.signal]);
    const current = () => {
      const live = lookup(target, check, admitted);
      if (isDeepStrictEqual(initial, live)) return initial;
    };
    const access = fontFetchAccess(db, () => {
      const lease = current();
      if (lease)
        return {
          kind: "update",
          userId: target.ownerId,
          securityVersion: lease.securityVersion,
          connectionId: lease.connectionId,
          scope: target.scope,
          provider: target.provider,
        };
    });
    const authorize = () => {
      active.throwIfAborted();
      if (!access.current(target.provider))
        throw new Error("Font update no longer authorized");
    };
    authorize();
    const userId = target.ownerId;
    const observations = new Set<string>();
    const owner: FontAcquisition = {
      signal: active,
      current: access.current,
      accepts: fontObservations(db, authorize, observations),
      inspect(file, bytes, inspection) {
        authorize();
        return dispatchFetchedFont(
          {
            database: db,
            storageRoot: root,
            userId,
            workerUid,
            minFreeStorageBytes: deps.minFreeStorageBytes,
            authorize,
          },
          file,
          bytes,
          inspection,
        );
      },
    };
    const fetcher = service();
    const { key, names } = initial;
    // Withdrawal during a queue wait must also abort the pending request.
    const watch = setInterval(() => {
      if (!access.current(target.provider)) cancel.abort();
    }, 500).unref();
    try {
      const selected = await fetcher.currentFamily(owner, key, names);
      authorize();
      selected.check();
      const pin = structuredClone(selected.pin);
      if (
        pin.source !== target.provider ||
        pin.itemId !== initial.pin.itemId ||
        !isDeepStrictEqual([...selected.names].sort(), [...names].sort())
      )
        throw new Error("Unexpected font family");
      if (pin.version === initial.pin.version) {
        if (!isDeepStrictEqual(pin, initial.pin))
          throw new Error("Changed font version");
        return;
      }
      // Google versions the entire repository. An unrelated family change
      // must not consume storage or displace the last good selection.
      if (pin.source === "google-fonts") {
        const hashes = db.raw
          .prepare(
            `SELECT f.sha256 FROM font_update_registrations r
          JOIN font_versions f ON f.id=r.font_id
          JOIN font_update_operations o ON o.id=r.operation_id
          WHERE o.target_id=? AND o.role='active' ORDER BY r.position`,
          )
          .all(target.targetId);
        if (
          isDeepStrictEqual(
            hashes.map((row) => row.sha256),
            selected.inputs.map((input) => input.inspection.output.sha256),
          )
        )
          return;
      }
      // Never automatically restore a superseded or rolled-back version.
      if (
        db.raw
          .prepare(
            "SELECT 1 FROM font_update_operations WHERE target_id=? AND status='succeeded' AND requested_version=?",
          )
          .get(target.targetId, pin.version)
      )
        return;
      const candidate: FamilyGrant = {
        operationId: check.operationId,
        ownerId: userId,
        targetId: target.targetId,
        revision: target.revision,
        securityVersion: initial.securityVersion,
        priority: "normal",
        pin,
        reviewSha256: pin.artifact.sha256,
        revoked: false,
        observedAt: Date.now(),
        expiresAt: check.refreshedAt + 86400000,
      };
      const store = new RendererFontStore(
        db,
        root,
        deps.maxUserStorageBytes,
        deps.minFreeStorageBytes,
        undefined,
        { workerUid },
      );
      await store.applyFamily(
        userId,
        { ...selected, lookup: key, observed: observations },
        { id: target.fontId, revision: target.revision },
        undefined,
        active,
        authorize,
        undefined,
        {
          operationId: check.operationId,
          updateManager: {
            async state() {
              const value = await updateManager.state();
              if (!isDeepStrictEqual(scheduledCheck(value), check))
                throw new Error("Application changed during font update");
              return value;
            },
          },
          current() {
            authorize();
            return candidate;
          },
          started(id) {
            admitted = id;
          },
        },
      );
    } catch (error) {
      if (admitted) await reconcile(admitted);
      throw error;
    } finally {
      clearInterval(watch);
    }
  }

  // Suppress repeated downloads on minute ticks. The durable start limit
  // and single-use refresh are still enforced by the database.
  const probes = new Map<
    number,
    { revision: number; policy: number; event: string; until: number }
  >();
  async function schedule() {
    if (!updates) return;
    observed = undefined;
    if (
      db.raw
        .prepare("SELECT 1 FROM font_update_operations WHERE status='running'")
        .get()
    ) {
      await reconcile();
      return;
    }
    if (!workerUid || !updateManager || !readFontFetchPolicy(db).enabled)
      return;
    const check = scheduledCheck(await updateManager.state());
    writable();
    if (!fresh(check)) return;
    observed = { check, at: Date.now() };
    const policy = readFontFetchPolicy(db);
    if (
      !policy.enabled ||
      db.raw
        .prepare("SELECT 1 FROM font_update_operations WHERE id GLOB ?")
        .get(check.operationId + "*")
    )
      return;
    const rows = db.raw
      .prepare(
        `SELECT t.id,t.revision,t.owner_user_id,t.provider,f.scope,f.id AS font_id,
      (SELECT max(started_at) FROM font_update_operations o WHERE o.target_id=t.id AND o.type='automatic-apply') AS last
      FROM font_update_targets t JOIN font_update_operations a ON a.target_id=t.id AND a.role='active'
      JOIN font_update_registrations r ON r.operation_id=a.id AND r.position=0 JOIN font_versions f ON f.id=r.font_id
      WHERE t.enabled=1 AND t.normal_updates=1 AND t.pin_json IS NULL AND f.state='ready' ORDER BY last,t.id`,
      )
      .all();
    const eligible = new Set(rows.map((row) => Number(row.id)));
    for (const id of probes.keys()) if (!eligible.has(id)) probes.delete(id);
    for (const row of rows) {
      const provider = policy.providers.find((p) => p === row.provider);
      if (
        !provider ||
        (row.scope !== "shared" && row.scope !== "private") ||
        (row.last !== null &&
          !(Date.now() - Date.parse(String(row.last)) >= 7 * 86400000))
      )
        continue;
      const target: Target = {
        ownerId: String(row.owner_user_id),
        targetId: Number(row.id),
        revision: Number(row.revision),
        fontId: String(row.font_id),
        scope: row.scope,
        provider,
        policyRevision: policy.revision,
      };
      const prior = probes.get(target.targetId);
      if (
        prior &&
        prior.revision === target.revision &&
        prior.policy === policy.revision &&
        (prior.event === check.operationId || Date.now() < prior.until)
      )
        continue;
      const probe = {
        revision: target.revision,
        policy: policy.revision,
        event: check.operationId,
        until: 0,
      };
      const grant = lookup(target, check);
      if (!grant || grant === "denied") continue;
      probes.set(target.targetId, probe);
      await update(target, check, grant);
      probe.until = Date.now() + 7 * 86400000;
      return;
    }
  }

  async function retire() {
    if (!retirement || !coordination) return;
    writable();
    const generation = lockdownGeneration(db);
    if (generation === undefined) {
      observers.clear();
      return;
    }
    if (generation !== previousGeneration) observers.clear();
    previousGeneration = generation;
    const candidates = new Set(
      db.raw
        .prepare(
          `SELECT id FROM font_update_operations o
      WHERE status='succeeded' AND role='retained' AND NOT EXISTS
      (SELECT 1 FROM font_generation_retirements WHERE operation_id=o.id)`,
        )
        .all()
        .map((row) => String(row.id)),
    );
    for (const id of observers.keys())
      if (!candidates.has(id)) observers.delete(id);
    for (const id of candidates) {
      writable();
      const observer =
        observers.get(id) ??
        new FontGenerationRetention(db.raw, coordination, id);
      observers.set(id, observer);
      if (!(await observer.observe())) continue;
      const run = async (activity: OfflineActivity) => {
        await observer.retireOffline({
          applicationState() {
            writable();
            if (generation !== lockdownGeneration(db)) return;
            return activity.applicationState();
          },
          ...(activity.backupEvidence && {
            backupEvidence: activity.backupEvidence.bind(activity),
          }),
          ...(activity.activeBackups && {
            activeBackups: activity.activeBackups.bind(activity),
          }),
        });
      };
      if (typeof retirement === "function") await retirement(run);
      else await run(retirement);
    }
  }

  async function pass() {
    try {
      writable();
      await schedule();
    } catch {
      observed = undefined;
    }
    try {
      await retire();
    } catch {
      observers.clear();
    }
  }
  function tick() {
    if (!timer || signal.aborted) return Promise.resolve();
    return (running ??= pass().finally(() => {
      running = undefined;
    }));
  }
  return {
    start() {
      if (
        timer ||
        signal.aborted ||
        (!updates && !(retirement && coordination))
      )
        return;
      timer = setInterval(() => void tick(), minute).unref();
      void tick();
    },
    tick,
    busyUntil: () => (running || transfers ? Date.now() + minute : 0),
    stop() {
      clearInterval(timer);
      timer = undefined;
      controller.abort();
      observed = undefined;
      observers.clear();
      if (deps.fontFamilyIntake === intake) delete deps.fontFamilyIntake;
      if (close) return Promise.resolve(running).finally(close);
      return running;
    },
  };
}
