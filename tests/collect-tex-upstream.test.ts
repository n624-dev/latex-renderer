import { performance } from "node:perf_hooks";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { request, reply, bodies } from "./fixtures/public-feed.js";
import { collectTexUpstream } from "../deploy/ci/collect-tex-upstream.mjs";
import { verifyTexDatabase } from "../deploy/ci/verify-tex-upstream.mjs";
import * as policy from "../deploy/ci/tex-upstream.mjs";

vi.mock("../deploy/ci/verify-tex-upstream.mjs", async (original) => ({
  ...(await original<typeof import("../deploy/ci/verify-tex-upstream.mjs")>()),
  verifyTexDatabase: vi.fn(),
}));
const verify = vi.mocked(verifyTexDatabase);
const checkedAt = "2027-01-02T12:00:00.000Z";
const signedAt = "2026-12-31T21:00:00.000Z";
const metadata = {
  release: 2026,
  primaryFingerprint: "C78B82D8C79512F79CC0D7C80D5E5D9106BAB6BC",
  signerFingerprint: "A".repeat(40),
  databaseSha512: "b".repeat(128),
  packages: [{ name: "latex", revision: "123" }],
};
const files = {
  checksum: Buffer.from(metadata.databaseSha512 + "  texlive.tlpdb\n"),
  signature: Buffer.from([1, 255]),
  publicKey: Buffer.from([2, 0]),
  database: Buffer.from("name latex\nrevision 123\n"),
};
function snapshot() {
  for (const data of Object.values(files)) reply(200, data);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(checkedAt));
  verify.mockReset().mockReturnValue({ signedAt, metadata });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("pins anonymous GETs, verifies one byte set and shares the 2026 result across platforms", async () => {
  vi.stubEnv("TEXLIVE_ARCHIVE_ROOT", "https://example.invalid");
  vi.stubEnv("TEXLIVE_CI_MIRROR_HOST", "example.invalid");
  vi.stubEnv("TEXLIVE_SIGNING_FINGERPRINT", "0".repeat(40));
  reply(404, null);
  snapshot();
  const result = await collectTexUpstream();
  expect(result).toEqual({
    source: "texlive",
    status: "ok",
    checkedAt,
    fetchedAt: checkedAt,
    signedAt,
    archiveDate: "2027-01-01",
    release: 2026,
    primaryFingerprint: metadata.primaryFingerprint,
    signerFingerprint: metadata.signerFingerprint,
    databaseSha512: metadata.databaseSha512,
    upstream: {
      amd64: { architecture: "amd64", packages: metadata.packages },
      arm64: { architecture: "arm64", packages: metadata.packages },
    },
  });
  expect(verify).toHaveBeenCalledExactlyOnceWith({
    ...files,
    expectedRelease: 2026,
  });
  const base = "/tlnet-archive/2027/01/01/tlnet/tlpkg/texlive.tlpdb";
  expect(request.mock.calls.map(([options]) => options.path)).toEqual([
    base.replace("/01/01/", "/01/02/") + ".sha512",
    base + ".sha512",
    base + ".sha512.asc",
    "/vks/v1/by-fingerprint/" + metadata.primaryFingerprint,
    base,
  ]);
  expect(bodies).toEqual(Array<undefined>(5).fill(undefined));
  for (const [index, [options]] of request.mock.calls.entries()) {
    const host = index === 3 ? "keys.openpgp.org" : "texlive.info";
    expect(options).toMatchObject({
      hostname: "151.101.2.132",
      method: "GET",
      servername: host,
      agent: false,
      rejectUnauthorized: true,
    });
    expect(options.headers).toEqual({
      Host: host,
      Accept: "*/*",
      "Accept-Encoding": "identity",
    });
  }
});

it("joins only reviewed exact revisions after verification and preserves unreviewed packages", async () => {
  const fix = {
    issue: "UPSTREAM-42",
    revision: "123",
    reference: "https://example.org/issues/42",
  };
  const row = { name: "latex", ...fix };
  const reviewed = vi
    .spyOn(policy, "reviewedTexFixes")
    .mockReturnValue([
      row,
      { ...row, revision: "122" },
      { ...row, name: "pdftex.x86_64-linux" },
      { ...row, name: "plain", revision: "124" },
      { ...row, issue: "fix mentioned in release notes" },
      { ...row, reference: "https://user:secret@example.org/private" },
      { ...row, reference: "http://example.org/issues/42" },
      { ...row, reference: "https://example.org/" + "a".repeat(256) },
    ]);
  const packages = [
    { name: "latex", revision: "123" },
    { name: "pdftex.aarch64-linux", revision: "123" },
    { name: "plain", revision: "123" },
  ];
  verify.mockReturnValueOnce({ signedAt, metadata: { ...metadata, packages } });
  snapshot();
  const result = await collectTexUpstream();
  if (result.status !== "ok") throw new Error("Missing verified snapshot");
  expect(reviewed).toHaveBeenCalledTimes(1);
  expect(result.upstream.amd64.packages).toEqual([
    { ...packages[0], fixes: [fix] },
    packages[1],
    { ...packages[2], fixes: [] },
  ]);
  expect(result.upstream.arm64.packages).toBe(result.upstream.amd64.packages);
  expect(packages[0]).not.toHaveProperty("fixes");
  expect(request).toHaveBeenCalledTimes(4);
});

it("never seeks an older date after a verification failure", async () => {
  const reviewed = vi.spyOn(policy, "reviewedTexFixes");
  snapshot();
  verify.mockImplementationOnce(() => {
    throw new Error("wrong signer or release");
  });
  expect(await collectTexUpstream()).toEqual({
    source: "texlive",
    checkedAt,
    archiveDate: "2027-01-02",
    status: "invalid",
  });
  expect(request).toHaveBeenCalledTimes(4);
  expect(reviewed).not.toHaveBeenCalled();
});

it("distinguishes old signatures from old archive dates and rejects future signatures", async () => {
  const reviewed = vi.spyOn(policy, "reviewedTexFixes");
  for (const [offset, stamp, status] of [
    [0, "2026-12-30T11:59:59Z", "stale"],
    [3, signedAt, "stale"],
    [0, "2027-01-03T00:00:00Z", "invalid"],
  ] as const) {
    for (let i = 0; i < offset; i++) reply(410, null);
    snapshot();
    verify.mockReturnValueOnce({ metadata, signedAt: stamp });
    const result = await collectTexUpstream();
    expect(result.status).toBe(status);
    expect(result).not.toHaveProperty("upstream");
    if (status === "stale")
      expect(result).toMatchObject({
        signedAt: stamp,
        release: 2026,
        databaseSha512: metadata.databaseSha512,
      });
  }
  expect(reviewed).not.toHaveBeenCalled();
});

it("stops on absent companion files, redirects, errors and rate limits", async () => {
  for (const [code, status] of [
    [404, "unavailable"],
    [500, "unavailable"],
    [302, "invalid"],
    [429, "rate-limited"],
    [503, "rate-limited"],
  ] as const) {
    request.mockClear();
    reply(200, files.checksum);
    reply(code, null, {
      "retry-after": "12",
      location: "https://example.invalid",
    });
    const result = await collectTexUpstream();
    expect(result.status).toBe(status);
    if (status === "rate-limited")
      expect(result).toHaveProperty("retryAfterMs", 12000);
    expect(request).toHaveBeenCalledTimes(2);
  }
  expect(verify).not.toHaveBeenCalled();
});

it("rejects oversized, partial, encoded, empty or inconsistent responses before verification", async () => {
  for (const body of [Buffer.alloc(1025), Buffer.alloc(0)]) {
    reply(200, body);
    expect(await collectTexUpstream()).toMatchObject({ status: "invalid" });
  }
  for (const headers of [
    { "content-length": "67108865" },
    { "content-length": "1" },
    { "content-encoding": "gzip" },
    { "content-range": "bytes 0-2/100" },
  ] as const) {
    reply(200, files.checksum);
    reply(200, files.signature);
    reply(200, files.publicKey);
    reply(200, files.database, headers);
    expect(await collectTexUpstream()).toMatchObject({ status: "invalid" });
  }
  expect(verify).not.toHaveBeenCalled();
});

it("bounds the date search and stops at the annual migration boundary", async () => {
  vi.stubEnv("TEXLIVE_SNAPSHOT_LOOKBACK_DAYS", "90");
  for (let i = 0; i < 14; i++) reply(404, null);
  expect(await collectTexUpstream()).toMatchObject({
    status: "unavailable",
    reason: "absent",
    archiveDate: null,
  });
  expect(request).toHaveBeenCalledTimes(14);
  vi.setSystemTime(new Date("2028-01-01T00:00:00Z"));
  expect(await collectTexUpstream()).toMatchObject({ status: "unavailable" });
  expect(request).toHaveBeenCalledTimes(14);
});

it("charges each probe to the same monotonic budget", async () => {
  vi.spyOn(performance, "now")
    .mockReturnValueOnce(0)
    .mockReturnValueOnce(1)
    .mockReturnValue(90001);
  reply(404, null);
  expect(await collectTexUpstream()).toMatchObject({
    status: "unavailable",
    reason: "timeout",
  });
  expect(request).toHaveBeenCalledTimes(1);
});
