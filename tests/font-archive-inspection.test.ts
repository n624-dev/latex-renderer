import { expect, it } from "vitest";
import { planFetchedFont } from "@latex-renderer/database/font-handoff";
import { sha256Hex } from "@latex-renderer/shared";
import { prepareFontArchive } from "../apps/renderer-worker/src/font-archive-inspection.js";
import { reviewAxis } from "./helpers/font-archive.js";
import { declaration, identity } from "./helpers/web-font.js";

// Neither opaque value is parseable. Only the isolated reader sees formats.
const artifact = Buffer.from("outer bytes");
const original = Buffer.from("member bytes");
const name = "fonts/Axis.ttf";
const review = () => reviewAxis(artifact, name, original);
const manual = () => declaration("Bundle.zip", artifact);
const face = {
  ...review().entry.faces[0],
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
};
function record(member = name, changes: object = {}) {
  const frame = Buffer.from(
    JSON.stringify({
      format: "ttf",
      ...identity(original),
      faceCount: 1,
      faces: [face],
      ...changes,
    }),
  );
  const header = Buffer.alloc(42);
  header.writeUInt16BE(Buffer.byteLength(member));
  header.writeUInt32BE(original.length, 2);
  header.writeUInt32BE(frame.length, 6);
  header.write(sha256Hex(original), 10, "hex");
  return Buffer.concat([header, Buffer.from(member), original, frame]);
}
const reply = (...records: Buffer[]) =>
  Buffer.concat([Buffer.from([records.length]), ...records]);

it("binds both snapshots, the exact spelling and review without passing a path", () => {
  for (const source of ["github-releases", "debian-main"] as const) {
    const pin = review();
    pin.entry.source.source = source;
    const expected = structuredClone(pin);
    const plan = prepareFontArchive(pin, artifact);
    pin.member = "other.ttf";
    pin.entry.source.itemId = "another";
    expect(plan.format).toBe(
      source === "debian-main" ? source : "reviewed-zip",
    );
    expect(plan.prefix.subarray(0, 96).toString("hex")).toBe(
      sha256Hex(artifact) + sha256Hex(name) + sha256Hex(original),
    );
    expect(plan.prefix.readUInt32BE(96)).toBe(original.length);
    plan.checkInput(artifact);
    expect(() => plan.checkInput(Buffer.alloc(artifact.length))).toThrow();
    expect(() =>
      plan.verify(Buffer.alloc(artifact.length), reply(record())),
    ).toThrow();
    const result = plan.verify(artifact, reply(record()));
    expect(result).toMatchObject({
      artifactBytes: artifact,
      provenance: expected,
      files: [
        {
          member: name,
          bytes: original,
          originalBytes: original,
          provenance: expected,
          inspection: {
            filename: "Published.ttf",
            original: identity(original),
            unpack: null,
          },
        },
      ],
    });
  }
});

it("requires a declaration for manual ZIP and rejects selection fields and mismatched sources independently of licence metadata", () => {
  const denied = manual();
  denied.license.rights.unpack = "unknown";
  expect(() => prepareFontArchive(denied, artifact)).not.toThrow();
  const wrong = review();
  wrong.entry.source.source = "fontsource";
  for (const input of [
    wrong,
    { ...manual(), filename: "Package.deb" },
    { ...manual(), member: name },
    { ...review(), member: null },
    { ...review(), member: "../fonts/Axis.ttf" },
    { ...review(), member: "fonts/Axis.otf" },
    { ...review(), output: identity(artifact) },
  ])
    expect(() => prepareFontArchive(input, artifact)).toThrow();
  expect(() => prepareFontArchive(review(), artifact.subarray(1))).toThrow();
});

it("rejects the entire response on truncation, extra bytes, aliases, forged metadata or a stale review", () => {
  const valid = reply(record());
  const modified = Buffer.from(valid);
  modified[modified.indexOf(original)] = 0;
  const oversized = Buffer.from(valid);
  oversized.writeUInt32BE(0xffffffff, 7);
  const plan = prepareFontArchive(review(), artifact);
  for (const body of [
    modified,
    oversized,
    valid.subarray(0, -1),
    Buffer.concat([valid, Buffer.alloc(1)]),
    reply(),
    reply(record(), record()),
    reply(record("fonts/axis.ttf")),
    reply(record("Published.ttf")),
    reply(record(name, { sha256: "0".repeat(64) })),
    reply(record(name, { faces: [{ ...face, weight: 500 }] })),
    reply(record(name, { faces: [{ ...face, fsType: 65536 }] })),
  ])
    expect(() => plan.verify(artifact, body)).toThrow();
  const wrong = review();
  wrong.entry.engines = ["xelatex"];
  expect(() =>
    prepareFontArchive(wrong, artifact).verify(artifact, valid),
  ).toThrow();
  const zip = prepareFontArchive(manual(), artifact);
  expect(zip.prefix.length).toBe(32);
  expect(zip.verify(artifact, valid).files[0]?.provenance).toEqual(
    declaration("Axis.ttf", original),
  );
  for (const other of [
    name,
    "FONTS/b.ttf",
    "other/axis.ttf",
    "../evil.ttf",
    "a\\b.ttf",
    "a%2fb.ttf",
  ])
    expect(() =>
      zip.verify(artifact, reply(record(), record(other))),
    ).toThrow();
  expect(() => zip.verify(artifact, Buffer.from([17]))).toThrow();
});

it("keeps reviewed member selection separate from fetched archive framing", () => {
  const reviewed = prepareFontArchive(review(), artifact);
  const fetched = planFetchedFont({
    filename: "release.zip",
    original: identity(artifact),
  });
  const body = reply(record());
  const framed = Buffer.concat([Buffer.from(sha256Hex(artifact), "hex"), body]);
  expect(reviewed.verify(artifact, body).files[0]?.inspection.filename).toBe(
    "Published.ttf",
  );
  expect(fetched.verify(artifact, framed).files[0]).toMatchObject({
    member: name,
    inspection: { filename: "Axis.ttf", original: identity(original) },
  });
  expect(() => reviewed.verify(artifact, framed)).toThrow();
  expect(() => fetched.verify(artifact, body)).toThrow();
  expect(() => reviewed.verify(artifact, reply(record("other.ttf")))).toThrow();
  expect(() => fetched.verify(Buffer.alloc(artifact.length), framed)).toThrow();
});

it("admits a complete fetched archive above the upload limit without accepting a prefix", () => {
  const fetched = planFetchedFont({
    filename: "bundle.zip",
    original: identity(artifact),
  });
  const manualZip = prepareFontArchive(manual(), artifact);
  const members = Array.from({ length: 65 }, (_, i) =>
    record("fonts/Face" + String(i) + ".ttf"),
  );
  const response = (count: number) =>
    Buffer.concat([
      Buffer.from(sha256Hex(artifact), "hex"),
      reply(...members.slice(0, count)),
    ]);
  expect(() =>
    manualZip.verify(artifact, reply(...members.slice(0, 18))),
  ).toThrow();
  expect(fetched.verify(artifact, response(18)).files).toHaveLength(18);
  expect(fetched.verify(artifact, response(64)).files).toHaveLength(64);
  expect(() => fetched.verify(artifact, response(65))).toThrow();
  expect(() =>
    fetched.verify(artifact, response(18).subarray(0, -1)),
  ).toThrow();
});
