import { setTimeout as wait } from "node:timers/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { runInNewContext } from "node:vm";
import { isMainModule } from "../scripts/is-main-module.mjs";
import * as versions from "../scripts/release-version.mjs";
import { observe } from "./consumer.mjs";
import {
  api,
  authorize,
  command,
  makeLatest,
  observeLatest,
  byTag,
  gh,
  identity,
  latest,
  requireIdentity,
  restore,
  same,
  stable,
} from "./stable.mjs";

const repository = "n624-dev/apt";
const workflow = ".github/workflows/publish-apt.yml";

// Exercise the published controller's release and automatic-policy decisions.
export async function legacyAdmission(release, commit) {
  const source = execFileSync(
    "git",
    [
      "show",
      "9cffd2e562f564c2e256123cdddd612b3cf60b6a:deploy/scripts/update-manager.mjs",
    ],
    { encoding: "utf8" },
  );
  const section = (from, to) => {
    const start = source.indexOf("async function " + from + "(");
    const end = source.indexOf("async function " + to + "(", start);
    if (start < 0 || end <= start)
      throw new Error("Check v1.7.4 controller source");
    return source.slice(start, end);
  };
  const result = await runInNewContext(
    section("fetchRelease", "githubJson") +
      section("refreshPolicy", "startOperation") +
      "const checkRelease = fetchRelease; refreshPolicy()",
    {
      ...versions,
      maxBundleBytes: 1024 ** 3,
      repository: "n624-dev/latex-renderer",
      githubJson: () => release,
      resolveTagCommit: () => commit,
      compareVersions: versions.compareReleaseVersions,
      installedRelease: () => ({ version: "1.7.4" }),
      managerState: { current: { policy: { mode: "automatic" } } },
      startOperation() {
        throw new Error("Check v1.7.4 automatic policy");
      },
    },
  );
  const tag = release.tag_name;
  if (
    result.status !== "unavailable" ||
    result.reason !==
      `Release ${tag} has no latex-renderer-server-${stable(tag)}.tar.gz asset`
  )
    throw new Error("Check v1.7.4 update admission");
}

export function evidenceFrom(id, attempt, run = gh) {
  if (!/^[1-9]\d*$/.test(id) || !/^[1-9]\d*$/.test(attempt))
    throw new Error("Expected APT run ID and attempt");
  const info = JSON.parse(
    run([
      "api",
      "--hostname",
      "github.com",
      `repos/${repository}/actions/runs/${id}/attempts/${attempt}`,
    ]),
  );
  if (
    info.repository?.full_name !== repository ||
    info.head_repository?.full_name !== repository ||
    info.id !== Number(id) ||
    info.run_attempt !== Number(attempt) ||
    info.path !== workflow ||
    info.event !== "workflow_dispatch" ||
    info.head_branch !== "main" ||
    info.conclusion !== "success" ||
    !/^[0-9a-f]{40}$/.test(info.head_sha)
  )
    throw new Error("Check APT workflow run and attempt");
  const directory = mkdtempSync(join(tmpdir(), "apt-proof-"));
  try {
    run([
      "run",
      "download",
      id,
      "--repo",
      "github.com/" + repository,
      "--name",
      `apt-evidence-${id}-${attempt}`,
      "--dir",
      directory,
    ]);
    const path = join(directory, "apt-evidence.json");
    const verified = JSON.parse(
      run([
        "attestation",
        "verify",
        path,
        "--hostname",
        "github.com",
        "--repo",
        repository,
        "--signer-workflow",
        repository + "/" + workflow,
        "--source-ref",
        "refs/heads/main",
        "--source-digest",
        info.head_sha,
        "--predicate-type",
        "https://slsa.dev/provenance/v1",
        "--deny-self-hosted-runners",
        "--format",
        "json",
      ]),
    );
    const invocation = `https://github.com/${repository}/actions/runs/${id}/attempts/${attempt}`;
    if (
      !verified.some(
        ({ verificationResult }) =>
          verificationResult?.statement?.predicate?.runDetails?.metadata
            ?.invocationId === invocation,
      )
    )
      throw new Error("Check verified APT invocation");
    return JSON.parse(readFileSync(path, "utf8"));
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
}

export async function promote(
  { tag, fingerprint, id, attempt, evidence = evidenceFrom },
  {
    request = api,
    check = observe,
    admit = legacyAdmission,
    preflight = authorize,
    pause = (ms) => wait(ms),
  } = {},
) {
  const version = stable(tag);
  const previous = latest(request);
  const { release, details } = byTag(request, tag);
  if (
    versions.compareReleaseVersions(version, stable(previous.tag)) <= 0 &&
    !same(previous, details)
  )
    throw new Error("Latest must advance");
  const document = evidence(id, attempt);
  const {
    publishedAt,
    verifiedAt,
    run,
    inReleaseSha256,
    packages,
    fingerprint: key,
    ...subject
  } = document;
  requireIdentity(subject, details);
  if (
    !/^[1-9]\d*$/.test(id) ||
    !/^[1-9]\d*$/.test(attempt) ||
    !isDeepStrictEqual(run, { repository, workflow, id, attempt }) ||
    !(
      Date.parse(release.published_at) <= Date.parse(publishedAt) &&
      Date.parse(publishedAt) <= Date.parse(verifiedAt) &&
      Date.parse(verifiedAt) <= Date.now() + 60000
    )
  )
    throw new Error("Check APT run identity and publication times");
  if (
    !/^(?:[A-F0-9]{40}|[A-F0-9]{64})$/.test(fingerprint) ||
    key !== fingerprint ||
    !/^[a-f0-9]{64}$/.test(inReleaseSha256) ||
    ["amd64", "arm64"].some(
      (arch) =>
        packages?.[arch]?.version !== version ||
        !/^[a-f0-9]{64}$/.test(packages[arch].sha256),
    )
  )
    throw new Error(
      "Check APT fingerprint, architectures, versions and hashes",
    );
  await admit(release, details.commit);
  requireIdentity(byTag(request, tag).details, details);
  if (!same(previous, details)) preflight();
  // Check the live repository last, directly before changing Latest.
  const live = await check({
    fingerprint,
    version,
    expectedHash: inReleaseSha256,
  });
  if (!isDeepStrictEqual(live, { fingerprint, inReleaseSha256, packages }))
    throw new Error("Published APT repository differs from evidence");
  const before = latest(request);
  if (!same(before, previous))
    throw new Error("Latest changed during verification");
  const verifyLatest = async (current) => {
    requireIdentity(identity(current.release, tag, details.commit), details);
    await admit(current.release, details.commit);
  };
  if (same(before, details)) {
    await verifyLatest(before);
    return "Already promoted";
  }
  console.log("Previous Latest", previous.tag, previous.releaseId);
  try {
    makeLatest(request, details);
    await verifyLatest(await observeLatest(request, details, previous, pause));
    return "Promoted";
  } catch (error) {
    await restore(request, previous, details, error, pause);
  }
}

if (isMainModule(import.meta.url))
  await command(async () => {
    const [tag, id, attempt] = process.argv.slice(2);
    const fingerprint = process.env.N624_APT_FINGERPRINT;
    const result = await promote({ tag, id, attempt, fingerprint });
    console.log(result, tag);
    if (result === "Already promoted") process.exitCode = 2;
  });
