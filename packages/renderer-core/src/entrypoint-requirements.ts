type LiteralKind = "class" | "package" | "font";
type UnknownReason =
  "conditional" | "dynamic_argument" | "included_file" | "unresolved_context";

const limit = 32;
const declarations = new Map<string, LiteralKind>([
  ["\\documentclass", "class"],
  ["\\usepackage", "package"],
  ["\\RequirePackage", "package"],
  ["\\setmainfont", "font"],
  ["\\setmainjfont", "font"],
  ["\\setsansfont", "font"],
  ["\\setmonofont", "font"],
  ["\\setmathfont", "font"],
]);
const groupedConditionals = new Set([
  "\\IfFileExists",
  "\\InputIfFileExists",
  "\\@ifpackageloaded",
  "\\@ifclassloaded",
  "\\@ifundefined",
  "\\ifthenelse",
]);
const primitiveConditionals = [
  "\\if",
  "\\ifcat",
  "\\ifnum",
  "\\ifdim",
  "\\ifodd",
  "\\ifvmode",
  "\\ifhmode",
  "\\ifmmode",
  "\\ifinner",
  "\\ifvoid",
  "\\ifhbox",
  "\\ifvbox",
  "\\ifx",
  "\\ifeof",
  "\\iftrue",
  "\\iffalse",
  "\\ifcase",
  "\\ifdefined",
  "\\ifcsname",
  "\\iffontchar",
  "\\ifincsname",
  "\\ifabsnum",
  "\\ifabsdim",
  "\\ifprimitive",
  "\\ifpdfprimitive",
  "\\ifLuaTeX",
  "\\ifXeTeX",
  "\\ifPDFTeX",
  "\\ifluatex",
  "\\ifxetex",
  "\\ifpdftex",
  "\\ifpdf",
];

interface Token {
  value: string;
  offset: number;
  line: number;
  leading: boolean;
}

function tokensOf(source: string) {
  const pattern =
    /%[^\r\n]*|\\(?:[A-Za-z@]+|[^\r\n])|\r\n|[\r\n{}[\]]|[^\S\r\n]+|[^\\%{}[\]\s]+/g;
  const tokens: Token[] = [];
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
    if (value === "\\verb") {
      const verb = /\*?([^\s])[^\r\n]*?\1/y;
      verb.lastIndex = pattern.lastIndex;
      if (verb.exec(source)) {
        pattern.lastIndex = verb.lastIndex;
        leading = false;
        continue;
      }
    }
    if (value === "\\begin") {
      const begin = /\s*\{(verbatim\*?|Verbatim\*?|lstlisting|minted)\}/y;
      begin.lastIndex = pattern.lastIndex;
      const environment = begin.exec(source)?.[1];
      if (environment) {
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
    tokens.push({ value, offset: match.index, line, leading });
    leading = false;
  }
  return tokens;
}

// Return the closer, or the end of the sample for an incomplete group.
function groupEnd(tokens: readonly Token[], start: number, close: "}" | "]") {
  let braces = 0;
  for (let index = start + 1; index < tokens.length; index++) {
    const value = tokens[index]?.value;
    if (braces === 0 && value === close) return index;
    if (value === "{") braces++;
    if (value === "}" && braces > 0) braces--;
  }
  return tokens.length;
}

// Saved entrypoint inspection only recognizes a bounded subset of unexpanded
// TeX. Known branch bodies and deferred declarations cannot supply literal
// candidates. Report their presence without guessing what TeX would execute.
export function staticEntrypointRequirements(text: string, hasMore: boolean) {
  const source = hasMore ? text.slice(0, text.lastIndexOf("\n") + 1) : text;
  const tokens = tokensOf(source);
  const items: { kind: LiteralKind; name: string; line: number }[] = [];
  const unknownRequirements: {
    state: "unknown";
    command: string;
    line: number;
    reason: UnknownReason;
  }[] = [];
  const seen = new Set<string>();
  const conditionals = new Set(primitiveConditionals);
  let groupDepth = 0;
  let conditionalDepth = 0;
  let truncated = hasMore;

  const unknown = (token: Token, reason: UnknownReason) => {
    if (unknownRequirements.length >= limit) {
      truncated = true;
      return;
    }
    unknownRequirements.push({
      state: "unknown",
      command: token.value,
      line: token.line,
      reason,
    });
  };
  const groupBody = (start: number, end: number) => {
    const open = tokens[start];
    const close = tokens[end];
    return open && close
      ? source.slice(open.offset + 1, close.offset)
      : undefined;
  };

  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (!token) break;
    const { value: command, line, leading } = token;
    if (groupDepth === 0 && conditionals.has(command)) {
      if (conditionalDepth === 0) unknown(token, "conditional");
      conditionalDepth++;
      // These operands are read as tokens even when they name conditionals.
      if (command === "\\ifdefined") index++;
      if (command === "\\ifx") index += 2;
      continue;
    }
    if (conditionalDepth > 0) {
      if (command === "\\fi") conditionalDepth--;
      if (command === "{") index = groupEnd(tokens, index, "}");
      continue;
    }
    if (command === "{") {
      groupDepth++;
      continue;
    }
    if (command === "}") {
      groupDepth = Math.max(0, groupDepth - 1);
      continue;
    }
    const next = tokens[index + 1];
    if (
      groupDepth === 0 &&
      command === "\\newif" &&
      next?.value.startsWith("\\if")
    ) {
      conditionals.add(next.value);
      index++;
      continue;
    }
    if (groupedConditionals.has(command)) {
      unknown(token, "conditional");
      for (
        let argument = 0;
        argument < 3 && index + 1 < tokens.length;
        argument++
      ) {
        index =
          tokens[index + 1]?.value === "{"
            ? groupEnd(tokens, index + 1, "}")
            : index + 1;
      }
      continue;
    }
    const kind = declarations.get(command);
    const input = command === "\\input" || command === "\\include";
    if (kind === undefined && !input) continue;
    let argument = index + 1;
    let dynamicOptions = false;
    if (kind && next?.value === "[") {
      const end = groupEnd(tokens, argument, "]");
      dynamicOptions = /[\\#]/.test(groupBody(argument, end) ?? "");
      argument = end + 1;
      index = end;
    }
    let body: string | undefined;
    const first = tokens[argument];
    if (first?.value === "{") {
      const end = groupEnd(tokens, argument, "}");
      body = groupBody(argument, end);
      index = end;
    } else if (command === "\\input" && first) {
      // The primitive also accepts an unbraced filename. Keep adjacent
      // control sequences in the argument so a literal prefix cannot pass.
      const filename = /[^\s%]+/y;
      filename.lastIndex = first.offset;
      body = filename.exec(source)?.[0];
      while ((tokens[index + 1]?.offset ?? source.length) < filename.lastIndex)
        index++;
    }
    if (kind === undefined) {
      unknown(
        token,
        body && /^[A-Za-z0-9_./+-]+$/.test(body.trim())
          ? "included_file"
          : "dynamic_argument",
      );
      continue;
    }
    const names =
      body === undefined
        ? []
        : (kind === "package" ? body.split(",") : [body]).map((name) =>
            name.trim(),
          );
    const validName =
      kind === "font"
        ? /^[\p{L}\p{N} ._+-]{1,100}$/u
        : /^[A-Za-z0-9][A-Za-z0-9_.+-]{0,99}$/;
    if (
      dynamicOptions ||
      names.length === 0 ||
      names.some((name) => !validName.test(name))
    ) {
      unknown(token, "dynamic_argument");
    } else if (groupDepth !== 0 || !leading) {
      unknown(token, "unresolved_context");
    } else {
      for (const name of names) {
        const key = kind + ":" + name;
        if (seen.has(key)) continue;
        if (items.length >= limit) {
          truncated = true;
          break;
        }
        seen.add(key);
        items.push({ kind, name, line });
      }
    }
  }
  return { items, unknownRequirements, truncated };
}
