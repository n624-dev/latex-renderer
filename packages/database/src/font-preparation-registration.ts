import { isDeepStrictEqual } from "node:util";
import {
  fontPreparationScopes,
  localFontPreparationScopes,
} from "@latex-renderer/contracts";
import {
  fontSupplyIdentity,
  fontSupplyPrincipal,
} from "./font-supply-claims.js";
import { personalConnection } from "./font-preparation-session.js";
import {
  offlineRegistrationBinding,
  personalRegistrationBinding,
} from "@latex-renderer/contracts/font-preparation";
import { sha256Hex } from "@latex-renderer/shared";
import type { RendererDatabase } from "./index.js";
import type { PreparationGrant } from "./font-preparation-approvals.js";
import {
  preparationRegistrations,
  type PreparationLoadBatch,
} from "./font-preparation-claims.js";
import { unavailable } from "./font-inspection-result.js";

type Binding = ReturnType<typeof offlineRegistrationBinding.parse>;
type PersonalBinding = ReturnType<typeof personalRegistrationBinding.parse>;
export interface PersonalRegistration {
  personal: true;
  preparationId: string;
  current(): PersonalBinding | undefined;
  requireInTransaction(db: RendererDatabase): true;
}
export type DispatchGrant = Omit<
  PreparationGrant,
  "workerId" | "leaseId" | "credential"
> & {
  credential:
    PreparationGrant["credential"] | { type: "user"; remoteDigest: string };
};

export interface RemoteRegistration {
  preparationId: string;
  current(): Exclude<Binding, { kind: "local" }> | undefined;
  authenticate(db: RendererDatabase): {
    digest: string;
    expiresAt: number;
    operation: Pick<
      Binding,
      "operationId" | "connectionId" | "userId" | "securityVersion" | "deadline"
    > & {
      kind: "direct" | "https" | "agent";
      instanceId: string;
      grantId: string;
    };
  };
  withGrantLock(write: () => void): void;
  requireInTransaction(db: RendererDatabase): true;
}
const digest = (binding: Binding | PersonalBinding) =>
  sha256Hex(JSON.stringify(binding));

export interface LocalRegistration {
  preparationId: string;
  current(): Extract<Binding, { kind: "local" }> | undefined;
  requireInTransaction(db: RendererDatabase): true;
}

// The issuer resolves the authenticated operation independently of both
// load approvals. Pin it before waiting for a Worker and check it under lock.
export function offlineRegistration(
  db: RendererDatabase,
  apiId: string,
  epoch: string,
  lookup:
    | (() => Binding | undefined)
    | LocalRegistration
    | RemoteRegistration
    | PersonalRegistration,
) {
  const current =
    typeof lookup === "function" ? lookup : () => lookup.current();
  const owner = typeof lookup === "function" ? undefined : lookup;
  const schema =
    owner && "personal" in owner
      ? personalRegistrationBinding
      : offlineRegistrationBinding;
  const initial = schema.parse(current());
  const remote = owner && "authenticate" in owner ? owner : undefined;
  if (
    ((initial.kind === "web" || initial.kind === "render") &&
      initial.receiptExpiresAt < initial.deadline) ||
    (initial.kind === "direct" && !remote) ||
    (remote && initial.kind === "local")
  )
    throw unavailable();
  let original: DispatchGrant | undefined;
  function validate(grant: DispatchGrant) {
    original ??= structuredClone(grant);
    const binding = schema.parse(current());
    const now = Date.now();
    if (
      (owner && owner.preparationId !== grant.preparationId) ||
      !isDeepStrictEqual(initial, binding) ||
      !isDeepStrictEqual(original, grant) ||
      binding.apiId !== apiId ||
      binding.apiEpoch !== epoch ||
      binding.operationId !== grant.operationId ||
      binding.connectionId !== grant.connectionId ||
      binding.userId !== grant.userId ||
      binding.securityVersion !== grant.securityVersion ||
      binding.planDigest !== grant.planDigest ||
      binding.deadline !== grant.deadline ||
      now < binding.issuedAt ||
      now >= binding.deadline ||
      now >= binding.receiptExpiresAt
    )
      throw unavailable();
    const credential = grant.credential;
    if ("remoteDigest" in credential) {
      if (
        !remote ||
        !Object.is(credential.type, "user") ||
        "sessionHash" in credential ||
        !db.inWriteTransaction
      )
        throw unavailable();
      const live = remote.authenticate(db);
      if (!("grantId" in binding)) throw unavailable();
      const {
        kind,
        instanceId,
        grantId,
        operationId,
        connectionId,
        userId,
        securityVersion,
        deadline,
      } = binding;
      if (
        !isDeepStrictEqual(live.operation, {
          kind,
          instanceId,
          grantId,
          operationId,
          connectionId,
          userId,
          securityVersion,
          deadline,
        }) ||
        !/^[a-f0-9]{64}$/.test(live.digest) ||
        live.digest !== credential.remoteDigest ||
        !Number.isSafeInteger(live.expiresAt) ||
        live.expiresAt <= now
      )
        throw unavailable();
      const { user } = fontSupplyPrincipal(db, {
        ...grant,
        fromDocument: true,
      });
      return {
        identity: ["remote", live.digest],
        user,
        credentialExpiry: live.expiresAt,
      };
    }
    if (remote) throw unavailable();
    const identity = fontSupplyIdentity(
      db,
      { ...grant, credential, fromDocument: true },
      false,
      binding.kind === "local"
        ? localFontPreparationScopes
        : fontPreparationScopes,
    );
    if (binding.kind === "web" || binding.kind === "render") {
      if (
        !db.inWriteTransaction ||
        (binding.kind === "web") !== (credential.type === "user") ||
        binding.connectionId !==
          personalConnection(
            binding.operationId,
            binding.kind,
            credential.type === "user"
              ? credential.sessionHash
              : credential.apiKeyId,
          )
      )
        throw unavailable();
    }
    if (binding.kind === "local" || binding.kind === "render") {
      if (
        credential.type !== "service_account" ||
        binding.apiKeyId !== credential.apiKeyId ||
        binding.serviceAccountId !== credential.id ||
        db.serviceAccounts.get(credential.id)?.security_version !==
          binding.serviceAccountSecurityVersion
      )
        throw unavailable();
    } else if (credential.type !== "user") throw unavailable();
    return identity;
  }

  function publish(
    key: string,
    batch: Pick<
      PreparationLoadBatch,
      "added" | "selected" | "registrationDigest"
    >,
  ) {
    if (!db.inWriteTransaction) throw unavailable();
    const ids = [...batch.selected, ...batch.added].map((row) => row.id);
    const { rows, registrationDigest } = preparationRegistrations(db, ids);
    if (registrationDigest !== batch.registrationDigest) throw unavailable();
    for (const row of rows.slice(batch.selected.length)) {
      if (
        typeof row.id !== "string" ||
        row.state !== "staging" ||
        row.scope !== "private" ||
        row.owner_user_id !== initial.userId
      )
        throw unavailable();
      db.fonts.requireStaging(row.id);
      db.fonts.finish(row.id, "ready");
      row.state = "ready";
      row.expires_at = null;
    }
    const receipt =
      initial.kind === "local"
        ? {
            referenceHash: initial.referenceHash,
            digest: initial.planDigest,
            ownerUserId: initial.userId,
            serviceAccountId: initial.serviceAccountId,
            apiKeyId: initial.apiKeyId,
            userSecurityVersion: initial.securityVersion,
            serviceAccountSecurityVersion:
              initial.serviceAccountSecurityVersion,
            scope: "private",
            thirdParty: false,
            state: "committed",
            readableUntil: initial.receiptExpiresAt,
          }
        : initial.kind === "web" || initial.kind === "render"
          ? initial
          : undefined;
    const result = db.raw
      .prepare(
        `INSERT INTO font_preparation_commits
      (preparation_hash,operation_hash,request_hash,binding_hash,reference_hash,local_receipt)
      VALUES (?,?,?,?,?,?)`,
      )
      .run(
        key,
        sha256Hex(initial.operationId),
        sha256Hex(initial.requestId),
        digest(initial),
        receipt?.referenceHash ?? null,
        receipt ? JSON.stringify(receipt) : null,
      );
    if (
      result.changes !== 1 ||
      !isDeepStrictEqual(rows, preparationRegistrations(db, ids).rows)
    )
      throw unavailable();
  }
  function finish() {
    if (!owner) return;
    if (
      !db.inWriteTransaction ||
      (!remote && !("referenceHash" in initial)) ||
      !Object.is(owner.requireInTransaction(db), true)
    )
      throw unavailable();
  }
  function commit(write: () => void) {
    if (!remote) return db.transaction(write);
    let called = false;
    let open = true;
    try {
      remote.withGrantLock(() => {
        if (!open || called || db.raw.isTransaction) throw unavailable();
        called = true;
        db.transaction(write);
      });
    } finally {
      open = false;
    }
    if (!Object.is(called, true)) throw unavailable();
  }
  return { validate, publish, finish, commit };
}

// Feed only committed snapshots to the existing authenticated result readers.
export function readLocalPreparationCommit(
  db: RendererDatabase,
  referenceHash: string,
): unknown {
  if (!db.readOnly && db.raw.isTransaction) return;
  const row = db.raw
    .prepare(
      "SELECT local_receipt FROM font_preparation_commits WHERE reference_hash=?",
    )
    .get(referenceHash);
  if (typeof row?.local_receipt === "string")
    return JSON.parse(row.local_receipt) as unknown;
}

// Start a fresh snapshot so a provisional receipt cannot be observed even
// by a reentrant request on the issuer connection.
export function readPersonalPreparationCommit(
  db: RendererDatabase,
  referenceHash: string,
  planDigest: string,
  matches: (binding: PersonalBinding) => boolean,
): "committed" | "unknown" {
  if (db.raw.isTransaction) return "unknown";
  try {
    return db.readSnapshot(() => {
      const row = db.raw
        .prepare(
          `SELECT local_receipt,binding_hash,operation_hash,request_hash
        FROM font_preparation_commits WHERE reference_hash=?`,
        )
        .get(referenceHash);
      if (typeof row?.local_receipt !== "string") return "unknown";
      const binding = personalRegistrationBinding.parse(
        JSON.parse(row.local_receipt),
      );
      if (
        binding.referenceHash !== referenceHash ||
        binding.planDigest !== planDigest ||
        row.binding_hash !== digest(binding) ||
        row.operation_hash !== sha256Hex(binding.operationId) ||
        row.request_hash !== sha256Hex(binding.requestId) ||
        !matches(binding)
      )
        return "unknown";
      const now = Date.now();
      return Number.isSafeInteger(now) &&
        now >= binding.issuedAt &&
        now < binding.receiptExpiresAt
        ? "committed"
        : "unknown";
    });
  } catch {
    return "unknown";
  }
}

export function readRemotePreparationCommit(
  db: RendererDatabase,
  owner: Binding,
) {
  if (!db.readOnly && db.raw.isTransaction) return;
  const binding = offlineRegistrationBinding.parse(owner);
  if (
    binding.kind !== "local" &&
    db.raw
      .prepare(
        "SELECT 1 FROM font_preparation_commits WHERE operation_hash=? AND binding_hash=? AND reference_hash IS NULL",
      )
      .get(sha256Hex(binding.operationId), digest(binding))
  )
    return { binding, state: "committed" as const };
}

// An explicit abort on the original API may report cancellation only after
// rollback and durable revocation of this exact preparation and epoch.
export function remotePreparationRevoked(
  db: RendererDatabase,
  owner: NonNullable<ReturnType<RemoteRegistration["current"]>>,
  preparationId: string,
) {
  if (!db.inWriteTransaction) throw unavailable();
  return !!db.raw
    .prepare(
      `
    SELECT 1 FROM font_preparation_approvals a
    JOIN font_preparation_claims c USING(preparation_hash)
    JOIN font_preparation_epochs e USING(api_id,epoch)
    WHERE a.preparation_hash=? AND a.api_id=? AND a.epoch=? AND a.state=?
      AND c.plan_hash=? AND c.owner_user_id=?
      AND NOT EXISTS (SELECT 1 FROM font_preparation_commits
        WHERE operation_hash=? OR request_hash=? OR preparation_hash=a.preparation_hash)
  `,
    )
    .get(
      sha256Hex(preparationId),
      owner.apiId,
      owner.apiEpoch,
      "revoked",
      owner.planDigest,
      owner.userId,
      sha256Hex(owner.operationId),
      sha256Hex(owner.requestId),
    );
}
