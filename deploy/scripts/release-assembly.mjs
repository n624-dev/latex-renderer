import { isMainModule } from "./is-main-module.mjs";
import { chmod, lstat, readdir, readlink, realpath } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pruneRuntimeDependencies } from "./release-runtime.mjs";

const serverSetupBrowserOutput =
  "packages/setup-web/dist/browser-assets/server-setup.js";

export const requiredProductionBuildOutputs = [
  "apps/admin-api/dist/server.js",
  "apps/admin-local/dist/index.js",
  "packages/auth/dist/bootstrap-owner.js",
  serverSetupBrowserOutput,
  "apps/admin-web/dist/server.js",
  "apps/internal-api/dist/server.js",
  "apps/remote-mcp/dist/server.js",
  "apps/public-mcp-agent/dist/server.js",
  "apps/public-mcp-agent/dist/setup.js",
  "apps/public-mcp-gateway/dist/server.js",
  "apps/public-mcp-gateway/dist/backup-cli.js",
  "apps/renderer-api/dist/server.js",
  "apps/renderer-worker/dist/index.js",
  "apps/standalone-gateway/dist/server.js",
  "client-dist/manifest.json",
  "apps/public-web/dist/index.html",
];

export async function assembleBuildArtifacts({
  verifiedSource,
  buildSource,
  assembly,
  runCommand,
}) {
  // Preserve file executable bits, but never import the build user's owner or
  // directory modes. The assembly must stay private throughout BOTH copies,
  // not only while dependency selection runs after the transfers finish.
  const privateCopy = ["-a", "--no-owner", "--no-group", "--chmod=D700"];
  await runCommand("rsync", [
    ...privateCopy,
    `${verifiedSource}/`,
    `${assembly}/`,
  ]);
  await runCommand("rsync", [
    ...privateCopy,
    "--prune-empty-dirs",
    "--include=/node_modules/***",
    "--include=/client-dist/***",
    "--include=/apps/",
    "--include=/apps/*/",
    "--include=/apps/*/dist/***",
    "--include=/apps/*/node_modules/***",
    "--include=/packages/",
    "--include=/packages/*/",
    "--include=/packages/*/dist/***",
    "--include=/packages/*/node_modules/***",
    "--exclude=*",
    `${buildSource}/`,
    `${assembly}/`,
  ]);
  // Keep the explicit boundary even when the command adapter is injected.
  await chmod(assembly, 0o700);
  await pruneRuntimeDependencies(assembly);
  await assertBuildOutputs(verifiedSource, assembly);
  await assertContainedSymlinks(assembly, assembly);
}

async function assertBuildOutputs(verifiedSource, root) {
  for (const requiredPath of requiredProductionBuildOutputs) {
    if (requiredPath === serverSetupBrowserOutput) {
      try {
        await lstat(
          join(verifiedSource, "deploy/scripts/server-setup-browser.ts"),
        );
      } catch (error) {
        if (error.code === "ENOENT") continue;
        throw error;
      }
    }
    if (/^apps\/public-mcp-(agent|gateway)\/dist\//.test(requiredPath)) {
      const original = requiredPath
        .replace("/dist/", "/src/")
        .replace(/\.js$/, ".ts");
      try {
        await lstat(join(verifiedSource, original));
      } catch (error) {
        if (error.code === "ENOENT") continue;
        throw error;
      }
    }
    if (requiredPath === "apps/public-web/dist/index.html") {
      try {
        await lstat(
          join(verifiedSource, "deploy/scripts/build-public-static.mjs"),
        );
      } catch (error) {
        if (error.code === "ENOENT") continue;
        throw error;
      }
    }
    // This helper also rebuilds independently verified historical Releases for
    // update/recovery. Do not require a module those sources never contained.
    // Any release containing the owner primitive or its setup consumer must
    // still produce the compiled module; never infer this from build outputs.
    if (
      requiredPath === "packages/auth/dist/bootstrap-owner.js" &&
      !(await ownerBootstrapRequired(verifiedSource))
    )
      continue;
    const entry = await lstat(join(root, requiredPath));
    if (!entry.isFile())
      throw new Error(
        `Required production build output is missing: ${requiredPath}`,
      );
  }
}

// Check derived outputs directly without copying the entire dependency tree
// in the unprivileged controller. Root independently assembles and verifies it.
export async function validateBuildArtifacts({ verifiedSource, buildSource }) {
  await assertBuildOutputs(verifiedSource, buildSource);
  const paths = ["node_modules", "client-dist"];
  for (const group of ["apps", "packages"]) {
    let names;
    try {
      names = await readdir(join(buildSource, group));
    } catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    for (const name of names) {
      paths.push(`${group}/${name}/dist`, `${group}/${name}/node_modules`);
    }
  }
  for (const path of paths) {
    const directory = join(buildSource, path);
    let info;
    try {
      info = await lstat(directory);
    } catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    if (!info.isDirectory())
      throw new Error(`Invalid build output directory: ${path}`);
    await assertContainedSymlinks(buildSource, directory);
  }
}

async function ownerBootstrapRequired(source) {
  for (const path of [
    "packages/auth/src/bootstrap-owner.ts",
    "deploy/scripts/server-setup-initial-host.mjs",
  ]) {
    try {
      if (!(await lstat(join(source, path))).isFile())
        throw new Error("Invalid owner bootstrap source entry");
      return true;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  return false;
}

export async function assertContainedSymlinks(root, directory) {
  const canonicalRoot = await realpath(root);
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isSymbolicLink()) {
      const target = resolve(dirname(path), await readlink(path));
      if (target !== root && !target.startsWith(`${root}/`))
        throw new Error(`Build output symlink escapes the release: ${path}`);
      const canonicalTarget = await realpath(target);
      if (
        canonicalTarget !== canonicalRoot &&
        !canonicalTarget.startsWith(`${canonicalRoot}/`)
      )
        throw new Error(`Build output symlink escapes the release: ${path}`);
    } else if (entry.isDirectory()) {
      await assertContainedSymlinks(root, path);
    } else if (!entry.isFile()) {
      throw new Error(
        `Build output contains a special filesystem entry: ${path}`,
      );
    }
  }
}

export async function assertSealedControlTree(root, expectedUid = 0) {
  const absoluteRoot = resolve(root);
  const rootEntry = await lstat(absoluteRoot);
  if (!rootEntry.isDirectory())
    throw new Error("Control tree root must be a directory");
  const canonicalRoot = await realpath(absoluteRoot);
  await inspectSealedEntry(
    absoluteRoot,
    canonicalRoot,
    absoluteRoot,
    expectedUid,
    rootEntry.dev,
  );
}

async function inspectSealedEntry(
  root,
  canonicalRoot,
  path,
  expectedUid,
  expectedDevice,
) {
  const entry = await lstat(path);
  if (entry.uid !== expectedUid)
    throw new Error(`Control tree entry has an unexpected owner: ${path}`);
  if (entry.dev !== expectedDevice)
    throw new Error(`Control tree crosses a filesystem boundary: ${path}`);
  if (entry.isSymbolicLink()) {
    // POSIX symlink mode bits are normally reported as 0777 and do not grant
    // write access to the link.  Ownership and a contained, existing target
    // are the security properties that matter for a sealed symlink.
    const target = resolve(dirname(path), await readlink(path));
    if (target !== root && !target.startsWith(`${root}/`))
      throw new Error(`Control tree symlink escapes the release: ${path}`);
    const canonicalTarget = await realpath(target);
    if (
      canonicalTarget !== canonicalRoot &&
      !canonicalTarget.startsWith(`${canonicalRoot}/`)
    )
      throw new Error(`Control tree symlink escapes the release: ${path}`);
    return;
  }
  if ((entry.mode & 0o022) !== 0)
    throw new Error(`Control tree entry is group/world-writable: ${path}`);
  if (entry.isDirectory()) {
    for (const child of await readdir(path))
      await inspectSealedEntry(
        root,
        canonicalRoot,
        join(path, child),
        expectedUid,
        expectedDevice,
      );
  } else if (!entry.isFile()) {
    throw new Error(
      `Control tree contains a special filesystem entry: ${path}`,
    );
  }
}

async function main() {
  const [verb, root, ...extra] = process.argv.slice(2);
  if (
    verb !== "--assert-sealed-control-tree" ||
    typeof root !== "string" ||
    extra.length !== 0
  ) {
    throw new Error(
      "usage: release-assembly.mjs --assert-sealed-control-tree ABSOLUTE_ROOT",
    );
  }
  if (resolve(root) !== root)
    throw new Error("Control tree root must be an absolute normalized path");
  await assertSealedControlTree(root);
}

if (isMainModule(import.meta.url)) {
  await main().catch((error) => {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  });
}
