import { formatTerminal } from "./terminal-messages.mjs";
import { terminalWidth, wrapTerminal } from "./text-view.mjs";

// Use Commander's formatting hooks so flags, operands and choices keep their
// registered spelling. On narrow terminals put the description below the term.
export function terminalHelp(t) {
  const headings = new Map([
    ["Usage:", t.usage],
    ["Arguments:", t.arguments],
    ["Commands:", t.commands],
    ["Options:", t.options],
    ["Global Options:", t.global],
  ]);
  const labels = (text) =>
    text
      .replaceAll("[options]", "[" + t.options + "]")
      .replaceAll("[command]", "[" + t.commands + "]");
  return {
    styleTitle: (title) =>
      headings.has(title) ? headings.get(title) + ":" : title,
    styleUsage(text) {
      const prefix = t.usage + ": ";
      return wrapTerminal(prefix + labels(text), this.helpWidth).slice(
        prefix.length,
      );
    },
    styleSubcommandTerm: labels,
    styleSubcommandDescription: (text) =>
      text === "display help for command" ? t.help : text,
    styleOptionDescription: (text) =>
      text
        .replace("display help for command", t.help)
        .replace("display help", t.help)
        .replace("output the version number", t.version)
        .replace("choices:", t.choices + ":")
        .replace("default:", t.default + ":"),
    displayWidth: terminalWidth,
    boxWrap: wrapTerminal,
    formatItem(term, width, description) {
      const columns = this.helpWidth || 80;
      const prefix = "  " + term;
      if (!description) return wrapTerminal(prefix, columns);
      if (columns - width < 26)
        return wrapTerminal(prefix + "\n    " + description, columns);
      const padding = " ".repeat(width - terminalWidth(term) + 2);
      return (
        prefix +
        padding +
        wrapTerminal(description, columns - width - 4).replaceAll(
          "\n",
          "\n" + " ".repeat(width + 4),
        )
      );
    },
  };
}

export function parserDiagnostic(message, t, command = "n624-latex --help") {
  const missing =
    /^(?:error: )?(?:missing required argument '([^']+)'|required option '([^']+)' not specified|option '([^']+)' argument missing)$/.exec(
      message.trim(),
    );
  return missing
    ? formatTerminal(t.missing, {
        option: missing[1] ?? missing[2] ?? missing[3],
      })
    : formatTerminal(t.checkHelp, { command });
}
