import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { isAbsolute, join, normalize } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  advisoryKeepTagPattern,
  baseBindingArchive,
  basePlatforms,
  nativeBaseDigest,
  registryClient,
  releasedAdvisoryDigest,
  releasedAdvisoryIndex,
} from "../scripts/ghcr-base-publication.mjs";
import { isMainModule } from "../scripts/is-main-module.mjs";
import {
  advisoryFilename,
  advisoryHoldBranch,
  advisoryHoldDigests,
  advisoryPublicationBranch,
  bindAdvisoryPlatforms,
  maxAdvisoryBytes,
  parseAdvisoryCatalog,
  validateAdvisoryProgress,
  verifyAdvisoryEnvelope,
} from "../scripts/security-advisories.mjs";

const ref = `refs/heads/${advisoryPublicationBranch}`;
const holdRef = `refs/heads/${advisoryHoldBranch}`;
// Git needs no credentials except for the publication pushes. Remove tokens
// and tracing from its environment so a child process cannot record them.
const credentialVariables = new Set([
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "GHCR_TOKEN",
  "ACTIONS_ID_TOKEN_REQUEST_TOKEN",
  "ACTIONS_RUNTIME_TOKEN",
  "GIT_CURL_VERBOSE",
]);
export function gitEnvironment(environment = process.env) {
  return Object.fromEntries(
    Object.entries(environment).filter(
      ([name]) =>
        !credentialVariables.has(name) &&
        !name.startsWith("GIT_TRACE") &&
        !name.startsWith("GIT_CONFIG"),
    ),
  );
}
const git = (...args) =>
  execFileSync("/usr/bin/git", args, {
    encoding: "utf8",
    env: gitEnvironment(),
  }).trim();
// The checkout keeps no credentials. Authenticate only the publication pushes,
// through process-scoped Git configuration rather than argv or .git/config.
export function authenticatedPushInvocation(
  refspecs,
  environment = process.env,
) {
  const token = environment.GH_TOKEN;
  if (!token) throw new Error("GH_TOKEN is required to publish advisories");
  const basic = Buffer.from(`x-access-token:${token}`).toString("base64");
  return {
    args: ["push", "origin", ...refspecs],
    env: {
      ...gitEnvironment(environment),
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
      GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
    },
  };
}
const authenticatedPush = (...refspecs) => {
  const { args, env } = authenticatedPushInvocation(refspecs);
  execFileSync("/usr/bin/git", args, { encoding: "utf8", env });
};
const verify = (args) =>
  execFileSync("/usr/bin/gh", args, { stdio: "inherit", timeout: 90_000 });

/** @returns {unknown} */
export function readReviewedAdvisories(id, sourceCommit, readGit = git) {
  if (typeof id !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(id))
    throw new Error("Expected a reviewed advisory catalog ID");
  if (!/^[a-f0-9]{40}$/.test(sourceCommit))
    throw new Error("Expected the checked-out main commit");
  const path = `deploy/advisories/${id}.json`;
  if (
    !/^100644 blob [a-f0-9]{40}\t/.test(
      readGit("ls-tree", sourceCommit, "--", path),
    )
  )
    throw new Error(
      "Reviewed advisory catalog must be a committed regular file",
    );
  return JSON.parse(readGit("show", `${sourceCommit}:${path}`));
}

export function readHistoricalBaseManifest(
  digest,
  sourceCommit,
  readGit = git,
) {
  if (
    !/^sha256:[a-f0-9]{64}$/.test(digest) ||
    !/^[a-f0-9]{40}$/.test(sourceCommit)
  )
    throw new Error("Invalid historical Base identity");
  const path = `deploy/advisories/manifests/${digest.slice(7)}.json`;
  const record = readGit("ls-tree", sourceCommit, "--", path);
  if (!record) return null;
  if (!/^100644 blob [a-f0-9]{40}\t/.test(record))
    throw new Error(
      "Historical Base manifest must be a committed regular file",
    );
  const ref = `${sourceCommit}:${path}`;
  if (Number(readGit("cat-file", "-s", ref)) > maxAdvisoryBytes)
    throw new Error("Historical Base metadata exceeds the size limit");
  return readGit("show", ref);
}

/** @returns {unknown} */
export function publicationEntries(previous, renewPrevious, readReviewed) {
  if (!renewPrevious) return readReviewed();
  if (!previous) throw new Error("No signed advisory publication to renew");
  return previous.catalog.advisories;
}

function remoteHead(branch) {
  const head = git("ls-remote", "origin", branch).split(/\s+/)[0];
  if (head && !/^[a-f0-9]{40}$/.test(head))
    throw new Error("Invalid remote advisory commit");
  return head;
}

function assertMainCommit(commit) {
  if (
    process.env.GITHUB_REF !== "refs/heads/main" ||
    process.env.GITHUB_SHA !== commit ||
    git("rev-parse", "HEAD") !== commit ||
    remoteHead("refs/heads/main") !== commit
  )
    throw new Error("Advisories must be signed from the current main commit");
}

/** @typedef {import("../scripts/ghcr-base-publication.mjs").Registry} Registry */

export async function verifyFixedBases(
  catalog,
  registry = /** @type {Registry} */ (registryClient()),
  now = Date.now(),
) {
  for (const digest of advisoryHoldDigests(catalog, now)) {
    const index = await registry.manifest(digest);
    basePlatforms(index?.manifest);
    await Promise.all(
      ["amd64", "arm64"].map((arch) =>
        nativeBaseDigest(arch, registry, digest),
      ),
    );
  }
}

function packageKeepTags() {
  const rows = execFileSync(
    "/usr/bin/gh",
    [
      "api",
      "--paginate",
      "/users/n624-dev/packages/container/latex-renderer-texlive/versions?state=active&per_page=100",
      "--jq",
      '.[] | .name as $digest | .metadata.container.tags[] | select(startswith("advisory-keep-")) | [., $digest] | @tsv',
    ],
    { encoding: "utf8", timeout: 90_000 },
  ).trim();
  const tags = new Map();
  for (const row of rows ? rows.split("\n") : []) {
    const [tag, digest] = row.split("\t");
    if (
      !advisoryKeepTagPattern.test(tag) ||
      !/^sha256:[a-f0-9]{64}$/.test(digest) ||
      tags.has(tag)
    )
      throw new Error("Invalid advisory keep tag inventory");
    tags.set(tag, digest);
  }
  return tags;
}

export async function publishWithAdvisoryKeeps(
  catalog,
  {
    registry,
    publicRegistry = /** @type {Registry} */ (registryClient()),
    readKeepTags = packageKeepTags,
    publish,
    now = Date.now(),
    wait = (milliseconds) => sleep(milliseconds),
  },
) {
  const desired = new Map(
    advisoryHoldDigests(catalog, now).map((digest) => [
      `advisory-keep-${digest.slice(7)}`,
      digest,
    ]),
  );
  for (const [tag, digest] of desired) {
    if ((await publicRegistry.manifest(tag))?.digest !== digest) {
      const index = await publicRegistry.manifest(digest);
      if (!index) throw new Error("Cannot tag a missing fixed Base index");
      await registry.put(tag, index.bytes);
    }
  }
  // Older cleanup reads the Packages API, which can lag behind registry PUTs.
  let tags;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    tags = await readKeepTags();
    if ([...desired].every(([tag, digest]) => tags.get(tag) === digest)) break;
    if (attempt === 4)
      throw new Error(
        "Fixed Base keep tags are missing from GHCR package inventory",
      );
    await wait(2_000);
  }
  await verifyFixedBases(catalog, publicRegistry, now);
  for (const [tag, digest] of desired) {
    if ((await publicRegistry.manifest(tag))?.digest !== digest)
      throw new Error("Fixed Base keep tag no longer resolves to its digest");
  }
  await publish();
  // GHCR's version deletion would remove the image and every other tag.
  // Move released tags to one empty index so they protect no Base or child.
  for (const [tag, digest] of tags) {
    if (desired.has(tag) || digest === releasedAdvisoryDigest) continue;
    await registry.put(tag, releasedAdvisoryIndex);
    if ((await publicRegistry.manifest(tag))?.digest !== releasedAdvisoryDigest)
      throw new Error(
        "Released advisory keep tag did not move off the fixed Base",
      );
  }
}

async function publish(phase, directory, bundlePath) {
  const runnerTemp = process.env.RUNNER_TEMP;
  if (
    !runnerTemp ||
    !isAbsolute(runnerTemp) ||
    normalize(runnerTemp) !== runnerTemp ||
    directory !== join(runnerTemp, "renderer-advisories")
  )
    throw new Error(
      "Expected the advisory staging directory under RUNNER_TEMP",
    );
  const payloadPath = join(directory, "catalog.json");
  if (phase === "prepare") {
    const sourceCommit = git("rev-parse", "HEAD");
    assertMainCommit(sourceCommit);
    const prior = remoteHead(ref);
    let previous;
    if (prior) {
      git("fetch", "--no-tags", "origin", prior);
      previous = await verifyAdvisoryEnvelope(
        git("show", `${prior}:${advisoryFilename}`),
        directory,
        verify,
        { allowLegacy: true },
      );
    }
    const reviewed = parseAdvisoryCatalog(
      JSON.stringify({
        version: 2,
        sourceCommit,
        publishedAt: new Date().toISOString(),
        advisories: publicationEntries(
          previous,
          process.env.ADVISORY_RENEW_PREVIOUS === "true",
          () =>
            readReviewedAdvisories(
              process.env.ADVISORY_CATALOG_ID,
              sourceCommit,
            ),
        ),
      }),
    );
    const platformDigests = await bindAdvisoryPlatforms(
      reviewed,
      previous?.catalog.platformDigests,
      registryClient(),
      true,
      baseBindingArchive({
        token: process.env.GH_TOKEN,
        readHistorical: (digest) =>
          readHistoricalBaseManifest(digest, sourceCommit),
      }),
    );
    const payload = JSON.stringify({ ...reviewed, platformDigests });
    const catalog = parseAdvisoryCatalog(payload);
    validateAdvisoryProgress(previous?.catalog, catalog);
    await verifyFixedBases(catalog);
    await writeFile(payloadPath, payload);
    await writeFile(join(directory, "parent"), prior);
  } else if (phase === "publish") {
    const payload = await readFile(payloadPath, "utf8");
    const bundle = JSON.parse(await readFile(bundlePath, "utf8"));
    const contents = JSON.stringify({ payload, bundle });
    if (Buffer.byteLength(contents) > maxAdvisoryBytes)
      throw new Error("Signed advisory catalog exceeds the size limit");
    const { catalog } = await verifyAdvisoryEnvelope(
      contents,
      directory,
      verify,
    );
    assertMainCommit(catalog.sourceCommit);

    const input = join(directory, advisoryFilename);
    await writeFile(input, contents);
    const blob = git("hash-object", "-w", "--", input);
    const tree = execFileSync("/usr/bin/git", ["mktree"], {
      input: `100644 blob ${blob}\t${advisoryFilename}\n`,
      encoding: "utf8",
      env: gitEnvironment(),
    }).trim();
    const commit = (parent, message) =>
      git(
        "-c",
        "user.name=github-actions[bot]",
        "-c",
        "user.email=41898282+github-actions[bot]@users.noreply.github.com",
        "commit-tree",
        tree,
        ...(parent ? ["-p", parent] : []),
        "-m",
        message,
      );
    const parent = await readFile(join(directory, "parent"), "utf8");
    if (remoteHead(ref) !== parent)
      throw new Error("Advisory publication head changed after preparation");

    await publishWithAdvisoryKeeps(catalog, {
      registry: registryClient({
        actor: process.env.GITHUB_ACTOR,
        token: process.env.GH_TOKEN,
      }),
      publish() {
        assertMainCommit(catalog.sourceCommit);
        if (remoteHead(ref) !== parent)
          throw new Error(
            "Advisory publication head changed after preparation",
          );
        const priorHold = remoteHead(holdRef);
        if (priorHold) git("fetch", "--no-tags", "origin", priorHold);
        authenticatedPush(
          `${commit(priorHold, "Hold fixed renderer Bases")}:${holdRef}`,
        );
        authenticatedPush(
          `${commit(parent, "Publish signed renderer advisories")}:${ref}`,
        );
      },
    });
  } else {
    throw new Error("Expected prepare or publish");
  }
}

if (isMainModule(import.meta.url)) await publish(...process.argv.slice(2));
