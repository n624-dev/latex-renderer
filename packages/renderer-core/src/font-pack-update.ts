import { basename, dirname } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { FontPackOperation } from "@latex-renderer/contracts/font-supply";
import { assertMinimumFreeStorage } from "@latex-renderer/database";
import {
  fontSwitchHeader,
  openFontWorkspace,
  replyLimit,
  requestLimit,
  unavailable,
  type FontSwitchSelection,
} from "@latex-renderer/database/font-handoff";
import { randomSecret } from "@latex-renderer/shared";
import { withBufferedIntake } from "@latex-renderer/zip-validation";
import { dispatchFontSelectionSwitch } from "./font-dispatch.js";
import { FontPackCache } from "./font-pack-cache.js";
import {
  indexReleases,
  packSwitchVerifier,
  type OfflinePackEvidence,
} from "./font-pack-evidence.js";
import type { OfflineFontReader } from "./font-pack-retrieval.js";
import { RendererFontStore } from "./font-store.js";
import { admitScheduledFontUpdate } from "./font-update-admission.js";

type Admission = Parameters<typeof admitScheduledFontUpdate>;
type PackGrant = Extract<
  NonNullable<ReturnType<Admission[2]>>,
  { evidence: unknown }
> &
  Pick<FontPackOperation, "workerId" | "engine" | "recipeSha256"> & {
    pins: OfflinePackEvidence["pins"];
    expectedActive: string | null;
  };

interface SwitchWorker {
  workerUid: number;
  minFreeStorageBytes: number;
  // The offline harness supplies this admission separately to processFontRequest
  // and joins the Worker, including cleanup, before returning.
  withSwitch(
    admission: {
      workerId: string;
      selection: FontSwitchSelection;
      authorized: (selection: Readonly<FontSwitchSelection>) => boolean;
      verifyPack: ReturnType<typeof packSwitchVerifier>;
    },
    dispatch: () => Promise<void>,
    signal: AbortSignal,
  ): Promise<void>;
}

// The transfer contains only the ordered outputs. No B14 cache or load
// receipt crosses this boundary, including when returning to last_good.
export async function switchOfflinePack(
  root: string,
  worker: SwitchWorker,
  admission: Parameters<SwitchWorker["withSwitch"]>[0],
  outputs: { filename: string; bytes: Buffer }[],
  signal: AbortSignal,
  checkTransfer?: () => void,
) {
  const selection = structuredClone(admission.selection);
  const bytes =
    fontSwitchHeader(selection).length +
    requestLimit +
    replyLimit(outputs.length) +
    outputs.reduce((sum, item) => sum + item.bytes.length, 0);
  const check = () => {
    signal.throwIfAborted();
    if (!Object.is(admission.authorized(selection), true)) throw unavailable();
  };
  check();
  await withBufferedIntake(
    root,
    selection.owner,
    { bytes, inodes: 4 },
    async (workspace) => {
      assertMinimumFreeStorage(root, worker.minFreeStorageBytes + bytes);
      const directory = await openFontWorkspace(
        root,
        basename(dirname(workspace)),
        process.geteuid?.() ?? 0,
      );
      try {
        const delivery = { acknowledged: false };
        await worker.withSwitch(
          admission,
          async () => {
            check();
            await dispatchFontSelectionSwitch(
              directory,
              worker.workerUid,
              selection,
              outputs,
              signal,
              checkTransfer ?? check,
            );
            delivery.acknowledged = true;
          },
          signal,
        );
        if (!delivery.acknowledged) throw unavailable();
      } finally {
        await directory.close();
      }
    },
  );
}

interface OfflineUpdate
  extends SwitchWorker, Pick<OfflinePackEvidence, "packs" | "verify"> {
  updateManager: { state(): Promise<unknown> };
  maxUserStorageBytes: number;
  read: OfflineFontReader;
  signal: AbortSignal;
  loader(
    operation: FontPackOperation,
  ): Parameters<FontPackCache["prepareWithWorker"]>[1]["loader"];
}

export function applyScheduledFontPack(
  input: Admission[0] & OfflineUpdate,
  candidate: Admission[1],
  current: () => PackGrant | undefined,
) {
  const {
    database,
    root,
    updateManager,
    signal: caller,
    workerUid,
    minFreeStorageBytes,
    maxUserStorageBytes,
    verify,
    read,
    packs,
  } = input;
  const active = database.raw.prepare(
    "SELECT id FROM font_update_operations WHERE target_id=? AND role='active'",
  );
  let grant: PackGrant;
  return admitScheduledFontUpdate(
    { database, root, updateManager },
    candidate,
    () => {
      const approved = current();
      if (!approved || "source" in approved.pin) throw unavailable();
      grant = structuredClone(approved);
      if (
        (active.get(grant.targetId)?.id ?? null) !== grant.expectedActive ||
        !isDeepStrictEqual(grant.pins[0]?.subject, grant.pin) ||
        grant.pins.length !== grant.evidence.releases.length ||
        grant.evidence.releases.some(
          ({ pin }) =>
            !grant.pins.some((currentPin) =>
              isDeepStrictEqual(pin, currentPin),
            ),
        )
      )
        throw unavailable();
      return grant;
    },
    async (id, checkOwner, checkApplication) => {
      const {
        pin,
        ownerId,
        targetId,
        evidence,
        engine,
        recipeSha256,
        workerId,
        expiresAt,
        expectedActive,
        pins,
      } = grant;
      if ("source" in pin) throw unavailable();
      const { runtimeDigest, filesSha256 } = evidence;
      const revision = grant.revision + 1;
      const operation: FontPackOperation = {
        operationId: id,
        ownerId,
        targetId,
        revision,
        manifestSha256: pin.manifestSha256,
        filesSha256,
        runtimeDigest,
        engine,
        recipeSha256,
        workerId,
        expiresAt,
        challenge: randomSecret(),
      };
      const loader = input.loader(structuredClone(operation));
      const signal = AbortSignal.any([caller, loader.signal]);
      // The running row can already be a success when polling for the reply.
      // Keep checking the independent grants until the acknowledgment arrives.
      const checkApproval = () => {
        signal.throwIfAborted();
        if (
          !isDeepStrictEqual(grant, current()) ||
          !isDeepStrictEqual(operation, loader.current()) ||
          Date.now() < grant.observedAt ||
          Date.now() >= expiresAt
        )
          throw unavailable();
        signal.throwIfAborted();
      };
      const check = () => {
        checkOwner();
        checkApproval();
        return true;
      };
      check();
      const source = { pins, packs, verify, runtimeDigest };
      // A private slot prevents a concurrent or earlier preparation from
      // supplying the inspections. Stored originals still get differential reuse.
      const cache = new FontPackCache();
      await cache.prepareWithWorker(
        {
          ...source,
          storageRoot: root,
          read,
          engine,
          recipeSha256,
          signal,
          isCurrent: check,
        },
        { workerUid, minFreeStorageBytes, operation, loader },
      );
      await checkApplication();
      check();
      const prepared = cache.current;
      if (!prepared) throw unavailable();
      const reviewed = indexReleases(prepared.releases, runtimeDigest);
      if (
        !isDeepStrictEqual(reviewed.evidence, evidence) ||
        !isDeepStrictEqual(reviewed.files, grant.files)
      )
        throw unavailable();
      const entries = reviewed.files.map((file, index) => {
        const inspection = prepared.inspections[index];
        if (!inspection) throw unavailable();
        return { ...file, inspection };
      });
      const store = new RendererFontStore(
        database,
        root,
        maxUserStorageBytes,
        minFreeStorageBytes,
      );
      const ids = await store.stageUpdate(
        ownerId,
        id,
        entries,
        prepared.readBlob,
        signal,
        check,
        source,
      );
      await checkApplication();
      check();
      const registrations = ids.map((fontId) => ({
        fontId,
        scope: "private" as const,
      }));
      const first = registrations[0];
      if (!first) throw unavailable();
      const selection: FontSwitchSelection = {
        id,
        revision,
        expectedActive,
        owner: ownerId,
        action: "activate",
        runtimeDigest,
        engine,
        ...(ids.length === 1 ? first : { registrations }),
      };
      const confirm = packSwitchVerifier({ pins, verify });
      await switchOfflinePack(
        root,
        input,
        {
          workerId,
          selection: structuredClone(selection),
          authorized: (request) =>
            isDeepStrictEqual(request, selection) && check(),
          async verifyPack(storage, stored) {
            check();
            if (storage !== root || !isDeepStrictEqual(stored, evidence))
              throw unavailable();
            await confirm(storage, stored, signal);
            return check();
          },
        },
        prepared.inspections.map(({ filename, output }) => ({
          filename,
          bytes: prepared.readBlob(output.sha256),
        })),
        signal,
        checkApproval,
      );
      if (active.get(targetId)?.id !== id) throw unavailable();
    },
    caller,
  );
}
