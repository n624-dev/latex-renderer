#!/usr/bin/env node
import { hasPendingUpdaterActivation, requireTargetUpdater } from "./updater-status.mjs";
import { backupReaderArgs } from "./updater-slot-entry.mjs";
import { prepareHttpActivation } from "./http-services.mjs";
import { isMainModule } from "./is-main-module.mjs";

/*
 * Privileged side of the application updater.
 *
 * This program is intentionally not a daemon.  The non-root Update Manager
 * invokes it through the fixed sudoers entry installed by install-host.sh.
 * Input is one bounded JSON request on stdin; only the verbs below are
 * accepted and every path is derived from a fixed host directory.  Keeping
 * the privileged code short-lived means a compromised controller cannot keep
 * a root process alive or choose an arbitrary command/path.
 */

import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { withHostRecovery } from "./update-recovery-host.mjs";
import { assertInstallationSettled } from "./release-retention.mjs";
import { githubJson as readGitHubJson } from "./github-json.mjs";
import { applyPreparationExitCode } from "./privileged-process-output.mjs";
import { createHelperProgress, helperProgressPath } from "./update-manager-state.mjs";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readlink,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { appendFileSync, createReadStream, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { clearTimeout, setTimeout } from "node:timers";
import { parseEnv } from "node:util";
import { ServerInstallStore } from "./server-install-store.mjs";
import {
  freshImageUpdatePolicy,
  initialImageUpdateEnvironment,
} from "./image-update-policy.mjs";
import {
  assembleBuildArtifacts,
  assertContainedSymlinks,
  assertSealedControlTree,
  assertTrustedBuild,
  recordTrustedBuild,
} from "./release-assembly.mjs";
import { validateReleaseArchive } from "./release-archive.mjs";
import {
  copyRootReleaseBundle,
  prepareReleaseExtraction,
} from "./release-extraction.mjs";
import { releaseAttestationArgs } from "./release-attestation.mjs";
import { githubCliEnvironment, requireRollbackVerifier, resolveGitHubCli } from "./github-cli.mjs";
import { buildFileDigest, buildTreeDigest } from "./release-build-digest.mjs";
import {
  collectBuildWorkspaces,
  writeBuildCredentials,
} from "./release-build-host.mjs";
import {
  assertApplicationUpdatePath,
  serverArchive, serverAsset, serverDirectory, releaseBuildPolicy,
} from "./release-build-policy.mjs";
import {
  configuredMcpbSigner,
  signReleaseMcpb,
} from "./release-mcpb-signing.mjs";
import { validatedReleaseRendererFingerprint } from "./runtime-image-identity.mjs";
import {
  assertRollbackPublication,
  verifyPublishedRelease,
} from "./release-publication.mjs";
import {
  acquireMutationLockForPath,
  applicationRuntimeGroup,
  HOST_MUTATION_DIRECTORY,
  HOST_SOCKET_DIRECTORY,
  prepareRuntimeMutationLockForPath,
} from "./mutation-lock.mjs";
import { readDirectMutationLayout } from "./legacy-mutation-holder.mjs";
import {
  acquireRootControllerMutationLock as lockRootController,
  createUpdaterAccount,
  installHostMutationPolicy,
  preparePendingHostMutation,
} from "./host-mutation-policy.mjs";
import { UpdaterSlots } from "./updater-slots.mjs";
import {
  acquireInheritedMutationLock,
  acquireInheritedMutationLockForPath,
  withInheritedMutationLock,
} from "./inherited-mutation-lock.mjs";
import {
  prepareInitialDeploymentDatabase,
  applicationDatabaseIdentity,
} from "./application-database-file.mjs";
import {
  assertValidatedCandidateTag,
  compareReleaseVersions as compareVersions,
  isReleaseCandidate,
  validReleaseVersion,
} from "./release-version.mjs";

if (process.getuid?.() !== 0) throw new Error("Update helper must run as root");

const repository = "n624-dev/latex-renderer";
const stateRoot = "/var/lib/latex-renderer/update-manager";
const controllerStagingRoot = join(stateRoot, "staging");
const privilegedStagingRoot = "/opt/latex-renderer/update-staging";
const releaseRoot = "/opt/latex-renderer/releases";
const currentLink = "/opt/latex-renderer/current";
const deploymentDriver = join(
  dirname(fileURLToPath(import.meta.url)),
  "deploy-production-release.sh",
);
const maxBundleBytes = positiveInteger(
  process.env.UPDATE_MAX_BUNDLE_BYTES,
  1024 * 1024 * 1024,
  1024,
  2 * 1024 * 1024 * 1024,
);
const maxArchiveEntries = positiveInteger(
  process.env.UPDATE_MAX_ARCHIVE_ENTRIES,
  50_000,
  1,
  100_000,
);
const maxExpandedBytes = positiveInteger(
  process.env.UPDATE_MAX_EXPANDED_BYTES,
  2 * 1024 * 1024 * 1024,
  1024 * 1024,
  8 * 1024 * 1024 * 1024,
);
const maxExpandedFileBytes = positiveInteger(
  process.env.UPDATE_MAX_EXPANDED_FILE_BYTES,
  256 * 1024 * 1024,
  1,
  maxExpandedBytes,
);
const maxOutputBytes = positiveInteger(
  process.env.UPDATE_MAX_OPERATION_LOG_BYTES,
  4 * 1024 * 1024,
  64 * 1024,
  64 * 1024 * 1024,
);
const helperSource = fileURLToPath(import.meta.url);
const helperRoot = resolve(dirname(helperSource), "../..");
const bootstrapControlFiles = [
  "deploy/scripts/update-manager-helper.mjs",
  "deploy/scripts/github-json.mjs",
  "deploy/scripts/github-cli.mjs",
  "deploy/scripts/application-database-file.mjs",
  "deploy/scripts/server-install-store.mjs",
  "deploy/scripts/server-install-transaction.mjs",
  "deploy/scripts/image-update-policy.mjs",
  "deploy/scripts/update-recovery.mjs",
  "deploy/scripts/update-recovery-host.mjs",
  "deploy/scripts/ingress-was-active.mjs",
  "deploy/scripts/release-assembly.mjs",
  "deploy/scripts/release-build-digest.mjs",
  "deploy/scripts/release-build-host.mjs",
  "deploy/scripts/updater-host-settings.mjs",
  "deploy/scripts/release-build-policy.mjs",
  "deploy/scripts/release-build-worker.mjs",
  "deploy/scripts/release-mcpb-signing.mjs",
  "deploy/scripts/release-archive.mjs",
  "deploy/scripts/release-attestation.mjs",
  "deploy/scripts/runtime-image-identity.mjs",
  "deploy/scripts/mutation-lock.mjs",
  "deploy/scripts/privileged-runtime.py",
  "deploy/scripts/install-github-cli.py",
  "deploy/scripts/host-mutation-policy.mjs",
  "deploy/scripts/host-mutation-boot.mjs",
  "deploy/scripts/legacy-mutation-holder.mjs",
  "deploy/scripts/install-updater-bootstrap.mjs",
  "deploy/scripts/updater-slots.mjs",
  "deploy/scripts/updater-status.mjs",
  "deploy/scripts/inherited-mutation-lock.mjs",
  "deploy/scripts/release-publication.mjs",
  "deploy/scripts/release-retention.mjs",
  "deploy/scripts/updater-slot-entry.mjs",
  "deploy/scripts/release-version.mjs",
];

function positiveInteger(value, fallback, minimum, maximum) {
  const parsed = value == null ? fallback : Number(value);
  if (
    !Number.isSafeInteger(parsed) ||
    parsed < minimum ||
    parsed > maximum ||
    (value != null && !/^(?:0|[1-9]\d*)$/.test(String(value)))
  ) {
    throw new Error("Invalid Update Manager helper limit");
  }
  return parsed;
}

function validReleaseId(value) {
  if (
    typeof value !== "string" ||
    !/^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-rc\.[1-9]\d*)?-[a-f0-9]{12}$/.test(
      value,
    )
  )
    throw new Error("Release identifier is invalid");
  return value;
}

function validStageName(value, version) {
  const versionPattern = version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (
    typeof value !== "string" ||
    !new RegExp(`^v${versionPattern}-[A-Za-z0-9]{6}$`).test(value)
  ) {
    throw new Error("Update staging identifier is invalid");
  }
  return value;
}

function redact(value) {
  return String(value)
    .replace(
      /((?:authorization|password|secret|token|credential)[=:][ \t]*)[^\s]+/gi,
      "$1[REDACTED]",
    )
    .replace(/\b(?:gh[oprsu]_|github_pat_)[A-Za-z0-9_]+\b/g, "[REDACTED]");
}

let outputBytes = 0;
let outputLimitReached = false;
let helperMutationLock = null;
let recordStep = () => {};
let outputDisconnected = false;
process.stdout.on("error", () => {
  outputDisconnected = true;
});
async function writeOutput(value) {
  if (outputLimitReached || outputDisconnected || process.stdout.destroyed)
    return;
  const bytes = Buffer.from(redact(value));
  const remaining = maxOutputBytes - outputBytes;
  if (remaining <= 0) {
    outputLimitReached = true;
    return;
  }
  const chunk =
    bytes.length <= remaining ? bytes : bytes.subarray(0, remaining);
  outputBytes += chunk.length;
  await new Promise((resolve) =>
    process.stdout.write(chunk, (error) => {
      if (error) outputDisconnected = true;
      resolve();
    }),
  );
  if (chunk.length < bytes.length) {
    outputLimitReached = true;
    if (!outputDisconnected)
      await new Promise((resolve) =>
        process.stdout.write("\n[LOG_LIMIT_REACHED]\n", (error) => {
          if (error) outputDisconnected = true;
          resolve();
        }),
      );
  }
}

function runCapture(command, args, options = {}) {
  const {
    maxCaptureBytes = 2 * 1024 * 1024,
    mutationLockFd = helperMutationLock?.fd,
    ...spawnOptions
  } = options;
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      ...spawnOptions,
      stdio: [
        "ignore",
        "pipe",
        "pipe",
        ...(mutationLockFd === undefined ? [] : [mutationLockFd]),
      ],
    });
    let stdout = "";
    let stderr = "";
    let bytes = 0;
    let captureError = null;
    const capture = (target, chunk) => {
      if (captureError) return target;
      bytes += chunk.length;
      if (bytes > maxCaptureBytes) {
        captureError = new Error(`${command} output exceeds the capture limit`);
        child.kill("SIGKILL");
        return target;
      }
      return target + String(chunk);
    };
    child.stdout.on("data", (chunk) => {
      stdout = capture(stdout, chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr = capture(stderr, chunk);
    });
    child.once("error", reject);
    child.once("close", (code) => {
      if (captureError) return reject(captureError);
      if (code === 0) return resolvePromise(stdout);
      return reject(
        new Error(`${command} exited ${code}: ${redact(stderr.trim())}`),
      );
    });
  });
}

async function runLogged(command, args, options = {}) {
  const {
    mutationLockFd = helperMutationLock?.fd,
    executableFd,
    quiet = false,
    ...spawnOptions
  } = options;
  if (!quiet) await writeOutput(`$ ${command} ${args.join(" ")}\n`);
  const stdio = [
    "ignore",
    "pipe",
    "pipe",
    ...(mutationLockFd === undefined ? [] : [mutationLockFd]),
  ];
  const executable =
    executableFd === undefined ? command : `/proc/self/fd/${stdio.length}`;
  if (executableFd !== undefined) stdio.push(executableFd);
  const child = spawn(executable, args, { ...spawnOptions, stdio });
  const consume = async (stream) => {
    for await (const chunk of stream)
      if (!quiet) await writeOutput(String(chunk));
  };
  const closed = new Promise((resolvePromise, reject) => {
    child.once("error", reject);
    child.once("close", resolvePromise);
  });
  try {
    const [code] = await Promise.all([
      closed,
      consume(child.stdout),
      consume(child.stderr),
    ]);
    if (code !== 0) throw new Error(`${command} exited with code ${code}`);
  } catch (error) {
    child.kill("SIGKILL");
    throw error;
  }
}

async function readRequest() {
  let size = 0;
  const chunks = [];
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 32 * 1024) throw new Error("Update helper request is too large");
    chunks.push(chunk);
  }
  if (chunks.length === 0) throw new Error("Update helper request is empty");
  const request = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!request || typeof request !== "object" || Array.isArray(request))
    throw new Error("Update helper request must be an object");
  return request;
}

async function githubJson(url) {
  return readGitHubJson(url, "latex-renderer-update-helper");
}

async function resolveTagCommit(tag) {
  let object = (
    await githubJson(
      `https://api.github.com/repos/${repository}/git/ref/tags/${encodeURIComponent(tag)}`,
    )
  )?.object;
  for (let depth = 0; object?.type === "tag" && depth < 4; depth += 1) {
    if (!/^[a-f0-9]{40}$/.test(object.sha ?? ""))
      throw new Error("GitHub annotated tag object is invalid");
    object = (
      await githubJson(
        `https://api.github.com/repos/${repository}/git/tags/${object.sha}`,
      )
    )?.object;
  }
  if (object?.type !== "commit" || !/^[a-f0-9]{40}$/.test(object.sha ?? ""))
    throw new Error("Immutable release tag does not resolve to a commit");
  return object.sha;
}

async function fetchRelease(requestedVersion) {
  const version = validReleaseVersion(requestedVersion);
  const tag = `v${version}`;
  const release = await githubJson(
    `https://api.github.com/repos/${repository}/releases/tags/${tag}`,
  );
  if (release?.draft !== false)
    throw new Error("Draft releases cannot be installed");
  const candidate = isReleaseCandidate(version);
  if (release?.prerelease !== candidate)
    throw new Error(
      candidate
        ? "Release candidate tag must be published as a prerelease"
        : "Stable release tag must not be published as a prerelease",
    );
  if (release?.tag_name !== tag || release?.immutable !== true)
    throw new Error("Release is not an immutable published release");
  const name = serverArchive(version);
  const expectedUrl = `https://github.com/${repository}/releases/download/${tag}/${name}`;
  const asset = serverAsset(release.assets, name);
  if (
    !asset ||
    asset.browser_download_url !== expectedUrl ||
    !/^sha256:[a-f0-9]{64}$/.test(asset.digest ?? "") ||
    !Number.isSafeInteger(asset.size) ||
    asset.size < 1 ||
    asset.size > maxBundleBytes
  ) {
    throw new Error("Immutable release asset is missing or invalid");
  }
  return {
    version,
    tag,
    name,
    url: expectedUrl,
    digest: asset.digest,
    size: asset.size,
    commit: await resolveTagCommit(tag),
  };
}

async function hashFile(path, expectedSize) {
  const info = await lstat(path);
  if (!info.isFile() || info.size !== expectedSize)
    throw new Error("Staged release bundle has an unexpected file size/type");
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of createReadStream(path)) {
    bytes += chunk.length;
    if (bytes > maxBundleBytes)
      throw new Error("Release bundle exceeds the size limit");
    hash.update(chunk);
  }
  return `sha256:${hash.digest("hex")}`;
}

async function fileDigest(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

async function downloadReleaseBundle(release, destination) {
  const response = await globalThis.fetch(release.url, {
    headers: { "User-Agent": "latex-renderer-update-bootstrap" },
    redirect: "follow",
    signal: globalThis.AbortSignal.timeout(120_000),
  });
  if (!response.ok || !response.body)
    throw new Error(`GitHub release download failed: HTTP ${response.status}`);
  const handle = await open(destination, "wx", 0o600);
  let bytes = 0;
  try {
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > release.size || bytes > maxBundleBytes)
        throw new Error("Release bundle exceeds its immutable asset size");
      let offset = 0;
      while (offset < chunk.length) {
        const { bytesWritten } = await handle.write(
          chunk,
          offset,
          chunk.length - offset,
        );
        if (bytesWritten < 1)
          throw new Error("Release bundle download stopped making progress");
        offset += bytesWritten;
      }
    }
  } finally {
    await handle.close();
  }
  if (bytes !== release.size)
    throw new Error("Downloaded release bundle size does not match GitHub");
  if ((await hashFile(destination, release.size)) !== release.digest)
    throw new Error("Downloaded release bundle digest does not match GitHub");
}

async function publicAttestationBundle(release, rootStage) {
  const response = await githubJson(
    `https://api.github.com/repos/${repository}/attestations/${encodeURIComponent(release.digest)}`,
  );
  const bundles = Array.isArray(response?.attestations)
    ? response.attestations.map((entry) => entry?.bundle).filter(Boolean)
    : [];
  if (bundles.length < 1 || bundles.length > 30)
    throw new Error(
      "GitHub returned an invalid number of release attestations",
    );
  for (const bundle of bundles) {
    if (typeof bundle !== "object" || bundle === null || Array.isArray(bundle))
      throw new Error("GitHub returned an invalid release attestation bundle");
  }
  const path = join(rootStage, "release-attestations.jsonl");
  const contents = `${bundles.map((bundle) => JSON.stringify(bundle)).join("\n")}\n`;
  if (Buffer.byteLength(contents) > 8 * 1024 * 1024)
    throw new Error("GitHub release attestations exceed the size limit");
  await writeFile(path, contents, {
    encoding: "utf8",
    mode: 0o600,
    flag: "wx",
  });
  return path;
}

async function assertNoSymlinks(root) {
  const symlinks = (
    await runCapture("/usr/bin/find", [root, "-xdev", "-type", "l", "-print", "-quit"])
  ).trim();
  if (symlinks)
    throw new Error(
      `Privileged release tree contains a symbolic link: ${symlinks}`,
    );
}

export async function verifyExtractedRelease(release, source) {
  await assertNoSymlinks(source);
  const manifest = JSON.parse(
    await readFile(join(source, ".latex-renderer-release.json"), "utf8"),
  );
  const packageJson = JSON.parse(
    await readFile(join(source, "package.json"), "utf8"),
  );
  const fingerprint = await validatedReleaseRendererFingerprint(
    join(source, "renderer"),
    manifest,
  );
  if (
    manifest?.version !== release.version ||
    manifest?.tag !== release.tag ||
    manifest?.commit !== release.commit ||
    manifest?.repository !== repository ||
    manifest?.schemaVersion !== 1 ||
    typeof manifest?.rollbackCompatible !== "boolean" ||
    manifest?.requiredNodeMajor !== 24 ||
    !(manifest.supportedNodeMajors === undefined
      ? Number(process.versions.node.split(".")[0]) === 24
      : JSON.stringify(manifest.supportedNodeMajors) === "[24,26]" &&
        manifest.supportedNodeMajors.includes(
          Number(process.versions.node.split(".")[0]),
        )) ||
    !/^pnpm@\d+\.\d+\.\d+$/.test(manifest?.packageManager ?? "") ||
    manifest?.packageManager !== packageJson?.packageManager ||
    manifest?.rendererRuntimeFingerprint !== fingerprint ||
    packageJson?.version !== release.version
  ) {
    throw new Error("Privileged release metadata does not match GitHub");
  }
  assertValidatedCandidateTag(manifest.validatedCandidateTag, release.version);
  releaseBuildPolicy(manifest);
  return manifest;
}

function directChild(root, name) {
  const candidate = join(root, name);
  if (resolve(candidate) !== `${root}/${name}`)
    throw new Error("Path escaped fixed root");
  return candidate;
}

async function verifyAndExtractTrustedBundle(
  release,
  trustedBundle,
  rootStage,
) {
  await writeOutput(
    "Verifying the Sigstore release attestation in the root helper.\n",
  );
  const githubEnvironment = await githubCliEnvironment(rootStage);
  const attestationBundle = await publicAttestationBundle(release, rootStage);
  const githubCli = await resolveGitHubCli(githubEnvironment);
  try {
    await runLogged(
      githubCli.path,
      releaseAttestationArgs({
        artifact: trustedBundle,
        bundle: attestationBundle,
        tag: release.tag,
        commit: release.commit,
      }),
      {
        env: githubEnvironment,
        cwd: githubEnvironment.HOME,
        executableFd: githubCli.fd,
      },
    );
  } finally {
    await githubCli.close();
  }
  const topLevel = serverDirectory(release.version);
  await validateReleaseArchive({
    bundle: trustedBundle,
    topLevel,
    maxEntries: maxArchiveEntries,
    maxExpandedBytes,
    maxExpandedFileBytes,
  });
  const verified = join(rootStage, "verified");
  await mkdir(verified, { mode: 0o700 });
  const extraction = await prepareReleaseExtraction(trustedBundle, verified);
  await runLogged(extraction.command, extraction.args);
  const source = join(verified, topLevel);
  const manifest = await verifyExtractedRelease(release, source);
  return { release, source, manifest, artifact: trustedBundle };
}

async function prepareTrustedSource(request, rootStage) {
  const release = await fetchRelease(request.version);
  const stageName = validStageName(request.stage, release.version);
  const controllerStage = directChild(controllerStagingRoot, stageName);
  const bundle = directChild(controllerStage, release.name);
  const bundleDigest = await hashFile(bundle, release.size);
  if (bundleDigest !== release.digest)
    throw new Error("Staged release bundle digest does not match GitHub");
  const trustedBundle = join(rootStage, release.name);
  await copyRootReleaseBundle(bundle, trustedBundle);
  if ((await hashFile(trustedBundle, release.size)) !== release.digest)
    throw new Error("Root-owned release bundle digest does not match GitHub");
  return verifyAndExtractTrustedBundle(release, trustedBundle, rootStage);
}

async function assertDeploymentIdentity({ deployUser, uid, gid }) {
  const message =
    "Set UPDATE_DEPLOY_USER in /etc/latex-renderer/update-manager.env to an existing non-root account separate from the Update Manager and with the deployment credentials";
  if (![uid, gid].every((id) => /^[1-9]\d*$/.test(id)))
    throw new Error(message);
  // The controller account is created locally by the host installer.
  const passwd = await readFile("/etc/passwd", "utf8");
  const controllerUid = /^latex-renderer-update:[^:]*:(\d+):/m.exec(
    passwd,
  )?.[1];
  if (
    deployUser === "latex-renderer-update" ||
    Number(uid) === Number(controllerUid)
  )
    throw new Error(message);
}

async function deploymentIdentity({ required = false } = {}) {
  let deployUser = process.env.UPDATE_DEPLOY_USER;
  if (!deployUser) {
    try {
      const environment = await readFile(
        "/etc/latex-renderer/update-manager.env",
        "utf8",
      );
      deployUser = parseEnv(environment).UPDATE_DEPLOY_USER;
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }
  // On a fresh host prepare-host has not written update-manager.env yet.
  // Match its sudo caller fallback instead of silently changing runner -> ubuntu.
  if (!required) deployUser ??= process.env.SUDO_USER ?? "ubuntu";
  const message =
    "Set UPDATE_DEPLOY_USER in /etc/latex-renderer/update-manager.env to an existing non-root account separate from the Update Manager and with the deployment credentials";
  if (
    !deployUser ||
    deployUser === "root" ||
    !/^[a-z_][a-z0-9_-]{0,31}$/.test(deployUser)
  )
    throw new Error(message);
  const [uid, gid] = await Promise.all(
    ["-u", "-g"].map(async (flag) =>
      (await runCapture("/usr/bin/id", [flag, deployUser])).trim(),
    ),
  ).catch((cause) => {
    throw new Error(message, { cause });
  });
  const identity = { deployUser, uid, gid };
  await assertDeploymentIdentity(identity);
  return identity;
}

export async function buildBootstrapRelease(
  rootStage,
  source,
  packageManager,
  identity,
  mutationLockFd,
  { artifact, quiet = false, requiresMcpbSigner = false, managed = false } = {},
) {
  await assertDeploymentIdentity(identity);
  const signer = await configuredMcpbSigner(requiresMcpbSigner, { managed });
  const manifestPath = ".latex-renderer-release.json";
  const manifest = JSON.parse(
    await readFile(join(source, manifestPath), "utf8"),
  );
  const version = validReleaseVersion(manifest.version);
  if (manifest.packageManager !== packageManager || !artifact)
    throw new Error(
      "Release build requires the verified archive and package manager",
    );
  const runBuild = (command, args) =>
    runLogged(command, args, { quiet, mutationLockFd });
  const input = join(rootStage, "build-input");
  const archive = join(input, "source.tar.gz");
  await mkdir(input, { mode: 0o755 });
  await copyFile(artifact, archive);
  await chmod(archive, 0o644);
  const archiveSha256 = await buildFileDigest(archive);
  for (const file of [
    "release-build-worker.mjs",
    "release-build-digest.mjs",
    "release-build-policy.mjs",
    "release-version.mjs",
    "update-build-environment.mjs",
  ]) {
    await copyFile(join(helperRoot, "deploy/scripts", file), join(input, file));
    await chmod(join(input, file), 0o644);
  }
  await chmod(input, 0o755);
  await chmod(rootStage, 0o711);

  const credentials = await writeBuildCredentials(input, managed);
  const unit = `lr-build-${randomUUID().replaceAll("-", "").slice(0, 22)}`;
  const privateState = join("/var/lib/private", unit);
  // Initial setup and managed updates share this lock until output import.
  const lock = await acquireInheritedMutationLockForPath(
    join(privilegedStagingRoot, "release-build.lock"),
  );
  const run = (...args) =>
    runCapture("/usr/bin/systemctl", args, { mutationLockFd: lock.fd });
  try {
    await collectBuildWorkspaces({ run });
    await runLogged(
      "/usr/bin/python3",
      [
        "-I", "-B", "-S", "/usr/local/libexec/privileged-runtime.py",
        "isolated-build", unit, input, version, archiveSha256, ...credentials,
      ],
      { quiet, mutationLockFd: lock.fd },
    );
    const assembly = join(rootStage, "assembly");
    const output = join(privateState, "build");
    if (
      !(await lstat(output)).isDirectory() ||
      (await realpath(output)) !== output
    )
      throw new Error("Invalid isolated build output directory");
    await mkdir(assembly, { mode: 0o700 });
    await assembleBuildArtifacts({
      verifiedSource: source,
      buildSource: output,
      assembly,
      runCommand: runBuild,
    });
    await sealControlTree(assembly, 0, runBuild);
    const buildOutputTreeSha256 = await buildTreeDigest(assembly);
    if (signer) await signReleaseMcpb(rootStage, assembly, version, signer);
    await recordTrustedBuild(assembly, {
      archiveSha256,
      buildOutputTreeSha256,
      signerSha256: signer?.fingerprint ?? null,
    });
    return assembly;
  } finally {
    try {
      await collectBuildWorkspaces({ run, units: [unit] });
    } finally {
      await lock.release();
    }
  }
}

async function sealControlTree(root, groupId, runCommand = runLogged) {
  const group = String(groupId);
  if (!/^(?:0|[1-9]\d*)$/.test(group))
    throw new Error("Control tree group identity is invalid");
  await runCommand("/usr/bin/chown", ["-hR", `0:${group}`, root]);
  await runCommand("/usr/bin/chmod", ["-R", "u=rwX,g=rX,o=", root]);
  await assertSealedControlTree(root);
}

async function prepareDeploymentTrees(rootStage, assembly) {
  const identity = await deploymentIdentity();
  // The deploy script is executed from the sealed, root-owned assembly.  It
  // also performs Cloudflare/client checks as the configured deployment user;
  // give that user a separate writable snapshot rather than exposing the
  // controller-owned build tree or making the control tree writable.
  const deploymentBuild = join(rootStage, "deployment-build");
  await mkdir(deploymentBuild, { mode: 0o700 });
  await runLogged("/usr/bin/rsync", ["-a", `${assembly}/`, `${deploymentBuild}/`]);
  await runLogged("/usr/bin/chown", [
    "-hR",
    `${identity.uid}:${identity.gid}`,
    deploymentBuild,
  ]);
  await chmod(deploymentBuild, 0o700);

  await sealControlTree(assembly, identity.gid);
  await runLogged("/usr/bin/chown", [`0:${identity.gid}`, rootStage]);
  await chmod(rootStage, 0o710);
  return { ...identity, deploymentBuild };
}

async function restartBackup() {
  const restart = () => runLogged("/usr/bin/systemctl", ["restart", "latex-renderer-backup.service"]);
  // Either runtime can be idle. Only the application account creates WAL files.
  // Keep the mutation lock with the helper and systemctl, and tie the
  // reader lifetime to stdin.
  const reader = spawn("/usr/bin/python3", backupReaderArgs, {
    ...applicationDatabaseIdentity(),
    env: {},
    stdio: ["pipe", "pipe", "ignore"],
  });
  const closed = new Promise((resolve) => reader.once("close", resolve));
  try {
    await new Promise((resolve, reject) => {
      const failed = () => reject(new Error("SQLite backup reader did not become ready"));
      const timer = setTimeout(failed, 30_000);
      reader.once("error", reject);
      reader.once("close", () => {
        clearTimeout(timer);
        failed();
      });
      reader.stdout.once("data", (chunk) => {
        clearTimeout(timer);
        if (chunk.toString() === "1") resolve();
        else failed();
      });
    });
    await restart();
  } finally {
    reader.kill("SIGKILL");
    await closed;
  }
}

async function deployFromAssembly(
  assembly,
  deployment,
  releaseId,
  { ownsParentMutationLock = true, applicationRollback = false, onDeploymentStart, initialMutation } = {},
) {
  // Legacy entry points cannot inherit activation sockets or notify-only units.
  // This runs under the same full-data quiescence as the deployment itself.
  const prepareLegacy = () => {
    prepareHttpActivation(assembly, { preserveUpdater: applicationRollback });
  };
  const environment = {
    ...process.env,
    SUDO_USER: deployment.deployUser,
    LATEX_RENDERER_BUILD_ROOT: deployment.deploymentBuild,
    LATEX_RENDERER_DEPLOY_TOOLS_ROOT: helperRoot,
  };
  delete environment.LATEX_RENDERER_PARENT_MUTATION_LOCK;
  delete environment.LATEX_RENDERER_LEGACY_BOOTSTRAP;
  delete environment.LATEX_RENDERER_APPLICATION_ROLLBACK;
  if (applicationRollback)
    environment.LATEX_RENDERER_APPLICATION_ROLLBACK = "1";
  if (ownsParentMutationLock)
    environment.LATEX_RENDERER_PARENT_MUTATION_LOCK = "application-update";
  else {
    // The bootstrap runs outside either Manager and must let the deployment
    // acquire/quiesce the Image Manager normally.
    delete environment.UPDATE_MANAGER_STATE_ROOT;
    delete environment.UPDATE_MANAGER_SOCKET;
    delete environment.LATEX_RENDERER_DEPLOY_TOOLS_ROOT;
  }
  const held = ownsParentMutationLock ? helperMutationLock : initialMutation;
  await assertInstallationSettled(undefined, { primaryFd: held.fd });
  await withInheritedMutationLock(helperMutationLock, () =>
    withHostRecovery(
      async () => {
        // Recovery checks can refuse before any application file changes.
        onDeploymentStart?.();
        prepareLegacy();
        // Keep first-install preparation locked through the last service
        // change, then let the direct driver acquire its own descriptions.
        await initialMutation?.release();
        return runLogged(
          "/bin/sh",
          [
            join(assembly, "deploy/scripts/deploy-production-release.sh"),
            releaseId,
          ],
          { env: environment },
        );
      },
      { requireNormalMaintenance: true },
    ),
  );
}

async function createRootStage(prefix) {
  const path = await mkdtemp(join(privilegedStagingRoot, prefix));
  try {
    const marker = await open(join(path, ".helper-stage-v2"), "wx", 0o600);
    try {
      await marker.writeFile('{"format":2}\n');
      await marker.sync();
    } finally {
      await marker.close();
    }
    for (const directory of [path, privilegedStagingRoot]) {
      const file = await open(directory, "r");
      try {
        await file.sync();
      } finally {
        await file.close();
      }
    }
    return path;
  } catch (error) {
    await rm(path, { recursive: true, force: true });
    throw error;
  }
}

class ApplyPreparationError extends Error {
  constructor(cause, action = "update") {
    super(
      `Application ${action} preparation failed: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
  }
}

// An interrupted deployment or a failed service restoration needs a review
// even when this request did not reach its own deployment.
const preparationFailed = (error, deploymentStarted) =>
  !deploymentStarted && !String(error).includes("RECOVERY_REVIEW_REQUIRED");

async function prepareApplicationUpdate(request, rootStage) {
  const installed = await installedRelease();
  if (compareVersions(request.version, installed.version) < 0)
    throw new Error(
      "Installing an older release requires a schema-compatible rollback or recovery from a verified pre-upgrade database and storage point",
    );
  const updater = JSON.parse(
    await readFile(join(helperRoot, "package.json"), "utf8"),
  );
  if (
    compareVersions(request.version, validReleaseVersion(updater.version)) < 0
  )
    throw new Error(
      "Application update cannot replace the installed Updater with an older version",
    );
  await requireTargetUpdater(installed.version, request.version);
  const prepared = await prepareTrustedSource(request, rootStage);
  await requireTargetUpdater(installed.version, request.version, prepared.source);
  assertApplicationUpdatePath(prepared.manifest, installed.version);
  recordStep("build");
  const assembly = await buildBootstrapRelease(
    rootStage,
    prepared.source,
    prepared.manifest.packageManager,
    await deploymentIdentity({ required: true }),
    undefined,
    {
      artifact: prepared.artifact,
      requiresMcpbSigner: request.requiresMcpbSigner === true,
      managed: true,
    },
  );
  return { ...prepared, assembly };
}

async function removeRootStage(path, lock = helperMutationLock) {
  try {
    await assertInstallationSettled(undefined, { primaryFd: lock.fd });
  } catch {
    // Keep the marked stage for a later locked GC. A cleanup refusal must
    // neither mask a deployment error nor trigger a new rollback.
    return;
  }
  await rm(path, { recursive: true, force: true });
}

async function apply(request) {
  let deploymentStarted = false;
  try {
    if (typeof request.version !== "string")
      throw new Error("Apply version is required");
    const update = {
      version: validReleaseVersion(request.version.replace(/^v/, "")),
      stage: request.stage,
      requiresMcpbSigner: request.requiresMcpbSigner,
    };
    const rootStage = await createRootStage("privileged-");
    try {
      const { assembly, release, manifest } = await prepareApplicationUpdate(
        update,
        rootStage,
      );
      const releaseId = await deploySealedAssembly(
        assembly,
        rootStage,
        release,
        manifest,
        false,
        () => {
          deploymentStarted = true;
        },
      );
      await writeOutput(`${JSON.stringify({ ok: true, releaseId })}\n`);
    } catch (error) {
      // Report this failure even if the staging tree cannot be removed.
      await removeRootStage(rootStage).catch(() => {});
      throw error;
    }
    await removeRootStage(rootStage);
  } catch (error) {
    if (preparationFailed(error, deploymentStarted))
      throw new ApplyPreparationError(error);
    throw error;
  }
}

async function initializePublishedHostImagePolicy(gid) {
  const slot = {
    path: "/etc/latex-renderer/renderer.env",
    gid,
    mode: 0o640,
    maximum: 256 * 1024,
  };
  const store = new ServerInstallStore("/etc/latex-renderer", {});
  const contents = await store.read(slot);
  if (contents === null) throw new Error("Missing renderer environment file");
  const environment = parseEnv(contents);
  const missing = Object.entries(initialImageUpdateEnvironment(freshImageUpdatePolicy))
    .filter(([key]) => !Object.hasOwn(environment, key));
  if (!missing.length) return;
  const separator = contents.endsWith("\n") || contents === "" ? "" : "\n";
  await store.write(
    slot,
    contents + separator + missing.map(([key, value]) => `${key}=${value}\n`).join(""),
  );
}

// An imported first installation may precede the first direct deployment.
// Never provision over a live or legacy owner.
async function acquireInitialMutationLock() {
  const { compat, protectedLock } = await readDirectMutationLayout(
    HOST_MUTATION_DIRECTORY, HOST_SOCKET_DIRECTORY, 0,
  );
  if (!compat && !protectedLock) {
    await assertInstallationSettled();
    await prepareRuntimeMutationLockForPath(HOST_MUTATION_DIRECTORY, {
      rootUid: 0, gid: applicationRuntimeGroup(),
    });
  }
  return acquireInheritedMutationLock();
}

// Shared after verification only. CI imports this from the signed candidate;
// stdin dispatch below has no candidate/path/skip-verification verb.
export async function deploySealedAssembly(
  assembly,
  rootStage,
  release,
  manifest,
  initialInstall = false,
  onDeploymentStart,
) {
  await assertSealedControlTree(assembly);
  const releaseId = `v${release.version}-${manifest.commit.slice(0, 12)}`;
  await assertTrustedBuild(assembly, releaseId);
  // install-host seals this parent root:root 0711. Initial installations need
  // their own serialization until the driver has created the DB. The normal
  // mutation lock must remain available to first-start Image Manager work.
  let initialLock, initialMutation;
  const importedLock =
    !initialInstall && !helperMutationLock
      ? await acquireInheritedMutationLock()
      : null;
  if (importedLock) helperMutationLock = importedLock;
  try {
    if (initialInstall) {
      initialMutation = await acquireInitialMutationLock();
      await assertInstallationSettled(undefined, { primaryFd: initialMutation.fd });
      initialLock = await acquireMutationLockForPath(
        join(privilegedStagingRoot, "initial-install.lock"),
      );
    } else await assertInstallationSettled(undefined, { primaryFd: helperMutationLock.fd });
    recordStep("backup");
    const deployment = await prepareDeploymentTrees(rootStage, assembly);
    if (initialInstall) {
      const identity = applicationDatabaseIdentity();
      await prepareInitialDeploymentDatabase(
        "/var/lib/latex-renderer/renderer.sqlite3",
        identity,
        assembly,
      );
      await initializePublishedHostImagePolicy(identity.gid);
    } else await restartBackup();
    // The installed backup or the recovery checks can fail before the
    // application changes. Allow a fresh apply without asking the controller
    // to roll back the running release.
    await deployFromAssembly(assembly, deployment, releaseId, {
      ownsParentMutationLock: !initialInstall,
      initialMutation,
      onDeploymentStart,
    });
    return releaseId;
  } finally {
    await initialMutation?.release();
    await initialLock?.release();
    if (importedLock) {
      helperMutationLock = null;
      await importedLock.release();
    }
  }
}

async function installedRelease() {
  const current = await readlink(currentLink);
  const absolute = resolve(dirname(currentLink), current);
  if (dirname(absolute) !== releaseRoot)
    throw new Error("Current release link escaped release root");
  const packageJson = JSON.parse(
    await readFile(join(absolute, "package.json"), "utf8"),
  );
  return {
    path: absolute,
    releaseId: absolute.slice(releaseRoot.length + 1),
    version: packageJson.version,
  };
}

async function acquireRootControllerMutationLock() {
  // An older root controller may still need to create its first lock.
  await assertInstallationSettled();
  const lock = await lockRootController();
  try {
    await assertInstallationSettled(undefined, { primaryFd: lock.fd });
    return lock;
  } catch (error) {
    await lock.release();
    throw error;
  }
}

async function bootstrapPrivilegeSeparatedUpdater(request) {
  if (process.env.LATEX_RENDERER_LEGACY_BOOTSTRAP !== "1")
    throw new Error(
      "Legacy transition requires the explicit root bootstrap launcher",
    );
  const requestedVersion = validReleaseVersion(request.version);
  const localPackage = JSON.parse(
    await readFile(join(helperRoot, "package.json"), "utf8"),
  );
  if (localPackage?.version !== requestedVersion)
    throw new Error(
      "Bootstrap helper must be run from the exact requested release source",
    );
  const unitUser = (
    await runCapture("/usr/bin/systemctl", [
      "show",
      "latex-renderer-update-manager.service",
      "--property=User",
      "--value",
    ])
  ).trim();
  if (unitUser !== "root")
    throw new Error(
      "Legacy transition is allowed only while the installed Update Manager still runs as root",
    );
  const before = await installedRelease();
  if (compareVersions(requestedVersion, before.version) <= 0)
    throw new Error(
      "Bootstrap target must be newer than the installed release",
    );

  let managerStopped = false;
  let deploymentSucceeded = false;
  let mutationLock, serial, rootStage;
  try {
    mutationLock = await acquireRootControllerMutationLock();
    serial = await acquireInheritedMutationLockForPath("/opt/latex-renderer/update-staging/update-helper.lock");
    rootStage = await createRootStage("bootstrap-");
    const release = await fetchRelease(requestedVersion);
    const trustedBundle = join(rootStage, release.name);
    await downloadReleaseBundle(release, trustedBundle);
    const prepared = await verifyAndExtractTrustedBundle(
      release,
      trustedBundle,
      rootStage,
    );
    for (const relativePath of bootstrapControlFiles) {
      if (
        (await fileDigest(join(helperRoot, relativePath))) !==
        (await fileDigest(join(prepared.source, relativePath)))
      ) {
        throw new Error(
          "Bootstrap control files do not match the attested immutable release",
        );
      }
    }
    if (
      compareVersions(
        before.version,
        prepared.manifest.minimumApplicationVersion ??
          prepared.manifest.minimumSourceVersion,
      ) < 0
    )
      throw new Error(
        `v${requestedVersion} requires at least v${prepared.manifest.minimumApplicationVersion ?? prepared.manifest.minimumSourceVersion}`,
      );
    const identity = await deploymentIdentity();
    const assembly = await buildBootstrapRelease(
      rootStage,
      prepared.source,
      prepared.manifest.packageManager,
      identity,
      undefined,
      { artifact: prepared.artifact },
    );
    const deployment = await prepareDeploymentTrees(rootStage, assembly);
    const releaseId = `v${release.version}-${prepared.manifest.commit.slice(0, 12)}`;

    createUpdaterAccount();
    await installHostMutationPolicy(prepared.source, { fd: mutationLock.fd });
    helperMutationLock = mutationLock;
    const current = await installedRelease();
    if (current.releaseId !== before.releaseId)
      throw new Error(
        "Installed release changed while bootstrap was preparing",
      );
    await runLogged("/usr/bin/systemctl", [
      "stop",
      "latex-renderer-update-manager.service",
    ]);
    managerStopped = true;
    await restartBackup();
    await deployFromAssembly(assembly, deployment, releaseId, {
      ownsParentMutationLock: true,
    });
    const after = await installedRelease();
    if (after.version !== release.version || after.releaseId !== releaseId)
      throw new Error(
        "Bootstrap deployment completed without activating the requested release",
      );
    const activeUnitUser = (
      await runCapture("/usr/bin/systemctl", [
        "show",
        "latex-renderer-update-manager.service",
        "--property=User",
        "--value",
      ])
    ).trim();
    if (activeUnitUser !== "latex-renderer-update")
      throw new Error("Privilege-separated Update Manager was not activated");
    deploymentSucceeded = true;
    await writeOutput(`${JSON.stringify({ ok: true, releaseId })}\n`);
  } finally {
    if (managerStopped && !deploymentSucceeded) {
      try {
        await runLogged("/usr/bin/systemctl", [
          "start",
          "latex-renderer-update-manager.service",
        ]);
      } catch (error) {
        await writeOutput(
          `Failed to restore Update Manager after bootstrap failure: ${error instanceof Error ? error.message : String(error)}\n`,
        );
      }
    }
    try {
      if (rootStage) await removeRootStage(rootStage, mutationLock);
    } finally {
      helperMutationLock = null;
      try {
        await serial?.release();
      } finally {
        await mutationLock?.release();
      }
    }
  }
}

async function rollback(request) {
  let deploymentStarted = false;
  try {
    await rollbackPublishedRelease(request, () => {
      deploymentStarted = true;
    });
  } catch (error) {
    if (preparationFailed(error, deploymentStarted))
      throw new ApplyPreparationError(error, "rollback");
    throw error;
  }
}

async function rollbackPublishedRelease(request, onDeploymentStart) {
  const current = await installedRelease();
  const activeManifest = JSON.parse(
    await readFile(join(current.path, ".latex-renderer-release.json"), "utf8"),
  );
  if (activeManifest.rollbackCompatible !== true)
    throw new Error("Application schema does not permit rollback. Recover from the verified pre-upgrade database and storage point (docs/update-recovery.md).");
  const releaseId = validReleaseId(request.releaseId);
  const target = directChild(releaseRoot, releaseId);
  await assertSealedControlTree(target);
  await assertRollbackPublication(target, releaseId);
  const proof = await assertTrustedBuild(target, releaseId);
  await verifyPublishedRelease(target, releaseId);
  await requireRollbackVerifier(target, privilegedStagingRoot);
  const rootStage = await createRootStage("privileged-rollback-");
  try {
    const verified = join(rootStage, "verified");
    await mkdir(verified, { mode: 0o700 });
    await runLogged("/usr/bin/rsync", [
      "-a",
      "--exclude=.git",
      `${target}/`,
      `${verified}/`,
    ]);
    await assertContainedSymlinks(verified, verified);
    const trustedDriver = join(
      verified,
      "deploy/scripts/deploy-production-release.sh",
    );
    await rm(trustedDriver, { force: true });
    await copyFile(deploymentDriver, trustedDriver);
    await sealControlTree(verified, 0);
    const assembly = join(rootStage, "assembly");
    await mkdir(assembly, { mode: 0o700 });
    await assembleBuildArtifacts({
      verifiedSource: verified,
      buildSource: target,
      assembly,
      runCommand: (command, args) => runLogged(command, args),
    });
    await recordTrustedBuild(assembly, proof, { replace: true });
    await sealControlTree(assembly, 0);
    recordStep("backup");
    const deployment = await prepareDeploymentTrees(rootStage, assembly);
    await restartBackup();
    await deployFromAssembly(assembly, deployment, releaseId, {
      applicationRollback: true,
      onDeploymentStart,
    });
    const after = await installedRelease();
    if (after.releaseId !== releaseId)
      throw new Error("Rollback did not activate the requested release");
    await writeOutput(
      `${JSON.stringify({ ok: true, previousReleaseId: current.releaseId })}\n`,
    );
  } catch (error) {
    await removeRootStage(rootStage).catch(() => {});
    throw error;
  }
  await removeRootStage(rootStage);
}

async function scheduleManagerRestart() {
  await runLogged("/usr/bin/systemd-run", [
    "--quiet",
    "--collect",
    "--on-active=3s",
    `--unit=latex-renderer-update-manager-restart-${Date.now()}`,
    "/usr/bin/systemctl",
    "restart",
    "latex-renderer-update-manager.service",
  ]);
  await writeOutput('{"ok":true}\n');
}

if (
  isMainModule(import.meta.url) &&
  process.argv.length === 3 &&
  process.argv[2] === "--check-deployment-account"
) {
  await deploymentIdentity({ required: true });
} else if (isMainModule(import.meta.url)) {
  const request = await readRequest();
  if (["apply", "rollback"].includes(request.verb))
    throw new Error(
      "Legacy unlocked helper request refused; restart the matching controller before retrying",
    );
  try {
    if (["apply-locked", "rollback-locked"].includes(request.verb)) {
      try {
        if (request.lockProtocol !== 2)
          throw new Error(
            "Update helper requires lock protocol 2; restart the matching controller before retrying",
          );
        helperMutationLock = await acquireInheritedMutationLock();
        // Includes automatic rollback after a failed deployment. Recheck
        // inside this lock, even when the controller already checked current.
        await assertInstallationSettled(undefined, { primaryFd: helperMutationLock.fd });
        recordStep = createHelperProgress(request.operationId, helperProgressPath, {
          appendFileSync, rmSync, writeFileSync,
        });
        if (await hasPendingUpdaterActivation())
          throw new Error("Finish Updater activation first");
        if (
          (await installedRelease()).releaseId !==
          validReleaseId(request.expectedReleaseId)
        )
          throw new Error(
            "Installed release changed before helper acquired the mutation lock; retry from current state",
          );
      } catch (error) {
        // The host is unchanged while a locked request is still being
        // checked. Report a refusal as a preparation failure, so the
        // controller leaves the running release in place.
        throw new ApplyPreparationError(
          error,
          request.verb === "rollback-locked" ? "rollback" : "update",
        );
      }
    }
    switch (request.verb) {
      case "bootstrap":
        if (typeof request.version !== "string")
          throw new Error("Bootstrap version is required");
        await bootstrapPrivilegeSeparatedUpdater({
          version: validReleaseVersion(request.version.replace(/^v/, "")),
        });
        break;
      case "apply-locked":
        await apply(request);
        break;
      case "rollback-locked":
        await rollback(request);
        break;
      case "prepare-host-mutation": {
        const slots = new UpdaterSlots("/opt/latex-renderer/updater", 0);
        await preparePendingHostMutation(slots, helperRoot);
        break;
      }
      case "check-policy-recovery":
        try {
          await lstat("/var/lib/latex-renderer-update-recovery/operation.json");
          throw new Error("Complete application recovery first");
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
        }
        break;
      case "schedule-manager-restart":
        await scheduleManagerRestart();
        break;
      default:
        throw new Error("Update helper verb is not allowed");
    }
  } catch (error) {
    if (!(error instanceof ApplyPreparationError)) throw error;
    process.stderr.write(`${redact(error.message)}\n`);
    process.exitCode = applyPreparationExitCode;
  } finally {
    await helperMutationLock?.release();
  }
}
