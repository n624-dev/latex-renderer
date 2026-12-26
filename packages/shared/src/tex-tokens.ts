export interface TexToken {
  value: string;
  offset: number;
  line: number;
  leading: boolean;
}

// These searches read each character a fixed number of times, so a source with
// many unfinished commands cannot make a scan slow. Call them with increasing
// positions.
function verbatimSearch(source: string) {
  let sameCharacter: Int32Array | undefined;
  let lineEnd = -1;
  let bracket = -1;

  const endOfLine = (from: number) => {
    if (lineEnd < from) {
      lineEnd = from;
      while (lineEnd < source.length && !/[\r\n]/.test(source.charAt(lineEnd)))
        lineEnd++;
    }
    return lineEnd;
  };
  const closingBracket = (from: number) => {
    if (bracket < from) {
      bracket = source.indexOf("]", from);
      if (bracket === -1) bracket = source.length;
    }
    return bracket;
  };
  // Return the position after the text between two equal delimiters.
  const delimited = (start: number, end: number, excluded = "") => {
    const delimiter = source.charAt(start);
    if (start >= end || /\s/.test(delimiter) || delimiter === excluded) return;
    if (!sameCharacter) {
      sameCharacter = new Int32Array(source.length);
      const next = new Map<number, number>();
      for (let index = source.length - 1; index >= 0; index--) {
        const code = source.charCodeAt(index);
        sameCharacter[index] = next.get(code) ?? source.length;
        next.set(code, index);
      }
    }
    const close = sameCharacter[start] ?? source.length;
    return close < end ? close + 1 : undefined;
  };

  return {
    closingBracket,
    // Return the position after an inline verbatim argument.
    inline(command: string, start: number, scanFiles: boolean) {
      const options =
        scanFiles && (command === "\\Verb" || command === "\\lstinline");
      const minted = scanFiles && command === "\\mintinline";
      if (command !== "\\verb" && !options && !minted) return;
      const end = endOfLine(start);
      const afterOptions = (from: number) => {
        if (source.charAt(from) !== "[") return;
        const close = closingBracket(from + 1);
        return close < end ? close + 1 : undefined;
      };
      if (minted) {
        const language = /\{[^{}\r\n]+\}/y;
        language.lastIndex = afterOptions(start) ?? start;
        if (!language.test(source)) return;
        return delimited(language.lastIndex, end, "{");
      }
      const excluded = options ? "{" : "";
      const starred = source.charAt(start) === "*";
      const first = starred ? start + 1 : start;
      const optionsEnd = options ? afterOptions(first) : undefined;
      return (
        (optionsEnd === undefined
          ? undefined
          : delimited(optionsEnd, end, excluded)) ??
        delimited(first, end, excluded) ??
        (starred ? delimited(start, end, excluded) : undefined)
      );
    },
  };
}

function skipBlank(source: string, start: number, comments: boolean) {
  let index = start;
  while (index < source.length) {
    if (/\s/.test(source.charAt(index))) index++;
    else if (comments && source.charAt(index) === "%") {
      while (index < source.length && !/[\r\n]/.test(source.charAt(index)))
        index++;
    } else break;
  }
  return index;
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
  const search = verbatimSearch(source);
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
    const verbatimEnd = search.inline(
      value,
      pattern.lastIndex,
      fileScan !== undefined,
    );
    if (verbatimEnd !== undefined) {
      pattern.lastIndex = verbatimEnd;
      leading = false;
      continue;
    }
    if (value === "\\begin") {
      const begin = fileScan
        ? /\{(verbatim\*?|(?:B|L)?Verbatim\*?|lstlisting\*?|minted\*?|comment|filecontents\*?|alltt|tcolorboxlisting|tcblisting|VerbatimOut|SaveVerbatim)\}/y
        : /\{(verbatim\*?|Verbatim\*?|lstlisting|minted)\}/y;
      begin.lastIndex = skipBlank(
        source,
        pattern.lastIndex,
        fileScan !== undefined,
      );
      const environment = begin.exec(source)?.[1];
      if (environment) {
        if (environment.startsWith("filecontents")) {
          let start = skipBlank(source, begin.lastIndex, false);
          if (source.charAt(start) === "[")
            start = skipBlank(
              source,
              search.closingBracket(start + 1) + 1,
              false,
            );
          const argument = /\{([^{}]+)\}/y;
          argument.lastIndex = start;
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
