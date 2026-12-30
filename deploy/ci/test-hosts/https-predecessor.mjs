// Consume only the in-process result of verifyTransitionBuilds' finalizer.
// These continuity checks cannot authenticate a receipt or a caller.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { lstat, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { validateReleaseArchive } from "../../scripts/release-archive.mjs";
import {
  buildFileDigest,
  buildTreeDigest,
} from "../../scripts/release-build-digest.mjs";
import {
  assertApplicationUpdatePath,
  serverArchive,
  serverDirectory,
} from "../../scripts/release-build-policy.mjs";
import { compareReleaseVersions } from "../../scripts/release-version.mjs";
import { updaterEnvelope } from "../../scripts/updater-slots.mjs";
import { expectedUpdater } from "../../scripts/updater-status.mjs";
import {
  readUpdateBuildPolicy,
  transitionBaselineTag,
  updateTransitionTag,
} from "../update-baseline.mjs";

const ref = "refs/heads/test/v1.13-hosts";
const flags = { prerequisitesOnly: true, published: false, qualified: false };

async function privateDirectory(path) {
  const info = await lstat(path);
  assert(
    info.isDirectory() &&
      info.uid === process.getuid() &&
      (info.mode & 0o7777) === 0o700,
  );
  assert.equal(await realpath(path), path);
}

async function pinned(path, digest, maximum) {
  const info = await lstat(path);
  assert(
    info.isFile() &&
      info.nlink === 1 &&
      info.uid === process.getuid() &&
      !(info.mode & 0o022) &&
      info.size > 0 &&
      info.size <= maximum,
  );
  assert.equal(await realpath(path), path);
  assert.equal("sha256:" + (await buildFileDigest(path)), digest);
}

async function inputs(root, target, pair) {
  const { previous, current } = pair;
  assert.deepEqual(pair, { ...flags, previous, current });
  assert(
    Object.isFrozen(pair) &&
      Object.isFrozen(previous) &&
      Object.isFrozen(current),
  );
  assert.notEqual(previous.commit, current.commit);
  assert(compareReleaseVersions(previous.version, current.version) < 0);
  const directory = join(root, "https-predecessor");
  await privateDirectory(root);
  await privateDirectory(directory);
  for (const key of ["digest", "provenanceDigest", "packageDigest"])
    assert.notEqual(previous[key], current[key]);
  for (const pin of [previous, current]) {
    const a = pin === previous;
    assert.match(pin.version, /^1\.13\.0-rc\.[1-9]\d*$/);
    assert.match(pin.commit, /^[a-f0-9]{40}$/);
    for (const digest of [pin.digest, pin.provenanceDigest, pin.packageDigest])
      assert.match(digest, /^sha256:[a-f0-9]{64}$/);
    const expected = {
      version: pin.version,
      tag: "v" + pin.version,
      commit: pin.commit,
      sourceRef: ref,
      digest: pin.digest,
      artifact: join(a ? directory : root, serverArchive(pin.version)),
      attestationBundle: a
        ? join(directory, "PROVENANCE.jsonl")
        : join(root, "candidate-attestation.jsonl"),
    };
    assert.deepEqual(pin, {
      ...expected,
      provenanceDigest: pin.provenanceDigest,
      packageDigest: pin.packageDigest,
    });
    await pinned(pin.artifact, pin.digest, 1024 ** 3);
    await pinned(pin.attestationBundle, pin.provenanceDigest, 8 * 1024 ** 2);
    if (!a) {
      assert.deepEqual(target, {
        ...expected,
        source: join(root, serverDirectory(pin.version)),
      });
      await pinned(
        join(target.source, "package.json"),
        pin.packageDigest,
        65536,
      );
    }
  }
}

async function metadata(pin, source, fromTag) {
  await pinned(join(source, "package.json"), pin.packageDigest, 65536);
  const pkg = JSON.parse(await readFile(join(source, "package.json"), "utf8"));
  const [manifest, policy] = await readUpdateBuildPolicy(source);
  assert(
    manifest.validationOnly === true &&
      manifest.schemaVersion === 1 &&
      manifest.repository === "n624-dev/latex-renderer" &&
      manifest.provenance === "github-artifact-attestation" &&
      manifest.requiredNodeMajor === 24 &&
      manifest.validatedCandidateTag === null &&
      manifest.rollbackCompatible === false &&
      manifest.version === pin.version &&
      manifest.tag === pin.tag &&
      manifest.commit === pin.commit &&
      pkg.version === pin.version &&
      /^pnpm@\d+\.\d+\.\d+$/.test(pkg.packageManager) &&
      pkg.packageManager === manifest.packageManager,
  );
  assert.equal(
    updateTransitionTag("transition", fromTag, manifest, policy),
    null,
  );
  assertApplicationUpdatePath(manifest, fromTag.slice(1));
  return manifest;
}

export async function withStagedPredecessor(
  { root, target, httpsBuilds, maintenance },
  installA,
  inspect,
) {
  const check = () => inputs(root, target, httpsBuilds);
  await check();
  const { previous, current } = httpsBuilds;
  const topLevel = serverDirectory(previous.version);
  const work = await mkdtemp(join(root, "serving-a-"));
  try {
    await validateReleaseArchive({
      bundle: previous.artifact,
      topLevel,
      maxEntries: 50000,
      maxExpandedBytes: 2 * 1024 ** 3,
      maxExpandedFileBytes: 256 * 1024 ** 2,
    });
    execFileSync(
      "/usr/bin/tar",
      [
        "-xzf",
        previous.artifact,
        "--no-same-owner",
        "--no-same-permissions",
        "-C",
        work,
      ],
      { env: { PATH: "/usr/bin:/bin" }, stdio: "ignore", timeout: 120000 },
    );
    const source = join(work, topLevel);
    const a = Object.freeze({ ...previous, source });
    await metadata(a, source, transitionBaselineTag("earliest"));
    const candidate = await metadata(current, target.source, a.tag);
    const envelope = await updaterEnvelope(source, a);
    for (const path of [
      "package.json",
      "deploy/scripts/update-manager.mjs",
      "deploy/scripts/update-manager-helper.mjs",
      "deploy/scripts/updater-slot-entry.mjs",
    ])
      assert(Object.hasOwn(envelope.files, path));
    const bytes = await readFile(join(source, ".latex-renderer-updater.json"));
    assert(bytes.equals(Buffer.from(JSON.stringify(envelope) + "\n")));
    const tree = await buildTreeDigest(source);
    const recheck = async () => {
      await check();
      assert.deepEqual(
        await metadata(current, target.source, a.tag),
        candidate,
      );
      assert.equal(await buildTreeDigest(source), tree);
    };
    await maintenance.pause();
    await recheck();
    let retained;
    try {
      retained = await installA(a);
    } finally {
      // Deployment can start new timers, even on a failed hop. The outer
      // driver restores triggers after the entire supervised exercise.
      await maintenance.pause();
    }
    await recheck();
    const result = await inspect(a, expectedUpdater(envelope).slotId, retained);
    await recheck();
    return result;
  } finally {
    await rm(work, { recursive: true });
  }
}
