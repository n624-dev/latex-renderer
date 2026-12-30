import { isDeepStrictEqual } from "node:util";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, lstatSync } from "node:fs";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

// Expected F1 metadata shared with the independent restricted inspection.
export function fixtureInspection(name, families, original) {
  return {
    filename: name,
    original,
    output: original,
    unpack: null,
    faces: families.map((family, index) => ({
      index,
      family,
      postScriptName: family + "-Regular",
      style: "Regular",
      version: "Version 1.0",
      width: 5,
      weight: 400,
      slant: "upright",
      fsType: 0,
      math: false,
      verticalMetrics: false,
      outlines: name === "Features.otf" ? "cff" : "truetype",
      colorTables: name === "Colour.ttf" ? ["COLR"] : [],
      variable: name === "Axis.ttf",
      ...(name === "Axis.ttf" && {
        axes: [{ tag: "wght", min: 400, default: 400, max: 900 }],
      }),
    })),
  };
}

export const scratch = "/var/lib/font-test/";
export const storageRoot = scratch + "data/storage";
export function requireCleanJournal() {
  for (const suffix of ["", ".new"])
    assert.equal(
      lstatSync(storageRoot + "/.font-inspection" + suffix, {
        throwIfNoEntry: false,
      }),
      undefined,
    );
}

export function packRecipe(images, runtime) {
  const tools = [
    runtime.image,
    runtime.loadProbeSha256,
    images.nodeSha256,
    images.readerSha256,
    images.parserSha256,
    images.workerSha256,
    images.seccompSha256,
    runtime.packLoadSha256,
    runtime.packCacheSha256,
    runtime.recoverySha256,
  ];
  assert.match(tools[0], /^sha256:[a-f0-9]{64}$/);
  for (const value of tools.slice(1)) assert.match(value, /^[a-f0-9]{64}$/);
  return hash(
    JSON.stringify(["guest-b14-v1", "lualatex", 10000, 10000, 60000, ...tools]),
  );
}

// Resolve fixtures relative to each checkout, never from a Worker result.
export function packApproval(images, runtime) {
  assert.match(runtime.imagesSha256, /^[a-f0-9]{64}$/);
  const target = {
    runtimeDigest: runtime.image,
    engine: "lualatex",
    recipeSha256: packRecipe(images, runtime),
  };
  const inspections = [
    ["Pair.ttc", ["ProofTTCFirst", "ProofTTCSecond"]],
    ["Features.otf", ["ProofFeatures"]],
  ].map(([name, families]) => {
    const bytes = readFileSync("tests/fixtures/managed-fonts/" + name);
    return fixtureInspection(name, families, {
      size: bytes.length,
      sha256: hash(bytes),
    });
  });
  // Bind the caller challenge to this run, attempt, checkout and architecture.
  const challenge = hash("guest-b14-challenge-v1\0" + runtime.imagesSha256);
  const inputSha256 = hash(
    JSON.stringify({ ...target, inspections, challenge }),
  );
  return {
    target,
    inspections,
    challenge,
    inputSha256,
    imagesSha256: runtime.imagesSha256,
  };
}

export function checkLuaGroups(cache, originals) {
  let offset = 0;
  for (const original of originals) {
    assert(offset + 36 <= cache.length);
    assert.equal(
      cache.subarray(offset, offset + 32).toString("hex"),
      original.sha256,
    );
    const length = cache.readUInt32BE(offset + 32);
    assert(length > 0);
    offset += 36 + length;
  }
  assert.equal(offset, cache.length);
}

export function verifyPackLoad(approval, receipt) {
  const { target, inspections, inputSha256, imagesSha256 } = approval;
  const { size, sha256 } = receipt.cache;
  assert(
    Number.isSafeInteger(size) &&
      size >= 37 * inspections.length &&
      size <= 32 * 1024 ** 2,
  );
  assert.match(sha256, /^[a-f0-9]{64}$/);
  const expected = {
    approval: "fixture-only",
    ...target,
    imagesSha256,
    inputSha256,
    originals: inspections.map(({ original }) => original),
    loaded: inspections.flatMap(({ output, faces }) =>
      faces.map(({ index }) => ({ sha256: output.sha256, faceIndex: index })),
    ),
    cache: { size, sha256 },
    removed: true,
  };
  // Reject unexpected fields without printing private inputs in a diff.
  assert(
    isDeepStrictEqual(receipt, { ...expected, measured: expected.cache }),
    "Invalid B14 guest evidence",
  );
  return expected;
}
