export interface AuditLabels {
  actions: Record<string, string>;
  text: Record<string, string>;
}
export const auditChoices = [
  "succeeded",
  "failed",
  "in_progress",
  "no_result",
] as const;
export interface AuditEntry {
  id: string;
  created_at: string;
  actor_type: string;
  actor_id?: string | null;
  action: string;
  target_type: string;
  target_id: string;
  result: string;
  actor_name?: string | null;
  target_name?: string | null;
  outcome?: string;
  metadata_json?: string;
  backupFailure?: "data_growth";
  completion?: {
    result: string;
    created_at: string;
    metadata_json?: string;
    backupFailure?: "data_growth";
  };
}

export function auditVersionName(entry: AuditEntry) {
  try {
    const data = JSON.parse(
      entry.completion?.metadata_json ?? entry.metadata_json ?? "{}",
    ) as Record<string, unknown>;
    return [data.fromVersion, data.toVersion]
      .flatMap((value) =>
        typeof value === "string" && value
          ? [
              entry.target_type === "application_update" &&
              !value.startsWith("v")
                ? "v" + value
                : value,
            ]
          : [],
      )
      .join(" → ");
  } catch {
    return "";
  }
}

function failedBackupGrowth(entry: AuditEntry) {
  if (
    entry.action !== "backup.create_requested" ||
    entry.outcome !== "failed" ||
    entry.target_type !== "system" ||
    typeof entry.target_id !== "string" ||
    !/^backup_create_[a-f0-9]{32}$/.test(entry.target_id)
  )
    return false;

  const completion: unknown = entry.completion;
  if (completion === undefined)
    return entry.result === "failed" && entry.backupFailure === "data_growth";

  // Only the completion can supply the reason for a grouped request.
  return (
    entry.result === "requested" &&
    entry.backupFailure === undefined &&
    typeof completion === "object" &&
    completion !== null &&
    "result" in completion &&
    completion.result === "failed" &&
    "backupFailure" in completion &&
    completion.backupFailure === "data_growth" &&
    "action" in completion &&
    completion.action === entry.action &&
    (!("outcome" in completion) || completion.outcome === "failed") &&
    (!("target_type" in completion) ||
      completion.target_type === entry.target_type) &&
    (!("target_id" in completion) || completion.target_id === entry.target_id)
  );
}

export function describeAudit(
  entry: AuditEntry,
  labels: AuditLabels,
  showBackupFailure = true,
) {
  const t = (key: string) =>
    Object.hasOwn(labels.text, key) ? (labels.text[key] ?? key) : key;
  const raw = entry.completion?.result ?? entry.result;
  const outcome =
    entry.outcome ??
    (raw === "success" || raw === "succeeded"
      ? "succeeded"
      : raw === "requested"
        ? "no_result"
        : raw === "canceled"
          ? "canceled"
          : ["failed", "failure", "rejected", "timeout"].includes(raw)
            ? "failed"
            : raw);
  const action =
    entry.action === "auth.login" && outcome === "succeeded"
      ? t("signedIn")
      : Object.hasOwn(labels.actions, entry.action)
        ? (labels.actions[entry.action] ?? entry.action)
        : entry.action.replace(/[._-]+/g, " ");
  const deleted = (type: string) =>
    t(
      type === "user" || type === "oauth"
        ? "deletedUser"
        : type === "service_account"
          ? "deletedAccount"
          : type === "api_key" || type === "admin_key"
            ? "deletedKey"
            : "deletedItem",
    );
  function actor() {
    if (entry.actor_type === "system") return t("server");
    if (entry.actor_type === "local")
      return t("local") + (entry.actor_id ? " (" + entry.actor_id + ")" : "");
    if (entry.actor_type === "password") return t("unknown");
    if (entry.actor_type === "external") return t("applicant");
    return (
      entry.actor_name ||
      (entry.actor_name === null
        ? deleted(entry.actor_type)
        : (entry.actor_id ?? entry.actor_type))
    );
  }
  function target() {
    if (entry.target_type === "user" && entry.target_id === "unmatched")
      return t("unknown");
    if (entry.action.startsWith("backup.")) return t("backup");
    if (entry.target_type === "sign-in-request") return t("applicant");
    if (entry.target_type === "application_update")
      return (
        auditVersionName(entry) ||
        (/^v?\d+\./.test(entry.target_id) ? entry.target_id : t("application"))
      );
    if (entry.target_type === "tex_environment")
      return auditVersionName(entry) || t("tex");
    if (entry.target_type === "system" && entry.target_id === "maintenance")
      return t("maintenance");
    if (entry.target_type === "system" && entry.target_id === "worker")
      return t("server");
    return (
      entry.target_name ??
      (entry.target_name === null
        ? deleted(entry.target_type)
        : entry.target_id)
    );
  }
  const reason = ["rejected", "timeout"].includes(raw)
    ? t(raw)
    : showBackupFailure && failedBackupGrowth(entry)
      ? labels.text.backupFailureDataGrowth
      : undefined;
  return {
    action,
    outcome,
    result: t(outcome) + (reason ? " (" + reason + ")" : ""),
    actor: actor(),
    target: target(),
  };
}
export function auditActionOptions(labels: AuditLabels, locale: string) {
  return Object.entries(labels.actions).sort(([, a], [, b]) =>
    a.localeCompare(b, locale),
  );
}
