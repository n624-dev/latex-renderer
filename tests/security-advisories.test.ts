import { generateKeyPairSync, sign, verify } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  advisoryAffects,
  advisoryIsFresh,
  effectiveAdvisories,
  fetchAdvisoryCatalog,
  maxAdvisoryBytes,
  parseAdvisoryCatalog,
} from "../deploy/scripts/security-advisories.mjs";

const affectedDigest = `sha256:${"1".repeat(64)}`;
const fixedDigest = `sha256:${"2".repeat(64)}`;
const advisory = {
  id: "LR-1",
  cves: ["CVE-2025-12345"],
  publishedAt: "2025-01-01T00:00:00.000Z",
  expiresAt: "2025-02-01T00:00:00.000Z",
  affected: { digests: [affectedDigest] },
  fixedDigest,
};
const catalog = { version: 1, publishedAt: advisory.publishedAt, advisories: [advisory] };
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const signed = (value: unknown) => {
  const payload = JSON.stringify(value);
  return { payload, bundle: { signature: sign(null, Buffer.from(payload), privateKey).toString("base64") } };
};

describe("signed advisory catalog", () => {
  let directory: string;
  beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), "signed-advisory-test-")); });
  afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

  const verifier = vi.fn(async (args: string[]) => {
    const artifact = args[2];
    const proof = args[4];
    if (!artifact || !proof) throw new Error("Missing attestation inputs");
    expect(args.slice(5)).toEqual([
      "--repo", "n624-dev/latex-renderer",
      "--source-ref", "refs/heads/main",
      "--cert-identity", "https://github.com/n624-dev/latex-renderer/.github/workflows/renderer-security-advisories.yml@refs/heads/main",
      "--predicate-type", "https://slsa.dev/provenance/v1", "--deny-self-hosted-runners",
    ]);
    const { signature } = JSON.parse(await readFile(proof, "utf8")) as { signature: string };
    if (!verify(null, await readFile(artifact), publicKey, Buffer.from(signature, "base64")))
      throw new Error("Signature verification failed");
  });

  it("checks provenance and verifies exact payload bytes before consuming any advisory", async () => {
    const fetchImpl = vi.fn(() => Response.json(signed(catalog)));
    const got = await fetchAdvisoryCatalog({ fetchImpl, verify: verifier, directory, previous: undefined });
    expect(got).toMatchObject({ catalog, digest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/) as unknown });
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://raw.githubusercontent.com/n624-dev/latex-renderer/renderer-security-advisories/advisories.json",
      { redirect: "error", cache: "no-store" },
    );
    const tampered = { ...signed(catalog), payload: JSON.stringify({ ...catalog, advisories: [] }) };
    await expect(fetchAdvisoryCatalog({
      fetchImpl: () => Response.json(tampered), verify: verifier, directory, previous: undefined,
    })).rejects.toThrow("Signature verification failed");
    expect(await readdir(directory)).toEqual([]);
  });

  it("rejects older, rewritten, missing and oversized evidence after a verified catalog", async () => {
    const options = { verify: verifier, directory };
    const get = (response: Response, previous: Awaited<ReturnType<typeof fetchAdvisoryCatalog>> = null) =>
      fetchAdvisoryCatalog({ ...options, previous, fetchImpl: () => response });
    const missing = () => new Response(null, { status: 404 });
    await expect(get(missing())).resolves.toBeNull();
    const accepted = await get(Response.json(signed(catalog)));
    await expect(get(Response.json(signed(catalog)), accepted)).resolves.toEqual(accepted);
    await expect(get(missing(), accepted)).rejects.toThrow("unavailable");
    await expect(get(Response.json(signed({
      ...catalog, publishedAt: "2024-12-31T00:00:00.000Z", advisories: [],
    })), accepted)).rejects.toThrow("replayed");
    await expect(get(Response.json(signed({
      ...catalog, publishedAt: "2025-01-02T00:00:00.000Z", advisories: [],
    })), accepted)).rejects.toThrow("rewrote");
    await expect(get(new Response("x".repeat(maxAdvisoryBytes + 1)))).rejects.toThrow("size limit");
  });

  it("validates calendar dates, expiration and supersession with snapshot ranges", () => {
    const replacement = {
      ...advisory,
      id: "LR-2",
      publishedAt: "2025-01-02T00:00:00.000Z",
      supersedes: ["LR-1"],
      affected: { snapshotRange: { from: "2025-01-01", through: "2025-01-31" } },
    };
    const next = { ...catalog, publishedAt: replacement.publishedAt, advisories: [advisory, replacement] };
    const parsed: unknown = parseAdvisoryCatalog(JSON.stringify(next));
    expect(effectiveAdvisories(parsed)).toEqual([replacement]);
    expect(advisoryIsFresh(replacement, Date.parse(replacement.expiresAt) - 1)).toBe(true);
    expect(advisoryIsFresh(replacement, Date.parse(replacement.expiresAt))).toBe(false);
    expect(advisoryAffects(replacement, { digest: affectedDigest, snapshotDate: "2025-01-31" })).toBe(true);
    expect(advisoryAffects(replacement, { digest: affectedDigest, snapshotDate: "2025-02-01" })).toBe(false);
    expect(advisoryAffects(replacement, { digest: fixedDigest, snapshotDate: "2025-01-31" })).toBe(false);
    expect(() => {
      parseAdvisoryCatalog(JSON.stringify(next), Date.parse(advisory.publishedAt));
    }).toThrow("publication time");
    expect(() => {
      parseAdvisoryCatalog(JSON.stringify({ ...next, advisories: [replacement] }));
    }).toThrow("supersede");
    replacement.affected.snapshotRange.through = "2025-02-30";
    expect(() => {
      parseAdvisoryCatalog(JSON.stringify(next));
    }).toThrow("snapshot range");
  });
});
