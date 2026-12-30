import { lstatSync, unlinkSync } from "node:fs";
import { readdir } from "node:fs/promises";
import {
  assertSourceWritable,
  brokenFontReferences,
  openStorageDirectory,
  selectableFont,
  type RendererDatabase,
} from "@latex-renderer/database";
import { AppError, nowIso, sha256Hex } from "@latex-renderer/shared";
import type { FontRecheck, FontRepair } from "./font-repair.js";
import { diagnoseFile } from "./font-repair-storage.js";

export async function diagnoseFonts(
  db: RendererDatabase,
  root: string,
  repair: string | undefined,
  authorize: () => void,
  audit: (id: string) => void,
  scoped?: {
    userId: string;
    minimumFree: number;
    target: FontRepair | FontRecheck;
  },
) {
  authorize();
  // A scoped plan can never authorize the inventory's expired-upload
  // cleanup, or vice versa. No route constructs this internal capability.
  if (scoped) {
    const { diagnoseRegistration } = await import("./font-repair.js");
    return diagnoseRegistration(
      db,
      root,
      repair,
      authorize,
      audit,
      scoped.userId,
      scoped.minimumFree,
      scoped.target,
    );
  }
  const now = nowIso();
  const findings: { kind: string; id: string }[] = [];
  const limit = 500;
  function report(kind: string, id: string) {
    if (findings.length <= limit) findings.push({ kind, id });
  }
  const broken = brokenFontReferences(db.raw);
  for (const row of broken) report("broken_reference", String(row.id));
  const rows = db.raw
    .prepare(
      `SELECT id,state,origin,sha256,size,expires_at,${selectableFont()} AS visible FROM font_versions ORDER BY id`,
    )
    .all();
  const expected = new Set<string>();
  // Additional registration files share the output directory. Even pending
  // registrations can already have published one or more of their blobs.
  for (const row of db.raw
    .prepare("SELECT sha256 FROM font_storage_blobs WHERE role<>'output'")
    .iterate())
    expected.add(String(row.sha256));
  const expired: string[] = [];
  for (const row of rows) {
    const id = String(row.id);
    const sha256 = String(row.sha256);
    expected.add(sha256);
    if (!row.visible) {
      expected.add(id);
      continue;
    }
    if (row.state === "staging" || row.state === "deleting") {
      expected.add(id);
      if (row.state === "deleting") {
        // Failed reviewed candidates have already released their operation
        // reference. Keep cleanup diagnostics for the two public intake paths.
        if (row.origin === "manual" || row.origin === "offline-pack")
          report("pending_cleanup", id);
      } else if (
        String(row.expires_at) <= now &&
        /^font_[a-f0-9]{32}$/.test(id)
      ) {
        report("expired", id);
        expired.push(id);
      }
      continue;
    }
    const issue = await diagnoseFile(root, { size: Number(row.size), sha256 });
    if (issue) report(issue, id);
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
      const names = (await readdir(path)).sort();
      // A reservation can publish while the scan awaits I/O. Never report
      // its temporary ID or newly written evidence as an orphan.
      if (names.some((name) => !expected.has(name)))
        for (const row of db.raw
          .prepare("SELECT font_id,sha256 FROM font_storage_blobs")
          .iterate()) {
          expected.add(String(row.font_id));
          expected.add(String(row.sha256));
        }
      for (const name of names)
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
            AND ${selectableFont()}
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
