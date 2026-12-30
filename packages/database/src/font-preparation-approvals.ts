import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import {
  preparationDispatchSchema,
  type PreparationDispatch,
} from "@latex-renderer/contracts/font-supply";
import { sha256Hex } from "@latex-renderer/shared";
import type { RendererDatabase } from "./index.js";
import { unavailable } from "./font-inspection-result.js";
import {
  fontSupplyIdentity,
  fontSupplyPrincipal,
} from "./font-supply-claims.js";
import {
  checkPreparationDispatch,
  createPreparationDispatch,
  purgePreparationDispatches,
  renewPreparationDispatchLocked,
} from "./font-preparation-dispatch.js";
import {
  offlineRegistration,
  type DispatchGrant,
} from "./font-preparation-registration.js";
import { assertSourceWritable } from "./source-lifecycle.js";
import {
  assertRequestActive,
  claimGenerationSql,
  requestSignal,
} from "./maintenance.js";
import {
  committedLoads,
  preparationRegistrations,
  takePreparationLoad,
  type PreparationLoadBatch,
} from "./font-preparation-claims.js";

export { personalConnection } from "./font-preparation-session.js";
export {
  type PersonalRegistration,
  readPersonalPreparationCommit,
  type LocalRegistration,
  type RemoteRegistration,
  readLocalPreparationCommit,
  readRemotePreparationCommit,
  remotePreparationRevoked,
} from "./font-preparation-registration.js";

// Both sides must resolve this from their own live operation and review.
// Never deserialize a grant from a request, result or database receipt.
export interface PreparationGrant extends Omit<
  Parameters<typeof fontSupplyIdentity>[1],
  "fromDocument"
> {
  apiId: string;
  connectionId: string;
  operationId: string;
  preparationId: string;
  planDigest: string;
  workerId: string;
  leaseId: string;
  runtimeDigest: string;
  reviewExpiresAt: number;
}
type Current = () => PreparationGrant | undefined;
export type PreparationWorkerGrant = Omit<PreparationGrant, "credential"> & {
  credential:
    | { type: "user"; sessionHash?: never }
    | Extract<PreparationGrant["credential"], { type: "service_account" }>;
};
type Lookup = () => PreparationGrant | PreparationWorkerGrant | undefined;
export interface PreparationRequest {
  id: string;
  apiId: string;
  epoch: string;
  batch: PreparationLoadBatch;
}

const lifetime = 15_000;
function requireLive(value: unknown): asserts value {
  if (!value) throw unavailable();
}

function standalone(db: RendererDatabase) {
  requireLive(!db.readOnly && db.raw.location() && !db.raw.isTransaction);
}

function approvalIdentity(
  db: RendererDatabase,
  grant: PreparationGrant | PreparationWorkerGrant,
  dispatch: ReturnType<typeof checkPreparationDispatch> | undefined,
) {
  const { credential } = grant;
  if (credential.type === "user" && dispatch) {
    requireLive(!("sessionHash" in credential));
    const { user } = fontSupplyPrincipal(db, { ...grant, fromDocument: true });
    return {
      user,
      identity: dispatch.identity,
      credentialExpiry: dispatch.deadline,
    };
  }
  if (credential.type === "user") {
    const { sessionHash } = credential;
    requireLive(typeof sessionHash === "string");
    return fontSupplyIdentity(
      db,
      {
        ...grant,
        fromDocument: true,
        credential: { type: "user", sessionHash },
      },
      false,
      ["render:create"],
    );
  }
  return fontSupplyIdentity(
    db,
    { ...grant, fromDocument: true, credential },
    false,
    ["render:create"],
  );
}

function directDeadline(
  db: RendererDatabase,
  request: PreparationRequest | PreparationDispatch,
  key: string,
) {
  requireLive(!("preparationHash" in request));
  const { apiId, epoch, batch } = request;
  const { actor, planDigest, added, selected } = batch;
  const claim = db.raw
    .prepare(
      `SELECT c.expires_at FROM font_preparation_claims c
    JOIN font_preparation_epochs e ON e.api_id=? AND e.epoch=?
    WHERE c.preparation_hash=? AND c.plan_hash=? AND c.owner_user_id=?
      AND c.released=1 AND c.exchanged=1 AND c.dispatched=0 AND c.lockdown_generation=${claimGenerationSql}`,
    )
    .get(apiId, epoch, key, planDigest, actor.userId);
  requireLive(
    claim &&
      typeof claim.expires_at === "number" &&
      added.length &&
      selected.length + added.length <= 16,
  );
  const ids = [...selected, ...added].map(({ id }) => id);
  const { rows, registrationDigest } = preparationRegistrations(db, ids);
  requireLive(
    registrationDigest === batch.registrationDigest &&
      new Set(ids).size === ids.length,
  );
  let deadline = claim.expires_at;
  for (const row of rows.slice(selected.length)) {
    requireLive(
      row.state === "staging" &&
        row.scope === "private" &&
        row.owner_user_id === actor.userId &&
        row.record_json &&
        typeof row.expires_at === "string",
    );
    deadline = Math.min(deadline, Date.parse(row.expires_at));
  }
  return deadline;
}

function checkLive(
  db: RendererDatabase,
  request: PreparationRequest | PreparationDispatch,
  current: Lookup,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const grant = current();
  const { apiId, epoch, batch } = request;
  const { actor, planDigest, runtimeDigest } = batch;
  requireLive(
    grant &&
      grant.apiId === apiId &&
      grant.connectionId.trim() &&
      grant.operationId.trim() &&
      grant.workerId.trim() &&
      grant.leaseId.trim() &&
      grant.preparationId &&
      ("preparationHash" in request ||
        grant.preparationId === request.batch.preparationId) &&
      grant.planDigest === planDigest &&
      grant.runtimeDigest === runtimeDigest &&
      grant.userId === actor.userId &&
      grant.credential.type === actor.type &&
      actor.id ===
        (grant.credential.type === "user"
          ? grant.userId
          : grant.credential.id) &&
      Number.isSafeInteger(grant.reviewExpiresAt) &&
      Number.isSafeInteger(batch.expiresAt),
  );
  assertRequestActive();
  assertSourceWritable(db);
  const dispatch =
    "preparationHash" in request
      ? checkPreparationDispatch(db, request, grant)
      : undefined;
  const { identity, user, credentialExpiry } = approvalIdentity(
    db,
    grant,
    dispatch,
  );
  const key = sha256Hex(grant.preparationId);
  const deadline = Math.min(
    batch.expiresAt,
    grant.deadline,
    grant.reviewExpiresAt,
    credentialExpiry,
    dispatch?.deadline ?? directDeadline(db, request, key),
  );
  signal.throwIfAborted();
  requireLive(deadline > Date.now());
  const hash = sha256Hex(
    JSON.stringify([
      request,
      grant.operationId,
      grant.connectionId,
      grant.workerId,
      grant.leaseId,
      grant.generation,
      grant.securityVersion,
      grant.deadline,
      grant.reviewExpiresAt,
      identity,
      user.role,
    ]),
  );
  return { key, hash, deadline, apiId, epoch, now: Date.now() };
}

const live = `preparation_hash=:key AND api_id=:apiId AND epoch=:epoch AND binding_hash=:hash AND deadline<=:deadline
  AND expires_at>:now AND deadline>:now`;
const open = "state IN ('pending','running','inspected')";

// The approval binding includes the full request, epoch, session and lease.
// Moving both the UUID and its digest to another approval must still fail.
function resultHash(
  request: PreparationRequest | PreparationDispatch,
  binding: string,
  result: string,
) {
  return "preparationHash" in request
    ? sha256Hex(JSON.stringify(["font-preparation-result-v1", binding, result]))
    : sha256Hex(result);
}

// Pin the actual receipt before asynchronous file checks. Only the original
// approve call can compare it again and consume it under the write lock.
async function waitForDispatchResult(
  db: RendererDatabase,
  request: PreparationDispatch,
  binding: string,
  signal: AbortSignal,
) {
  const read = db.raw.prepare(`
    SELECT d.result_id,a.state,a.result_hash
    FROM font_preparation_dispatches d
    JOIN font_preparation_approvals a USING(preparation_hash,api_id,epoch)
    JOIN font_preparation_epochs e USING(api_id,epoch)
    WHERE d.request_id=:id AND d.preparation_hash=:key AND a.binding_hash=:binding
      AND d.api_id=:api AND d.epoch=:epoch AND d.lease_id IS NOT NULL
      AND min(d.expires_at,coalesce(d.session_expires_at,d.deadline),a.expires_at)>:now`);
  for (;;) {
    signal.throwIfAborted();
    standalone(db);
    const row = read.get({
      id: request.id,
      key: request.preparationHash,
      binding,
      api: request.apiId,
      epoch: request.epoch,
      now: Date.now(),
    });
    requireLive(row);
    if (row.state === "inspected") {
      const result = preparationDispatchSchema.shape.id.safeParse(
        row.result_id,
      );
      requireLive(
        result.success &&
          resultHash(request, binding, result.data) === row.result_hash,
      );
      return result.data;
    }
    requireLive(
      (row.state === "pending" || row.state === "running") &&
        row.result_id === null,
    );
    await delay(25, undefined, { signal });
  }
}

function heartbeat(renew: () => void, stop: AbortController) {
  return setInterval(() => {
    try {
      renew();
    } catch {
      stop.abort();
    }
  }, lifetime / 3);
}

// The transport sees only cancellation, never the issuer's abort reason.
function waitForWorker<T>(
  signal: AbortSignal,
  run: (stop: AbortSignal) => Promise<T>,
) {
  return new Promise<T>((resolve, reject) => {
    signal.throwIfAborted();
    const stop = new AbortController();
    signal.addEventListener(
      "abort",
      () => {
        stop.abort();
        reject(unavailable());
      },
      { once: true },
    );
    run(stop.signal).then(resolve, reject);
  });
}

// Offline only. Start once per stable API instance, before accepting work.
// No operation can recover the waiting closure from a request or epoch.
export function startPreparationApi(
  db: RendererDatabase,
  storageRoot: string,
  apiId: string,
) {
  standalone(db);
  requireLive(apiId.trim());
  const epoch = randomUUID();
  db.transaction(() => {
    assertSourceWritable(db);
    db.raw
      .prepare(
        `UPDATE font_preparation_approvals SET state='revoked', result_hash=NULL
      WHERE api_id=? AND ${open}`,
      )
      .run(apiId);
    db.raw
      .prepare(
        `INSERT INTO font_preparation_epochs(api_id,epoch) VALUES (?,?)
      ON CONFLICT(api_id) DO UPDATE SET epoch=excluded.epoch`,
      )
      .run(apiId, epoch);
    // A restored snapshot can contain work from other API instances.
    purgePreparationDispatches(db);
  });

  async function check(
    batch: PreparationLoadBatch,
    caller: AbortSignal,
    recheck: () => Promise<void>,
    current: Current,
    dispatch: (
      request: PreparationRequest,
      signal: AbortSignal,
    ) => Promise<string>,
  ) {
    standalone(db);
    const validateLocked = takePreparationLoad(
      db,
      storageRoot,
      batch,
      caller,
      recheck,
    );
    const request = {
      id: randomUUID(),
      apiId,
      epoch,
      batch: structuredClone(batch),
    };
    await approve(
      request,
      caller,
      recheck,
      () => {
        validateLocked();
        return current();
      },
      (signal) => dispatch(structuredClone(request), signal),
    );
  }

  // The waiting API owns the sole store continuation. The Worker discovers
  // the request through SQLite and resolves its own grant under its lease.
  type Registration = ReturnType<typeof offlineRegistration>;
  type RegistrationLookup = Parameters<typeof offlineRegistration>[3];
  type DispatchArgs = [
    batch: PreparationLoadBatch,
    caller: AbortSignal,
    recheck: () => Promise<void>,
    current: () => DispatchGrant | undefined,
    present: (signal: AbortSignal) => Promise<void>,
    inspect?: (signal: AbortSignal) => Promise<string> | Promise<void>,
  ];
  async function runDispatch(
    binding: RegistrationLookup | undefined,
    [batch, caller, recheck, current, present, inspect]: DispatchArgs,
  ) {
    try {
      const registration =
        binding && offlineRegistration(db, apiId, epoch, binding);
      const pending = createPreparationDispatch(
        db,
        storageRoot,
        epoch,
        batch,
        caller,
        recheck,
        current,
        registration,
      );
      const waiting = new AbortController();
      try {
        requireLive(pending.request.apiId === apiId);
        const timer = heartbeat(pending.renew, waiting);
        try {
          await waitForWorker(
            AbortSignal.any([pending.stop, waiting.signal]),
            present,
          );
          requireLive(!waiting.signal.aborted);
        } finally {
          clearInterval(timer);
        }
        await approve(
          pending.request,
          pending.stop,
          recheck,
          () => {
            const grant = current();
            requireLive(grant);
            return {
              ...grant,
              ...pending.leaseLocked(grant),
              credential:
                grant.credential.type === "user"
                  ? { type: "user" }
                  : grant.credential,
            };
          },
          async (signal, binding) => {
            // Keep the optional local driver compatible. Its answer cannot
            // substitute for a SQLite receipt, even if the hash matches.
            const reply = await inspect?.(signal);
            const result = await waitForDispatchResult(
              db,
              pending.request,
              binding,
              signal,
            );
            requireLive(reply === undefined || reply === result);
            return result;
          },
          registration && {
            publish: registration.publish,
            commit: registration.commit,
            check: () => {
              const grant = current();
              requireLive(grant);
              registration.validate(grant);
              registration.finish();
            },
          },
        );
        pending.consumed();
      } finally {
        waiting.abort();
        pending.revoke();
      }
    } catch {
      throw unavailable();
    }
  }

  async function approve(
    request: PreparationRequest | PreparationDispatch,
    caller: AbortSignal,
    recheck: () => Promise<void>,
    current: Lookup,
    inspect: (signal: AbortSignal, binding: string) => Promise<string>,
    registration?: Pick<Registration, "publish" | "commit"> & { check(): void },
  ) {
    const initial = db.transaction(() => {
      const approval = checkLive(db, request, current, caller);
      const { key, hash, deadline } = approval;
      db.raw
        .prepare(
          `INSERT INTO font_preparation_approvals
        (preparation_hash,api_id,epoch,binding_hash,deadline,expires_at,state)
        VALUES (?,?,?,?,?,?,'pending')`,
        )
        .run(
          key,
          apiId,
          epoch,
          hash,
          deadline,
          Math.min(deadline, Date.now() + lifetime),
        );
      return approval;
    });
    const stop = new AbortController();
    const signal = AbortSignal.any([
      requestSignal(caller),
      stop.signal,
      AbortSignal.timeout(Math.max(0, initial.deadline - Date.now())),
    ]);
    const params = () => {
      const value = checkLive(db, request, current, signal);
      requireLive(value.hash === initial.hash);
      return value;
    };
    const timer = heartbeat(() => {
      db.transaction(() => {
        const p = params();
        if ("preparationHash" in request) {
          renewPreparationDispatchLocked(db, request.id, p.now);
        }
        requireLive(
          db.raw
            .prepare(
              `UPDATE font_preparation_approvals
            SET expires_at=min(deadline,:now+${lifetime}) WHERE ${live} AND ${open}`,
            )
            .run(p).changes === 1,
        );
      });
    }, stop);
    let closed = false;
    function revoke() {
      if (closed) return;
      standalone(db);
      db.cleanupTransaction(() => {
        db.raw
          .prepare(
            `UPDATE font_preparation_approvals SET state='revoked',result_hash=NULL
          WHERE preparation_hash=? AND binding_hash=? AND ${open}`,
          )
          .run(initial.key, initial.hash);
      });
      closed = true;
    }
    function cancel() {
      try {
        revoke();
      } catch {
        // Abort can fire inside the write transaction. Retry after rollback.
      }
    }
    signal.addEventListener("abort", cancel, { once: true });
    try {
      const result = await waitForWorker(signal, (stop) =>
        inspect(stop, initial.hash),
      );
      await recheck();
      // Only the original waiting stack can consume the response. Registration
      // is an explicit issuer choice, never a field on the Worker request.
      const commit =
        registration?.commit ?? ((write: () => void) => db.transaction(write));
      commit(() => {
        const p = params();
        requireLive(
          db.raw
            .prepare(
              `UPDATE font_preparation_approvals SET state='consumed',result_hash=NULL
          WHERE ${live} AND state='inspected' AND result_hash=:result`,
            )
            .run({ ...p, result: resultHash(request, p.hash, result) })
            .changes === 1,
        );
        if (registration) {
          params();
          registration.publish(p.key, request.batch);
        }
        if ("preparationHash" in request) {
          requireLive(
            db.raw
              .prepare(
                `DELETE FROM font_preparation_dispatches
                WHERE request_id=? AND preparation_hash=? AND result_id=?
                  AND min(expires_at,coalesce(session_expires_at,deadline))>?`,
              )
              .run(request.id, p.key, result, Date.now()).changes === 1,
          );
          if (registration) {
            registration.check();
            assertRequestActive();
            requireLive(
              db.raw
                .prepare(
                  `SELECT 1 FROM font_preparation_approvals WHERE ${live} AND state='consumed'`,
                )
                .get({ ...p, now: Date.now() }),
            );
          }
          signal.throwIfAborted();
        }
      });
      if (registration) committedLoads.add(recheck);
      closed = true;
    } finally {
      clearInterval(timer);
      signal.removeEventListener("abort", cancel);
      stop.abort();
      revoke();
    }
  }
  function dispatch(...args: DispatchArgs) {
    return runDispatch(undefined, args);
  }
  function registerOffline(binding: RegistrationLookup, ...args: DispatchArgs) {
    return runDispatch(binding, args);
  }
  return Object.assign(check, { dispatch, registerOffline, epoch });
}

// Only the winning connection can enter inspection once. This function
// returns a result for the waiting issuer and has no commit callback.
export function acquirePreparationLoad(
  db: RendererDatabase,
  input: PreparationRequest | PreparationDispatch,
  current: Lookup,
  caller: AbortSignal,
) {
  standalone(db);
  const request = structuredClone(input);
  const signal = requestSignal(caller);
  const params = () => {
    requireLive(isDeepStrictEqual(input, request));
    return checkLive(db, request, current, signal);
  };
  const won = db.transaction(() => {
    const p = params();
    requireLive(
      db.raw
        .prepare(
          `UPDATE font_preparation_approvals SET state='running'
      WHERE ${live} AND state='pending'`,
        )
        .run(p).changes === 1,
    );
    return p;
  });
  let used = false;
  return async function inspect(run: (recheck: () => void) => Promise<void>) {
    requireLive(!used);
    used = true;
    let invalidated = false;
    function recheck() {
      requireLive(!invalidated);
      invalidated = true;
      standalone(db);
      db.transaction(() => {
        requireLive(
          db.raw
            .prepare(
              `SELECT 1 FROM font_preparation_approvals
          WHERE ${live} AND state='running'`,
            )
            .get(params()),
        );
      });
      invalidated = false;
    }
    try {
      recheck();
      await run(recheck);
      requireLive(!invalidated);
      const result = randomUUID();
      standalone(db);
      db.transaction(() => {
        const p = params();
        requireLive(p.hash === won.hash);
        requireLive(
          db.raw
            .prepare(
              `UPDATE font_preparation_approvals SET state='inspected',result_hash=:result
        WHERE ${live} AND state='running'`,
            )
            .run({ ...p, result: resultHash(request, p.hash, result) })
            .changes === 1,
        );
        if ("preparationHash" in request) {
          requireLive(
            db.raw
              .prepare(
                `UPDATE font_preparation_dispatches SET result_id=?
              WHERE request_id=? AND preparation_hash=? AND result_id IS NULL
                AND min(expires_at,coalesce(session_expires_at,deadline))>?`,
              )
              .run(result, request.id, p.key, Date.now()).changes === 1,
          );
          signal.throwIfAborted();
        }
      });
      return result;
    } catch (error) {
      if (!("preparationHash" in request)) throw error;
      // Only the winner may discard its own running dispatch. A losing
      // acquisition must leave the winner and its receipt alone.
      db.cleanupTransaction(() => {
        db.raw
          .prepare(
            `DELETE FROM font_preparation_dispatches
          WHERE request_id=? AND preparation_hash=? AND EXISTS (
            SELECT 1 FROM font_preparation_approvals
            WHERE preparation_hash=? AND binding_hash=? AND state='running')`,
          )
          .run(request.id, won.key, won.key, won.hash);
      });
      throw unavailable();
    }
  };
}
