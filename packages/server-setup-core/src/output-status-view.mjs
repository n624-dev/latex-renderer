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

export function outputStatusRows(status, text) {
  const limit = (enabled) =>
    text(enabled ? "outputEnforced" : "outputUnenforced");
  const shared = (value) =>
    value ? `${value} · ${text("outputSharedStorage")}` : null;
  const { result, at } = status.lastVerification;
  return [
    [text("outputConfigured"), text(outputModeLabel(status.configuredMode))],
    [text("outputEffective"), text(outputModeLabel(status.effectiveMode))],
    [text("outputFilesystem"), status.filesystem ?? text("outputUnselected")],
    [
      text("outputBytes"),
      [
        limit(status.byteLimitEffective),
        shared(status.storageByteLimit && `${status.storageByteLimit} B`),
      ]
        .filter(Boolean)
        .join(" · "),
    ],
    [
      text("outputFiles"),
      [
        status.fileCountLimitEffective
          ? text("outputInodeBudget")
          : limit(false),
        shared(status.storageObjectLimit),
      ]
        .filter(Boolean)
        .join(" · "),
    ],
    [text("outputProtection"), text(protection[status.protection])],
    [
      text("outputVerification"),
      [text(checks[result]), at].filter(Boolean).join(" · "),
    ],
    ...(status.fallbackReason
      ? [[text("outputReason"), status.fallbackReason]]
      : []),
  ];
}
