import { describe, expect, it } from "vitest";
import { parseCompileLog } from "../packages/log-parser/src/index.js";
import {
  classifyRenderResult,
  documentFailure,
} from "../apps/renderer-worker/src/render-result.js";
it("reports a confirmed cgroup OOM separately from a timeout", () => {
  expect(classifyRenderResult(84, false)).toMatchObject({
    status: "failed",
    errorCode: "RENDERER_MEMORY_LIMIT",
  });
});

describe("renderer stage timeout classification", () => {
  it.each(["pdf", "svg"] as const)(
    "reports the first parsed %s error without measurements",
    (stage) => {
      const result = classifyRenderResult(12, false, stage);
      const diagnostics = parseCompileLog(
        [
          "RENDERER_METRIC stage=setup elapsed_seconds=0",
          "/work/input/main.tex:7: Undefined control sequence.",
          "l.7 \\badcommand",
          "! Emergency stop.",
        ].join("\n"),
        12,
      );
      expect(documentFailure(result, diagnostics)).toBe(
        "main.tex:7: Undefined control sequence. \\badcommand",
      );
      const fallback = parseCompileLog(
        "RENDERER_METRIC stage=setup elapsed_seconds=0",
        12,
      );
      expect(documentFailure(result, fallback)).toBe(
        stage === "svg"
          ? "SVG generation failed with exit code 12."
          : "Rendering failed with exit code 12.",
      );
    },
  );

  it.each([
    [81, "LATEX_COMPILE_TIMEOUT"],
    [82, "PREVIEW_TIMEOUT"],
    [83, "SVG_TIMEOUT"],
  ])("classifies stage exit %i as %s", (exitCode, errorCode) => {
    expect(classifyRenderResult(exitCode, false)).toMatchObject({
      status: "timeout",
      errorCode,
      auditAction: "render.timeout",
    });
  });

  it("lets the whole-job timer take priority over a stage exit", () => {
    expect(classifyRenderResult(81, true)).toMatchObject({
      status: "timeout",
      errorCode: "JOB_TIMEOUT",
    });
  });

  it("keeps ordinary failure and success classifications", () => {
    expect(classifyRenderResult(1, false)).toMatchObject({
      status: "failed",
      errorCode: "LATEX_COMPILE_FAILED",
      errorMessage: "Rendering failed with exit code 1.",
    });
    expect(classifyRenderResult(0, false)).toMatchObject({
      status: "succeeded",
      errorCode: null,
    });
  });
});
