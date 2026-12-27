import { lstatSync, unlinkSync } from "node:fs";
import { readdir } from "node:fs/promises";
import {
  assertSourceWritable,
  openStorageDirectory,
  verifyStorageFile,
  type RendererDatabase,
} from "@latex-renderer/database";
import { AppError, nowIso, sha256Hex } from "@latex-renderer/shared";

export async function diagnoseFonts(
  db: RendererDatabase,
  root: string,
  repair: string | undefined,
  authorize: () => void,
  audit: (id: string) => void,
) {
  authorize();
  const now = nowIso();
  const findings: { kind: string; id: string }[] = [];
  const limit = 500;
  function report(kind: string, id: string) {
    if (findings.length <= limit) findings.push({ kind, id });
  }
  const broken = db.raw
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
    ORDER BY 1 LIMIT 501`,
    )
    .all();
  for (const row of broken) report("broken_reference", String(row.id));
  const rows = db.raw
    .prepare(
      "SELECT id,state,sha256,size,expires_at FROM font_versions ORDER BY id",
    )
    .all();
  const expected = new Set<string>();
  const expired: string[] = [];
  for (const row of rows) {
    const id = String(row.id);
    const sha256 = String(row.sha256);
    expected.add(sha256);
    if (row.state === "staging" || row.state === "deleting") {
      expected.add(id);
      if (row.state === "deleting") report("pending_cleanup", id);
      else if (
        String(row.expires_at) <= now &&
        /^font_[a-f0-9]{32}$/.test(id)
      ) {
        report("expired", id);
        expired.push(id);
      }
      continue;
    }
    try {
      await verifyStorageFile(
        root,
        "fonts/" + sha256,
        { size: Number(row.size), sha256 },
        "Font",
      );
    } catch (err) {
      report(
        (err as NodeJS.ErrnoException).code === "ENOENT"
          ? "missing"
          : "damaged",
        id,
      );
    }
  }
  const directory = await openStorageDirectory(root, ["fonts"]).catch(
    (err: unknown) => {
      if (!(err instanceof Error && "code" in err && err.code === "ENOENT"))
        throw err;
      return undefined;
    },
  );
  try {
    const path = directory ? "/proc/self/fd/" + String(directory.fd) + "/" : "";
    if (directory) {
      for (const name of (await readdir(path)).sort())
        if (!expected.has(name)) report("leftover", name);
    }
    authorize();
    const truncated = findings.length > limit;
    if (truncated) findings.length = limit;
    const plan = truncated
      ? null
      : sha256Hex(JSON.stringify({ findings, expired }));
    const repaired: string[] = [];
    if (repair !== undefined) {
      if (repair !== plan)
        throw new AppError("FONT_CONFLICT", "Font repair plan changed", 409);
      db.transaction(() => {
        authorize();
        assertSourceWritable(db);
        for (const id of expired) {
          // Never unlink a content hash here. Backup-aware GC owns those.
          if (
            !db.raw
              .prepare(
                `SELECT 1 FROM font_versions WHERE state='staging' AND expires_at<=? AND id=?
            AND NOT EXISTS (SELECT 1 FROM job_fonts WHERE font_id=?)
            AND NOT EXISTS (SELECT 1 FROM revision_fonts WHERE font_id=?)`,
              )
              .get(now, id, id, id)
          )
            continue;
          const file =
            directory && lstatSync(path + id, { throwIfNoEntry: false });
          if (file && (!file.isFile() || file.nlink !== 1)) continue;
          if (file) unlinkSync(path + id);
          db.fonts.finish(id, "deleting");
          audit(id);
          repaired.push(id);
        }
      });
    }
    return { findings, truncated, plan, repaired };
  } finally {
    await directory?.close();
  }
}
