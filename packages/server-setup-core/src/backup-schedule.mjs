import {
  BACKUP_SCHEDULE_KEY,
  parseEnvironmentFile,
} from "./production-profile.mjs";

export { BACKUP_SCHEDULE_KEY };
export const DEFAULT_BACKUP_SCHEDULE = "daily";
export const BACKUP_CALENDARS = Object.freeze({
  daily: "*-*-* 02:15:00",
  "every-12-hours": "*-*-* 02,14:15:00",
  weekly: "Sun *-*-* 02:15:00",
});

export function validateBackupSchedule(value) {
  if (typeof value !== "string" || !Object.hasOwn(BACKUP_CALENDARS, value))
    throw new Error("Invalid backup schedule preset");
  return value;
}

export function importBackupSchedule(contents) {
  const value = parseEnvironmentFile(contents).get(BACKUP_SCHEDULE_KEY);
  return value === undefined ? undefined : validateBackupSchedule(value);
}

export function backupScheduleChanged(before, after) {
  const effective = (contents) =>
    importBackupSchedule(contents) ?? DEFAULT_BACKUP_SCHEDULE;
  return effective(before) !== effective(after);
}
