import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFile, mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { verifyCiValidationArtifact } from "../scripts/ci-release-artifact.mjs";
import { isMainModule } from "../scripts/is-main-module.mjs";
import { serverArchive } from "../scripts/release-build-policy.mjs";
import {
  archiveDigest,
  branch,
  positive,
  proof,
  proofDigest,
  repository,
  requirePair,
  sha256,
  sourceRef,
  workflow,
  workflowRef,
} from "./https-builds-policy.mjs";

function command(file, ...args) {
  return execFileSync(file, args, {
    encoding: "utf8",
    timeout: 30000,
    stdio: ["ignore", "pipe", "inherit"],
  }).trim();
}

function api(path) {
  return JSON.parse(
    command("gh", "api", `repos/${repository}/actions/${path}`),
  );
}

// Only one successful dispatch of the exact parent can supply A. Never
// select by recency, a moving branch head or an unsigned build artifact.
export function selectPredecessor(commit, currentRun, get = api) {
  assert.match(commit, /^[a-f0-9]{40}$/);
  const runs = get(
    `workflows/server-update-validation.yml/runs?branch=${encodeURIComponent(branch)}&event=workflow_dispatch&head_sha=${commit}&status=success&per_page=2`,
  );
  assert.equal(
    runs.total_count,
    1,
    "Expected one successful parent validation",
  );
  assert.equal(runs.workflow_runs.length, 1);
  const [run] = runs.workflow_runs;
  assert.equal(run.repository.full_name, repository);
  assert.equal(run.head_repository.full_name, repository);
  assert.equal(run.path, workflow);
  assert.equal(run.head_branch, branch);
  assert.equal(run.head_sha, commit);
  assert.equal(run.event, "workflow_dispatch");
  assert.equal(run.status, "completed");
  assert.equal(run.conclusion, "success");
  const runId = positive(run.id);
  assert.notEqual(runId, positive(currentRun.runId));
  assert(positive(run.run_number) < positive(currentRun.runNumber));
  const attempt = positive(run.run_attempt);
  const name = `update-validation-${runId}-${attempt}`;
  const assets = get(`runs/${runId}/artifacts?name=${name}&per_page=2`);
  assert.equal(assets.total_count, 1, "Expected one verified parent artifact");
  assert.equal(assets.artifacts.length, 1);
  const [asset] = assets.artifacts;
  assert.equal(asset.name, name);
  assert.equal(asset.expired, false);
  assert.equal(asset.workflow_run.id, runId);
  assert.equal(asset.workflow_run.head_branch, branch);
  assert.equal(asset.workflow_run.head_sha, commit);
  assert.match(asset.digest, /^sha256:[a-f0-9]{64}$/);
  return {
    runId,
    attempt,
    artifactId: positive(asset.id),
    artifactDigest: asset.digest,
    commit,
  };
}

async function verify(root, { version, commit }, verifyAttestation) {
  const name = serverArchive(version);
  const digest = await archiveDigest(root, name);
  const attestationBundle = join(root, proof);
  const provenanceDigest = await proofDigest(attestationBundle);
  const receipt = await verifyCiValidationArtifact(
    {
      artifact: join(root, name),
      tag: "v" + version,
      commit,
      sourceRef,
      digest,
      attestationBundle,
    },
    verifyAttestation,
  );
  return { ...receipt, name, provenanceDigest };
}

export async function stageBuilds(temp, previous, current, verifyAttestation) {
  requirePair(previous, current);
  const input = join(temp, "previous-validation");
  const a = await verify(input, previous, verifyAttestation);
  const b = await verify(
    join(temp, "validation-assets"),
    current,
    verifyAttestation,
  );
  assert.notEqual(a.digest, b.digest);
  assert.notEqual(a.provenanceDigest, b.provenanceDigest);

  // B stays in the ordinary verified transfer. Only A's archive and proof
  // accompany the receipt into a separate directory in the disposable guest.
  const output = join(temp, "https-predecessor");
  await mkdir(output);
  for (const file of [a.name, proof])
    await rename(join(input, file), join(output, file));
  const receipt = {
    sourceRef,
    workflowRef,
    prerequisitesOnly: true,
    published: false,
    qualified: false,
    previous: { ...previous, ...a },
    current: { ...current, ...b },
  };
  await writeFile(join(output, "builds.json"), JSON.stringify(receipt) + "\n", {
    flag: "wx",
  });
  return receipt;
}

if (isMainModule(import.meta.url)) {
  const env = process.env;
  assert.equal(env.RUNNER_ENVIRONMENT, "github-hosted");
  assert.equal(env.GITHUB_EVENT_NAME, "workflow_dispatch");
  assert.equal(env.GITHUB_WORKFLOW_REF, workflowRef);
  assert.equal(env.GITHUB_REF, sourceRef);
  const git = (...args) => command("git", ...args);
  const commit = git("rev-parse", "HEAD");
  assert.equal(commit, env.GITHUB_SHA);
  const parent = git("rev-parse", "HEAD^1");
  assert.equal(
    git("rev-parse", "HEAD:" + workflow),
    git("rev-parse", "HEAD^1:" + workflow),
  );
  const runId = positive(Number(env.GITHUB_RUN_ID));
  if (process.argv[2] === "select") {
    const pin = selectPredecessor(parent, {
      runId,
      runNumber: Number(env.GITHUB_RUN_NUMBER),
    });
    await appendFile(
      env.GITHUB_OUTPUT,
      `run=${pin.runId}\nartifact=${pin.artifactId}\npin=${JSON.stringify(pin)}\n`,
    );
  } else {
    assert.equal(process.argv[2], "stage");
    const pin = JSON.parse(env.PREDECESSOR);
    assert.equal(pin.commit, parent);
    const source = (ref) => {
      const bytes = execFileSync("git", ["show", ref + ":package.json"], {
        timeout: 30000,
        maxBuffer: 64 * 1024,
        stdio: ["ignore", "pipe", "inherit"],
      });
      return {
        version: JSON.parse(bytes).version,
        packageDigest: sha256(bytes),
      };
    };
    const receipt = await stageBuilds(
      env.RUNNER_TEMP,
      { ...pin, ...source(parent) },
      {
        runId,
        attempt: positive(Number(env.GITHUB_RUN_ATTEMPT)),
        commit,
        ...source(commit),
      },
    );
    // Bind the first-parent selection independently of the downloaded files.
    await appendFile(
      env.GITHUB_OUTPUT,
      `digest=${sha256(JSON.stringify(receipt) + "\n")}\n`,
    );
    console.log("https-builds", JSON.stringify(receipt));
  }
}
