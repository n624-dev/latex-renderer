import type { AuthenticationReturnTerminalHost } from "./authentication-return-terminal.mjs";
import type { HostnameReview } from "./server-setup-initial-host.mjs";
import type { ConfirmDestination } from "./public-address-return-store.mjs";
export type HostnameCommand = Readonly<
  | { operation: "publish"; publicOrigin: string }
  | { operation: "consume" | "recover" }
>;
export interface HostnameTerminal {
  signal: AbortSignal;
  check(): void;
  approve(review: HostnameReview): Promise<string>;
  ready(
    this: void,
    input: {
      committed: boolean;
      origin: string;
      generation: string;
      expiresAt: number;
      accessScope: string;
      methods: string[];
    },
  ): void;
  confirm: ConfirmDestination;
  checkCommit(): void;
}
export type HostnameTerminalHost = Pick<
  AuthenticationReturnTerminalHost,
  "signals" | "openTerminal" | "euid"
> & {
  runInstalledHostname(
    command: HostnameCommand,
    terminal: HostnameTerminal,
  ): Promise<{
    installed?: boolean;
    recovered?: boolean;
    committed?: boolean;
    rolledBack?: boolean;
    audit?: "recorded" | "failed";
  }>;
};
export function runHostnameTerminal(
  operation: string,
  host?: HostnameTerminalHost,
): Promise<{ status: string; audit?: "failed" }>;
