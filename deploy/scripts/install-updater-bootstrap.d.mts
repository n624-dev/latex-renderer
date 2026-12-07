import type { UpdaterSlots } from "./updater-slots.mjs";

export function installUpdaterBootstrap(
  source: string,
  slots: UpdaterSlots,
  prepareHost: () => Promise<void>,
): Promise<string>;
