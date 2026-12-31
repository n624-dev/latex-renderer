// Additional constraints on the in-process installA callback. These comparisons
// do not authenticate inputs. Only the installed verifier can admit the hop.
import assert from "node:assert/strict";
import { lstat, readFile, readlink, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { sameInode } from "../../scripts/mutation-lock.mjs";
import { compareReleaseVersions } from "../../scripts/release-version.mjs";
import {
  buildFileDigest,
  buildTreeDigest,
} from "../../scripts/release-build-digest.mjs";
import {
  serverArchive,
  serverDirectory,
} from "../../scripts/release-build-policy.mjs";
import { isHostRuntimeGeneration } from "../../scripts/host-runtime-generation.mjs";
import {
  readExpectedUpdater,
  requireTargetUpdater,
} from "../../scripts/updater-status.mjs";
import { proof, proofDigest, sourceRef } from "../https-builds-policy.mjs";
import { verifyControllerIdentity } from "../installed-update-apply.mjs";
import { requirePairGuest } from "./https-pair-guest.mjs";
import { verifyPackedTools } from "./https-pair.mjs";

// The legacy unit binds its private tool directory over /usr/local/bin.
// Resolve a mount-local name through the process root, never the guest alias.
export async function checkImageManagerNode(
  proc,
  tools,
  readTarget = (path) => readlink(path),
) {
  const expected = join(tools, "node");
  const exe = join(proc, "exe");
  const alias = "/usr/local/bin/node";
  const options = { bigint: true };
  const selected = await lstat(expected, options);
  assert(selected.isFile() && (await realpath(expected)) === expected);
  const target = await readTarget(exe);
  if (target === alias) {
    const mounted = join(proc, "root/usr/local/bin");
    assert(
      sameInode(await lstat(mounted, options), await lstat(tools, options)),
    );
    assert(sameInode(await lstat(join(mounted, "node"), options), selected));
  } else assert.equal(target, expected);
  assert(sameInode(await stat(exe, options), selected));
}

export function servingPackage(version, arch) {
  assert.match(version, /^1\.13\.0-rc\.[1-9]\d*$/);
  assert(["amd64", "arm64"].includes(arch));
  return (
    "/ci-native/n624-latex_" +
    version.replace("-rc.", "~rc.") +
    "_" +
    arch +
    ".deb"
  );
}

export async function checkServingPackage(info, stage) {
  assert(info.isFile() && info.nlink === 1);
  await stage("https-deb-owner");
  assert(info.uid === 0 && info.gid === 0);
  await stage("https-deb-mode");
  assert.equal(info.mode & 0o7777, 0o644);
}

export function requireBootstrapInputs(
  { root, target, httpsBuilds },
  a,
  env,
  architecture,
) {
  requirePairGuest(env, sourceRef, architecture);
  const { previous, current } = httpsBuilds;
  assert(
    env.HTTPS_PREDECESSOR_GUEST === "true" &&
      env.HOST_LABEL === "debian" &&
      env.CI_ARCHITECTURE === architecture &&
      env.GITHUB_SHA === current.commit &&
      Object.isFrozen(httpsBuilds) &&
      Object.isFrozen(previous) &&
      Object.isFrozen(current) &&
      Object.isFrozen(a),
  );
  assert.match(env.HTTPS_BUILDS_DIGEST, /^sha256:[a-f0-9]{64}$/);
  assert.match(env.GITHUB_RUN_ATTEMPT, /^[1-9]\d*$/);
  assert.match(env.HTTPS_PREDECESSOR_ID, /^[1-9]\d*$/);
  assert.deepEqual(httpsBuilds, {
    previous,
    current,
    prerequisitesOnly: true,
    published: false,
    qualified: false,
  });
  assert.deepEqual(a, { ...previous, source: a.source });
  const name = serverDirectory(previous.version);
  assert.match(
    a.source.slice(root.length),
    /^\/serving-a-[a-zA-Z0-9]{6}\/[^/]+$/,
  );
  assert(a.source.startsWith(root + "/") && a.source.endsWith("/" + name));
  const { packageDigest, provenanceDigest, ...pin } = current;
  assert.deepEqual(target, { ...pin, source: target.source });
  for (const build of [previous, current]) {
    assert.equal(build.sourceRef, sourceRef);
    assert.match(build.version, /^1\.13\.0-rc\.[1-9]\d*$/);
    assert.equal(build.tag, "v" + build.version);
  }
  assert(compareReleaseVersions(previous.version, current.version) < 0);
  assert.notEqual(previous.commit, current.commit);
  assert.notEqual(previous.digest, current.digest);
  assert.notEqual(previous.provenanceDigest, provenanceDigest);
  assert.notEqual(previous.packageDigest, packageDigest);
}

// Before allowing the public bootstrap to publish A's tools over preflight,
// require the same reviewed guard, verifier and dispatch in both inputs.
export async function checkPackagePolicy(server, target, a) {
  const read = (dir, name) => readFile(join(dir, name));
  const configuration = JSON.parse(
    await read(server, "deploy/scripts/preflight.json"),
  );
  assert.equal(configuration.version, target.version);
  const policy = await read(server, "node-runtime.json");
  for (const source of [a.source, target.source]) {
    assert((await read(source, "deploy/apt/node-runtime.json")).equals(policy));
    assert.deepEqual(
      JSON.parse(await read(source, ".latex-renderer-release.json"))
        .supportedNodeMajors,
      [24, 26],
    );
  }
  const tools = new Map();
  for (const name of [
    "privileged-runtime.py",
    "install-github-cli.py",
    "upgrade-updater.sh",
    "upgrade-updater.mjs",
    "prepare-legacy-upgrade.py",
    "managed-release.mjs",
    "release-attestation.mjs",
    "github-cli.mjs",
    "updater-slot-entry.mjs",
    "updater-activation.mjs",
    "updater-transport.mjs",
    "update-manager-helper-launcher.sh",
  ]) {
    const path = "deploy/scripts/" + name;
    const bytes = await read(server, path);
    for (const source of [a.source, target.source])
      assert(
        bytes.equals(await read(source, path)),
        "Incompatible bootstrap file " + name,
      );
    if (name.endsWith(".py")) tools.set(path, bytes);
  }
  const bundle = "deploy/scripts/host-tools.mjs";
  const envelope = JSON.parse(
    await read(a.source, ".latex-renderer-updater.json"),
  );
  verifyPackedTools(
    await read(a.source, bundle),
    envelope.files[bundle],
    tools,
  );
  const runtime = JSON.parse(policy);
  assert.match(runtime.version, /^26\./);
  return { policy: runtime, verifier: configuration.verifier };
}

export async function requireExactUpdater(from, a, slot, state) {
  const expected = await readExpectedUpdater(a.source);
  assert.equal(expected.version, a.version);
  assert.equal(expected.commit, a.commit);
  assert.equal(slot, expected.slotId);
  verifyControllerIdentity(state, from, slot, { expectedUpdater: a });
  assert(
    state.activeOperationId === null &&
      state.persistenceError === null &&
      state.updater.bootstrap === false,
  );
  assert.equal(state.policy.mode, "notify");
  await requireTargetUpdater(
    from.version,
    a.version,
    a.source,
    async () => state.updater,
  );
}

export async function checkTransfer(root, a) {
  const stage = join(root, "https-predecessor");
  assert.equal(a.artifact, join(stage, serverArchive(a.version)));
  assert.equal(a.attestationBundle, join(stage, proof));
  assert.equal("sha256:" + (await buildFileDigest(a.artifact)), a.digest);
  assert.equal(await proofDigest(a.attestationBundle), a.provenanceDigest);
}

export async function verifyGeneration(root, generation, inputs) {
  assert(isHostRuntimeGeneration(generation));
  assert.equal(
    generation,
    "node-" +
      inputs.policy.version +
      "-corepack-" +
      inputs.policy.corepack.version,
  );
  const path = join(root, generation);
  assert.equal(await realpath(path), path);
  assert.equal(await buildFileDigest(join(path, "bin/node")), inputs.node);
  assert.equal(await buildTreeDigest(join(path, "corepack")), inputs.corepack);
  assert.equal(await buildFileDigest(inputs.deb), inputs.digest);
}

// Check the pending trial before advancing confirmed. A path to equivalent
// bytes outside the selected generation is not a managed launcher.
export async function verifyTrial(root, bin, generation, inputs) {
  await verifyGeneration(root, generation, inputs);
  for (const [alias, relative] of [
    ["node", "bin/node"],
    ["corepack", "corepack/dist/corepack.js"],
  ]) {
    const path = join(bin, alias);
    assert.equal(await readlink(path), join(root, "active", relative));
    assert.equal(await realpath(path), join(root, generation, relative));
  }
  assert.equal(await readlink(join(root, "active")), generation);
  assert.equal(await readlink(join(root, "confirmed")), ".");
}

export function freshPoint(before, after, output, a) {
  const events = output
    .trim()
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line))
    .filter((event) => event.event === "update.recovery_verified");
  assert.equal(events.length, 1);
  const [point] = after;
  assert(
    point &&
      point.storageIncluded === true &&
      point.release.version === a.version &&
      point.release.commit === a.commit,
  );
  assert.match(point.id, /^rp-[0-9]{13}-[a-f0-9]{12}$/);
  assert.match(point.archive.sha256, /^[a-f0-9]{64}$/);
  assert.deepEqual(events[0], {
    event: "update.recovery_verified",
    id: point.id,
    bytes: point.archive.bytes,
  });
  assert(
    before.length > 0 &&
      before.every(
        (old) =>
          old.id !== point.id && old.archive.sha256 !== point.archive.sha256,
      ),
  );
  assert.deepEqual(after.slice(1), before);
  return { id: point.id, sha256: point.archive.sha256 };
}
