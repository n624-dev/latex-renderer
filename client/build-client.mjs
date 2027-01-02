import { adminKeys } from "../apps/admin-cli/src/web-keys.ts";
import { displayLocales } from "../packages/shared/src/locale.ts";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import {
  cp,
  mkdir,
  readdir,
  rm,
  stat,
  writeFile,
  readFile,
} from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { pipeline } from "node:stream/promises";
import { build } from "esbuild";
import { buildSetupBrowser } from "../packages/setup-web/build-browser.mjs";
import { authoringGuideDefine } from "./authoring-guide-define.mjs";
import {
  writeBundleOutputs,
  embeddedSourcesPlugin,
  strictImportMeta,
} from "./embedded-sources.mjs";
import yazl from "yazl";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outputRoot = join(repository, "client-dist");
const payloadName = "latex-renderer-client";
const payloadRoot = join(outputRoot, payloadName);
const version = JSON.parse(
  await readFile(join(repository, "package.json"), "utf8"),
).version;
const archiveName = `${payloadName}-${version}.zip`;
const archivePath = join(outputRoot, archiveName);
const bundleDefine = {
  "process.env.LATEX_RENDER_CLIENT_VERSION": JSON.stringify(version),
  __latexRendererSetupBrowserScript: JSON.stringify(await buildSetupBrowser()),
  ...(await authoringGuideDefine(repository)),
};
// Keep per-language strings opaque until the admin CLI selects a locale.
const adminLabels = {};
for (const locale of displayLocales) {
  if (locale === "en") continue;
  const catalog = JSON.parse(
    await readFile(
      join(repository, "apps/admin-web/locales/admin", locale + ".json"),
      "utf8",
    ),
  );
  adminLabels[locale] = JSON.stringify(
    Object.fromEntries(
      adminKeys.map((key) => {
        if (!catalog[key])
          throw new Error(`Missing Admin CLI label ${locale}/${key}`);
        return [key, catalog[key]];
      }),
    ),
  );
}
const workspaceAliases = {
  "@latex-renderer/api-client": join(
    repository,
    "packages/api-client/src/index.ts",
  ),
  "@latex-renderer/client-core": join(
    repository,
    "packages/client-core/src/index.ts",
  ),
  "@latex-renderer/contracts": join(
    repository,
    "packages/contracts/src/index.ts",
  ),
  "@latex-renderer/contracts/authoring-guide": join(
    repository,
    "packages/contracts/src/authoring-guide.ts",
  ),
  "@latex-renderer/contracts/font-preparation": join(
    repository,
    "packages/contracts/src/font-preparation.ts",
  ),
  "@latex-renderer/contracts/personal-font-tool": join(
    repository,
    "packages/contracts/src/personal-font-tool.ts",
  ),
  "@latex-renderer/contracts/renderer-mcp-definitions": join(
    repository,
    "packages/contracts/src/renderer-mcp-definitions.ts",
  ),
  "@latex-renderer/contracts/renderer-mcp-messages": join(
    repository,
    "packages/contracts/src/renderer-mcp-messages.ts",
  ),
  "@latex-renderer/contracts/font-supply": join(
    repository,
    "packages/contracts/src/font-supply.ts",
  ),
  "@latex-renderer/contracts/host-resource-wait": join(
    repository,
    "packages/contracts/src/host-resource-wait.ts",
  ),
  "@latex-renderer/mcp-core": join(
    repository,
    "packages/mcp-core/src/index.ts",
  ),
  "@latex-renderer/setup-core": join(
    repository,
    "packages/setup-core/src/index.ts",
  ),
  "@latex-renderer/setup-core/windows-credential": join(
    repository,
    "packages/setup-core/src/windows-credential.ts",
  ),
  "@latex-renderer/setup-web": join(
    repository,
    "packages/setup-web/src/index.ts",
  ),
  "@latex-renderer/shared": join(repository, "packages/shared/src/index.ts"),
  "@latex-renderer/shared/source-path": join(
    repository,
    "packages/shared/src/source-path.ts",
  ),
  "@latex-renderer/shared/source-preflight": join(
    repository,
    "packages/shared/src/source-preflight.ts",
  ),
  "@latex-renderer/shared/source-zip-node": join(
    repository,
    "packages/shared/src/source-zip-node.ts",
  ),
  "@latex-renderer/shared/audit": join(
    repository,
    "packages/shared/src/audit.ts",
  ),
  "@latex-renderer/shared/audit-messages": join(
    repository,
    "packages/shared/src/audit-messages.ts",
  ),
  "@latex-renderer/shared/retention-labels": join(
    repository,
    "packages/shared/src/retention-labels.ts",
  ),
  "@latex-renderer/shared/ai-messages": join(
    repository,
    "packages/shared/src/ai-messages.ts",
  ),
  "@latex-renderer/shared/locale": join(
    repository,
    "packages/shared/src/locale.ts",
  ),
  "@latex-renderer/shared/draft-reply-quota": join(
    repository,
    "packages/shared/src/draft-reply-quota.ts",
  ),
  "@latex-renderer/shared/update-completion": join(
    repository,
    "packages/shared/src/update-completion.ts",
  ),
  "@latex-renderer/zip-validation": join(
    repository,
    "packages/zip-validation/src/index.ts",
  ),
};

await rm(outputRoot, { recursive: true, force: true });
await mkdir(join(payloadRoot, "app"), { recursive: true });
await mkdir(join(payloadRoot, "bin"), { recursive: true });
await Promise.all([
  bundle(
    "client/cli.ts",
    join(payloadRoot, "app", "latex-render.cjs"),
    bundleDefine,
  ),
  bundle(
    "apps/admin-cli/src/index.ts",
    join(payloadRoot, "app", "latex-render-admin.mjs"),
    { ...bundleDefine, __adminCliLabels: JSON.stringify(adminLabels) },
    "esm",
  ),
  bundle(
    "client/mcp.ts",
    join(payloadRoot, "app", "latex-renderer-mcp.cjs"),
    bundleDefine,
  ),
  bundle(
    "client/install.ts",
    join(outputRoot, "install.mjs"),
    bundleDefine,
    "esm",
  ),
  bundle(
    "client/uninstall.ts",
    join(outputRoot, "uninstall.mjs"),
    bundleDefine,
    "esm",
  ),
]);
await Promise.all([
  writeFile(join(payloadRoot, "app", "launchers.pending"), ""),
  cp(
    join(repository, "client/windows/win.cjs"),
    join(payloadRoot, "app", "win.cjs"),
  ),
  cp(
    join(repository, "client/windows/latex-render.cmd"),
    join(payloadRoot, "bin", "latex-render.cmd"),
  ),
  cp(
    join(repository, "client/windows/latex-renderer-mcp.cmd"),
    join(payloadRoot, "bin", "latex-renderer-mcp.cmd"),
  ),
  cp(
    join(repository, "client/unix/latex-render"),
    join(payloadRoot, "bin", "latex-render"),
  ),
  cp(
    join(repository, "client/unix/latex-render"),
    join(payloadRoot, "bin", "n624-latex"),
  ),
  cp(
    join(repository, "client/windows/latex-render.cmd"),
    join(payloadRoot, "bin", "n624-latex.cmd"),
  ),
  cp(
    join(repository, "client/unix/latex-renderer-mcp"),
    join(payloadRoot, "bin", "latex-renderer-mcp"),
  ),
  cp(
    join(repository, "client/unix/latex-render"),
    join(payloadRoot, "bin", "latex-render-admin"),
  ),
  cp(
    join(repository, "client/windows/latex-render.cmd"),
    join(payloadRoot, "bin", "latex-render-admin.cmd"),
  ),
  cp(join(outputRoot, "install.mjs"), join(payloadRoot, "install.mjs")),
  cp(join(outputRoot, "uninstall.mjs"), join(payloadRoot, "uninstall.mjs")),
  cp(
    join(repository, "client/windows/install.ps1"),
    join(payloadRoot, "install.ps1"),
  ),
  cp(
    join(repository, "client/windows/uninstall.ps1"),
    join(payloadRoot, "uninstall.ps1"),
  ),
  cp(join(repository, "client/README.md"), join(payloadRoot, "README.md")),
  cp(
    join(repository, "apps/admin-web/icon-assets/Lucide-LICENSE.txt"),
    join(payloadRoot, "LUCIDE-LICENSE.txt"),
  ),
  cp(join(repository, "LICENSE"), join(payloadRoot, "LICENSE")),
  cp(
    join(repository, "integrations/latex-renderer/skills/latex-renderer"),
    join(payloadRoot, "skill"),
    { recursive: true },
  ),
  writeFile(join(payloadRoot, "VERSION"), `${version}\n`, { mode: 0o644 }),
]);
await createZip(payloadRoot, archivePath);
const archiveInfo = await stat(archivePath);
const archiveSha256 = await sha256(archivePath);
const manifest = {
  version,
  archive: archiveName,
  sha256: archiveSha256,
  size: archiveInfo.size,
  minimumNodeVersion: "24.0.0",
};
await writeFile(
  join(outputRoot, "manifest.json"),
  `${JSON.stringify(manifest, null, 2)}\n`,
  { mode: 0o644 },
);
await cp(
  join(repository, "client/windows/install.ps1"),
  join(outputRoot, "install.ps1"),
);
await cp(
  join(repository, "client/windows/uninstall.ps1"),
  join(outputRoot, "uninstall.ps1"),
);
process.stdout.write(
  `Built ${relative(repository, archivePath)} (${archiveInfo.size} bytes, sha256 ${archiveSha256})\n`,
);

async function bundle(entry, outfile, define = {}, format = "cjs") {
  const result = await build({
    entryPoints: [join(repository, entry)],
    outfile,
    bundle: true,
    platform: "node",
    format,
    target: "node24",
    sourcemap: false,
    legalComments: "none",
    define,
    alias: workspaceAliases,
    plugins: [embeddedSourcesPlugin(repository, define)],
    logOverride: strictImportMeta,
    ...(format === "cjs" ? { write: false } : {}),
    ...(format === "esm"
      ? {
          banner: {
            js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
          },
        }
      : {}),
  });
  await writeBundleOutputs(result.outputFiles ?? [], entry);
}

async function createZip(root, destination) {
  const zip = new yazl.ZipFile();
  const completion = pipeline(
    zip.outputStream,
    createWriteStream(destination, { flags: "wx", mode: 0o644 }),
  );
  for (const path of await walk(root)) {
    zip.addFile(
      path,
      `${payloadName}/${relative(root, path).replaceAll("\\", "/")}`,
      {
        mode: 0o644,
        mtime: new Date("1980-01-01T00:00:00Z"),
      },
    );
  }
  zip.end();
  await completion;
}

async function walk(directory) {
  const result = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) result.push(...(await walk(path)));
    else if (entry.isFile()) result.push(path);
  }
  return result.sort();
}

async function sha256(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}
