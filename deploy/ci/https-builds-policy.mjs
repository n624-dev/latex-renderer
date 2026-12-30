import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstat, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { serverAsset } from "../scripts/release-build-policy.mjs";
import {
  compareReleaseVersions,
  parseReleaseVersion,
} from "../scripts/release-version.mjs";

export const repository = "n624-dev/latex-renderer";
export const workflow = ".github/workflows/server-update-validation.yml";
export const branch = "test/v1.13-hosts";
export const sourceRef = "refs/heads/" + branch;
export const proof = "PROVENANCE.jsonl";

export const workflowRef = `${repository}/${workflow}@${sourceRef}`;
export const sha256 = (bytes) =>
  "sha256:" + createHash("sha256").update(bytes).digest("hex");

export function positive(value) {
  assert(
    Number.isSafeInteger(value) && value > 0,
    "Invalid Actions identifier",
  );
  return value;
}

export function requirePair(previous, current) {
  for (const { version } of [previous, current]) {
    const parsed = parseReleaseVersion(version);
    assert(
      parsed.major === 1 &&
        parsed.minor === 13 &&
        parsed.patch === 0 &&
        parsed.prerelease,
      "Expected a 1.13.0 RC",
    );
  }
  assert.notEqual(previous.commit, current.commit);
  assert.notEqual(previous.runId, current.runId);
  assert(
    compareReleaseVersions(previous.version, current.version) < 0,
    "Expected a newer RC",
  );
}

export async function bounded(path, limit) {
  const info = await lstat(path);
  assert(
    info.isFile() && info.nlink === 1 && info.size > 0 && info.size <= limit,
    "Invalid validation metadata",
  );
  return readFile(path);
}

export async function archiveDigest(root, name) {
  assert(
    serverAsset(await readdir(root, { withFileTypes: true }), name),
    "Expected one server archive",
  );
  const sums = await bounded(join(root, "SHA256SUMS"), 4096);
  const entries = sums
    .toString()
    .split("\n")
    .filter((line) => line.includes("latex-renderer-server-"));
  assert.equal(entries.length, 1);
  const digest = entries[0].slice(0, 64);
  assert.equal(entries[0], digest + "  " + name);
  return "sha256:" + digest;
}

export async function proofDigest(attestationBundle) {
  const bundle = await bounded(attestationBundle, 8 * 1024 ** 2);
  // The signer transfers one compact bundle for its three subjects.
  assert(
    !bundle.toString().replace(/\n$/, "").includes("\n"),
    "Ambiguous validation proof",
  );
  const value = JSON.parse(bundle);
  assert(value && typeof value === "object" && !Array.isArray(value));
  return sha256(bundle);
}
