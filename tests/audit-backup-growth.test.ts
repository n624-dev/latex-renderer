import { expect, it } from "vitest";
import { describeAudit, type AuditEntry } from "@latex-renderer/shared/audit";
import { auditLabels } from "@latex-renderer/shared/audit-messages";
import { displayLocales } from "@latex-renderer/shared/locale";
import { auditText } from "../apps/admin-cli/src/audit.js";
import { defined } from "./helpers/assert-defined.js";

const event = {
  id: "event",
  action: "backup.create_requested",
  actor_type: "system",
  target_type: "system",
  target_id: "backup_create_" + "a".repeat(32),
  created_at: "2026-12-30T10:00:00Z",
  outcome: "failed",
  result: "failed",
  metadata_json: '{"backupFailure":"data_growth","error":"/private/path"}',
};
const failed = { ...event, backupFailure: "data_growth" } as const;
const grouped = {
  ...event,
  id: "request",
  result: "requested",
  completion: failed,
};

it.each(displayLocales)(
  "shows only the translated backup reason in %s audit text",
  (locale) => {
    const labels = auditLabels(locale, []);
    const reason = defined(labels.text.backupFailureDataGrowth);
    expect(reason).toMatch(/\S/);
    if (locale === "ja") expect(reason).toBe("実行中にデータが増えた");
    if (locale !== "en")
      expect(reason).not.toBe(
        auditLabels("en", []).text.backupFailureDataGrowth,
      );
    const result = defined(labels.text.failed) + " (" + reason + ")";
    for (const item of [failed, grouped]) {
      expect(describeAudit(item, labels)).toMatchObject({
        outcome: "failed",
        result,
      });
      const text = auditText(
        { items: [item], page: 1, pageSize: 50, total: 1 },
        locale,
      );
      expect(text).toContain(result);
      expect(text).not.toMatch(
        /backupFailure|data_growth|private|backup_create_/,
      );
    }
  },
);

it("ignores missing, misplaced and contradictory backup reasons", () => {
  const labels = auditLabels("ja", []);
  const cases: AuditEntry[] = [
    event,
    { ...grouped, completion: event },
    {
      ...grouped,
      completion: {
        result: "failed",
        created_at: event.created_at,
        backupFailure: "data_growth",
      },
    },
    { ...failed, result: "success" },
    { ...failed, result: "requested" },
    { ...failed, outcome: "succeeded" },
    { ...failed, action: "backup.verify_requested" },
    { ...failed, target_type: "job" },
    { ...failed, target_id: "backup_verify_" + "b".repeat(32) },
    { ...grouped, action: "backup.verify_requested" },
    { ...grouped, result: "success" },
    { ...grouped, outcome: "in_progress" },
    { ...grouped, backupFailure: "data_growth", completion: event },
    ...[
      { action: "backup.verify_requested" },
      { target_id: "other" },
      { outcome: "succeeded" },
      { result: "success" },
      { result: "timeout" },
    ].map((change) => ({ ...grouped, completion: { ...failed, ...change } })),
  ];
  for (const item of cases)
    expect(describeAudit(item, labels).result).not.toContain(
      "実行中にデータが増えた",
    );
  for (const completion of [null, "failed", {}]) {
    const item = { ...grouped, completion } as unknown as AuditEntry;
    expect(describeAudit(item, labels).result).toBe("失敗");
  }
  for (const backupFailure of [
    "other",
    ["data_growth"],
    null,
    "/private/path",
  ]) {
    const item = { ...event, backupFailure } as unknown as AuditEntry;
    expect(describeAudit(item, labels).result).toBe("失敗");
    expect(describeAudit({ ...grouped, completion: item }, labels).result).toBe(
      "失敗",
    );
  }
});
