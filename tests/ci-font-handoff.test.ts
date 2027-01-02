import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import {
  fixtureAdmission,
  prepareArchiveHandoff,
  prepareHandoff,
  verifyHandoff,
} from "../deploy/ci/test-hosts/font-handoff-proof.mjs";
import { verifyHandoffResult } from "../deploy/ci/test-hosts/font-images.mjs";
import { fontSupplyReviewSchema } from "../packages/contracts/src/font-supply.js";
import { bindFontSupply } from "../packages/database/src/font-handoff.js";
import { defined } from "./helpers/assert-defined.js";
import { identity, wrapFixture } from "./helpers/web-font.js";

const axis = readFileSync("tests/fixtures/managed-fonts/Axis.ttf");
const image = "sha256:" + "a".repeat(64);
const decoder = {
  name: "woff2-reader",
  version: "1",
  snapshot: "20261224T235959Z",
  libwoff1: "1.0-1",
  libbrotli1: "2.0-2",
  sha256: "b".repeat(64),
};
const images = {
  candidate: { image },
  daemon: "exclusive",
  node: process.versions.node,
  decoder,
};
const glyphs = [{ index: 0, count: 7, cmapSha256: "c".repeat(64) }];
const output = identity(axis);
const options = {
  node: process.versions.node,
  format: "woff2",
  codec: "brotli",
  codecVersion: process.versions.brotli,
  transforms: "glyf+loca+hmtx",
  decoder,
};
const woff = wrapFixture(axis, "woff");
const transformed = wrapFixture(axis, "woff2", false, "both");
const both = {
  image,
  options,
  original: identity(transformed),
  output,
  glyphs,
};
const references = {
  woff: {
    image,
    original: identity(woff),
    input: woff.toString("base64"),
    output,
    recipe: JSON.stringify({
      node: process.versions.node,
      format: "woff",
      codec: "zlib",
      codecVersion: process.versions.zlib,
      transforms: "none",
    }),
    responseSha256: "d".repeat(64),
    glyphs,
  },
  woff2: {
    image,
    original: both.original,
    input: transformed.toString("base64"),
    output,
    recipe: JSON.stringify(options),
    responseSha256: "e".repeat(64),
    glyphs,
  },
};

it("issues fresh, independently readable guest reviews for just the two direct fixtures", () => {
  const cases = prepareHandoff(images, axis, both, references);
  expect(cases).toHaveLength(2);
  const ids = new Set<string>();
  for (const [i, format] of (["woff", "woff2"] as const).entries()) {
    const item = defined(cases[i]);
    const api = fontSupplyReviewSchema.parse(item.review);
    expect(api).toEqual(item.review);
    const worker = structuredClone(api);
    const { admission, claims } = fixtureAdmission(worker);
    const current = bindFontSupply(admission.current);
    expect(current.header).toEqual(bindFontSupply(() => api).header);
    expect(() => admission.claim("other")).toThrow();
    expect(admission.claim(worker.claimId)).toBe(true);
    current.check();
    expect(admission.claim(worker.claimId)).toBe(false);
    expect(claims).toEqual([true, false]);
    expect(api.supply).toMatchObject({
      member: null,
      output,
      entry: {
        filename: "Axis." + format,
        original: references[format].original,
        license: {
          basis: "review",
          rights: { unpack: "allow", sharedUse: "deny" },
        },
        faces: [{ family: "ProofAxis" }],
        engines: ["lualatex"],
      },
    });
    expect(api.expiresAt - api.observedAt).toBe(120000);
    expect(item.expected.recipe).toEqual(
      identity(Buffer.from(references[format].recipe)),
    );
    expect(item.expected.receipt).toBe(
      [
        i + 1,
        format,
        references[format].original.size,
        references[format].original.sha256,
        process.versions.node,
        i ? process.versions.brotli : process.versions.zlib,
        "ttf",
        ...(i
          ? [
              options.transforms,
              decoder.snapshot,
              decoder.libwoff1,
              decoder.libbrotli1,
              decoder.sha256,
            ]
          : []),
        "7:" + "c".repeat(64),
      ].join(" "),
    );
    worker.userId = "other";
    expect(current.check).toThrow();
    expect(api.userId).toBe("owner");
    ids.add(api.claimId);
  }
  for (const item of prepareHandoff(images, axis, both, references))
    ids.add(item.review.claimId);
  expect(ids.size).toBe(4);
});

it("refuses missing or substituted B4 evidence before issuing the fixture approvals", () => {
  for (const bad of [
    { image: "other" },
    { options: { ...options, transforms: "glyf+loca" } },
    { options: { ...options, decoder: {} } },
    { glyphs: [] },
    { output: {} },
    { original: {} },
  ])
    expect(() =>
      prepareHandoff(images, axis, { ...both, ...bad }, references),
    ).toThrow();
  for (const format of ["woff", "woff2"] as const) {
    for (const bad of [
      undefined,
      { image: "other" },
      { input: "" },
      { recipe: "{}" },
      { output: {} },
      { responseSha256: "" },
      { glyphs: [] },
    ]) {
      expect(() =>
        prepareHandoff(images, axis, both, {
          ...references,
          [format]: bad && { ...references[format], ...bad },
        }),
      ).toThrow();
    }
  }
});

// Opaque even in the offline rehearsal. Only the guest reader opens archives.
const zip = Buffer.from("private fixture ZIP");
const debian = Buffer.from("private fixture Debian XZ");
const inputs = {
  zip: { image, input: zip.toString("base64") },
  debian: { image, input: debian.toString("base64") },
};
const receipts = {
  zip: {
    image,
    member: "fonts/Axis.woff2",
    artifact: identity(zip),
    original: both.original,
    output,
    options,
  },
  debian: {
    image,
    member: "usr/share/fonts/truetype/Axis.ttf",
    artifact: identity(debian),
    original: output,
    output,
    frameSha256: "f".repeat(64),
  },
};

function rehearsal() {
  const web = prepareHandoff(images, axis, both, references);
  const cases = [
    ...web,
    ...prepareArchiveHandoff(image, axis, both, web, receipts, inputs),
  ];
  const api = cases.map(({ expected }) => ({
    ...expected,
    replayRejected: true,
  }));
  const worker = ["woff", "woff2", "zip", "debian"].map((format) => ({
    format,
    claims: [true, false],
    removed: true,
  }));
  return { cases, api, worker };
}

it("binds independent archive reviews to the exact outer, member, output and exact metadata", () => {
  const { cases } = rehearsal();
  const reviews = cases.map(({ review }) =>
    fontSupplyReviewSchema.parse(review),
  );
  expect(new Set(reviews.map((r) => r.claimId)).size).toBe(4);
  expect(new Set(reviews.map((r) => r.reviewSha256)).size).toBe(4);
  for (const [index, format] of (["zip", "debian"] as const).entries()) {
    const api = defined(reviews[index + 2]);
    const receipt = receipts[format];
    expect(api.expiresAt - api.observedAt).toBe(120000);
    expect(api.supply).toMatchObject({
      member: receipt.member,
      output: receipt.output,
      entry: {
        original: receipt.original,
        source: {
          source: index ? "debian-main" : "github-releases",
          artifact: receipt.artifact,
        },
        license: { basis: "review" },
        faces: [{ family: "ProofAxis" }],
        engines: ["lualatex"],
      },
    });
    const worker = structuredClone(api);
    const { admission, claims } = fixtureAdmission(worker);
    const bound = bindFontSupply(admission.current);
    expect(bound.header).toEqual(bindFontSupply(() => api).header);
    expect(bound.kind).toBe("font-archive-v1");
    expect(bound.file).toEqual({
      ...receipt.artifact,
      filename: index ? "artifact.deb" : "artifact.zip",
    });
    expect(admission.claim(worker.claimId)).toBe(true);
    bound.check();
    expect(admission.claim(worker.claimId)).toBe(false);
    expect(claims).toEqual([true, false]);
    const rights = defined(worker.supply.entry.license).rights;
    const required = ["server", "unpack", "backup", "restore"] as const;
    for (const [key, decision] of Object.entries(rights))
      expect(decision).toBe(
        required.some((right) => right === key) ? "allow" : "deny",
      );
    for (const key of required) {
      rights[key] = "deny";
      expect(bound.check).toThrow();
      expect(() => bindFontSupply(admission.current)).not.toThrow();
      rights[key] = "allow";
    }
    worker.supply.member = "other.ttf";
    expect(bound.check).toThrow();
    expect(api.supply.member).toBe(receipt.member);
  }
});

it("rejects missing or substituted private inputs and mismatched B5 receipts before dispatch", () => {
  const web = prepareHandoff(images, axis, both, references);
  for (const format of ["zip", "debian"] as const) {
    for (const bad of [
      undefined,
      { image: "other" },
      { input: "" },
      { input: inputs[format].input + "!" },
    ])
      expect(() =>
        prepareArchiveHandoff(image, axis, both, web, receipts, {
          ...inputs,
          [format]: bad && { ...inputs[format], ...bad },
        }),
      ).toThrow();
    for (const bad of [
      undefined,
      { image: "other" },
      { member: "other" },
      { original: {} },
      { output: {} },
      { artifact: identity(axis) },
      { input: "private" },
    ])
      expect(() =>
        prepareArchiveHandoff(
          image,
          axis,
          both,
          web,
          {
            ...receipts,
            [format]: bad && { ...receipts[format], ...bad },
          },
          inputs,
        ),
      ).toThrow();
  }
});

it("requires both ordered results, exact bytes and one accepted and one denied claim each", () => {
  const { cases, api, worker } = rehearsal();
  const proof = verifyHandoff(cases, api, worker);
  expect(proof.web).toMatchObject(worker.slice(0, 2));
  expect(proof.archives).toMatchObject(worker.slice(2));
  const serialized = JSON.stringify(proof);
  for (const item of cases) {
    const review = fontSupplyReviewSchema.parse(item.review);
    for (const secret of [
      String(item.input),
      review.claimId,
      review.reviewSha256,
      review.operationId,
    ])
      expect(serialized).not.toContain(secret);
    if (review.supply.member)
      expect(serialized).not.toContain(review.supply.member);
  }
  const reject = (caller: unknown, reader: unknown) => {
    expect(() => {
      verifyHandoff(cases, caller, reader);
    }).toThrow();
  };
  for (const bad of [api.slice(1), api.toReversed(), [...api, ...api]])
    reject(bad, worker);
  for (const bad of [
    worker.slice(1),
    worker.toReversed(),
    [...worker, ...worker],
  ])
    reject(api, bad);
  for (const index of [0, 1, 2, 3]) {
    for (const change of [
      { status: "skipped" },
      { input: "private" },
      { source: "other" },
      { artifact: {} },
      { memberSha256: "" },
      { grants: ["unpack"] },
      { original: {} },
      { output: {} },
      { recipe: {} },
      { options: {} },
      { receipt: "" },
      { responseSha256: "" },
      { faces: [] },
      { glyphs: [] },
      { engines: [] },
      { replayRejected: false },
    ])
      reject(
        api.map((row, i) => (i === index ? { ...row, ...change } : row)),
        worker,
      );
    for (const change of [
      { claims: [] },
      { claims: [true] },
      { claims: [true, true] },
      { review: "private" },
      { removed: false },
    ])
      reject(
        api,
        worker.map((row, i) => (i === index ? { ...row, ...change } : row)),
      );
  }
  expect(() =>
    verifyHandoff(cases.slice(0, 2), api.slice(0, 2), worker.slice(0, 2)),
  ).toThrow();
});

it("matches the final image, accounts, B4 response and both B5 receipts to the same handoff", () => {
  const { cases, api, worker } = rehearsal();
  const context = {
    imagesSha256: "a".repeat(64),
    image,
    arch: "arm64",
    api: 123,
    worker: 321,
    gid: 123,
    handoff: "Axis.ttf",
  };
  const result = {
    ...context,
    transforms: [{}, both],
    archives: receipts,
    removed: true,
  };
  const proof = {
    ...context,
    approval: "fixture-only",
    ...verifyHandoff(cases, api, worker),
  };
  verifyHandoffResult(result, proof);
  for (const bad of [
    { image: "other" },
    { arch: "amd64" },
    { imagesSha256: "other" },
    { api: context.worker },
    { worker: context.api },
    { gid: 1 },
    { approval: "other" },
    { handoff: "Other.ttf" },
    { archives: [] },
    { web: [] },
  ])
    expect(() => {
      verifyHandoffResult(result, { ...proof, ...bad });
    }).toThrow();
  for (const bad of [
    { removed: false },
    { transforms: [{}, { ...both, glyphs: [] }] },
    {
      archives: {
        ...receipts,
        zip: { ...receipts.zip, artifact: identity(axis) },
      },
    },
    {
      archives: {
        ...receipts,
        debian: { ...receipts.debian, frameSha256: "a".repeat(64) },
      },
    },
  ])
    expect(() => {
      verifyHandoffResult({ ...result, ...bad }, proof);
    }).toThrow();
});

it("keeps the legacy upload and all compiled dispatches inside the same bounded guest phase", () => {
  const read = (file: string) =>
    readFileSync("deploy/ci/test-hosts/" + file, "utf8");
  const shell = read("font-guest.sh");
  let cursor = 0;
  for (const step of [
    "results/archives.json",
    "handoff_proof prepare",
    '135s runuser -u latex-renderer -- "${common[@]}" "$node" "$handoff" api',
    '< "$scratch/reviews.json" > "$scratch/api.json" &',
    '125s "${as_worker[@]}" "$handoff" worker',
    '< "$scratch/admissions.json" > "$scratch/worker.json"',
    'wait "$publisher"',
    "handoff_proof finish",
    'test -s "$proof/handoff.json"',
    '"$scratch/results/handoff-zip.json" "$scratch/results/handoff-debian.json"',
    "font-images.mjs runtime",
    "results/load.json",
    "font-images.mjs finish",
  ]) {
    const at = shell.indexOf(step, cursor);
    expect(at, step).toBeGreaterThanOrEqual(cursor);
    cursor = at + step.length;
  }
  const script = read("font-handoff.mjs");
  expect(script).toContain("/dist/font-supply-dispatch.js");
  expect(script).toContain("/dist/font-intake.js");
  expect(script).toMatch(/await store.upload\([\s\S]*await publish\(item\)/);
  expect(script).toContain("dispatchFontSupply(");
  expect(script).toContain(
    "const admission = { ...fixture, db, signal: shutdown };",
  );
  expect(script).toContain(
    "processFontRequest(db, config, pending, shutdown, admission)",
  );
  expect(script).toMatch(
    /processFontRequest\(db,[\s\S]*while \(\(await directory\.stat\(\)\)\.nlink !== 0\)[\s\S]*finally \{\s*await directory\.close\(\);[\s\S]*await complete\(await next\(review, count\), admission\)/,
  );
  expect(script).toContain('"font-archive-v1"');
  expect(script).toContain("images.archiveWorkerSha256");
  expect(script).toContain("images.archiveVerifierSha256");
  expect(script).toContain("AbortSignal.timeout(80000)");
  expect(script).not.toContain("inspectFontSupplyIsolated(");
  expect(script).not.toContain("inspectFontArchiveIsolated(");
});
