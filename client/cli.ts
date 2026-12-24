#!/usr/bin/env node
import { completeLauncherUpdate } from "@latex-renderer/setup-core";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// Released external Windows launchers send every public command to this entry.
if (
  process.platform === "win32" &&
  process.env.N624_LATEX_COMMAND === "1" &&
  process.argv[2] === "mcp"
) {
  delete process.env.N624_LATEX_COMMAND;
  process.argv.splice(2, 1);
  process.argv[1] = join(__dirname, "latex-renderer-mcp.cjs");
  void import(pathToFileURL(process.argv[1]).href);
} else if (
  process.argv.includes("doctor") ||
  (process.argv.includes("setup") && process.argv.includes("status"))
) {
  void import("../apps/cli/src/index.js");
} else {
  void completeLauncherUpdate(__dirname).then(
    () => import("../apps/cli/src/index.js"),
  );
}
