import {
  assertMinimumFreeStorage,
  assertSourceWritable,
  claimFontPreparation,
  lockdownGeneration,
  requestSignal,
  validateFontSelection,
  type RendererDatabase,
  type RenderStorageLimits,
} from "@latex-renderer/database";
import { preparationRegistrations } from "@latex-renderer/database/font-handoff";
import { sha256Hex } from "@latex-renderer/shared";
import type { PreparationLoadCheck } from "./font-preparation-load.js";
import { RendererFontStore } from "./font-store.js";
import type { PreparationEvidence } from "./font-preparation-staging.js";
import {
  prepareFonts,
  type FontPreparationSnapshot,
} from "./font-preparation.js";

export type Observations = Omit<
  FontPreparationSnapshot,
  "remainingBytes" | "authorizationDigest"
> & {
  // Optional additional budget, independent of the database quota.
  remainingBytes?: number;
  credentialDigest?: string;
  // Optional binding to an independent source grant and credential.
  sourceAuthorizationDigest?: string;
};
type Attempt = Parameters<typeof prepareFonts>[1]["attempt"];
export type PreparationInspector = (
  ...args: [
    ...Parameters<Attempt>,
    workspace: { storageRoot: string; checkSpace(bytes: number): void },
  ]
) => Promise<PreparationEvidence>;
export type PreparationStorage = RenderStorageLimits & {
  db: RendererDatabase;
  storageRoot: string;
  maxUserStorageBytes: number;
};
type Owner = PreparationStorage & {
  // Reauthenticate the credential, document and reviews on every read.
  current(): Observations | undefined;
} & (
    | { attempt: Attempt; inspect?: never }
    | {
        inspect: PreparationInspector;
        attempt?: never;
        loadCheck?: PreparationLoadCheck;
      }
  );

export function preparationAuthorization(
  owner: PreparationStorage,
  s: Observations,
  staging: boolean,
) {
  const { db, maxUserStorageBytes, minFreeStorageBytes = 0 } = owner;
  const { actor, selected } = s;
  const generation = lockdownGeneration(db);
  const user = db.users.get(actor.userId);
  if (
    generation === undefined ||
    user?.status !== "active" ||
    (s.administrator && user.role === "user") ||
    !Number.isSafeInteger(maxUserStorageBytes) ||
    maxUserStorageBytes <= 0 ||
    !Number.isSafeInteger(minFreeStorageBytes) ||
    minFreeStorageBytes < 0 ||
    (s.remainingBytes !== undefined &&
      !Number.isSafeInteger(s.remainingBytes)) ||
    selected.length > 16
  )
    return;
  let accountVersion: number | undefined;
  if (actor.type === "service_account") {
    const account = db.serviceAccounts.get(actor.id);
    if (account?.owner_user_id !== user.id || account.status !== "active")
      return;
    accountVersion = account.security_version;
  } else if (actor.type !== "user" || actor.id !== user.id) return;

  const ids = selected.map(({ id }) => id);
  validateFontSelection(db, user.id, s.report.engine, ids);
  // Use the same ordered registration snapshot as the Worker. A file
  // digest alone does not distinguish the faces of a collection.
  const selection = ids.length ? preparationRegistrations(db, ids) : undefined;
  for (const [index, { output }] of selected.entries()) {
    const stored = selection?.rows[index];
    if (
      !stored ||
      stored.sha256 !== output.sha256 ||
      stored.size !== output.size
    )
      return;
  }
  return sha256Hex(
    JSON.stringify({
      generation,
      ...(staging && { staging: true }),
      credentialDigest: s.credentialDigest,
      sourceAuthorizationDigest: s.sourceAuthorizationDigest,
      role: user.role,
      userVersion: user.security_version,
      accountVersion,
      administrator: s.administrator,
      permissions: [...s.scopes].sort(),
      sources: [...(s.enabledSources ?? [])].sort(),
      selectionDigest: selection?.registrationDigest,
      budget: s.remainingBytes,
      limit: db.settings.userLimit(
        user.id,
        "max_user_storage_bytes",
        maxUserStorageBytes,
      ),
      minFreeStorageBytes,
      storageRoot: owner.storageRoot,
    }),
  );
}

// Internal only. The restricted adapter never receives the store capability.
export function prepareDurableFonts(
  preparationId: string,
  owner: Owner,
  signal: AbortSignal,
): ReturnType<typeof prepareFonts> {
  return prepareFonts(
    preparationId,
    durablePreparationBoundary(owner),
    requestSignal(signal),
  );
}

// The confirmation view can own the same reservation and store continuation.
export function durablePreparationBoundary(
  owner: Owner,
): Parameters<typeof prepareFonts>[1] {
  const { db, inspect } = owner;
  const loadCheck = owner.inspect && owner.loadCheck;
  let reservation: ReturnType<typeof claimFontPreparation>;
  let invalidated = false;
  function current() {
    if (
      invalidated ||
      owner.db !== db ||
      owner.inspect !== inspect ||
      (owner.inspect && owner.loadCheck !== loadCheck)
    )
      return;
    try {
      return db.readSnapshot(() => {
        assertSourceWritable(db);
        const s = owner.current();
        if (!s) return;
        const authorizationDigest = preparationAuthorization(
          owner,
          s,
          !!inspect,
        );
        if (!authorizationDigest || (reservation && !reservation.active()))
          return;
        // The hold or its replacement rows are already in the live quota.
        const remainingBytes =
          reservation?.charge ??
          db.jobs.storageHeadroomForUser(
            s.actor.userId,
            owner.maxUserStorageBytes,
          );
        return {
          ...s,
          authorizationDigest,
          remainingBytes: Math.min(
            s.remainingBytes ?? remainingBytes,
            remainingBytes,
          ),
        };
      });
    } catch {
      return;
    }
  }
  return {
    current,
    claim(id, request, valid) {
      reservation = claimFontPreparation(db, owner, id, request, valid);
      return reservation ?? false;
    },
    async attempt(plan, abort, valid) {
      if (!reservation) throw new Error("Missing preparation claim");
      const stop = AbortSignal.any([abort, reservation.deadline]);
      const stillValid = () => {
        if (stop.aborted || !valid()) invalidated = true;
        return !invalidated;
      };
      if (!owner.inspect) return owner.attempt(plan, stop, stillValid);
      if (
        plan.files.some(
          (file) => !file.inspection || (file.archive && !file.memberSha256),
        )
      )
        throw new Error("Missing reviewed inspection");
      let inspecting = true;
      let evidence: PreparationEvidence;
      try {
        evidence = await owner.inspect(
          plan,
          stop,
          () => inspecting && stillValid(),
          {
            storageRoot: owner.storageRoot,
            checkSpace(bytes) {
              if (
                !inspecting ||
                !stillValid() ||
                !Number.isSafeInteger(bytes) ||
                bytes < 0
              )
                throw new Error("Invalid inspection workspace");
              // The hold covers the destination. Budget the transient B3
              // files separately, without charging the owner twice.
              const minimum =
                (owner.minFreeStorageBytes ?? 0) +
                db.fonts.pendingBytes() +
                bytes;
              if (!Number.isSafeInteger(minimum))
                throw new Error("Invalid storage limit");
              assertMinimumFreeStorage(
                owner.storageRoot,
                minimum,
                owner.readFreeStorageBytes,
              );
            },
          },
        );
      } finally {
        inspecting = false;
      }
      if (!stillValid()) throw new Error("Stale font preparation");
      const store = new RendererFontStore(
        db,
        owner.storageRoot,
        owner.maxUserStorageBytes,
        owner.minFreeStorageBytes ?? 0,
      );
      const handoff = await store.stagePreparation(
        plan,
        evidence,
        reservation,
        stop,
        stillValid,
      );
      if (loadCheck) await handoff(loadCheck);
    },
  };
}
