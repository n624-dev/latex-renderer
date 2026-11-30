import type { ServerSetupSessionHost } from "../../packages/server-setup-core/src/index.mjs";
import type { SetupBackupRetention } from "./server-setup-backup.mjs";
export function startServerSetupWeb(
  host: ServerSetupSessionHost,
  options?: {
    lifetimeMs?: number;
    idleMs?: number;
    listenAddress?: string;
    allowedNetworks?: string[];
    acknowledgePlaintextLan?: boolean;
    interfaces?: ReturnType<typeof import("node:os").networkInterfaces>;
    backupRetention?: SetupBackupRetention;
  },
): Promise<
  Readonly<{
    origin: string;
    bootstrapUrl: string;
    close(): void;
    closed: Promise<void>;
  }>
>;
