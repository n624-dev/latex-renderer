import { readFile } from "node:fs/promises";
import type { AuthoringTopic } from "./renderer-mcp.js";
import guideFiles from "./authoring-guide-files.json" with { type: "json" };

// Filesystem variant for ESM services and development. The CJS client and MCPB
// builds replace this module with authoring-guide-source.embedded.ts, so the
// import.meta lookup below never reaches a CJS bundle.
export function readAuthoringGuideTopic(
  topic: AuthoringTopic,
): Promise<string> {
  return readFile(
    new URL(
      `../../../integrations/latex-renderer/skills/latex-renderer/${guideFiles[topic]}`,
      import.meta.url,
    ),
    "utf8",
  );
}
