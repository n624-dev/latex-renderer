import type { RendererDatabase } from "@latex-renderer/database";
import { sha256Hex } from "@latex-renderer/shared";
import { z } from "zod";

// Internal producers supply stable, globally scoped IDs and the time of the
// evidence, never the poll time. An absent result makes no assertion.
const observation = z.object({
  target: z.string().trim().min(1).max(256),
  at: z.iso.datetime({ precision: 3 }),
});
const evidence = z.union([
  observation.extend({
    cause: z.literal("font_update_available"),
    result: z.enum(["available", "applied", "withdrawn"]),
  }),
  observation.extend({
    cause: z.enum(["font_license_changed", "font_security_issue"]),
    result: z.enum(["requires_review", "reviewed"]),
  }),
  observation.extend({
    cause: z.literal("font_original_damaged"),
    result: z.enum(["missing", "damaged"]),
  }),
  observation.extend({
    cause: z.literal("font_compatibility_changed"),
    result: z.enum(["changed", "recheck_passed"]),
  }),
  observation.extend({
    cause: z.literal("font_auto_repair_failed"),
    result: z.enum(["failed", "succeeded", "handled"]),
  }),
  z.object({
    cause: z.literal("font_auto_update_failed"),
    target: z.int().positive(),
    revision: z
      .int()
      .positive()
      .max(Math.floor(Number.MAX_SAFE_INTEGER / 2)),
    result: z.enum(["failed", "succeeded", "handled"]),
  }),
]);
export type FontEvidence = z.infer<typeof evidence>;

// A scoped B17 report describes the pre-repair scan. An empty inventory,
// a missing finding or a cleanup plan cannot establish a successful recheck.
export function fontDiagnosisEvidence(
  report: { findings?: readonly { id: string; kind: string }[] },
  at: string,
): FontEvidence[] {
  const results: FontEvidence[] = [];
  for (const { id, kind } of report.findings ?? [])
    if (kind === "missing" || kind === "damaged")
      results.push({
        cause: "font_original_damaged",
        target: id,
        at,
        result: kind,
      });
  return results;
}

const activeResult = {
  available: true,
  applied: false,
  withdrawn: false,
  requires_review: true,
  reviewed: false,
  missing: true,
  damaged: true,
  changed: true,
  recheck_passed: false,
  failed: true,
  succeeded: false,
  handled: false,
} satisfies Record<FontEvidence["result"], boolean>;

export function fontFingerprint(
  cause: FontEvidence["cause"],
  target: string | number,
) {
  return sha256Hex(JSON.stringify([cause, target]));
}

export function fontSignal(input: FontEvidence) {
  const parsed = evidence.safeParse(input);
  if (!parsed.success) return;
  const item = parsed.data;
  // An explicit intervention may address the failed operation itself.
  const order =
    "revision" in item
      ? 2 * item.revision + Number(item.result === "handled")
      : Date.parse(item.at);
  if (order < 0) return;
  return {
    cause: item.cause,
    fingerprint: fontFingerprint(item.cause, item.target),
    target: item.target,
    order,
    active: activeResult[item.result],
  };
}

// An automatic failure refers to an update target. Check the current
// registrations, since a failed attempt may have produced no files.
export function fontNotificationScope(
  database: RendererDatabase,
  target: string | number,
): "shared" | "private" | undefined {
  const row =
    typeof target === "string"
      ? database.raw
          .prepare("SELECT scope FROM font_versions WHERE id=?")
          .get(target)
      : database.raw
          .prepare(
            `SELECT f.scope FROM font_update_operations o
        JOIN font_update_registrations r ON r.operation_id=o.id
        JOIN font_versions f ON f.id=r.font_id
        WHERE o.target_id=? AND o.role='active'
        ORDER BY f.scope='shared' DESC LIMIT 1`,
          )
          .get(target);
  const scope = row?.scope;
  return scope === "shared" || scope === "private" ? scope : undefined;
}

// A staged or running generation is not a successful switch. Ignore manual
// failures and use revision order even when two operations share a timestamp.
export function fontOperationEvidence(
  database: RendererDatabase,
): FontEvidence[] {
  const results: FontEvidence[] = [];
  for (const row of database.raw
    .prepare(
      `
    SELECT target_id, revision, status FROM (
      SELECT target_id, revision, status,
        row_number() OVER (PARTITION BY target_id ORDER BY revision DESC) AS position
      FROM font_update_operations
      WHERE (type='automatic-apply' AND status='failed')
         OR (status='succeeded' AND role IN ('active','last_good','retained'))
    ) WHERE position=1`,
    )
    .iterate()) {
    if (row.status === "failed" || row.status === "succeeded")
      results.push({
        cause: "font_auto_update_failed",
        target: Number(row.target_id),
        revision: Number(row.revision),
        result: row.status,
      });
  }
  // Expired-upload cleanup also records font.repair, but moves staging
  // rows to deleting. Only a verified repair leaves a ready registration.
  for (const row of database.raw
    .prepare(
      `
    SELECT a.target_id, max(a.created_at) AS checked
    FROM audit_logs a JOIN font_versions f ON f.id=a.target_id AND f.state='ready'
    WHERE a.action='font.repair' AND a.target_type='font' AND a.result='success'
    GROUP BY a.target_id`,
    )
    .iterate()) {
    const target = String(row.target_id);
    const at = String(row.checked);
    results.push({
      cause: "font_auto_repair_failed",
      target,
      at,
      result: "succeeded",
    });
  }
  return results;
}
