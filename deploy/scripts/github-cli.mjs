import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readlink,
  rm,
} from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { compareReleaseVersions } from "./release-version.mjs";

const localGitHubCli = "/usr/local/bin/gh";
const systemGitHubCli = "/usr/bin/gh";
const candidates = [localGitHubCli, systemGitHubCli];
// SHA-256 of bin/gh in the two verified install-github-cli.py archives.
export const upstream = new Map([
  ["x64", "62885b97de6a0cd85e616cdd94bcda908bf5cf1018094385892b05cea3537163"],
  ["arm64", "4077aa6d52198268c228121ca125a92a6e9e319fdd72ac425040bc668b6916f2"],
]);
const directoryFlags =
  constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const fileFlags =
  constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW;

function sealed(info, kind) {
  // Linux reflects the effective access ACL mask in the group mode bits.
  return info[kind]() && info.uid === 0n && (info.mode & 0o022n) === 0n;
}

function sameEntry(before, after) {
  return before.dev === after.dev && before.ino === after.ino;
}

class UnsealedDirectoryError extends Error {
  constructor() {
    super("unsealed directory, must be root-owned and writable only by root");
  }
}

// Only fixed package paths and the direct local-to-distro link are supported.
async function openSealedFile(
  path,
  { allowLink = false, executable = false } = {},
) {
  const parts = path.slice(1).split("/");
  const unsafe = () => new Error("Expected a sealed root-owned package file");
  let directory = await open("/", directoryFlags);
  try {
    if (!sealed(await directory.stat({ bigint: true }), "isDirectory"))
      throw new UnsealedDirectoryError();
    for (const part of parts.slice(0, -1)) {
      const child = await open(
        `/proc/self/fd/${directory.fd}/${part}`,
        directoryFlags,
      );
      const previous = directory;
      directory = child;
      await previous.close();
      if (!sealed(await child.stat({ bigint: true }), "isDirectory"))
        throw new UnsealedDirectoryError();
    }
    const entry = `/proc/self/fd/${directory.fd}/${parts.at(-1)}`;
    const info = await lstat(entry, { bigint: true });
    if (
      info.isSymbolicLink() &&
      allowLink &&
      path === localGitHubCli &&
      info.uid === 0n
    ) {
      const target = await readlink(entry);
      if (
        (target === systemGitHubCli || target === "../../bin/gh") &&
        sameEntry(info, await lstat(entry, { bigint: true }))
      )
        return await openSealedFile(systemGitHubCli, { executable });
    }
    const valid = (stat) =>
      sealed(stat, "isFile") && (!executable || (stat.mode & 0o111n) !== 0n);
    if (!valid(info)) throw unsafe();
    const file = await open(entry, fileFlags);
    try {
      const opened = await file.stat({ bigint: true });
      if (!sameEntry(info, opened) || !valid(opened)) throw unsafe();
      return { path, file };
    } catch (error) {
      await file.close();
      throw error;
    }
  } finally {
    await directory.close();
  }
}

async function checkPackage(path, file) {
  const sha256 = createHash("sha256");
  // Distro packages use dpkg's installed-file checksum format.
  const distro = path === systemGitHubCli ? createHash("md5") : null;
  for await (const chunk of file.createReadStream({ autoClose: false })) {
    sha256.update(chunk);
    distro?.update(chunk);
  }
  if (sha256.digest("hex") === upstream.get(process.arch)) return;
  if (distro) {
    const { file: receipt } = await openSealedFile(
      "/var/lib/dpkg/info/gh.md5sums",
    );
    try {
      const digest = distro.digest("hex");
      const files = (await receipt.readFile("utf8")).split("\n");
      if (
        files.includes(`${digest}  usr/bin/gh`) ||
        files.includes(`${digest}  ./usr/bin/gh`)
      )
        return;
    } finally {
      await receipt.close();
    }
  }
  throw new Error("Expected the pinned or distro GitHub CLI package");
}

export async function openGitHubCli(candidate, { allowLink = true } = {}) {
  if (!candidates.includes(candidate))
    throw new Error("Unsupported GitHub CLI path");
  const { path, file } = await openSealedFile(candidate, {
    allowLink,
    executable: true,
  });
  try {
    await checkPackage(path, file);
    const release = globalThis[Symbol.for("latex-renderer.githubCli")]?.(
      file.fd,
    );
    return {
      path,
      fd: file.fd,
      close() {
        release?.();
        return file.close();
      },
    };
  } catch (error) {
    await file.close();
    throw error;
  }
}

/** @returns {Promise<string>} */
export function captureGitHubCli(candidate, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn("/proc/self/fd/3", args, {
      cwd: env.HOME,
      env,
      stdio: ["ignore", "pipe", "ignore", candidate.fd],
      timeout: 5_000,
      killSignal: "SIGKILL",
    });
    let output = "";
    let bytes = 0;
    child.stdout.on("data", (chunk) => {
      bytes += chunk.length;
      if (bytes > 64 * 1024) child.kill("SIGKILL");
      else output += String(chunk);
    });
    child.once("error", reject);
    child.once("close", (code) => {
      if (code !== 0 || bytes > 64 * 1024)
        reject(new Error("GitHub CLI probe failed"));
      else resolve(output);
    });
  });
}

/** Return an open candidate for verification. The caller closes it after use. */
export async function resolveGitHubCli(
  environment,
  {
    bootstrap = false,
    openCandidate = openGitHubCli,
    capture = captureGitHubCli,
  } = {},
) {
  const skipped = [];
  for (const path of bootstrap ? [localGitHubCli] : candidates) {
    let candidate;
    try {
      candidate = await openCandidate(path, { allowLink: !bootstrap });
    } catch (error) {
      let reason = "unusable host path";
      if (error instanceof UnsealedDirectoryError) reason = error.message;
      else if (error?.code === "ENOENT") reason = "missing";
      skipped.push(`${path} (${reason})`);
      continue;
    }

    let failure = "version requirement";
    try {
      const output = await capture(candidate, ["--version"], environment);
      const version = /^gh version v?(\d+\.\d+\.\d+)(?:\s|$)/.exec(output)?.[1];
      if (version && compareReleaseVersions(version, "2.98.0") >= 0) {
        failure = "attestation capability";
        await capture(
          candidate,
          ["attestation", "verify", "--help"],
          environment,
        );
        return candidate;
      }
    } catch {
      // Report only the host requirement for the failed probe.
    }
    await candidate.close();
    skipped.push(`${path} (${failure})`);
  }
  throw new Error(
    `GitHub CLI 2.98.0 or newer with attestation verify is required from a sealed, verified package. Checked ${skipped.join(", ")}.`,
  );
}

// All probes and verifier calls use private disposable state outside source.
export async function githubCliEnvironment(root) {
  if (!isAbsolute(root))
    throw new Error("GitHub CLI state root must be absolute");
  const info = await lstat(root);
  if (!info.isDirectory() || info.uid !== process.getuid() || info.mode & 0o022)
    throw new Error(
      "GitHub CLI state root must be private and owned by the caller",
    );
  for (const name of [
    "gh-home",
    "gh-config",
    "gh-cache",
    "gh-state",
    "gh-data",
  ]) {
    const path = join(root, name);
    try {
      await mkdir(path, { mode: 0o700 });
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
    }
    const entry = await lstat(path);
    if (
      !entry.isDirectory() ||
      entry.uid !== process.getuid() ||
      entry.mode & 0o077
    )
      throw new Error("GitHub CLI state directory is unsafe");
  }
  return {
    PATH: "/usr/bin:/bin",
    HOME: join(root, "gh-home"),
    GH_CONFIG_DIR: join(root, "gh-config"),
    GH_PROMPT_DISABLED: "1",
    GH_TELEMETRY: "disabled",
    XDG_CONFIG_HOME: join(root, "gh-config"),
    XDG_CACHE_HOME: join(root, "gh-cache"),
    XDG_STATE_HOME: join(root, "gh-state"),
    XDG_DATA_HOME: join(root, "gh-data"),
  };
}

// Check the target's fixed verifier requirement before scheduling rollback.
export async function requireRollbackVerifier(
  target,
  staging,
  resolve = resolveGitHubCli,
) {
  const manifest = JSON.parse(
    await readFile(join(target, ".latex-renderer-release.json"), "utf8"),
  );
  if (manifest.version !== "1.7.4") return;
  const stage = await mkdtemp(join(staging, ".gh-check-"));
  try {
    const candidate = await resolve(await githubCliEnvironment(stage), {
      bootstrap: true,
    });
    await candidate.close();
  } catch {
    throw new Error(
      "Rollback to v1.7.4 requires a supported, root-owned /usr/local/bin/gh regular executable.",
    );
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
