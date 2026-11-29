import { readFileSync } from "node:fs";
import { isMainModule } from "./is-main-module.mjs";
import { runtimeEnvironment, runtimeMode } from "./environment.mjs";
export { runtimeEnvironment, runtimeMode };
export { managerIdleConfiguration } from "./environment.mjs";

if (isMainModule(import.meta.url)) {
  if (process.argv.length !== 2)
    throw new Error("Runtime mode accepts no arguments");
  console.log(
    runtimeMode(
      runtimeEnvironment(
        readFileSync("/etc/latex-renderer/renderer.env", "utf8"),
      ),
    ),
  );
}
