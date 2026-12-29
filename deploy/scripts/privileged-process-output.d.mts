import type { ChildProcessByStdio } from "node:child_process";
import type { Writable, Readable } from "node:stream";
export const applyPreparationExitCode: 75;
export function waitPrivilegedProcess(
  child: ChildProcessByStdio<Writable, Readable, Readable>,
  append: (chunk: string) => Promise<void>,
): Promise<{ code: number | null; stderr: string; logError: unknown }>;
export function ingressStatusRelay(
  busy: () => boolean,
  compatible: (signal: AbortSignal) => Promise<boolean>,
  invoke: (
    request: { verb: "ingress-status"; nonce: string },
    signal: AbortSignal,
  ) => Promise<unknown>,
): (request: {
  method: string;
  url: string;
  headers: Record<string, string>;
}) => Promise<string | null>;
export function observeHelper(
  child: Pick<
    ChildProcessByStdio<Writable, Readable, Readable>,
    "stdout" | "stderr"
  > & {
    once(event: "error", listener: (error: Error) => void): void;
    once(event: "close", listener: (code: number | null) => void): void;
  },
  signal: AbortSignal,
): Promise<string | null>;
