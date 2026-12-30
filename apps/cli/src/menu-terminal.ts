import { createInterface } from "node:readline/promises";
import { stripVTControlCharacters } from "node:util";

export function terminalText(value: string) {
  return stripVTControlCharacters(value).replace(
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
    " ",
  );
}

export interface MenuTerminal {
  readonly columns?: number;
  write: (line: string) => void;
  // undefined = back, null = end of input.
  ask: () => Promise<string | undefined | null>;
}

// Count wide glyphs conservatively. Keep long paths and IDs intact when
// possible, and never discard the end of a confirmation target.
export function writeMenuLine(
  io: Pick<MenuTerminal, "write" | "columns">,
  value: string,
) {
  const width = Math.max(2, io.columns || 80);
  let line = "";
  let used = 0;
  let boundary = 0;
  let before = 0;
  for (const char of terminalText(value)) {
    const cells =
      /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Extended_Pictographic}\u3000-\u303f\uff01-\uff60]/u.test(
        char,
      )
        ? 2
        : 1;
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
export const menuTerminal: MenuTerminal = {
  get columns() {
    return process.stdout.columns || Infinity;
  },
  write: (line) => process.stdout.write(line + "\n"),
  async ask() {
    const input = process.stdin;
    const line = createInterface({
      input,
      output: process.stdout,
      terminal: true,
      historySize: 0,
      escapeCodeTimeout: 150,
    });
    const cancel = new AbortController();
    const back = () => cancel.abort();
    const onKey = (_text: string, key: { name?: string }) => {
      if (key.name === "escape") back();
    };
    input.prependListener("keypress", onKey);
    line.on("SIGINT", back);
    line.on("close", () => cancel.abort("end"));
    try {
      return await line.question("> ", { signal: cancel.signal });
    } catch (error) {
      if (!cancel.signal.aborted) throw error;
      process.stdout.write("\n");
      return cancel.signal.reason === "end" ? null : undefined;
    } finally {
      input.off("keypress", onKey);
      line.close();
    }
  },
};
