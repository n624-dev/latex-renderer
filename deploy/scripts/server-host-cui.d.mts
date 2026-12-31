import type { runServerSetupCui } from "./server-setup-cui.mjs";

export function setupTerminal(
  input: import("node:stream").Readable,
  output: import("node:stream").Writable,
  questions: import("node:stream").Writable,
  controller: AbortController,
): {
  picker: import("../../packages/server-setup-core/src/terminal-picker.mjs").MenuTerminal;
  question: (prompt: string) => Promise<string>;
};
type Terminal = Parameters<typeof runServerSetupCui>[1];
export interface HostOperations {
  ingressPolicy?: import("./server-setup-web.mjs").SetupIngressPolicy;
  notifications?(input: unknown): Promise<unknown>;
  diagnostics(): Promise<unknown>;
  recovery(): Promise<unknown>;
  agent(action: string, origin?: string): Promise<unknown>;
  local(action: string, input?: unknown): Promise<unknown>;
}
export function hostChoices(): string[];
export function offerAgent(
  io: Terminal,
  operations: Pick<HostOperations, "agent">,
): Promise<void>;
export function runHostChoice(
  io: Terminal,
  operations: HostOperations,
  index: number,
): Promise<void>;
export function choose(
  io: Terminal,
  options: string[],
  label: string,
  words?: readonly string[],
): Promise<number>;
export function passwordInput(io: Terminal): Promise<string>;
