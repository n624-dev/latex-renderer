import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import {
  checkLuaGroups,
  packApproval,
  verifyPackLoad,
} from "../deploy/ci/test-hosts/font-load-proof.mjs";

const hash = (bytes: Buffer | string) =>
  createHash("sha256").update(bytes).digest("hex");
const images = {
  nodeSha256: hash("node"),
  readerSha256: hash("reader"),
  parserSha256: hash("parser"),
  workerSha256: hash("worker"),
  seccompSha256: hash("policy"),
};
const runtime = {
  image: "sha256:" + hash("runtime"),
  imagesSha256: hash("attempt"),
  loadProbeSha256: hash("probe"),
  packLoadSha256: hash("adapter"),
  recoverySha256: hash("lease"),
  packCacheSha256: hash("core"),
};
const approval = packApproval(images, runtime);
const originals = ["Pair.ttc", "Features.otf"].map((name) => {
  const bytes = readFileSync("tests/fixtures/managed-fonts/" + name);
  return { size: bytes.length, sha256: hash(bytes) };
});
const groups = originals.map(({ sha256 }) =>
  Buffer.concat([Buffer.from(sha256, "hex"), Buffer.from([0, 0, 0, 1, 42])]),
);
const bytes = Buffer.concat(groups);
const cache = { size: bytes.length, sha256: hash(bytes) };
const loaded = originals.flatMap(({ sha256 }, i) =>
  (i === 0 ? [0, 1] : [0]).map((faceIndex) => ({ sha256, faceIndex })),
);
const summary = {
  approval: "fixture-only",
  runtimeDigest: runtime.image,
  engine: "lualatex",
  imagesSha256: runtime.imagesSha256,
  recipeSha256: approval.target.recipeSha256,
  inputSha256: hash(
    JSON.stringify({
      ...approval.target,
      inspections: approval.inspections,
      challenge: approval.challenge,
    }),
  ),
  originals,
  loaded,
  cache,
  removed: true,
};
const receipt = { ...summary, measured: { ...cache } };

it("requires separate B14 evidence for the approved recipe, actual cache and all three ordered reloads", () => {
  expect(verifyPackLoad(approval, receipt)).toStrictEqual(summary);
  for (const bad of [
    undefined,
    {},
    ...Object.keys(receipt).map((key) => ({ ...receipt, [key]: undefined })),
    ...[
      { approval: "production" },
      { runtimeDigest: "sha256:" + hash("other") },
      { engine: "xelatex" },
      { imagesSha256: hash("other") },
      { recipeSha256: hash("other") },
      { inputSha256: hash("other") },
      { originals: originals.toReversed() },
      { loaded: loaded.toReversed() },
      { loaded: loaded.slice(1) },
      { loaded: loaded.map((face) => ({ ...face, faceIndex: 0 })) },
      { removed: false },
      { cache: { ...cache, size: cache.size + 1 } },
      { measured: { ...cache, sha256: hash("other") } },
      { bytes },
      { leaseId: "private" },
      { cache: { ...cache, bytes } },
    ].map((change) => ({ ...receipt, ...change })),
  ])
    expect(() => {
      verifyPackLoad(approval, bad);
    }).toThrow();
  for (const change of [
    { size: 0 },
    { size: 33554433 },
    { size: 74.5 },
    { sha256: "short" },
  ]) {
    const invalid = { ...cache, ...change };
    expect(() => {
      verifyPackLoad(approval, {
        ...receipt,
        cache: invalid,
        measured: invalid,
      });
    }).toThrow();
  }
});

it("binds the B14 recipe to the installed tools and the input to this run", () => {
  for (const key of Object.keys(images)) {
    expect(
      packApproval({ ...images, [key]: hash("changed") }, runtime).target
        .recipeSha256,
    ).not.toBe(summary.recipeSha256);
  }
  for (const key of Object.keys(runtime)) {
    const changed = packApproval(images, {
      ...runtime,
      [key]: (key === "image" ? "sha256:" : "") + hash("changed"),
    });
    expect(changed.inputSha256).not.toBe(summary.inputSha256);
    expect(() => {
      verifyPackLoad(changed, receipt);
    }).toThrow();
  }
  expect(() =>
    packApproval(images, { ...runtime, loadProbeSha256: undefined }),
  ).toThrow();
});

it("rejects swapped, empty, truncated and trailing Lua cache groups", () => {
  checkLuaGroups(bytes, originals);
  const empty = Buffer.from(bytes);
  empty.writeUInt32BE(0, 32);
  for (const bad of [
    Buffer.concat(groups.toReversed()),
    empty,
    bytes.subarray(0, -1),
    Buffer.concat([bytes, Buffer.alloc(1)]),
  ])
    expect(() => checkLuaGroups(bad, originals)).toThrow();
});

it("requires the B14 hook and checked result within the existing guest load suite", () => {
  const read = (path: string) => readFileSync(path, "utf8");
  expect(read("tests/font-load-restricted.test.ts")).toContain(
    "beforeAll(restrictedPackLoad, 90000)",
  );
  expect(read("deploy/ci/test-hosts/font-images.mjs")).toMatch(
    /const b14 = verifyPackLoad\([\s\S]*?result\("b14"\)[\s\S]*?loads,\s+b14,/,
  );
});
