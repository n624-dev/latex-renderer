import type { terminalMessages } from "./terminal-messages.mjs";
type Messages = ReturnType<typeof terminalMessages>;
export function terminalHelp(t: Messages): {
  styleTitle(title: string): string;
  styleUsage(text: string): string;
  styleSubcommandTerm(text: string): string;
  styleSubcommandDescription(text: string): string;
  styleOptionDescription(text: string): string;
  displayWidth(text: string): number;
  boxWrap(text: string, columns: number): string;
  formatItem(term: string, width: number, description: string): string;
};
export function parserDiagnostic(
  message: string,
  t: Messages,
  command?: string,
): string;
