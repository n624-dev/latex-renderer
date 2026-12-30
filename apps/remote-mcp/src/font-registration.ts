import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { FontCheckRequest } from "@latex-renderer/contracts";
import { offlineRegistrationBinding } from "@latex-renderer/contracts/font-preparation";
import {
  remotePreparationRevoked,
  unavailable,
  type RemoteRegistration,
} from "@latex-renderer/database/font-handoff";
import {
  bindPersonalFontPreparation,
  type createFontPreparationViews,
  fontPreparationDigest,
  planFor,
  RendererSourceStore,
} from "@latex-renderer/remote-mcp-core";
import { sha256Hex, type ResourceLimits } from "@latex-renderer/shared";
import { readRemoteRegistrationResult } from "./font-preparation-receipt.js";
import { remoteRegistrationChecks } from "./font-preparation-grant.js";

type Checks = Parameters<typeof remoteRegistrationChecks>[0];
type Views = ReturnType<typeof createFontPreparationViews>;
type Boundary = Parameters<Views["issue"]>[0]["boundary"];
type Binding = NonNullable<ReturnType<RemoteRegistration["current"]>>;
export interface RemoteSupply<Registration = RemoteRegistration> {
  apiId: string;
  apiEpoch: string;
  receiptExpiresAt: number;
  claim: Boundary["claim"];
  current(publishing: boolean):
    | {
        preparationId: string;
        snapshot: NonNullable<ReturnType<Boundary["current"]>> & {
          deadline: number;
        };
      }
    | undefined;
  register(
    registration: Registration,
    ...args: Parameters<Boundary["attempt"]>
  ): Promise<void>;
}

// Installed only by the offline owner. Keep the live credential, selection
// and confirmation continuation on this API, including after response loss.
export async function previewRemoteRegistration(
  options: Omit<Checks, "current"> & {
    current():
      | (NonNullable<ReturnType<Checks["current"]>> & { operationId: string })
      | undefined;
    views: Views;
    storageRoot: string;
    sourceLimits: Readonly<ResourceLimits>;
    maxUserStorageBytes: number;
    input: FontCheckRequest;
    operationId: string;
    open(issuer: {
      preparationId: string;
      operationId: string;
      connectionId: string;
      userId: string;
      securityVersion: number;
      deadline: number;
      remoteDigest: string;
    }): RemoteSupply;
  },
) {
  const { database: db, views, operationId, input, endpoint } = options;
  const cancel = new AbortController();
  const signal = AbortSignal.any([options.signal, cancel.signal]);
  let relayCheck: (() => boolean) | undefined;
  const checks = remoteRegistrationChecks({
    ...options,
    signal,
    current() {
      const live = options.current();
      if (live?.operationId !== operationId || (relayCheck && !relayCheck()))
        return;
      return live;
    },
  });
  const { op, digest } = checks.check();
  const originalInput = structuredClone(input);
  const credential = structuredClone(op.credential);
  const { userId, securityVersion, connectionId, grantId, deadline } = op;
  const actor = { type: "user", id: userId, userId };
  const document =
    "sourceId" in input
      ? { kind: "source", sourceId: input.sourceId }
      : {
          kind: "revision",
          projectId: input.projectId,
          revisionId: input.revisionId,
        };
  if (!isDeepStrictEqual(document, op.document)) throw unavailable();
  const issuedAt = Date.now();
  const preparationId = randomUUID();
  const requestId = randomUUID();
  const remoteDigest = sha256Hex(
    JSON.stringify([digest, operationId, requestId, preparationId]),
  );
  const source = options.open({
    preparationId,
    operationId,
    connectionId,
    userId,
    securityVersion,
    deadline,
    remoteDigest,
  });
  const { apiId, apiEpoch, receiptExpiresAt } = source;
  function snapshot(publishing: boolean) {
    const current = source.current(publishing);
    if (!current || current.preparationId !== preparationId)
      throw unavailable();
    const s = current.snapshot;
    if (
      s.deadline !== deadline ||
      s.scope !== "private" ||
      !Object.is(s.thirdParty, false) ||
      s.policy !== "confirm" ||
      !isDeepStrictEqual(s.actor, actor) ||
      s.inputDigest !== sha256Hex(JSON.stringify(input))
    )
      throw unavailable();
    return s;
  }
  let planDigest: string | undefined;
  const personal = bindPersonalFontPreparation(
    db,
    new RendererSourceStore(
      db,
      options.storageRoot,
      options.sourceLimits,
      options.maxUserStorageBytes,
    ),
    () => {
      const plan = planFor(preparationId, snapshot(true));
      if (!plan) throw unavailable();
      const fresh = fontPreparationDigest(plan);
      planDigest ??= fresh;
      if (planDigest !== fresh) throw unavailable();
      return {
        actor,
        ownerUserId: userId,
        scope: plan.scope,
        thirdParty: plan.thirdParty,
        policy: plan.policy,
        engine: plan.engine,
        selected: plan.selected,
        input,
      };
    },
    () => {
      checks.check();
      return actor;
    },
  );
  const binding = offlineRegistrationBinding.parse({
    kind: endpoint.kind,
    instanceId:
      endpoint.kind === "direct" ? endpoint.publicOrigin : endpoint.instanceId,
    userId,
    securityVersion,
    connectionId,
    grantId,
    operationId,
    requestId,
    apiId,
    apiEpoch,
    planDigest,
    issuedAt,
    deadline,
    receiptExpiresAt,
  });
  if (binding.kind === "local" || receiptExpiresAt < deadline)
    throw unavailable();
  const original: Binding = Object.freeze(binding);
  const authenticate = () => {
    personal.requireCurrent();
    return { actor, credentialId: remoteDigest, connectionId };
  };
  let started = false;
  let settled = false;
  let cancelled = false;
  function confirmCancellation() {
    if (!started || !signal.aborted || db.raw.isTransaction) return;
    // A revoked approval is terminal. Verify it under the same lock order
    // after the issuer unwinds. Never infer a win from a missing commit.
    try {
      checks.withGrantLock(() => {
        cancelled = db.transaction(() =>
          remotePreparationRevoked(db, original, preparationId),
        );
      });
    } catch {
      cancelled = false;
    }
  }
  let consumed = false;
  const view = await views.issue({
    preparationId,
    expiresAt: deadline,
    authenticate,
    signal,
    boundary: {
      current() {
        personal.requireCurrent();
        return snapshot(false);
      },
      claim(...args) {
        checks.recheck();
        return source.claim(...args);
      },
      async attempt(plan, stop, valid) {
        if (started || fontPreparationDigest(plan) !== original.planDigest)
          throw unavailable();
        started = true;
        await source.register(
          {
            preparationId,
            current: () => original,
            withGrantLock: checks.withGrantLock,
            authenticate(store) {
              if (store !== db || !db.inWriteTransaction || stop.aborted)
                throw unavailable();
              personal.requireInTransaction(store);
              const { op, expiresAt } = checks.check();
              const {
                connectionId,
                userId,
                securityVersion,
                deadline,
                grantId,
                credential,
              } = op;
              return {
                digest: remoteDigest,
                expiresAt,
                operation: {
                  operationId,
                  connectionId,
                  userId,
                  securityVersion,
                  deadline,
                  grantId,
                  kind: credential.kind,
                  instanceId:
                    credential.kind === "direct"
                      ? original.instanceId
                      : credential.instanceId,
                },
              };
            },
            requireInTransaction(store) {
              if (consumed || stop.aborted) throw unavailable();
              consumed = true;
              personal.requireInTransaction(store);
              return true;
            },
          },
          plan,
          stop,
          valid,
        );
      },
    },
  });
  if (
    view.status !== "confirmation_required" ||
    view.digest !== original.planDigest
  )
    throw unavailable();

  const read = (owner: Binding) =>
    readRemoteRegistrationResult(db, original, owner, {
      started,
      settled,
      cancelled,
    });
  const reference = view.reference;
  const discard = () =>
    views.cancel(reference, () => ({
      actor,
      credentialId: remoteDigest,
      connectionId,
    }));
  signal.addEventListener("abort", discard, { once: true });
  let taken = false;
  return {
    view,
    binding: structuredClone(original),
    identity: Symbol(),
    matchesInput: (request: FontCheckRequest) =>
      isDeepStrictEqual(request, originalInput),
    directCaller(user: string, token: string, client: string) {
      return (
        original.kind === "direct" &&
        user === userId &&
        credential.kind === "direct" &&
        credential.accessToken === token &&
        credential.clientId === client
      );
    },
    matches(grantDigest: string) {
      return grantDigest === digest;
    },
    cancel: () => cancel.abort(),
    read,
    async confirm(accepted: unknown, live?: () => boolean) {
      if (taken) return;
      taken = true;
      relayCheck = live;
      try {
        if (
          !accepted ||
          typeof accepted !== "object" ||
          !("reference" in accepted) ||
          accepted.reference !== reference
        )
          return;
        await views.confirm(accepted, { authenticate, signal });
      } finally {
        signal.removeEventListener("abort", discard);
        discard();
        confirmCancellation();
        settled = true;
      }
      return read(original);
    },
  };
}
