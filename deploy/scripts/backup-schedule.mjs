import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import {
  BACKUP_CALENDARS,
  DEFAULT_BACKUP_SCHEDULE,
  importBackupSchedule,
} from "../../packages/server-setup-core/src/backup-schedule.mjs";
import { ServerInstallStore } from "./server-install-store.mjs";

export const backupTimer = "latex-renderer-backup.timer";
const directory = `/etc/systemd/system/${backupTimer}.d`;
const slot = {
  path: `${directory}/50-latex-renderer-schedule.conf`,
  gid: 0,
  mode: 0o644,
  maximum: 1024,
};
const store = new ServerInstallStore(directory, {});
const render = (preset) =>
  `[Timer]\nOnCalendar=\nOnCalendar=${BACKUP_CALENDARS[preset]}\n`;

export async function readBackupSchedule() {
  const config = await store.read(slot, { allowMissingParents: true });
  if (config === null) return DEFAULT_BACKUP_SCHEDULE;
  return (
    Object.keys(BACKUP_CALENDARS).find((preset) => render(preset) === config) ??
    "custom"
  );
}

export async function prepareBackupSchedule(contents, run) {
  const preset = importBackupSchedule(contents);
  const config = preset === undefined ? null : render(preset);
  const directoryMissing = (await store.parents(slot.path, true)) === false;
  if (config !== null) {
    if (directoryMissing) await mkdir(directory, { mode: 0o755 });
    await store.sync(dirname(directory));
  }
  if (config !== null || !directoryMissing) await store.write(slot, config);
  // Reload re-arms waiting timers and preserves their activation state.
  run("daemon-reload");
}
