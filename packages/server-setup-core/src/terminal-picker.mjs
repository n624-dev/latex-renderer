import process from "node:process";
import { terminalWidth } from "./text-view.mjs";

import { createInterface } from "node:readline/promises";
import { stripVTControlCharacters } from "node:util";

export function terminalText(value) {
  return stripVTControlCharacters(value).replace(
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
    " ",
  );
}

// Count wide glyphs conservatively. Keep long paths and IDs intact when
// possible, and never discard the end of a confirmation target.
export function writeMenuLine(io, value) {
  const width = Math.max(2, io.columns || 80);
  let line = "";
  let used = 0;
  let boundary = 0;
  let before = 0;
  for (const char of terminalText(value)) {
    const cells = terminalWidth(char);
    while (used + cells > width) {
      io.write(line.slice(0, boundary || line.length));
      line = boundary ? line.slice(boundary) : "";
      used = boundary ? used - before : 0;
      boundary = 0;
    }
    line += char;
    used += cells;
    if (char === " ") {
      boundary = line.length;
      before = used;
    }
  }
  io.write(line);
}

// Release raw mode between questions, particularly while a command owns SIGINT.
export function terminalIO(input = process.stdin, output = process.stdout) {
  return {
    get columns() {
      return output.columns || Infinity;
    },
    write: (line) => output.write(line + "\n"),
    ask: (selection) => readMenuAnswer(input, output, selection),
  };
}
export async function confirmTerminal(io, question) {
  writeMenuLine(io, question + " [y/N]");
  return (await io.ask()) === "y";
}
export async function readMenuAnswer(input, output, selection, prompt = "> ") {
  const line = createInterface({
    input,
    output,
    terminal: true,
    historySize: 0,
    escapeCodeTimeout: 150,
  });
  const cancel = new globalThis.AbortController();
  const back = () => cancel.abort();
  const onKey = (_text, key) => {
    if (key.name === "escape") back();
    if (selection && !line.line && (key.name === "up" || key.name === "down")) {
      line.setPrompt(selection(key.name === "up" ? -1 : 1));
      line.prompt(true);
    }
  };
  input.prependListener("keypress", onKey);
  line.on("SIGINT", back);
  line.on("close", () => cancel.abort("end"));
  try {
    return await line.question(selection?.(0) ?? prompt, {
      signal: cancel.signal,
    });
  } catch (error) {
    if (!cancel.signal.aborted) throw error;
    output.write("\n");
    return cancel.signal.reason === "end" ? null : undefined;
  } finally {
    input.off("keypress", onKey);
    line.close();
  }
}
export async function chooseTerminal(io, title, items, backLabel) {
  const write = (line) => writeMenuLine(io, line);
  for (;;) {
    write(title);
    items.forEach((item, i) => write(String(i + 1) + ". " + item));
    write("0. " + backLabel);
    let selected = 0;
    const answer = await io.ask((step) => {
      selected = (selected + step + items.length) % items.length;
      const prompt = "↑ ↓ Enter [" + (selected + 1) + "] ";
      const label = terminalText(items[selected] ?? "");
      const width = io.columns || 80;
      if (terminalWidth(prompt) + 2 > width) return "[" + (selected + 1) + "] ";
      return (
        prompt +
        (terminalWidth(prompt + label) + 3 < width ? label + " " : "") +
        "> "
      );
    });
    if (answer == null) return answer;
    const value = answer.trim();
    if (value === "") return selected;
    if (value === "0") return undefined;
    if (/^[1-9]\d*$/.test(value) && Number(value) <= items.length)
      return Number(value) - 1;
  }
}
