import type { RelayInput, RelayResult } from "./relay-https-change.mjs";
type Run = (input: RelayInput) => Promise<RelayResult>;
export const setupRelay: Run;
export function relayCommand(
  args: string[],
  print: (text: string) => void,
  run?: Run,
): Promise<number>;
export function relayMenu(
  io: { ask(prompt: string): Promise<string>; print(text: string): void },
  choose: () => Promise<number>,
  run?: Run,
): Promise<void>;
