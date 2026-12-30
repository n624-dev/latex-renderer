import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import {
  FontUpdates,
  RendererDatabase,
  validateFontSelection,
} from "@latex-renderer/database";
import { sha256Hex } from "@latex-renderer/shared";
import { renderFonts } from "../../apps/renderer-worker/src/render-fonts.js";
import {
  fontBackupRows,
  verifyBackupPacks,
} from "../../deploy/scripts/backup-boundary.mjs";
import {
  backupRecords,
  readWorkRecords,
} from "../../deploy/scripts/management-work.mjs";
import { pinRenderFonts } from "../../packages/database/src/font-selection.js";
import { RendererFontStore } from "../../packages/renderer-core/src/font-store.js";
import { packSwitchVerifier } from "../../packages/renderer-core/src/font-pack-evidence.js";
import { defined } from "../helpers/assert-defined.js";
import { fontUpdateWorker } from "../helpers/font-evidence.js";
import {
  additionalPackMember,
  packGeneration,
} from "./font-pack-generation.js";
import {
  collectFixtureFonts,
  retirementSession,
  quiet,
  retireFixture,
  retirementDirectory,
  retirementObserver,
} from "./font-retirement.js";
import { day } from "./scheduled-font-update.js";

const userId = "user_owner";

function records({ raw }: RendererDatabase) {
  return {
    operations: raw
      .prepare("SELECT * FROM font_update_operations ORDER BY revision")
      .all(),
    bindings: raw
      .prepare(
        "SELECT * FROM font_update_registrations ORDER BY operation_id,position",
      )
      .all(),
    versions: raw.prepare("SELECT * FROM font_versions ORDER BY id").all(),
    evidence: raw
      .prepare("SELECT * FROM font_registration_evidence ORDER BY font_id")
      .all(),
    packs: raw
      .prepare("SELECT * FROM font_pack_evidence ORDER BY operation_id")
      .all(),
    seals: raw.prepare("SELECT * FROM font_generation_retirements").all(),
    members: raw
      .prepare("SELECT * FROM font_retired_registrations ORDER BY position")
      .all(),
  };
}

// Use the kept PDF and frozen Draft from the scheduled backup fixture.
export async function retirementArchives(
  path: string,
  storage: string,
  root: string,
  pdfJob: string,
  point: "sealed" | "partial" | "collected",
  save: (name: string, directory: string) => string,
) {
  const coordination = retirementDirectory(root);
  const evidence = defined(await quiet.backupEvidence(coordination));
  // This fixture owns the only writer and waits for its successful exit.
  const archive = (name: string) => {
    const record = backupRecords(coordination);
    const previous = defined(readWorkRecords(record).backup?.process);
    const file = save(name, coordination);
    const completed = defined(readWorkRecords(record).backup);
    expect(completed.state).toBe("finished");
    expect(defined(completed.process)).not.toEqual(previous);
    const publication = lstatSync(record, { bigint: true });
    evidence.latestFinished = () => publication;
    return file;
  };
  const collect = (db: RendererDatabase, limit: number) =>
    collectFixtureFonts(db, storage, coordination, limit);
  const db = new RendererDatabase(path);
  try {
    // The unrelated one-off render normally holds a Worker lease.
    db.transitionJob("one_off", ["running"], "canceled", {
      lease_owner: null,
      lease_expires_at: null,
    });
    // The queued legacy and Draft jobs each reserve 200 MiB for output.
    // Keep both reservations intact while staging all four generations.
    const store = new RendererFontStore(db, storage, 512 * 1024 ** 2, 0);
    const pack = packGeneration(db, storage, userId, true);
    const { target } = pack;
    const shared = additionalPackMember();
    const publish = async (version: number, expectedActive: string | null) => {
      const bytes = Buffer.from(`font revision ${version}`);
      const op = pack.start(version, [shared], bytes);
      const ids = await op.stage(undefined, store);
      await pack.updates.switchSelection(
        storage,
        {
          action: "activate",
          id: op.id,
          revision: pack.revision(),
          expectedActive,
        },
        fontUpdateWorker(),
        packSwitchVerifier(op.source),
      );
      return {
        id: op.id,
        source: op.source,
        ids,
        hash: sha256Hex(bytes),
        proof: op.current.pin.bundle.sha256,
      };
    };
    const pinned = await publish(1, null);
    const first = defined(pinned.ids[0]);
    const second = defined(pinned.ids[1]);
    db.transaction(() => {
      db.raw
        .prepare(
          "UPDATE project_revisions SET font_selection=? WHERE id='revision_1'",
        )
        .run(first);
      db.raw
        .prepare(
          "INSERT INTO revision_fonts(revision_id,font_id) VALUES ('revision_1',?)",
        )
        .run(first);
      pinRenderFonts(
        db,
        { id: pdfJob, userId, engine: "lualatex" },
        { id: "revision_1" },
      );
      pinRenderFonts(db, {
        id: "draft",
        userId,
        engine: "lualatex",
        fontIds: [second],
      });
    });
    const old = await publish(2, pinned.id);
    const previous = await publish(3, old.id);
    const current = await publish(4, previous.id);
    const sharedHash = shared.entry.original.sha256;
    const files = new Map<string, Buffer>();
    for (const { sha256, storagePath } of fontBackupRows(db.raw))
      files.set(sha256, readFileSync(join(storage, storagePath)));
    expect(files.get(sharedHash)).toEqual(shared.bytes);
    expect(files.has(old.hash)).toBe(true);
    expect(files.has(old.proof)).toBe(true);

    const { retention, advance } = retirementObserver(db, root, old.id);
    const observation = (database: RendererDatabase) =>
      database.raw
        .prepare(
          "SELECT observation_id,unreferenced_since FROM font_generation_retention WHERE operation_id=?",
        )
        .get(old.id);
    expect(await retention.observe()).toBe(false);
    advance();
    expect(await retention.observe()).toBe(true);
    const witness = defined(observation(db));
    const live = records(db);
    const earlier = archive("earlier");
    expect(await retention.retireOffline(quiet)).toBe("retired");
    const sealed = records(db);
    expect(sealed.members.map((row) => row.font_id)).toEqual(old.ids);
    expect(sealed.seals).toMatchObject([{ operation_id: old.id }]);
    expect(
      sealed.versions
        .filter((row) => row.state === "deleting")
        .map((row) => row.id),
    ).toEqual([...old.ids].sort());
    const remaining = fontBackupRows(db.raw).map((row) => row.sha256);
    expect(remaining).toContain(sharedHash);
    expect(remaining).not.toContain(old.hash);
    expect(remaining).not.toContain(old.proof);

    const count = point === "sealed" ? 2 : point === "partial" ? 1 : 0;
    if (count < 2) await collect(db, 2 - count);
    const archived = records(db);
    expect(
      archived.versions.filter((row) => row.state === "deleting"),
    ).toHaveLength(count);
    const later = archive("later");
    await collect(db, 2);
    const finished = records(db);
    expect(finished.versions).toEqual(
      live.versions.filter((row) => !old.ids.includes(String(row.id))),
    );
    expect(finished.seals).toEqual(sealed.seals);
    expect(finished.members).toEqual(sealed.members);

    async function checkFiles(database: RendererDatabase, retired: boolean) {
      const hashes = retired ? remaining : [...files.keys()];
      expect(fontBackupRows(database.raw).map((row) => row.sha256)).toEqual(
        hashes,
      );
      expect(readdirSync(join(storage, "fonts")).sort()).toEqual(hashes);
      for (const hash of hashes)
        expect(readFileSync(join(storage, "fonts", hash))).toEqual(
          files.get(hash),
        );
      await verifyBackupPacks(database.raw, storage);
      const revision = [{ id: first, name: "A.ttf", version: "1" }];
      expect(
        database.fonts.recordedRevisionSelection("revision_1", userId),
      ).toEqual(revision);
      expect(database.fonts.recordedSelection(pdfJob, userId)).toEqual(
        revision,
      );
      expect(database.jobs.get(pdfJob)?.status).toBe("succeeded");
      expect(
        database.raw
          .prepare(
            `SELECT a.storage_available FROM artifacts a
        JOIN project_kept_jobs k ON k.job_id=a.job_id WHERE a.job_id=? AND a.type='pdf'`,
          )
          .get(pdfJob),
      ).toEqual({ storage_available: 1 });
      expect(database.jobs.get("draft")?.status).toBe("queued");
      expect(database.fonts.recordedSelection("draft", userId)).toEqual([
        {
          id: second,
          name: shared.entry.filename,
          version: shared.entry.version,
        },
      ]);
      expect(await renderFonts(database, storage, "draft")).toMatchObject([
        { sha256: sharedHash },
      ]);
      expect(await renderFonts(database, storage, pdfJob)).toMatchObject([
        { sha256: pinned.hash },
      ]);
    }

    async function verifyRestore(stage: "original" | "earlier" | "later") {
      const restored = new RendererDatabase(path);
      try {
        const retired = stage !== "earlier";
        const snapshots = {
          original: finished,
          earlier: live,
          later: archived,
        };
        expect(records(restored)).toEqual(snapshots[stage]);
        await checkFiles(restored, retired);
        if (stage === "original") return;
        expect(restored.settings.value("maintenance_mode", null)).toBe(
          "lockdown",
        );
        const updates = new FontUpdates(restored.raw);
        expect(updates.history(target)).toMatchObject([
          {
            id: current.id,
            status: "succeeded",
            role: "active",
            retired: false,
          },
          {
            id: previous.id,
            status: "succeeded",
            role: "last_good",
            retired: false,
          },
          { id: old.id, status: "succeeded", role: "retained", retired },
          {
            id: pinned.id,
            status: "succeeded",
            role: "retained",
            retired: false,
          },
        ]);
        for (const op of [pinned, previous, current])
          expect(await retireFixture(restored, root, op.id)).toBe("blocked");
        const rollback = (op: typeof old, expectedActive: string) =>
          updates.switchSelection(
            storage,
            {
              action: "rollback",
              id: op.id,
              expectedActive,
              revision: updates.target(target).revision,
            },
            fontUpdateWorker(),
            packSwitchVerifier(op.source),
          );
        const retry = retirementSession(restored, root, storage);
        if (!retired) {
          // Even the archived, mature observation earns no credit.
          expect(observation(restored)).toEqual(witness);
          retry.advance(60 * day);
          expect(await retry.run(old.id)).toBe("blocked");
          const fresh = defined(observation(restored));
          expect(fresh.observation_id).not.toBe(witness.observation_id);
          expect(fresh.unreferenced_since).not.toBe(witness.unreferenced_since);
          retry.advance(30 * day - 1);
          expect(await retry.run(old.id)).toBe("blocked");
          retry.advance(1);
          expect(await retry.observe(old.id)).toBe(true);
          expect(records(restored)).toEqual(live);
          await rollback(previous, current.id);
          await rollback(old, previous.id);
          expect(
            updates.history(target).find((op) => op.id === old.id),
          ).toMatchObject({ role: "active", retired: false });
          await checkFiles(restored, false);
          return;
        }

        expect(observation(restored)).toBeUndefined();
        expect(
          await retirementObserver(
            restored,
            root,
            old.id,
          ).retention.retireOffline(quiet),
        ).toBe("already-retired");
        expect(records(restored)).toEqual(archived);
        for (const id of old.ids)
          expect(() =>
            restored.transaction(() =>
              validateFontSelection(restored, userId, "lualatex", [id], true),
            ),
          ).toThrow(/unavailable/);
        expect(await retry.run(old.id)).toBe("already-retired");
        expect(records(restored)).toEqual(finished);
        expect(await retry.run(old.id)).toBe("already-retired");
        await checkFiles(restored, true);
        await rollback(previous, current.id);
        await expect(rollback(old, previous.id)).rejects.toThrow(
          /Invalid or stale font update/,
        );
        expect(updates.history(target)).toMatchObject([
          { id: current.id, role: "retained" },
          { id: previous.id, role: "active" },
          { id: old.id, role: "retained", retired: true, status: "succeeded" },
          { id: pinned.id, role: "last_good" },
        ]);
        await checkFiles(restored, true);
      } finally {
        restored.close();
      }
    }
    return { earlier, later, oldHash: old.hash, sharedHash, verifyRestore };
  } finally {
    db.close();
  }
}
