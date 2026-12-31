import type { RelayInput, RelayResult } from "./relay-https-change.mjs";
import type { choose as hostChoose } from "./server-host-cui.mjs";
type Run = (input: RelayInput) => Promise<RelayResult>;
export const setupRelay: Run;
export function relayCommand(
  args: string[],
  print: (text: string) => void,
  run?: Run,
  review?: () => Promise<string | undefined>,
): Promise<number>;
export function relayMenu(
  io: Parameters<typeof hostChoose>[0],
  choose: typeof hostChoose,
  run?: Run,
): Promise<void>;
