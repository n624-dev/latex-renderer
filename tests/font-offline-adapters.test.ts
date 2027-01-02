import { expect, it } from "vitest";
import { sha256Hex } from "@latex-renderer/shared";
import { localFontCatalogue } from "../packages/renderer-core/src/font-catalogue.js";
import { githubReleaseRecord } from "../packages/renderer-core/src/font-github-releases.js";
import { releaseSnapshot } from "../packages/renderer-core/src/font-release-snapshot.js";
import { fontsourceRecord } from "../packages/renderer-core/src/font-fontsource.js";
import { blob } from "./helpers/font-evidence.js";
import { defined } from "./helpers/assert-defined.js";
import {
  now,
  repository,
  redirectPath,
  encode,
  observation,
  otherRelease,
  record,
  release,
  fontsource,
} from "./helpers/font-review.js";

function github(input: unknown, sha256 = sha256Hex(encode(input))) {
  return githubReleaseRecord(encode(input), { ...repository, sha256 }, now);
}
it("checks the whole release snapshot before exposing any matching font", () => {
  const first = release();
  const entries = [observation(first)];
  const snapshot = (deadline = now + 1) =>
    releaseSnapshot(
      { now: () => now, current: () => ({ complete: true, entries }) },
      () => "acquire",
      deadline,
    );
  expect(snapshot()?.resolve(first.record.entry.source)).toBeDefined();
  expect(snapshot(first.expiresAt + 1)).toBeUndefined();
  for (const conflict of ["destination", "member"] as const) {
    const second = otherRelease(conflict);
    expect(github(second)).toBeDefined();
    entries.push(observation(second));
    expect(snapshot()).toBeUndefined();
    entries.pop();
  }
  entries.push(observation(otherRelease("distinct")));
  expect(snapshot()?.resolve(first.record.entry.source)).toBeDefined();
  defined(entries[1]).bytes.fill(0);
  expect(snapshot()).toBeUndefined();
});
it("preserves the approved ZIP member, charge and rights through B6", () => {
  const input = release();
  const row = defined(github(input));
  expect(row).toEqual(input.record);
  const catalogue = localFontCatalogue({
    records: [row],
    complete: true,
    enabledSources: ["github-releases"],
  });
  expect(catalogue(() => "read").reviewed(row.entry.source)).toBeUndefined();
  expect(catalogue(() => "acquire").reviewed(row.entry.source)).toEqual({
    entry: row.entry,
    output: row.output,
    archive: true,
    chargedBytes: 4096,
  });
  defined(input.record.entry.license).rights.unpack = "unknown";
  const denied = defined(github(input));
  expect(
    localFontCatalogue({
      records: [denied],
      complete: true,
      enabledSources: ["github-releases"],
    })(() => "acquire").reviewed(row.entry.source),
  ).toBeDefined();
});
it("pins the complete review independently of the injected observations", () => {
  const pin = sha256Hex(encode(release()));
  for (const change of [
    { member: "fonts/Other.ttf" },
    {
      entry: { ...record(false).entry, original: blob("changed") },
      output: blob("changed"),
    },
    { output: blob("different") },
  ]) {
    const input = release();
    Object.assign(input.record, change);
    expect(github(input, pin)).toBeUndefined();
  }
  const changed = release();
  defined(changed.record.entry.license).rights.modify = "allow";
  expect(github(changed, pin)).toBeUndefined();
  expect(
    github(
      {
        ...release(),
        metadata: { ...release().metadata, commit: "b".repeat(40) },
      },
      pin,
    ),
  ).toBeUndefined();
});
it("rejects conflicting release evidence even with a matching digest", () => {
  const input = release();
  const { metadata, record: row } = input;
  const asset = defined(metadata.assets[0]);
  for (const patch of [
    { repositoryId: 13 },
    { repository: "other/demo" },
    { tag: "main" },
    { tag: "v2" },
    { immutable: false },
    { draft: true },
    { prerelease: true },
    { assets: [] },
    { assets: [asset, asset] },
    { assets: [{ ...asset, name: "other.zip" }] },
    { assets: [{ ...asset, digest: "sha256:" + sha256Hex("wrong") }] },
    { assets: [{ ...asset, size: asset.size + 1 }] },
    { assets: [{ ...asset, redirectPath: redirectPath + "?x" }] },
    { assets: [{ ...asset, redirectPath: redirectPath + "a" }] },
    { url: "https://example.invalid/demo.zip" },
  ])
    expect(
      github({ ...input, metadata: { ...metadata, ...patch } }),
    ).toBeUndefined();
  for (const patch of [
    { member: null },
    { member: "../Exact.ttf" },
    { path: "https://github.com/" + row.path },
    { releaseAssetPath: null },
    { entry: { ...row.entry, original: blob("different member") } },
    { output: blob("different output") },
  ])
    expect(github({ ...input, record: { ...row, ...patch } })).toBeUndefined();
  const bytes = encode(input);
  expect(
    githubReleaseRecord(
      bytes,
      { ...repository, repository: "other/demo", sha256: sha256Hex(bytes) },
      now,
    ),
  ).toBeUndefined();
});
it("accepts absent licence information only with consistent release evidence", () => {
  const input = release();
  const pinned = sha256Hex(encode(input));
  input.record.entry.license = null;
  expect(github(input, pinned)).toBeUndefined();
  expect(github(input)).toEqual(input.record);
  const asset = defined(input.metadata.assets[0]);
  asset.digest = "sha256:" + sha256Hex("different archive");
  expect(github(input)).toBeUndefined();
});
it("accepts a pinned direct release asset without a member", () => {
  const input = release();
  const { record: row } = input;
  row.member = null;
  row.path = "foundry/demo/releases/download/v1/Demo.ttf";
  row.entry.source.artifact = row.entry.original;
  Object.assign(defined(input.metadata.assets[0]), {
    name: "Demo.ttf",
    size: row.entry.original.size,
    digest: "sha256:" + row.entry.original.sha256,
  });
  expect(github(input)).toEqual(row);
});
function read(input: unknown) {
  const bytes = encode(input);
  return fontsourceRecord(bytes, sha256Hex(bytes), now);
}
it("requires one exact API and distribution match for each static or variable file", () => {
  for (const variable of [false, true]) {
    const input = fontsource(variable);
    expect(read(input)).toEqual(input.record);
    const { metadata } = input;
    const { api, distribution } = metadata;
    const variant = defined(api.variants[0]);
    const file = defined(distribution.files[0]);
    for (const patch of [
      { style: "italic" },
      { weight: 700 },
      { weightRange: [200, 800] },
      { variable: !variable },
      { language: "fr" },
      { subset: "latin-ext" },
      { path: "https://example.invalid/a.woff2" },
    ]) {
      expect(
        read({
          ...input,
          metadata: {
            ...metadata,
            api: { ...api, variants: [{ ...variant, ...patch }] },
          },
        }),
      ).toBeUndefined();
      expect(
        read({
          ...input,
          metadata: {
            ...metadata,
            distribution: { ...distribution, files: [{ ...file, ...patch }] },
          },
        }),
      ).toBeUndefined();
    }
    for (const patch of [
      { origin: "https://example.invalid" },
      { version: "1.2.4" },
      { variants: [] },
      { variants: [variant, variant] },
      { responseSha256: null },
    ]) {
      expect(
        read({
          ...input,
          metadata: { ...metadata, api: { ...api, ...patch } },
        }),
      ).toBeUndefined();
    }
    for (const patch of [
      { version: "1.2.4" },
      { package: "@other/demo" },
      { files: [] },
      { files: [file, file] },
      { files: [{ ...file, ...blob("other") }] },
    ]) {
      expect(
        read({
          ...input,
          metadata: {
            ...metadata,
            distribution: { ...distribution, ...patch },
          },
        }),
      ).toBeUndefined();
    }
  }
  const variable = fontsource(true);
  variable.record.entry.engines.push("xelatex");
  expect(read(variable)).toBeUndefined();
});
it("fails closed on stale, missing, oversized or ambiguous input", () => {
  const input = fontsource();
  for (const patch of [
    { expiresAt: now },
    { observedAt: now + 1 },
    { metadata: null },
    { record: null },
  ]) {
    expect(read({ ...input, ...patch })).toBeUndefined();
  }
  const original = encode(input);
  input.metadata.distribution.packageSha256 = sha256Hex("replacement");
  expect(
    fontsourceRecord(encode(input), sha256Hex(original), now),
  ).toBeUndefined();
  for (const bytes of [
    Buffer.alloc(256 * 1024 + 1),
    Buffer.from([255]),
    Buffer.from(original.toString().replace("{", '{"observedAt":1,')),
  ])
    expect(fontsourceRecord(bytes, sha256Hex(bytes), now)).toBeUndefined();
});
