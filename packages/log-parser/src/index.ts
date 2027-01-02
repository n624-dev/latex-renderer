import {
  generatedFileNote,
  texFileError,
  type StructuredErrors,
  type TexPass,
} from "@latex-renderer/contracts";

// Classify explicit refusals only. A missing file, an embedding error with
// no stated restriction, or a selected font's fsType cannot establish cause.
function embeddingRefused(message: string) {
  return (
    /\b(?:fonts?|fsType|licen[cs](?:e|ing))\b/i.test(message) &&
    /\b(?:embedding|embedded|embed|subsetting|subset)\b/i.test(message) &&
    /\b(?:not (?:allowed|permitted|licensed)|may not be (?:embedded|subset)|disallowed|forbidden|prohibit(?:s|ed)?|restrict(?:ed|ions?)|licen[cs]e (?:denies|does not (?:allow|permit)))\b/i.test(
      message,
    )
  );
}

export function parseCompileLog(
  log: string,
  exitCode: number | null,
  entrypoint = "main.tex",
  fallbackMessage?: string,
): StructuredErrors {
  const errors: StructuredErrors["errors"] = [];
  const failed = exitCode !== null && exitCode !== 0;
  const warnings: StructuredErrors["warnings"] = [];
  const coverage = {
    scannedLines: 0,
    errorsOmitted: 0,
    warningsOmitted: 0,
    messagesTruncated: 0,
  };
  let continued: StructuredErrors["warnings"][number] | undefined;
  let continuationPrefix: string | undefined;
  let activeTexPass: TexPass | undefined;
  let lastTexPass: TexPass | undefined;
  let previousLine = "";
  const fileErrorMessages = new Set<string>();
  const bibliographyFiles = new Set<string>();
  // Trailing whitespace does not distinguish two reports of the same error.
  const errorKey = (message: string) => message.trimEnd().slice(0, 2000);
  const bound = (
    item: { message: string; messageTruncated?: boolean | undefined },
    message: string,
  ) => {
    if (message.length > 2000 && item.messageTruncated !== true) {
      item.messageTruncated = true;
      coverage.messagesTruncated++;
    }
    item.message = message.slice(0, 2000);
  };
  const addToolError = (
    tool: string,
    message: string,
    logLine: number,
    location?: { file: string; line: number | null },
  ) => {
    if (errors.length >= 200) {
      coverage.errorsOmitted++;
      return;
    }
    const item: StructuredErrors["errors"][number] = {
      file: location?.file ?? projectPath(entrypoint),
      line: location?.line ?? null,
      logLine,
      tool,
      message: "",
    };
    bound(item, message);
    errors.push(item);
    return item;
  };
  for (let start = 0; start < log.length;) {
    const newline = log.indexOf("\n", start);
    const end = newline < 0 ? log.length : newline;
    const line = sanitize(log.slice(start, end)).replace(/\r$/, "");
    start = end + 1;
    const logLine = ++coverage.scannedLines;
    const priorLine = previousLine;
    previousLine = line;
    if (
      continued &&
      continuationPrefix &&
      line.startsWith(continuationPrefix) &&
      line.trim() !== ""
    ) {
      bound(
        continued,
        `${continued.message} ${line.slice(continuationPrefix.length).trim()}`,
      );
      // LaTeX appends the input line to the end of a multi-line warning.
      continued.line ??= affectedLine(line);
      continue;
    }
    if (continued?.tool === "bibtex") {
      const position = /^--line (\d+) of file (.+)$/.exec(line);
      if (position) {
        continued.file = projectPath(position[2] ?? "");
        continued.line = lineNumber(position[1]);
      }
    }
    continued = undefined;
    continuationPrefix = undefined;
    const run = /^(?:Latexmk: )?Run number ([1-9]\d*) of rule '(.+)'$/.exec(
      line,
    );
    if (run) {
      activeTexPass = undefined;
      const number = Number(run[1]);
      // latexmk uses the "latex" rule for both pLaTeX and upLaTeX.
      if (
        /^(?:lua|pdf|xe)?latex$/.test(run[2] ?? "") &&
        Number.isSafeInteger(number)
      ) {
        if (lastTexPass) lastTexPass.isFinal = false;
        // All diagnostics for this pass share the flag, even when a rerun
        // produces no diagnostics or the list has already reached its cap.
        activeTexPass = lastTexPass = { number, isFinal: true };
      }
      continue;
    }
    if (
      line.startsWith("RENDERER_METRIC stage=") ||
      line.startsWith("Latexmk: This is Latexmk,")
    ) {
      // A separate latexmk invocation may follow, for example for SVG capture.
      activeTexPass = lastTexPass = undefined;
    } else if (
      line.startsWith("Latexmk: ") &&
      !line.startsWith("Latexmk: Running ")
    ) {
      activeTexPass = undefined;
    }
    if (line.startsWith("RENDERER_")) continue;
    if (
      /^renderer: (?:SVG |invalid SVG |cannot (?:read|write) SVG )/.test(line)
    ) {
      addToolError("svg", line.slice("renderer: ".length), logLine);
      continue;
    }
    if (activeTexPass === undefined) {
      const database =
        /^Database file #\d+: (.+)$/.exec(line)?.[1] ??
        /\bFound BibTeX data source '([^']+)'/.exec(line)?.[1];
      if (database) bibliographyFiles.add(projectPath(database.trim()));
    }
    const located = parseFileError(line, activeTexPass !== undefined);
    if (located !== null) {
      const { generated, ...fileError } = located;
      fileErrorMessages.add(errorKey(fileError.message));
      if (errors.length >= 200) {
        coverage.errorsOmitted++;
      } else {
        fileError.logLine = logLine;
        if (activeTexPass) fileError.texPass = activeTexPass;
        const explained = explainTexError(fileError, log, start);
        bound(
          fileError,
          generated
            ? explained.trimEnd() +
                generatedFileNote(
                  generatedFileOrigin(fileError.file, log, bibliographyFiles),
                )
            : explained,
        );
        errors.push(fileError);
      }
      continue;
    }
    // TeX reports an error raised outside a file context as "! message"
    // even with -file-line-error. Keep it unless a file:line error has
    // already reported the same message.
    const runaway = line.trim() === "Runaway argument?";
    // The following TeX error usually names the macro being scanned.
    if (
      runaway &&
      /(?:^|\n)(?:! |[^\n]+:\d+: )File ended while scanning/.test(
        log.slice(start, start + 2048),
      )
    )
      continue;
    const unprefixedError = runaway ? line.trim() : parseUnprefixedError(line);
    if (unprefixedError !== null) {
      if (fileErrorMessages.has(errorKey(unprefixedError))) continue;
      if (errors.length >= 200) {
        coverage.errorsOmitted++;
      } else {
        const item: StructuredErrors["errors"][number] = {
          file: projectPath(entrypoint),
          line: null,
          logLine,
          message: "",
        };
        if (activeTexPass) item.texPass = activeTexPass;
        item.message = unprefixedError;
        bound(item, explainTexError(item, log, start));
        errors.push(item);
      }
      continue;
    }
    const match = /^(Overfull|Underfull) \\[hv]box\b/.exec(line);
    const latex =
      /^(LaTeX(?: Font)?|(?:Package|Class|LaTeX) ([^ ]+)) Warning:/.exec(line);
    const biberSeverity = /^(?:\[\d+\] [^\n]{0,200}? - )?(WARN|ERROR) - /.exec(
      line,
    )?.[1];
    const biberFile = biberSeverity && / file '([^']+)'/.exec(line)?.[1];
    if (biberSeverity === "ERROR") {
      addToolError(
        "biber",
        line,
        logLine,
        biberFile ? { file: projectPath(biberFile), line: null } : undefined,
      );
      continue;
    }
    const converter = /^(x?dvipdfmx):(warning|fatal):/.exec(line);
    if (converter?.[1] && converter[2] === "fatal") {
      const error = addToolError(converter[1], line, logLine);
      if (
        failed &&
        error &&
        priorLine.startsWith(converter[1] + ":warning:") &&
        /\b(?:embedding|embedded|embed|subsetting|subset)\b/i.test(
          error.message,
        ) &&
        embeddingRefused(priorLine.slice(0, 2000))
      )
        error.type = "font-embedding-restricted";
      continue;
    }
    // Only output outside a TeX pass can come from BibTeX and its variants.
    const bibtexError =
      activeTexPass === undefined ? parseBibtexError(line) : null;
    if (bibtexError !== null) {
      // Some messages occupy the line before their position.
      const onPriorLine = bibtexError.message === "" && priorLine.trim() !== "";
      addToolError(
        "bibtex",
        onPriorLine ? priorLine : line,
        onPriorLine ? logLine - 1 : logLine,
        bibtexError,
      );
      continue;
    }
    const tool =
      biberSeverity === "WARN"
        ? "biber"
        : line.startsWith("Warning--")
          ? "bibtex"
          : converter?.[1];
    const missing = line.startsWith("Missing character:");
    if (!match && !latex && !tool && !missing) continue;
    if (warnings.length >= 500) {
      coverage.warningsOmitted++;
      continue;
    }
    const item: StructuredErrors["warnings"][number] = {
      type:
        match?.[1]?.toLowerCase() ??
        (missing
          ? "missing-character"
          : tool
            ? `${tool}-warning`
            : latex?.[1] === "LaTeX Font"
              ? "font-warning"
              : "latex-warning"),
      file: biberFile ? projectPath(biberFile) : null,
      line: affectedLine(line),
      logLine,
      message: "",
      ...(tool === undefined ? {} : { tool }),
      ...(tool === undefined && activeTexPass
        ? { texPass: activeTexPass }
        : {}),
    };
    bound(item, line);
    warnings.push(item);
    if (tool === "bibtex") continued = item;
    else if (latex) {
      continued = item;
      const source = latex[1] === "LaTeX Font" ? "Font" : latex[2];
      // The kernel indents its own continuation lines without naming a source.
      continuationPrefix = source === undefined ? "    " : `(${source})`;
    }
  }
  if (failed && errors.length === 0) {
    errors.push({
      file: projectPath(entrypoint),
      line: null,
      message:
        fallbackMessage ?? `Compilation failed with exit code ${exitCode}`,
    });
  }
  if (failed) {
    for (const error of errors) {
      if (!error.logLine || (error.tool && !/^x?dvipdfmx$/.test(error.tool)))
        continue;
      if (embeddingRefused(error.message))
        error.type = "font-embedding-restricted";
    }
  }
  return { success: exitCode === 0, exitCode, errors, warnings, coverage };
}

/** Read only this error's short TeX context, without consuming physical lines. */
function explainTexError(
  item: StructuredErrors["errors"][number],
  log: string,
  start: number,
): string {
  const message = item.message;
  const undefinedCommand = /^Undefined control sequence\b/.test(message);
  const atEnd =
    /^(?:File ended while scanning|Runaway argument\?|Emergency stop)/.test(
      message,
    );
  const environment = /^(?:LaTeX Error: )?\\begin\{[^}]+\}(?: on\b|$)/.test(
    message,
  );
  if (!undefinedCommand && !atEnd && !environment && item.line !== null)
    return message;
  const context: string[] = [];
  for (const line of sanitize(log.slice(start, start + 2048)).split(
    /\r?\n/,
    8,
  )) {
    if (
      /^(?:! |RENDERER_|Latexmk: |Run number )/i.test(line) ||
      texFileError(line) !== null
    )
      break;
    context.push(line);
  }
  const source = context.find((line) => /^l\.\d+\b/.test(line));
  const sourceLine = lineNumber(/^l\.(\d+)/.exec(source ?? "")?.[1]);
  if (undefinedCommand) {
    item.line ??= sourceLine;
    // TeX breaks the line immediately after the unknown control sequence.
    for (const line of context) {
      const command = /\\(?:[a-zA-Z@:_]+|[^\s])\s*$/.exec(line)?.[0].trim();
      if (command) return `${message.trimEnd()} ${command}`;
      if (line === source) break;
    }
    return message;
  }
  if (!atEnd && !environment) {
    item.line ??= affectedLine(message) ?? sourceLine;
    return message;
  }
  const details = [message, ...context].join(" ");
  const opening = lineNumber(
    /(?:on\s+input\s+line|(?:began|started|entered)\s+(?:at|on)\s+line)\s+(\d+)/i.exec(
      details,
    )?.[1],
  );
  if (opening) {
    item.line = opening;
    return message;
  }
  item.line ??= sourceLine;
  return item.line === null
    ? `${message} The log gives no opening line.`
    : `${message} This is where TeX stopped. The opening line is unknown.`;
}

function parseFileError(
  line: string,
  inTexPass: boolean,
): (StructuredErrors["errors"][number] & { generated: boolean }) | null {
  const error = texFileError(line);
  if (error === null || !Number.isSafeInteger(error.line)) return null;
  // Other programs in the log can report a position in the same form.
  if (
    !inTexPass &&
    !/\.(?:tex|sty|cls)$/i.test(error.path) &&
    !/^\/work\/(?:input|output)\//.test(error.path)
  )
    return null;
  const { message } = error;
  if (message.length === 0 || message.startsWith("==> Fatal error occurred"))
    return null;
  return {
    file: projectPath(error.path),
    line: error.line > 0 ? error.line : null,
    message,
    generated: error.path.startsWith("/work/output/"),
  };
}

/** Names the input a generated file comes from as far as the log shows it. */
function generatedFileOrigin(
  file: string,
  log: string,
  bibliographyFiles: ReadonlySet<string>,
): string {
  if (/\.bbl$/i.test(file))
    return bibliographyFiles.size > 0 && bibliographyFiles.size <= 3
      ? [...bibliographyFiles].join(", ")
      : "the .bib files";
  // \include writes one .aux file beside each chapter's name.
  const chapter = file.replace(/\.aux$/i, ".tex");
  return chapter !== file && file.includes("/") && log.includes(chapter)
    ? chapter
    : "the TeX files";
}

/** Reads the position BibTeX, pBibTeX and upBibTeX append to an error. */
function parseBibtexError(
  line: string,
): { message: string; file: string; line: number | null } | null {
  const at = line.lastIndexOf("---");
  if (at < 0) return null;
  const position = /^---(?:line (\d+) of|while reading) file (.+)$/.exec(
    line.slice(at),
  );
  if (position === null) return null;
  const message = line.slice(0, at).trim();
  return {
    // A style function reports its position as "while executing---line N".
    message: message === "while executing" ? "" : message,
    file: projectPath(position[2] ?? ""),
    line: lineNumber(position[1]),
  };
}

function affectedLine(text: string): number | null {
  return lineNumber(
    /\b(?:at lines?|on input line) (\d+)(?:--\d+)?\b/.exec(text)?.[1],
  );
}

function lineNumber(value: string | undefined): number | null {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

function parseUnprefixedError(line: string): string | null {
  if (!line.startsWith("! ")) return null;
  const message = line.slice(2).trim();
  if (message.length === 0) return null;
  // The engine's closing summary restates that the run failed; the exit code
  // already records that, and the summary names no cause of its own.
  if (message.startsWith("==> Fatal error occurred")) return null;
  return message;
}

/** Most paths kept in each `dependencies.json` list. */
export const MAX_RECORDED_PATHS = 5000;

export function parseRecorder(recorder: string): {
  inputs: string[];
  outputs: string[];
  /** Distinct inputs left out after the first MAX_RECORDED_PATHS in sort order. */
  inputsOmitted: number;
  /** Distinct outputs left out after the first MAX_RECORDED_PATHS in sort order. */
  outputsOmitted: number;
} {
  const inputs = new Set<string>();
  const outputs = new Set<string>();
  for (const raw of recorder.split(/\r?\n/)) {
    const match = /^(INPUT|OUTPUT) (.+)$/.exec(sanitize(raw));
    if (match === null) continue;
    const path = projectPath(String(match[2]));
    if (
      path.startsWith("/") ||
      /^[A-Za-z]:/.test(path) ||
      path.split("/").includes("..")
    )
      continue;
    (match[1] === "INPUT" ? inputs : outputs).add(path);
  }
  return {
    inputs: [...inputs].sort().slice(0, MAX_RECORDED_PATHS),
    outputs: [...outputs].sort().slice(0, MAX_RECORDED_PATHS),
    inputsOmitted: Math.max(0, inputs.size - MAX_RECORDED_PATHS),
    outputsOmitted: Math.max(0, outputs.size - MAX_RECORDED_PATHS),
  };
}

function sanitize(value: string): string {
  return value.replace(
    // eslint-disable-next-line no-control-regex -- remove terminal control bytes from untrusted logs.
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u009b]/g,
    "",
  );
}
function projectPath(value: string): string {
  return value
    .replaceAll("\\", "/")
    .replace(/^\/work\/input\//, "")
    .replace(/^\/work\/output\//, "")
    .slice(0, 500);
}
