#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, URL } from "node:url";

import { isMainModule } from "../scripts/is-main-module.mjs";
import { upstream } from "../scripts/github-cli.mjs";
import { stageLegacyUnitPolicy } from "../scripts/host-mutation-policy.mjs";
import {
  ingressScripts,
  ingressSupport,
  statusScripts,
} from "./server-files.mjs";

const repository = fileURLToPath(new URL("../../", import.meta.url));

if (isMainModule(import.meta.url)) {
  process.umask(0o022);
  const work = await mkdtemp(join(tmpdir(), "n624-latex-deb-"));
  try {
    await buildPackage(work);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

async function buildPackage(work) {
  const [architecture, destination] = process.argv.slice(2);
  const cpu = { amd64: "x64", arm64: "arm64" }[architecture];
  if (!cpu || !destination || process.argv.length !== 4)
    throw new Error("Usage: build-package.mjs amd64|arm64 OUTPUT_DIRECTORY");
  const version = JSON.parse(
    await readFile(join(repository, "package.json")),
  ).version;
  if (
    typeof version !== "string" ||
    !/^\d+\.\d+\.\d+(?:-rc\.[1-9]\d*)?$/.test(version)
  )
    throw new Error("Unsupported package version");
  const packageVersion = version.replace("-rc.", "~rc.");
  const runtime = JSON.parse(
    await readFile(new URL("./node-runtime.json", import.meta.url)),
  );
  const nodeName = `node-v${runtime.version}-linux-${cpu}`;
  const archiveName = `${nodeName}.tar.xz`;
  const output = resolve(destination);
  const archive = join(work, archiveName);
  const download = [
    "--disable",
    "--fail",
    "--silent",
    "--show-error",
    "--location",
    "--proto",
    "=https",
    "--proto-redir",
    "=https",
    "--max-time",
    "180",
    "--max-filesize",
    "83886080",
    "--output",
    archive,
    `https://nodejs.org/dist/v${runtime.version}/${archiveName}`,
  ];
  for (let attempt = 1; ; attempt++) {
    try {
      execFileSync("curl", download, { stdio: "inherit" });
      break;
    } catch (error) {
      // DNS, connection, partial transfer, timeout, empty reply and HTTP/2 errors.
      if (
        attempt >= 3 ||
        ![5, 6, 7, 16, 18, 28, 52, 55, 56, 92].includes(error.status)
      )
        throw error;
      await rm(archive, { force: true });
      await sleep(attempt * 1000);
    }
  }
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(archive)) hash.update(chunk);
  if (hash.digest("hex") !== runtime.sha256[architecture])
    throw new Error("Node.js archive failed the pinned SHA-256 check");

  const packageRoot = join(work, "package");
  const library = join(packageRoot, "usr/lib/n624-latex");
  const executable = join(packageRoot, "usr/bin");
  await mkdir(join(library, "runtime"), { recursive: true, mode: 0o755 });
  await mkdir(executable, { recursive: true, mode: 0o755 });
  await mkdir(join(packageRoot, "DEBIAN"), { mode: 0o755 });
  execFileSync("tar", [
    "-xJf",
    archive,
    "--strip-components=1",
    "--no-same-owner",
    "-C",
    join(library, "runtime"),
    `${nodeName}/bin/node`,
    `${nodeName}/LICENSE`,
  ]);
  const corepack = join(work, "corepack.tgz");
  execFileSync("curl", [
    "--fail",
    "--silent",
    "--show-error",
    "--proto",
    "=https",
    "--max-time",
    "60",
    "--max-filesize",
    "8388608",
    "--output",
    corepack,
    `https://registry.npmjs.org/corepack/-/corepack-${runtime.corepack.version}.tgz`,
  ]);
  if (
    createHash("sha512")
      .update(await readFile(corepack))
      .digest("base64") !== runtime.corepack.sha512
  )
    throw new Error("Corepack archive failed the pinned SHA-512 check");
  const corepackRoot = join(library, "runtime/corepack");
  await mkdir(corepackRoot, { mode: 0o755 });
  execFileSync("tar", [
    "-xzf",
    corepack,
    "--strip-components=1",
    "--no-same-owner",
    "-C",
    corepackRoot,
  ]);
  await cp(
    join(repository, "client-dist/latex-renderer-client"),
    join(library, "client"),
    { recursive: true },
  );
  await cp(
    join(library, "client", "LUCIDE-LICENSE.txt"),
    join(library, "LUCIDE-LICENSE.txt"),
  );
  await stageServer(join(library, "server"), version);
  for (const name of [
    "n624-latex",
    "latex-render",
    "latex-render-admin",
    "latex-renderer-mcp",
  ]) {
    const path = join(executable, name);
    await cp(join(repository, "deploy/apt/launcher.sh"), path);
    await chmod(path, 0o755);
  }
  const completions = join(
    packageRoot,
    "usr/share/bash-completion/completions",
  );
  await mkdir(completions, { recursive: true });
  await cp(
    join(repository, "deploy/apt/n624-latex.bash"),
    join(completions, "n624-latex"),
  );
  const installedSize = execFileSync(
    "du",
    ["--apparent-size", "-sk", library],
    {
      encoding: "utf8",
    },
  )
    .trim()
    .split(/\s+/)[0];
  await writeFile(
    join(packageRoot, "DEBIAN/control"),
    [
      "Package: n624-latex",
      `Version: ${packageVersion}`,
      `Architecture: ${architecture}`,
      "Maintainer: n624-dev <n624-dev@users.noreply.github.com>",
      "Section: tex",
      "Priority: optional",
      `Installed-Size: ${installedSize}`,
      "Depends: ca-certificates, curl, python3 (>= 3.11), libc6 (>= 2.28), libatomic1, libgcc-s1, libstdc++6",
      "Homepage: https://github.com/n624-dev/latex-renderer",
      "Description: LaTeX Renderer client and server setup launcher",
      " Compile documents remotely and configure a local LaTeX Renderer server.",
      "",
    ].join("\n"),
  );
  await mkdir(output, { recursive: true });
  execFileSync(
    "dpkg-deb",
    [
      "--root-owner-group",
      "-Zxz",
      "-z3",
      "--build",
      packageRoot,
      join(output, `n624-latex_${packageVersion}_${architecture}.deb`),
    ],
    { stdio: "inherit" },
  );
}

export async function stageServer(server, version) {
  // Setup and restore diagnostics share the release's locale resolver.
  // Strip its types here so the bootstrap needs only JavaScript at runtime.
  const locale = "packages/shared/src/locale";
  await mkdir(dirname(join(server, locale)), { recursive: true });
  await writeFile(
    join(server, locale + ".mjs"),
    stripTypeScriptTypes(
      await readFile(join(repository, locale + ".ts"), "utf8"),
    ),
    { mode: 0o644 },
  );
  await mkdir(join(server, "deploy/scripts"), { recursive: true });
  for (const name of [
    "n624-latex-server.mjs",
    "server-setup-preflight.mjs",
    "server-host-commands.mjs",
    "setup-messages.mjs",
    "server-config-cli.mjs",
    "terminal-approval.mjs",
    "server-config-help.mjs",
    "server-settings-inventory.mjs",
    "runtime-builder-image.mjs",
    "image-update-policy.mjs",
    "durable-storage.mjs",
    "durable-file-batch.mjs",
    "is-main-module.mjs",
    "server-install-files.mjs",
    "server-install-store.mjs",
    "server-install-transaction.mjs",
    "server-setup-units.mjs",
    ...ingressScripts,
    ...statusScripts,
    "setup-resource-review.mjs",
    "host-resources.mjs",
    "n624-setup-version.mjs",
    "renderer-output-settings.mjs",
    "scoped-renderer-storage.mjs",
    "renderer-project-quota.py",
    "environment.mjs",
    "managed-release.mjs",
    "release-build-policy.mjs",
    "github-cli.mjs",
    "upgrade-updater.sh",
    "upgrade-updater.mjs",
    "release-attestation.mjs",
    "release-version.mjs",
    "release-archive.mjs",
    "updater-slot-entry.mjs",
    "privileged-runtime.py",
    "prepare-legacy-upgrade.py",
    "host-mutation-boot.mjs",
    "update-manager-helper-launcher.sh",
    "updater-activation.mjs",
    "updater-transport.mjs",
    "install-github-cli.py",
    "mutation-lock.mjs",
    "inherited-mutation-lock.mjs",
  ]) {
    const path = join(server, "deploy/scripts", name);
    const source = join(repository, "deploy/scripts", name);
    if (name === "setup-messages.mjs") {
      const messages = await readFile(source, "utf8");
      await writeFile(path, messages.replace(locale + ".ts", locale + ".mjs"));
    } else {
      await cp(source, path);
    }
    // The root-only bootstrap rejects writable package code. Do not inherit
    // group write permissions from shared development checkouts.
    await chmod(path, name.endsWith(".py") ? 0o755 : 0o644);
  }
  for (const file of ingressSupport) {
    const path = join(server, file);
    await mkdir(dirname(path), { recursive: true, mode: 0o755 });
    await cp(join(repository, file), path);
    await chmod(path, 0o644);
  }
  const units = {};
  await stageLegacyUnitPolicy((name, contents) => {
    units[name] = contents;
  });
  // Keep the isolated guard independent of the installed application's catalogs.
  const messages = {};
  const catalogs = join(repository, "apps/admin-web/locales/admin");
  for (const file of await readdir(catalogs)) {
    if (!file.endsWith(".json")) continue;
    const {
      policyPreflight,
      preflightNotifyOnly,
      completedSuccessfully,
      updatePolicy,
      applyAutomatically,
    } = JSON.parse(await readFile(join(catalogs, file), "utf8"));
    if (!completedSuccessfully || !updatePolicy || !applyAutomatically)
      throw new Error(`Missing automatic update policy labels in ${file}`);
    const preflightAutomatic = `${completedSuccessfully} ${updatePolicy} — ${applyAutomatically}`;
    messages[file.slice(0, -5)] = {
      policyPreflight,
      preflightNotifyOnly,
      preflightAutomatic,
    };
  }
  await writeFile(
    join(server, "deploy/scripts/preflight.json"),
    JSON.stringify({
      version,
      units,
      messages,
      verifier: { x86_64: upstream.get("x64"), aarch64: upstream.get("arm64") },
    }),
  );
  const setupLocales = "deploy/scripts/setup-locales";
  await mkdir(join(server, setupLocales), { recursive: true });
  for (const name of await readdir(join(repository, setupLocales))) {
    if (!name.endsWith(".json")) continue;
    const path = join(server, setupLocales, name);
    await cp(join(repository, setupLocales, name), path);
    await chmod(path, 0o644);
  }
  const setupCore = "packages/server-setup-core/src";
  await mkdir(join(server, setupCore), { recursive: true });
  for (const name of await readdir(join(repository, setupCore))) {
    if (!name.endsWith(".mjs")) continue;
    const path = join(server, setupCore, name);
    await cp(join(repository, setupCore, name), path);
    await chmod(path, 0o644);
  }
  const runtimeMetadata = join(server, "node-runtime.json");
  await cp(join(repository, "deploy/apt/node-runtime.json"), runtimeMetadata);
  await chmod(runtimeMetadata, 0o644);
}
