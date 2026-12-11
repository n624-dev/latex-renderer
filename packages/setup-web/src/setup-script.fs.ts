import { readFileSync } from "node:fs";

// Filesystem variant for ESM services and development. The CJS client build
// replaces this module with setup-script.embedded.ts, so the import.meta lookup
// below never reaches a CJS bundle.
export const setupJavaScript = readFileSync(
  new URL("../dist/browser-assets/setup.js", import.meta.url),
  "utf8",
);
