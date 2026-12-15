import type { StructuredErrors, TexPass } from "@latex-renderer/contracts";

export function parseCompileLog(
  log: string,
  exitCode: number | null,
  entrypoint = "main.tex",
  fallbackMessage?: string,
): StructuredErrors {
  const errors: StructuredErrors["errors"] = [];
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
  const fileErrorMessages = new Set<string>();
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
  for (let start = 0; start < log.length;) {
    const newline = log.indexOf("\n", start);
    const end = newline < 0 ? log.length : newline;
    const line = sanitize(log.slice(start, end)).replace(/\r$/, "");
    start = end + 1;
    const logLine = ++coverage.scannedLines;
    if (
      continued &&
      continuationPrefix &&
      line.startsWith(continuationPrefix)
    ) {
      bound(
        continued,
        `${continued.message} ${line.slice(continuationPrefix.length).trim()}`,
      );
      continue;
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
    const fileError = parseFileError(line);
    if (fileError !== null) {
      fileErrorMessages.add(errorKey(fileError.message));
      if (errors.length >= 200) {
        coverage.errorsOmitted++;
      } else {
        fileError.logLine = logLine;
        if (activeTexPass) fileError.texPass = activeTexPass;
        bound(fileError, fileError.message);
        errors.push(fileError);
      }
      continue;
    }
    // TeX reports an error raised outside a file context as "! message"
    // even with -file-line-error. Keep it unless a file:line error has
    // already reported the same message.
    const unprefixedError = parseUnprefixedError(line);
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
        bound(item, unprefixedError);
        errors.push(item);
      }
      continue;
    }
    const match = /^(Overfull|Underfull) \\[hv]box\b/.exec(line);
    const latex =
      /^(LaTeX(?: Font)?|Package ([^ ]+)|Class ([^ ]+)) Warning:/.exec(line);
    const biberSeverity = /^(?:\[\d+\] [^\n]{0,200}? - )?(WARN|ERROR) - /.exec(
      line,
    )?.[1];
    if (biberSeverity === "ERROR") {
      if (errors.length >= 200) coverage.errorsOmitted++;
      else {
        const item: StructuredErrors["errors"][number] = {
          file: projectPath(entrypoint),
          line: null,
          logLine,
          tool: "biber",
          message: "",
        };
        bound(item, line);
        errors.push(item);
      }
      continue;
    }
    const tool =
      biberSeverity === "WARN"
        ? "biber"
        : /^Warning--/.test(line)
          ? "bibtex"
          : /^dvipdfmx:warning:/.test(line)
            ? "dvipdfmx"
            : undefined;
    const missing = line.startsWith("Missing character:");
    if (!match && !latex && !tool && !missing) continue;
    if (warnings.length >= 500) {
      coverage.warningsOmitted++;
      continue;
    }
    const affectedLine = /\b(?:at lines?|on input line) (\d+)(?:--\d+)?\b/.exec(
      line,
    );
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
      file: null,
      line: affectedLine ? Number(affectedLine[1]) : null,
      logLine,
      message: "",
      ...(tool === undefined ? {} : { tool }),
      ...(tool === undefined && activeTexPass
        ? { texPass: activeTexPass }
        : {}),
    };
    bound(item, line);
    warnings.push(item);
    const prefix =
      latex?.[2] ??
      latex?.[3] ??
      (latex?.[1] === "LaTeX Font" ? "Font" : undefined);
    if (prefix !== undefined) {
      continued = item;
      continuationPrefix = `(${prefix})`;
    }
  }
  if (exitCode !== null && exitCode !== 0 && errors.length === 0) {
    errors.push({
      file: projectPath(entrypoint),
      line: null,
      message:
        fallbackMessage ?? `Compilation failed with exit code ${exitCode}`,
    });
  }
  return { success: exitCode === 0, exitCode, errors, warnings, coverage };
}

function parseFileError(
  line: string,
): StructuredErrors["errors"][number] | null {
  const marker = /\.(?:tex|sty|cls):(\d+):/i.exec(line);
  if (marker === null) return null;
  const extensionEnd = marker.index + marker[0].indexOf(":");
  const lineNumber = Number(marker[1]);
  if (!Number.isSafeInteger(lineNumber)) return null;
  const message = line.slice(marker.index + marker[0].length).trimStart();
  if (message.length === 0) return null;
  return {
    file: projectPath(line.slice(0, extensionEnd)),
    line: lineNumber,
    message,
  };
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
