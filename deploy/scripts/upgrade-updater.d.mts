import type { UpdaterSlots } from "./updater-slots.mjs";
import type { downloadPublishedRelease } from "./managed-release.mjs";
export function runBootstrap(
  slots: UpdaterSlots,
  args: string[],
  options?: {
    download?: typeof downloadPublishedRelease;
    check?: (
      slot: string,
      candidate: string | null,
      reconciling: boolean,
    ) => Promise<boolean | void>;
    systemctl?: (...args: string[]) => string;
    run?: (verb: string) => Promise<void>;
  },
): Promise<string>;

export function controller(
  slot: string,
  candidate: string | null,
  reconciling?: boolean,
  read?: (options: { full: true }) => Promise<unknown>,
  systemctl?: (...args: string[]) => string,
  cwd?: (path: string) => Promise<string>,
): Promise<boolean>;
