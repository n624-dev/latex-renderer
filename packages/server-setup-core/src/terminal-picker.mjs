import { formatTerminal, terminalMessages } from "./terminal-messages.mjs";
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
export const interrupted = new Error("SIGINT");
export const menuBack = new Error("back");
export function terminalIO(
  input = process.stdin,
  output = process.stdout,
  signal,
) {
  let inputRows;
  return {
    get inputRows() {
      return inputRows;
    },
    get columns() {
      return output.columns || 80;
    },
    get rows() {
      return output.rows || 24;
    },
    redraw(height) {
      if (height) output.write("\r\x1b[" + height + "A\x1b[J");
    },
    write: (line) => output.write(line + "\n"),
    ask(selection) {
      inputRows = undefined;
      return readMenuAnswer(
        input,
        output,
        selection,
        undefined,
        signal,
        (rows) => {
          inputRows = rows;
        },
      );
    },
  };
}
export async function confirmTerminal(io, question, navigate = false) {
  writeMenuLine(io, question + " [y/N]");
  const answer = await io.ask();
  if (navigate && answer === undefined) throw menuBack;
  return answer === "y";
}
export async function readMenuAnswer(
  input,
  output,
  selection,
  prompt = "> ",
  signal,
  measure,
) {
  if (input.readableEnded || input.destroyed) return null;
  if (signal?.aborted) throw interrupted;
  const wasRaw = input.isRaw;
  const line = createInterface({
    input,
    output,
    terminal: true,
    historySize: 0,
    escapeCodeTimeout: 150,
  });
  const cancel = new globalThis.AbortController();
  const back = () => cancel.abort(menuBack);
  const interrupt = () => cancel.abort(interrupted);
  const end = () => cancel.abort("end");
  let failure;
  const failed = (error) => {
    failure = error;
    cancel.abort();
  };
  line.on("error", failed);
  output.on("error", failed);
  const onKey = (_text, key) => {
    if (key.name === "escape") back();
    if (
      measure &&
      selection &&
      ["return", "enter"].includes(key.name) &&
      line.cursor === line.line.length
    ) {
      // Readline includes the prompt, edits and wrapped wide characters.
      measure(line.getCursorPos().rows + 1);
    }
    if (
      !cancel.signal.aborted &&
      selection &&
      !line.line &&
      (key.name === "up" || key.name === "down")
    ) {
      try {
        line.setPrompt(selection(key.name === "up" ? -1 : 1));
        line.prompt(true);
      } catch (error) {
        failed(error);
      }
    }
  };
  input.prependListener("keypress", onKey);
  line.on("SIGINT", interrupt);
  line.on("close", end);
  // Abort before readline submits a partially typed line on EOF.
  input.prependListener("end", end);
  input.on("close", end);
  signal?.addEventListener("abort", interrupt);
  try {
    return await line.question(selection?.(0) ?? prompt, {
      signal: cancel.signal,
    });
  } catch (error) {
    if (!cancel.signal.aborted) throw error;
    if (failure) throw failure;
    output.write("\n");
    if (cancel.signal.reason === interrupted) throw interrupted;
    return cancel.signal.reason === "end" ? null : undefined;
  } finally {
    signal?.removeEventListener("abort", interrupt);
    input.off("end", end);
    input.off("close", end);
    output.off("error", failed);
    input.off("keypress", onKey);
    line.close();
    if (wasRaw && !input.isRaw) input.setRawMode(true);
  }
}

export function localDate(value, locale) {
  if (!value || !Number.isFinite(Date.parse(value))) return value;
  const date = new Date(value);
  const day = date.toLocaleDateString(locale, {
    month: "short",
    day: "numeric",
  });
  return (
    day +
    " " +
    date.toLocaleTimeString(locale, {
      hourCycle: "h23",
      hour: "2-digit",
      minute: "2-digit",
    })
  );
}

export function alignColumns(rows) {
  const widths = [];
  const safe = rows.map((row) =>
    row.map((value, i) => {
      const text = terminalText(value);
      widths[i] = Math.max(widths[i] ?? 0, terminalWidth(text));
      return text;
    }),
  );
  return safe.map((row) =>
    row
      .map((text, i) => text + " ".repeat(widths[i] - terminalWidth(text)))
      .join("  ")
      .trimEnd(),
  );
}

// Compare what the reader can see, including minute precision and sanitization.
export function targetRows(entries, locale) {
  const groups = new Map();
  const data = entries.map(
    ({ id, name, date = "", context = "", before = [], details = [] }) => {
      const title =
        terminalText(name).trim() || terminalMessages(locale).untitled;
      const when = terminalText(localDate(date, locale));
      const key = JSON.stringify([
        title.normalize("NFKC").replace(/\s+/gu, " "),
        when,
      ]);
      if (!groups.has(key)) groups.set(key, new Set());
      const ids = groups.get(key);
      ids.add(id);
      return {
        title,
        when,
        context: terminalText(context),
        ids,
        id,
        before,
        details,
      };
    },
  );
  const targets = [];
  const rows = data.map(
    ({ title, when, context, ids, id, before, details }) => {
      let suffix = "";
      if (ids.size > 1) {
        let size = 6;
        while (
          size < id.length &&
          [...ids].some(
            (other) => other !== id && other.slice(-size) === id.slice(-size),
          )
        )
          size++;
        suffix = " [" + id.slice(-size) + "]";
      }
      const info = [context, when]
        .filter(Boolean)
        .join(locale === "ja" ? "、" : ", ");
      const stamp = !info
        ? ""
        : locale === "ja"
          ? "（" + info + "）"
          : " (" + info + ")";
      targets.push(title + stamp + suffix);
      return [title, ...before, when, ...details, suffix.trim()];
    },
  );
  return { labels: alignColumns(rows), targets };
}

function wrap(value, columns) {
  const lines = [];
  writeMenuLine({ columns, write: (line) => lines.push(line) }, value);
  return lines;
}

export async function chooseTerminal(
  io,
  title,
  items,
  backLabel,
  locale = "en",
  aliases = [],
  backFirst = false,
) {
  const hint = formatTerminal(terminalMessages(locale).pickKeys, {
    keys: "↑↓",
  });
  const options = [...items, backLabel];
  const digits = String(items.length).length;
  let selected = backFirst ? items.length : 0;
  let start = 0;
  let height = 0;
  function draw(step) {
    selected = (selected + step + options.length) % options.length;
    const width = Math.max(2, io.columns || 80);
    const limit = Math.max(1, (io.rows || Infinity) - 1);
    let head = [...wrap(title, width), ""];
    let foot = ["", ...wrap(hint, width)];
    if (head.length + foot.length + 1 > limit) {
      head = head.slice(0, 1);
      foot = [];
    }
    if (limit === 1) head = [];
    function row(i) {
      const number = String(i === items.length ? 0 : i + 1).padStart(digits);
      const prefix = (i === selected ? "> " : "  ") + number + ". ";
      return wrap(prefix + options[i], width);
    }
    if (step < 0 && selected === items.length) start = 0;
    start = Math.min(start, selected);
    const body = row(selected);
    // Keep the selected identity intact, even on a very small terminal.
    if (body.length + head.length + foot.length > limit) foot = [];
    if (body.length + head.length > limit) head = [];
    const space = limit - head.length - foot.length;
    let first = selected;
    while (first > start) {
      const prev = row(first - 1);
      if (prev.length + body.length > space) break;
      body.unshift(...prev);
      first--;
    }
    start = first;
    for (let i = selected + 1; i < options.length; i++) {
      const next = row(i);
      if (body.length + next.length > space) break;
      body.push(...next);
    }
    const lines = [...head, ...body, ...foot];
    if (height) io.redraw?.(height);
    lines.forEach((line) => io.write(line));
    height = lines.length;
  }
  for (;;) {
    draw(0);
    const answer = await io.ask((step) => {
      if (step) draw(step);
      return "";
    });
    if (answer == null) return answer;
    const value = answer.trim();
    if (!value) return selected === items.length ? undefined : selected;
    if (value === "0") return undefined;
    if (/^[1-9]\d*$/.test(value) && Number(value) <= items.length)
      return Number(value) - 1;
    if (aliases.length) {
      const index = aliases.findIndex((alias, i) =>
        [alias, items[i]].some((v) => v?.toLowerCase() === value.toLowerCase()),
      );
      if (index >= 0) return index;
    }
    if (io.inputRows !== undefined) {
      height += io.inputRows;
      continue;
    }
    // Selection uses an empty readline prompt. Enter advances one row
    // beyond the cursor, including the pending wrap at the right margin.
    const width = Math.max(2, io.columns || 80);
    let column = 0;
    height++;
    for (const ch of answer) {
      const cells = ch === "\t" ? 8 - (column % 8) : terminalWidth(ch);
      if (column + cells > width) {
        height++;
        column = 0;
      }
      column += cells;
      if (column >= width) {
        height += Math.floor(column / width);
        column %= width;
      }
    }
  }
}
