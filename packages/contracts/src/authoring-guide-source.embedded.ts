import type { AuthoringTopic } from "./renderer-mcp.js";

// Build-time define from client/authoring-guide-define.mjs.
declare const __latexRendererAuthoringGuide:
  Readonly<Record<AuthoringTopic, string>> | undefined;

// Embedded variant for the CJS client and MCPB bundles. It has no filesystem or
// import.meta fallback: a missing embedded value is an error, not a disk read.
export function readAuthoringGuideTopic(
  topic: AuthoringTopic,
): Promise<string> {
  const embedded =
    typeof __latexRendererAuthoringGuide === "undefined"
      ? undefined
      : __latexRendererAuthoringGuide;
  const body = embedded?.[topic];
  if (typeof body !== "string")
    return Promise.reject(
      new Error("Embedded authoring guide topic is missing"),
    );
  return Promise.resolve(body);
}
