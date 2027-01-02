import {
  fontDeferralLabels,
  fontUpdateViewLimit,
  fontUpdateViewSchema,
  confirmedFontPreferences,
  type FontPreferences,
  type FontUpdateView,
} from "@latex-renderer/contracts/font-supply";
import { AppError } from "@latex-renderer/shared";
import { formatTerminal } from "../../../packages/server-setup-core/src/terminal-messages.mjs";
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
          "External font downloads are off by default. You can still add local files when downloads are off.",
        fontSaved: "Saved settings",
        fontWeeklyOwners:
          "Fonts owned by regular users are excluded from weekly updates.",
        fontAuthorization:
          "An administrator allows downloads from the source. The owner enables the target and weekly normal updates.",
        fontSafety:
          "Safety checks run automatically. Pinned versions and pauses after restore stay in place.",
        fontRetirementCheck:
          "Old versions stay protected for 30 days after the last reference is removed.",
        fontArchiveCheck:
          "The server checks that backup creation, inspection and publication are complete and that the backup process has finished reading fonts. The same archive must pass verification in the current generation.",
        fontDelivery:
          "The server does not wait for the upload to finish before removing old versions. Upload failures still trigger notifications.",
        fontSaveOnly: "Saving these settings won’t start updates.",
        details: "Details",
        fontActive: "Active version",
        fontLastGood: "Last good version",
        fontUpdateTarget: "Update target",
        fontPinned: "Version pinned",
        fontRecentTargets:
          "Up to {count} update targets are shown, newest first.",
        fontHistoryLimit: "up to {count} latest entries",
        reason: "Reason",
        fontFixedCollection: "Removing old versions (fixed value)",
        fontLastDeferral: "Reason for last deferral",
        fontCheckedAt: "Checked at (UTC)",
        fontLegacyWriters:
          "Could not confirm that earlier backups had finished",
        fontWriters:
          "Could not confirm that every backup protects files it uses from deletion",
        fontUploadProtection:
          "Could not confirm that the backup had finished reading the fonts",
        fontExclusion:
          "The server could not ensure that no other task would use the files during deletion",
        fontRunRecord:
          "Could not confirm that the backup was created and that the same archive passed verification",
        fontLease: "Could not check which files backups were using",
        fontBackupRunning: "A backup was running at the time of the check",
        fontUnknownReason: "Reason unknown",
        fontRetired: "This version was removed, so you can’t roll back to it",
        fontStorageChanged: "Interrupted because the storage location changed",
        fontCapacity: "Storage used / limit / remaining",
        enabled: "Enabled",
        disabled: "Disabled",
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

export const fontSaveHelp = [
  fontLabels.fontSaveOnly,
  fontLabels.fontAuthorization,
  fontLabels.fontWeeklyOwners,
];
export const fontUpdateHelp = [
  fontLabels.fontUpdatesOff,
  fontLabels.fontAuthorization,
  fontLabels.fontWeeklyOwners,
  fontLabels.fontSafety,
  fontLabels.fontRetirementCheck,
  fontLabels.fontArchiveCheck,
  fontLabels.fontDelivery,
];
const limit = { count: String(fontUpdateViewLimit) };

function savedSettings(
  configured: FontUpdateView["targets"][number]["configured"],
) {
  const a = fontLabels;
  const flag = (enabled: boolean) => (enabled ? a.enabled : a.disabled);
  return {
    [a.fontUpdateTarget]: flag(configured.enabled),
    [a.fontWeekly]: flag(configured.normalUpdates),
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
    [fontLabels.details]: fontSaveHelp,
    ...(data.fontsourcePaused
      ? { [fontLabels.status]: fontsourceLabels.fontsourcePaused }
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
  const limitedHistory = `${a.texHistory} (${formatTerminal(a.fontHistoryLimit, limit)})`;
  return {
    [a.details]: [
      ...fontUpdateHelp,
      ...(view.truncated ? [formatTerminal(a.fontRecentTargets, limit)] : []),
    ],
    ...(view.fontsourcePaused
      ? { [fontLabels.status]: fontsourceLabels.fontsourcePaused }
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
            [a.fontActive]: activeRevision,
            [a.fontLastGood]: lastGoodRevision,
            ...(retirement ? { [a.fontFixedCollection]: a.disabled } : {}),
            ...(retirement?.lastDeferral
              ? {
                  [a.fontLastDeferral]:
                    a[fontDeferralLabels[retirement.lastDeferral.reason]],
                  [a.fontCheckedAt]: retirement.lastDeferral.checkedAt,
                }
              : {}),
            [historyTruncated ? limitedHistory : a.texHistory]: history.map(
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
          },
        ],
      ),
    ),
    [a.notifications]: "n624-latex admin notifications list",
  };
}
