import {
  fontStagingLifetimeMs,
  pendingPreparationBytesSql,
} from "../font-preparation-claims.js";
import type { DatabaseSync } from "node:sqlite";
import { fontEngines } from "@latex-renderer/contracts";
import type { FontRegistrationEvidence } from "@latex-renderer/contracts/font-supply";
import { AppError, nowIso } from "@latex-renderer/shared";
import { prepareFontEvidence, registrationRights } from "../font-evidence.js";
import {
  assertRevisionFontSelection,
  selectableFont,
} from "../font-selection.js";
import { withWriteTransaction } from "../write-transaction.js";
import { familyGeneration, FontUpdates } from "../font-updates.js";
import { familyDetails } from "../font-family.js";
import type { UserRow } from "./users.js";
export interface FontFace {
  index: number;
  family: string;
  style: string;
  postScriptName: string;
  // Embedded metadata, independent of the registration declaration.
  // Empty preserves the legacy string field when ID 5 is unavailable.
  version: string;
  licenseName?: string;
  licenseText?: string;
  weight: number;
  // Older registrations predate these fields.
  legacyFamily?: string;
  width?: number;
  slant?: "upright" | "italic" | "oblique";
  variable?: boolean;
  axes?: { tag: string; min: number; default: number; max: number }[];
  colorTables?: string[];
  math?: boolean;
  verticalMetrics?: boolean;
  fsType: number;
  outlines: "truetype" | "cff";
}

export interface FontDeclaration {
  filename: string;
  version: string;
  licenseName: string;
  licenseText: string;
}
export interface FontReservation extends FontDeclaration {
  id: string;
  userId: string;
  faces: string;
  sha256: string;
  size: number;
  origin?: string;
  charge: number;
}
export interface FontVersion extends FontDeclaration {
  id: string;
  origin: string;
  scope: "private" | "shared";
  state: "ready" | "disabled";
  sha256: string;
  size: number;
  createdAt: string;
  faces: FontFace[];
}

// Keep the legacy upload collector away from operation-owned rows. The
// original, shorter deadline is enforced via font_update_staging.
export const fontUpdateHold = "9999-12-31T23:59:59.999Z";
const fields = `id,origin,version,filename,scope,state,sha256,size,created_at AS createdAt,
  license_name AS licenseName,license_text AS licenseText,faces_json`;
// Any administrator can manage a shared font, so it stays manageable when its uploader leaves.
const accessible = `(owner_user_id=? OR (scope='shared' AND (state='ready'
  OR EXISTS (SELECT 1 FROM users WHERE id=? AND role<>'user')))) AND state IN ('ready','disabled')`;
const visible = `${accessible} AND ${selectableFont()}`;
const pinned = `${accessible} AND ${selectableFont(true)}`;
function version(row: unknown): FontVersion {
  const { faces_json, ...record } = row as Omit<FontVersion, "faces"> & {
    faces_json: string;
  };
  const stored = JSON.parse(faces_json) as (Omit<FontFace, "version"> & {
    version?: string;
  })[];
  // Normalize only the returned copy. Leave the pinned JSON untouched.
  return {
    ...record,
    faces: stored.map((face) => ({ ...face, version: face.version ?? "" })),
  };
}

export class FontsRepository {
  constructor(private readonly db: DatabaseSync) {}
  recentUnavailable(since: string) {
    return Boolean(
      this.db
        .prepare(
          "SELECT 1 FROM jobs WHERE status='rejected' AND error_code='FONT_UNAVAILABLE' AND completed_at>=? LIMIT 1",
        )
        .get(since),
    );
  }

  reserve(row: FontReservation, evidence?: FontRegistrationEvidence) {
    if (evidence === undefined) {
      if (
        row.origin !== undefined &&
        row.origin !== "manual" &&
        row.origin !== "offline-pack"
      )
        throw new AppError(
          "FONT_DECLARATION",
          "Missing font registration evidence",
          400,
        );
      return this.insert(row);
    }
    const { json, digest, extraBytes } = prepareFontEvidence(row, evidence);
    withWriteTransaction(this.db, () => {
      this.insert({ ...row, charge: row.charge + extraBytes });
      this.db
        .prepare(
          "INSERT INTO font_registration_evidence(font_id,record_json,record_sha256) VALUES (?,?,?)",
        )
        .run(row.id, json, digest);
    });
  }

  private insert({
    id,
    userId,
    version,
    licenseName,
    licenseText,
    filename,
    faces,
    sha256,
    size,
    origin = "manual",
    charge,
  }: FontReservation) {
    this.db
      .prepare(
        `INSERT INTO font_versions
          (id,owner_user_id,scope,origin,version,license_name,license_text,filename,faces_json,sha256,size,charged_bytes,state,created_at,expires_at)
          VALUES (?,?,'private',?,?,?,?,?,?,?,?,?,'staging',?,?)`,
      )
      .run(
        id,
        userId,
        origin,
        version,
        licenseName,
        licenseText,
        filename,
        faces,
        sha256,
        size,
        charge,
        nowIso(),
        new Date(Date.now() + fontStagingLifetimeMs).toISOString(),
      );
  }
  rights(userId: string, id: string) {
    this.inspect(userId, id);
    return registrationRights(this.db, userId, id);
  }
  pendingBytes() {
    // Verified files already occupy disk. Their full user quota charge
    // remains in font_versions until collection.
    const row = this.db
      .prepare(
        `SELECT COALESCE(sum(charged_bytes),0) + (${pendingPreparationBytesSql}) AS bytes
         FROM font_versions WHERE state='staging' AND NOT EXISTS (
           SELECT 1 FROM font_update_staging WHERE font_id=font_versions.id AND stage_prepared=1)`,
      )
      .get({ now: Date.now() });
    return Number(row?.bytes);
  }
  finish(id: string, state: "ready" | "deleting") {
    this.db
      .prepare(
        "UPDATE font_versions SET state=?,expires_at=NULL WHERE id=? AND state='staging'",
      )
      .run(state, id);
  }
  requireStaging(id: string) {
    const row = this.db
      .prepare(
        "SELECT expires_at FROM font_versions WHERE id=? AND state='staging'",
      )
      .get(id);
    const deadline =
      row?.expires_at === fontUpdateHold
        ? this.db
            .prepare(
              "SELECT stage_expires_at FROM font_update_staging WHERE font_id=?",
            )
            .get(id)?.stage_expires_at
        : row?.expires_at;
    if (typeof deadline !== "string" || deadline <= nowIso())
      throw new AppError("FONT_EXPIRED", "Font upload expired", 409);
  }
  // The original font store migration backfilled empty selections. Only
  // Jobs admitted since that migration can attest to an empty selection.
  recordedSelection(jobId: string, userId: string) {
    const job = this.db
      .prepare(
        `SELECT r.font_selection,
      j.created_at >= (SELECT applied_at FROM schema_migrations WHERE version=55) AS recorded
      FROM jobs j LEFT JOIN project_revisions r ON r.id=j.project_revision_id
      WHERE j.id=? AND j.user_id=?`,
      )
      .get(jobId, userId);
    if (!job) return null;
    const rows = this.db
      .prepare(
        `SELECT jf.font_id, f.filename, f.version FROM job_fonts jf
      LEFT JOIN (SELECT id,filename,version FROM font_versions WHERE ${pinned}) f ON f.id=jf.font_id
      WHERE jf.job_id=? ORDER BY jf.font_id LIMIT 17`,
      )
      .all(userId, userId, jobId);
    if (
      (!rows.length && !job.recorded) ||
      rows.length > 16 ||
      rows.some((row) => row.filename == null) ||
      (job.font_selection != null &&
        job.font_selection !== rows.map((row) => row.font_id).join(","))
    )
      return null;
    return rows.map((row) => ({
      name: String(row.filename),
      id: String(row.font_id),
      version: String(row.version),
    }));
  }

  // Read ownership, the selection and its visible registrations in one snapshot.
  // A hidden registration still occupies its slot in the saved selection.
  revisionSelection(revisionId: string, userId: string) {
    const rows = this.db
      .prepare(
        `SELECT r.font_selection, rf.font_id, f.*,
        r.created_at >= (SELECT applied_at FROM schema_migrations WHERE version=55) AS recorded
       FROM project_revisions r JOIN projects p ON p.id=r.project_id
       LEFT JOIN revision_fonts rf ON rf.revision_id=r.id
       LEFT JOIN (SELECT ${fields} FROM font_versions WHERE ${pinned}) f ON f.id=rf.font_id
       WHERE r.id=? AND p.owner_user_id=? AND p.deleted_at IS NULL
       ORDER BY rf.font_id`,
      )
      .all(userId, userId, revisionId, userId);
    const first = rows[0];
    if (!first)
      throw new AppError(
        "PROJECT_REVISION_NOT_FOUND",
        "Project revision does not exist",
        404,
      );
    const fonts = new Map<string, FontVersion | null>();
    for (const { font_selection, font_id, recorded, ...row } of rows) {
      if (font_id == null) {
        assertRevisionFontSelection(font_selection, []);
        return { fonts, recorded: Boolean(recorded) };
      }
      fonts.set(String(font_id), row.id == null ? null : version(row));
    }
    assertRevisionFontSelection(first.font_selection, [...fonts.keys()]);
    return { fonts, recorded: true };
  }

  recordedRevisionSelection(revisionId: string, userId: string) {
    try {
      const { fonts, recorded } = this.revisionSelection(revisionId, userId);
      if (!recorded || fonts.size > 16) return null;
      const selection = [];
      for (const font of fonts.values()) {
        if (!font) return null;
        selection.push({
          name: font.filename,
          id: font.id,
          version: font.version,
        });
      }
      return selection;
    } catch (error) {
      if (
        error instanceof AppError &&
        (error.code === "FONT_REVISION" ||
          error.code === "PROJECT_REVISION_NOT_FOUND")
      )
        return null;
      throw error;
    }
  }

  forJob(jobId: string) {
    // Even a partially lost selection must fail before mounting any file.
    if (
      this.db
        .prepare(
          `SELECT 1 FROM jobs j JOIN project_revisions r ON r.id=j.project_revision_id
      WHERE j.id=? AND r.font_selection<>coalesce((
        SELECT group_concat(font_id,',' ORDER BY font_id) FROM job_fonts WHERE job_id=j.id),'')`,
        )
        .get(jobId)
    )
      throw new AppError(
        "FONT_UNAVAILABLE",
        "Selected font is missing or unavailable",
        422,
      );
    const selected = this.db
      .prepare(
        `SELECT jf.font_id,f.origin,f.filename,f.faces_json,f.sha256,f.size FROM job_fonts jf
    JOIN jobs j ON j.id=jf.job_id LEFT JOIN font_versions f ON f.id=jf.font_id
      AND f.state IN ('ready','disabled') AND (f.owner_user_id=j.user_id OR f.scope='shared')
    WHERE jf.job_id=? ORDER BY jf.font_id`,
      )
      .all(jobId);
    if (selected.length > 16)
      throw new AppError("FONT_LIMIT", "Select at most 16 fonts", 422);
    const member = this.db
      .prepare(`SELECT f.filename,f.faces_json,f.sha256,f.size FROM jobs j
      JOIN font_versions f ON f.id=? AND f.state IN ('ready','disabled')
        AND (f.owner_user_id=j.user_id OR f.scope='shared') WHERE j.id=?`);
    return selected.flatMap(({ font_id, origin, ...row }) => {
      // Published manual and offline rows also work before evidence migration.
      if (
        !origin ||
        ((origin === "manual" || origin === "offline-pack") &&
          !this.db
            .prepare(
              "SELECT 1 FROM pragma_table_info('font_update_targets') WHERE name='removed_revision'",
            )
            .get())
      )
        return [row];
      const generation = familyGeneration(this.db, String(font_id));
      if (!generation) return [row];
      return generation.ids.map((id) => {
        const file = member.get(id, jobId);
        if (!file)
          throw new AppError(
            "FONT_UNAVAILABLE",
            "Selected font is missing or unavailable",
            422,
          );
        return file;
      });
    });
  }
  // A pinned shared font can be disabled and no longer visible in the list.
  // Return only the engine constraints, without exposing registration details.
  revisionEngines(revisionId: string) {
    const grouped = this.db
      .prepare(
        "SELECT 1 FROM pragma_table_info('font_update_targets') WHERE name='removed_revision'",
      )
      .get();
    return Object.fromEntries(
      this.db
        .prepare(
          `SELECT f.id,f.faces_json FROM revision_fonts r JOIN font_versions f ON f.id=r.font_id
       WHERE r.revision_id=?`,
        )
        .all(revisionId)
        .map((row) => {
          const id = String(row.id);
          const generation = grouped && familyGeneration(this.db, id);
          const faces = generation
            ? generation.ids.flatMap((member) => {
                const file = this.db
                  .prepare("SELECT faces_json FROM font_versions WHERE id=?")
                  .get(member);
                return JSON.parse(String(file?.faces_json)) as FontFace[];
              })
            : (JSON.parse(String(row.faces_json)) as FontFace[]);
          return [id, fontEngines(faces)];
        }),
    );
  }
  list(userId: string, after = "", limit = 50) {
    return this.db
      .prepare(
        `SELECT ${fields} FROM font_versions WHERE ${visible} AND id>? ORDER BY id LIMIT ?`,
      )
      .all(userId, userId, after, limit)
      .map(version);
  }

  bindLocalFamily(ids: string[]) {
    if (!this.db.isTransaction)
      throw new Error("Missing publication transaction");
    const insert = this.db.prepare(
      "INSERT INTO font_local_members(font_id,position,ids_json) VALUES (?,?,?)",
    );
    const json = JSON.stringify(ids);
    for (const [index, id] of ids.entries()) insert.run(id, index, json);
  }

  requireLocalFamily(first: string) {
    const group = familyGeneration(this.db, first);
    if (!group || group.op || group.ids[0] !== first)
      throw new Error("Incomplete local family");
  }

  private registered(id: string) {
    return !!this.db
      .prepare("SELECT 1 FROM font_update_registrations WHERE font_id=?")
      .get(id);
  }
  private referenced(id: string) {
    return !!this.db
      .prepare(
        "SELECT 1 FROM job_fonts WHERE font_id=? UNION ALL SELECT 1 FROM revision_fonts WHERE font_id=? LIMIT 1",
      )
      .get(id, id);
  }

  // Page over complete generations. An unrelated upload with the same
  // display name must never acquire this family's selection or delete rights.
  families(
    userId: string,
    scope: FontVersion["scope"],
    after: string,
    limit: number,
  ) {
    return this.db
      .prepare(
        `SELECT ${fields} FROM font_versions WHERE ${visible}
      AND scope=? AND id>? AND NOT EXISTS (
        SELECT 1 FROM font_update_registrations r WHERE r.font_id=font_versions.id AND r.position>0)
      AND NOT EXISTS (SELECT 1 FROM font_local_members m WHERE m.font_id=font_versions.id AND m.position>0)
      ORDER BY id LIMIT ?`,
      )
      .all(userId, userId, scope, after, limit)
      .map(version)
      .map((first) => {
        const generation = familyGeneration(this.db, first.id);
        const files = generation
          ? generation.ids.map((id) => this.inspect(userId, id))
          : [first];
        const faces = files.flatMap((file) => file.faces);
        const name = faces[0]?.family ?? first.filename;
        const names = [
          ...new Set(faces.map((face) => face.family || first.filename)),
        ];
        const families = names.map((name) => familyDetails(name, faces));
        const licenses = [
          ...new Set(faces.map((f) => f.licenseName).filter(Boolean)),
        ];
        const inUse = generation?.target
          ? generation.target.pin_json ||
            new FontUpdates(this.db).familyInUse(generation.target.id)
          : files.some(
              (file) => this.referenced(file.id) || this.registered(file.id),
            );
        const owned = generation?.target?.owner_user_id === userId;
        const latest =
          generation?.target && owned
            ? new FontUpdates(this.db).history(generation.target.id)[0]
            : undefined;
        return {
          id: first.id,
          ...(inUse && { deleteBlocked: "in-use" as const }),
          ...(families[0] ?? familyDetails(name, faces)),
          names,
          families,
          fileCount: files.length,
          faceCount: faces.length,
          scope: first.scope,
          state: first.state,
          source: first.origin,
          version:
            first.version || faces.find((face) => face.version)?.version || "",
          createdAt: first.createdAt,
          licenseName:
            first.licenseName || (licenses.length === 1 ? licenses[0] : null),
          size: files.reduce((sum, file) => sum + file.size, 0),
          engines: fontEngines(faces),
          ...(generation?.target &&
            owned && {
              update: {
                targetId: generation.target.id,
                revision: generation.target.revision,
                automatic: Boolean(
                  generation.target.enabled &&
                  !generation.target.pin_json &&
                  generation.target.normal_updates,
                ),
                last: latest
                  ? {
                      status: latest.status,
                      version: latest.requestedVersion,
                      at: latest.finishedAt ?? latest.startedAt,
                      error: latest.error,
                    }
                  : null,
              },
            }),
        };
      });
  }

  // Resolve only after the caller has read the current row or a visible
  // revision pin in the same snapshot. Recheck each member's visibility.
  selectionFiles(userId: string, first: FontVersion, saved: boolean) {
    const generation = familyGeneration(this.db, first.id);
    if (!generation) return [first];
    const read = this.db.prepare(
      `SELECT ${fields} FROM font_versions WHERE ${saved ? pinned : visible} AND id=?`,
    );
    return generation.ids.map((id) => {
      const row = read.get(userId, userId, id);
      if (!row)
        throw new AppError(
          "FONT_NOT_FOUND",
          "Font is missing or unavailable",
          404,
        );
      return version(row);
    });
  }

  inspect(userId: string, id: string) {
    const row = this.db
      .prepare(`SELECT ${fields} FROM font_versions WHERE ${visible} AND id=?`)
      .get(userId, userId, id);
    if (!row)
      throw new AppError(
        "FONT_NOT_FOUND",
        "Font is missing or unavailable",
        404,
      );
    return version(row);
  }

  change(user: UserRow, id: string, action: "share" | "disable" | "delete") {
    return withWriteTransaction(this.db, () => {
      this.inspect(user.id, id);
      const generation = familyGeneration(this.db, id);
      if (!generation) {
        this.changeOne(user, id, action);
        return [id];
      }
      for (const member of generation.ids)
        this.changeOne(user, member, action, !!generation.op);
      if (generation.op && action === "delete")
        new FontUpdates(this.db).removeFamily(id, user);
      return generation.ids;
    });
  }

  private changeOne(
    user: UserRow,
    id: string,
    action: "share" | "disable" | "delete",
    family = false,
  ) {
    const administrator = user.role !== "user";
    const row = this.db
      .prepare(
        `SELECT scope,state FROM font_versions WHERE (owner_user_id=? OR (scope='shared' AND ?))
          AND id=? AND state IN ('ready','disabled') AND ${selectableFont()}`,
      )
      .get(user.id, administrator ? 1 : 0, id);
    if (!row)
      throw new AppError(
        "FONT_NOT_FOUND",
        "Font is missing or unavailable",
        404,
      );
    if ((action === "share" || row.scope === "shared") && !administrator)
      throw new AppError("FORBIDDEN", "Administrator required", 403);
    if (action === "share" && row.state !== "ready")
      throw new AppError("FONT_DISABLED", "Font is disabled", 409);
    if (family && action === "delete") return;
    // Validate any stored evidence before publication. Licence metadata is informational.
    if (action === "share" && row.scope === "private") this.rights(user.id, id);
    if (action === "delete" && this.registered(id))
      throw new AppError("FONT_IN_USE", "A font update uses this font", 409);
    if (action === "delete" && this.referenced(id))
      throw new AppError(
        "FONT_IN_USE",
        "A job or revision uses this font",
        409,
      );
    const update = {
      share: "scope='shared'",
      disable: "state='disabled'",
      delete: "state='deleting'",
    }[action];
    this.db.prepare(`UPDATE font_versions SET ${update} WHERE id=?`).run(id);
  }
}
