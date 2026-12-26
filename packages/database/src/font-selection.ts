import { fontEngines } from "@latex-renderer/contracts";
import { AppError } from "@latex-renderer/shared";
import type { FontFace, RendererDatabase } from "./index.js";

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
  if (revision && revision.font_selection !== ids.join(","))
    throw new AppError(
      "FONT_REVISION",
      "Selected font is missing or unavailable",
      409,
    );
  return ids;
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
  validateFontSelection(db, job.userId, job.engine, ids, retry);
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
  for (const id of ids) {
    const row = db.raw
      .prepare(
        `SELECT filename,faces_json,size,state FROM font_versions
      WHERE id=? AND state IN ('ready','disabled') AND (owner_user_id=? OR scope='shared')`,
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
    // Existing pins can be retried or inherited unchanged across an upgrade.
    const engines = fontEngines(faces);
    if (!allowDisabled && engines && !engines.includes(engine))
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
      exclusive: boolean;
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
            exclusive: face.variable === true,
            legacy,
            names: new Set([style]),
            coordinates: new Set([coordinates]),
          });
          continue;
        }
        // Variable axes can intersect any sibling. Old collections lack
        // axis metadata and were only admitted together within one file.
        if (
          face.variable ||
          previous.exclusive ||
          (file !== previous.file && (legacy || previous.legacy)) ||
          previous.names.has(style) ||
          (!legacy && previous.coordinates.has(coordinates))
        )
          throw conflict();
        previous.names.add(style);
        previous.coordinates.add(coordinates);
      }
    }
  }
}
