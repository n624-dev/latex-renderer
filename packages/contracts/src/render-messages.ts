/** Keep worker output out of status replies, including pre-upgrade rows. */
export function renderFailureMessage(exitCode: number | null, svg = false) {
  const stage = svg ? "SVG generation" : "Rendering";
  return exitCode === null
    ? `${stage} failed.`
    : `${stage} failed with exit code ${exitCode}.`;
}

export function publicRenderMessage(
  message: string | null,
  exitCode: number | null,
  svg = false,
) {
  if (!message) return message;
  // Older workers appended stderr even when it contained no measurements.
  const legacy = /^Renderer exited with (-?\d+):/.exec(message);
  if (!legacy && !message.includes("RENDERER_")) return message;
  return renderFailureMessage(
    exitCode ?? (legacy ? Number(legacy[1]) : null),
    svg,
  );
}

/**
 * Reads the `file:line: message` form TeX uses for an error. TeX, style and
 * class files are recognized anywhere in a line. Other files, such as .bbl,
 * .toc, .def or .tikz, must start the line. Lua tracebacks use the same form
 * and are not TeX errors.
 */
export function texFileError(
  line: string,
): { path: string; line: number; message: string } | null {
  const other =
    /^(\/work\/(?:input|output)\/[^:]+|(?:\.{0,2}\/[^:]*|[^\s:([{<\\!|'"`][^\s:]*)\.[A-Za-z][^\s:./]*):(\d+):\s/.exec(
      line,
    );
  const known = /\.(?:tex|sty|cls):(\d+):/i.exec(line);
  const match = other && !/\.lua$/i.test(other[1] ?? "") ? other : known;
  if (match === null) return null;
  const end = match.index + match[0].trimEnd().length;
  const number = match === other ? match[2] : match[1];
  return {
    path: line.slice(0, end - `:${number}:`.length),
    line: Number(number),
    message: line.slice(end).trimStart(),
  };
}

/** Tells the reader which input to correct for an error in a generated file. */
export function generatedFileNote(origin: string) {
  return ` This file is generated from ${origin}. Correct the text there.`;
}

export function withoutGeneratedFileNote(message: string) {
  return message.replace(
    / This file is generated from .+\. Correct the text there\.$/,
    "",
  );
}

/** Unknown passes include tool warnings and results saved by older parsers. */
export function splitWarnings<
  T extends { texPass?: { isFinal: boolean } | undefined },
>(warnings: readonly T[]) {
  const current: T[] = [],
    earlier: T[] = [];
  for (const warning of warnings)
    (warning.texPass?.isFinal === false ? earlier : current).push(warning);
  return { current, earlier };
}
