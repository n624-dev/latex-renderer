import {
  readMenuAnswer,
  interrupted,
  alignColumns,
  writeMenuLine,
} from "../../packages/server-setup-core/src/terminal-picker.mjs";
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
      ).catch((error) => {
        if (error !== interrupted) throw error;
      })) ?? undefined
    );
  };
}

export function reviewText(title, rows, columns = process.stdout.columns) {
  const lines = [];
  const io = { columns, write: (line) => lines.push(line) };
  writeMenuLine(io, title);
  for (const row of alignColumns(rows)) writeMenuLine(io, "  " + row);
  return lines.join("\n");
}
export function reviewContent(title, content, columns) {
  return reviewText(
    title,
    content
      .trimEnd()
      .split("\n")
      .map((line) => [line]),
    columns,
  );
}
export function applyPrompt() {
  return terminalMessages(terminalSetupLocale()).applyQuestion + " [y/N] ";
}
