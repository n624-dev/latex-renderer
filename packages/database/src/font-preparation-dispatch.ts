import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  preparationDispatchSchema,
  type PreparationDispatch,
} from "@latex-renderer/contracts/font-supply";
import { sha256Hex } from "@latex-renderer/shared";
import type { RendererDatabase } from "./index.js";
import { unavailable } from "./font-inspection-result.js";
import type { PreparationGrant } from "./font-preparation-approvals.js";
import {
  bindPreparationSession,
  bindRemoteDispatch,
  remoteDispatchMatches,
  requirePreparationSession,
} from "./font-preparation-session.js";
import {
  preparationRegistrations,
  takePreparationLoad,
  type PreparationLoadBatch,
} from "./font-preparation-claims.js";
import {
  fontSupplyGeneration,
  fontSupplyIdentity,
} from "./font-supply-claims.js";
import {
  assertRequestActive,
  claimGenerationSql,
  requestSignal,
} from "./maintenance.js";
import { assertSourceWritable } from "./source-lifecycle.js";
import type {
  DispatchGrant as Grant,
  offlineRegistration,
} from "./font-preparation-registration.js";

type Lease = Pick<PreparationGrant, "workerId" | "leaseId" | "runtimeDigest">;
const lifetime = 15_000;

function requireLive(value: unknown): asserts value {
  if (!value) throw unavailable();
}

function webOrLocal(credential: Grant["credential"]) {
  if ("remoteDigest" in credential) throw unavailable();
  return credential;
}

function standalone(db: RendererDatabase) {
  requireLive(!db.readOnly && db.raw.location() && !db.raw.isTransaction);
}

function parse(value: unknown) {
  const parsed = preparationDispatchSchema.safeParse(value);
  requireLive(parsed.success);
  return parsed.data;
}

function checkBatch(db: RendererDatabase, batch: PreparationDispatch["batch"]) {
  assertRequestActive();
  assertSourceWritable(db);
  const { actor, selected, added, securityVersion } = batch;
  const user = db.users.get(actor.userId);
  const members = [...selected, ...added];
  const ids = members.map(({ id }) => id);
  requireLive(
    user?.status === "active" &&
      user.security_version === securityVersion &&
      (actor.type !== "user" || actor.id === actor.userId) &&
      ids.length <= 16 &&
      new Set(ids).size === ids.length,
  );
  const { rows, registrationDigest } = preparationRegistrations(db, ids);
  requireLive(registrationDigest === batch.registrationDigest);
  let deadline = batch.expiresAt;
  for (const [i, row] of rows.entries()) {
    const member = members[i];
    requireLive(
      member &&
        row.sha256 === member.output.sha256 &&
        row.size === member.output.size,
    );
    if (i < selected.length) {
      requireLive(
        row.state === "ready" &&
          (row.scope === "shared" || row.owner_user_id === actor.userId),
      );
    } else {
      const staged = added[i - selected.length];
      requireLive(
        row.state === "staging" &&
          row.scope === "private" &&
          row.owner_user_id === actor.userId &&
          row.record_json &&
          typeof row.expires_at === "string" &&
          staged &&
          typeof row.faces_json === "string",
      );
      const faces: unknown = JSON.parse(row.faces_json);
      requireLive(
        Array.isArray(faces) && faces.length === staged.faceIndices.length,
      );
      deadline = Math.min(deadline, Date.parse(row.expires_at));
    }
  }
  return deadline;
}

function readSession(db: RendererDatabase, id: string) {
  const row = db.raw
    .prepare(
      "SELECT session_binding,session_expires_at FROM main.font_preparation_dispatches WHERE request_id=?",
    )
    .get(id);
  if (
    typeof row?.session_binding === "string" &&
    typeof row.session_expires_at === "number"
  )
    return { binding: row.session_binding, expiresAt: row.session_expires_at };
  return undefined;
}

// A candidate describes work only. Both processes check the same immutable
// fields again under the write lock, including the database file identity.
function read(db: RendererDatabase, id: string | null, approval = false) {
  const row = db.raw
    .prepare(
      `SELECT d.*,c.plan_hash,c.owner_user_id
    FROM font_preparation_dispatches d
    JOIN font_preparation_claims c USING(preparation_hash)
    JOIN font_preparation_epochs e ON e.api_id=d.api_id AND e.epoch=d.epoch
    WHERE c.released=1 AND c.exchanged=1 AND c.dispatched=1 AND c.expires_at>=d.deadline
      AND c.lockdown_generation=${claimGenerationSql} AND d.generation=:generation
      AND d.expires_at>:now AND ((:id IS NULL AND d.lease_id IS NULL) OR d.request_id=:id)
      AND (d.session_expires_at IS NULL OR d.session_expires_at>:now)
      AND (:approval OR NOT EXISTS (SELECT 1 FROM font_preparation_approvals a WHERE a.preparation_hash=d.preparation_hash))
    ORDER BY d.expires_at,d.request_id LIMIT 1`,
    )
    .get({
      id,
      generation: fontSupplyGeneration(db),
      now: Date.now(),
      approval: Number(approval),
    });
  if (!row) return;
  requireLive(
    typeof row.request_json === "string" && typeof row.expires_at === "number",
  );
  const request = parse({
    id: row.request_id,
    apiId: row.api_id,
    epoch: row.epoch,
    generation: row.generation,
    deadline: row.deadline,
    preparationHash: row.preparation_hash,
    batch: JSON.parse(row.request_json) as unknown,
  });
  const hash = sha256Hex(JSON.stringify(request));
  requireLive(
    JSON.stringify(request.batch) === row.request_json &&
      hash === row.request_hash &&
      request.batch.planDigest === row.plan_hash &&
      request.batch.actor.userId === row.owner_user_id &&
      request.deadline <= checkBatch(db, request.batch) &&
      row.expires_at <= request.deadline &&
      row.expires_at > Date.now(),
  );
  const { actor, securityVersion } = request.batch;
  if (actor.type === "user") {
    if (!remoteDispatchMatches(hash, readSession(db, request.id)))
      requirePreparationSession(
        db,
        {
          id: request.id,
          userId: actor.userId,
          securityVersion,
          deadline: request.deadline,
        },
        readSession,
      );
  } else
    requireLive(
      row.session_binding === null && row.session_expires_at === null,
    );
  return {
    request,
    workerId: row.worker_id,
    leaseId: row.lease_id,
    binding: row.session_binding,
    sessionExpiry: row.session_expires_at,
  };
}

// Called on both connections under the approval transition lock. Include
// the exact signed pair in the approval digest, even for another valid
// session belonging to the same account.
export function checkPreparationDispatch(
  db: RendererDatabase,
  request: PreparationDispatch,
  grant: Pick<
    PreparationGrant,
    "workerId" | "leaseId" | "securityVersion" | "generation" | "preparationId"
  >,
) {
  const live = read(db, request.id, true);
  requireLive(
    live &&
      isDeepStrictEqual(live.request, request) &&
      request.preparationHash === sha256Hex(grant.preparationId) &&
      request.generation === grant.generation &&
      request.batch.securityVersion === grant.securityVersion &&
      live.workerId === grant.workerId &&
      live.leaseId === grant.leaseId,
  );
  return {
    identity: [live.binding, live.sessionExpiry],
    deadline:
      typeof live.sessionExpiry === "number"
        ? live.sessionExpiry
        : request.deadline,
  };
}

export function preparationCandidate(db: RendererDatabase) {
  standalone(db);
  try {
    return db.readSnapshot(() => read(db, null)?.request);
  } catch {
    throw unavailable();
  }
}

function lease(workerId: unknown, leaseId: unknown) {
  const { apiId, id } = preparationDispatchSchema.shape;
  requireLive(
    typeof workerId === "string" &&
      apiId.safeParse(workerId).success &&
      typeof leaseId === "string" &&
      id.safeParse(leaseId).success,
  );
  return { workerId, leaseId };
}

// The trusted Worker adapter resolves fontLeaseId(config, journal) inside
// withFontLease. Never accept lease fields from the candidate.
export function presentPreparationLease(
  db: RendererDatabase,
  candidate: PreparationDispatch,
  current: () => Lease | undefined,
) {
  standalone(db);
  db.transaction(() => {
    const live = read(db, candidate.id);
    requireLive(
      live &&
        live.leaseId === null &&
        isDeepStrictEqual(live.request, candidate),
    );
    const held = current();
    requireLive(
      held && held.runtimeDigest === live.request.batch.runtimeDigest,
    );
    const { workerId, leaseId } = lease(held.workerId, held.leaseId);
    requireLive(
      db.raw
        .prepare(
          `UPDATE font_preparation_dispatches SET worker_id=?,lease_id=?
      WHERE request_id=? AND lease_id IS NULL AND min(expires_at,coalesce(session_expires_at,deadline))>?`,
        )
        .run(workerId, leaseId, live.request.id, Date.now()).changes === 1,
    );
  });
}

export function renewPreparationDispatchLocked(
  db: RendererDatabase,
  id: string,
  now: number,
) {
  requireLive(
    db.inWriteTransaction &&
      db.raw
        .prepare(
          `UPDATE font_preparation_dispatches
      SET expires_at=CASE WHEN result_id IS NULL THEN min(deadline,:now+${lifetime}) ELSE expires_at END
      WHERE request_id=:id AND expires_at>:now AND (session_expires_at IS NULL OR session_expires_at>:now)`,
        )
        .run({ id, now }).changes === 1,
  );
}

// Offline pre-approval phase. Only the original waiting stack owns renew
// and take. Neither the returned identifiers nor a row can start inspection.
export function createPreparationDispatch(
  db: RendererDatabase,
  storageRoot: string,
  epoch: string,
  batch: PreparationLoadBatch,
  caller: AbortSignal,
  recheck: () => Promise<void>,
  current: () => Grant | undefined,
  registration?: ReturnType<typeof offlineRegistration>,
) {
  standalone(db);
  const validateLocked = takePreparationLoad(
    db,
    storageRoot,
    batch,
    caller,
    recheck,
    !!registration,
  );
  const signal = requestSignal(caller);
  const id = randomUUID();
  const snapshot = structuredClone(batch);
  const { preparationId, ...fields } = snapshot;
  const preparationHash = sha256Hex(preparationId);
  function owner(grant = current()) {
    validateLocked();
    const { actor } = fields;
    requireLive(
      grant &&
        isDeepStrictEqual(batch, snapshot) &&
        grant.preparationId === preparationId &&
        grant.connectionId.trim() &&
        grant.operationId.trim() &&
        grant.planDigest === fields.planDigest &&
        grant.runtimeDigest === fields.runtimeDigest &&
        grant.userId === actor.userId &&
        grant.credential.type === actor.type &&
        actor.id ===
          (grant.credential.type === "user"
            ? grant.userId
            : grant.credential.id) &&
        Number.isSafeInteger(grant.reviewExpiresAt) &&
        !signal.aborted,
    );
    const { credential } = grant;

    const { identity, user, credentialExpiry } = registration
      ? registration.validate(grant)
      : fontSupplyIdentity(
          db,
          { ...grant, credential: webOrLocal(credential), fromDocument: true },
          false,
          ["render:create"],
        );
    return {
      grant: structuredClone(grant),
      identity,
      role: user.role,
      credentialExpiry,
    };
  }
  const { initial, request, session } = db.transaction(() => {
    const initial = owner();
    const { apiId, generation, securityVersion, deadline, reviewExpiresAt } =
      initial.grant;
    const payload = preparationDispatchSchema.shape.batch.safeParse({
      ...fields,
      format: "font-preparation-dispatch-v1",
      securityVersion,
    });
    requireLive(payload.success);
    const limit = Math.min(
      deadline,
      reviewExpiresAt,
      initial.credentialExpiry,
      checkBatch(db, payload.data),
    );
    const claim = db.raw
      .prepare(
        `UPDATE font_preparation_claims SET dispatched=1
      WHERE preparation_hash=? AND owner_user_id=? AND plan_hash=? AND released=1 AND exchanged=1
      AND dispatched=0 AND lockdown_generation=${claimGenerationSql}
      AND EXISTS (SELECT 1 FROM font_preparation_epochs WHERE api_id=? AND epoch=?)
      AND NOT EXISTS (SELECT 1 FROM font_preparation_approvals WHERE preparation_hash=?)
      RETURNING expires_at`,
      )
      .get(
        preparationHash,
        fields.actor.userId,
        fields.planDigest,
        apiId,
        epoch,
        preparationHash,
      );
    requireLive(claim && typeof claim.expires_at === "number");
    const request = parse({
      id,
      apiId,
      epoch,
      preparationHash,
      generation,
      deadline: Math.min(limit, claim.expires_at),
      batch: payload.data,
    });
    const now = Date.now();
    requireLive(request.deadline > now && !signal.aborted);
    const { credential, userId } = initial.grant;
    const session =
      credential.type === "user"
        ? "remoteDigest" in credential
          ? bindRemoteDispatch(
              db,
              { id, userId, securityVersion, deadline: request.deadline },
              sha256Hex(JSON.stringify(request)),
            )
          : bindPreparationSession(
              db,
              { id, userId, securityVersion, deadline: request.deadline },
              credential.sessionHash,
            )
        : undefined;
    db.raw
      .prepare(
        `INSERT INTO font_preparation_dispatches
      (preparation_hash,request_id,api_id,epoch,generation,deadline,expires_at,request_json,request_hash,session_binding,session_expires_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        preparationHash,
        id,
        apiId,
        epoch,
        generation,
        request.deadline,
        Math.min(request.deadline, now + lifetime),
        JSON.stringify(request.batch),
        sha256Hex(JSON.stringify(request)),
        session?.proof.binding ?? null,
        session?.proof.expiresAt ?? null,
      );
    return { initial, request, session };
  });

  const stop = AbortSignal.any([
    signal,
    AbortSignal.timeout(
      Math.max(0, (session?.proof.expiresAt ?? request.deadline) - Date.now()),
    ),
  ]);
  let closed = false;
  function close() {
    closed = true;
    stop.removeEventListener("abort", cancel);
  }
  function revoke() {
    if (closed) return;
    standalone(db);
    db.cleanupTransaction(() =>
      db.raw
        .prepare(
          "DELETE FROM font_preparation_dispatches WHERE preparation_hash=? AND request_id=?",
        )
        .run(preparationHash, id),
    );
    close();
  }
  function cancel() {
    try {
      revoke();
    } catch {
      // A synchronous abort may occur inside the transaction. Retry on unwind.
    }
  }
  stop.addEventListener("abort", cancel, { once: true });
  function checkOwner(grant: Grant | undefined) {
    requireLive(!closed && db.inWriteTransaction && grant);
    const liveOwner = owner(grant);
    requireLive(
      isDeepStrictEqual(initial.grant, liveOwner.grant) &&
        isDeepStrictEqual(initial.identity, liveOwner.identity) &&
        initial.role === liveOwner.role &&
        liveOwner.credentialExpiry >= request.deadline &&
        !stop.aborted,
    );
    session?.validateLocked(readSession);
  }
  function inspectOffer(renew: boolean) {
    requireLive(!closed);
    standalone(db);
    try {
      const offer = db.transaction(() => {
        checkOwner(current());
        const live = read(db, id);
        requireLive(
          live && isDeepStrictEqual(request, live.request) && !stop.aborted,
        );
        if (renew) {
          renewPreparationDispatchLocked(db, id, Date.now());
        } else if (live.leaseId !== null) {
          const result = lease(live.workerId, live.leaseId);
          requireLive(
            db.raw
              .prepare(
                "DELETE FROM font_preparation_dispatches WHERE request_id=? AND min(expires_at,coalesce(session_expires_at,deadline))>?",
              )
              .run(id, Date.now()).changes === 1,
          );
          return result;
        }
      });
      if (offer) close();
      return offer;
    } catch {
      revoke();
      throw unavailable();
    }
  }
  return {
    id,
    request: structuredClone(request),
    stop,
    consumed: close,
    // The approval transaction retains the row. The legacy take below
    // finishes a lease-only exchange without issuing any approval.
    leaseLocked(grant: Grant) {
      checkOwner(grant);
      const held = db.raw
        .prepare(
          "SELECT worker_id,lease_id FROM font_preparation_dispatches WHERE request_id=? AND request_hash=?",
        )
        .get(id, sha256Hex(JSON.stringify(request)));
      return lease(held?.worker_id, held?.lease_id);
    },
    renew: () => inspectOffer(true),
    take: () => inspectOffer(false),
    revoke,
  };
}

export function purgePreparationDispatches(db: RendererDatabase) {
  const purge = () =>
    db.raw
      .prepare(
        `DELETE FROM font_preparation_dispatches
    WHERE expires_at<=:now OR session_expires_at<=:now OR generation<>:generation OR NOT EXISTS
      (SELECT 1 FROM font_preparation_epochs e WHERE e.api_id=font_preparation_dispatches.api_id
       AND e.epoch=font_preparation_dispatches.epoch)`,
      )
      .run({ now: Date.now(), generation: fontSupplyGeneration(db) }).changes;
  // Share the issuer's startup lock, but never upgrade a read snapshot.
  if (db.inWriteTransaction) return purge();
  standalone(db);
  return db.cleanupTransaction(purge);
}
