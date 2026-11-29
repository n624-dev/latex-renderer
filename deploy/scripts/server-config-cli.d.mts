import type { Readable } from "node:stream";
import type { ServerSetupReview } from "../../packages/server-setup-core/src/index.mjs";
export function setupApprovalId(key: Buffer, binding: unknown): string;
export function assertSetupApproval(expected: string, actual: string): void;
export function parseServerConfigArgs(args: string[]): {
  action: string;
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
    machineIdentity: () => string | Promise<string>;
    freshInstallationBinding?: (
      candidate: ServerSetupReview,
      initialState: unknown,
    ) => unknown;
    initialState?: (...args: unknown[]) => unknown;
    prepare?: (...args: unknown[]) => unknown;
    finish?: (release: string) => unknown;
  },
  io: {
    input: Readable & { isTTY?: boolean };
    output: (result: Record<string, unknown>) => void;
  },
): Promise<number>;
