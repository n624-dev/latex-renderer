import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { idleFontUpdateState } from "@latex-renderer/contracts/font-supply";
import { withBackupProtection } from "../../../deploy/scripts/backup-source-protection.mjs";
import { registrationBlobs } from "./font-evidence.js";
import { retirementSnapshot } from "./font-retirement.js";
import { beginFontRetirementCheck } from "./font-retirement-deferral.js";
import {
  withRetirementExclusion,
  type OfflineActivity,
} from "./font-retirement-exclusion.js";
import { brokenFontReferences } from "./font-selection.js";
import {
  retainedBinding,
  runningFontUpdate,
  validateFontUpdates,
} from "./font-updates.js";
import { previewQueueSql } from "./preview-queue.js";
import { DocumentProbesRepository } from "./repositories/document-probes.js";
import { PdfInspectionsRepository } from "./repositories/pdf-inspections.js";
import { PreviewsRepository } from "./repositories/previews.js";
import { SettingsRepository } from "./repositories/settings.js";
import { withWriteTransaction } from "./write-transaction.js";

const graceMs = 30 * 24 * 60 * 60 * 1000;
const triggers = [
  "job",
  "job_move",
  "revision",
  "revision_move",
  "selection",
  "selection_move",
  "switch",
  "hold",
  "bind",
  "unbind",
  "rebind",
  "pack",
  "copy",
  "seal",
  "freeze",
  "keep",
  "freeze_member",
  "keep_member",
  "success",
  "operation",
  "id",
  "state",
  "attach",
  "move",
];

export function validateFontRetention(db: DatabaseSync) {
  const objects = new Map(
    db
      .prepare(
        `SELECT name,type FROM sqlite_schema WHERE name GLOB 'font_retention_*'
      OR name IN ('font_generation_retention','font_generation_retirements','font_retired_registrations')`,
      )
      .all()
      .map(({ name, type }) => [name, type]),
  );
  if (
    objects.get("font_generation_retention") !== "table" ||
    objects.get("font_generation_retirements") !== "table" ||
    objects.get("font_retired_registrations") !== "table" ||
    objects.get("font_retention_declarations") !== "view" ||
    objects.get("font_retention_dependencies") !== "view" ||
    triggers.some(
      (name) => objects.get("font_retention_" + name) !== "trigger",
    ) ||
    db
      .prepare(
        `SELECT group_concat(name,',' ORDER BY cid) AS columns
       FROM pragma_table_info('font_generation_retirements')`,
      )
      .get()?.columns !==
      "operation_id,retired_at,original_sha256,pack_json,snapshot_sha256" ||
    db
      .prepare(
        `SELECT group_concat(name,',' ORDER BY cid) AS columns
       FROM pragma_table_info('font_retired_registrations')`,
      )
      .get()?.columns !==
      "operation_id,position,font_id,owner_user_id,scope,origin,version,filename,faces_json,license_name,license_text,sha256,size,record_json" ||
    db.prepare("PRAGMA foreign_key_check(font_generation_retention)").get()
  )
    throw new Error("Incomplete font backup schema");
}

function validateReferences(db: DatabaseSync) {
  validateFontRetention(db);
  validateFontUpdates(db);
  // Drafts inherit the selection of their base revision. Include every
  // project, even when it has no current Job or belongs to another user.
  if (
    brokenFontReferences(db).length ||
    db
      .prepare(
        `SELECT 1 FROM project_drafts d
      LEFT JOIN project_revisions r ON r.id=d.base_revision_id
      WHERE d.base_revision_id IS NOT NULL AND r.project_id IS NOT d.project_id
      LIMIT 1`,
      )
      .get()
  )
    throw new Error("Invalid saved font selection");
}

function unreferenced(db: DatabaseSync, id: string) {
  const candidate = db
    .prepare(
      `SELECT o.pin_json,t.provider,t.id,t.owner_user_id FROM font_update_operations o
      JOIN font_update_targets t ON t.id=o.target_id
      WHERE o.id=? AND o.status='succeeded' AND o.role='retained'
        AND t.pin_json IS NOT o.pin_json
        AND NOT EXISTS (SELECT 1 FROM font_update_registrations r
          WHERE r.operation_id=o.id AND (
            EXISTS (SELECT 1 FROM job_fonts WHERE font_id=r.font_id) OR
            EXISTS (SELECT 1 FROM revision_fonts WHERE font_id=r.font_id)))`,
    )
    .get(id);
  if (!candidate) return;
  // validateFontUpdates has required a complete binding for every pack.
  if (
    candidate.provider !== "official-pack" ||
    !db
      .prepare(
        "SELECT 1 FROM font_retention_dependencies WHERE subject=? LIMIT 1",
      )
      .get(String(candidate.pin_json))
  )
    return candidate;
}

function referenceState(
  db: DatabaseSync,
  id: string,
  leases: ReadonlySet<string>,
): "referenced" | "leased" | "free" | "retired" {
  validateReferences(db);
  if (
    db
      .prepare("SELECT 1 FROM font_generation_retirements WHERE operation_id=?")
      .get(id)
  )
    return "retired";
  if (!unreferenced(db, id)) return "referenced";
  // Match every role (including detached files) before consulting the lease.
  // Equal bytes in another registration do not identify the same generation.
  let leased = false;
  for (const row of db
    .prepare(
      "SELECT font_id FROM font_update_registrations WHERE operation_id=?",
    )
    .iterate(id)) {
    for (const blob of registrationBlobs(db, String(row.font_id)))
      if (leases.has("font_" + blob.sha256)) leased = true;
  }
  return leased ? "leased" : "free";
}

function rendering(db: DatabaseSync) {
  // Use the Worker checks, and fail closed on unfinished stages or a
  // residual lease even if the Job no longer has a running status.
  return (
    new PreviewsRepository(db).busy() ||
    new PdfInspectionsRepository(db).hasRunning() ||
    new DocumentProbesRepository(db).running() ||
    db
      .prepare(
        `SELECT 1 FROM jobs WHERE lease_owner IS NOT NULL
      UNION ALL SELECT 1 FROM ${previewQueueSql} WHERE lease_owner IS NOT NULL
      UNION ALL SELECT 1 FROM job_output_stages
        WHERE pdf_status='running' OR svg_status='running' LIMIT 1`,
      )
      .get()
  );
}

function requireOne(changes: number | bigint) {
  if (changes !== 1) throw new Error("Incomplete font retirement");
}

// Only called by the final check, with both locks held. The deferred key
// lets us save all declarations before detaching even the first member.
function sealRetirement(db: DatabaseSync, id: string, at: string) {
  const { ids, original } = retainedBinding(db, id);
  const pack = db
    .prepare("SELECT record_json FROM font_pack_evidence WHERE operation_id=?")
    .get(id);
  const json = pack ? String(pack.record_json) : null;
  const copy = db.prepare(
    `INSERT INTO font_retired_registrations
     SELECT ?,?,d.* FROM font_retention_declarations d WHERE d.font_id=?`,
  );
  for (const [position, font] of ids.entries())
    requireOne(copy.run(id, position, font).changes);
  const { digest } = retirementSnapshot(db, id, at, original, json);
  const detach = db.prepare(
    "DELETE FROM font_update_registrations WHERE operation_id=? AND font_id=?",
  );
  const mark = db.prepare(
    "UPDATE font_versions SET state='deleting' WHERE id=? AND state IN ('ready','disabled')",
  );
  for (const font of ids) {
    // The unbind trigger also invalidates the observation.
    requireOne(detach.run(id, font).changes);
    requireOne(mark.run(font).changes);
  }
  requireOne(
    db
      .prepare(
        `INSERT INTO font_generation_retirements(operation_id,retired_at,original_sha256,pack_json,snapshot_sha256)
     VALUES (?,?,?,?,?)`,
      )
      .run(id, at, original, json, digest).changes,
  );
  validateReferences(db);
  if (
    !unreferenced(db, id) ||
    db
      .prepare(
        `SELECT count(*) AS total FROM font_retired_registrations r
    JOIN font_versions f ON f.id=r.font_id WHERE r.operation_id=? AND f.state='deleting'`,
      )
      .get(id)?.total !== ids.length
  )
    throw new Error("Invalid pending font retirement");
}

function clock() {
  return { utc: Date.now(), monotonic: process.hrtime.bigint() };
}
type Tick = ReturnType<typeof clock>;
interface Observation {
  token: string;
  schema: number;
  start: Tick;
  last: Tick;
}

function elapsed(current: Observation) {
  return (
    current.last.utc - current.start.utc >= graceMs &&
    current.last.monotonic - current.start.monotonic >=
      BigInt(graceMs) * 1_000_000n
  );
}

function validSample(
  sample: Tick | undefined,
  previous?: Observation,
): sample is Tick {
  return (
    !!sample &&
    Number.isSafeInteger(sample.utc) &&
    sample.utc >= 0 &&
    typeof sample.monotonic === "bigint" &&
    sample.monotonic >= 0n &&
    (!previous ||
      (sample.utc >= previous.last.utc &&
        sample.monotonic >= previous.last.monotonic))
  );
}

function witnessed(
  db: DatabaseSync,
  id: string,
  previous: Observation,
  schema: number,
) {
  return (
    previous.schema === schema &&
    db
      .prepare(
        `SELECT 1 FROM font_generation_retention
       WHERE operation_id=? AND observation_id=? AND unreferenced_since=?`,
      )
      .get(id, previous.token, new Date(previous.start.utc).toISOString())
  );
}

// This preliminary read only filters diagnostics. The decision still repeats
// the full validation under both locks, even if the recorder is unavailable.
function startRecording(db: DatabaseSync, id: string, previous: Observation) {
  let raw: DatabaseSync | undefined;
  try {
    const path = db.location();
    if (!path || !statSync(path).isFile()) return;
    raw = new DatabaseSync(path, { timeout: 0 });
    const candidate = unreferenced(raw, id);
    if (
      typeof candidate?.owner_user_id !== "string" ||
      typeof candidate.id !== "number" ||
      !witnessed(
        raw,
        id,
        previous,
        Number(raw.prepare("PRAGMA schema_version").get()?.schema_version),
      ) ||
      runningFontUpdate(raw) ||
      rendering(raw)
    )
      return;
    const report = beginFontRetirementCheck(
      { raw, readOnly: false, settings: new SettingsRepository(raw) },
      candidate.owner_user_id,
      candidate.id,
      id,
      previous.token,
    );
    if (raw.isTransaction) return;
    const recording = { raw, report };
    raw = undefined;
    return recording;
  } catch {
    // A failed diagnostic must not decide admission.
  } finally {
    closeRecorder(raw);
  }
}

function closeRecorder(raw?: DatabaseSync) {
  try {
    raw?.close();
  } catch {
    // Never retry a decision because diagnostic cleanup failed.
  }
}

type Result = "blocked" | "eligible" | "retired" | "already-retired";
interface Checked {
  current?: Observation | undefined;
  result: Result;
}

function requireIndependentWriter(db: DatabaseSync) {
  if (db.isTransaction)
    throw new Error("Font retention requires an independent transaction");
  if (db.prepare("PRAGMA foreign_keys").get()?.foreign_keys !== 1)
    throw new Error("Font retention requires foreign keys");
}

// Change only this connection and only during the synchronous decision.
function withoutWaiting<T>(db: DatabaseSync, work: () => T): T | "blocked" {
  const timeout = db.prepare("PRAGMA busy_timeout").get()?.timeout;
  if (
    typeof timeout !== "number" ||
    !Number.isSafeInteger(timeout) ||
    timeout < 0
  )
    return "blocked";
  db.exec("PRAGMA busy_timeout=0");
  try {
    return work();
  } catch (error) {
    const { code, errcode } = (error ?? {}) as {
      code?: string;
      errcode?: number;
    };
    if (
      code === "ERR_SQLITE_ERROR" &&
      errcode !== undefined &&
      [5, 6].includes(errcode & 0xff) &&
      !db.isTransaction
    )
      return "blocked";
    throw error;
  } finally {
    db.exec(`PRAGMA busy_timeout=${timeout}`);
  }
}

// One live observer per generation. SQLite invalidates the witness across
// writers. Neither a saved UTC date nor a copied witness proves elapsed time.
// The result describes only this transaction and never authorizes deletion.
export class FontGenerationRetention {
  private observation: Observation | undefined;
  constructor(
    private readonly db: DatabaseSync,
    private readonly coordination: string | undefined,
    private readonly id: string,
    private readonly now: () => Tick | undefined = clock,
  ) {}

  async observe() {
    return (await this.check()) === "eligible";
  }

  // Never accept an observation result as input. Even a retry after a
  // lost response must verify the committed history under both locks.
  retireOffline(activity: OfflineActivity) {
    return this.check(activity);
  }

  private async check(activity?: OfflineActivity): Promise<Result> {
    const { db, coordination, id } = this;
    if (!coordination && !activity) return "blocked";
    try {
      requireIndependentWriter(db);
      const idleSlot = () =>
        idleFontUpdateState(activity?.applicationState())?.updater
          .selectedSlotId;
      const slot = activity && idleSlot();
      if (activity && !slot) return "blocked";
      // Do not start a new report during grace. A bad clock sample here
      // must also invalidate the witness for the final decision.
      let lostClock = false;
      if (activity && this.observation) {
        // A competing pin may already have invalidated the observation.
        // Serialize the preliminary sample as well, releasing the writer
        // before opening the recorder or trying either backup lock.
        const previous = this.observation;
        const sampled = withoutWaiting(db, () =>
          withWriteTransaction(db, () => {
            const schema = Number(
              db.prepare("PRAGMA schema_version").get()?.schema_version,
            );
            if (!witnessed(db, id, previous, schema)) {
              this.observation = undefined;
              return;
            }
            const sample = this.now();
            if (validSample(sample, previous))
              this.observation = { ...previous, last: { ...sample } };
            else {
              this.observation = undefined;
              lostClock = true;
            }
          }),
        );
        if (sampled === "blocked") return "blocked";
      }
      const decide = (
        leases: ReadonlySet<string>,
        recheck?: () => void,
      ): Result => {
        requireIndependentWriter(db);
        const { current, result } = withWriteTransaction<Checked>(db, () => {
          if (activity && idleSlot() !== slot)
            return { result: "blocked", current: this.observation };
          const state = referenceState(db, id, leases);
          if (state === "retired") return { result: "already-retired" };
          // Leases protect bytes only while held. Keep sampling both clocks.
          const current = this.record(
            state !== "referenced" && !lostClock ? this.now() : undefined,
          );
          if (state !== "free" || !current || !elapsed(current))
            return { current, result: "blocked" };
          if (!activity) return { current, result: "eligible" };
          if (!recheck) return { current, result: "blocked" };

          const quiet = () => {
            if (idleSlot() !== slot || runningFontUpdate(db) || rendering(db))
              return false;
            recheck();
            return true;
          };
          if (!quiet()) return { current, result: "blocked" };
          sealRetirement(db, id, new Date(current.last.utc).toISOString());
          if (!validSample(this.now(), current) || !quiet())
            throw new Error("Font retirement interrupted");
          return { result: "retired" };
        });
        this.observation = current;
        return result;
      };
      if (!activity)
        return await withBackupProtection<Result>(coordination, (leases) =>
          leases ? decide(leases) : "blocked",
        );
      const recording =
        this.observation && elapsed(this.observation)
          ? startRecording(db, id, this.observation)
          : undefined;
      try {
        return await withRetirementExclusion(
          coordination,
          activity,
          (leases, recheck) =>
            withoutWaiting(db, () => decide(leases, recheck)),
          recording?.report,
        );
      } finally {
        closeRecorder(recording?.raw);
      }
    } catch (error) {
      this.observation = undefined;
      throw error;
    }
  }

  private record(sample: Tick | undefined): Observation | undefined {
    const { db, id, observation: previous } = this;
    if (!validSample(sample, previous)) {
      db.prepare(
        "DELETE FROM font_generation_retention WHERE operation_id=?",
      ).run(id);
      return;
    }
    const tick = { ...sample };
    const schema = Number(
      db.prepare("PRAGMA schema_version").get()?.schema_version,
    );
    if (previous && witnessed(db, id, previous, schema))
      return { ...previous, last: tick };

    const token = randomUUID();
    db.prepare(
      `INSERT INTO font_generation_retention(operation_id,observation_id,unreferenced_since)
      VALUES (?,?,?) ON CONFLICT(operation_id) DO UPDATE SET
      observation_id=excluded.observation_id,unreferenced_since=excluded.unreferenced_since`,
    ).run(id, token, new Date(tick.utc).toISOString());
    return { token, schema, start: tick, last: tick };
  }
}
