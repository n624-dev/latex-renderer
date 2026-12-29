import type { DatabaseSync } from "node:sqlite";
import { fontIdsSchema } from "@latex-renderer/contracts";
import {
  fontSourceSchema,
  officialFontPackManifestSchema,
  officialFontPackRefSchema,
  type FontSource,
  type FontRegistrationEvidence,
  type OfficialFontPackManifest,
  type OfficialFontPackRef,
} from "@latex-renderer/contracts/font-supply";
import { nowIso, sha256Hex } from "@latex-renderer/shared";
import { registrationBlobs, registrationRights } from "./font-evidence.js";
import { assertDistinctFontFaces } from "./font-selection.js";
import {
  verifyFontUpdate,
  type FontUpdateWorker,
} from "./font-update-readiness.js";
import {
  FontsRepository,
  type FontFace,
  type FontReservation,
} from "./repositories/fonts.js";
import { withWriteTransaction } from "./write-transaction.js";

type Pin = FontSource | OfficialFontPackRef;
type Provider = FontSource["source"] | "official-pack";
type Failure = "interrupted" | "preparation" | "validation" | "cancelled";
type PackFile = OfficialFontPackManifest["files"][number];

interface Target {
  id: number;
  owner_user_id: string;
  provider: Provider;
  item_id: string;
  revision: number;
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
  started_at: string;
  finished_at: string | null;
  pin_json: string;
  pack_files_sha256: string | null;
  status: "running" | "failed" | "succeeded";
  role: "staged" | "active" | "last_good" | "retained" | null;
  registrations_sha256: string | null;
}

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error("Invalid or stale font update");
}

function policyFlag(value: unknown) {
  check(typeof value === "boolean");
  return Number(value);
}

function encodePin(target: Target, input: unknown) {
  if (target.provider === "official-pack") {
    const pin = officialFontPackRefSchema.parse(input);
    check(pin.id === target.item_id);
    return JSON.stringify(pin);
  }
  const pin = fontSourceSchema.parse(input);
  check(pin.source === target.provider && pin.itemId === target.item_id);
  return JSON.stringify(pin);
}

function readTarget(db: DatabaseSync, id: number) {
  const target = db
    .prepare("SELECT * FROM font_update_targets WHERE id=?")
    .get(id) as unknown as Target | undefined;
  check(target);
  fontSourceSchema.shape.itemId.parse(target.item_id);
  if (target.provider !== "official-pack")
    fontSourceSchema.shape.source.parse(target.provider);
  if (target.pin_json !== null)
    check(encodePin(target, JSON.parse(target.pin_json)) === target.pin_json);
  return target;
}

function validateOperation(target: Target, op: Operation) {
  check(/^updop_[A-Za-z0-9_-]{1,80}$/.test(op.id));
  check(new Date(op.started_at).toISOString() === op.started_at);
  if (op.finished_at !== null)
    check(new Date(op.finished_at).toISOString() === op.finished_at);
  check(op.target_id === target.id && op.revision <= target.revision);
  check(encodePin(target, JSON.parse(op.pin_json)) === op.pin_json);
  check(
    target.provider === "official-pack"
      ? op.pack_files_sha256 !== null &&
          /^[a-f0-9]{64}$/.test(op.pack_files_sha256)
      : op.pack_files_sha256 === null,
  );
  if (op.status === "running") {
    check(target.enabled === 1 && target.revision === op.revision);
    check(target.pin_json === null || target.pin_json === op.pin_json);
    check(op.type === "apply" || target.normal_updates === 1);
  }
}

// The ordered B14 file plan binds registrations to the candidate. Its
// digest cannot authenticate the manifest, release or dependency graph.
function packDigest(files: readonly PackFile[]) {
  return sha256Hex(
    JSON.stringify(officialFontPackManifestSchema.shape.files.parse(files)),
  );
}

function binding(
  db: DatabaseSync,
  target: Target,
  op: Operation,
  ids: string[],
  requireReady: boolean,
) {
  check(fontIdsSchema.parse(ids).length > 0);
  const files: PackFile[] = [];
  const selected: { filename: string; faces: FontFace[] }[] = [];
  let bytes = 0;
  let staging: boolean | undefined;
  const records = ids.map((id) => {
    const row = db
      .prepare(
        "SELECT filename,faces_json,state,scope FROM font_versions WHERE id=?",
      )
      .get(id);
    check(row && (!requireReady || row.state === "ready"));
    if (op.role === "staged") {
      // A reservation may be interrupted before the store finishes the set.
      staging ??= row.state === "staging";
      check(staging === (row.state === "staging") && row.scope === "private");
      check(
        !db
          .prepare(
            `SELECT 1 FROM job_fonts WHERE font_id=?
        UNION ALL SELECT 1 FROM revision_fonts WHERE font_id=? LIMIT 1`,
          )
          .get(id, id),
      );
    }
    const { record, rights, share, officialPack } = registrationRights(
      db,
      target.owner_user_id,
      id,
      op.role === "staged",
    );
    check(record?.source && rights.server === "allow");
    check(
      row.scope === "shared"
        ? share === "allow"
        : rights.privateUse === "allow",
    );
    const filename = String(row.filename);
    const faces = JSON.parse(String(row.faces_json)) as FontFace[];
    selected.push({ filename, faces });
    bytes += record.output.size;
    if (target.provider === "official-pack") {
      check(officialPack === "allow" && !record.unpack);
      files.push({
        filename,
        version: record.version,
        original: record.original,
        source: record.source,
        license: record.license,
        faces: faces.map(
          ({ index, family, style, postScriptName, weight }) => ({
            index,
            family,
            style,
            postScriptName,
            weight,
          }),
        ),
      });
    } else
      check(ids.length === 1 && JSON.stringify(record.source) === op.pin_json);
    return record;
  });
  check(bytes <= 64 * 1024 ** 2);
  assertDistinctFontFaces(selected);
  if (files.length) check(packDigest(files) === op.pack_files_sha256);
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

// A missing member can leave every remaining foreign key and every
// deduplicated storage hash intact. Check both membership and role order.
function validateGenerations(
  db: DatabaseSync,
  target: Target,
  switching?: string,
) {
  const good: Operation[] = [];
  for (const row of db
    .prepare(
      "SELECT * FROM font_update_operations WHERE target_id=? ORDER BY revision DESC",
    )
    .iterate(target.id)) {
    const op = row as unknown as Operation;
    validateOperation(target, op);
    const ids = savedIds(db, op.id);
    if (op.role === null) {
      check(!ids.length);
      continue;
    }
    const digest = binding(
      db,
      target,
      op,
      ids,
      switching !== undefined && (op.id === switching || op.role === "active"),
    );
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
  return good;
}

export function validateFontUpdates(db: DatabaseSync) {
  for (const table of [
    "font_update_targets",
    "font_update_operations",
    "font_update_registrations",
  ])
    check(!db.prepare(`PRAGMA foreign_key_check(${table})`).get());
  for (const { id } of db
    .prepare("SELECT id FROM font_update_targets")
    .iterate())
    validateGenerations(db, readTarget(db, Number(id)));
}

// Internal persistence only. The Manager supplies IDs and scheduled ticks.
// No scheduler, trust roots or production Worker adapter are installed.
export class FontUpdates {
  constructor(private readonly db: DatabaseSync) {}

  // Only an active provider registration can be repaired from B6. A pack
  // would also need its independently authenticated release and membership.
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
      target.enabled &&
        target.provider !== "official-pack" &&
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
      pin: Pin | null;
    },
  ) {
    return withWriteTransaction(this.db, () => {
      const target = this.target(id);
      const pin = policy.pin === null ? null : encodePin(target, policy.pin);
      check(
        this.db
          .prepare(
            `UPDATE font_update_targets SET enabled=?,normal_updates=?,security_updates=?,pin_json=?,revision=revision+1
        WHERE id=? AND revision=? AND NOT EXISTS (SELECT 1 FROM font_update_operations WHERE target_id=? AND status='running')`,
          )
          .run(
            policyFlag(policy.enabled),
            policyFlag(policy.normal),
            policyFlag(policy.security),
            pin,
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
      files?: readonly PackFile[];
    },
    at = nowIso(),
  ) {
    return withWriteTransaction(this.db, () => {
      const target = this.target(id);
      check(target.revision === revision && target.enabled === 1);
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
      const pack =
        request.files === undefined ? null : packDigest(request.files);
      // A retry may use a new Manager ID, never new content for an existing version.
      check(
        !this.db
          .prepare(
            `SELECT 1 FROM font_update_operations WHERE target_id=? AND requested_version=?
        AND (pin_json<>? OR pack_files_sha256 IS NOT ? OR status='succeeded')`,
          )
          .get(id, request.pin.version, pin, pack),
      );
      this.db
        .prepare(
          "UPDATE font_update_targets SET revision=revision+1 WHERE id=?",
        )
        .run(id);
      this.db
        .prepare(
          `INSERT INTO font_update_operations(id,target_id,revision,type,requested_version,pin_json,pack_files_sha256,started_at)
        VALUES(?,?,?,?,?,?,?,?)`,
        )
        .run(
          request.id,
          id,
          revision + 1,
          request.type,
          request.pin.version,
          pin,
          pack,
          at,
        );
      this.running(request.id);
    });
  }

  private running(id: string) {
    const op = this.db
      .prepare(
        "SELECT * FROM font_update_operations WHERE id=? AND status='running'",
      )
      .get(id) as unknown as Operation | undefined;
    check(op);
    const target = this.target(op.target_id);
    validateOperation(target, op);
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
      check(
        op.role === null && candidates.length > 0 && candidates.length <= 16,
      );
      const fonts = new FontsRepository(this.db);
      const insert = this.db.prepare(
        "INSERT INTO font_update_registrations(operation_id,position,font_id) VALUES(?,?,?)",
      );
      const ids = candidates.map(({ row, record }, index) => {
        fonts.reserve(row, record);
        insert.run(id, index, row.id);
        return row.id;
      });
      const digest = binding(
        this.db,
        target,
        { ...op, role: "staged" },
        ids,
        false,
      );
      this.db
        .prepare(
          "UPDATE font_update_operations SET role='staged',registrations_sha256=? WHERE id=?",
        )
        .run(digest, id);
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
          JSON.stringify(savedIds(this.db, id)) === JSON.stringify(ids),
      );
      const fonts = new FontsRepository(this.db);
      for (const font of ids) {
        fonts.requireStaging(font);
        fonts.finish(font, "ready");
      }
      check(
        binding(this.db, target, op, ids, true) === op.registrations_sha256,
      );
    });
  }

  fail(id: string, reason: Failure, at = nowIso()) {
    withWriteTransaction(this.db, () => {
      const { target, op } = this.running(id);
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
              "UPDATE font_versions SET state='deleting',expires_at=NULL WHERE id=? AND state IN ('staging','ready')",
            )
            .run(font).changes,
        );
      this.db
        .prepare(
          `UPDATE font_update_operations SET status='failed',role=NULL,registrations_sha256=NULL,
        error=?,finished_at=? WHERE id=?`,
        )
        .run(reason, at, id);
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
      check(
        target.enabled &&
          target.revision === revision &&
          (!target.pin_json || target.pin_json === op.pin_json),
      );
      const owner = this.db
        .prepare(
          "SELECT security_version FROM users WHERE id=? AND status='active'",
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
      return {
        target,
        op,
        active,
        previous,
        owner,
        ids: savedIds(this.db, id),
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
    );
    requireIndependentWrite();
    withWriteTransaction(this.db, () => {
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
        this.db
          .prepare(
            "UPDATE font_update_operations SET status='succeeded',role='active',finished_at=? WHERE id=?",
          )
          .run(nowIso(), id);
      }
    });
  }

  history(targetId: number) {
    return this.db
      .prepare(
        `SELECT id,type,status,requested_version AS requestedVersion,started_at AS startedAt,
      finished_at AS finishedAt,error,role FROM font_update_operations WHERE target_id=? ORDER BY revision DESC LIMIT 50`,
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
        role: row.role,
        interrupted: row.error === "interrupted",
      }));
  }
}
