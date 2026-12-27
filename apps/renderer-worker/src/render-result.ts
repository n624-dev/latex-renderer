import {
  renderFailureMessage,
  type StructuredErrors,
} from "@latex-renderer/contracts";

/** Only real log entries have a logLine. Exclude synthetic fallback items. */
export function documentFailure(
  result: RenderResult,
  diagnostics: StructuredErrors,
) {
  if (
    result.errorCode !== "LATEX_COMPILE_FAILED" &&
    result.errorCode !== "SVG_GENERATION_FAILED"
  )
    return result.errorMessage;
  const first = diagnostics.errors.find(
    (item) =>
      item.logLine &&
      !item.message.includes("RENDERER_") &&
      !item.file.includes("RENDERER_"),
  );
  if (!first) return result.errorMessage;
  const location = [first.file, first.line].filter(Boolean).join(":");
  return `${location ? location + ": " : ""}${first.message}`
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 1000);
}

export type RenderResult = {
  status: "succeeded" | "failed" | "timeout";
  errorCode: string | null;
  errorMessage: string | null;
  auditAction: "render.completed" | "render.failed" | "render.timeout";
};

// compile.sh maps GNU timeout's 124/137 into stage-specific exit codes. The
// outer Job timer wins if it also stopped the container.
const stageTimeouts = new Map<number, readonly [string, string]>([
  [81, ["LATEX_COMPILE_TIMEOUT", "The LaTeX compile stage timed out"]],
  [82, ["PREVIEW_TIMEOUT", "The PDF preview stage timed out"]],
  [83, ["SVG_TIMEOUT", "The SVG stage timed out"]],
]);

export function classifyRenderResult(
  exitCode: number,
  jobTimedOut: boolean,
  stageName: "pdf" | "svg" = "pdf",
): RenderResult {
  if (jobTimedOut)
    return {
      status: "timeout",
      errorCode: "JOB_TIMEOUT",
      errorMessage: "The renderer exceeded the overall job timeout",
      auditAction: "render.timeout",
    };
  if (exitCode === 0)
    return {
      status: "succeeded",
      errorCode: null,
      errorMessage: null,
      auditAction: "render.completed",
    };
  if (exitCode === 84)
    return {
      status: "failed",
      errorCode: "RENDERER_MEMORY_LIMIT",
      errorMessage: "The renderer exceeded its container memory limit",
      auditAction: "render.failed",
    };
  const stage = stageTimeouts.get(exitCode);
  if (stage !== undefined)
    return {
      status: "timeout",
      errorCode: stage[0],
      errorMessage: stage[1],
      auditAction: "render.timeout",
    };
  return {
    status: "failed",
    errorCode:
      stageName === "svg" ? "SVG_GENERATION_FAILED" : "LATEX_COMPILE_FAILED",
    errorMessage: renderFailureMessage(exitCode, stageName === "svg"),
    auditAction: "render.failed",
  };
}
