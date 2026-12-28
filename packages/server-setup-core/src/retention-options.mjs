// The order is the existing environment, database and wire encoding.
export const projectModes = Object.freeze([
  "timed",
  "final",
  "individual",
  "latest",
  "all",
]);
export const projectModeLabels = {
  timed: "timedOutputs",
  final: "finalOnly",
  latest: "latestSuccess",
  all: "allSuccesses",
  individual: "individualOutputs",
};
const pinning = Object.freeze(["deny", "allow"]);
const labels = { ...projectModeLabels, deny: "storageNo", allow: "storageYes" };

export function retentionOptions(name) {
  switch (name) {
    case "allow_project_artifact_pinning":
    case "ALLOW_PROJECT_ARTIFACT_PINNING":
    case "operator.allowProjectArtifactPinning":
      return pinning;
    case "project_output_mode":
    case "PROJECT_OUTPUT_MODE":
    case "operator.projectOutputMode":
      return projectModes;
  }
}
export function retentionCode(name, word) {
  const options = retentionOptions(name);
  const index = options?.indexOf(word) ?? -1;
  return index < 0 ? undefined : index + (options === projectModes ? 1 : 0);
}
export function retentionWord(name, value, translate) {
  const options = retentionOptions(name);
  if (!options || value == null) return;
  const word = options.includes(value)
    ? value
    : Number.isInteger(value) ||
        (options === pinning && typeof value === "boolean") ||
        (typeof value === "string" && /^[0-5]$/.test(value))
      ? options[Number(value) - (options === projectModes ? 1 : 0)]
      : undefined;
  if (word) return translate ? translate(labels[word]) : word;
}

// Translate only known value fields. Keep reason text, IDs and unrelated counts intact.
export function readableRetentionRow(
  row,
  translate,
  name = row.key ?? row.name ?? row.environment,
) {
  const options = retentionOptions(name);
  if (!options) return row;
  const readable = { ...row };
  for (const key of ["minimum", "maximum", "unit"]) delete readable[key];
  if ("type" in readable) readable.type = options.join("|");
  for (const key of [
    "value",
    "fallback",
    "host",
    "hostValue",
    "override",
    "effective",
    "default",
    "before",
    "after",
    "currentValue",
    "proposedValue",
    "oldValue",
    "newValue",
    "oldOverride",
    "newOverride",
    "inherited",
  ]) {
    if (readable[key] != null)
      readable[key] = retentionWord(name, readable[key], translate) ?? "—";
  }
  return readable;
}

// Historical events may use the scoped preview or the system setting shape.
export function retentionAudit(entry, translate) {
  if (
    !entry ||
    ![
      "system.config_updated",
      "system.config.reset",
      "server.settings.applied",
    ].includes(entry.action)
  )
    return;
  let metadata;
  try {
    metadata = entry.metadata ?? JSON.parse(entry.metadata_json ?? "{}");
  } catch {
    return;
  }
  if (!metadata || typeof metadata !== "object") return;
  const server = entry.action === "server.settings.applied";
  const changes = server
    ? Array.isArray(metadata.changes)
      ? metadata.changes
      : []
    : [metadata];
  const transitions = [];
  const rows = changes.map((change) => {
    const name = server ? change?.name : entry.target_id;
    if (!retentionOptions(name)) return change;
    const row = readableRetentionRow(change, translate, name);
    const before = row.before ?? row.oldValue ?? row.currentValue;
    const after = row.after ?? row.newValue ?? row.proposedValue;
    if (after != null) transitions.push({ name, before, after });
    return row;
  });
  if (!transitions.length) return;
  const data = server ? { ...metadata, changes: rows } : rows[0];
  return { transitions, data };
}
