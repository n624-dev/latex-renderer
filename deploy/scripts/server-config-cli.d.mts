import type { Readable, Writable } from "node:stream";
import type { AuthenticationReturnMessages } from "./authentication-return-terminal.mjs";
import type { ServerSetupReview } from "../../packages/server-setup-core/src/index.mjs";
export function setupApprovalId(key: Buffer, binding: unknown): string;
export function assertSetupApproval(expected: string, actual: string): void;
export function parseServerConfigArgs(args: string[]): {
  action: string;
  operation?: string;
  values?: Record<string, string | string[] | boolean>;
  name?: string;
};
export function runServerConfigCommand(
  args: string[],
  context: {
    authorized: boolean;
    invokingUid: number;
    state: () => unknown;
    installed: (release: string) => unknown;
    hostname?: (release: string, operation: string) => Promise<unknown>;
    authenticationReturn?: (
      release: string,
      messages: AuthenticationReturnMessages,
    ) => Promise<boolean>;
    ingress?: (release: string) => unknown;
    machineIdentity: () => string | Promise<string>;
    freshInstallationBinding?: (
      candidate: ServerSetupReview,
      initialState: unknown,
    ) => unknown;
    initialState?: (...args: unknown[]) => unknown;
    prepare?: (...args: unknown[]) => unknown;
    finish?: (release: string) => unknown;
    applyPublished?: (release: string, request: never) => unknown;
  },
  io: {
    input: Readable & { isTTY?: boolean; isRaw?: boolean };
    stdout?: Writable & { isTTY?: boolean };
    terminal?: Writable & { isTTY?: boolean };
    /** `text` is the readable form, present when the caller asked for it. */
    output: (result: Record<string, unknown>, text?: string) => void;
  },
): Promise<number>;
export function runPublishedInitial(
  context: unknown,
  api: unknown,
  release: string,
  request: unknown,
): Promise<Record<string, unknown>>;
export function publishedInitialResult(
  result: Record<string, unknown>,
): Record<string, unknown>;
