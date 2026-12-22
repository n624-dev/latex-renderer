import { execFileSync } from "node:child_process";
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
  const release = request("releases/latest");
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

// Reconcile an interrupted write only while the target is still Latest.
export async function restore(request, previous, target) {
  for (let attempt = 0; ; attempt++) {
    try {
      const current = latest(request);
      if (same(current, previous)) return;
      if (!same(current, target))
        throw new Error("Latest changed independently");
      request(
        "releases/" + previous.releaseId,
        "-X",
        "PATCH",
        "-f",
        "make_latest=true",
      );
      if (same(latest(request), previous)) return;
      throw new Error("Check the previous Latest");
    } catch (error) {
      if (attempt === 2)
        throw new Error("Verify Latest manually: " + previous.tag, {
          cause: error,
        });
      await wait(2000);
    }
  }
}
