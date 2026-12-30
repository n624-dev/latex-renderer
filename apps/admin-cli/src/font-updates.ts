import {
  fontDeferralLabels,
  fontUpdateViewSchema,
  confirmedFontPreferences,
  type FontPreferences,
  type FontUpdateView,
} from "@latex-renderer/contracts/font-supply";
import { AppError } from "@latex-renderer/shared";
import { adminLabels, locale } from "./terminal.js";
import { fontsourceLabels } from "./system-status.js";

export const fontLabels =
  locale === "en"
    ? {
        fontPreferences: "Save your font update preferences",
        fontWeekly: "Weekly normal updates",
        fontConflict: "Cannot save. Check your font updates again.",
        fontUpdates: "Check your font updates",
        fontUpdatesOff:
          "Sources are not configured. Downloads, updates, activation and automatic repair are disabled. Readiness and available updates are unknown.",
        fontSaved: "Saved settings",
        fontPinned: "Version pinned",
        fontRecent: "Only the newest entries are shown.",
        reason: "Reason",
        fontCollection: "Version retirement",
        fontLastDeferral: "Reason for last deferral",
        fontCheckedAt: "Checked at (UTC)",
        fontLegacyWriters: "Could not confirm that older writers had stopped",
        fontWriters: "Could not confirm that all writers used the shared lock",
        fontUploadProtection:
          "Could not verify protection through upload completion",
        fontExclusion: "Could not secure the lock",
        fontRunRecord: "Could not confirm completion from the run record",
        fontLease: "Could not verify backup leases",
        fontBackupRunning: "A backup was running at the time of the check",
        fontUnknownReason: "Reason unknown",
        fontRetired: "This version was removed, so you can’t roll back to it",
        fontStorageChanged: "Interrupted because the storage location changed",
        fontCapacity: "Storage used / limit / remaining",
        enabled: "Enabled",
        disabled: "Disabled",
        normalTexUpdates: "Normal automatic updates",
        securityTexUpdates: "Security automatic updates",
        texHistory: "Operation history",
        applyAutomatically: "Apply automatically",
        texUpdateManual: "Manual",
        running: "Running",
        failed: "Failed",
        succeeded: "Succeeded",
        notifications: "Notifications",
        target: "Target",
        type: "Type",
        status: "Status",
        systemStatusInvalid: "Could not read system status.",
      }
    : adminLabels;

function savedSettings(
  configured: FontUpdateView["targets"][number]["configured"],
) {
  const a = fontLabels;
  const flag = (enabled: boolean) => (enabled ? a.enabled : a.disabled);
  return {
    [a.status]: flag(configured.enabled),
    [a.normalTexUpdates]: flag(configured.normalUpdates),
    [a.securityTexUpdates]: flag(configured.securityUpdates),
    [a.fontPinned]: flag(configured.pinned),
  };
}

export function fontPreferencesOutput(
  input: unknown,
  expected: FontPreferences,
  text: boolean,
) {
  const data = confirmedFontPreferences(input, expected);
  if (!data)
    throw new AppError(
      "INVALID_ADMIN_RESPONSE",
      fontLabels.systemStatusInvalid,
      502,
    );
  if (!text) return data;
  return {
    [fontLabels.status]: fontLabels.fontUpdatesOff,
    ...(data.fontsourcePaused
      ? { Fontsource: fontsourceLabels.fontsourcePaused }
      : {}),
    [fontLabels.target]: `#${data.id} r${data.revision}`,
    [fontLabels.fontSaved]: savedSettings(data.configured),
  };
}

export function fontUpdatesOutput(input: unknown, text: boolean) {
  const result = fontUpdateViewSchema.safeParse(input);
  const a = fontLabels;
  if (!result.success)
    throw new AppError("INVALID_ADMIN_RESPONSE", a.systemStatusInvalid, 502);
  const view = result.data;
  if (!text) return view;
  const { usedBytes, limitBytes, remainingBytes } = view.capacity;
  return {
    [a.status]: a.fontUpdatesOff,
    ...(view.fontsourcePaused
      ? { Fontsource: fontsourceLabels.fontsourcePaused }
      : {}),
    [a.fontCapacity]: `${usedBytes} / ${limitBytes} / ${remainingBytes} B`,
    [a.target]: Object.fromEntries(
      view.targets.map(
        ({
          id,
          provider,
          revision,
          configured,
          retirement,
          history,
          historyTruncated,
          activeRevision,
          lastGoodRevision,
        }) => [
          `#${id} ${provider} r${revision}`,
          {
            [a.fontSaved]: savedSettings(configured),
            activeRevision,
            lastGoodRevision,
            ...(retirement ? { [a.fontCollection]: a.disabled } : {}),
            ...(retirement?.lastDeferral
              ? {
                  [a.fontLastDeferral]:
                    a[fontDeferralLabels[retirement.lastDeferral.reason]],
                  [a.fontCheckedAt]: retirement.lastDeferral.checkedAt,
                }
              : {}),
            [a.texHistory]: history.map(
              ({
                type,
                status,
                startedAt,
                finishedAt,
                role,
                failure,
                retired,
                cancellationReason,
              }) => ({
                startedAt,
                finishedAt,
                [a.type]:
                  type === "apply" ? a.texUpdateManual : a.applyAutomatically,
                [a.status]: a[status],
                role: retired ? a.fontRetired : role,
                failure,
                ...(cancellationReason
                  ? { [a.reason]: a.fontStorageChanged }
                  : {}),
              }),
            ),
            ...(historyTruncated ? { "+": a.fontRecent } : {}),
          },
        ],
      ),
    ),
    ...(view.truncated ? { "+": a.fontRecent } : {}),
    [a.notifications]: "n624-latex admin notifications list",
  };
}
