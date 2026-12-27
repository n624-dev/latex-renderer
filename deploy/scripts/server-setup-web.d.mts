import type { ServerSetupSessionHost } from "../../packages/server-setup-core/src/index.mjs";
import type { SetupBackupRetention } from "./server-setup-backup.mjs";
export function startServerSetupWeb(
  host: ServerSetupSessionHost,
  options?: {
    lifetimeMs?: number;
    terms?: (provider: unknown, issuerId: string) => Promise<string>;
    prerequisites?: Record<string, number | string | boolean>;
    openHost?: (
      section: string,
    ) => ServerSetupSessionHost | Promise<ServerSetupSessionHost>;
    dashboard?: {
      setupOverview(review: unknown): Promise<Record<string, unknown>>;
      setupOwners(): unknown[] | Promise<unknown[]>;
      setupPoints(): Promise<unknown>;
      setupTerms(provider: unknown, issuerId: string): Promise<string>;
      setupRelay?(input: Record<string, string>): Promise<unknown>;
      setupNotifications?(input: unknown): Promise<unknown>;
      setupTickets?(input: Record<string, string>): Promise<unknown>;
      setupAction(action: string, value: string): Promise<void>;
    };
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
