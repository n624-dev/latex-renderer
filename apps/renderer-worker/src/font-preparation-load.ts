import { isDeepStrictEqual } from "node:util";
import { sha256Hex } from "@latex-renderer/shared";
import {
  fontBlobSchema,
  fontInspectionSchema,
  type FontInspection,
  type PreparationDispatch,
} from "@latex-renderer/contracts/font-supply";
import {
  validateFontSelection,
  verifyStorageFile,
  type RendererDatabase,
} from "@latex-renderer/database";
import {
  acquirePreparationLoad,
  preparationFiles,
  preparationRegistrations,
  presentPreparationLease,
  takePreparationLoad,
  unavailable,
  type PreparationGrant,
  type PreparationLoadApproval,
  type PreparationLoadBatch,
  type PreparationRequest,
  type PreparationWorkerGrant,
} from "@latex-renderer/database/font-handoff";
import type { WorkerConfig } from "./config.js";
import { bindFontLoad, validateLoadOutputs } from "./font-pack-load.js";
import type { fontLeaseId } from "./font-recovery.js";
import { requireCommittedFontRuntime } from "./font-update.js";

export interface PreparationLoadClaim extends PreparationLoadApproval {
  workerId: string;
  leaseId: string;
  runtimeDigest: string;
  engine: "lualatex" | "xelatex";
  // Approved render outputs, including the existing selection. The reader
  // cannot attest to the source or unpack recipe of a converted output.
  outputs: readonly Pick<FontInspection, "filename" | "output" | "faces">[];
}

function matchRegistrations(
  db: RendererDatabase,
  claim: PreparationLoadClaim,
  batch: PreparationLoadBatch,
) {
  const { selected, added } = batch;
  const members = [...selected, ...added];
  const ids = members.map(({ id }) => id);
  if (
    batch.preparationId !== claim.preparationId ||
    batch.planDigest !== claim.planDigest ||
    !isDeepStrictEqual(batch.actor, claim.actor) ||
    !isDeepStrictEqual(selected, claim.selected) ||
    batch.runtimeDigest !== claim.runtimeDigest ||
    batch.engine !== claim.engine ||
    !Number.isSafeInteger(batch.expiresAt) ||
    batch.expiresAt > claim.expiresAt ||
    batch.expiresAt <= Date.now() ||
    !added.length ||
    ids.length !== claim.outputs.length ||
    new Set(ids).size !== ids.length
  )
    throw unavailable();
  const { rows, registrationDigest } = preparationRegistrations(db, ids);
  if (registrationDigest !== batch.registrationDigest) throw unavailable();
  for (const [i, row] of rows.entries()) {
    const expected = claim.outputs[i];
    const member = members[i];
    const staged = added[i - selected.length];
    if (
      !expected ||
      !member ||
      row.id !== member.id ||
      row.filename !== expected.filename ||
      row.sha256 !== expected.output.sha256 ||
      row.size !== expected.output.size ||
      !isDeepStrictEqual(member.output, expected.output) ||
      typeof row.faces_json !== "string" ||
      !isDeepStrictEqual(JSON.parse(row.faces_json), expected.faces) ||
      (i < selected.length
        ? row.state !== "ready"
        : !staged ||
          row.state !== "staging" ||
          row.scope !== "private" ||
          row.owner_user_id !== claim.actor.userId ||
          !isDeepStrictEqual(
            staged.faceIndices,
            expected.faces.map(({ index }) => index),
          ))
    )
      throw unavailable();
  }
  return ids;
}

// Offline only. Acquire the Worker lease after any B3 inspection using the
// same slot has settled. Keep it through the challenged load and cleanup.
export function fontPreparationLoadUnderLease(
  db: RendererDatabase,
  config: WorkerConfig,
  journal: Parameters<typeof fontLeaseId>[1],
  approved: PreparationLoadClaim,
  current: () => PreparationLoadClaim | undefined,
  revoked: AbortSignal,
) {
  const claim = structuredClone(approved);
  const {
    outputs,
    engine,
    preparationId,
    actor,
    selected,
    planDigest,
    expiresAt,
  } = claim;
  if (
    db.raw.location() !== config.databasePath ||
    !claim.preparationId ||
    !fontBlobSchema.shape.sha256.safeParse(claim.planDigest).success ||
    !Array.isArray(claim.selected) ||
    !Array.isArray(claim.outputs) ||
    outputs.length <= claim.selected.length ||
    outputs.length > 16
  )
    throw unavailable();
  for (const file of outputs) {
    fontBlobSchema.parse(file.output);
    fontInspectionSchema.shape.filename.parse(file.filename);
    fontInspectionSchema.shape.faces.parse(file.faces);
  }
  validateLoadOutputs(outputs, engine);
  const load = bindFontLoad(config, journal, claim, current, revoked);
  const { storageRoot } = config;

  async function probe(
    signal: AbortSignal,
    verify: () => Promise<void>,
    binding: PreparationLoadBatch | PreparationRequest | PreparationDispatch,
  ) {
    await verify();
    const inputs: Buffer[] = [];
    for (const { output } of outputs) {
      load.check(signal);
      const chunks: Buffer[] = [];
      await verifyStorageFile(
        storageRoot,
        "fonts/" + output.sha256,
        output,
        "Font",
        (chunk) => {
          signal.throwIfAborted();
          chunks.push(chunk);
        },
      );
      inputs.push(Buffer.concat(chunks));
    }
    // Discard the cache and face observations. No readiness or switch.
    await load.probe(
      signal,
      outputs,
      inputs,
      "font-preparation-load-v1",
      [claim, binding],
      verify,
    );
  }

  // Separate connection. The request carries no grant or store callback.
  // Only the issuing API can consume the returned receipt.
  async function inspectRequest(
    request: PreparationRequest | PreparationDispatch,
    caller: AbortSignal,
    currentGrant: () => PreparationGrant | PreparationWorkerGrant | undefined,
  ): Promise<string> {
    const snapshot = structuredClone(request);
    const batch =
      "preparationHash" in snapshot
        ? { ...snapshot.batch, preparationId }
        : snapshot.batch;
    const signal = load.begin(caller, batch.expiresAt);
    await requireCommittedFontRuntime(config, claim.runtimeDigest);
    // Also runs under the acquisition and submission write locks.
    const grant = () => {
      const live = currentGrant();
      load.check(signal);
      if (
        !live ||
        live.preparationId !== preparationId ||
        live.workerId !== claim.workerId ||
        live.leaseId !== claim.leaseId ||
        db.raw.location() !== config.databasePath ||
        !isDeepStrictEqual(request, snapshot)
      )
        throw unavailable();
      matchRegistrations(db, claim, batch);
      validateFontSelection(
        db,
        actor.userId,
        engine,
        selected.map(({ id }) => id),
      );
      return live;
    };
    const inspect = acquirePreparationLoad(db, request, grant, signal);
    return inspect(async (recheck) => {
      const verifyFiles = db.readSnapshot(() =>
        preparationFiles(db, matchRegistrations(db, claim, batch)),
      );
      await probe(
        signal,
        async () => {
          recheck();
          await verifyFiles(storageRoot, signal);
          recheck();
        },
        snapshot,
      );
    });
  }

  let offered: PreparationDispatch | undefined;
  return {
    current(): PreparationLoadApproval | undefined {
      try {
        load.check(load.active);
        if (db.raw.location() !== config.databasePath) return;
        return structuredClone({
          preparationId,
          actor,
          selected,
          planDigest,
          expiresAt,
        });
      } catch {
        return;
      }
    },
    async check(
      batch: PreparationLoadBatch,
      caller: AbortSignal,
      recheck: () => Promise<void>,
    ): Promise<void> {
      const signal = load.begin(caller, batch.expiresAt);
      takePreparationLoad(db, storageRoot, batch, caller, recheck);
      const snapshot = structuredClone(batch);
      const verify = async () => {
        load.check(signal);
        await recheck();
        load.check(signal);
        if (
          db.raw.location() !== config.databasePath ||
          !isDeepStrictEqual(batch, snapshot)
        )
          throw unavailable();
        db.readSnapshot(() => matchRegistrations(db, claim, snapshot));
      };
      await probe(signal, verify, snapshot);
    },
    inspect(
      request: PreparationRequest,
      caller: AbortSignal,
      currentGrant: () => PreparationGrant | undefined,
    ) {
      return inspectRequest(request, caller, currentGrant);
    },
    present(candidate: PreparationDispatch) {
      try {
        if (offered || candidate.preparationHash !== sha256Hex(preparationId))
          throw unavailable();
        const snapshot = structuredClone(candidate);
        presentPreparationLease(db, snapshot, () => {
          load.check(load.active);
          if (db.raw.location() !== config.databasePath) throw unavailable();
          matchRegistrations(db, claim, { ...snapshot.batch, preparationId });
          return claim;
        });
        offered = snapshot;
      } catch {
        throw unavailable();
      }
    },
    async inspectDispatch(
      caller: AbortSignal,
      currentGrant: () => PreparationWorkerGrant | undefined,
    ) {
      try {
        if (!offered) throw unavailable();
        // The receipt was submitted in SQLite under the inspection lock.
        await inspectRequest(offered, caller, currentGrant);
      } catch {
        throw unavailable();
      }
    },
  };
}
