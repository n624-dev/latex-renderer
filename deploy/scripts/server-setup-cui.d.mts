import type { ServerSetupSessionHost } from "../../packages/server-setup-core/src/index.mjs";
import type { SetupBackupRetention } from "./server-setup-backup.mjs";
export function runDeliveryCui(
  run: typeof import("./setup-notifications.mjs").setupNotifications,
  io: Parameters<typeof runServerSetupCui>[1],
): Promise<void>;
export function runSetupBackupCui(
  retention: SetupBackupRetention,
  io: Pick<Parameters<typeof runServerSetupCui>[1], "ask" | "print">,
): Promise<void>;
export function runServerSetupCui(
  host: ServerSetupSessionHost,
  io: {
    picker?: import("../../packages/server-setup-core/src/terminal-picker.mjs").MenuTerminal;
    interfaces?: unknown;
    columns?: number;
    askSecret?(prompt: string): Promise<string>;
    readFile?(path: string, maximum: number): Promise<string>;
    ask(this: void, prompt: string): Promise<string>;
    print(this: void, message: string): void;
  },
  operations?: import("./server-host-cui.mjs").HostOperations,
  finish?: () => Promise<void>,
): Promise<{ applied: boolean }>;
