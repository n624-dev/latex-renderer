import { validateFontLookups } from "./font-lookup.js";
import type { DatabaseSync } from "node:sqlite";
import {
  assertFamilyFileCount,
  fontFamilyGroups,
  familyPin,
  isFamilyItem,
  maxFamilyMembers,
  type FamilyMember,
} from "./font-family.js";
import { fontIdSchema } from "@latex-renderer/contracts";
import {
  fontSourceSchema,
  type FontSource,
  type FontRegistrationEvidence,
} from "@latex-renderer/contracts/font-supply";
import { AppError, nowIso, sha256Hex } from "@latex-renderer/shared";
import {
  registrationBlobs,
  registrationRights,
  requireFontsourceContinuity,
  fontsourceContinuity,
} from "./font-evidence.js";
import { readRetirement, retirementSnapshot } from "./font-retirement.js";
import {
  assertDistinctFontFaces,
  brokenFontReferences,
} from "./font-selection.js";
import {
  verifyFontUpdate,
  type FontUpdateWorker,
} from "./font-update-readiness.js";
import {
  FontsRepository,
  fontUpdateHold,
  type FontFace,
  type FontReservation,
} from "./repositories/fonts.js";
import { withWriteTransaction } from "./write-transaction.js";

type Pin = FontSource;
type Provider = FontSource["source"];
type Failure = "interrupted" | "preparation" | "validation" | "cancelled";

interface Target {
  id: number;
  owner_user_id: string;
  provider: Provider;
  item_id: string;
  revision: number;
  removed_revision: number;
  enabled: number;
  normal_updates: number;
  security_updates: number;
  pin_json: string | null;
}
interface Operation {
  id: string;
  target_id: number;
  revision: number;
  type: "apply" | "automatic-apply";
  requested_version: string;
  started_at: string;
  directory_id: string | null;
  error: Failure | null;
  cancellation_reason: unknown;
  finished_at: string | null;
  pin_json: string;
  status: "running" | "failed" | "succeeded";
  role: "staged" | "active" | "last_good" | "retained" | null;
  registrations_sha256: string | null;
  stage_expires_at: string | null;
  stage_prepared: number;
}

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error("Invalid or stale font update");
}

function policyFlag(value: unknown) {
  check(typeof value === "boolean");
  return Number(value);
}

function encodePin(target: Target, input: unknown) {
  const pin = fontSourceSchema.parse(input);
  check(pin.source === target.provider && pin.itemId === target.item_id);
  return JSON.stringify(pin);
}

function readTarget(db: DatabaseSync, id: number) {
  const target = db
    .prepare("SELECT * FROM font_update_targets WHERE id=?")
    .get(id) as unknown as Target | undefined;
  check(target);
  check(
    target.removed_revision === 0 ||
      (isFamilyItem(target.item_id) &&
        target.removed_revision > 0 &&
        target.removed_revision <= target.revision),
  );
  fontSourceSchema.shape.itemId.parse(target.item_id);
  fontSourceSchema.shape.source.parse(target.provider);
  if (target.pin_json !== null)
    check(encodePin(target, JSON.parse(target.pin_json)) === target.pin_json);
  return target;
}

function validateOperation(target: Target, op: Operation) {
  check(/^updop_[A-Za-z0-9_-]{1,80}$/.test(op.id));
  if (/^updop_(f1|font)_/.test(op.id)) check(op.directory_id !== null);
  if (op.directory_id !== null)
    check(/^(0|[1-9]\d{0,19})\/[1-9]\d{0,19}$/.test(op.directory_id));
  if (op.cancellation_reason !== null)
    check(
      op.cancellation_reason === "storage_changed" &&
        op.directory_id !== null &&
        op.status === "failed" &&
        op.error === "cancelled",
    );
  check(new Date(op.started_at).toISOString() === op.started_at);
  if (op.finished_at !== null)
    check(new Date(op.finished_at).toISOString() === op.finished_at);
  if (op.role === "staged") {
    check(
      op.status === "running" &&
        (op.stage_prepared === 0 || op.stage_prepared === 1),
    );
    check(
      op.stage_expires_at &&
        new Date(op.stage_expires_at).toISOString() === op.stage_expires_at,
    );
  } else check(op.stage_prepared === 0 && op.stage_expires_at === null);
  check(op.target_id === target.id && op.revision <= target.revision);
  const pin = JSON.parse(op.pin_json) as Pin;
  check(
    encodePin(target, pin) === op.pin_json &&
      pin.version === op.requested_version,
  );
  if (op.status === "running") {
    check(target.enabled === 1 && target.revision === op.revision);
    check(target.pin_json === null || target.pin_json === op.pin_json);
    check(op.type === "apply" || target.normal_updates === 1);
  }
}

// Use the existing opaque operation ID to distinguish cooperating writers.
// The first checksum detects a changed review. The second binds it to this
// lock and immutable request. Neither checksum is an authorization credential.
export function fontChecksum(values: unknown[]) {
  return Buffer.from(sha256Hex(JSON.stringify(values)), "hex")
    .toString("base64url")
    .slice(0, 21);
}

export interface Admission {
  targetId: number;
  revision: number;
  type: string;
  startedAt: string;
  pin: string;
  review: string;
}

// GLOB treats underscores literally. Every outcome spends the check across
// all targets. Only the exact row being reconciled may already exist.
export function checkRefresh(
  db: DatabaseSync,
  key: string,
  self: string | null,
) {
  if (
    !/^updop_font_[a-f0-9]{32}$/.test(key) ||
    db
      .prepare(
        "SELECT 1 FROM font_update_operations WHERE id GLOB ? AND id IS NOT ? LIMIT 1",
      )
      .get(key + "*", self)
  )
    throw new Error("Unconfirmed font update");
}

export function fontOperationId(
  db: DatabaseSync,
  target: Target,
  directory: string,
  key: string,
  { review, targetId, revision, type, startedAt, pin }: Admission,
) {
  const active = db
    .prepare(
      "SELECT id FROM font_update_operations WHERE target_id=? AND role='active'",
    )
    .get(targetId);
  const binding = fontChecksum([
    directory,
    key,
    review,
    targetId,
    revision,
    type,
    startedAt,
    pin,
    target.owner_user_id,
    target.pin_json,
    target.normal_updates,
    target.security_updates,
    active?.id,
  ]);
  return key + "_" + review + binding;
}

// Verify the original request independently of any live directory. A bad
// checksum cannot tell us which input changed and never permits cancellation.
export function readFontAdmission(
  db: DatabaseSync,
  id: string,
  interrupted = false,
) {
  const row = db
    .prepare("SELECT * FROM font_update_operations WHERE id=?")
    .get(id) as unknown as Operation | undefined;
  check(row && row.directory_id !== null);
  check(
    interrupted
      ? row.status === "failed" && row.error === "interrupted"
      : row.status === "running",
  );
  const target = readTarget(db, row.target_id);
  validateOperation(target, row);
  const match = /^([\w-]+)_([\w-]{21})[\w-]{21}$/.exec(id);
  check(match?.[1] && match[2]);
  if (row.type === "automatic-apply") checkRefresh(db, match[1], id);
  else {
    check(Object.is(row.type, "apply"));
    check(/^updop_f1_[\w-]{22}$/.test(match[1]));
  }
  const op = {
    id,
    directory: row.directory_id,
    targetId: row.target_id,
    revision: row.revision,
    type: row.type,
    startedAt: row.started_at,
    pin: row.pin_json,
    review: match[2],
  };
  check(fontOperationId(db, target, op.directory, match[1], op) === id);
  return op;
}

function liveMember(
  db: DatabaseSync,
  target: Target,
  op: Operation,
  id: string,
  switching: boolean,
) {
  const row = db
    .prepare(
      "SELECT filename,faces_json,state,scope,created_at,expires_at FROM font_versions WHERE id=?",
    )
    .get(id);
  check(row);
  if (op.role === "staged") {
    check(
      row.state === "staging" &&
        row.scope === "private" &&
        row.expires_at === fontUpdateHold &&
        op.stage_expires_at,
    );
    if (switching) {
      const now = nowIso();
      check(
        op.stage_prepared === 1 &&
          typeof row.created_at === "string" &&
          row.created_at <= now &&
          now < op.stage_expires_at,
      );
    }
    check(
      !db
        .prepare(
          `SELECT 1 FROM job_fonts WHERE font_id=?
        UNION ALL SELECT 1 FROM revision_fonts WHERE font_id=? LIMIT 1`,
        )
        .get(id, id),
    );
  } else if (switching) check(row.state === "ready");
  const decisions = registrationRights(
    db,
    target.owner_user_id,
    id,
    op.role === "staged",
  );
  return {
    state: row.state,
    scope: row.scope,
    filename: row.filename,
    faces_json: row.faces_json,
    decisions,
  };
}

function binding(
  db: DatabaseSync,
  target: Target,
  op: Operation,
  ids: string[],
  switching: boolean,
  retired?: ReturnType<typeof readRetirement>,
) {
  check(
    ids.length > 0 &&
      ids.length <= maxFamilyMembers &&
      ids.every((id) => fontIdSchema.safeParse(id).success) &&
      new Set(ids).size === ids.length,
  );
  const members: FamilyMember[] = [];
  const states = new Set<string>();
  const selected: { filename: string; faces: FontFace[] }[] = [];
  let bytes = 0;
  const records = ids.map((id, index) => {
    const row = retired
      ? retired.members[index]
      : liveMember(db, target, op, id, switching);
    check(row);
    const { record } = row.decisions;
    check(
      record?.source &&
        record.ownerUserId === target.owner_user_id &&
        record.fontId === id,
    );
    const filename = String(row.filename);
    const faces = JSON.parse(String(row.faces_json)) as FontFace[];
    selected.push({ filename, faces });
    bytes += record.output.size;
    if (isFamilyItem(target.item_id)) {
      states.add(
        JSON.stringify([row.scope, "state" in row ? row.state : null]),
      );
      check(
        record.familyOperation === op.id &&
          states.size === 1 &&
          record.version === op.requested_version &&
          record.license === null,
      );
      const { original, output, unpack } = record;
      members.push({
        source: record.source,
        inspection: {
          filename,
          ...(record.originalFilename && {
            originalFilename: record.originalFilename,
          }),
          faces,
          original,
          output,
          unpack,
        } as FamilyMember["inspection"],
      });
    } else
      check(
        !record.familyOperation &&
          ids.length === 1 &&
          JSON.stringify(record.source) === op.pin_json,
      );
    return [filename, row.faces_json, record];
  });
  if (members.length)
    check(JSON.stringify(familyPin(target.item_id, members)) === op.pin_json);
  check(bytes <= 64 * 1024 ** 2);
  assertDistinctFontFaces(selected);
  return sha256Hex(JSON.stringify([op.id, op.target_id, op.pin_json, records]));
}

function savedIds(db: DatabaseSync, id: string) {
  return db
    .prepare(
      "SELECT position,font_id FROM font_update_registrations WHERE operation_id=? ORDER BY position",
    )
    .all(id)
    .map((row, index) => {
      check(row.position === index && typeof row.font_id === "string");
      return row.font_id;
    });
}

// Preserve the original successful operation and all of its pins on rollback.
// Bind the exclusion to this exact generation so a mere role edit cannot
// silently remove a good version from the recovery order.
function rolledBack(digest: string) {
  return sha256Hex("rolled-back:" + digest);
}

// A rolled-back success stores an exclusion marker. Rebuild its original
// binding from the still-attached members before sealing the history.
export function retainedBinding(db: DatabaseSync, id: string) {
  const op = db
    .prepare("SELECT * FROM font_update_operations WHERE id=?")
    .get(id) as unknown as Operation | undefined;
  check(op?.status === "succeeded" && op.role === "retained");
  const ids = savedIds(db, id);
  const original = binding(db, readTarget(db, op.target_id), op, ids, false);
  check(
    op.registrations_sha256 === original ||
      op.registrations_sha256 === rolledBack(original),
  );
  return { ids, original };
}

// A missing member can leave every remaining foreign key and every
// deduplicated storage hash intact. Check both membership and role order.
function validateGenerations(
  db: DatabaseSync,
  target: Target,
  switching?: string,
) {
  const good: Operation[] = [];
  const versions = new Map<string, Operation>();
  let hasSuccess = false;
  for (const row of db
    .prepare(
      "SELECT * FROM font_update_operations WHERE target_id=? ORDER BY revision DESC",
    )
    .iterate(target.id)) {
    const op = row as unknown as Operation;
    validateOperation(target, op);
    const later = versions.get(op.requested_version);
    if (later)
      check(
        (op.status === "failed" || op.revision <= target.removed_revision) &&
          later.pin_json === op.pin_json,
      );
    versions.set(op.requested_version, op);
    if (op.status === "succeeded") {
      if (op.revision <= target.removed_revision) check(op.role === "retained");
      else hasSuccess = true;
    }
    const ids = savedIds(db, op.id);
    const retired = readRetirement(db, op.id);
    if (retired)
      check(
        !ids.length &&
          op.status === "succeeded" &&
          op.role === "retained" &&
          op.finished_at &&
          op.finished_at >= op.started_at &&
          op.finished_at <= retired.at &&
          op.error === null,
      );
    if (op.role === null) {
      check(op.status !== "succeeded" && !ids.length);
      continue;
    }
    const digest = binding(
      db,
      target,
      op,
      retired ? retired.members.map((member) => member.id) : ids,
      switching !== undefined && (op.id === switching || op.role === "active"),
      retired,
    );
    if (retired) check(digest === retired.original);
    if (op.revision <= target.removed_revision) check(retired);
    if (
      op.role === "retained" &&
      op.registrations_sha256 === rolledBack(digest)
    ) {
      check(
        db
          .prepare(
            "SELECT 1 FROM font_update_operations WHERE target_id=? AND status='succeeded' AND revision<?",
          )
          .get(target.id, op.revision),
      );
      continue;
    }
    check(digest === op.registrations_sha256);
    if (retired) continue;
    if (op.status === "succeeded") {
      check(
        op.role ===
          (good.length === 0
            ? "active"
            : good.length === 1
              ? "last_good"
              : "retained"),
      );
      good.push(op);
    }
  }
  check(!hasSuccess || good.length > 0);
  return good;
}

export function runningFontUpdate(db: DatabaseSync) {
  const rows = db
    .prepare(
      "SELECT id,directory_id FROM font_update_operations WHERE status='running' LIMIT 2",
    )
    .all();
  check(rows.length <= 1);
  return rows[0];
}

export function validateFontUpdates(db: DatabaseSync) {
  validateFontLookups(db);
  for (const table of [
    "font_update_targets",
    "font_update_operations",
    "font_update_registrations",
    "font_registration_evidence",
    "font_generation_retirements",
    "font_retired_registrations",
    "font_local_members",
    "font_collection_names",
  ])
    check(!db.prepare(`PRAGMA foreign_key_check(${table})`).get());
  check(
    !db
      .prepare(
        `SELECT 1 FROM font_collection_names c JOIN font_versions f ON c.font_id=f.id
    WHERE f.origin NOT IN ('manual','offline-pack') OR f.filename<>substr(c.original_filename,1,length(c.original_filename)-4)||'.ttc'
    OR lower(substr(c.original_filename,-4))<>'.otc' LIMIT 1`,
      )
      .get(),
  );
  for (const row of db
    .prepare(
      `SELECT min(m.font_id) AS member FROM font_local_members m
    JOIN font_versions f ON f.id=m.font_id WHERE f.state<>'deleting' GROUP BY m.ids_json`,
    )
    .iterate())
    localFamily(db, String(row.member));
  for (const { id } of db
    .prepare("SELECT id FROM font_update_targets")
    .iterate())
    validateGenerations(db, readTarget(db, Number(id)));
  check(
    !db
      .prepare(
        `SELECT 1 FROM font_registration_evidence e JOIN font_versions f ON f.id=e.font_id
    LEFT JOIN font_update_registrations r ON r.font_id=e.font_id
    WHERE f.state<>'deleting' AND json_extract(e.record_json,'$.familyOperation') IS NOT NULL
    AND json_extract(e.record_json,'$.familyOperation') IS NOT r.operation_id LIMIT 1`,
      )
      .get(),
  );
  // A lost set of links and staging markers must not look like a request
  // that never reserved anything. Only update staging uses this hold.
  check(
    !db
      .prepare(
        `SELECT 1 FROM font_versions f WHERE f.state='staging' AND f.expires_at=?
       AND NOT EXISTS (SELECT 1 FROM font_update_staging s WHERE s.font_id=f.id) LIMIT 1`,
      )
      .get(fontUpdateHold),
  );
  // Backups also check managed requests against their original directory.
  // Closed requests can legitimately predate a change in target or active ID.
  const row = runningFontUpdate(db);
  const pending = row?.id;
  const admission =
    row && row.directory_id !== null
      ? readFontAdmission(db, String(pending))
      : undefined;
  return { pending, admission };
}

function requireOne(changes: number | bigint) {
  if (changes !== 1) throw new Error("Incomplete font retirement");
}

// Both explicit deletion and retirement preserve the ordered history.
// Physical removal remains fenced by the backup-aware collector.
export function sealFontMembers(db: DatabaseSync, id: string, at: string) {
  const { ids, original } = retainedBinding(db, id);
  const copy = db.prepare(
    `INSERT INTO font_retired_registrations
     SELECT ?,?,d.* FROM font_retention_declarations d WHERE d.font_id=?`,
  );
  for (const [position, font] of ids.entries())
    requireOne(copy.run(id, position, font).changes);
  const { digest } = retirementSnapshot(db, id, at, original);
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
        `INSERT INTO font_generation_retirements(operation_id,retired_at,original_sha256,snapshot_sha256)
     VALUES (?,?,?,?)`,
      )
      .run(id, at, original, digest).changes,
  );
  return ids;
}

function localFamily(db: DatabaseSync, fontId: string) {
  const selection = db
    .prepare("SELECT ids_json FROM font_local_members WHERE font_id=?")
    .get(fontId);
  if (!selection) return;
  const ids = fontIdSchema
    .array()
    .max(maxFamilyMembers)
    .parse(JSON.parse(String(selection.ids_json)));
  const rows = db
    .prepare(
      `SELECT f.id,f.filename,f.faces_json,f.owner_user_id,f.scope,f.state,f.origin,m.position
    FROM font_local_members m JOIN font_versions f ON f.id=m.font_id
    WHERE m.ids_json=? AND f.origin IN ('manual','offline-pack') ORDER BY m.position`,
    )
    .all(JSON.stringify(ids));
  const first = rows[0];
  check(
    first &&
      ids.includes(fontId) &&
      ids.length >= 2 &&
      rows.length === ids.length &&
      (first.state === "ready" || first.state === "disabled"),
  );
  const files = rows.map((row, i) => {
    check(
      row.position === i &&
        row.id === ids[i] &&
        row.owner_user_id === first.owner_user_id &&
        row.origin === first.origin &&
        row.scope === first.scope &&
        row.state === first.state,
    );
    return {
      filename: String(row.filename),
      faces: JSON.parse(String(row.faces_json)) as FontFace[],
    };
  });
  check(fontFamilyGroups(files).length === 1);
  assertDistinctFontFaces(files);
  return { ids, op: null, target: null };
}

// A published ID selects the exact generation that issued it, including on a
// retry. Never follow the target's current pointer for a saved selection.
export function familyGeneration(db: DatabaseSync, fontId: string) {
  const link = db
    .prepare(
      `SELECT json_extract(e.record_json,'$.familyOperation') AS expected,
    f.origin,r.operation_id AS actual,t.item_id FROM font_versions f LEFT JOIN font_registration_evidence e ON e.font_id=f.id
    LEFT JOIN font_update_registrations r ON r.font_id=f.id
    LEFT JOIN font_update_operations o ON o.id=r.operation_id
    LEFT JOIN font_update_targets t ON t.id=o.target_id WHERE f.id=?`,
    )
    .get(fontId);
  if (!link?.expected && !isFamilyItem(String(link?.item_id)))
    return link?.origin === "offline-pack" || link?.origin === "manual"
      ? localFamily(db, fontId)
      : undefined;
  check(typeof link?.expected === "string" && link.actual === link.expected);
  const op = db
    .prepare("SELECT * FROM font_update_operations WHERE id=?")
    .get(link.expected) as unknown as Operation | undefined;
  check(op?.status === "succeeded");
  const target = readTarget(db, op.target_id);
  validateOperation(target, op);
  const ids = savedIds(db, op.id);
  const digest = binding(db, target, op, ids, false);
  check(
    ids.includes(fontId) &&
      (op.registrations_sha256 === digest ||
        (op.role === "retained" &&
          op.registrations_sha256 === rolledBack(digest))),
  );
  return { op, target, ids };
}

// Internal persistence only. The caller supplies the font operation ID.
// No scheduler, trust roots or production Worker adapter are installed.
export class FontUpdates {
  constructor(private readonly db: DatabaseSync) {}

  familyInUse(targetId: number) {
    return !!this.db
      .prepare(
        `SELECT 1 FROM font_update_operations o LEFT JOIN font_update_registrations r ON r.operation_id=o.id
        WHERE o.target_id=? AND (o.status='running' OR EXISTS (SELECT 1 FROM job_fonts WHERE font_id=r.font_id)
          OR EXISTS (SELECT 1 FROM revision_fonts WHERE font_id=r.font_id)) LIMIT 1`,
      )
      .get(targetId);
  }

  removeFamily(fontId: string, actor: { id: string; role: string }) {
    check(this.db.isTransaction);
    const generation = familyGeneration(this.db, fontId);
    const target = generation?.target;
    check(generation && target && generation.op.role === "active");
    const scope = this.db
      .prepare("SELECT scope FROM font_versions WHERE id=?")
      .get(fontId)?.scope;
    check(
      scope === "private"
        ? target.owner_user_id === actor.id
        : scope === "shared" &&
            (actor.role === "admin" || actor.role === "owner"),
    );
    validateGenerations(this.db, target);
    const operations = this.db
      .prepare(
        `SELECT id FROM font_update_operations o
      WHERE target_id=? AND status='succeeded' AND NOT EXISTS (
        SELECT 1 FROM font_generation_retirements WHERE operation_id=o.id)`,
      )
      .all(target.id);
    if (
      target.pin_json ||
      brokenFontReferences(this.db).length ||
      this.familyInUse(target.id)
    )
      throw new AppError(
        "FONT_IN_USE",
        "A saved selection or update uses this font",
        409,
      );
    this.db
      .prepare(
        "UPDATE font_update_operations SET role='retained' WHERE target_id=? AND role IN ('active','last_good')",
      )
      .run(target.id);
    const at = nowIso();
    for (const op of operations) sealFontMembers(this.db, String(op.id), at);
    check(
      this.db
        .prepare(
          `UPDATE font_update_targets SET enabled=0,normal_updates=0,security_updates=0,
        removed_revision=revision, revision=revision+1 WHERE id=? AND revision=?`,
        )
        .run(target.id, target.revision).changes === 1,
    );
    validateGenerations(this.db, this.target(target.id));
  }

  repairBinding(id: string) {
    const op = this.db
      .prepare(
        `SELECT o.* FROM font_update_registrations r
       LEFT JOIN font_update_operations o ON o.id=r.operation_id
       WHERE r.font_id=?`,
      )
      .get(id) as unknown as Operation | undefined;
    if (!op) return null;
    check(op.role === "active" && op.status === "succeeded");
    const target = this.target(op.target_id);
    validateOperation(target, op);
    check(
      target.enabled === 1 &&
        (!target.pin_json || target.pin_json === op.pin_json),
    );
    check(
      binding(this.db, target, op, savedIds(this.db, op.id), true) ===
        op.registrations_sha256,
    );
    return { target, op };
  }

  create(owner: string, provider: Provider, itemId: string) {
    fontSourceSchema.shape.itemId.parse(itemId);
    const result = this.db
      .prepare(
        "INSERT INTO font_update_targets(owner_user_id,provider,item_id) VALUES (?,?,?)",
      )
      .run(owner, provider, itemId);
    return Number(result.lastInsertRowid);
  }

  target(id: number) {
    return readTarget(this.db, id);
  }

  configure(
    id: number,
    revision: number,
    policy: {
      enabled: boolean;
      normal: boolean;
      security: boolean;
      pin: Pin | null | "preserve";
    },
  ) {
    return withWriteTransaction(this.db, () => {
      const target = this.target(id);
      // Updating pin_json even to itself fires the retention trigger.
      const pin =
        policy.pin === "preserve"
          ? []
          : [policy.pin === null ? null : encodePin(target, policy.pin)];
      check(
        this.db
          .prepare(
            `UPDATE font_update_targets SET enabled=?,normal_updates=?,security_updates=?,${pin.length ? "pin_json=?," : ""}revision=revision+1
        WHERE id=? AND revision=? AND NOT EXISTS (SELECT 1 FROM font_update_operations WHERE target_id=? AND status='running')`,
          )
          .run(
            policyFlag(policy.enabled),
            policyFlag(policy.normal),
            policyFlag(policy.security),
            ...pin,
            id,
            revision,
            id,
          ).changes,
      );
      return this.target(id);
    });
  }

  start(
    id: number,
    revision: number,
    request: {
      id: string;
      type: Operation["type"];
      priority: "normal" | "security";
      pin: Pin;
      directoryId?: string;
    },
    at = nowIso(),
  ) {
    return withWriteTransaction(this.db, () => {
      const target = this.target(id);
      check(target.revision === revision && target.enabled === 1);
      if (target.provider === "fontsource")
        requireFontsourceContinuity(this.db);
      else {
        // Managed claims still require the restart lock even during a pause.
        // Retire an unbound claim only if this replacement commits.
        const pending = this.db
          .prepare(
            `SELECT o.id,o.started_at FROM font_update_operations o
          JOIN font_update_targets t ON t.id=o.target_id
          WHERE o.status='running' AND o.directory_id IS NULL AND t.provider='fontsource'`,
          )
          .get();
        if (pending && fontsourceContinuity(this.db).paused)
          this.fail(
            String(pending.id),
            "interrupted",
            String(pending.started_at) > at ? String(pending.started_at) : at,
          );
      }
      check(request.priority === "normal");
      const pin = encodePin(target, request.pin);
      check(!target.pin_json || target.pin_json === pin);
      if (request.type === "automatic-apply") {
        check(target.normal_updates === 1);
        const last = this.db
          .prepare(
            "SELECT max(started_at) AS at FROM font_update_operations WHERE target_id=? AND type='automatic-apply'",
          )
          .get(id);
        if (typeof last?.at === "string")
          check(Date.parse(at) - Date.parse(last.at) >= 7 * 86400000);
      }
      // A retry may use a new operation ID, never new content for an existing version.
      check(
        !this.db
          .prepare(
            `SELECT 1 FROM font_update_operations WHERE target_id=? AND requested_version=?
        AND (pin_json<>? OR (status='succeeded' AND revision>?))`,
          )
          .get(id, request.pin.version, pin, target.removed_revision),
      );
      this.db
        .prepare(
          "UPDATE font_update_targets SET revision=revision+1 WHERE id=?",
        )
        .run(id);
      this.db
        .prepare(
          `INSERT INTO font_update_operations(id,target_id,revision,type,requested_version,pin_json,started_at,directory_id)
        VALUES(?,?,?,?,?,?,?,?)`,
        )
        .run(
          request.id,
          id,
          revision + 1,
          request.type,
          request.pin.version,
          pin,
          at,
          request.directoryId ?? null,
        );
      this.running(request.id);
    });
  }

  permitsFontsourceUpdate(id: string, owner: string, pin: FontSource) {
    const { target, op } = this.running(id);
    return (
      target.provider === "fontsource" &&
      target.owner_user_id === owner &&
      target.normal_updates === 1 &&
      op.pin_json === encodePin(target, pin)
    );
  }

  private running(id: string, retiring = false) {
    const op = this.db
      .prepare(
        "SELECT * FROM font_update_operations WHERE id=? AND status='running'",
      )
      .get(id) as unknown as Operation | undefined;
    check(op);
    const target = this.target(op.target_id);
    validateOperation(target, op);
    if (!retiring && target.provider === "fontsource")
      requireFontsourceContinuity(this.db);
    return { target, op };
  }

  // Reserve new rows and bind their exact evidence before the first write
  // to storage. Never adopt a previously selectable ID, even for equal bytes.
  stage(
    id: string,
    candidates: readonly {
      row: FontReservation;
      record: FontRegistrationEvidence;
    }[],
  ) {
    return withWriteTransaction(this.db, () => {
      const { target, op } = this.running(id);
      assertFamilyFileCount(candidates.length);
      check(
        op.role === null &&
          candidates.length > 0 &&
          (isFamilyItem(target.item_id) || candidates.length === 1),
      );
      const fonts = new FontsRepository(this.db);
      const insert = this.db.prepare(
        "INSERT INTO font_update_registrations(operation_id,position,font_id) VALUES(?,?,?)",
      );
      const ids = candidates.map(({ row, record }, index) => {
        fonts.reserve(
          row,
          isFamilyItem(target.item_id)
            ? { ...record, familyOperation: id }
            : record,
        );
        insert.run(id, index, row.id);
        return row.id;
      });
      const deadline = this.db
        .prepare(
          `SELECT min(expires_at) AS expiry FROM font_versions
        WHERE id IN (SELECT font_id FROM font_update_registrations WHERE operation_id=?)`,
        )
        .get(id)?.expiry;
      check(typeof deadline === "string" && deadline > nowIso());
      check(
        this.db
          .prepare(
            `UPDATE font_versions SET expires_at=? WHERE state='staging'
        AND id IN (SELECT font_id FROM font_update_registrations WHERE operation_id=?)`,
          )
          .run(fontUpdateHold, id).changes === ids.length,
      );
      const digest = binding(
        this.db,
        target,
        { ...op, role: "staged", stage_expires_at: deadline },
        ids,
        false,
      );
      this.db
        .prepare(
          "UPDATE font_update_operations SET role='staged',registrations_sha256=?,stage_expires_at=? WHERE id=?",
        )
        .run(digest, deadline, id);
      return ids.flatMap((font) =>
        [...registrationBlobs(this.db, font)].map((blob) => ({
          id: font,
          ...blob,
        })),
      );
    });
  }

  // The store calls this only after writing and verifying every distinct blob.
  finishStage(id: string, ids: string[]) {
    withWriteTransaction(this.db, () => {
      const { target, op } = this.running(id);
      check(
        op.role === "staged" &&
          op.stage_prepared === 0 &&
          JSON.stringify(savedIds(this.db, id)) === JSON.stringify(ids),
      );
      const fonts = new FontsRepository(this.db);
      for (const font of ids) fonts.requireStaging(font);
      check(
        binding(this.db, target, op, ids, false) === op.registrations_sha256,
      );
      check(
        this.db
          .prepare(
            "UPDATE font_update_operations SET stage_prepared=1 WHERE id=? AND stage_expires_at>?",
          )
          .run(id, nowIso()).changes === 1,
      );
    });
  }

  fail(
    id: string,
    reason: Failure,
    at = nowIso(),
    cancellationReason: "storage_changed" | null = null,
  ) {
    withWriteTransaction(this.db, () => {
      const { target, op } = this.running(id, true);
      check(new Date(at).toISOString() === at);
      const ids = savedIds(this.db, id);
      if (op.role === "staged")
        check(
          binding(this.db, target, op, ids, false) === op.registrations_sha256,
        );
      else check(!ids.length);
      this.db
        .prepare("DELETE FROM font_update_registrations WHERE operation_id=?")
        .run(id);
      // Unbind and retire in the same commit. Only backup-aware GC unlinks.
      for (const font of ids)
        check(
          this.db
            .prepare(
              "UPDATE font_versions SET state='deleting',expires_at=NULL WHERE id=? AND state='staging'",
            )
            .run(font).changes,
        );
      check(
        this.db
          .prepare(
            `UPDATE font_update_operations SET status='failed',role=NULL,registrations_sha256=NULL,
        stage_expires_at=NULL,stage_prepared=0,error=?,finished_at=?,cancellation_reason=? WHERE id=? AND status='running'`,
          )
          .run(reason, at, cancellationReason, id).changes === 1,
      );
    });
  }

  // Both promotion and rollback require a new challenge, even after restart.
  async switchSelection(
    root: string,
    request: {
      id: string;
      revision: number;
      expectedActive: string | null;
      action: "activate" | "rollback";
    },
    worker: FontUpdateWorker,
    onSwitch?: (ids: readonly string[]) => void,
    caller?: AbortSignal,
    published?: () => void,
    beforePublish?: () => Promise<void>,
  ) {
    const { id, revision, expectedActive, action } = request;
    check(["activate", "rollback"].includes(action));
    const requireIndependentWrite = () => check(!this.db.isTransaction);
    requireIndependentWrite();
    const snapshot = () => {
      const op = this.db
        .prepare("SELECT * FROM font_update_operations WHERE id=?")
        .get(id) as unknown as Operation | undefined;
      check(op && op.role === (action === "activate" ? "staged" : "last_good"));
      const target = this.target(op.target_id);
      const generation =
        action === "activate" && target.provider === "fontsource"
          ? requireFontsourceContinuity(this.db)
          : null;
      check(
        target.enabled &&
          target.revision === revision &&
          (!target.pin_json || target.pin_json === op.pin_json),
      );
      const owner = this.db
        .prepare(
          "SELECT security_version,role FROM users WHERE id=? AND status='active'",
        )
        .get(target.owner_user_id);
      check(owner);
      if (action === "rollback")
        check(
          !this.db
            .prepare(
              "SELECT 1 FROM font_update_operations WHERE status='running'",
            )
            .get(),
        );
      const [active, , previous] = validateGenerations(this.db, target, id);
      check((active?.id ?? null) === expectedActive);
      const ids = savedIds(this.db, id);
      const scope = (operation: string) =>
        this.db
          .prepare(
            `SELECT scope FROM font_versions f
        JOIN font_update_registrations r ON r.font_id=f.id WHERE r.operation_id=? AND r.position=0`,
          )
          .get(operation)?.scope;
      const shared =
        isFamilyItem(target.item_id) && active && scope(active.id) === "shared";
      if (shared) check(owner.role === "owner" || owner.role === "admin");
      if (isFamilyItem(target.item_id) && action === "rollback")
        check((scope(id) === "shared") === Boolean(shared));
      return {
        target,
        op,
        shared,
        generation,
        active,
        previous,
        owner,
        ids,
      };
    };
    const before = withWriteTransaction(this.db, snapshot);
    const checkWorker = await verifyFontUpdate(
      this.db,
      root,
      id,
      revision,
      before.ids,
      worker,
      action,
      caller,
    );
    if (beforePublish) {
      await beforePublish();
      await worker.recheckHandoff?.();
    }
    requireIndependentWrite();
    withWriteTransaction(this.db, () => {
      onSwitch?.([...before.ids]);
      const current = snapshot();
      check(JSON.stringify(before) === JSON.stringify(current));
      const { target, active, previous } = current;
      checkWorker();
      if (action === "rollback") {
        check(active?.registrations_sha256);
        this.db
          .prepare(
            "UPDATE font_update_operations SET role='retained',registrations_sha256=? WHERE id=?",
          )
          .run(rolledBack(active.registrations_sha256), active.id);
        this.db
          .prepare("UPDATE font_update_operations SET role='active' WHERE id=?")
          .run(id);
        if (previous)
          this.db
            .prepare(
              "UPDATE font_update_operations SET role='last_good' WHERE id=?",
            )
            .run(previous.id);
        this.db
          .prepare(
            "UPDATE font_update_targets SET revision=revision+1 WHERE id=?",
          )
          .run(target.id);
      } else {
        const move = this.db.prepare(
          "UPDATE font_update_operations SET role=? WHERE target_id=? AND role=?",
        );
        move.run("retained", target.id, "last_good");
        move.run("last_good", target.id, "active");
        const now = nowIso();
        check(
          this.db
            .prepare(
              `UPDATE font_update_operations SET status='succeeded',role='active',finished_at=?,
              stage_prepared=0,stage_expires_at=NULL WHERE id=? AND status='running'
              AND role='staged' AND stage_prepared=1 AND stage_expires_at>?`,
            )
            .run(now, id, now).changes === 1,
        );
        check(
          this.db
            .prepare(
              `UPDATE font_versions SET state='ready',expires_at=NULL
          WHERE state='staging' AND expires_at=? AND scope='private'
            AND id IN (SELECT font_id FROM font_update_registrations WHERE operation_id=?)`,
            )
            .run(fontUpdateHold, id).changes === current.ids.length,
        );
        if (current.shared)
          check(
            this.db
              .prepare(
                `UPDATE font_versions SET scope='shared' WHERE state='ready'
          AND id IN (SELECT font_id FROM font_update_registrations WHERE operation_id=?)`,
              )
              .run(id).changes === current.ids.length,
          );
        published?.();
      }
    });
  }

  history(targetId: number) {
    return this.db
      .prepare(
        `SELECT id,type,status,requested_version AS requestedVersion,started_at AS startedAt,
      finished_at AS finishedAt,error,cancellation_reason AS cancellationReason,role,
      EXISTS (SELECT 1 FROM font_generation_retirements h WHERE h.operation_id=o.id) AS retired
      FROM font_update_operations o WHERE target_id=? ORDER BY revision DESC LIMIT 50`,
      )
      .all(targetId)
      .map((row) => ({
        id: row.id,
        type: row.type,
        status: row.status,
        requestedVersion: row.requestedVersion,
        startedAt: row.startedAt,
        finishedAt: row.finishedAt,
        error: row.error,
        cancellationReason: row.cancellationReason,
        role: row.role,
        retired: row.retired === 1,
        interrupted: row.error === "interrupted",
      }));
  }
}
