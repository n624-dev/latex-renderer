import type { RendererOutputStatus } from "../../../deploy/scripts/renderer-output-settings.mjs";

export type OutputMessage =
  | "auto"
  | "ext4-volume"
  | "project-quota"
  | "zfs-quota"
  | "btrfs-quota"
  | "external-storage"
  | "monitoring"
  | "outputTmpfs"
  | "outputUnselected"
  | "outputEnforced"
  | "outputUnenforced"
  | "outputConfigured"
  | "outputEffective"
  | "outputFilesystem"
  | "outputBytes"
  | "outputFiles"
  | "outputInodeBudget"
  | "outputProtection"
  | "full"
  | "partial"
  | "monitoring-only"
  | "outputVerification"
  | "outputCheck-verified"
  | "outputCheck-failed"
  | "outputCheck-pending"
  | "outputCheck-monitoring"
  | "outputUnavailable"
  | "outputPrepare"
  | "outputNoBackend"
  | "outputAlternative"
  | "outputLimitsLost"
  | "outputProbe"
  | "outputReason"
  | "outputSharedStorage";
export function outputModeLabel(mode: string | null): string;
export function outputStatusFields(
  status: RendererOutputStatus,
  text: (key: OutputMessage) => string,
  formatBytes: (bytes: number) => string,
  initial?: boolean,
): [label: string, value: string, detail?: string, sharedLimitLabel?: string][];
export function outputWarning(
  status: RendererOutputStatus,
  text: (
    key:
      | "outputMonitoringWarning"
      | "outputAutomaticWarning"
      | "outputLiveMonitoring",
  ) => string,
): string;
export function outputStatusRows(
  status: RendererOutputStatus,
  text: (key: OutputMessage) => string,
  formatBytes: (bytes: number) => string,
  initial?: boolean,
): [string, string][];
