import { createHash } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { join } from "node:path";
import {
  fontBlobSchema,
  type FontBlob,
} from "@latex-renderer/contracts/font-supply";
import {
  fontsourceContinuity,
  fontBackupCondition,
  openStorageDirectory,
  registrationBlobs,
  type RendererDatabase,
} from "@latex-renderer/database";
import { nowIso, sha256Hex } from "@latex-renderer/shared";
import { observeFiles, unchanged } from "./font-repair-storage.js";

// Trusted operation owner only. Reauthenticate the session or scoped key
// and its owner on each call, including inside the final transaction.
export interface FontsourceConfirmation {
  db: RendererDatabase;
  root: string;
  signal: AbortSignal;
  current():
    | {
        type: "user" | "admin_key";
        id: string;
        userId: string;
        securityVersion: number;
        sessionHash?: string;
      }
    | undefined;
}

function requireCurrent(ok: unknown): asserts ok {
  if (!ok) throw new Error("Invalid or stale Fontsource confirmation");
}

function snapshot(operation: FontsourceConfirmation) {
  const { db, signal } = operation;
  signal.throwIfAborted();
  const actor = operation.current();
  requireCurrent(actor);
  const key =
    actor.type === "admin_key"
      ? db.apiKeys.activeIdentity(actor.id, nowIso())
      : undefined;
  const credential = key && db.apiKeys.get(key.api_key_id);
  requireCurrent(
    actor.type === "user"
      ? actor.id === actor.userId
      : key && key.user_id === actor.userId && credential?.kind === "admin",
  );
  const user = db.users.get(actor.userId);
  requireCurrent(
    user?.status === "active" &&
      (user.role === "admin" || user.role === "owner") &&
      user.security_version === actor.securityVersion,
  );
  const { generation, paused } = fontsourceContinuity(db.raw);
  requireCurrent(
    paused &&
      !db.readOnly &&
      db.raw
        .prepare("SELECT file FROM pragma_database_list WHERE name='main'")
        .get()?.file,
  );
  const hash = createHash("sha256").update(
    JSON.stringify([
      generation,
      actor.type,
      actor.id,
      actor.userId,
      user.role,
      user.security_version,
      actor.sessionHash,
      key?.service_account_security_version,
      credential?.scopes_json,
      db.settings.get("lockdown_generation"),
    ]),
  );
  const files = new Map<string, FontBlob>();
  const required = new Set<string>();
  function add(blob: FontBlob) {
    const previous = files.get(blob.sha256);
    requireCurrent(!previous || previous.size === blob.size);
    files.set(blob.sha256, blob);
  }
  for (const pin of db.raw
    .prepare("SELECT * FROM main.fontsource_pins ORDER BY path")
    .iterate()) {
    hash.update(JSON.stringify(pin));
    add(fontBlobSchema.parse({ sha256: pin.sha256, size: pin.size }));
  }
  // A pin can outlive its bytes. Require every file covered by backup.
  for (const row of db.raw
    .prepare(
      `SELECT f.id,f.state,e.record_json,${fontBackupCondition} AS durable FROM font_versions f
    LEFT JOIN font_registration_evidence e ON e.font_id=f.id
    WHERE f.origin='fontsource' ORDER BY f.id`,
    )
    .iterate()) {
    hash.update(JSON.stringify(row));
    requireCurrent(typeof row.id === "string");
    for (const { sha256, size } of registrationBlobs(db.raw, row.id)) {
      add({ sha256, size });
      if (row.durable) required.add(sha256);
    }
  }
  return {
    actor,
    generation,
    digest: hash.digest("hex"),
    files: [...files.values()],
    required,
  };
}

async function review(
  operation: FontsourceConfirmation,
  approval: string | null,
) {
  const { db, root, signal } = operation;
  const independent = () => requireCurrent(!db.raw.isTransaction);
  independent();
  const before = db.transaction(() => snapshot(operation));
  const directory = await openStorageDirectory(root, ["fonts"]).catch(
    (error: unknown) => {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return undefined;
    },
  );
  try {
    const files = directory
      ? await observeFiles(root, directory, before.files, signal)
      : [];
    requireCurrent(directory || !before.required.size);
    for (const { blob, kind } of files)
      requireCurrent(
        !kind || (kind === "missing" && !before.required.has(blob.sha256)),
      );
    const token = sha256Hex(JSON.stringify([before.digest, files]));
    independent();
    requireCurrent(approval === null || approval === token);
    return db.transaction(() => {
      const { digest, actor, generation } = snapshot(operation);
      requireCurrent(digest === before.digest);
      if (directory) unchanged(root, directory, files);
      else
        requireCurrent(
          realpathSync(root) === root &&
            !lstatSync(join(root, "fonts"), { throwIfNoEntry: false }),
        );
      signal.throwIfAborted();
      if (approval !== null) {
        requireCurrent(
          db.raw
            .prepare(
              "UPDATE main.fontsource_continuity SET paused=0 WHERE singleton=1 AND paused=1 AND generation=?",
            )
            .run(generation).changes === 1,
        );
        db.audit({
          actorType: actor.type,
          actorId: actor.id,
          action: "fontsource.continuity.confirmed",
          targetType: "system",
          targetId: "fontsource",
          result: "success",
          metadata: {
            generation,
            checkedFiles: files.filter((file) => !file.kind).length,
          },
        });
      }
      return token;
    });
  } finally {
    await directory?.close();
  }
}

export function previewFontsourceConfirmation(
  operation: FontsourceConfirmation,
) {
  return review(operation, null);
}

export async function confirmFontsourceContinuity(
  operation: FontsourceConfirmation,
  approval: unknown,
) {
  requireCurrent(
    typeof approval === "string" && /^[a-f0-9]{64}$/.test(approval),
  );
  await review(operation, approval);
}
