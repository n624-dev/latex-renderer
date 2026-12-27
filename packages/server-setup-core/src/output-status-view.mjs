export function outputModeLabel(mode) {
  return modes[mode] ?? "outputUnselected";
}

const modes = {
  auto: "auto",
  "ext4-volume": "ext4-volume",
  "project-quota": "project-quota",
  "zfs-quota": "zfs-quota",
  "btrfs-quota": "btrfs-quota",
  "external-storage": "external-storage",
  tmpfs: "outputTmpfs",
  monitoring: "monitoring",
};
const protection = {
  full: "full",
  partial: "partial",
  "monitoring-only": "monitoring-only",
};
const checks = {
  verified: "outputCheck-verified",
  failed: "outputCheck-failed",
  pending: "outputCheck-pending",
  monitoring: "outputCheck-monitoring",
};

const reasons = {
  "backend-unavailable": "outputUnavailable",
  "preparation-required": "outputPrepare",
  "no-automatic-backend": "outputNoBackend",
  "automatic-alternative": "outputAlternative",
  "limits-lost": "outputLimitsLost",
  "probe-failed": "outputProbe",
};

export function outputWarning(status, text) {
  if (status.effectiveMode === "monitoring")
    return text("outputMonitoringWarning");
  if (status.backend === "pending" && status.configuredMode === "auto")
    return text("outputAutomaticWarning");
  if (status.warning && !["tmpfs", "pending"].includes(status.backend))
    return text("outputLiveMonitoring");
  return "";
}

export function outputStatusRows(status, text, formatBytes, initial = false) {
  return outputStatusFields(status, text, formatBytes, initial).map(
    ([label, ...values]) => [label, values.join(", ")],
  );
}

export function outputStatusFields(status, text, formatBytes, initial = false) {
  const reason =
    status.reasonCode || status.fallbackReason
      ? [
          [
            text("outputReason"),
            text(reasons[status.reasonCode] ?? "outputUnavailable"),
          ],
        ]
      : [];
  // The install review already lists the chosen mode. Only a refusal or fallback needs another row.
  if (initial) return reason;
  const limit = (enabled) =>
    text(enabled ? "outputEnforced" : "outputUnenforced");
  const shared = (value) =>
    value ? [String(value), text("outputSharedStorage")] : [];
  const { result, at } = status.lastVerification;
  return [
    [text("outputConfigured"), text(outputModeLabel(status.configuredMode))],
    [text("outputEffective"), text(outputModeLabel(status.effectiveMode))],
    [text("outputFilesystem"), status.filesystem ?? text("outputUnselected")],
    [
      text("outputBytes"),
      limit(status.byteLimitEffective),
      ...shared(
        status.storageByteLimit && formatBytes(Number(status.storageByteLimit)),
      ),
    ],
    [
      text("outputFiles"),
      status.fileCountLimitEffective ? text("outputInodeBudget") : limit(false),
      ...shared(status.storageObjectLimit),
    ],
    [text("outputProtection"), text(protection[status.protection])],
    [text("outputVerification"), text(checks[result]), ...(at ? [at] : [])],
    ...reason,
  ];
}
