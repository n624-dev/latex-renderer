import { execFileSync } from "node:child_process";
import { constants, fstatSync, lstatSync, openSync, closeSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { setTimeout as wait } from "node:timers/promises";
import {
  managedRelease,
  serverArchive,
  serverAsset,
} from "../scripts/release-build-policy.mjs";
import { validStableVersion } from "../scripts/release-version.mjs";
import { tagCommit } from "../scripts/verify-release-draft.mjs";

export function gh(args) {
  return execFileSync("gh", args, {
    encoding: "utf8",
    timeout: 60000,
    maxBuffer: 4 * 1024 ** 2,
  });
}

export function api(path, ...args) {
  return JSON.parse(
    gh([
      "api",
      "--hostname",
      "github.com",
      "repos/n624-dev/latex-renderer/" + path,
      ...args,
    ]),
  );
}

export function stable(tag) {
  if (typeof tag !== "string" || !tag.startsWith("v"))
    throw new Error("Expected a Stable tag");
  return validStableVersion(tag.slice(1));
}

export function releaseNumber(release) {
  if (!Number.isSafeInteger(release.id) || release.id <= 0)
    throw new Error("Expected a release ID");
  return release.id;
}

export function latest(request) {
  return checkedLatest(request("releases/latest"));
}

function checkedLatest(release) {
  stable(release.tag_name);
  if (
    release.draft !== false ||
    release.prerelease !== false ||
    release.immutable !== true
  )
    throw new Error("Expected an immutable Stable Latest");
  return { tag: release.tag_name, releaseId: releaseNumber(release), release };
}

export function identity(release, tag, commit) {
  if (release.immutable !== true || release.draft !== false)
    throw new Error("Expected an immutable Stable release");
  return archiveIdentity(release, tag, commit);
}

export function archiveIdentity(release, tag, commit) {
  const version = stable(tag);
  const archive = serverAsset(release.assets, serverArchive(version));
  if (
    !managedRelease(version) ||
    release.tag_name !== tag ||
    release.prerelease !== false ||
    !/^sha256:[0-9a-f]{64}$/.test(archive?.digest) ||
    !/^[a-f0-9]{40}$/.test(commit)
  )
    throw new Error(
      "Expected the immutable Stable release and its managed archive",
    );
  return {
    tag,
    releaseId: releaseNumber(release),
    commit,
    archiveSha256: archive.digest.slice(7),
  };
}

export function byTag(request, tag) {
  stable(tag);
  const release = request("releases/tags/" + tag);
  const details = identity(release, tag, tagCommit(request, tag));
  return { release, details };
}

export function same(a, b) {
  return a.tag === b.tag && a.releaseId === b.releaseId;
}

export function requireIdentity(actual, wanted) {
  if (!isDeepStrictEqual(actual, wanted))
    throw new Error("Stable release identity changed");
}

export function authorize(run = gh) {
  const response = run([
    "api",
    "--hostname",
    "github.com",
    "--include",
    "repos/n624-dev/latex-renderer",
    "--jq",
    ".permissions.push",
  ]);
  const scopes = /^x-oauth-scopes: (.*)$/im.exec(response)?.[1].split(/, */);
  if (
    !scopes?.includes("repo") ||
    !scopes.includes("workflow") ||
    !response.trimEnd().endsWith("\ntrue")
  )
    throw new Error(
      "Require gh login with repo and workflow scopes and repository write access",
    );
}

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8", timeout: 60000 }).trim();
}

export function checkout(tag, run = git) {
  if (tag !== undefined) stable(tag);
  const ref = tag ? "refs/tags/" + tag : "refs/heads/main";
  const expected = tag ? "FETCH_HEAD" : "refs/remotes/origin/main";
  if (
    run("rev-parse", "--show-toplevel") !==
      fileURLToPath(new URL("../../", import.meta.url)).slice(0, -1) ||
    run("status", "--porcelain", "--untracked-files=all") ||
    !/^(?:https:\/\/github\.com\/|git@github\.com:)n624-dev\/latex-renderer(?:\.git)?$/.test(
      run("remote", "get-url", "origin"),
    )
  )
    throw new Error("Use a clean latex-renderer checkout at its root");
  run("fetch", "--no-tags", "origin", tag ? ref : ref + ":" + expected);
  if (run("rev-parse", "HEAD") !== run("rev-parse", expected + "^{commit}"))
    throw new Error("Check out the current " + ref + " commit");
}

export async function locked(operation, dir = "/run/user/" + process.getuid()) {
  const runtime = lstatSync(dir);
  if (
    !runtime.isDirectory() ||
    runtime.uid !== process.getuid() ||
    runtime.mode & 0o077
  )
    throw new Error("Require a private user runtime directory");
  const path = dir + "/n624-latex-stable.lock";
  const fd = openSync(
    path,
    constants.O_CREAT |
      constants.O_RDWR |
      constants.O_NOFOLLOW |
      constants.O_NONBLOCK,
    0o600,
  );
  try {
    const file = fstatSync(fd);
    const entry = lstatSync(path);
    if (
      !file.isFile() ||
      file.uid !== runtime.uid ||
      file.nlink !== 1 ||
      file.mode & 0o077 ||
      file.dev !== entry.dev ||
      file.ino !== entry.ino
    )
      throw new Error("Check the Stable lock");
    // flock holds the shared open file description until the parent closes it.
    execFileSync("flock", ["-n", "3"], {
      stdio: ["ignore", "ignore", "inherit", fd],
    });
    return await operation();
  } finally {
    closeSync(fd);
  }
}

class IndependentChange extends Error {}

function readDuringChange(request, wanted, other) {
  let release;
  try {
    release = request("releases/latest");
  } catch {
    return;
  }
  if (release?.id !== wanted.releaseId && release?.id !== other.releaseId)
    throw new IndependentChange(
      "Latest changed independently to " + release?.tag_name,
    );
  return checkedLatest(release);
}

export async function observeLatest(request, wanted, other, pause = wait) {
  let consecutive = 0;
  for (let i = 0; i < 8; i++) {
    if (i) await pause(2000);
    const current = readDuringChange(request, wanted, other);
    consecutive = current && same(current, wanted) ? consecutive + 1 : 0;
    if (consecutive === 3) return current;
  }
  throw new Error("Could not confirm Latest " + wanted.tag);
}

export function makeLatest(request, release) {
  request(
    "releases/" + release.releaseId,
    "-X",
    "PATCH",
    "-f",
    "make_latest=true",
  );
}

export async function restore(request, previous, target, cause, pause = wait) {
  try {
    if (cause instanceof IndependentChange) throw cause;
    // Even a read of the old designation may predate an interrupted PATCH.
    let observed = false;
    for (let i = 0; i < 3; i++) {
      if (i) await pause(2000);
      // The last read, directly before the write, has to succeed.
      observed = Boolean(readDuringChange(request, previous, target));
    }
    if (!observed) throw new Error("Could not read Latest before restoration");
    try {
      makeLatest(request, previous);
    } catch (error) {
      const detail = [
        error.statusCode,
        error.status,
        error.stderr,
        error.message,
      ].join(" ");
      if (
        [error.statusCode, error.status].some((code) => code >= 400) ||
        /\bHTTP(?:\/[\d.]+)? [45]\d\d\b/.test(detail) ||
        !/ETIMEDOUT|ECONNRESET|timed? out|connection reset|EOF|interrupted|broken pipe/i.test(
          error.code + " " + detail,
        )
      )
        throw error;
      console.error("Restore write unconfirmed", error.message);
    }
    await observeLatest(request, previous, target, pause);
  } catch (error) {
    throw Object.assign(
      new Error(
        `Unresolved Latest (${error.message}). Stop and check for independent changes. ` +
          `Only if restoring ${previous.tag} is still appropriate, run ` +
          `gh api --hostname github.com repos/n624-dev/latex-renderer/releases/${previous.releaseId} -X PATCH -f make_latest=true`,
        { cause },
      ),
      { exitCode: 4 },
    );
  }
  throw Object.assign(
    new Error("Restored previous Latest " + previous.tag, { cause }),
    { exitCode: 3 },
  );
}

export async function command(operation, tag = undefined) {
  try {
    checkout(tag);
    await locked(operation);
  } catch (error) {
    console.error(error);
    process.exitCode = error.exitCode ?? 1;
  }
}
