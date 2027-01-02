import { constants, lstatSync } from "node:fs";
import { open } from "node:fs/promises";
import { idleFontUpdateState } from "@latex-renderer/contracts/font-supply";
import { fontPeerUid } from "@latex-renderer/database/font-handoff";
import {
  lockdownGeneration,
  type OfflineActivity,
} from "@latex-renderer/database";
import { installedBackup, confirmedBackup } from "./font-backup.js";
import type { AdminDependencies } from "../types.js";
import type { RetirementGuard } from "../routes/backups.js";
import {
  backupRecords,
  readWorkRecords,
} from "../../../../deploy/scripts/management-work.mjs";
import { connectFontRuntime, type FontRuntime } from "./font-runtime.js";
import { fontInputs, debianInputs, type FontInputs } from "./font-inputs.js";

type Dependencies = Parameters<typeof connectFontRuntime>[0] &
  Pick<AdminDependencies, "backupControls">;

// Pin once at startup. A later successful run must name this directory
// and the verified archive before an exclusive transaction may proceed.
async function retirementInputs(
  deps: Dependencies,
  directory: string,
  inputs: FontInputs,
): Promise<FontRuntime> {
  const manager = deps.updateManager;
  const gid = process.getegid?.();
  if (!manager || gid === undefined) return {};
  const handle = await open(
    directory,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_DIRECTORY,
  );
  try {
    const info = await handle.stat({ bigint: true });
    if (
      info.uid !== BigInt(inputs.uid) ||
      info.gid !== BigInt(gid) ||
      (info.mode & 0o7777n) !== 0o2770n
    )
      throw new Error("Backup pin unavailable");
  } catch (error) {
    await handle.close();
    throw error;
  }
  return {
    close: () => handle.close(),
    async retirement(run) {
      const generation = lockdownGeneration(deps.database);
      if (generation === undefined || deps.updateManager !== manager) return;
      const state = await manager.state();
      const slot = idleFontUpdateState(state)?.updater.selectedSlotId;
      if (!slot) return;
      const current = () =>
        deps.updateManager === manager &&
        generation === lockdownGeneration(deps.database);
      await run({
        applicationState: () => (current() ? state : undefined),
        async backupEvidence(
          path,
        ): ReturnType<NonNullable<OfflineActivity["backupEvidence"]>> {
          if (path !== directory || !current()) return;
          const installed = () =>
            installedBackup(
              directory,
              deps.database.raw.location(),
              deps.storageRoot,
            );
          const host = await installed();
          if (!host) return;
          let guard: RetirementGuard | undefined;
          const version = lstatSync(directory, { bigint: true }).ctimeNs;
          let confirmed: ReturnType<typeof confirmedBackup>;
          return {
            trusted: { handle, rootUid: inputs.uid, gid },
            backupUid: host.uid,
            legacyWritersExited: host.verificationDrained,
            allWritersParticipate: host.current,
            creationReadersExited: () => {
              const record = readWorkRecords(
                backupRecords(directory),
                host.uid,
              ).backup;
              // Missing publication is reported by confirmCompletion.
              return (
                !record?.archiveReady ||
                Object.is(record.archiveReady.readersExited, true)
              );
            },
            async confirmCompletion() {
              const status = await deps.backupControls?.status((value) => {
                guard = value;
              });
              if (!guard?.current()) return "exclusion_unavailable";
              // Repeat deployment and process checks inside host exclusion.
              const selected = await installed();
              if (selected?.uid !== host.uid || !host.current())
                return "writers_unknown";
              if (
                idleFontUpdateState(await manager.state())?.updater
                  .selectedSlotId !== slot ||
                !current()
              )
                return "exclusion_unavailable";
              try {
                confirmed = confirmedBackup(
                  directory,
                  host,
                  generation,
                  slot,
                  status,
                );
              } catch {
                return "run_record_unknown";
              }
              if (!guard.current()) return "exclusion_unavailable";
              return confirmed ? true : "run_record_unknown";
            },
            releaseCompletion() {
              guard?.release();
              guard = undefined;
            },
            latestFinished() {
              if (
                guard?.current() &&
                current() &&
                lstatSync(directory, { bigint: true }).ctimeNs === version
              )
                return confirmed?.();
            },
          };
        },
      });
    },
  };
}

export async function startFontServices(
  deps: Dependencies,
  coordination?: string,
  workerUid = fontPeerUid("api"),
  inputs = fontInputs(),
) {
  deps.fontInspection = { workerUid };
  if (!deps.writeEnabled || deps.database.readOnly) return;
  const debian = debianInputs(inputs);
  const retention = coordination
    ? await retirementInputs(deps, coordination, inputs).catch(() => ({}))
    : {};
  return connectFontRuntime(
    deps,
    {
      ...retention,
      ...debian,
      updates: true,
    },
    coordination,
  );
}
