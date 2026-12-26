// Keep the batch entry shorter than every released update continuation.
const { dirname, join } = require("node:path");
const { pathToFileURL } = require("node:url");
const process = require("node:process");

const name = process.argv.splice(2, 1)[0].toLowerCase();
const app = dirname(process.argv[1]);
const install = dirname(app);
process.env.LATEX_RENDER_INSTALL_DIRECTORY = install;
if (name === "latex-render-admin") {
  process.argv[1] = join(app, "latex-render-admin.mjs");
  void import(pathToFileURL(process.argv[1]));
} else if (name === "n624-latex" && process.argv[2] === "mcp") {
  process.argv.splice(2, 1);
  process.env.LATEX_RENDER_CLI_PATH = join(
    process.env.LATEX_RENDER_BIN_DIRECTORY || join(install, "bin"),
    "latex-render.cmd",
  );
  process.argv[1] = join(app, "latex-renderer-mcp.cjs");
  require(process.argv[1]);
} else {
  if (name === "n624-latex") process.env.N624_LATEX_COMMAND = "1";
  process.argv[1] = join(app, "latex-render.cjs");
  require(process.argv[1]);
}
