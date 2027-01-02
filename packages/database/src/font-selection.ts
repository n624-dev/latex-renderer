import type { DatabaseSync } from "node:sqlite";
import { fontEngines } from "@latex-renderer/contracts";
import { AppError } from "@latex-renderer/shared";
import { familyGeneration } from "./font-updates.js";
import type { FontFace, RendererDatabase } from "./index.js";

// Evaluate inside the query (including before pagination). An existing pin
// may follow a previous success, never a pending or incomplete operation.
export function selectableFont(pinned = false) {
  return `NOT EXISTS (
    SELECT 1 FROM font_update_registrations ur
    LEFT JOIN font_update_operations u ON u.id=ur.operation_id
    WHERE ur.font_id=font_versions.id AND
      (u.status IS NOT 'succeeded'${pinned ? "" : " OR u.role IS NOT 'active'"}))`;
}

interface Selection {
  id: string;
  userId: string;
  engine: string;
  fontIds?: readonly string[] | undefined;
}

export function pinnedFontIds(db: RendererDatabase, jobId: string) {
  return db.raw
    .prepare("SELECT font_id FROM job_fonts WHERE job_id=? ORDER BY font_id")
    .all(jobId)
    .map((row) => String(row.font_id));
}

export function revisionFontIds(db: RendererDatabase, revisionId: string) {
  const ids = db.raw
    .prepare(
      "SELECT font_id FROM revision_fonts WHERE revision_id=? ORDER BY font_id",
    )
    .all(revisionId)
    .map((row) => String(row.font_id));
  const revision = db.raw
    .prepare("SELECT font_selection FROM project_revisions WHERE id=?")
    .get(revisionId);
  if (revision) assertRevisionFontSelection(revision.font_selection, ids);
  return ids;
}

export function assertRevisionFontSelection(
  selection: unknown,
  ids: readonly string[],
) {
  if (selection !== ids.join(","))
    throw new AppError(
      "FONT_REVISION",
      "Selected font is missing or unavailable",
      409,
    );
}

// New renders always recheck the selection under the admission write lock.
// Only retries and unchanged inheritance on save may retain disabled versions.
export function pinRenderFonts(
  db: RendererDatabase,
  job: Selection,
  revision?: { id: string },
  retry = false,
) {
  const ids = revision ? revisionFontIds(db, revision.id) : (job.fontIds ?? []);
  if (
    revision &&
    job.fontIds &&
    JSON.stringify([...job.fontIds].sort()) !== JSON.stringify(ids)
  )
    throw new AppError(
      "FONT_REVISION",
      "Font selection differs from the saved revision",
      409,
    );
  validateFontSelection(
    db,
    job.userId,
    job.engine,
    ids,
    retry,
    !!revision || retry,
  );
  for (const id of ids)
    db.raw
      .prepare("INSERT INTO job_fonts(job_id,font_id) VALUES (?,?)")
      .run(job.id, id);
}

export function validateFontSelection(
  db: RendererDatabase,
  userId: string,
  engine: string,
  ids: readonly string[],
  allowDisabled = false,
  pinned = allowDisabled,
) {
  if (!ids.length) return;
  if (!db.raw.isTransaction)
    throw new Error("Font selection requires a registration transaction");
  if (engine !== "lualatex" && engine !== "xelatex")
    throw new AppError(
      "FONT_ENGINE",
      "Additional fonts require LuaLaTeX or XeLaTeX",
      422,
    );
  if (ids.length > 16)
    throw new AppError("FONT_LIMIT", "Select at most 16 fonts", 422);
  const fonts: SelectedFont[] = [];
  let size = 0;
  const permitted = db.raw
    .prepare(`SELECT 1 FROM font_versions WHERE id=? AND state IN ('ready','disabled')
    AND (owner_user_id=? OR scope='shared') AND ${selectableFont(pinned)}`);
  const expanded = ids.flatMap((id) => {
    if (!permitted.get(id, userId))
      throw new AppError(
        "FONT_NOT_FOUND",
        "Selected font is missing or unavailable",
        422,
      );
    return familyGeneration(db.raw, id)?.ids ?? [id];
  });
  if (expanded.length > 64)
    throw new AppError("FONT_LIMIT", "Selected families exceed 64 files", 422);
  for (const id of expanded) {
    const row = db.raw
      .prepare(
        `SELECT filename,faces_json,size,state FROM font_versions
      WHERE id=? AND state IN ('ready','disabled') AND (owner_user_id=? OR scope='shared') AND ${selectableFont(pinned)}`,
      )
      .get(id, userId);
    if (!row)
      throw new AppError(
        "FONT_NOT_FOUND",
        "Selected font is missing or unavailable",
        422,
      );
    if (row.state === "disabled" && !allowDisabled)
      throw new AppError("FONT_DISABLED", "Selected font is disabled", 409);
    size += Number(row.size);
    if (size > 64 * 1024 ** 2)
      throw new AppError("FONT_LIMIT", "Selected fonts exceed 64 MiB", 422);
    const faces = JSON.parse(String(row.faces_json)) as FontFace[];
    const engines = fontEngines(faces);
    if (engines && !engines.includes(engine))
      throw new AppError(
        "FONT_ENGINE",
        "Use LuaLaTeX for variable fonts. Colour fonts are unsupported.",
        422,
      );
    fonts.push({ filename: String(row.filename), faces });
  }
  assertDistinctFontFaces(fonts);
}

interface SelectedFont {
  filename: string;
  faces: FontFace[];
}

function key(name: string) {
  return name
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
}

// Match both ways a face can be requested: by style name or by its
// weight/slant/width. Never use a label to disambiguate identical metrics.
export function assertDistinctFontFaces(fonts: readonly SelectedFont[]) {
  const files = new Set<string>();
  const postScript = new Set<string>();
  const families = new Map<
    string,
    {
      file: string;
      siblings: FontFace[];
      legacy: boolean;
      names: Set<string>;
      coordinates: Set<string>;
    }
  >();
  const conflict = () =>
    new AppError("FONT_CONFLICT", "Ambiguous font style", 422);
  for (const { filename, faces } of fonts) {
    const file = filename.toLowerCase();
    if (files.has(file))
      throw new AppError("FONT_CONFLICT", "Duplicate font filename", 422);
    files.add(file);
    for (const face of faces) {
      const ps = key(face.postScriptName);
      const style = key(face.style);
      if (!ps || !style || postScript.has(ps)) throw conflict();
      postScript.add(ps);
      const legacy = face.variable === undefined || !face.width || !face.slant;
      const coordinates = [face.weight, face.slant, face.width].join("/");
      const aliases = new Set([
        key(face.family),
        key(face.legacyFamily ?? face.family),
      ]);
      for (const family of aliases) {
        if (!family) throw conflict();
        const previous = families.get(family);
        if (!previous) {
          families.set(family, {
            file,
            siblings: [face],
            legacy,
            names: new Set([style]),
            coordinates: new Set([coordinates]),
          });
          continue;
        }
        // An upright weight axis and an italic weight axis are disjoint.
        // An ital/slnt axis or unknown coordinates cannot prove separation.
        if (
          previous.siblings.some(
            (other) =>
              (other.variable || face.variable) &&
              (!other.slant ||
                !face.slant ||
                other.slant === face.slant ||
                [other, face].some(
                  (f) =>
                    f.variable &&
                    (!f.axes?.length ||
                      f.axes.some((a) => a.tag === "ital" || a.tag === "slnt")),
                )),
          ) ||
          (file !== previous.file && (legacy || previous.legacy)) ||
          previous.names.has(style) ||
          (!legacy && previous.coordinates.has(coordinates))
        )
          throw conflict();
        previous.siblings.push(face);
        previous.names.add(style);
        previous.coordinates.add(coordinates);
      }
    }
  }
}

// Nothing can render a deleted Project's revisions again, so they must not
// keep a font in use. Accepted Jobs and their retries hold their own pins.
// font_selection stays as the record of what each revision selected.
export function releaseDeletedProjectFonts(db: DatabaseSync) {
  db.prepare(
    `DELETE FROM revision_fonts WHERE revision_id IN (
      SELECT r.id FROM project_revisions r JOIN projects p ON p.id=r.project_id
      WHERE p.deleted_at IS NOT NULL)`,
  ).run();
}

export function brokenFontReferences(db: DatabaseSync) {
  return db
    .prepare(
      `
    SELECT jf.job_id AS id FROM job_fonts jf LEFT JOIN jobs j ON j.id=jf.job_id
    LEFT JOIN font_versions f ON f.id=jf.font_id
    WHERE j.id IS NULL OR f.id IS NULL OR f.state NOT IN ('ready','disabled')
      OR (f.scope='private' AND f.owner_user_id<>j.user_id)
    UNION
    SELECT rf.revision_id FROM revision_fonts rf LEFT JOIN project_revisions r ON r.id=rf.revision_id
    LEFT JOIN projects p ON p.id=r.project_id LEFT JOIN font_versions f ON f.id=rf.font_id
    WHERE p.id IS NULL OR f.id IS NULL OR f.state NOT IN ('ready','disabled')
      OR (f.scope='private' AND f.owner_user_id<>p.owner_user_id)
    UNION
    SELECT j.id FROM jobs j JOIN project_revisions r ON r.id=j.project_revision_id
    WHERE r.font_selection<>coalesce((
      SELECT group_concat(font_id,',' ORDER BY font_id) FROM job_fonts WHERE job_id=j.id),'')
    UNION
    SELECT id FROM project_revisions r WHERE font_selection<>coalesce((
      SELECT group_concat(font_id,',' ORDER BY font_id) FROM revision_fonts WHERE revision_id=r.id),'')
      AND NOT EXISTS (SELECT 1 FROM projects WHERE id=r.project_id AND deleted_at IS NOT NULL)
    ORDER BY 1 LIMIT 501`,
    )
    .all();
}
