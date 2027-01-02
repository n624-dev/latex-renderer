// Only the disposable transition driver calls this, after its sealed run/boot
// marker check. Never load code from either transfer to verify the pair.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { verifyCiValidationArtifact } from "../../scripts/ci-release-artifact.mjs";
import { githubCliEnvironment, upstream } from "../../scripts/github-cli.mjs";
import {
  serverArchive,
  serverAsset,
  serverDirectory,
} from "../../scripts/release-build-policy.mjs";
import { buildFileDigest } from "../../scripts/release-build-digest.mjs";
import {
  copyAsCaller,
  stageCandidateArchive,
} from "../installed-update-apply.mjs";
import {
  archiveDigest,
  bounded,
  positive,
  proof,
  proofDigest,
  repository,
  requirePair,
  sha256,
  sourceRef,
  workflowRef,
} from "../https-builds-policy.mjs";

const digestPattern = /^sha256:[a-f0-9]{64}$/;
const flags = { prerequisitesOnly: true, published: false, qualified: false };

// Only public identities cross the restart. Each phase must build its own
// private, verified handoff even when the saved identities match.
export function servingBinding(pair, env) {
  if (env.HTTPS_PREDECESSOR_GUEST !== "true") return undefined;
  const { previous, current } = pair;
  assert.deepEqual(pair, { ...flags, previous, current });
  assert(
    Object.isFrozen(pair) &&
      Object.isFrozen(previous) &&
      Object.isFrozen(current),
  );
  assert.equal(current.commit, env.GITHUB_SHA);
  return {
    run: env.GITHUB_RUN_ID + "/" + env.GITHUB_RUN_ATTEMPT,
    transfer: env.HTTPS_PREDECESSOR_ID,
    receipt: env.HTTPS_BUILDS_DIGEST,
    previous: {
      tag: previous.tag,
      commit: previous.commit,
      digest: previous.digest,
    },
    current: {
      tag: current.tag,
      commit: current.commit,
      digest: current.digest,
    },
    ...flags,
  };
}

export async function requireRegularVerifier() {
  const path = "/usr/local/bin/gh";
  const info = await lstat(path);
  assert(
    info.isFile() &&
      info.uid === 0 &&
      info.gid === 0 &&
      (info.mode & 0o7777) === 0o755,
  );
  const digest = await buildFileDigest(path);
  assert.equal(digest, upstream.get(process.arch));
  return digest;
}

function checkBuild(build, extra = []) {
  assert.deepEqual(
    Object.keys(build).sort(),
    [
      "runId",
      "attempt",
      "commit",
      "version",
      "tag",
      "name",
      "digest",
      "provenanceDigest",
      "packageDigest",
      ...extra,
    ].sort(),
  );
  positive(build.runId);
  positive(build.attempt);
  assert.match(build.commit, /^[a-f0-9]{40}$/);
  assert.equal(build.tag, "v" + build.version);
  assert.equal(build.name, serverArchive(build.version));
  for (const digest of [
    build.digest,
    build.provenanceDigest,
    build.packageDigest,
  ])
    assert.match(digest, digestPattern);
}

async function readSelection(directory, candidate, env) {
  const bytes = await bounded(join(directory, "builds.json"), 4096);
  // The separate job output pins the runner's HEAD^1, both Git package blobs
  // and the exact verified files. Never infer A from a filename or listing.
  assert.equal(sha256(bytes), env.HTTPS_BUILDS_DIGEST);
  const receipt = JSON.parse(bytes);
  assert(bytes.equals(Buffer.from(JSON.stringify(receipt) + "\n")));
  const { previous, current } = receipt;
  assert.deepEqual(receipt, {
    sourceRef,
    workflowRef,
    ...flags,
    previous,
    current,
  });
  requirePair(previous, current);
  checkBuild(previous, ["artifactId", "artifactDigest"]);
  checkBuild(current);
  positive(previous.artifactId);
  assert.match(previous.artifactDigest, digestPattern);
  assert.notEqual(previous.digest, current.digest);
  assert.notEqual(previous.provenanceDigest, current.provenanceDigest);
  assert.equal(String(current.runId), env.GITHUB_RUN_ID);
  assert.equal(String(current.attempt), env.GITHUB_RUN_ATTEMPT);
  assert.equal(current.commit, env.GITHUB_SHA);
  assert.equal(current.commit, candidate.commit);
  assert.equal(current.tag, candidate.tag);
  assert.equal(current.digest, candidate.digest);
  assert.equal(candidate.sourceRef, sourceRef);
  return receipt;
}

async function requireArchive(path) {
  const file = await lstat(path);
  assert(
    file.isFile() &&
      file.nlink === 1 &&
      file.size > 0 &&
      file.size <= 1024 ** 3,
  );
}

// Only gh verifying B has populated this new private cache. Keep its two
// default TUF repositories fixed. Never discover roots by scanning the host.
async function cachedRoot(directory) {
  async function read(name) {
    const path = join(directory, name);
    assert.equal(await realpath(path), path);
    const info = await lstat(path);
    assert(info.uid === process.getuid() && !(info.mode & 0o022));
    return bounded(path, 1024 ** 2);
  }
  let expires = Infinity;
  async function metadata(role) {
    const { signed } = JSON.parse(await read(role + ".json"));
    assert.equal(signed._type, role);
    positive(signed.version);
    assert.equal(typeof signed.expires, "string");
    expires = Math.min(expires, Date.parse(signed.expires));
    return signed;
  }
  await metadata("root");
  const timestamp = await metadata("timestamp");
  const snapshot = await metadata("snapshot");
  const targets = await metadata("targets");
  assert.equal(timestamp.meta["snapshot.json"].version, snapshot.version);
  assert.equal(snapshot.meta["targets.json"].version, targets.version);
  const pin = targets.targets["trusted_root.json"];
  const bytes = await read("targets/trusted_root.json");
  assert.equal(bytes.length, pin.length);
  assert.equal(sha256(bytes), "sha256:" + pin.hashes.sha256);
  const root = JSON.parse(bytes);
  assert.equal(
    root.mediaType,
    "application/vnd.dev.sigstore.trustedroot+json;version=0.1",
  );
  return { line: JSON.stringify(root), expires };
}

// Never attach a cause. Child errors contain argv and both streams, and
// parser errors can quote private data. Only fixed categories may escape.
function verificationFailure(offline, kind) {
  return new Error(`HTTPS build ${offline ? "A" : "B"} failed (${kind})`);
}

async function offlineTrust(state, env) {
  const directory = join(env.XDG_CACHE_HOME, "gh/.sigstore/root");
  const path = join(state, "trusted_root.jsonl");
  try {
    const github = await cachedRoot(join(directory, "tuf-repo.github.com"));
    const publicGood = await cachedRoot(
      join(directory, "tuf-repo-cdn.sigstore.dev"),
    );
    assert.notEqual(github.line, publicGood.line);
    await writeFile(path, github.line + "\n" + publicGood.line + "\n", {
      mode: 0o600,
      flag: "wx",
    });
    return { path, expires: Math.min(github.expires, publicGood.expires) };
  } catch (error) {
    throw verificationFailure(
      true,
      error?.code === "ENOENT" ? "cache-missing" : "cache-invalid",
    );
  }
}

function failureKind(error) {
  const stderr = String(error?.stderr ?? "");
  if (error?.code === "ETIMEDOUT") return "timeout";
  if (/^unshare:/m.test(stderr)) return "namespace";
  if (/network is unreachable|dial tcp|no such host/i.test(stderr))
    return "network";
  if (/trusted root|TUF|expired/i.test(stderr)) return "trust";
  return "verification";
}

export async function guestVerifier(root, run) {
  const execute = run ?? execFileSync;
  const state = await mkdtemp(join(root, "verifier-"));
  const env = await githubCliEnvironment(state);
  env.GH_NO_UPDATE_NOTIFIER = "1";
  return async function verifyStatement(args, offline) {
    const command = ["/usr/local/bin/gh", ...args, "--format", "json"];
    const trust = offline ? await offlineTrust(state, env) : undefined;
    if (trust) {
      command.unshift("/usr/bin/unshare", "--net", "--");
      command.push("--custom-trusted-root", trust.path);
    }
    const checkExpiry = () => {
      if (trust && !(Date.now() < trust.expires))
        throw verificationFailure(true, "cache-expired");
    };
    checkExpiry();
    let output;
    try {
      output = execute(command[0], command.slice(1), {
        env,
        cwd: env.HOME,
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 120_000,
        maxBuffer: 8 * 1024 ** 2,
      });
    } catch (error) {
      throw verificationFailure(offline, failureKind(error));
    }
    checkExpiry();
    try {
      return JSON.parse(output);
    } catch {
      throw verificationFailure(offline, "output");
    }
  };
}

function checkStatement(results, build) {
  assert(Array.isArray(results) && results.length === 1);
  const { statement } = results[0].verificationResult;
  assert.equal(statement.predicateType, "https://slsa.dev/provenance/v1");
  const { builder, metadata } = statement.predicate.runDetails;
  assert.equal(builder.id, "https://github.com/" + workflowRef);
  assert.equal(
    metadata.invocationId,
    `https://github.com/${repository}/actions/runs/${build.runId}/attempts/${build.attempt}`,
  );
  const subject = serverAsset(statement.subject, build.name);
  assert(subject && subject.digest.sha256 === build.digest.slice(7));
}

async function verifyBuild(
  build,
  artifact,
  attestationBundle,
  offline,
  verify,
) {
  const pin = {
    artifact,
    attestationBundle,
    sourceRef,
    commit: build.commit,
    tag: build.tag,
    digest: build.digest,
  };
  assert.equal(await proofDigest(attestationBundle), build.provenanceDigest);
  await verifyCiValidationArtifact(pin, async (args) => {
    const results = await verify(args, offline);
    try {
      checkStatement(results, build);
    } catch {
      throw verificationFailure(offline, "statement");
    }
  });
  // The frozen verifier has checked signature, archive layout, validation
  // manifest and package manager. Also require the exact committed package.
  const pkg = execFileSync(
    "/usr/bin/tar",
    ["-xOzf", artifact, serverDirectory(build.version) + "/package.json"],
    {
      timeout: 30_000,
      maxBuffer: 64 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    },
  );
  assert.equal(sha256(pkg), build.packageDigest);
  return Object.freeze({
    ...pin,
    version: build.version,
    packageDigest: build.packageDigest,
    provenanceDigest: build.provenanceDigest,
  });
}

export async function verifyGuestBuilds(
  { root, assets, candidate, env },
  verify,
) {
  assert(
    env.GITHUB_ACTIONS === "true" &&
      env.RUNNER_ENVIRONMENT === "github-hosted" &&
      env.GITHUB_WORKFLOW_REF === workflowRef &&
      env.CI_UPDATE_BASELINE === "transition" &&
      env.TRANSITION_BASELINE === "earliest" &&
      env.TRANSITION_MODE === "classic" &&
      ["pause", "apply"].includes(env.TRANSITION_PHASE) &&
      env.INGRESS_REHEARSAL === "true" &&
      env.HOSTNAME_ACCEPTANCE === "false" &&
      env.HOST_LABEL === "debian" &&
      ["amd64", "arm64"].includes(env.CI_ARCHITECTURE),
  );
  assert.match(env.HTTPS_PREDECESSOR_ID, /^[1-9]\d*$/);
  const directory = join(assets, "https-predecessor");
  for (const path of [assets, directory, root])
    assert.equal(await realpath(path), path);
  const { previous: a, current: b } = await readSelection(
    directory,
    candidate,
    env,
  );
  assert.deepEqual(
    (await readdir(directory)).sort(),
    [a.name, proof, "builds.json"].sort(),
  );
  const allowed = new Set([
    b.name,
    proof,
    "SHA256SUMS",
    "https-predecessor",
    "checkout.tar.gz",
    "node24",
    "ci-github.crt",
    `latex-renderer-client-${b.version}.zip`,
    `latex-renderer-local-${b.version}.mcpb`,
  ]);
  assert((await readdir(assets)).every((name) => allowed.has(name)));
  await requireArchive(join(assets, b.name));
  assert.equal(await proofDigest(join(assets, proof)), b.provenanceDigest);
  assert.equal(await archiveDigest(assets, b.name), b.digest);
  assert.equal(candidate.artifact, join(root, b.name));
  assert.equal(
    candidate.attestationBundle,
    join(root, "candidate-attestation.jsonl"),
  );
  const input = join(directory, a.name);
  await requireArchive(input);
  assert.equal(await proofDigest(join(directory, proof)), a.provenanceDigest);
  const stage = join(root, "https-predecessor");
  await mkdir(stage, { mode: 0o700 });
  const archive = await stageCandidateArchive(stage, input, a.tag);
  const bundle = join(stage, proof);
  await copyAsCaller(join(directory, proof), bundle);
  verify ??= await guestVerifier(root);
  const current = await verifyBuild(
    b,
    candidate.artifact,
    candidate.attestationBundle,
    false,
    verify,
  );
  const previous = await verifyBuild(a, archive, bundle, true, verify);
  const recheck = async (pin) => {
    await requireArchive(pin.artifact);
    assert.equal("sha256:" + (await buildFileDigest(pin.artifact)), pin.digest);
    assert.equal(
      await proofDigest(pin.attestationBundle),
      pin.provenanceDigest,
    );
  };
  await recheck(current);
  await recheck(previous);

  // Keep the two private inputs separate from the installed target. They
  // expire with this phase's staging directory, including on failure.
  const source = join(root, serverDirectory(b.version));
  const expected = { ...candidate, version: b.version, source };
  return async (target) => {
    assert.equal(await realpath(source), source);
    assert.deepEqual(target, expected);
    assert.equal(
      sha256(await bounded(join(source, "package.json"), 64 * 1024)),
      b.packageDigest,
    );
    await recheck(previous);
    await recheck(current);
    return Object.freeze({ ...flags, previous, current });
  };
}

export async function verifyTransitionBuilds(
  root,
  candidate,
  input,
  proofInput,
) {
  const env = process.env;
  assert(process.getuid() === 0 && (await lstat("/.dockerenv")).isFile());
  assert.match(await readFile("/etc/os-release", "utf8"), /^ID=debian$/m);
  assert.equal(
    env.CI_ARCHITECTURE,
    process.arch === "x64" ? "amd64" : process.arch,
  );
  assert.equal(input, join("/assets", serverArchive(candidate.tag.slice(1))));
  assert.equal(proofInput, join("/assets", proof));
  if (env.HTTPS_PREDECESSOR_GUEST === "true") await requireRegularVerifier();
  const handoff = await verifyGuestBuilds({
    root,
    assets: "/assets",
    candidate,
    env,
  });
  return async (target) => {
    const pair = await handoff(target);
    console.log(
      "https-builds-guest",
      JSON.stringify({
        ...flags,
        phase: env.TRANSITION_PHASE,
        predecessorGuest: env.HTTPS_PREDECESSOR_GUEST === "true",
        architecture: env.CI_ARCHITECTURE,
        receipt: env.HTTPS_BUILDS_DIGEST,
        previous: pair.previous.digest,
        current: pair.current.digest,
      }),
    );
    return pair;
  };
}
