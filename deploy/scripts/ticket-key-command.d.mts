import type { TicketRequest, TicketResult } from "./ticket-key-change.mjs";
type Run = (input: TicketRequest) => Promise<TicketResult>;
export const setupTickets: Run;
export function ticketCommand(
  args: string[],
  print: (message: string) => void,
  run?: Run,
  review?: () => Promise<string | undefined>,
  io?: import("../../packages/server-setup-core/src/terminal-picker.mjs").MenuTerminal,
): Promise<number>;
export function ticketMenu(
  io: {
    print: (message: string) => void;
    ask: (question: string) => Promise<string>;
  },
  choose: () => Promise<number>,
  run?: Run,
): Promise<void>;
