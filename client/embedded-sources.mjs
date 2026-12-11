import { chmod, mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { transform } from "esbuild";

// CJS bundles have no import.meta, so they must never contain the filesystem
// variants of these sources. Each entry maps a filesystem module to the embedded
// variant that reads a build-time define instead.
const variants = [
  {
    filesystem: "packages/contracts/src/authoring-guide-source.fs.js",
    embedded: "packages/contracts/src/authoring-guide-source.embedded.ts",
    define: "__latexRendererAuthoringGuide",
  },
  {
    filesystem: "packages/setup-web/src/setup-script.fs.js",
    embedded: "packages/setup-web/src/setup-script.embedded.ts",
    define: "__latexRendererSetupBrowserScript",
  },
];

// Make a new import.meta occurrence in bundled code fail the build instead of
// printing a warning. Never downgrade this to a warning or silence it.
/** @type {Record<string, import("esbuild").LogLevel>} */
export const strictImportMeta = { "empty-import-meta": "error" };

export function embeddedSourcesPlugin(repository, define) {
  return {
    name: "embedded-sources",
    setup(build) {
      build.onResolve({ filter: /\.fs\.js$/ }, (args) => {
        // Only the exact modules above, resolved from the importer's directory;
        // an unrelated `*.fs.js` elsewhere is left alone.
        if (!args.path.startsWith(".")) return undefined;
        const requested = resolve(args.resolveDir, args.path);
        const variant = variants.find(
          ({ filesystem }) => join(repository, filesystem) === requested,
        );
        if (!variant) return undefined;
        if (typeof define[variant.define] !== "string")
          throw new Error(
            `Embedded value ${variant.define} is missing from the build define`,
          );
        return { path: join(repository, variant.embedded) };
      });
    },
  };
}

// Defence in depth for a built CJS bundle, beyond the build's own error: parse
// the output as CJS and fail on any real import.meta expression. Comments and
// strings that merely mention it are ignored.
export async function assertNoImportMeta(code, name) {
  try {
    await transform(code, {
      format: "cjs",
      logLevel: "silent",
      logOverride: strictImportMeta,
    });
  } catch (error) {
    throw new Error(`CJS bundle must not reference import.meta: ${name}`, {
      cause: error,
    });
  }
}

// Write bundles built with `write: false` after checking them. Entry points
// that start with a shebang stay executable, as esbuild itself would leave them.
export async function writeBundleOutputs(outputFiles, name) {
  for (const file of outputFiles) {
    await assertNoImportMeta(file.text, name);
    await mkdir(dirname(file.path), { recursive: true });
    const mode = file.text.startsWith("#!") ? 0o755 : 0o644;
    await writeFile(file.path, file.contents, { mode });
    await chmod(file.path, mode);
  }
}
