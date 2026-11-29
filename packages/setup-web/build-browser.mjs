import { mkdir, writeFile } from "node:fs/promises";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { build } from "esbuild";

async function buildBrowser(entry) {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL(entry, import.meta.url))],
    bundle: true,
    platform: "browser",
    format: "iife",
    target: "es2022",
    minify: true,
    write: false,
  });
  return outputFiles[0].text;
}

export function buildSetupBrowser() {
  return buildBrowser("./src/setup-browser.ts");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const directory = new URL("./dist/browser-assets/", import.meta.url);
  await mkdir(directory, { recursive: true });
  await writeFile(new URL("setup.js", directory), await buildSetupBrowser());
  await writeFile(
    new URL("server-setup.js", directory),
    await buildBrowser("../../deploy/scripts/server-setup-browser.ts"),
  );
}
