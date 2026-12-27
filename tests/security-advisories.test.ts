import { createHash, generateKeyPairSync, sign, verify } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  advisoryAffects,
  selectAndPrepareCandidate,
  bindAdvisoryPlatforms,
  validateAdvisoryProgress,
  advisoryHoldBranch,
  advisoryPublicationBranch,
  confirmAdvisoryHead,
  readAdvisoryHolds,
  advisoryIsFresh,
  effectiveAdvisories,
  evaluateAdvisories,
  fetchAdvisoryCatalog,
  maxAdvisoryBytes,
  parseAdvisoryCatalog,
} from "../deploy/scripts/security-advisories.mjs";
import {
  publicationEntries,
  readHistoricalBaseManifest,
} from "../deploy/ci/publish-renderer-advisories.mjs";
import {
  baseBindingArchive,
  registryClient,
} from "../deploy/scripts/ghcr-base-publication.mjs";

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
const sourceCommit = "a".repeat(40);
const publicationCommit = "b".repeat(40);
const priorCommit = "c".repeat(40);
const maxAgeMs = 3 * 86_400_000;
const catalog = {
  version: 2 as const,
  sourceCommit,
  publishedAt: advisory.publishedAt,
  advisories: [advisory],
};
const replacement = {
  ...advisory,
  id: "LR-2",
  publishedAt: "2025-01-02T00:00:00.000Z",
  fixedDigest: `sha256:${"3".repeat(64)}`,
  supersedes: [advisory.id],
};
const supersedingCatalog = {
  ...catalog,
  publishedAt: replacement.publishedAt,
  advisories: [advisory, replacement],
};
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const signed = (value: unknown) => {
  const payload = JSON.stringify(value);
  return {
    payload,
    bundle: {
      signature: sign(null, Buffer.from(payload), privateKey).toString(
        "base64",
      ),
    },
  };
};

const gitHash = (type: string, bytes: Buffer) =>
  createHash("sha1").update(`${type} ${bytes.length}\0`).update(bytes).digest();

function head(body: string, commit: string, branch: string) {
  const tree = gitHash(
    "tree",
    Buffer.concat([
      Buffer.from("100644 advisories.json\0"),
      gitHash("blob", Buffer.from(body)),
    ]),
  ).toString("hex");
  return Response.json({
    name: branch,
    commit: { sha: commit, commit: { tree: { sha: tree } } },
  });
}

function feed(
  body: string,
  { commit = publicationCommit, download = body } = {},
) {
  return vi.fn((url: string) =>
    url.startsWith("https://api.github.com/")
      ? head(body, commit, advisoryPublicationBranch)
      : new Response(download),
  );
}

describe("signed advisory catalog", () => {
  let directory: string;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "signed-advisory-test-"));
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2025-01-02T12:00:00.000Z"));
  });
  afterEach(async () => {
    vi.useRealTimers();
    await rm(directory, { recursive: true, force: true });
  });

  const verifier = vi.fn(async (args: string[]) => {
    const artifact = args[2];
    const proof = args[4];
    if (!artifact || !proof) throw new Error("Missing attestation inputs");
    expect(args.slice(5)).toEqual([
      "--repo",
      "n624-dev/latex-renderer",
      "--source-ref",
      "refs/heads/main",
      "--source-digest",
      sourceCommit,
      "--cert-identity",
      "https://github.com/n624-dev/latex-renderer/.github/workflows/renderer-security-advisories.yml@refs/heads/main",
      "--predicate-type",
      "https://slsa.dev/provenance/v1",
      "--deny-self-hosted-runners",
    ]);
    const { signature } = JSON.parse(await readFile(proof, "utf8")) as {
      signature: string;
    };
    if (
      !verify(
        null,
        await readFile(artifact),
        publicKey,
        Buffer.from(signature, "base64"),
      )
    )
      throw new Error("Signature verification failed");
  });

  const options = () => ({
    verify: verifier,
    directory,
    maxAgeMs,
    previous: undefined,
  });

  it("checks provenance and exact payload bytes at the immutable publication commit", async () => {
    const fetchImpl = feed(JSON.stringify(signed(catalog)));
    const got = await fetchAdvisoryCatalog({ ...options(), fetchImpl });
    expect(got).toMatchObject({ catalog, commit: publicationCommit });
    expect(fetchImpl).toHaveBeenCalledWith(
      `https://raw.githubusercontent.com/n624-dev/latex-renderer/${publicationCommit}/advisories.json`,
      { redirect: "error", cache: "no-store" },
    );
    const tampered = {
      ...signed(catalog),
      payload: JSON.stringify({ ...catalog, advisories: [] }),
    };
    await expect(
      fetchAdvisoryCatalog({
        ...options(),
        fetchImpl: feed(JSON.stringify(tampered)),
      }),
    ).rejects.toThrow("Signature verification failed");
    expect(await readdir(directory)).toEqual([]);
  });

  it("accepts optional signed severity and rejects unrecognized values", () => {
    for (const severity of [
      "CRITICAL",
      "HIGH",
      "MEDIUM",
      "LOW",
      "UNKNOWN",
      undefined,
    ]) {
      const value = { ...catalog, advisories: [{ ...advisory, severity }] };
      expect(
        parseAdvisoryCatalog(JSON.stringify(value)).advisories[0]?.severity,
      ).toBe(severity);
    }
    for (const severity of [null, "critical", "", 1])
      expect(() =>
        parseAdvisoryCatalog(
          JSON.stringify({
            ...catalog,
            advisories: [{ ...advisory, severity }],
          }),
        ),
      ).toThrow("severity");
  });

  it("ranks a same-snapshot revision first without authorizing an unsigned alternative", async () => {
    const other = "sha256:" + "3".repeat(64);
    const prepare = vi.fn((digest: string) =>
      digest === other
        ? Promise.reject(new Error("validation failed"))
        : Promise.resolve(digest),
    );
    await expect(
      selectAndPrepareCandidate(
        [fixedDigest, other],
        prepare,
        () => Promise.resolve(),
        undefined,
        {
          date: "2026-12-03",
          registry: () => ({
            tags: () => Promise.resolve(["2026-12-03", "2026-12-03-r2"]),
            manifest: (tag) =>
              Promise.resolve({
                digest: tag.endsWith("r2") ? other : affectedDigest,
              }),
          }),
        },
      ),
    ).resolves.toBe(fixedDigest);
    expect(prepare.mock.calls).toEqual([[other], [fixedDigest]]);
  });

  it("verifies an affected-only snapshot advisory without treating unknown Base identities as fixed", async () => {
    const entry = {
      id: advisory.id,
      cves: advisory.cves,
      publishedAt: advisory.publishedAt,
      expiresAt: advisory.expiresAt,
      affected: {
        snapshotRange: { from: "2024-12-01", through: "2025-01-01" },
      },
    };
    const notice = { ...catalog, advisories: [entry] };
    const verified = await fetchAdvisoryCatalog({
      ...options(),
      fetchImpl: feed(JSON.stringify(signed(notice))),
    });
    expect(
      evaluateAdvisories(verified.catalog, { snapshotDate: "2025-01-01" }),
    ).toEqual({
      affected: [entry],
      unresolved: [],
    });
    expect(evaluateAdvisories(verified.catalog, {})).toEqual({
      affected: [],
      unresolved: [entry],
    });
    for (const invalid of [null, "", affectedDigest.slice(1)]) {
      expect(() =>
        parseAdvisoryCatalog(
          JSON.stringify({
            ...notice,
            advisories: [{ ...entry, fixedDigest: invalid }],
          }),
        ),
      ).toThrow("Invalid advisory identity, fixed digest");
    }
  });

  it("rejects a still-fresh superseded catalog on first use", async () => {
    const old = JSON.stringify(signed(catalog));
    const current = JSON.stringify(signed(supersedingCatalog));
    await expect(
      fetchAdvisoryCatalog({
        ...options(),
        fetchImpl: feed(current, { download: old }),
      }),
    ).rejects.toThrow("bytes do not match the publication commit");
    const accepted = await fetchAdvisoryCatalog({
      ...options(),
      fetchImpl: feed(current),
    });
    expect(effectiveAdvisories(accepted.catalog)).toEqual([replacement]);
    await expect(
      confirmAdvisoryHead(
        accepted,
        feed(old, { commit: priorCommit }),
        maxAgeMs,
      ),
    ).rejects.toThrow("publication head changed");
    await expect(
      confirmAdvisoryHead(accepted, feed(current), maxAgeMs),
    ).resolves.toBeUndefined();
  });

  it("rejects older, rewritten, missing, stale empty and oversized evidence", async () => {
    const get = (
      body: string,
      previous?: Awaited<ReturnType<typeof fetchAdvisoryCatalog>>,
    ) =>
      fetchAdvisoryCatalog({ ...options(), previous, fetchImpl: feed(body) });
    const body = JSON.stringify(signed(catalog));
    const accepted = await get(body);
    await expect(get(body, accepted)).resolves.toEqual(accepted);
    await expect(
      fetchAdvisoryCatalog({
        ...options(),
        fetchImpl: () =>
          Response.json({ message: "Branch not found" }, { status: 404 }),
      }),
    ).rejects.toMatchObject({ code: "ADVISORY_UNPUBLISHED" });
    // Only GitHub's missing-branch answer confirms that nothing was published.
    for (const response of [
      () => new Response(null, { status: 404 }),
      () => Response.json({ message: "Not Found" }, { status: 404 }),
    ])
      await expect(
        fetchAdvisoryCatalog({
          ...options(),
          fetchImpl: response,
        }),
      ).rejects.toThrow("unexpected 404");
    const empty = JSON.stringify(
      signed({
        ...catalog,
        publishedAt: "2024-12-31T00:00:00.000Z",
        advisories: [],
      }),
    );
    await expect(get(empty, accepted)).rejects.toThrow("replayed");
    await expect(
      get(
        JSON.stringify(
          signed({
            ...catalog,
            publishedAt: replacement.publishedAt,
            advisories: [],
          }),
        ),
        accepted,
      ),
    ).rejects.toThrow("rewrote");
    await expect(get("x".repeat(maxAdvisoryBytes + 1))).rejects.toThrow(
      "size limit",
    );
    vi.setSystemTime(new Date("2025-01-06T00:00:00.000Z"));
    await expect(get(empty)).rejects.toThrow("checkpoint is stale");
    await expect(get(body, accepted)).rejects.toThrow("checkpoint is stale");
  });

  it("binds an affected index to authenticated native manifest and image digests", async () => {
    const imageManifestType = "application/vnd.oci.image.manifest.v1+json";
    const contentDigest = (contents: string) =>
      "sha256:" + createHash("sha256").update(contents).digest("hex");
    const contentsByDigest = new Map<string, string>();
    const add = (manifest: unknown) => {
      const contents = JSON.stringify(manifest);
      const digest = contentDigest(contents);
      contentsByDigest.set(digest, contents);
      return { digest, size: Buffer.byteLength(contents) };
    };
    const configs = ["8", "9"].map((digit) => "sha256:" + digit.repeat(64));
    const platforms = configs.map((config, index) => ({
      ...add({
        schemaVersion: 2,
        mediaType: imageManifestType,
        config: { digest: config },
      }),
      mediaType: imageManifestType,
      platform: { os: "linux", architecture: index === 0 ? "amd64" : "arm64" },
    }));
    const root = add({
      schemaVersion: 2,
      mediaType: "application/vnd.oci.image.index.v1+json",
      manifests: platforms,
    });
    const entry = { ...advisory, affected: { digests: [root.digest] } };
    const reviewed = parseAdvisoryCatalog(
      JSON.stringify({ ...catalog, advisories: [entry] }),
    );
    const registry = registryClient({
      fetchImpl: (input) => {
        const url = input instanceof Request ? input.url : input;
        const path = new URL(url).pathname;
        if (path === "/token")
          return Promise.resolve(Response.json({ token: "anonymous" }));
        const digest = path.split("/").at(-1) ?? "";
        return Promise.resolve(
          new Response(contentsByDigest.get(digest), {
            headers: { "docker-content-digest": digest },
          }),
        );
      },
    });
    const platformDigests = await bindAdvisoryPlatforms(
      reviewed,
      undefined,
      registry,
      false,
    );
    const signedCatalog = parseAdvisoryCatalog(
      JSON.stringify({ ...reviewed, platformDigests }),
    );
    for (const { digest } of platforms)
      expect(advisoryAffects(entry, { digest }, platformDigests)).toBe(true);
    for (const imageId of configs)
      expect(advisoryAffects(entry, { imageId }, platformDigests)).toBe(true);
    expect(
      advisoryAffects(entry, { digest: fixedDigest }, platformDigests),
    ).toBe(false);
    expect(() =>
      parseAdvisoryCatalog(
        JSON.stringify({
          ...signedCatalog,
          platformDigests: { ...platformDigests, [fixedDigest]: [configs[0]] },
        }),
      ),
    ).toThrow("shares a platform identity");
    expect(() =>
      validateAdvisoryProgress(signedCatalog, {
        ...signedCatalog,
        publishedAt: replacement.publishedAt,
        platformDigests: {},
      }),
    ).toThrow("rewrote");
    const child = platforms[0];
    if (!child) throw new Error("Missing fixture manifest");
    contentsByDigest.set(child.digest, "{}");
    await expect(
      bindAdvisoryPlatforms(reviewed, undefined, registry, false),
    ).rejects.toThrow("digest mismatch");
    expect(
      await bindAdvisoryPlatforms(reviewed, platformDigests, registry, false),
    ).toEqual(platformDigests);
  });

  it("holds a long-lived fix throughout staged publication, supersession and expiry", async () => {
    const longLived = { ...advisory, expiresAt: "2025-03-31T00:00:00.000Z" };
    const longReplacement = { ...replacement, expiresAt: longLived.expiresAt };
    const old = JSON.stringify(signed({ ...catalog, advisories: [longLived] }));
    const current = JSON.stringify(
      signed({
        ...supersedingCatalog,
        advisories: [longLived, longReplacement],
      }),
    );
    let published = old;
    const fetchImpl = (url: string) => {
      if (url.endsWith(advisoryPublicationBranch))
        return head(published, priorCommit, advisoryPublicationBranch);
      if (url.endsWith(advisoryHoldBranch))
        return head(current, publicationCommit, advisoryHoldBranch);
      return new Response(
        url.includes(publicationCommit) ? current : published,
      );
    };
    const get = (date: string) =>
      readAdvisoryHolds({ ...options(), fetchImpl, now: Date.parse(date) });
    expect(await get("2025-03-15T00:00:00.000Z")).toEqual(
      new Set([fixedDigest, replacement.fixedDigest]),
    );
    published = current;
    expect(await get("2025-03-15T00:00:00.000Z")).toEqual(
      new Set([replacement.fixedDigest]),
    );
    expect(await get(longLived.expiresAt)).toEqual(new Set());
  });

  it("validates calendar dates, expiration and supersession with snapshot ranges", () => {
    const replacement = {
      ...advisory,
      id: "LR-2",
      publishedAt: "2025-01-02T00:00:00.000Z",
      supersedes: ["LR-1"],
      withdrawsAffectedScope: ["LR-1"],
      affected: {
        snapshotRange: { from: "2025-01-01", through: "2025-01-31" },
      },
    };
    const next = {
      ...catalog,
      publishedAt: replacement.publishedAt,
      advisories: [advisory, replacement],
    };
    const parsed = parseAdvisoryCatalog(JSON.stringify(next));
    expect(effectiveAdvisories(parsed)).toEqual([replacement]);
    expect(
      advisoryIsFresh(replacement, Date.parse(replacement.expiresAt) - 1),
    ).toBe(true);
    expect(
      advisoryIsFresh(replacement, Date.parse(replacement.expiresAt)),
    ).toBe(false);
    expect(
      advisoryAffects(replacement, {
        digest: affectedDigest,
        snapshotDate: "2025-01-31",
      }),
    ).toBe(true);
    expect(
      advisoryAffects(replacement, {
        digest: affectedDigest,
        snapshotDate: "2025-02-01",
      }),
    ).toBe(false);
    expect(
      advisoryAffects(replacement, {
        digest: fixedDigest,
        snapshotDate: "2025-01-31",
      }),
    ).toBe(false);
    expect(() => {
      parseAdvisoryCatalog(
        JSON.stringify(next),
        Date.parse(advisory.publishedAt),
      );
    }).toThrow("publication time");
    expect(() => {
      parseAdvisoryCatalog(
        JSON.stringify({ ...next, advisories: [replacement] }),
      );
    }).toThrow("supersede");
    replacement.affected.snapshotRange.through = "2025-02-30";
    expect(() => {
      parseAdvisoryCatalog(JSON.stringify(next));
    }).toThrow("snapshot range");
  });

  it.each([
    [
      { digests: [affectedDigest, `sha256:${"4".repeat(64)}`] },
      { digests: [affectedDigest] },
    ],
    [
      { snapshotRange: { from: "2025-01-01", through: "2025-01-31" } },
      { snapshotRange: { from: "2025-01-02", through: "2025-01-31" } },
    ],
  ])(
    "requires a reviewed withdrawal to narrow affected scope",
    (prior, next) => {
      const entries = (withdrawals?: string[]) => [
        { ...advisory, affected: prior },
        {
          ...replacement,
          affected: next,
          ...(withdrawals ? { withdrawsAffectedScope: withdrawals } : {}),
        },
      ];
      const parse = (advisories: unknown[]) =>
        parseAdvisoryCatalog(
          JSON.stringify({
            ...supersedingCatalog,
            advisories,
          }),
        );
      expect(() => parse(entries())).toThrow(
        "must preserve affected Base scope",
      );
      expect(() => parse(entries(["LR-OTHER"]))).toThrow(
        "must name superseded advisories",
      );
      expect(effectiveAdvisories(parse(entries([advisory.id])))).toEqual([
        entries([advisory.id])[1],
      ]);
      const [original, narrowed] = entries();
      const effective = effectiveAdvisories(
        parse([original, { ...narrowed, affected: prior }]),
      );
      expect(
        effective.some((entry) =>
          advisoryAffects(entry, {
            digest: `sha256:${"4".repeat(64)}`,
            snapshotDate: "2025-01-01",
          }),
        ),
      ).toBe(true);
    },
  );
});

it("authenticates archived bytes for a deleted pre-cutover Base and names unbindable entries", async () => {
  const bytes = JSON.stringify({
    schemaVersion: 2,
    mediaType: "application/vnd.oci.image.manifest.v1+json",
    config: { digest: affectedDigest },
  });
  const digest = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
  const entry = { ...advisory, affected: { digests: [digest] } };
  const reviewed = { ...catalog, advisories: [entry] };
  const now = Date.parse(reviewed.publishedAt);
  const absent = vi.fn(() => Promise.resolve(null));
  const fetchImpl = vi.fn(() =>
    Promise.resolve(new Response(null, { status: 404 })),
  );
  const readGit = vi.fn((verb: string) => {
    if (verb === "ls-tree")
      return `100644 blob ${"f".repeat(40)}\tdeploy/advisories/manifests/${digest.slice(7)}.json`;
    if (verb === "cat-file") return "200";
    return JSON.stringify([bytes]);
  });
  const historical = baseBindingArchive({
    fetchImpl,
    readHistorical: (id) =>
      readHistoricalBaseManifest(id, sourceCommit, readGit),
  });
  await expect(
    bindAdvisoryPlatforms(
      reviewed,
      undefined,
      { manifest: absent },
      false,
      historical,
      now,
    ),
  ).resolves.toEqual({ [digest]: [affectedDigest] });
  expect(absent).not.toHaveBeenCalled();
  expect(readGit).toHaveBeenCalledWith(
    "show",
    `${sourceCommit}:deploy/advisories/manifests/${digest.slice(7)}.json`,
  );

  await expect(
    bindAdvisoryPlatforms(
      reviewed,
      undefined,
      { manifest: absent },
      false,
      undefined,
      now,
    ),
  ).rejects.toThrow(`Cannot bind Base ${digest} for advisory ${entry.id}`);
  const changed = baseBindingArchive({
    fetchImpl,
    readHistorical: () => JSON.stringify([bytes + " "]),
  });
  await expect(
    bindAdvisoryPlatforms(
      reviewed,
      undefined,
      { manifest: absent },
      false,
      changed,
      now,
    ),
  ).rejects.toThrow("Invalid archived Base manifest");

  const readReviewed = vi.fn(() => [entry]);
  expect(publicationEntries({ catalog }, true, readReviewed)).toEqual(
    catalog.advisories,
  );
  expect(readReviewed).not.toHaveBeenCalled();
  expect(publicationEntries({ catalog }, false, readReviewed)).toEqual([entry]);
  expect(() => publicationEntries(undefined, true, readReviewed)).toThrow(
    "No signed advisory publication",
  );
});
