/** Keep measurements out of status replies, including pre-upgrade rows. */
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
  if (!message?.includes("RENDERER_")) return message;
  const legacy = /^Renderer exited with (-?\d+):/.exec(message);
  return renderFailureMessage(
    exitCode ?? (legacy ? Number(legacy[1]) : null),
    svg,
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
