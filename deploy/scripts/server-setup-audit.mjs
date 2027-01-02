// Records host setting changes in the same audit log as the Admin API.
// The write runs as the application user, like the other setup writes.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { setupSettingsDiff } from "../../packages/server-setup-core/src/index.mjs";
import { isMainModule } from "./is-main-module.mjs";
import { runServerSetupChild } from "./server-setup-child.mjs";
import { setupDatabasePath } from "./server-setup-state.mjs";

const actions = ["server.settings.applied", "server.settings.recovered"];
// Below the input limit of runServerSetupChild.
const maximumBytes = 24 * 1024;
// These mean that the reviewed change was rejected before it started.
const rejected = ["STALE_APPROVAL", "SETTINGS_CHANGED", "RECOVERY_REQUIRED"];

function invokingUid(value = process.env.SUDO_UID) {
  return /^(?:0|[1-9][0-9]{0,9})$/.test(value ?? "") ? Number(value) : null;
}

/** Holds setting names and values from the review, which has no secret fields.
 * Credential files appear only by name. */
export function setupChangeAudit(
  { scope, candidate, reviewed, reason },
  error,
) {
  const changes = setupSettingsDiff(
    reviewed.current,
    candidate,
    reviewed.overrides,
  ).map(({ name, before, after }) => ({ name, before, after }));
  const metadata = {
    scope,
    reason: reason ?? null,
    invokedByUid: invokingUid(),
    changes,
    credentialChanges: reviewed.credentialChanges ?? [],
    ...(error
      ? { errorCode: error.setupCode ?? error.code ?? "OPERATION_FAILED" }
      : {}),
  };
  if (Buffer.byteLength(JSON.stringify(metadata)) > maximumBytes)
    metadata.changes = changes.map(({ name }) => ({ name }));
  return {
    action: "server.settings.applied",
    result: error ? "failure" : "success",
    metadata,
  };
}

export function ingressPolicyAudit(action, before, after, result) {
  return {
    action: "server.settings.applied",
    result,
    metadata: {
      scope: "ingress",
      invokedByUid: invokingUid(),
      reason: null,
      changes: [{ name: "ingress.management", before, after }],
      policyAction: action,
      credentialChanges: [],
    },
  };
}

export function setupRecoveryAudit(scope, committed) {
  return {
    action: "server.settings.recovered",
    result: "success",
    metadata: {
      scope,
      invokedByUid: invokingUid(),
      outcome: committed ? "applied" : "restored",
    },
  };
}

export function writeSetupAudit(databasePath, { action, result, metadata }) {
  if (
    !actions.includes(action) ||
    !["success", "failure"].includes(result) ||
    metadata === null ||
    typeof metadata !== "object"
  )
    throw new Error("Invalid setup audit entry");
  const url = pathToFileURL(databasePath);
  url.search = "?mode=rw";
  const db = new DatabaseSync(url.href, { timeout: 5000 });
  try {
    db.exec("PRAGMA trusted_schema=OFF");
    db.prepare(
      `INSERT INTO audit_logs(id,actor_type,actor_id,action,target_type,target_id,result,metadata_json,created_at)
       VALUES (?,'local','server-setup',?,'system','server-settings',?,?,?)`,
    ).run(
      "audit_" + randomUUID().replaceAll("-", ""),
      action,
      result,
      JSON.stringify(metadata),
      new Date().toISOString(),
    );
  } finally {
    db.close();
  }
}

/** The host change is already final here, so a failed write is reported and
 * never undoes or fails the change. */
export async function recordSetupAudit(entry, run = runServerSetupChild) {
  try {
    await run(
      "/usr/sbin/runuser",
      [
        "-u",
        "latex-renderer",
        "--",
        "/usr/local/bin/node",
        import.meta.filename,
      ],
      JSON.stringify(entry),
      { timeoutMs: 10_000 },
    );
    return "recorded";
  } catch {
    return "failed";
  }
}

export async function auditSetupChange(
  change,
  operation,
  record = recordSetupAudit,
) {
  let result;
  try {
    result = await operation();
  } catch (error) {
    if (
      !rejected.includes(error.code) &&
      (await record(setupChangeAudit(change, error))) === "failed"
    )
      error.audit = "failed";
    throw error;
  }
  if (change.reviewed.unchanged) return result;
  return { ...result, audit: await record(setupChangeAudit(change)) };
}

export async function auditSetupRecovery(
  scope,
  operation,
  { committed, record = recordSetupAudit } = {},
) {
  const result = await operation();
  if (!result.recovered) return result;
  return {
    ...result,
    audit: await record(
      setupRecoveryAudit(scope, committed ?? result.committed === true),
    ),
  };
}

if (isMainModule(import.meta.url)) {
  if (!process.geteuid?.()) throw new Error("Expected the application user");
  process.umask(0o007);
  let input = "";
  for await (const chunk of process.stdin) {
    input += chunk.toString("utf8");
    if (input.length > 32 * 1024) throw new Error("Invalid setup audit entry");
  }
  writeSetupAudit(setupDatabasePath, JSON.parse(input));
}
