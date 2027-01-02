import { isMainModule } from "./is-main-module.mjs";
import { createHash } from "node:crypto";
import {
  chmod,
  lstat,
  readdir,
  readFile,
  readlink,
  realpath,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pruneRuntimeDependencies } from "./release-runtime.mjs";
import { buildReceiptName, buildTreeDigest } from "./release-build-digest.mjs";
import { releaseBuildPolicy } from "./release-build-policy.mjs";

const serverSetupBrowserOutput =
  "packages/setup-web/dist/browser-assets/server-setup.js";
const hashPattern = /^[a-f0-9]{64}$/;
const fingerprintPattern = /^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/;

async function buildSourceIdentity(root) {
  const bytes = await readFile(join(root, ".latex-renderer-release.json"));
  const { version, tag, commit } = JSON.parse(bytes);
  if (
    typeof version !== "string" ||
    !/^\d+\.\d+\.\d+(?:-rc\.[1-9]\d*)?$/.test(version) ||
    tag !== `v${version}` ||
    typeof commit !== "string" ||
    !/^[a-f0-9]{40}$/.test(commit)
  )
    throw new Error("Invalid release build source identity");
  return {
    releaseId: `${tag}-${commit.slice(0, 12)}`,
    sourceManifestSha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

// The caller has built in a private workspace from the verified archive.
// The receipt goes into the root-owned assembly, outside the output overlay.
export async function recordTrustedBuild(
  root,
  proof,
  { replace = false } = {},
) {
  const identity = await buildSourceIdentity(root);
  const { archiveSha256, buildOutputTreeSha256, signerSha256 } = proof;
  const outputTreeSha256 = await buildTreeDigest(root);
  await writeFile(
    join(root, buildReceiptName),
    `${JSON.stringify({
      ...identity,
      archiveSha256,
      buildOutputTreeSha256,
      outputTreeSha256,
      signerSha256,
    })}\n`,
    {
      flag: replace ? "w" : "wx",
      mode: 0o600,
    },
  );
}

// Read the receipt from a sealed assembly or published release.
export async function readTrustedBuildReceipt(root, releaseId) {
  const expected = await buildSourceIdentity(root);
  const path = join(root, buildReceiptName);
  const info = await lstat(path).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    throw new Error("Release lacks a build receipt from the installed Updater");
  });
  if (!info.isFile() || info.nlink !== 1 || info.size > 1024)
    throw new Error("Invalid release build receipt");
  const actual = JSON.parse(await readFile(path, "utf8"));
  if (
    expected.releaseId !== releaseId ||
    actual?.releaseId !== releaseId ||
    actual?.sourceManifestSha256 !== expected.sourceManifestSha256 ||
    typeof actual.archiveSha256 !== "string" ||
    !hashPattern.test(actual.archiveSha256) ||
    typeof actual.buildOutputTreeSha256 !== "string" ||
    !hashPattern.test(actual.buildOutputTreeSha256) ||
    !(
      actual.signerSha256 === null ||
      (typeof actual.signerSha256 === "string" &&
        fingerprintPattern.test(actual.signerSha256))
    )
  )
    throw new Error("Build receipt does not match the release source");
  if (
    typeof actual.outputTreeSha256 !== "string" ||
    !hashPattern.test(actual.outputTreeSha256)
  )
    throw new Error("Invalid release build tree digest");
  return actual;
}

export async function assertTrustedBuild(root, releaseId) {
  const actual = await readTrustedBuildReceipt(root, releaseId);
  if (actual.outputTreeSha256 !== (await buildTreeDigest(root)))
    throw new Error("Sealed assembly differs from its recorded build tree");
  return actual;
}

export async function deploymentBuildFormat(root, releaseId) {
  const manifest = JSON.parse(
    await readFile(join(root, ".latex-renderer-release.json"), "utf8"),
  );
  if (releaseBuildPolicy(manifest).transition) {
    const receipt = await lstat(join(root, buildReceiptName)).catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    if (!receipt && (await buildSourceIdentity(root)).releaseId === releaseId)
      return "transition";
  }
  await assertTrustedBuild(root, releaseId);
  return "receipt";
}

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
  "apps/public-mcp-agent/dist/instance.js",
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
  const privateCopy = [
    "-a",
    "--no-owner",
    "--no-group",
    "--no-devices",
    "--no-specials",
    "--chmod=D700,Fu-s,Fg-s",
  ];
  await runCommand("/usr/bin/rsync", [
    ...privateCopy,
    `${verifiedSource}/`,
    `${assembly}/`,
  ]);
  // Preserve existing source entries and import only generated directories.
  await runCommand("/usr/bin/rsync", [
    ...privateCopy,
    "--ignore-existing",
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
  await assertContainedSymlinks(assembly, assembly, {
    dependencyLinksOnly: true,
  });
}

// Gateway consent serves the signed assets directly. Remote consent uses
// the same files from the static site. Older releases lack the shared reader.
async function consentFontFiles(verifiedSource) {
  const reader = await lstat(
    join(verifiedSource, "packages/shared/src/web-fonts.ts"),
  ).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!reader) return [];
  const directory = "apps/admin-web/font-assets";
  const manifest = JSON.parse(
    await readFile(join(verifiedSource, directory, "manifest.json"), "utf8"),
  );
  const files = [
    "packages/shared/dist/web-fonts.js",
    join(directory, "manifest.json"),
  ];
  for (const name of [
    manifest.stylesheet,
    manifest.regional.ja,
    manifest.regional["zh-CN"],
    manifest.regional.ko,
    ...manifest.fonts,
    "Inter-OFL.txt",
    "Noto-OFL.txt",
  ]) {
    if (
      typeof name !== "string" ||
      !/^[a-zA-Z0-9-]+[.a-z0-9-]*\.(?:css|woff2|txt)$/.test(name)
    )
      throw new Error("Invalid web font filename");
    files.push(
      join(directory, name),
      join("apps/public-web/dist/assets/fonts", name),
    );
  }
  return files;
}

async function assertBuildOutputs(verifiedSource, root) {
  // Older releases rebuilt for recovery predate the icon assets.
  const icons = "apps/admin-web/icon-assets";
  const usesIcons = await lstat(
    join(verifiedSource, "apps/admin-web/src/assets/icons.ts"),
  ).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  const requiredIcons = usesIcons
    ? [
        "Lucide-LICENSE.txt",
        ...(await readdir(join(verifiedSource, icons))).filter((name) =>
          name.endsWith(".svg"),
        ),
      ].map((name) => join(icons, name))
    : [];
  for (const requiredPath of [
    ...requiredProductionBuildOutputs,
    ...requiredIcons,
    ...(await consentFontFiles(verifiedSource)),
  ]) {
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

export async function assertContainedSymlinks(
  root,
  directory,
  { dependencyLinksOnly = false } = {},
) {
  const canonicalRoot = await realpath(root);
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isSymbolicLink()) {
      // Deployment can update client metadata and its public mirrors in place.
      if (
        dependencyLinksOnly &&
        !/^(?:(?:apps|packages)\/[^/]+\/)?node_modules\//.test(
          path.slice(root.length + 1),
        )
      )
        throw new Error(
          `Unexpected symlink outside runtime dependencies: ${path}`,
        );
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
      await assertContainedSymlinks(root, path, { dependencyLinksOnly });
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
  const [verb, root, releaseId, ...extra] = process.argv.slice(2);
  if (
    typeof root !== "string" ||
    extra.length !== 0 ||
    !(
      (verb === "--assert-sealed-control-tree" && releaseId === undefined) ||
      (verb === "--deployment-build-format" && releaseId !== undefined)
    )
  ) {
    throw new Error(
      "usage: release-assembly.mjs --assert-sealed-control-tree ABSOLUTE_ROOT | --deployment-build-format ABSOLUTE_ROOT RELEASE_ID",
    );
  }
  if (resolve(root) !== root)
    throw new Error("Control tree root must be an absolute normalized path");
  await assertSealedControlTree(root);
  if (verb === "--deployment-build-format")
    process.stdout.write(`${await deploymentBuildFormat(root, releaseId)}\n`);
}

if (isMainModule(import.meta.url)) {
  await main().catch((error) => {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  });
}
