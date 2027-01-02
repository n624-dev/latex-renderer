import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sha256Hex } from "@latex-renderer/shared";
import { prepareFontArchive } from "../apps/renderer-worker/src/font-archive-inspection.js";
import {
  verifyCleartextSignature,
  verifyDetachedSignature,
} from "../deploy/scripts/verify-detached.mjs";
import {
  debianFontSource,
  debianPreparationView,
} from "../packages/renderer-core/src/font-debian-source.js";
import { defined } from "./helpers/assert-defined.js";
import { debianFixture, utc } from "./helpers/debian-font.js";
import { identity } from "./helpers/web-font.js";

// The disposable-key suite exercises the real verifier. Simulate its output
// here to vary authenticated fields without generating any keys.
vi.mock("../deploy/scripts/verify-detached.mjs", () => ({
  verifyDetachedSignature: vi.fn(),
  verifyCleartextSignature: vi.fn(),
}));
const verify = vi.mocked(verifyDetachedSignature);
const now = Date.UTC(2026, 11, 29, 1);
const signal = new AbortController().signal;
const proof = {
  primaryFingerprint: "A".repeat(40),
  signerFingerprint: "B".repeat(40),
  hashAlgorithm: "8",
  signedAt: new Date(now - 1000).toISOString(),
  expiresAt: 0,
};

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(now);
  verify.mockReset().mockReturnValue(proof);
});
afterEach(() => {
  vi.restoreAllMocks();
});

it("keeps an immutable B6 review and passes only the verified member handoff to B5", () => {
  for (const arch of ["amd64", "arm64"] as const) {
    const { policy, metadata, record, file, date, until, indexPath } =
      debianFixture(now, arch, arch === "amd64" ? "all" : arch);
    const source = debianFontSource(policy);
    const files = metadata();
    const { entry, member, output } = structuredClone(record);
    const pin = entry.source;
    record.member = "usr/share/fonts/other.ttf";
    record.entry.source.version = "2";
    expect(() =>
      source.forActor(() => "acquire").matches(entry.filename),
    ).toThrow();
    const evidence = source.refresh(files);
    expect(verify).toHaveBeenLastCalledWith({
      label: "Debian",
      publicKey: policy.publicKey,
      primaryFingerprint: proof.primaryFingerprint,
      rejectWarnings: true,
      data: files.release.bytes,
      signature: files.signature.bytes,
    });
    expect(evidence).toMatchObject({
      date,
      validUntil: until,
      expiresAt: until,
      checkedAt: now,
      architecture: arch,
      indexPath,
      index: identity(files.packages.bytes),
      releaseSha256: sha256Hex(files.release.bytes),
      signatureSha256: sha256Hex(files.signature.bytes),
    });
    const view = source.forActor(() => "acquire");
    expect(view.matches("ProofAxis")).toEqual({
      entries: [entry],
      complete: true,
    });
    expect(view.reviewed(pin)).toEqual({
      entry,
      output,
      archive: true,
      chargedBytes: 4096,
    });
    const { bytes, ...review } = view.acquire(pin, file, signal);
    expect(review).toEqual({ entry, member, output });
    expect(bytes).toEqual(file.bytes);
    file.bytes.fill(0);
    const plan = prepareFontArchive(review, bytes);
    expect(plan.format).toBe("debian-main");
    plan.checkInput(bytes);
    expect(plan.prefix.subarray(32, 64).toString("hex")).toBe(
      sha256Hex(defined(member)),
    );
    expect(() => view.acquire(pin, file, signal)).toThrow();
  }
});

it("binds the full policy and signature independently of the local verification time", () => {
  const { policy, record, metadata } = debianFixture(now);
  const pin = record.entry.source;
  const files = metadata();
  function binding() {
    const source = debianFontSource(policy);
    source.refresh(files);
    expect(source.forActor(() => "acquire")).not.toHaveProperty("binding");
    expect(
      debianPreparationView(source, () => "read")?.binding(pin),
    ).toBeUndefined();
    return defined(
      debianPreparationView(source, () => "acquire")?.binding(pin),
    );
  }
  const first = binding();
  vi.mocked(Date.now).mockReturnValue(now + 1000);
  expect(binding()).toEqual(first);
  policy.minimumReleaseDate++;
  expect(binding().snapshotSha256).not.toBe(first.snapshotSha256);
  policy.minimumReleaseDate--;
  const other = structuredClone(defined(policy.reviews[0]));
  other.record.entry.source.itemId = "bold";
  other.record.member = "usr/share/fonts/truetype/axis/Bold.ttf";
  const reviews = policy.reviews;
  policy.reviews = [...reviews, other];
  expect(binding().snapshotSha256).not.toBe(first.snapshotSha256);
  policy.reviews = reviews;
  files.signature.bytes = Buffer.from(
    files.signature.bytes.toString().replace("Zml4", "Zm94"),
  );
  const resigned = binding();
  expect(resigned.reviewSha256).toBe(first.reviewSha256);
  expect(resigned.releaseSha256).toBe(first.releaseSha256);
  expect(resigned.snapshotSha256).not.toBe(first.snapshotSha256);
});

it("keeps member pins distinct and refuses partial sets and conflicting package reviews", () => {
  const { policy, metadata, record, file } = debianFixture(now);
  const row = defined(policy.reviews[0]);
  const second = structuredClone(row);
  second.record.entry.source.itemId = "bold";
  const combined = { ...policy, reviews: [row, second] };
  expect(() => debianFontSource(combined)).toThrow();
  second.record.member = "usr/share/fonts/truetype/axis/Bold.ttf";
  const source = debianFontSource(combined);
  source.refresh(metadata());
  const view = source.forActor(() => "acquire");
  // Only B5 can establish whether the claimed member actually exists.
  expect(view.acquire(second.record.entry.source, file, signal).member).toBe(
    second.record.member,
  );
  expect(view.acquire(record.entry.source, file, signal).member).toBe(
    record.member,
  );
  second.record.entry.source.artifact.sha256 = "f".repeat(64);
  expect(() => debianFontSource(combined)).toThrow();
  second.packageName = "fonts-other";
  second.record.path = second.record.path.replaceAll(
    "fonts-axis",
    "fonts-other",
  );
  const partial = debianFontSource(combined);
  expect(() => partial.refresh(metadata())).toThrow();
  expect(() =>
    partial.forActor(() => "acquire").reviewed(record.entry.source),
  ).toThrow();
});

it("requires explicit enablement, independent current trust and exact reviewed members", () => {
  const { policy, record } = debianFixture(now);
  const { enabled, ...disabled } = policy;
  expect(enabled).toBe(true);
  expect(() => debianFontSource(disabled)).toThrow();
  for (const change of [
    { publicKey: Buffer.from("replacement") },
    { publicKey: Buffer.alloc(1024 ** 2 + 1) },
    { primaryFingerprint: "" },
    { trustExpiresAt: now },
    { minimumReleaseDate: now + 1 },
    { codename: "../testing" },
    { reviews: [] },
    { reviews: [...policy.reviews, ...policy.reviews] },
    { reviews: Array.from({ length: 65 }, () => defined(policy.reviews[0])) },
  ])
    expect(() => debianFontSource({ ...policy, ...change })).toThrow();
  const row = defined(policy.reviews[0]);
  for (const changed of [
    { ...record, member: null },
    { ...record, member: "usr/share/fonts/../other.ttf" },
    { ...record, member: "usr/share/doc/demo.ttf" },
    { ...record, path: "../" + record.path },
    { ...record, path: record.path.replace("_1_", "_2_") },
    { ...record, path: record.path.replace("_all", "_arm64") },
    { ...record, releaseAssetPath: "unexpected" },
    {
      ...record,
      entry: {
        ...record.entry,
        source: { ...record.entry.source, source: "github-releases" as const },
      },
    },
  ])
    expect(() =>
      debianFontSource({ ...policy, reviews: [{ ...row, record: changed }] }),
    ).toThrow();
  defined(record.entry.license).rights.unpack = "unknown";
  expect(() => debianFontSource(policy)).not.toThrow();
  record.entry.license = null;
  expect(() => debianFontSource(policy)).not.toThrow();
  expect(verify).not.toHaveBeenCalled();
});

it("rejects off-target and oversized inputs before verification and never falls back on failed authentication", () => {
  const { policy, metadata } = debianFixture(now);
  const source = debianFontSource(policy);
  const files = metadata();
  for (const [key, limit] of [
    ["signature", 65536],
    ["release", 1024 ** 2],
    ["packages", 64 * 1024 ** 2],
  ] as const) {
    const file = files[key];
    for (const change of [
      { path: file.path.replace("fixture", "testing") },
      { bytes: Buffer.alloc(limit + 1) },
    ])
      expect(() =>
        source.refresh({ ...files, [key]: { ...file, ...change } }),
      ).toThrow();
  }
  const signature = {
    ...files.signature,
    bytes: Buffer.concat([files.signature.bytes, files.signature.bytes]),
  };
  expect(() => source.refresh({ ...files, signature })).toThrow();
  expect(verify).not.toHaveBeenCalled();
  verify.mockImplementationOnce(() => {
    throw new Error("Untrusted signer");
  });
  expect(() => source.refresh(files)).toThrow("Untrusted signer");
  for (const change of [
    { primaryFingerprint: "C".repeat(40) },
    { signerFingerprint: "C".repeat(40) },
    { hashAlgorithm: "2" },
    { signedAt: new Date(now + 1000).toISOString() },
    { signedAt: new Date(now - 61000).toISOString() },
    { expiresAt: now },
  ]) {
    verify.mockReturnValueOnce({ ...proof, ...change });
    expect(() => source.refresh(files)).toThrow();
  }
  expect(() => source.forActor(() => "read").matches("ProofAxis")).toThrow();
});

it("requires one exact cleartext body and never retries with detached evidence", () => {
  const { policy, metadata } = debianFixture(now);
  const source = debianFontSource(policy);
  const files = metadata();
  const header = "-----BEGIN PGP SIGNED MESSAGE-----\nHash: SHA256\n\n";
  const plaintext = files.release.bytes;
  const text = header + plaintext.toString() + files.signature.bytes.toString();
  const inRelease = {
    path: "dists/fixture/InRelease",
    bytes: Buffer.from(text),
  };
  const input = { inRelease, packages: files.packages };
  const clear = vi
    .mocked(verifyCleartextSignature)
    .mockReset()
    .mockReturnValue({ ...proof, plaintext });
  expect(() => source.refresh({ ...files, inRelease })).toThrow();
  expect(() =>
    source.refresh({ ...input, inRelease: files.release }),
  ).toThrow();
  for (const changed of [
    "unsigned\n" + text,
    text + "unsigned\n",
    text + text,
    text + files.signature.bytes.toString(),
    text.replace("Hash:", "Hash: SHA256\nHash:"),
    text.replace("SHA256", "SHA1"),
    text.replace("Origin:", "- Origin:"),
    text.replace("Debian\n", "Debian \n"),
    text.replaceAll("\n", "\r\n"),
  ])
    expect(() =>
      source.refresh({
        ...input,
        inRelease: { ...inRelease, bytes: Buffer.from(changed) },
      }),
    ).toThrow();
  expect(clear).not.toHaveBeenCalled();
  for (const change of [
    {
      plaintext: Buffer.from(
        plaintext.toString().replace("main contrib", "main"),
      ),
    },
    { hashAlgorithm: "10" },
    { signerFingerprint: proof.primaryFingerprint },
    { expiresAt: now },
    { signedAt: new Date(now + 1000).toISOString() },
  ]) {
    clear.mockReturnValueOnce({ ...proof, plaintext, ...change });
    expect(() => source.refresh(input)).toThrow();
  }
  expect(verify).not.toHaveBeenCalled();
  expect(source.refresh(input).releaseSha256).toBe(sha256Hex(plaintext));
});

it("rejects stale, noncanonical, ambiguous and unrelated Release evidence", () => {
  const { policy, metadata, date, until, indexPath } = debianFixture(now);
  const source = debianFontSource(policy);
  const files = metadata();
  const text = files.release.bytes.toString();
  const hash = sha256Hex(files.packages.bytes);
  for (const [from, to] of [
    ["Origin: Debian", "Origin: Other"],
    ["Suite: testing", "Suite: stable"],
    ["Codename: fixture", "Codename: testing"],
    ["Label: Debian", "Label: Debian\nlAbEl: Debian"],
    ["Date: ", "Date: tomorrow\nDate: "],
    [utc(date), utc(now - 86401000)],
    [utc(until), utc(now)],
    [utc(until), "Tomorrow"],
    ["Valid-Until:", "Expires:"],
    ["amd64 arm64", "arm64"],
    ["main contrib", "contrib"],
    [indexPath, "contrib/binary-amd64/Packages"],
    [indexPath, "main/binary-arm64/Packages"],
    [indexPath, indexPath + ".xz"],
    [indexPath, "./" + indexPath],
    [indexPath, indexPath + "\n " + hash + " 1 " + indexPath],
    ["SHA256:", "SHA256:\nSHA256:"],
    [hash, "0".repeat(64)],
    [hash, hash + "  0"],
    ["  " + String(files.packages.bytes.length) + " ", "  1 "],
    ["\n", "\r\n"],
    ["\n", "\n\n"],
  ] as const) {
    const bytes = Buffer.from(text.replace(from, to));
    expect(bytes).not.toEqual(files.release.bytes);
    expect(() =>
      source.refresh({ ...files, release: { ...files.release, bytes } }),
    ).toThrow();
  }
  files.packages.bytes[0] = 0;
  expect(() => source.refresh(files)).toThrow();
});

it("requires one exact reviewed stanza and scans through the end of the signed index", () => {
  const { policy, stanza, file, metadata } = debianFixture(now);
  const other = stanza.replace("Package: fonts-axis", "Package: fonts-other");
  const unrelated = other.replaceAll("/fonts-axis", "/fonts-other");
  debianFontSource(policy).refresh(metadata(Buffer.from(unrelated + stanza)));
  // A previous same-date release would mask failures in the index parser.
  const source = debianFontSource(policy);
  for (const changed of [
    unrelated,
    stanza + stanza,
    stanza + other,
    stanza + stanza.replace("Version: 1", "Version: 2"),
    stanza.replace("Version: 1", "Version: 2"),
    stanza.replace("Architecture: all", "Architecture: amd64"),
    stanza.replace("Section: fonts", "Section: contrib/fonts"),
    stanza.replace("Section: fonts", "Source: fonts-other\nSection: fonts"),
    stanza.replace("pool/main", "pool/non-free"),
    stanza.replace("pool/main", "pool/main/.."),
    stanza.replace("pool/main", "https://example.invalid/pool/main"),
    stanza.replace("_1_", "_1+other_"),
    stanza.replace("Filename: ", "Filename: wrong\nfilename: "),
    stanza.replace("SHA256: ", "SHA256: \n "),
    stanza.replace(sha256Hex(file.bytes), "a".repeat(64)),
    stanza.replace("Size: ", "Size: 0"),
    stanza.replace("Size: " + String(file.bytes.length), "Size: 1"),
    stanza.replace("Package: ", "Package: \t"),
    stanza.slice(0, -1),
    stanza + "trailing",
    stanza.replace("Example", "a".repeat(16385)),
    stanza.replace("Example", "\0"),
  ])
    expect(() => source.refresh(metadata(Buffer.from(changed)))).toThrow();
  const malformed = Buffer.from(stanza);
  malformed[malformed.indexOf("Example")] = 255;
  expect(() => source.refresh(metadata(malformed))).toThrow();
});

it("rechecks authorization, the complete pin, path, size, digest and cancellation before handoff", () => {
  const { policy, metadata, file, record } = debianFixture(now);
  const source = debianFontSource(policy);
  source.refresh(metadata());
  const pin = record.entry.source;
  let allowed = true;
  const view = source.forActor(() => (allowed ? "acquire" : "read"));
  for (const changed of [
    { ...pin, itemId: "other" },
    { ...pin, version: "2" },
    { ...pin, artifact: { ...pin.artifact, size: pin.artifact.size + 1 } },
    { ...pin, artifact: { ...pin.artifact, sha256: "0".repeat(64) } },
  ])
    expect(() => view.acquire(changed, file, signal)).toThrow();
  for (const change of [
    { path: file.path.replace("main", "contrib") },
    { path: file.path + "?download" },
    { bytes: file.bytes.subarray(1) },
    { bytes: Buffer.alloc(file.bytes.length) },
  ])
    expect(() => view.acquire(pin, { ...file, ...change }, signal)).toThrow();
  expect(() => view.acquire(pin, file, AbortSignal.abort())).toThrow();
  allowed = false;
  expect(() => view.acquire(pin, file, signal)).toThrow();
  const revoked = source.forActor(() => {
    const prior = allowed;
    allowed = false;
    return prior ? "acquire" : "hidden";
  });
  allowed = true;
  expect(() => revoked.acquire(pin, file, signal)).toThrow();
});

it("retains only a fresh complete snapshot and invalidates superseded views", () => {
  const { policy, metadata, date, record, file, until } = debianFixture(now);
  const source = debianFontSource(policy);
  const files = metadata();
  source.refresh(files);
  const view = source.forActor(() => "acquire");
  const conflict = metadata();
  conflict.release.bytes = Buffer.from(
    conflict.release.bytes.toString().replace("main contrib", "main"),
  );
  expect(() => source.refresh(conflict)).toThrow();
  expect(() => source.refresh(metadata(undefined, date - 1000))).toThrow();
  expect(() =>
    source.refresh(metadata(Buffer.from("bad"), date + 1000)),
  ).toThrow();
  const pin = record.entry.source;
  expect(view.reviewed(pin)).toBeDefined();
  source.refresh(metadata(undefined, date + 1000));
  expect(() => view.acquire(pin, file, signal)).toThrow();
  expect(() => source.refresh(files)).toThrow();
  const fresh = source.forActor(() => "acquire");
  vi.mocked(Date.now).mockReturnValue(until);
  expect(() => fresh.reviewed(pin)).toThrow();
  expect(() => fresh.matches("ProofAxis")).toThrow();
  expect(() => fresh.acquire(pin, file, signal)).toThrow();
});

it("does not publish a streamed index after expiry or over a newer refresh", () => {
  const { policy, metadata, date, until } = debianFixture(now);
  const source = debianFontSource(policy);
  const files = metadata();
  const { path, bytes } = files.packages;
  function* chunks(finish: () => void) {
    yield bytes;
    finish();
  }
  function refresh(finish: () => void) {
    return source.refresh({
      ...files,
      packages: { path, chunks: chunks(finish) },
    });
  }
  expect(() =>
    refresh(() => source.refresh(metadata(undefined, date + 1000))),
  ).toThrow();
  expect(() => source.refresh(files)).toThrow();
  const latest = metadata(undefined, date + 2000);
  expect(() =>
    source.refresh({
      ...latest,
      packages: {
        path,
        chunks: chunks(() => vi.mocked(Date.now).mockReturnValue(until)),
      },
    }),
  ).toThrow();
  expect(() => source.forActor(() => "read").matches("ProofAxis")).toThrow();
});

it("caps validity independently by key policy, signature expiry and Release age", () => {
  const { policy, metadata, date, until } = debianFixture(now);
  const files = metadata();
  const week = 7 * 86400000;
  files.release.bytes = Buffer.from(
    files.release.bytes.toString().replace(utc(until), utc(now + 2 * week)),
  );
  for (const [trustExpiresAt, expiresAt, expected] of [
    [now + 1000, 0, now + 1000],
    [now + 2000, now + 1000, now + 1000],
    [now + 2 * week, 0, date + week],
  ] as const) {
    verify.mockReturnValueOnce({ ...proof, expiresAt });
    const source = debianFontSource({ ...policy, trustExpiresAt });
    expect(source.refresh(files).expiresAt).toBe(expected);
    const view = source.forActor(() => "read");
    vi.mocked(Date.now).mockReturnValue(expected);
    expect(() => view.matches("ProofAxis")).toThrow();
    vi.mocked(Date.now).mockReturnValue(now);
  }
});
