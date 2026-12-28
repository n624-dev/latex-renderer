// Readable terminal output for results that the CLIs otherwise print as JSON.
// Names and codes stay untranslated. Scripts should use the JSON output.
import { stripVTControlCharacters } from "node:util";

const isRecord = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isScalar = (value) => typeof value !== "object" || value === null;

// Values can come from users of the server, so they must not reach the
// terminal as escape sequences, extra lines or reordered text.
export function terminalText(value) {
  if (value === null || value === undefined || value === "") return "-";
  const text = isScalar(value) ? String(value) : JSON.stringify(value);
  return stripVTControlCharacters(text)
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ")
    .replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "");
}

const wide =
  /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|\p{Script=Han}|\p{Emoji_Presentation}/gu;
const emoji = /\p{RGI_Emoji}/gv;
export function terminalWidth(text) {
  // Count each emoji sequence as two cells before removing its joiners.
  const visible = stripVTControlCharacters(text)
    .replace(emoji, "  ")
    .replace(/[\p{Mark}\p{Cf}]/gu, "");
  return [...visible].length + (visible.match(wide)?.length ?? 0);
}

let graphemes;
function* wrapParts(token) {
  if (token.search(wide) === -1 && token.search(emoji) === -1) {
    yield token;
    return;
  }
  graphemes ??= new Intl.Segmenter("und", { granularity: "grapheme" });
  let ascii = "";
  for (const { segment } of graphemes.segment(token)) {
    if (/^[\x21-\x7e]$/u.test(segment)) {
      ascii += segment;
      continue;
    }
    if (ascii) yield ascii;
    ascii = "";
    yield segment;
  }
  if (ascii) yield ascii;
}

// Keep explicit line breaks and indentation. Break long CJK runs between characters, never in the middle of a flag or an identifier.
// Redirected output has no width. Leave its lines whole for other programs.
export function wrapTerminal(text, columns) {
  if (!Number.isFinite(columns) || columns < 1) return text;
  return text
    .split("\n")
    .map((line) => {
      if (terminalWidth(line) <= columns) return line;
      const indent = line.match(/^ */)[0];
      const lines = [];
      let current = indent;
      for (const token of line.trimStart().split(/( +)/)) {
        if (terminalWidth(current + token) <= columns) {
          current += token;
          continue;
        }
        // Break mixed runs such as a Japanese suffix attached to an option
        // without splitting the ASCII option itself.
        for (const segment of wrapParts(token)) {
          if (
            current !== indent &&
            terminalWidth(current + segment) > columns
          ) {
            lines.push(current.trimEnd());
            current = indent;
          }
          if (segment.trim() || current !== indent) current += segment;
        }
      }
      if (current.trim()) lines.push(current.trimEnd());
      return lines.join("\n");
    })
    .join("\n");
}

function table(rows, indent) {
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const cells = [
    columns.map(terminalText),
    ...rows.map((row) => columns.map((name) => terminalText(row[name]))),
  ];
  const widths = columns.map((_, index) =>
    cells.reduce((most, row) => Math.max(most, terminalWidth(row[index])), 0),
  );
  return cells.map((row) =>
    (
      indent +
      row
        .map(
          (cell, index) =>
            cell + " ".repeat(widths[index] - terminalWidth(cell)),
        )
        .join("  ")
    ).trimEnd(),
  );
}

function lines(value, indent) {
  if (Array.isArray(value)) {
    if (value.length > 0 && value.every((item) => isRecord(item)))
      return table(value, indent);
    return value.map((item) => `${indent}- ${terminalText(item)}`);
  }
  if (!isRecord(value)) return [indent + terminalText(value)];
  return Object.entries(value).flatMap(([name, item]) => {
    const label = indent + terminalText(name) + ":";
    if (isScalar(item)) return [`${label} ${terminalText(item)}`];
    const nested = lines(item, indent + "  ");
    return nested.length > 0 ? [label, ...nested] : [`${label} -`];
  });
}

export function textView(value) {
  return lines(value, "").join("\n") + "\n";
}
