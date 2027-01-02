import type { Readable, Writable } from "node:stream";
export const interrupted: Error;
export const menuBack: Error;
export interface MenuTerminal {
  readonly rows?: number;
  readonly inputRows?: number;
  redraw?: (height: number) => void;
  readonly columns?: number;
  write: (line: string) => void;
  // undefined = back, null = end of input, Ctrl+C rejects with interrupted.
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
  signal?: AbortSignal,
): Promise<string | null | undefined>;
export function terminalIO(
  input?: Readable,
  output?: Writable & { columns?: number },
  signal?: AbortSignal,
): MenuTerminal;
export function chooseTerminal(
  io: MenuTerminal,
  title: string,
  items: readonly string[],
  backLabel: string,
  locale?: string,
  aliases?: readonly string[],
  backFirst?: boolean,
): Promise<number | null | undefined>;
export function actionQuestion(label: string, locale: string): string;
export function confirmTerminal(
  io: MenuTerminal,
  question: string,
  navigate?: boolean,
): Promise<boolean>;

export type TargetRow = {
  id: string;
  name: string;
  date?: string;
  person?: boolean;
  context?: string;
  before?: string[];
  annotation?: string;
  details?: string[];
};
export function targetRows(
  entries: TargetRow[],
  locale: string,
): { labels: string[]; targets: string[]; titles: string[] };
export function writeReviewFields(
  io: Pick<MenuTerminal, "write" | "columns">,
  rows: string[][],
): void;
export function localDate(value: string, locale: string): string;
export function alignColumns(rows: string[][]): string[];
