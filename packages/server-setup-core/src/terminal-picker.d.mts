import type { Readable, Writable } from "node:stream";
export interface MenuTerminal {
  readonly columns?: number;
  write: (line: string) => void;
  // undefined = back, null = end of input.
  ask: (
    selection?: (step: number) => string,
  ) => Promise<string | undefined | null>;
}

export function terminalText(value: string): string;
export function writeMenuLine(
  io: Pick<MenuTerminal, "write" | "columns">,
  value: string,
): void;
export function readMenuAnswer(
  input: Readable,
  output: Writable,
  selection?: (step: number) => string,
  prompt?: string,
): Promise<string | null | undefined>;
export function terminalIO(
  input?: Readable,
  output?: Writable & { columns?: number },
): MenuTerminal;
export function chooseTerminal(
  io: MenuTerminal,
  title: string,
  items: readonly string[],
  backLabel: string,
): Promise<number | null | undefined>;
export function confirmTerminal(
  io: MenuTerminal,
  question: string,
): Promise<boolean>;
