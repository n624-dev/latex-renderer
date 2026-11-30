import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { isMainModule } from "./is-main-module.mjs";
import { handleBackupRequest } from "./backup-control.mjs";
import {
  backupRetentionSettingKey,
  isBackupRetentionProposal,
  readBackupRetentionPolicy,
} from "./backup-retention.mjs";
import { runServerSetupChild } from "./server-setup-child.mjs";
import { readSetupDatabase, setupDatabasePath } from "./server-setup-state.mjs";

const setupActor = "server-setup";
const isToken = (value) =>
  typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

function failure(code) {
  return Object.assign(new Error(code), { code });
}

export async function reviewSetupBackupRetention(request, { control, save }) {
  if (
    !request ||
    typeof request !== "object" ||
    Array.isArray(request) ||
    Object.keys(request).some(
      (key) => !["create", "policy", "confirmation"].includes(key),
    ) ||
    (Object.hasOwn(request, "create") &&
      (request.create !== true || Object.keys(request).length !== 1)) ||
    (Object.hasOwn(request, "policy") &&
      !isBackupRetentionProposal(request.policy)) ||
    (Object.hasOwn(request, "confirmation") &&
      (!request.policy || !isToken(request.confirmation)))
  )
    throw failure("INVALID_INPUT");

  const { policy, confirmation, create } = request;
  const report = await control("retention", policy);
  const firstBackup =
    (report.latestBackup &&
      report.archives.find(
        ({ name }) => name === report.latestBackup.archive,
      )) ??
    null;
  if (report.policy || report.plan.warnings.includes("POLICY_INVALID")) {
    if (confirmation) throw failure("RETENTION_ALREADY_CONFIGURED");
    return { status: "configured" };
  }
  if (create && !firstBackup) await control("create");
  if (confirmation) {
    if (!firstBackup || confirmation !== report.previewToken)
      throw failure("RETENTION_CONFIRMATION_REQUIRED");
    await save(policy, confirmation);
    const prune = await control("prune").catch(() => ({
      status: "failed",
      warnings: ["BACKUP_CONTROL_UNAVAILABLE"],
    }));
    return { status: "confirmed", prune };
  }

  return {
    status: firstBackup ? "review" : "awaiting-backup",
    schedule: report.schedule,
    freeBytes: report.freeBytes,
    firstBackup,
    candidates: report.candidates,
    proposedPlan: firstBackup ? report.proposedPlan : null,
    previewToken: firstBackup ? report.previewToken : null,
    ...(!firstBackup ? { backup: (await control("status")).backup } : {}),
  };
}

export function writeInitialBackupRetention(
  databasePath,
  policy,
  previewToken,
) {
  if (!isBackupRetentionProposal(policy) || !isToken(previewToken))
    throw failure("INVALID_INPUT");
  const databaseUrl = pathToFileURL(databasePath);
  databaseUrl.search = "?mode=rw";
  const db = new DatabaseSync(databaseUrl.href, { timeout: 5000 });
  try {
    db.exec("PRAGMA trusted_schema=OFF; BEGIN IMMEDIATE");
    const confirmedAt = new Date().toISOString();
    const confirmed = {
      ...policy,
      confirmedAt,
      confirmedBy: setupActor,
      previewToken,
    };
    const inserted = db
      .prepare(
        "INSERT INTO system_settings(key,value_json,updated_by,updated_at) VALUES (?,?,?,?) ON CONFLICT(key) DO NOTHING",
      )
      .run(
        backupRetentionSettingKey,
        JSON.stringify(confirmed),
        setupActor,
        confirmedAt,
      );
    if (inserted.changes !== 1) throw failure("RETENTION_ALREADY_CONFIGURED");
    db.prepare(
      `INSERT INTO audit_logs(id,actor_type,actor_id,action,target_type,target_id,result,metadata_json,created_at)
       VALUES (?,'local',?,'backup.retention.confirmed','system_setting',?,'success',?,?)`,
    ).run(
      "audit_" + randomUUID().replaceAll("-", ""),
      setupActor,
      backupRetentionSettingKey,
      JSON.stringify({
        ...confirmed,
        reason: "Initial backup retention setup",
      }),
      confirmedAt,
    );
    db.exec("COMMIT");
  } finally {
    db.close();
  }
}

export function setupInitialBackupRetention(request, minFreeStorageBytes) {
  const options = {
    databasePath: setupDatabasePath,
    directory: "/var/lib/latex-renderer/backups",
    readPolicy: (path) => readSetupDatabase(path, readBackupRetentionPolicy),
  };
  return reviewSetupBackupRetention(request, {
    control(action, proposedPolicy) {
      const suffix =
        action === "retention"
          ? " " + JSON.stringify({ minFreeStorageBytes, proposedPolicy })
          : "";
      return handleBackupRequest(action + suffix + "\n", options);
    },
    save(policy, confirmation) {
      return runServerSetupChild(
        "/usr/sbin/runuser",
        [
          "-u",
          "latex-renderer",
          "--",
          "/usr/local/bin/node",
          import.meta.filename,
        ],
        JSON.stringify({ policy, confirmation }),
        { timeoutMs: 10_000 },
      );
    },
  });
}

if (isMainModule(import.meta.url)) {
  if (!process.geteuid?.()) throw new Error("Expected the application user");
  process.umask(0o007);
  let input = "";
  for await (const chunk of process.stdin) {
    input += chunk.toString("utf8");
    if (input.length > 1024) throw failure("INVALID_INPUT");
  }
  const { policy, confirmation } = JSON.parse(input);
  writeInitialBackupRetention(setupDatabasePath, policy, confirmation);
}
