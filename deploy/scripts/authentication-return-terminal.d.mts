import type { EventEmitter } from "node:events";
import type { Readable } from "node:stream";
import type { AuthenticationReturnReview } from "./authentication-change.mjs";
import type { createOidcRecoveryServer } from "./oidc-recovery-server.mjs";
import type {
  returnSetupAuthentication,
  returnSetupRetainedOidc,
} from "./server-setup-operations.mjs";

export interface AuthenticationReturnMessages {
  choice(policy: string, retained: string): string;
  owner(): string;
  pairing(): string;
  approve(
    kind: AuthenticationReturnReview["kind"],
    mode: AuthenticationReturnReview["authMode"],
    word: string,
  ): string;
}

export interface AuthenticationReturnTerminalHost {
  euid(): number | undefined;
  signals: Pick<EventEmitter, "on" | "off">;
  openTerminal(): {
    input: Readable & {
      isTTY: boolean;
      isRaw: boolean;
      setRawMode(mode: boolean): void;
    };
    write(line: string): void;
    close(): void;
  };
  createOidcRecoveryServer: typeof createOidcRecoveryServer;
  returnSetupAuthentication: typeof returnSetupAuthentication;
  returnSetupRetainedOidc: typeof returnSetupRetainedOidc;
}

export function runAuthenticationReturnTerminal(
  messages: AuthenticationReturnMessages,
  host?: AuthenticationReturnTerminalHost,
): Promise<boolean>;

export const openTerminal: AuthenticationReturnTerminalHost["openTerminal"];
