/** Both job views keep the server message in technical information. */
export function jobFailure(code: string | null | undefined, status: string) {
  if (code === "RENDERER_MEMORY_LIMIT") return "renderMemoryHelp";
  if (status === "timeout" || code?.endsWith("_TIMEOUT"))
    return "renderTimeoutHelp";
  if (code === "LATEX_COMPILE_FAILED") return "renderTexHelp";
  return "conversionFailed";
}
