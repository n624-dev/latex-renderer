import { mkdir, writeFile } from "node:fs/promises";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { build } from "esbuild";

export async function buildSetupBrowser() {
  const { outputFiles } = await build({
    entryPoints: [
      fileURLToPath(new URL("./src/setup-browser.ts", import.meta.url)),
    ],
    bundle: true,
    platform: "browser",
    format: "iife",
    target: "es2022",
    minify: true,
    write: false,
  });
  return outputFiles[0].text;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const directory = new URL("./dist/browser-assets/", import.meta.url);
  await mkdir(directory, { recursive: true });
  await writeFile(new URL("setup.js", directory), await buildSetupBrowser());
}
