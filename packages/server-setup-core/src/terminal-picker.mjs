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
  // Isolate RTL runs only after stripping input controls and splitting lines.
  const emit = (line) =>
    io.write(
      line
        .trimEnd()
        .replace(
          /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]+/gu,
          "\u2067$&\u2069",
        ),
    );
  const width = Math.max(2, io.columns || 80);
  let line = "";
  let used = 0;
  let boundary = 0;
  let before = 0;
  for (const char of terminalText(value)) {
    const cells = terminalWidth(char);
    while (used + cells > width) {
      emit(line.slice(0, boundary || line.length));
      line = boundary ? line.slice(boundary) : "";
      used = boundary ? used - before : 0;
      boundary = 0;
    }
    line += char;
    used += cells;
    // Break Japanese clauses at the comma before splitting a long run.
    if (char === " " || char === "、") {
      boundary = line.length;
      before = used;
    }
  }
  emit(line);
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
export function actionQuestion(label, locale) {
  const action = terminalText(label)
    .trim()
    .replace(/[.。]$/u, "");
  if (/[?？]$/u.test(action)) return action;
  if (locale === "ja") {
    if (action.endsWith("紐付ける")) return action.slice(0, -1) + "ますか？";
    return action.replace(/(?:する|します)$/u, "") + "しますか？";
  }
  if (locale === "zh-CN") return action + "吗？";
  if (locale === "es") return "¿" + action + "?";
  return action + (locale === "fr" ? " ?" : "?");
}
export async function confirmTerminal(io, question, navigate = false) {
  writeMenuLine(io, question ? question + " [y/N]" : "[y/N]");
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
    ...(date.getFullYear() === new Date().getFullYear()
      ? {}
      : { year: "numeric" }),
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
  // Preserve the primary name, even when only the other cells distinguish it.
  const columns = widths
    .map((_, i) => i)
    .filter(
      (i) =>
        i === 0 ||
        safe.length === 1 ||
        safe.some((row) => row[i] !== safe[0][i]),
    );
  return safe.map((row) =>
    columns
      .map((i) => {
        const text = row[i] ?? "";
        return text + " ".repeat(widths[i] - terminalWidth(text));
      })
      .join("  ")
      .trimEnd(),
  );
}

// Empty rows separate groups without changing the shared label width.
export function writeReviewFields(io, rows) {
  const width = Math.max(2, io.columns || 80);
  const labelWidth = Math.max(
    0,
    ...rows.map(([label]) => terminalWidth(label ?? "")),
  );
  const stacked = width <= 40 || labelWidth + 8 >= width;
  for (const [label, value] of rows) {
    if (label === undefined) {
      io.write("");
      continue;
    }
    if (value === undefined) {
      writeMenuLine(io, "  " + label);
      continue;
    }
    const prefix = "  " + terminalText(label);
    if (stacked) writeMenuLine(io, prefix);
    const offset = stacked ? Math.min(4, width - 2) : labelWidth + 4;
    const indent = " ".repeat(Math.max(0, offset));
    let start = stacked
      ? indent
      : prefix + " ".repeat(labelWidth - terminalWidth(label) + 2);
    writeMenuLine(
      {
        columns: width - offset,
        write(line) {
          io.write((start + line).trimEnd());
          start = indent;
        },
      },
      value,
    );
  }
}

// Compare what the reader can see, including minute precision and sanitization.
export function targetRows(entries, locale) {
  const groups = new Map();
  const data = entries.map(
    ({
      id,
      name,
      date = "",
      person = false,
      context = "",
      before = [],
      annotation = "",
      details = [],
    }) => {
      const title =
        terminalText(name).trim() || terminalMessages(locale).untitled;
      const when = terminalText(localDate(date, locale));
      const key = JSON.stringify([
        title.normalize("NFKC").replace(/\s+/gu, " "),
        person
          ? terminalText(context)
              .trim()
              .normalize("NFKC")
              .toLowerCase()
              .replace(/\s+/gu, " ")
          : when,
      ]);
      if (!groups.has(key)) groups.set(key, new Set());
      const ids = groups.get(key);
      ids.add(id);
      return {
        title,
        annotation: terminalText(annotation),
        when,
        context: terminalText(context),
        ids,
        person,
        id,
        before,
        details,
      };
    },
  );
  // Pad missing fields before comparing column values across the page.
  const leading = Math.max(0, ...data.map((row) => row.before.length));
  const trailing = Math.max(0, ...data.map((row) => row.details.length));
  const targets = [];
  const titles = [];
  const rows = data.map(
    ({
      title,
      when,
      context,
      ids,
      person,
      id,
      before,
      details,
      annotation,
    }) => {
      let suffix = "";
      if (ids.size > 1) {
        let size = person ? id.length : 6;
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
      titles.push(title + suffix);
      // Revision numbers and access warnings matter even on a one-item page.
      const label = annotation ? title + "  " + annotation : title;
      if (data.length === 1) return [label, when];
      return [
        label,
        ...Array.from({ length: leading }, (_, i) => before[i] ?? ""),
        when,
        ...Array.from({ length: trailing }, (_, i) => details[i] ?? ""),
        suffix.trim(),
      ];
    },
  );
  return { labels: alignColumns(rows), targets, titles };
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
