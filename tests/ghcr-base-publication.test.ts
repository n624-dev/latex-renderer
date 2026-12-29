import { createHash } from "node:crypto";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  bindAdvisoryPlatforms,
  parseAdvisoryCatalog,
} from "../deploy/scripts/security-advisories.mjs";
import {
  publishWithAdvisoryKeeps,
  readReviewedAdvisories,
  verifyFixedBases,
} from "../deploy/ci/publish-renderer-advisories.mjs";
import {
  baseBindingArchive,
  basePlatforms,
  nativeBaseDigest,
  planBase,
  promoteBase,
  periodPinStore,
  type PeriodPins,
  publicationIndex,
  publishBase,
  registryClient,
  releasedAdvisoryDigest,
  releasedAdvisoryIndex,
  stageBase,
  uploadBase,
  verifyBaseConfig,
  verifyPeriodTag,
  type Architecture,
  type Identity,
  type ImageConfig,
  type Manifest,
  type Receipt,
  type Registry,
} from "../deploy/scripts/ghcr-base-publication.mjs";

vi.mock("node:timers/promises", () => ({
  setTimeout: vi.fn(() => Promise.resolve()),
}));

const hash = (bytes: string) =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
const pin: Identity = {
  date: "2026-10-15",
  canonical: "https://texlive.info/tlnet-archive/2026/10/15/tlnet",
  installer: "b".repeat(128),
  commit: "c".repeat(40),
  runId: "123",
  attempt: "2",
};
const imageType = "application/vnd.oci.image.manifest.v1+json";
function config(architecture: Architecture): ImageConfig {
  return {
    os: "linux",
    architecture,
    config: {
      Labels: {
        "org.opencontainers.image.title": "latex-renderer-texlive",
        "jp.n624.latex-renderer.texlive.profile-kind":
          "language-neutral-maximal",
        "jp.n624.latex-renderer.base-kind": "texlive-only-v1",
        "jp.n624.latex-renderer.texlive.repository": pin.canonical,
        "jp.n624.latex-renderer.texlive.installer-sha512": pin.installer,
      },
    },
  };
}
function receipt(architecture: Architecture, mediaType = imageType): Receipt {
  const imageId = hash(JSON.stringify(config(architecture)));
  const bytes = JSON.stringify({
    schemaVersion: 2,
    mediaType,
    config: { digest: imageId },
  });
  return {
    schema: 1,
    validated: true,
    ...pin,
    architecture,
    imageId,
    manifest: {
      mediaType,
      digest: hash(bytes),
      size: Buffer.byteLength(bytes),
    },
  };
}
const receipts = () => [receipt("amd64"), receipt("arm64")];
function remote(bytes: string) {
  return {
    bytes,
    digest: hash(bytes),
    size: Buffer.byteLength(bytes),
    manifest: JSON.parse(bytes) as Manifest,
  };
}
function fixture() {
  const documents = new Map<string, string>();
  for (const record of receipts())
    documents.set(
      record.manifest.digest,
      JSON.stringify({
        schemaVersion: 2,
        mediaType: imageType,
        config: { digest: record.imageId },
      }),
    );
  const manifest = vi.fn<Registry["manifest"]>((reference) =>
    Promise.resolve(
      documents.has(reference) ? remote(documents.get(reference) ?? "") : null,
    ),
  );
  const put = vi.fn<Registry["put"]>((tag, bytes) => {
    documents.set(tag, bytes);
    return Promise.resolve();
  });
  const readConfig = vi.fn<Registry["config"]>((digest) => {
    for (const arch of ["amd64", "arm64"] as const)
      if (receipt(arch).imageId === digest)
        return Promise.resolve(config(arch));
    return Promise.reject(new Error("Unknown fixture config"));
  });
  return {
    registry: { manifest, put, config: readConfig },
    documents,
    put,
    manifest,
  };
}

describe("advisory publication", () => {
  it("publishes an authenticated binding after the affected daily index and children age out of GHCR", async () => {
    const { registry, documents, manifest } = fixture();
    const annotations = new Map<string, { tag: string; message: string }>();
    const references = new Map<
      string,
      { ref: string; object: { type: string; sha: string } }
    >();
    const fetchImpl: typeof fetch = (url, init) => {
      const path =
        new URL(url instanceof Request ? url.url : url).pathname.split(
          "/git/",
        )[1] ?? "";
      if (path === "tags" && typeof init?.body === "string") {
        const annotation = JSON.parse(init.body) as {
          tag: string;
          message: string;
        };
        const sha = hash(annotation.tag).slice(7, 47);
        annotations.set(sha, annotation);
        return Promise.resolve(Response.json({ sha }, { status: 201 }));
      }
      if (path === "refs" && typeof init?.body === "string") {
        const { ref, sha } = JSON.parse(init.body) as {
          ref: string;
          sha: string;
        };
        const reference = { ref, object: { type: "tag", sha } };
        references.set(ref, reference);
        return Promise.resolve(Response.json(reference, { status: 201 }));
      }
      if (path.startsWith("tags/")) {
        const sha = path.slice(5);
        const annotation = annotations.get(sha);
        if (annotation)
          return Promise.resolve(
            Response.json({
              ...annotation,
              sha,
              object: { type: "commit", sha: pin.commit },
            }),
          );
      }
      const reference = references.get("refs/" + path.slice(4));
      if (reference) return Promise.resolve(Response.json(reference));
      return Promise.resolve(new Response(null, { status: 404 }));
    };
    const archive = baseBindingArchive({
      token: "fixture",
      commit: pin.commit,
      fetchImpl,
    });
    const affected = await publishBase(receipts(), pin, registry, archive);
    expect(
      references.has(`refs/tags/ghcr-base-bindings/${affected.slice(7)}`),
    ).toBe(true);
    const child = receipt("amd64");
    // Simulate an index archived by the previous publication code.
    references.delete(
      `refs/tags/ghcr-base-bindings/${child.manifest.digest.slice(7)}`,
    );
    const indexBytes = documents.get(pin.date);
    if (!indexBytes) throw new Error("Missing published index");
    documents.clear();
    await archive.save(indexBytes, registry);
    expect(await archive.read(child.manifest.digest)).toEqual([child.imageId]);
    const fixedManifests = receipts().map((record) => {
      const imageId = hash(`fixed-${record.architecture}`);
      const contents = JSON.stringify({
        schemaVersion: 2,
        mediaType: imageType,
        config: { digest: imageId },
      });
      const { digest, size } = remote(contents);
      documents.set(digest, contents);
      return {
        ...record,
        imageId,
        manifest: { digest, size, mediaType: imageType },
      };
    });
    const fixedIndex = publicationIndex(fixedManifests, pin);
    const fixed = hash(fixedIndex);
    documents.set(fixed, fixedIndex);
    const now = Date.now();
    const publishedAt = new Date(now - 1_000).toISOString();
    const reviewed = parseAdvisoryCatalog(
      JSON.stringify({
        version: 2,
        sourceCommit: pin.commit,
        publishedAt,
        advisories: [
          {
            id: "LR-AGED-OUT",
            cves: ["CVE-2026-12345"],
            fixedDigest: fixed,
            affected: { digests: [affected, child.manifest.digest].sort() },
            publishedAt,
            expiresAt: new Date(now + 60_000).toISOString(),
          },
        ],
      }),
    );
    expect(await manifest(affected)).toBeNull();
    manifest.mockClear();
    const bindings = await bindAdvisoryPlatforms(
      reviewed,
      undefined,
      registry,
      true,
      baseBindingArchive({ fetchImpl }),
    );
    const signedPayload = parseAdvisoryCatalog(
      JSON.stringify({ ...reviewed, platformDigests: bindings }),
    );
    expect(signedPayload.platformDigests?.[affected]).toEqual(
      receipts()
        .flatMap((item) => [item.manifest.digest, item.imageId])
        .sort(),
    );
    expect(signedPayload.platformDigests?.[fixed]).toEqual(
      fixedManifests
        .flatMap((item) => [item.manifest.digest, item.imageId])
        .sort(),
    );
    expect(signedPayload.platformDigests?.[child.manifest.digest]).toEqual([
      child.imageId,
    ]);
    expect(manifest).not.toHaveBeenCalledWith(affected);
    expect(manifest).not.toHaveBeenCalledWith(child.manifest.digest);
    const annotation = [...annotations.values()].find((value) =>
      value.tag.endsWith(affected.slice(7)),
    );
    if (!annotation) throw new Error("Missing archived metadata");
    const [index, firstChild, secondChild] = JSON.parse(annotation.message) as [
      string,
      string,
      string,
    ];
    annotation.message = JSON.stringify([index, firstChild + " ", secondChild]);
    await expect(archive.read(affected)).rejects.toThrow(
      "Cannot verify advisory Base platform manifest",
    );
    const fallback = vi.fn(() =>
      JSON.stringify([index, firstChild, secondChild]),
    );
    await expect(
      baseBindingArchive({ fetchImpl, readHistorical: fallback }).readIndex(
        affected,
      ),
    ).rejects.toThrow("Cannot verify advisory Base platform manifest");
    expect(fallback).not.toHaveBeenCalled();
  });

  it("recovers historical index strings exactly and rejects missing or conflicting child proof", async () => {
    const { documents } = fixture();
    const parent = publicationIndex(receipts(), pin) + "\n";
    const digest = hash(parent);
    const amd = documents.get(receipt("amd64").manifest.digest);
    const arm = documents.get(receipt("arm64").manifest.digest);
    if (!amd || !arm) throw new Error("Missing child fixture");
    const archive = (contents: string | null) =>
      baseBindingArchive({
        fetchImpl: () => Promise.resolve(new Response(null, { status: 404 })),
        readHistorical: () => contents,
      });
    expect(await archive(null).readIndex(digest)).toBeNull();
    const historical = archive(JSON.stringify([parent, amd, arm]));
    expect((await historical.readIndex(digest))?.bytes).toBe(parent);
    expect(await historical.read(digest)).toEqual(
      receipts()
        .flatMap((r) => [r.imageId, r.manifest.digest])
        .sort(),
    );
    const single = archive(JSON.stringify([amd]));
    expect(await single.read(hash(amd))).toEqual([receipt("amd64").imageId]);
    await expect(single.readIndex(hash(amd))).rejects.toThrow();
    for (const contents of [
      JSON.stringify([parent.trim(), amd, arm]),
      JSON.stringify([parent, amd]),
      JSON.stringify([parent, amd, amd]),
      JSON.stringify([parent, amd, arm + " "]),
      " ".repeat(2 * 1024 ** 2) + JSON.stringify([parent, amd, arm]),
    ])
      await expect(archive(contents).readIndex(digest)).rejects.toThrow();

    const changed = arm.replace(
      receipt("arm64").imageId,
      receipt("amd64").imageId,
    );
    const conflict = parent.replace(hash(arm), hash(changed));
    const wrongSize = parent.replace(
      '"size":' + String(amd.length),
      '"size":1',
    );
    for (const [index, child] of [
      [conflict, changed],
      [wrongSize, arm],
    ] as const)
      await expect(
        archive(JSON.stringify([index, amd, child])).readIndex(hash(index)),
      ).rejects.toThrow();
  });

  it("verifies legacy-compatible keep tags before publishing and releases superseded and expired holds", async () => {
    const { documents, registry } = fixture();
    const original = publicationIndex(receipts(), pin);
    const replacement = JSON.stringify({
      ...remote(original).manifest,
      annotations: { fixture: "replacement" },
    });
    const first = hash(original),
      second = hash(replacement);
    expect(first).not.toBe(second);
    documents.set(first, original);
    documents.set(second, replacement);
    const oldTag = `advisory-keep-${first.slice(7)}`,
      newTag = `advisory-keep-${second.slice(7)}`;
    documents.set(oldTag, original);
    const publishedAt = "2026-12-01T00:00:00.000Z";
    const expiresAt = "2026-12-03T00:00:00.000Z";
    const catalog = {
      advisories: [
        { id: "LR-FIRST", fixedDigest: first, publishedAt, expiresAt },
        {
          id: "LR-SECOND",
          supersedes: ["LR-FIRST"],
          fixedDigest: second,
          publishedAt,
          expiresAt,
        },
      ],
    };
    const inventory = () =>
      new Map(
        [...documents]
          .filter(([tag]) => tag.startsWith("advisory-keep-"))
          .map(([tag, bytes]) => [tag, hash(bytes)]),
      );
    const now = Date.parse("2026-12-02T00:00:00.000Z");
    const wait = vi.fn(() => Promise.resolve());
    const readKeepTags = vi
      .fn(inventory)
      .mockReturnValueOnce(new Map([[oldTag, first]]));
    await publishWithAdvisoryKeeps(catalog, {
      registry,
      publicRegistry: registry,
      readKeepTags,
      now,
      wait,
      publish() {
        expect(inventory()).toEqual(
          new Map([
            [oldTag, first],
            [newTag, second],
          ]),
        );
      },
    });
    expect(wait).toHaveBeenCalledTimes(1);
    expect(inventory()).toEqual(
      new Map([
        [oldTag, releasedAdvisoryDigest],
        [newTag, second],
      ]),
    );

    await expect(
      publishWithAdvisoryKeeps(catalog, {
        registry,
        publicRegistry: registry,
        readKeepTags: inventory,
        now: Date.parse(expiresAt),
        publish() {
          throw new Error("Publication rejected");
        },
      }),
    ).rejects.toThrow("Publication rejected");
    expect(inventory().get(newTag)).toBe(second);
    await publishWithAdvisoryKeeps(catalog, {
      registry,
      publicRegistry: registry,
      readKeepTags: inventory,
      now: Date.parse(expiresAt),
      publish() {
        expect(inventory().get(newTag)).toBe(second);
      },
    });
    expect(inventory().get(newTag)).toBe(releasedAdvisoryDigest);
    expect((await registry.manifest(newTag))?.manifest.manifests).toEqual([]);
    expect(documents.get(second)).toBe(replacement);
  });

  it("reads advisory claims only from the selected regular file at the reviewed commit", () => {
    const path = "deploy/advisories/catalog.json";
    const git = vi.fn((command: string) =>
      command === "ls-tree"
        ? `100644 blob ${"a".repeat(40)}\t${path}`
        : '[{"id":"LR-REVIEWED"}]',
    );
    expect(readReviewedAdvisories("catalog", pin.commit, git)).toEqual([
      { id: "LR-REVIEWED" },
    ]);
    expect(git.mock.calls).toEqual([
      ["ls-tree", pin.commit, "--", path],
      ["show", `${pin.commit}:${path}`],
    ]);
    expect(() => readReviewedAdvisories("../other", pin.commit, git)).toThrow(
      "catalog ID",
    );
    git.mockReturnValue(`120000 blob ${"a".repeat(40)}\t${path}`);
    expect(() => readReviewedAdvisories("catalog", pin.commit, git)).toThrow(
      "committed regular file",
    );
  });

  it("checks both platform manifests before offering a long-lived fix", async () => {
    const { documents, registry } = fixture();
    const bytes = publicationIndex(receipts(), pin);
    const fixedDigest = hash(bytes);
    documents.set(fixedDigest, bytes);
    const catalog = {
      advisories: [
        {
          fixedDigest,
          publishedAt: "2026-10-15T00:00:00.000Z",
          expiresAt: "2027-01-12T00:00:00.000Z",
        },
      ],
    };
    const now = Date.parse("2026-12-01T00:00:00.000Z");
    await expect(
      verifyFixedBases(catalog, registry, now),
    ).resolves.toBeUndefined();
    expect(registry.config).toHaveBeenCalledTimes(2);
    documents.delete(receipt("arm64").manifest.digest);
    await expect(verifyFixedBases(catalog, registry, now)).rejects.toThrow(
      "Published native Base is missing",
    );
  });

  it("publishes affected-only evidence without looking up or holding a fixed Base", async () => {
    const { registry } = fixture();
    const publishedAt = "2026-12-01T00:00:00.000Z";
    const affected = hash("affected index");
    const platformDigests = { [affected]: [hash("affected platform")] };
    const catalog = parseAdvisoryCatalog(
      JSON.stringify({
        version: 2,
        sourceCommit: pin.commit,
        publishedAt,
        advisories: [
          {
            id: "LR-AFFECTED",
            cves: ["CVE-2026-12345"],
            affected: { digests: [affected] },
            publishedAt,
            expiresAt: "2026-12-30T00:00:00.000Z",
          },
        ],
      }),
      Date.parse(publishedAt),
    );
    expect(
      await bindAdvisoryPlatforms(catalog, platformDigests, registry),
    ).toEqual(platformDigests);
    const publish = vi.fn();
    await publishWithAdvisoryKeeps(
      { ...catalog, platformDigests },
      {
        registry,
        publicRegistry: registry,
        readKeepTags: () => new Map(),
        publish,
        now: Date.parse(publishedAt),
      },
    );
    expect(publish).toHaveBeenCalledOnce();
    expect(registry.manifest).not.toHaveBeenCalled();
    expect(registry.put).not.toHaveBeenCalled();
  });
});

function pinApiFixture() {
  const root = "https://api.github.com/repos/n624-dev/latex-renderer/git/";
  const refs = new Map<string, string>();
  const tags = new Map<
    string,
    { tag: string; message: string; object: { type: string } }
  >();
  let hidden: string | null = null;
  const fetchImpl: typeof fetch = (input, init) => {
    if (typeof input !== "string" || !input.startsWith(root))
      throw new Error("Unexpected pin request");
    const path = input.slice(root.length);
    const body = JSON.parse(
      typeof init?.body === "string" ? init.body : "{}",
    ) as Record<string, string>;
    if (
      init?.method === "POST" &&
      path === "tags" &&
      body.tag &&
      body.message
    ) {
      const sha = hash(JSON.stringify(body)).slice(-40);
      tags.set(sha, {
        tag: body.tag,
        message: body.message,
        object: { type: "commit" },
      });
      return Promise.resolve(Response.json({ sha }, { status: 201 }));
    }
    if (init?.method === "POST" && path === "refs" && body.ref && body.sha) {
      if (refs.has(body.ref))
        return Promise.resolve(new Response(null, { status: 422 }));
      refs.set(body.ref, body.sha);
      return Promise.resolve(
        Response.json(
          { ref: body.ref, object: { type: "tag", sha: body.sha } },
          { status: 201 },
        ),
      );
    }
    if (init?.method === "GET" && path.startsWith("ref/")) {
      const ref = `refs/${path.slice(4)}`;
      const sha = refs.get(ref);
      if (!sha || (hidden && ref.endsWith(`/${hidden}`)))
        return Promise.resolve(new Response(null, { status: 404 }));
      return Promise.resolve(
        Response.json({ ref, object: { type: "tag", sha } }),
      );
    }
    if (init?.method === "GET" && path.startsWith("tags/")) {
      const sha = path.slice(5);
      const record = tags.get(sha);
      if (record) return Promise.resolve(Response.json({ sha, ...record }));
    }
    throw new Error("Unexpected pin operation");
  };
  return {
    refs,
    hide: (tag: string | null) => {
      hidden = tag;
    },
    connect: () =>
      periodPinStore({ token: "fixture", commit: pin.commit, fetchImpl }),
  };
}

describe("immutable dual-native Base publication", () => {
  const now = () => new Date("2026-12-01T00:00:00Z");
  const weekly = "weekly-2026-W49";
  const monthly = "monthly-2026-12";

  function promotionFixture() {
    const base = fixture();
    const bytes = publicationIndex(receipts(), pin);
    const index = remote(bytes);
    base.documents.set(index.digest, bytes);
    base.documents.set(pin.date, bytes);
    const choices = new Map<string, string>();
    const pins: PeriodPins = {
      read: (tag) => Promise.resolve(choices.get(tag) ?? null),
      claim: (tag, digest) => {
        const chosen = choices.get(tag) ?? digest;
        choices.set(tag, chosen);
        return Promise.resolve(chosen);
      },
    };
    return { ...base, index, pins, pause: vi.fn(() => Promise.resolve()) };
  }

  it.each([
    ["delayed", 2],
    ["missing", 5],
    ["conflict", 0],
  ] as const)("checks a %s date with a single write", async (state, waits) => {
    const { registry, put, manifest, documents } = fixture();
    const other = receipt("arm64");
    const conflict = documents.get(other.manifest.digest);
    if (!conflict) throw new Error("Missing fixture");
    vi.mocked(delay).mockClear();
    put.mockImplementation((tag, bytes) => {
      if (state === "delayed") {
        documents.set(tag, bytes);
        manifest.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
      } else if (state === "conflict") {
        documents.set(tag, conflict);
      }
      return Promise.resolve();
    });
    const publication = publishBase(receipts(), pin, registry);
    if (state === "delayed")
      await expect(publication).resolves.toBe(
        hash(publicationIndex(receipts(), pin)),
      );
    else
      await expect(publication).rejects.toThrow(
        state === "missing" ? /after 6 reads.*absent/ : other.manifest.digest,
      );
    expect(put).toHaveBeenCalledOnce();
    expect(delay).toHaveBeenCalledTimes(waits);
  });

  it("rejects a third latest digest immediately", async () => {
    const { registry, index, pins, pause, documents, put } = promotionFixture();
    documents.set(
      "latest",
      JSON.stringify({ ...index.manifest, annotations: { name: "old" } }),
    );
    const conflict = JSON.stringify({
      ...index.manifest,
      annotations: { name: "new" },
    });
    put.mockImplementationOnce(() => {
      documents.set("latest", conflict);
      return Promise.resolve();
    });
    await expect(
      promoteBase(index.digest, pin.date, registry, pins, pause, now),
    ).rejects.toThrow(hash(conflict));
    expect(put).toHaveBeenCalledOnce();
    expect(pause).not.toHaveBeenCalled();
  });

  it("confirms a delayed latest update without writing the tag again", async () => {
    const { registry, manifest, index, put, pins, pause, documents } =
      promotionFixture();
    const previous = remote(
      JSON.stringify({
        ...index.manifest,
        annotations: { fixture: "previous" },
      }),
    );
    manifest
      .mockResolvedValueOnce(index)
      .mockResolvedValueOnce(index)
      .mockResolvedValueOnce(previous)
      .mockResolvedValueOnce(previous)
      .mockResolvedValueOnce(previous)
      .mockResolvedValueOnce(previous)
      .mockResolvedValueOnce(null);
    documents.set(weekly, previous.bytes);
    documents.set(monthly, previous.bytes);
    await pins.claim(weekly, previous.digest);
    await pins.claim(monthly, previous.digest);
    await expect(
      promoteBase(index.digest, pin.date, registry, pins, pause, now),
    ).resolves.toBeUndefined();
    expect(manifest.mock.calls.map(([reference]) => reference)).toEqual([
      index.digest,
      pin.date,
      weekly,
      monthly,
      "latest",
      "latest",
      "latest",
      "latest",
    ]);
    expect(pause.mock.calls).toEqual([[1000], [2000]]);
    expect(put.mock.calls).toEqual([["latest", index.bytes]]);
  });

  it("fails after six reads if latest keeps returning a different digest", async () => {
    const { registry, manifest, index, put, pins, pause, documents } =
      promotionFixture();
    const previous = remote(
      JSON.stringify({
        ...index.manifest,
        annotations: { fixture: "previous" },
      }),
    );
    manifest.mockImplementation((reference) =>
      Promise.resolve(
        reference === "latest"
          ? previous
          : documents.has(reference)
            ? remote(documents.get(reference) ?? "")
            : null,
      ),
    );
    await expect(
      promoteBase(index.digest, pin.date, registry, pins, pause),
    ).rejects.toThrow("not confirmed after 6 reads");
    expect(
      manifest.mock.calls.filter(([reference]) => reference === "latest"),
    ).toHaveLength(7);
    expect(pause.mock.calls).toEqual([[1000], [2000], [4000], [8000], [15000]]);
    expect(put.mock.calls).toEqual([["latest", index.bytes]]);
  });

  it("keeps manifest integrity errors fatal during latest confirmation", async () => {
    const { registry, manifest, index, put, pins, pause } = promotionFixture();
    manifest
      .mockResolvedValueOnce(index)
      .mockResolvedValueOnce(index)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error("Registry manifest digest mismatch"));
    await expect(
      promoteBase(index.digest, pin.date, registry, pins, pause),
    ).rejects.toThrow("Registry manifest digest mismatch");
    expect(manifest).toHaveBeenCalledTimes(6);
    expect(pause).not.toHaveBeenCalled();
    expect(put).toHaveBeenCalledOnce();
  });

  it("refuses to promote if the immutable date no longer points to the verified digest", async () => {
    const { registry, index, put, pins, pause, documents } = promotionFixture();
    documents.delete(pin.date);
    await expect(
      promoteBase(index.digest, pin.date, registry, pins, pause),
    ).rejects.toThrow("Dated Base identity changed before promotion");
    expect(put).not.toHaveBeenCalled();
    expect(pause).not.toHaveBeenCalled();
  });

  it("waits after failed Monday and month-start validation, then fixes both periods to the first successful revision", async () => {
    const { registry, index, put, pins, pause, documents } = promotionFixture();
    const first = () => new Date("2027-02-01T00:00:00Z");
    await expect(
      promoteBase(index.digest, "2027-02-01", registry, pins, pause, first),
    ).rejects.toThrow("identity changed");
    expect(put).not.toHaveBeenCalled();
    const revision = "2027-02-01-r2";
    documents.set(revision, index.bytes);
    const retry = () => new Date("2027-02-02T00:00:00Z");
    await promoteBase(index.digest, revision, registry, pins, pause, retry);
    const newer = remote(
      JSON.stringify({ ...index.manifest, annotations: { fixture: "urgent" } }),
    );
    documents.set(newer.digest, newer.bytes);
    documents.set("2027-02-01-r3", newer.bytes);
    await promoteBase(
      newer.digest,
      "2027-02-01-r3",
      registry,
      pins,
      pause,
      retry,
    );
    expect(documents.get("weekly-2027-W05")).toBe(index.bytes);
    expect(documents.get("monthly-2027-02")).toBe(index.bytes);
    expect(documents.get("latest")).toBe(newer.bytes);
  });

  it("pins the first verified digest and keeps it across reruns and newer Daily publications", async () => {
    const { registry, index, put, pins, pause, documents } = promotionFixture();
    await promoteBase(index.digest, pin.date, registry, pins, pause, now);
    expect(put.mock.calls).toEqual([
      ["latest", index.bytes],
      [weekly, index.bytes],
      [monthly, index.bytes],
    ]);

    const next = remote(
      JSON.stringify({ ...index.manifest, annotations: { fixture: "next" } }),
    );
    const nextDate = "2026-12-02";
    documents.set(nextDate, next.bytes);
    documents.set(next.digest, next.bytes);
    put.mockClear();
    await promoteBase(index.digest, pin.date, registry, pins, pause, now);
    await promoteBase(
      next.digest,
      nextDate,
      registry,
      pins,
      pause,
      () => new Date(`${nextDate}T00:00:00Z`),
    );
    expect(put.mock.calls).toEqual([
      ["latest", index.bytes],
      ["latest", next.bytes],
    ]);
    expect(documents.get(weekly)).toBe(index.bytes);
    expect(documents.get(monthly)).toBe(index.bytes);
  });

  it("uses the recorded choices after latest publication fails before either period write", async () => {
    const { registry, index, put, pins, pause, documents } = promotionFixture();
    const next = remote(
      JSON.stringify({ ...index.manifest, annotations: { fixture: "next" } }),
    );
    const nextDate = "2026-12-03";
    documents.set(nextDate, next.bytes);
    documents.set(next.digest, next.bytes);
    put.mockRejectedValueOnce(new Error("Registry write failed"));
    await expect(
      promoteBase(index.digest, pin.date, registry, pins, pause, now),
    ).rejects.toThrow("write failed");
    expect(documents.has(weekly)).toBe(false);
    expect(documents.has(monthly)).toBe(false);

    await promoteBase(
      next.digest,
      nextDate,
      registry,
      pins,
      pause,
      () => new Date(`${nextDate}T00:00:00Z`),
    );
    expect(documents.get("latest")).toBe(next.bytes);
    expect(documents.get(weekly)).toBe(index.bytes);
    expect(documents.get(monthly)).toBe(index.bytes);
    expect(documents.has("monthly-2026-10")).toBe(false);
  });

  it.each([weekly, monthly])(
    "replays %s with the original digest after a lost reply and stale 404",
    async (tag) => {
      const { registry, manifest, index, put, pause, documents } =
        promotionFixture();
      const api = pinApiFixture();
      let lostReply = false;
      put.mockImplementation((name, bytes) => {
        expect(api.refs.size).toBe(2);
        documents.set(name, bytes);
        if (name === tag && !lostReply) {
          lostReply = true;
          return Promise.reject(new Error("Registry reply lost"));
        }
        return Promise.resolve();
      });
      await expect(
        promoteBase(
          index.digest,
          pin.date,
          registry,
          api.connect(),
          pause,
          now,
        ),
      ).rejects.toThrow("Registry reply lost");
      expect(documents.get(tag)).toBe(index.bytes);

      const newer = remote(
        JSON.stringify({
          ...index.manifest,
          annotations: { fixture: "newer" },
        }),
      );
      const newerDate = "2026-12-02";
      documents.set(newerDate, newer.bytes);
      documents.set(newer.digest, newer.bytes);
      const get = manifest.getMockImplementation();
      if (!get) throw new Error("Missing registry fixture");
      let stale = true;
      manifest.mockImplementation((reference) => {
        if (reference === tag && stale) {
          stale = false;
          return Promise.resolve(null);
        }
        return get(reference);
      });

      await promoteBase(
        newer.digest,
        newerDate,
        registry,
        api.connect(),
        pause,
        now,
      );

      expect(stale).toBe(false);
      expect(put.mock.calls.filter(([name]) => name === tag)).toEqual([
        [tag, index.bytes],
        [tag, index.bytes],
      ]);
      expect(documents.get(tag)).toBe(index.bytes);
      expect(documents.get("latest")).toBe(newer.bytes);
      expect(api.refs.size).toBe(2);
    },
  );

  it("stops before registry writes when a pin conflict is still unreadable", async () => {
    const { registry, index, put, pause } = promotionFixture();
    const api = pinApiFixture();
    await api.connect().claim(weekly, receipt("amd64").imageId);
    api.hide(weekly);
    await expect(
      promoteBase(index.digest, pin.date, registry, api.connect(), pause, now),
    ).rejects.toThrow("HTTP 422");
    expect(put).not.toHaveBeenCalled();
    api.hide(null);
    expect(await api.connect().read(weekly)).toBe(receipt("amd64").imageId);
  });

  it("fails when an acknowledged period write resolves to a different digest", async () => {
    const { registry, index, put, pins, pause, documents } = promotionFixture();
    const other = JSON.stringify({
      ...index.manifest,
      annotations: { fixture: "other" },
    });
    put.mockImplementation((tag, bytes) => {
      documents.set(tag, tag === weekly ? other : bytes);
      return Promise.resolve();
    });
    await expect(
      promoteBase(index.digest, pin.date, registry, pins, pause, now),
    ).rejects.toThrow(`${weekly} promotion digest not confirmed`);
    expect(put.mock.calls).toEqual([
      ["latest", index.bytes],
      [weekly, index.bytes],
    ]);
  });

  it("requires independent pins for existing period tags in promotion and retention", async () => {
    const { registry, index, put, pause, documents } = promotionFixture();
    const api = pinApiFixture();
    const pins = api.connect();
    const expectedRef = `refs/tags/ghcr-period/${weekly}`;
    const backfill = readFileSync(
      resolve("docs/renderer-image-ci.md"),
      "utf8",
    ).split("## Server image update policy")[0];
    expect(backfill).toContain("`refs/tags/ghcr-period/<tag>`");
    const repointed = remote(
      JSON.stringify({
        ...index.manifest,
        annotations: { fixture: "repointed" },
      }),
    );
    documents.set(weekly, repointed.bytes);
    documents.set(repointed.digest, repointed.bytes);
    await expect(
      promoteBase(index.digest, pin.date, registry, pins, pause, now),
    ).rejects.toThrow(expectedRef);
    await expect(
      verifyPeriodTag(weekly, registry, pins, repointed.digest),
    ).rejects.toThrow(expectedRef);
    expect(await pins.read(weekly)).toBeNull();
    expect(put).not.toHaveBeenCalled();
    await pins.claim(weekly, index.digest);
    expect(api.refs.has(expectedRef)).toBe(true);
    await expect(
      verifyPeriodTag(weekly, registry, pins, repointed.digest),
    ).rejects.toThrow("does not match its recorded period pin");
    documents.set(weekly, index.bytes);
    await expect(
      verifyPeriodTag(weekly, registry, pins, index.digest),
    ).resolves.toBeUndefined();
  });

  it("preserves a reviewed legacy Weekly tag and pins new tags across UTC period boundaries", async () => {
    const { registry, index, put, pins, pause, documents } = promotionFixture();
    const legacy = documents.get(receipt("amd64").manifest.digest);
    if (!legacy) throw new Error("Missing legacy fixture");
    documents.set("weekly-2026-W52", legacy);
    await pins.claim("weekly-2026-W52", hash(legacy));
    for (const at of [
      "2026-12-27T23:59:59Z",
      "2026-12-28T00:00:00Z",
      "2027-01-01T00:00:00Z",
      "2027-01-04T00:00:00Z",
    ])
      await promoteBase(
        index.digest,
        pin.date,
        registry,
        pins,
        pause,
        () => new Date(at),
      );
    expect(put.mock.calls.filter(([tag]) => tag !== "latest")).toEqual([
      [monthly, index.bytes],
      ["weekly-2026-W53", index.bytes],
      ["monthly-2027-01", index.bytes],
      ["weekly-2027-W01", index.bytes],
    ]);
    expect(documents.get("weekly-2026-W52")).toBe(legacy);
    expect(await pins.read("weekly-2026-W52")).toBe(hash(legacy));
  });

  it.each(["amd64", "arm64"] as const)(
    "pins the published index before provisioning the native %s host",
    async (arch) => {
      const { registry, documents } = fixture();
      const bytes = publicationIndex(receipts(), pin);
      documents.set("latest", bytes);
      expect(await nativeBaseDigest(arch, registry)).toBe(hash(bytes));
    },
  );
  it("refuses ARM provisioning against a legacy amd64-only latest", async () => {
    const { registry, documents } = fixture();
    documents.set(
      "latest",
      documents.get(receipt("amd64").manifest.digest) ?? "",
    );
    expect(await nativeBaseDigest("amd64", registry)).toBe(
      receipt("amd64").manifest.digest,
    );
    await expect(nativeBaseDigest("arm64", registry)).rejects.toThrow(
      "before ARM host acceptance",
    );
  });
  it("plans both native builds only for a new or already multi-platform date", async () => {
    const { registry, documents, put } = fixture();
    expect(await planBase(pin.date, registry)).toMatchObject({
      mode: "create",
      architectures: ["amd64", "arm64"],
    });
    documents.set(pin.date, publicationIndex(receipts(), pin));
    expect(await planBase(pin.date, registry)).toMatchObject({
      mode: "reuse",
      architectures: ["amd64", "arm64"],
    });
    expect(put).not.toHaveBeenCalled();
  });
  it("keeps existing amd64 dates immutable, with no ARM relabel or latest promotion", async () => {
    const { registry, documents, put } = fixture();
    documents.set(
      pin.date,
      documents.get(receipt("amd64").manifest.digest) ?? "",
    );
    expect(await planBase(pin.date, registry)).toMatchObject({
      mode: "legacy",
      architectures: ["amd64"],
    });
    await expect(publishBase(receipts(), pin, registry)).rejects.toThrow(
      "exactly amd64 and arm64",
    );
    expect(put).not.toHaveBeenCalled();
  });
  it("publishes one exact OCI index after checking both digest-only uploads and configs", async () => {
    const { registry, put } = fixture();
    const bytes = publicationIndex(receipts(), pin);
    expect(await publishBase(receipts().reverse(), pin, registry)).toBe(
      hash(bytes),
    );
    expect(put.mock.calls).toEqual([[pin.date, bytes]]);
    expect(registry.config).toHaveBeenCalledTimes(2);
    expect(put.mock.calls.every(([tag]) => tag !== "latest")).toBe(true);
    expect(await publishBase(receipts(), pin, registry)).toBe(hash(bytes));
    expect(put).toHaveBeenCalledTimes(1);
  });
  it.each([
    "date",
    "installer",
    "canonical",
    "commit",
    "runId",
    "attempt",
  ] as const)(
    "rejects another %s before any registry mutation",
    async (key) => {
      const { registry, put } = fixture();
      const records = receipts();
      const first = records[0];
      if (!first) throw new Error("Missing fixture");
      first[key] += "different";
      await expect(publishBase(records, pin, registry)).rejects.toThrow(
        "receipt",
      );
      expect(put).not.toHaveBeenCalled();
    },
  );
  it.each(
    [
      [],
      [receipt("amd64")],
      [receipt("amd64"), receipt("amd64")],
      [{ ...receipt("amd64"), validated: false }, receipt("arm64")],
      [{ ...receipt("amd64"), imageId: "local-tag" }, receipt("arm64")],
    ].map((records) => ({ records })),
  )("requires two unique successful native validations", ({ records }) => {
    expect(() => publicationIndex(records, pin)).toThrow();
  });
  it("does not recreate a changed immutable date", async () => {
    const { registry, documents, put } = fixture();
    const changed = receipts();
    if (!changed[0]) throw new Error("Missing fixture");
    changed[0].manifest.digest = `sha256:${"f".repeat(64)}`;
    documents.set(pin.date, publicationIndex(changed, pin));
    await expect(publishBase(receipts(), pin, registry)).rejects.toThrow(
      "Immutable date changed",
    );
    expect(put).not.toHaveBeenCalled();
  });
  it("fails closed if a date appears immediately before publication", async () => {
    const { registry, manifest, put } = fixture();
    const read = manifest.getMockImplementation();
    if (!read) throw new Error("Missing fixture");
    let dateReads = 0;
    manifest.mockImplementation((ref) =>
      ref === pin.date && ++dateReads === 2
        ? Promise.resolve(remote(publicationIndex(receipts(), pin)))
        : read(ref),
    );
    await expect(publishBase(receipts(), pin, registry)).rejects.toThrow(
      "appeared",
    );
    expect(put).not.toHaveBeenCalled();
  });
  it("does not publish with a missing or altered remote component", async () => {
    const { registry, documents, put } = fixture();
    documents.delete(receipt("arm64").manifest.digest);
    await expect(publishBase(receipts(), pin, registry)).rejects.toThrow(
      "receipt",
    );
    expect(put).not.toHaveBeenCalled();
  });
  it.each([
    "os",
    "architecture",
    "title",
    "kind",
    "repository",
    "installer",
    "runtime",
    "languages",
  ])("rejects mismatched Base %s", (field) => {
    const value = config("arm64");
    const labels = value.config.Labels;
    if (!labels) throw new Error("Missing labels");
    if (field === "os") value.os = "windows";
    else if (field === "architecture") value.architecture = "amd64";
    else
      labels[
        (
          {
            title: "org.opencontainers.image.title",
            kind: "jp.n624.latex-renderer.base-kind",
            repository: "jp.n624.latex-renderer.texlive.repository",
            installer: "jp.n624.latex-renderer.texlive.installer-sha512",
            runtime: "jp.n624.latex-renderer.runtime-kind",
            languages: "jp.n624.latex-renderer.languages",
          } as Record<string, string>
        )[field] ?? "invalid"
      ] = "wrong";
    expect(() => verifyBaseConfig(value, "arm64", pin)).toThrow();
  });
  it.each([
    "../outside",
    "2028-01-01",
    "2027-02-29",
    "2026-02-30",
    "2026-13-01",
  ])("rejects invalid date %s before network access", async (date) => {
    const { registry, manifest } = fixture();
    await expect(planBase(date, registry)).rejects.toThrow();
    expect(manifest).not.toHaveBeenCalled();
  });
  it("plans a TeX Live 2026 snapshot dated in 2027", async () => {
    const { registry, manifest } = fixture();
    manifest.mockResolvedValue(null);
    await expect(planBase("2027-01-05", registry)).resolves.toBeDefined();
    expect(manifest).toHaveBeenCalled();
  });
  it("rejects extra, duplicate, nested and malformed platforms", () => {
    const index = JSON.parse(publicationIndex(receipts(), pin)) as Manifest;
    for (const manifests of [
      [],
      [...(index.manifests ?? []), ...(index.manifests ?? [])],
      [
        {
          ...receipt("amd64").manifest,
          platform: { os: "linux", architecture: "amd64" },
        },
        {
          ...receipt("arm64").manifest,
          platform: { os: "linux", architecture: "amd64" },
        },
      ],
      [
        {
          ...receipt("amd64").manifest,
          platform: { os: "linux", architecture: "amd64" },
        },
        {
          ...receipt("arm64").manifest,
          platform: { os: "windows", architecture: "arm64" },
        },
      ],
    ])
      expect(() => basePlatforms({ ...index, manifests })).toThrow();
  });
});

describe("bounded registry metadata transport", () => {
  it.each([401, 403, 429, 500])(
    "does not treat HTTP %s as an absent date",
    async (status) => {
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json({ token: "fixture" }))
        .mockResolvedValueOnce(new Response(null, { status }));
      await expect(
        planBase(pin.date, registryClient({ fetchImpl })),
      ).rejects.toThrow(`HTTP ${status}`);
    },
  );
  it("only manifest 404 means absent, and sends no write credentials during planning", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ token: "fixture" }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }));
    expect(
      await planBase(pin.date, registryClient({ fetchImpl })),
    ).toMatchObject({ mode: "create" });
    expect(fetchImpl.mock.calls[0]?.[1]?.headers).toEqual({});
    expect(
      fetchImpl.mock.calls.every(
        ([, init]) =>
          init?.redirect === "error" && init.signal instanceof AbortSignal,
      ),
    ).toBe(true);
  });
  it("checks response bytes and requested digest, not just the status", async () => {
    const bytes = publicationIndex(receipts(), pin);
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ token: "fixture" }))
      .mockResolvedValueOnce(
        new Response(bytes, {
          headers: { "docker-content-digest": receipt("amd64").imageId },
        }),
      );
    await expect(
      registryClient({ fetchImpl }).manifest(pin.date),
    ).rejects.toThrow("digest mismatch");
  });
  it("bounds metadata even without Content-Length", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ token: "fixture" }))
      .mockResolvedValueOnce(new Response("x".repeat(2 * 1024 ** 2 + 1)));
    await expect(
      registryClient({ fetchImpl }).manifest(pin.date),
    ).rejects.toThrow("Oversized");
  });
  it("requires authenticated confirmed index writes and never tags a Runtime", async () => {
    const bytes = publicationIndex(receipts(), pin);
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ token: "fixture" }))
      .mockResolvedValueOnce(
        new Response(null, {
          status: 201,
          headers: { "docker-content-digest": hash(bytes) },
        }),
      );
    await registryClient({ fetchImpl, actor: "fixture", token: "fixture" }).put(
      pin.date,
      bytes,
    );
    expect(fetchImpl.mock.calls[1]?.[1]).toMatchObject({
      method: "PUT",
      body: bytes,
      redirect: "error",
    });
    await expect(
      registryClient({ fetchImpl }).put(pin.date, bytes),
    ).rejects.toThrow("credentials");
    await expect(
      registryClient({ fetchImpl, actor: "fixture", token: "fixture" }).put(
        "runtime-v1-test",
        bytes,
      ),
    ).rejects.toThrow("date");
  });
  it("allows keep tags only for their exact Base or the shared release index", async () => {
    const bytes = publicationIndex(receipts(), pin);
    const fixed = hash(bytes);
    const tag = `advisory-keep-${fixed.slice(7)}`;
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ token: "fixture" }))
      .mockResolvedValueOnce(
        new Response(null, {
          status: 201,
          headers: { "docker-content-digest": fixed },
        }),
      )
      .mockResolvedValueOnce(
        new Response(null, {
          status: 201,
          headers: { "docker-content-digest": releasedAdvisoryDigest },
        }),
      );
    const registry = registryClient({
      fetchImpl,
      actor: "fixture",
      token: "fixture",
    });
    await expect(
      registry.put(`advisory-keep-${"0".repeat(64)}`, bytes),
    ).rejects.toThrow("must identify");
    await expect(registry.put("latest", releasedAdvisoryIndex)).rejects.toThrow(
      "exactly amd64 and arm64",
    );
    await registry.put(tag, bytes);
    await registry.put(tag, releasedAdvisoryIndex);
    expect(fetchImpl.mock.calls.slice(1).map(([url]) => url)).toEqual(
      Array<string>(2).fill(
        `https://ghcr.io/v2/n624-dev/latex-renderer-texlive/manifests/${tag}`,
      ),
    );
  });
  it.each(["weekly-2026-W53", "monthly-2027-01"])(
    "reads and writes a fixed tag %s with the verified index bytes and media type",
    async (tag) => {
      const index = JSON.parse(publicationIndex(receipts(), pin)) as Manifest;
      index.mediaType =
        "application/vnd.docker.distribution.manifest.list.v2+json";
      const bytes = JSON.stringify(index);
      const digest = hash(bytes);
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json({ token: "fixture" }))
        .mockResolvedValueOnce(new Response(null, { status: 404 }))
        .mockResolvedValueOnce(
          new Response(null, {
            status: 201,
            headers: { "docker-content-digest": digest },
          }),
        )
        .mockResolvedValueOnce(
          new Response(bytes, { headers: { "docker-content-digest": digest } }),
        );
      const registry = registryClient({
        fetchImpl,
        actor: "fixture",
        token: "fixture",
      });
      expect(await registry.manifest(tag)).toBeNull();
      await registry.put(tag, bytes);
      expect(await registry.manifest(tag)).toMatchObject({ digest, bytes });
      const [url, request] = fetchImpl.mock.calls[2] ?? [];
      expect(url).toBe(
        `https://ghcr.io/v2/n624-dev/latex-renderer-texlive/manifests/${tag}`,
      );
      expect(request).toMatchObject({ method: "PUT", body: bytes });
      expect(request?.headers).toMatchObject({
        "Content-Type": index.mediaType,
      });
    },
  );
  it("follows a signed GHCR config CDN URL without forwarding registry credentials", async () => {
    const bytes = JSON.stringify(config("arm64"));
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ token: "fixture" }))
      .mockResolvedValueOnce(
        new Response(null, {
          status: 307,
          headers: {
            location: "https://pkg-containers.githubusercontent.com/fixture",
          },
        }),
      )
      .mockResolvedValueOnce(new Response(bytes));
    expect(await registryClient({ fetchImpl }).config(hash(bytes))).toEqual(
      config("arm64"),
    );
    expect(fetchImpl.mock.calls[2]?.[1]?.headers).toBeUndefined();
    expect(fetchImpl.mock.calls[2]?.[1]?.redirect).toBe("error");
  });
  it.each([
    "http://pkg-containers.githubusercontent.com/fixture",
    "https://example.invalid/fixture",
    "https://pkg-containers.githubusercontent.com:444/fixture",
    "https://user@pkg-containers.githubusercontent.com/fixture",
  ])("rejects unsafe config redirect %s", async (location) => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ token: "fixture" }))
      .mockResolvedValueOnce(
        new Response(null, { status: 307, headers: { location } }),
      );
    await expect(
      registryClient({ fetchImpl }).config(receipt("arm64").imageId),
    ).rejects.toThrow("redirect");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
  it.each([200, 403, 429, 500])(
    "does not call an unconfirmed write successful (HTTP %s)",
    async (status) => {
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json({ token: "fixture" }))
        .mockResolvedValueOnce(new Response(null, { status }));
      await expect(
        registryClient({ fetchImpl, actor: "fixture", token: "fixture" }).put(
          pin.date,
          publicationIndex(receipts(), pin),
        ),
      ).rejects.toThrow("not confirmed");
    },
  );
});

describe.skipIf(process.platform === "win32")(
  "actual staging entry with tiny OCI transfer fixtures",
  () => {
    it.each([
      "success",
      "copy-failed",
      "wrong-config",
      "bad-json",
      "enospc",
      "peak-blocked",
    ])("cleans staging and issues no receipt on %s", async (mode) => {
      const root = mkdtempSync(join(tmpdir(), "base-stage-fixture-"));
      try {
        const bin = join(root, "bin");
        mkdirSync(bin);
        const value = config("arm64"),
          imageId = receipt("arm64").imageId;
        writeFileSync(
          join(bin, "docker"),
          `#!/bin/sh\nprintf '%s\\n' '${JSON.stringify({ Os: value.os, Architecture: value.architecture, Config: value.config, Id: imageId, Size: mode === "peak-blocked" ? Number.MAX_SAFE_INTEGER : 128 })}'\n`,
          { mode: 0o700 },
        );
        writeFileSync(
          join(bin, "skopeo"),
          `#!${process.execPath}
import fs from 'node:fs';
import path from 'node:path';
fs.appendFileSync(process.env.FIXTURE_TRACE,JSON.stringify(process.argv.slice(2))+'\\n');
if(['copy-failed','enospc'].includes(process.env.FIXTURE_MODE)) {process.stderr.write(process.env.FIXTURE_MODE==='enospc'?'ENOSPC':'copy failed');process.exit(1);}
const target=process.argv.at(-1).slice(4);fs.mkdirSync(target,{recursive:true});
const content={schemaVersion:2,mediaType:'application/vnd.docker.distribution.manifest.v2+json',config:{digest:process.env.FIXTURE_MODE==='wrong-config'?'sha256:'+'f'.repeat(64):${JSON.stringify(imageId)}}};
fs.writeFileSync(path.join(target,'manifest.json'),process.env.FIXTURE_MODE==='bad-json'?'{':JSON.stringify(content));
`,
          { mode: 0o700 },
        );
        const trace = join(root, "trace");
        const transferDirectory = join(root, "transfer");
        writeFileSync(trace, "");
        const staged = stageBase(
          "fixture-base",
          "arm64",
          pin,
          "",
          fixture().registry,
          {
            temporaryRoot: root,
            transferDirectory,
            space: () => Promise.resolve({ bavail: 12 * 1024 ** 3, bsize: 1 }),
            run: (program, args) =>
              execFileSync(join(bin, program), args, {
                encoding: "utf8",
                timeout: 10_000,
                env: {
                  ...process.env,
                  FIXTURE_MODE: mode,
                  FIXTURE_TRACE: trace,
                },
              }),
          },
        );
        if (mode === "success")
          await expect(staged).resolves.toMatchObject(
            receipt(
              "arm64",
              "application/vnd.docker.distribution.manifest.v2+json",
            ),
          );
        else
          await expect(staged).rejects.toThrow(
            (
              {
                "copy-failed": "Command failed",
                enospc: "ENOSPC",
                "wrong-config": "changed validated Base",
                "bad-json": "JSON",
                "peak-blocked": "peak disk",
              } as Record<string, string>
            )[mode],
          );
        expect(readdirSync(root).includes("transfer")).toBe(mode === "success");
        expect(
          readdirSync(root).filter((name) => name.startsWith("base-transfer-")),
        ).toEqual([]);
        const commands = readFileSync(trace, "utf8");
        expect(commands).not.toContain("docker://");
        if (mode === "peak-blocked") expect(commands).toBe("");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
    it("checks the receipt before uploading the exact validated layout by digest", async () => {
      const root = mkdtempSync(join(tmpdir(), "base-upload-fixture-"));
      try {
        const published = fixture();
        const staged = receipt(
          "arm64",
          "application/vnd.docker.distribution.manifest.v2+json",
        );
        const bytes = JSON.stringify({
          schemaVersion: 2,
          mediaType: staged.manifest.mediaType,
          config: { digest: staged.imageId },
        });
        published.documents.set(staged.manifest.digest, bytes);
        const manifest = join(root, "manifest.json");
        const run = vi.fn<(program: string, args: string[]) => void>();

        writeFileSync(manifest, bytes + "\n");
        await expect(
          uploadBase(root, staged, "arm64", pin, published.registry, run),
        ).rejects.toThrow("manifest does not match receipt");
        expect(run).not.toHaveBeenCalled();

        writeFileSync(manifest, bytes);
        await expect(
          uploadBase(root, staged, "arm64", pin, published.registry, run),
        ).resolves.toBeUndefined();
        expect(run).toHaveBeenCalledTimes(1);
        expect(run.mock.lastCall?.slice(0, 2)).toEqual([
          "skopeo",
          [
            "copy",
            "--retry-times",
            "3",
            "--preserve-digests",
            `dir:${root}`,
            `docker://ghcr.io/n624-dev/latex-renderer-texlive@${staged.manifest.digest}`,
          ],
        ]);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
    it("does not allow a standalone staging command on this application host", () => {
      const result = spawnSync(
        process.execPath,
        [
          resolve("deploy/scripts/ghcr-base-publication.mjs"),
          "stage",
          "unused",
          "unused",
        ],
        {
          encoding: "utf8",
          env: { ...process.env, GITHUB_ACTIONS: "", RUNNER_ENVIRONMENT: "" },
        },
      );
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("disposable hosted runner");
    });
  },
);

it("separates native validation, immutable publication, anonymous pulls and latest promotion", () => {
  const daily = readFileSync(
    ".github/workflows/renderer-image-daily.yml",
    "utf8",
  );
  expect(daily).toContain(
    "architecture: ${{ fromJSON(needs.validate-source.outputs.architectures) }}",
  );
  expect(daily).toContain("needs: [validate-source, build-base]");
  expect(daily).toContain("needs: [validate-source, build-base, upload-base]");
  expect(daily).toContain(
    "needs: [validate-source, publish-index, verify-public]",
  );
  expect(daily).toMatch(
    /^concurrency:\s+group: renderer-image-daily\s+cancel-in-progress: false$/m,
  );
  const promotion = daily.slice(
    daily.indexOf("  promote-latest:"),
    daily.indexOf("  registry-maintenance:"),
  );
  expect(promotion).toContain(
    "needs: [validate-source, publish-index, verify-public]",
  );
  expect(promotion).toContain(
    "github.event.inputs.texlive_date == 'latest' || github.event_name == 'schedule'",
  );
  expect(promotion).toContain(
    'ghcr-base-publication.mjs promote "$IMAGE_DIGEST"',
  );
  const maintenance = daily.slice(daily.indexOf("  registry-maintenance:"));
  expect(maintenance).not.toContain("ghcr-base-publication.mjs");
  expect(maintenance).toContain(
    "GHCR_PUBLICATION_DIGEST: ${{ needs.publish-index.outputs.digest }}",
  );
  expect(daily).toContain("architecture: [amd64, arm64]");
  expect(daily).toContain("ubuntu-24.04-arm");
  expect(daily).toContain("outputs.mode != 'legacy'");
  expect(daily).toContain("retention-days: 1");
  expect(daily).toContain(
    "validation-attempt: ${{ steps.plan.outputs.validation_attempt }}",
  );
  const receiptScope =
    "${{ github.run_id }}-${{ needs.validate-source.outputs.validation-attempt }}";
  for (const architecture of ["${{ matrix.architecture }}", "*"])
    expect(daily).toContain(`native-base-${architecture}-${receiptScope}`);
  expect(daily).toContain("overwrite: true");
  expect(daily).toContain(
    "if: always() && needs.validate-source.result == 'success'",
  );
  expect(daily).toMatch(
    /needs:\s*\[\s*validate-source,\s*build-base,\s*upload-base,\s*publish-index,\s*verify-public,\s*promote-latest,?\s*\]/,
  );
  expect(daily).not.toMatch(/setup-qemu|cache-to:|cache-from:/);
  expect(daily.indexOf("ci-validate-texlive-base.sh")).toBeLessThan(
    daily.indexOf("ghcr-base-publication.mjs stage"),
  );
  const legacyAndInstalled = ["legacy", "installed"];
  for (const name of ["server-release", "server-update-validation"]) {
    const workflow = readFileSync(`.github/workflows/${name}.yml`, "utf8");
    const matrix =
      workflow.match(
        /^ {2}update-e2e:\n(?: {4}.*\n)*? {6}matrix:\n((?: {8}.*\n)+)/m,
      )?.[1] ?? "";
    if (name === "server-release") {
      const [, configured = "[]", defaults = "[]"] =
        matrix.match(
          /^ {8}baseline: \$\{\{ fromJSON\(vars\.SERVER_UPDATE_PREDECESSOR_TAG != '' && '(\[[^']*\])' \|\| '(\[[^']*\])'\) \}\}$/m,
        ) ?? [];
      const defaultBaselines: unknown = JSON.parse(defaults);
      expect(defaultBaselines).toEqual(
        expect.arrayContaining(legacyAndInstalled),
      );
      expect(defaultBaselines).not.toContain("configured-predecessor");
      expect(JSON.parse(configured)).toEqual(
        expect.arrayContaining([
          ...legacyAndInstalled,
          "configured-predecessor",
        ]),
      );
      expect(matrix).toMatch(/^ {8}architecture: \[amd64\]$/m);
      for (const [baseline, architecture] of [
        ["native-arm64", "arm64"],
        ["previous-stable", "amd64"],
        ["compact-origin", "amd64"],
        ["predecessor", "amd64"],
        ["managed-predecessor", "amd64"],
      ]) {
        expect(matrix).toMatch(
          new RegExp(
            `^ {10}- baseline: ${baseline}\n {12}architecture: ${architecture}$`,
            "m",
          ),
        );
      }
    } else {
      const allBaselineTemplate =
        matrix.match(/format\('(\[[^']*\])'/)?.[1] ?? "[]";
      expect(JSON.parse(allBaselineTemplate.replace("{0}{1}", ""))).toEqual(
        expect.arrayContaining(legacyAndInstalled),
      );
      expect(matrix).toContain(
        '"baseline":"native-arm64","architecture":"arm64"',
      );
      expect(workflow).toContain("default: all");
    }
    expect(workflow).toContain("ubuntu-24.04-arm");
  }
  const host = readFileSync("deploy/ci/update-e2e.mjs", "utf8");
  expect(host).toContain('from "./update-baseline.mjs"');
  const baseline = readFileSync("deploy/ci/update-baseline.mjs", "utf8");
  expect(baseline).toContain('"native-arm64": `v${[1, 5, 0].join(".")}-rc.1`');
  expect(baseline).toContain(
    "Update baseline does not match the native host architecture",
  );
  const provision = readFileSync("deploy/ci/provision-update-host.mjs", "utf8");
  expect(
    provision.indexOf("const baseDigest = await nativeBaseDigest"),
  ).toBeLessThan(provision.indexOf('run("/bin/sh"'));
  expect(provision).toContain(
    'selector: { mode: "digest", value: baseDigest }',
  );
});
