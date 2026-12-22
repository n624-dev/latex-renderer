import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { performance } from "node:perf_hooks";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isMainModule } from "../scripts/is-main-module.mjs";
import {
  compareReleaseVersions,
  validStableVersion,
} from "../scripts/release-version.mjs";

export class PendingPublication extends Error {}
const budget = 12 * 60 * 1000;

function remaining(deadline) {
  const ms = Math.ceil(deadline - performance.now());
  if (ms <= 0) throw new Error("APT verification timed out");
  return ms;
}

const origin = "https://apt.n624.jp/latex-renderer";
const arches = ["amd64", "arm64"];
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const deb = (version, arch) => `n624-latex_${version}_${arch}.deb`;

function checkIndex(release, path, bytes, arch) {
  const hashes = release.split("\nSHA256:\n")[1]?.split(/\n\S/)[0];
  const entries = hashes
    ?.trim()
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter((fields) => fields[2] === path);
  if (
    entries?.length !== 1 ||
    entries[0][0] !== digest(bytes) ||
    Number(entries[0][1]) !== bytes.length
  )
    throw new PendingPublication(`Check the signed ${arch} index hash`);
  const packages = new Map();
  for (const record of bytes.toString().trim().split(/\n\n+/)) {
    const field = (name) => {
      const lines = record
        .split("\n")
        .filter((line) => line.startsWith(name + ": "));
      if (lines.length !== 1) throw new Error(`Expected one ${name} field`);
      return lines[0].slice(name.length + 2);
    };
    const version = validStableVersion(field("Version"));
    if (
      field("Package") !== "n624-latex" ||
      field("Architecture") !== arch ||
      field("Filename") !== "pool/" + deb(version, arch) ||
      !/^[a-f0-9]{64}$/.test(field("SHA256")) ||
      !(Number(field("Size")) > 0 && Number(field("Size")) <= 90 * 1024 ** 2) ||
      packages.has(version) ||
      packages.size >= 3
    )
      throw new Error(`Check ${arch} package metadata`);
    packages.set(version, field("SHA256"));
  }
  return packages;
}

/** @param {string[]} versions */
export function preceding(versions, target, recovery) {
  const [latest] = versions;
  if (compareReleaseVersions(latest, target) > 0 && !recovery)
    throw new Error("Select recovery to publish an older pair");
  return versions.find(
    (version) => compareReleaseVersions(version, target) < 0,
  );
}

// Use a new keyring, APT state and download directory for each observation.
/** @param {{ fingerprint: string, version: string, retain?: string, recovery?: boolean, expectedHash?: string, previousVersion?: string, url?: string, deadline?: number }} options */
export function consume({
  fingerprint,
  version,
  retain,
  recovery = false,
  expectedHash,
  previousVersion,
  url = origin,
  deadline = performance.now() + budget,
}) {
  validStableVersion(version);
  if (retain && previousVersion)
    preceding([previousVersion], version, recovery);
  if (!/^(?:[A-F0-9]{40}|[A-F0-9]{64})$/.test(fingerprint))
    throw new Error("Configure the APT primary key fingerprint");
  const root = mkdtempSync(join(tmpdir(), "apt-check-"));
  const run = (cmd, args, input) => {
    try {
      return execFileSync(cmd, args, {
        cwd: root,
        input,
        timeout: Math.min(120000, remaining(deadline)),
        killSignal: "SIGKILL",
        maxBuffer: 4 * 1024 ** 2,
        env: {
          PATH: process.env.PATH,
          HOME: root,
          GNUPGHOME: root,
          LC_ALL: "C",
        },
      });
    } catch (error) {
      // Enrollment and signed metadata can propagate separately during rotation.
      if (
        error.status !== undefined &&
        error.code !== "ENOENT" &&
        ["curl", "apt-get", "gpgv"].includes(cmd)
      )
        throw new PendingPublication(error.message, { cause: error });
      throw error;
    }
  };
  const get = (path) =>
    run("curl", [
      "-fsS",
      "--max-filesize",
      "4194304",
      "--max-time",
      "45",
      url + "/" + path,
    ]);
  try {
    const sources = get("n624-latex.sources").toString();
    const [header, block, extra] = sources.split("Signed-By:\n");
    if (
      header !==
        `Types: deb\nURIs: ${origin}\nSuites: stable\nComponents: main\nArchitectures: amd64 arm64\n` ||
      !block ||
      extra !== undefined
    )
      throw new Error("Check APT enrollment");
    const keyring = join(root, "apt.gpg");
    run(
      "gpg",
      ["--batch", "--dearmor", "--output", keyring],
      block.replace(/^ /gm, "").replace(/^\.$/gm, ""),
    );
    const signed = get("dists/stable/InRelease");
    const inReleaseSha256 = digest(signed);
    if (expectedHash !== undefined && inReleaseSha256 !== expectedHash)
      throw new PendingPublication("Wait for the expected InRelease");
    writeFileSync(join(root, "InRelease"), signed);
    const status = run("gpgv", [
      "--keyring",
      keyring,
      "--status-fd",
      "1",
      "--output",
      "verified",
      "InRelease",
    ]).toString();
    const signatures = status
      .split("\n")
      .filter((line) => line.startsWith("[GNUPG:] VALIDSIG "));
    if (
      signatures.length !== 1 ||
      signatures[0].split(" ").at(-1) !== fingerprint
    )
      throw new Error("Check the InRelease signing fingerprint");
    const release = readFileSync(join(root, "verified"), "utf8");
    const indexes = arches.map((arch) => {
      const path = `main/binary-${arch}/Packages`;
      return checkIndex(release, path, get("dists/stable/" + path), arch);
    });
    const versions = [...indexes[0].keys()]
      .sort(compareReleaseVersions)
      .reverse();
    if (
      versions.length !== indexes[1].size ||
      versions.some((v) => !indexes[1].has(v))
    )
      throw new Error("Require complete APT package pairs");
    if (retain && (!expectedHash || versions[0] !== previousVersion))
      throw new Error("Require the last deployed APT version and digest");
    if (!retain && versions[0] !== version)
      throw new Error("The target must be the current APT version");
    const targets = retain
      ? [
          preceding(versions, version, recovery),
          versions.includes(version) && version,
        ].filter(Boolean)
      : [version];
    if (!targets.length) return;
    mkdirSync(join(root, "lists/partial"), { recursive: true });
    writeFileSync(
      join(root, "apt.list"),
      `deb [arch=amd64,arm64 signed-by=${keyring},${fingerprint}] ${url} stable main\n`,
    );
    const apt = (...args) =>
      run("apt-get", [
        "-o",
        "Dir::Etc::sourcelist=" + join(root, "apt.list"),
        "-o",
        "Dir::Etc::sourceparts=-",
        "-o",
        "Dir::State::lists=" + join(root, "lists"),
        "-o",
        "Dir::Cache::pkgcache=",
        "-o",
        "Dir::Cache::srcpkgcache=",
        "-o",
        "APT::Architectures::=amd64",
        "-o",
        "APT::Architectures::=arm64",
        "-o",
        "Acquire::Languages=none",
        "-o",
        "APT::Update::Error-Mode=any",
        ...args,
      ]);
    apt("update");
    const lists = join(root, "lists");
    const accepted = readdirSync(lists).filter((name) =>
      name.endsWith("_InRelease"),
    );
    if (
      accepted.length !== 1 ||
      digest(readFileSync(join(lists, accepted[0]))) !== inReleaseSha256
    )
      throw new PendingPublication(
        "The published APT repository changed during verification",
      );
    const packages = {};
    for (const target of targets) {
      for (const [i, arch] of arches.entries()) {
        apt("download", `n624-latex:${arch}=${target}`);
        const name = deb(target, arch);
        const sha256 = digest(readFileSync(join(root, name)));
        if (
          sha256 !== indexes[i].get(target) ||
          run("dpkg-deb", [
            "--show",
            "--showformat=${Package} ${Version} ${Architecture}",
            name,
          ]).toString() !== `n624-latex ${target} ${arch}`
        )
          throw new Error(`Check the downloaded ${arch} package`);
        packages[arch] = { version: target, sha256 };
      }
      if (retain) {
        for (const arch of arches) {
          const name = deb(target, arch);
          copyFileSync(join(root, name), join(retain, name));
        }
      }
    }
    return { fingerprint, inReleaseSha256, packages };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export async function observe(
  options,
  check = consume,
  wait = (ms) => delay(ms),
) {
  const deadline = performance.now() + budget;
  for (let attempt = 1; ; attempt++) {
    try {
      remaining(deadline);
      return check({ ...options, deadline });
    } catch (error) {
      // Only retry propagation and transport failures.
      if (attempt >= 23 || !(error instanceof PendingPublication)) throw error;
      console.log("Retrying APT verification", error.message);
      await wait(Math.min(30000, remaining(deadline)));
    }
  }
}

if (isMainModule(import.meta.url)) {
  const {
    RELEASE_TAG: tag,
    N624_APT_FINGERPRINT: fingerprint,
    RECOVERY,
    INRELEASE_SHA256,
    RELEASE_ID,
    SOURCE_COMMIT,
    ARCHIVE_SHA256,
    PUBLISHED_AT,
    GITHUB_RUN_ID,
    GITHUB_RUN_ATTEMPT,
  } = process.env;
  const version = validStableVersion(tag.slice(1));
  if (process.argv[2] === "retain" && process.argv[3]) {
    await observe({
      fingerprint,
      version,
      retain: process.argv[3],
      previousVersion: process.env.PREVIOUS_VERSION,
      expectedHash: process.env.PREVIOUS_HASH,
      recovery: RECOVERY === "true",
    });
  } else if (process.argv[2] === "verify") {
    if (
      !/^[a-f0-9]{64}$/.test(INRELEASE_SHA256) ||
      !/^[a-f0-9]{64}$/.test(ARCHIVE_SHA256) ||
      !/^[a-f0-9]{40}$/.test(SOURCE_COMMIT) ||
      !Number.isFinite(Date.parse(PUBLISHED_AT)) ||
      ![GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT, RELEASE_ID].every((value) =>
        /^[1-9]\d*$/.test(value),
      )
    )
      throw new Error("Check APT publication details");
    const live = await observe({
      fingerprint,
      version,
      expectedHash: INRELEASE_SHA256,
    });
    const evidence = {
      tag,
      releaseId: Number(RELEASE_ID),
      commit: SOURCE_COMMIT,
      archiveSha256: ARCHIVE_SHA256,
      ...live,
      publishedAt: PUBLISHED_AT,
      verifiedAt: new Date().toISOString(),
      run: {
        repository: "n624-dev/apt",
        workflow: ".github/workflows/publish-apt.yml",
        id: GITHUB_RUN_ID,
        attempt: GITHUB_RUN_ATTEMPT,
      },
    };
    writeFileSync(
      "apt-evidence.json",
      JSON.stringify(evidence, null, 2) + "\n",
    );
  } else throw new Error("Expected retain DIRECTORY or verify");
}
