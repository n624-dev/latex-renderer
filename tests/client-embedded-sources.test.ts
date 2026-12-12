import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { authoringGuideDefine } from "../client/authoring-guide-define.mjs";
import {
  assertNoImportMeta,
  embeddedSourcesPlugin,
  strictImportMeta,
  writeBundleOutputs,
} from "../client/embedded-sources.mjs";

const repository = process.cwd();

async function bundleCjs(
  contents: string,
  define: Record<string, string>,
  plugins = [embeddedSourcesPlugin(repository, define)],
) {
  const result = await build({
    stdin: { contents, resolveDir: repository, loader: "ts" },
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs",
    logLevel: "silent",
    logOverride: strictImportMeta,
    define,
    plugins,
  });
  const [output] = result.outputFiles;
  if (!output) throw new Error("Expected one bundle");
  return output.text;
}

const entry = `
  export * from "./packages/contracts/src/authoring-guide.ts";
  export { setupJavaScript } from "./packages/setup-web/src/setup-script.fs.js";
`;

it("bundles the embedded variants without import.meta and fails on a new occurrence", async () => {
  const define = {
    __latexRendererSetupBrowserScript: JSON.stringify("// embedded setup"),
    ...(await authoringGuideDefine(repository)),
  };
  const code = await bundleCjs(entry, define);
  await expect(assertNoImportMeta(code, "fixture")).resolves.toBeUndefined();
  expect(code).toContain("// embedded setup");
  expect(code).not.toContain("authoring-guide-source.fs");
  expect(code).not.toContain("setup-script.fs");
  // A future import.meta in bundled CJS source is an error, never a warning.
  await expect(
    bundleCjs("export const here = new URL('./x', import.meta.url);", define),
  ).rejects.toThrow(/import\.meta/);
  await expect(
    assertNoImportMeta("exports.here = new URL('./x', import.meta.url);", "x"),
  ).rejects.toThrow("must not reference import.meta");
  // Mentioning it in a comment or string is fine.
  await expect(
    assertNoImportMeta(
      "// import.meta.filename\nexports.s = 'import.meta';",
      "x",
    ),
  ).resolves.toBeUndefined();
});

it("fails the build when an embedded value is missing", async () => {
  await expect(
    bundleCjs(entry, {
      __latexRendererSetupBrowserScript: JSON.stringify("x"),
    }),
  ).rejects.toThrow("__latexRendererAuthoringGuide is missing");
  await expect(
    bundleCjs(entry, {
      ...(await authoringGuideDefine(repository)),
    }),
  ).rejects.toThrow("__latexRendererSetupBrowserScript is missing");
});

it("keeps the filesystem variants for ESM services and development", async () => {
  const { authoringTopics, getAuthoringGuide } =
    await import("../packages/contracts/src/authoring-guide.js");
  const loaded = await getAuthoringGuide(authoringTopics[0]);
  expect(loaded.body.length).toBeGreaterThan(0);
  const { setupJavaScript } =
    await import("../packages/setup-web/src/assets.js");
  expect(setupJavaScript).toBe(
    await readFile(
      resolve(repository, "packages/setup-web/dist/browser-assets/setup.js"),
      "utf8",
    ),
  );
});

it("swaps only the intended .fs modules, never an unrelated one of the same name", async () => {
  const directory = await mkdtemp(join(tmpdir(), "embedded-sources-"));
  try {
    await writeFile(
      join(directory, "setup-script.fs.ts"),
      'export const setupJavaScript = "unrelated";\n',
    );
    const define = {
      __latexRendererSetupBrowserScript: JSON.stringify("// embedded setup"),
      ...(await authoringGuideDefine(repository)),
    };
    const result = await build({
      stdin: {
        contents: 'export { setupJavaScript } from "./setup-script.fs.js";',
        resolveDir: directory,
        loader: "ts",
      },
      bundle: true,
      write: false,
      platform: "node",
      format: "cjs",
      logLevel: "silent",
      define,
      plugins: [embeddedSourcesPlugin(repository, define)],
    });
    const [output] = result.outputFiles;
    expect(output?.text).toContain("unrelated");
    expect(output?.text).not.toContain("// embedded setup");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("keeps shebang entry points executable when writing bundles", async () => {
  const directory = await mkdtemp(join(tmpdir(), "embedded-sources-"));
  try {
    const entry = (name: string, text: string) => ({
      path: join(directory, "nested", name),
      text,
      contents: Buffer.from(text),
    });
    await writeBundleOutputs(
      [
        entry("tool.cjs", "#!/usr/bin/env node\nexports.a = 1;\n"),
        entry("lib.cjs", "exports.b = 2;\n"),
      ],
      "fixture",
    );
    expect((await stat(join(directory, "nested/tool.cjs"))).mode & 0o777).toBe(
      0o755,
    );
    expect((await stat(join(directory, "nested/lib.cjs"))).mode & 0o777).toBe(
      0o644,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
