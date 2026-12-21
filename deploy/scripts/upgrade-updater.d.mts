import type { UpdaterSlots } from "./updater-slots.mjs";
import type { downloadPublishedRelease } from "./managed-release.mjs";
export function runBootstrap(
  slots: UpdaterSlots,
  args: string[],
  options?: {
    download?: typeof downloadPublishedRelease;
    check?: (slot: string, candidate: string | null) => Promise<void>;
    systemctl?: (...args: string[]) => void;
    run?: (verb: string) => Promise<void>;
  },
): Promise<string>;
