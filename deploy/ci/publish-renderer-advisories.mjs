import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { basePlatforms, nativeBaseDigest, registryClient } from "../scripts/ghcr-base-publication.mjs";
import { isMainModule } from "../scripts/is-main-module.mjs";
import {
  advisoryFilename,
  advisoryHoldBranch,
  advisoryHoldDigests,
  advisoryPublicationBranch,
  maxAdvisoryBytes,
  parseAdvisoryCatalog,
  validateAdvisoryProgress,
  verifyAdvisoryEnvelope,
} from "../scripts/security-advisories.mjs";

const ref = `refs/heads/${advisoryPublicationBranch}`;
const holdRef = `refs/heads/${advisoryHoldBranch}`;
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const verify = (args) => execFileSync("gh", args, { stdio: "inherit", timeout: 90_000 });

/** @returns {unknown} */
export function readReviewedAdvisories(id, sourceCommit, readGit = git) {
  if (typeof id !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(id))
    throw new Error("Expected a reviewed advisory catalog ID");
  if (!/^[a-f0-9]{40}$/.test(sourceCommit))
    throw new Error("Expected the checked-out main commit");
  const path = `deploy/advisories/${id}.json`;
  if (!/^100644 blob [a-f0-9]{40}\t/.test(readGit("ls-tree", sourceCommit, "--", path)))
    throw new Error("Reviewed advisory catalog must be a committed regular file");
  return JSON.parse(readGit("show", `${sourceCommit}:${path}`));
}

function remoteHead(branch) {
  return git("ls-remote", "origin", branch).split(/\s+/)[0];
}

function assertMainCommit(commit) {
  if (process.env.GITHUB_REF !== "refs/heads/main" ||
      process.env.GITHUB_SHA !== commit || git("rev-parse", "HEAD") !== commit ||
      remoteHead("refs/heads/main") !== commit)
    throw new Error("Advisories must be signed from the current main commit");
}

export async function verifyFixedBases(catalog, registry = registryClient(), now = Date.now()) {
  for (const digest of advisoryHoldDigests(catalog, now)) {
    const index = await registry.manifest(digest);
    basePlatforms(index?.manifest);
    await Promise.all(["amd64", "arm64"].map((arch) => nativeBaseDigest(arch, registry, digest)));
  }
}

async function publish(phase, directory, bundlePath) {
  const payloadPath = join(directory, "catalog.json");
  if (phase === "prepare") {
    const sourceCommit = git("rev-parse", "HEAD");
    assertMainCommit(sourceCommit);
    const prior = remoteHead(ref);
    let previous;
    if (prior) {
      git("fetch", "--no-tags", "origin", prior);
      previous = await verifyAdvisoryEnvelope(
        git("show", `${prior}:${advisoryFilename}`), directory, verify, { allowLegacy: true },
      );
    }
    const payload = JSON.stringify({
      version: 2,
      sourceCommit,
      publishedAt: new Date().toISOString(),
      advisories: readReviewedAdvisories(process.env.ADVISORY_CATALOG_ID, sourceCommit),
    });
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
    const { catalog } = await verifyAdvisoryEnvelope(contents, directory, verify);
    assertMainCommit(catalog.sourceCommit);

    const input = join(directory, advisoryFilename);
    await writeFile(input, contents);
    const blob = git("hash-object", "-w", input);
    const tree = execFileSync("git", ["mktree"], {
      input: `100644 blob ${blob}\t${advisoryFilename}\n`, encoding: "utf8",
    }).trim();
    const commit = (parent, message) => git("-c", "user.name=github-actions[bot]",
      "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com",
      "commit-tree", tree, ...(parent ? ["-p", parent] : []), "-m", message);
    const parent = await readFile(join(directory, "parent"), "utf8");
    if (remoteHead(ref) !== parent)
      throw new Error("Advisory publication head changed after preparation");

    // Registry maintenance shares this job's concurrency group. Publish the
    // durable protection before exposing the signed offers to hosts.
    const priorHold = remoteHead(holdRef);
    if (priorHold) git("fetch", "--no-tags", "origin", priorHold);
    git("push", "origin", `${commit(priorHold, "Hold fixed renderer Bases")}:${holdRef}`);
    git("push", "origin", `${commit(parent, "Publish signed renderer advisories")}:${ref}`);
  } else {
    throw new Error("Expected prepare or publish");
  }
}

if (isMainModule(import.meta.url)) await publish(...process.argv.slice(2));
