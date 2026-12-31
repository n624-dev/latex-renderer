import { readMenuAnswer } from "../../packages/server-setup-core/src/terminal-picker.mjs";
import {
  terminalMessages,
  formatTerminal,
} from "../../packages/server-setup-core/src/terminal-messages.mjs";
import { wrapTerminal } from "../../packages/server-setup-core/src/text-view.mjs";
import { terminalSetupLocale } from "./setup-messages.mjs";

export function reviewTerminal(input = process.stdin, output = process.stdout) {
  if (!input?.isTTY || input.isRaw || !output?.isTTY) return;
  return async (archive) => {
    const t = terminalMessages(terminalSetupLocale());
    const question =
      archive === undefined
        ? t.applyQuestion + " [y/N]"
        : formatTerminal(t.confirmSetup, { word: archive });
    return (
      (await readMenuAnswer(
        input,
        output,
        undefined,
        wrapTerminal(question, output.columns) + " ",
      )) ?? undefined
    );
  };
}
