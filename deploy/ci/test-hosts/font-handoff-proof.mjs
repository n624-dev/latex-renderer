import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { archiveExpectation, verifyArchives } from "./font-images.mjs";
import { isMainModule } from "../../scripts/is-main-module.mjs";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const blob = (bytes) => ({ size: bytes.length, sha256: hash(bytes) });
const webFormats = ["woff", "woff2"];
const archiveFormats = ["zip", "debian"];
const formats = [...webFormats, ...archiveFormats];
const digest = /^[a-f0-9]{64}$/;
const face = {
  index: 0,
  family: "ProofAxis",
  style: "Regular",
  postScriptName: "ProofAxis-Regular",
  weight: 400,
};

function fixtureReview(
  image,
  observedAt,
  {
    format,
    filename,
    source,
    member,
    artifact,
    original,
    output,
    recipe,
    responseSha256,
  },
) {
  // Grant only the fixture operation, independently of the reader results.
  const acquisition = member === null ? "deny" : "allow";
  const license = {
    basis: "review",
    licenseName: "fixture",
    licenseText: blob(Buffer.from("test\n")),
    copyright: "Axis fixture",
    reservedNames: [],
    documents: [],
    evidence: blob(Buffer.from("Guest inspection only: " + artifact.sha256)),
    rights: {
      unpack: "allow",
      server: acquisition,
      thirdPartyRender: "deny",
      privateUse: "deny",
      sharedUse: "deny",
      distributeOriginal: "deny",
      redistributeInPack: "deny",
      convert: "deny",
      modify: "deny",
      embedPdf: "deny",
      subsetPdf: "deny",
      deliverSvg: "deny",
      backup: acquisition,
      restore: acquisition,
    },
  };
  const supply = {
    member,
    output,
    entry: {
      filename,
      version: "1",
      license,
      original,
      source: {
        source,
        itemId: "fixture-axis",
        version: "1.0.0",
        artifact,
      },
      faces: [face],
      engines: ["lualatex"],
    },
  };
  return {
    userId: "owner",
    operationId: "fixture-" + format,
    claimId: randomUUID(),
    observedAt,
    expiresAt: observedAt + 120000,
    reviewSha256: hash(
      JSON.stringify(["fixture-only", image, supply, recipe, responseSha256]),
    ),
    supply,
  };
}

// The disposable guest plays the operation owner. Neither service can
// supply review fields through the slot. Never put this input in font-proof.
export function prepareHandoff(images, axis, both, references) {
  const image = images.candidate.image;
  assert.match(image, /^sha256:[a-f0-9]{64}$/);
  assert.equal(images.node, process.versions.node);
  assert.match(images.daemon, /^\S+$/);
  assert.equal(both.image, image);
  assert.equal(both.options.transforms, "glyf+loca+hmtx");
  assert.deepEqual(both.options.decoder, images.decoder);
  const [glyph] = both.glyphs;
  assert.match(glyph.cmapSha256, digest);
  assert.deepEqual(both.glyphs, [
    { index: 0, count: 7, cmapSha256: glyph.cmapSha256 },
  ]);
  const observedAt = Date.now();
  return webFormats.map((format) => {
    const { input, original, output, recipe, responseSha256, glyphs } =
      references[format];
    assert.equal(references[format].image, image);
    assert.deepEqual(blob(Buffer.from(input, "base64")), original);
    assert.deepEqual(glyphs, both.glyphs);
    assert.match(responseSha256, digest);
    const transformed = format === "woff2";
    const options = JSON.parse(recipe);
    assert.equal(options.format, format);
    assert.equal(options.node, process.versions.node);
    assert.equal(options.codec, transformed ? "brotli" : "zlib");
    assert.equal(options.codecVersion, process.versions[options.codec]);
    if (transformed) {
      assert.deepEqual(original, both.original);
      assert.deepEqual(output, both.output);
      assert.deepEqual(options, both.options);
    } else {
      assert.deepEqual(output, blob(axis));
      assert.equal(options.transforms, "none");
      assert(!("decoder" in options));
    }
    const review = fixtureReview(image, observedAt, {
      format,
      filename: "Axis." + format,
      source: "fontsource",
      member: null,
      artifact: original,
      original,
      output,
      recipe,
      responseSha256,
    });
    const decoder = images.decoder;
    const receipt = [
      transformed ? 2 : 1,
      format,
      original.size,
      original.sha256,
      options.node,
      options.codecVersion,
      "ttf",
      ...(transformed
        ? [
            options.transforms,
            decoder.snapshot,
            decoder.libwoff1,
            decoder.libbrotli1,
            decoder.sha256,
          ]
        : []),
      "7:" + glyph.cmapSha256,
    ].join(" ");
    return {
      input,
      review,
      expected: {
        format,
        original,
        output,
        options,
        recipe: blob(Buffer.from(recipe)),
        receipt,
        responseSha256,
        glyphs,
        faces: [
          {
            ...face,
            version: "Version 1.0",
            width: 5,
            slant: "upright",
            variable: true,
            axes: [{ tag: "wght", min: 400, default: 400, max: 900 }],
            colorTables: [],
            math: false,
            verticalMetrics: false,
            fsType: 0,
            outlines: "truetype",
          },
        ],
        engines: review.supply.entry.engines,
      },
    };
  });
}

// Select the fixed B5 members from the same run. No unpacking in the guest
// harness. The ZIP report must reproduce the entire direct B4 response.
export function prepareArchiveHandoff(
  image,
  axis,
  both,
  web,
  receipts,
  inputs,
) {
  const archives = verifyArchives(
    image,
    both,
    axis,
    receipts.zip,
    receipts.debian,
  );
  assert.notEqual(
    archives.zip.artifact.sha256,
    archives.debian.artifact.sha256,
  );
  return archiveFormats.map((format) => {
    const zip = format === "zip";
    const { member, artifact } = archives[format];
    const { input } = inputs[format];
    assert.equal(inputs[format].image, image);
    const bytes = Buffer.from(input, "base64");
    assert(bytes.toString("base64") === input);
    assert.deepEqual(blob(bytes), artifact);
    const expected = archiveExpectation(
      format,
      archives[format],
      web[1].expected,
    );
    const review = fixtureReview(image, web[0].review.observedAt, {
      ...expected,
      member,
      filename: zip ? "Published.woff2" : "Published.ttf",
    });
    return { input, review, expected };
  });
}

// A single synchronous consumer in one disposable Worker. Keep the review
// readable during inspection even after consuming its only claim.
export function fixtureAdmission(review) {
  const claims = [];
  const admission = {
    current: () => review,
    claim(id) {
      assert.equal(id, review.claimId);
      const allowed = claims.length === 0;
      claims.push(allowed);
      return allowed;
    },
  };
  return { admission, claims };
}

// Require both independent observations, even if a process exited zero.
export function verifyHandoff(cases, api, worker) {
  assert.deepEqual(
    cases.map((c) => c.expected.format),
    formats,
  );
  assert.deepEqual(
    api,
    cases.map(({ expected }) => ({ ...expected, replayRejected: true })),
  );
  assert.deepEqual(
    worker,
    formats.map((format) => ({ format, claims: [true, false], removed: true })),
  );
  const checked = api.map((item, i) => ({ ...item, ...worker[i] }));
  return {
    web: checked.slice(0, webFormats.length),
    archives: checked.slice(webFormats.length),
  };
}

if (isMainModule(import.meta.url)) {
  const [action, api, worker, gid] = process.argv.slice(2);
  const scratch = "/var/lib/font-test/";
  const proof = "/var/lib/font-proof/";
  assert.equal(process.geteuid(), 0);
  assert.equal(process.cwd(), "/home/runner/work/transition");
  const read = (file, owner = 0) => {
    const path = scratch + file + ".json";
    const stat = lstatSync(path);
    assert(
      stat.isFile() &&
        stat.nlink === 1 &&
        stat.uid === owner &&
        stat.size <= 32768,
    );
    return JSON.parse(readFileSync(path, "utf8"));
  };
  const record = readFileSync(proof + "images.json");
  const images = JSON.parse(record.toString());
  const image = readFileSync(proof + "candidate.id", "utf8").trim();
  assert.equal(image, images.candidate.image);
  assert.equal(images.arch, process.env.CI_ARCHITECTURE);
  if (action === "prepare") {
    const result = (name) => read("results/" + name, Number(worker));
    const axis = readFileSync("tests/fixtures/managed-fonts/Axis.ttf");
    const both = result("both");
    const web = prepareHandoff(images, axis, both, {
      woff: result("handoff-woff"),
      woff2: result("handoff-woff2"),
    });
    const archives = prepareArchiveHandoff(
      image,
      axis,
      both,
      web,
      { zip: result("zip"), debian: result("debian") },
      { zip: result("handoff-zip"), debian: result("handoff-debian") },
    );
    const cases = [...web, ...archives];
    const privateFile = { flag: "wx", mode: 0o600 };
    writeFileSync(scratch + "reviews.json", JSON.stringify(cases), privateFile);
    // The Worker must obtain the font itself from the locked API upload.
    writeFileSync(
      scratch + "admissions.json",
      JSON.stringify(cases.map((c) => c.review)),
      privateFile,
    );
  } else {
    assert.equal(action, "finish");
    const { web, archives } = verifyHandoff(
      read("reviews"),
      read("api"),
      read("worker"),
    );
    writeFileSync(
      proof + "handoff.json",
      JSON.stringify(
        {
          imagesSha256: hash(record),
          image,
          arch: images.arch,
          api: Number(api),
          worker: Number(worker),
          gid: Number(gid),
          approval: "fixture-only",
          handoff: "Axis.ttf",
          web,
          archives,
        },
        null,
        2,
      ),
      { flag: "wx" },
    );
  }
}
