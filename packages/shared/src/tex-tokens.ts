export interface TexToken {
  value: string;
  offset: number;
  line: number;
  leading: boolean;
}

function inlineVerbatim(command: string, scanFiles: boolean) {
  if (command === "\\verb") return /\*?([^\s])[^\r\n]*?\1/y;
  if (!scanFiles) return;
  if (command === "\\mintinline")
    return /(?:\[[^\]\r\n]*\])?\{[^{}\r\n]+\}([^\s{])[^\r\n]*?\1/y;
  if (command === "\\Verb" || command === "\\lstinline")
    return /\*?(?:\[[^\]\r\n]*\])?([^\s{])[^\r\n]*?\1/y;
}

// Keep saved entrypoint inspection's original token rules. A file scan also
// skips listing environments and records files produced by the document.
export function texTokens(
  source: string,
  fileScan?: {
    maxTokens: number;
    onFileContents: (name: string, offset: number) => void;
  },
) {
  const pattern =
    /%[^\r\n]*|\\(?:[A-Za-z@]+|[^\r\n])|\r\n|[\r\n{}[\]]|[^\S\r\n]+|[^\\%{}[\]\s]+/g;
  const tokens: TexToken[] = [];
  let line = 1;
  let leading = true;
  for (let match = pattern.exec(source); match; match = pattern.exec(source)) {
    const value = match[0];
    if (value.startsWith("\r") || value === "\n") {
      line++;
      leading = true;
      continue;
    }
    if (value.startsWith("%") || /^\s+$/.test(value)) continue;
    const verb = inlineVerbatim(value, fileScan !== undefined);
    if (verb) {
      verb.lastIndex = pattern.lastIndex;
      if (verb.exec(source)) {
        pattern.lastIndex = verb.lastIndex;
        leading = false;
        continue;
      }
    }
    if (value === "\\begin") {
      const begin = fileScan
        ? /(?:\s|%[^\r\n]*[\r\n])*\{(verbatim\*?|(?:B|L)?Verbatim\*?|lstlisting\*?|minted\*?|comment|filecontents\*?|alltt|tcolorboxlisting|tcblisting|VerbatimOut|SaveVerbatim)\}/y
        : /\s*\{(verbatim\*?|Verbatim\*?|lstlisting|minted)\}/y;
      begin.lastIndex = pattern.lastIndex;
      const environment = begin.exec(source)?.[1];
      if (environment) {
        if (environment.startsWith("filecontents")) {
          const argument = /\s*(?:\[[^\]]*\]\s*)?\{([^{}]+)\}/y;
          argument.lastIndex = begin.lastIndex;
          const name = argument.exec(source)?.[1];
          if (name) fileScan?.onFileContents(name, match.index);
        }
        const marker = "\\end{" + environment + "}";
        const end = source.indexOf(marker, begin.lastIndex);
        const next = end === -1 ? source.length : end + marker.length;
        line +=
          source.slice(pattern.lastIndex, next).match(/\r\n|\r|\n/g)?.length ??
          0;
        pattern.lastIndex = next;
        leading = false;
        continue;
      }
    }
    if (fileScan && tokens.length >= fileScan.maxTokens)
      throw new RangeError("Too many TeX tokens");
    tokens.push({ value, offset: match.index, line, leading });
    leading = false;
  }
  return tokens;
}

// Return the closer, or the end of the sample for an incomplete group.
export function groupEnd(
  tokens: readonly TexToken[],
  start: number,
  close: "}" | "]",
) {
  let braces = 0;
  for (let index = start + 1; index < tokens.length; index++) {
    const value = tokens[index]?.value;
    if (braces === 0 && value === close) return index;
    if (value === "{") braces++;
    if (value === "}" && braces > 0) braces--;
  }
  return tokens.length;
}
