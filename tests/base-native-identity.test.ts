import { createHash } from "node:crypto";
import * as commandOutput from "../deploy/scripts/command-output.mjs";
import { expect, it, vi } from "vitest";
import {
  readLocalBaseMetadata,
  resolveBaseIdentity,
} from "../deploy/scripts/base-native-identity.mjs";
import { baseRepository } from "../deploy/scripts/ghcr-base-publication.mjs";
import {
  needsNativeBaseIdentity,
  selectAndPrepareCandidate,
} from "../deploy/scripts/security-advisories.mjs";

const hash = (bytes: string) =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
const platform = { os: "linux", architecture: "amd64" };
const config = JSON.stringify(platform);
const configId = hash(config);
const manifest = {
  schemaVersion: 2,
  mediaType: "application/vnd.oci.image.manifest.v1+json",
  config: { digest: configId },
};
const manifestBytes = JSON.stringify(manifest);
const manifestId = hash(manifestBytes);
const indexBytes = JSON.stringify({
  schemaVersion: 2,
  mediaType: "application/vnd.oci.image.index.v1+json",
  manifests: [
    {
      digest: manifestId,
      size: Buffer.byteLength(manifestBytes),
      mediaType: manifest.mediaType,
      platform,
    },
  ],
});
const indexId = hash(indexBytes);
const shortAlias = hash("registry alias");
const ref = (digest: string) => `${baseRepository}@${digest}`;

function member(
  name: string,
  data: string,
  type = "0",
  size = Buffer.byteLength(data),
) {
  const header = Buffer.alloc(512);
  header.write(name);
  header.write(size.toString(8).padStart(11, "0"), 124);
  header.fill(32, 148, 156);
  header.write(type, 156);
  header.write("ustar", 257);
  header.write(
    header
      .reduce((sum, byte) => sum + byte, 0)
      .toString(8)
      .padStart(6, "0") + "\0",
    148,
  );
  return Buffer.concat([
    header,
    Buffer.from(data),
    Buffer.alloc((512 - (size % 512)) % 512),
  ]);
}

async function readArchive(entries: Buffer[], id = configId, digests = [id]) {
  const capture = vi
    .spyOn(commandOutput, "runCapture")
    .mockImplementation((_, args, options) => {
      expect(args).toEqual(["image", "save", "--", id]);
      for (const entry of [...entries, Buffer.alloc(1024)]) {
        for (let offset = 0; offset < entry.length; offset += 317)
          options?.onStdout?.(entry.subarray(offset, offset + 317));
      }
      return Promise.resolve("");
    });
  try {
    return await readLocalBaseMetadata(id, digests, {
      env: {},
      timeoutMs: 100,
    });
  } finally {
    capture.mockRestore();
  }
}

const legacyName = `${configId.slice(7)}.json`;
const ociName = `blobs/sha256/${configId.slice(7)}`;
const legacy = member(legacyName, config);

it.each([legacyName, ociName])("streams and verifies %s", async (name) => {
  const entry = member(name, config);
  expect(
    await readArchive([member("layer.tar", "a".repeat(4096)), entry]),
  ).toEqual(new Map([[configId, Buffer.from(config)]]));
  expect(await readArchive([member(name, "{}")])).toEqual(new Map());
  await expect(readArchive([entry, entry])).rejects.toThrow(
    "Duplicate Base metadata member",
  );
  await expect(
    readArchive([member(name, "", "0", 2 * 1024 * 1024 + 1)]),
  ).rejects.toThrow("size limit");
});

it("uses a GNU long name for just the following member", async () => {
  const longName = member(
    "././@LongLink",
    `${"a".repeat(110)}/layer.tar\0`,
    "L",
  );
  expect(
    await readArchive([longName, member(legacyName, "{}"), legacy]),
  ).toEqual(new Map([[configId, Buffer.from(config)]]));
});

it("reads metadata after global PAX attributes", async () => {
  expect(
    await readArchive([member("GlobalHead", "12 uid=1000\n", "g"), legacy]),
  ).toEqual(new Map([[configId, Buffer.from(config)]]));
});

it("applies a per-entry PAX path only to the next member", async () => {
  const path = member("PaxHeader", `78 path=${legacyName}\n`, "x");
  expect(
    await readArchive([
      path,
      member("config", config),
      member("layer.tar", "data"),
    ]),
  ).toEqual(new Map([[configId, Buffer.from(config)]]));
});

it("selects only the requested image's root config file", async () => {
  expect(await readArchive([legacy], indexId, [indexId, configId])).toEqual(
    new Map(),
  );
  expect(await readArchive([legacy], configId, [manifestId])).toEqual(
    new Map(),
  );
  expect(
    await readArchive([
      member(`dir/../${legacyName}`, config),
      member(`/${legacyName}`, config),
      member(legacyName, config, "2"),
    ]),
  ).toEqual(new Map());
});

it("uses OCI metadata in either member order even when verification fails", async () => {
  const invalid = member(ociName, "{}");
  expect(await readArchive([legacy, invalid])).toEqual(new Map());
  expect(await readArchive([invalid, legacy])).toEqual(new Map());
  expect(await readArchive([legacy, member("oci-layout", "{}")])).toEqual(
    new Map(),
  );
  expect(
    await readArchive([member(ociName, config), member(legacyName, "{}")]),
  ).toEqual(new Map([[configId, Buffer.from(config)]]));
});

const legacyBytes = JSON.stringify({
  ...platform,
  rootfs: { type: "layers", diff_ids: [hash("layer")] },
});
const legacyId = hash(legacyBytes);
const signedManifest = hash(
  JSON.stringify({ ...manifest, config: { digest: legacyId } }),
);
const legacyEntry = member(`${legacyId.slice(7)}.json`, legacyBytes);

it("recovers a legacy config and requires a signed manifest binding to complete the pair", async () => {
  const id = legacyId;
  const resolve = (
    bindings: Record<string, string[]>,
    entries = [legacyEntry],
  ) =>
    resolveBaseIdentity(id, undefined, platform, {
      inspect: () =>
        Promise.resolve({
          Id: id,
          Os: platform.os,
          Architecture: platform.architecture,
          RepoDigests: [ref(signedManifest)],
        }),
      bindings,
      readMetadata: (image, digests) => readArchive(entries, image, digests),
    });
  const partial = await resolve({});
  expect(partial.identity).toEqual({
    kind: "config",
    config: id,
    manifest: null,
    platform,
  });
  expect(needsNativeBaseIdentity(partial)).toBe(true);
  const bindings = { [signedManifest]: [id] };
  expect((await resolve(bindings)).nativeDigests).toEqual([signedManifest, id]);
  expect(
    (await resolve(bindings, [legacyEntry, legacyEntry])).identity,
  ).toBeNull();
});

it.each([
  { name: "no RepoDigests", aliases: [] },
  { name: "a saved index", aliases: [signedManifest], saved: indexId },
  { name: "another alias first", aliases: [shortAlias, signedManifest] },
  {
    name: "two matching manifests",
    aliases: [signedManifest],
    ambiguous: true,
  },
])(
  "checks signed bindings for a verified legacy config with $name",
  async ({ aliases, saved, ambiguous }) => {
    const id = legacyId;
    const result = await resolveBaseIdentity(
      id,
      saved ? { imageId: id, digest: saved } : undefined,
      platform,
      {
        inspect: () =>
          Promise.resolve({
            Id: id,
            Os: platform.os,
            Architecture: platform.architecture,
            RepoDigests: aliases.map(ref),
          }),
        registry: { manifest: () => Promise.resolve(null) },
        bindings: {
          [indexId]: [signedManifest, id],
          [signedManifest]: [id],
          ...(ambiguous ? { [shortAlias]: [id] } : {}),
        },
        readMetadata: (image, digests) =>
          readArchive([legacyEntry], image, digests),
      },
    );
    expect(result.digest).toBe(saved ?? aliases[0] ?? id);
    expect(result.nativeDigests).toEqual(
      ambiguous ? [id] : [signedManifest, id],
    );
    expect(needsNativeBaseIdentity(result)).toBe(ambiguous ?? false);
  },
);

it.each([
  ["--help", [configId]],
  [ref(indexId), [configId]],
  [indexId, ["blobs/sha256/invalid"]],
])(
  "rejects invalid Base metadata export parameters for %s",
  async (id, digests) => {
    await expect(
      readLocalBaseMetadata(id, digests, { env: {}, timeoutMs: 100 }),
    ).rejects.toThrow("Invalid immutable Base metadata request");
  },
);

it.each([
  {
    name: "registry config ID with a RepoDigest",
    id: configId,
    alias: manifestId,
    kind: "config",
  },
  {
    name: "registry config ID with a saved digest and no RepoDigests",
    id: configId,
    savedDigest: manifestId,
    kind: "config",
  },
  { name: "native manifest ID", id: manifestId, kind: "manifest" },
  { name: "dangling local index", id: indexId, kind: "index" },
  {
    name: "index under a pruned recorded alias",
    id: indexId,
    savedDigest: shortAlias,
    kind: "index",
  },
  {
    name: "manager-built config",
    id: configId,
    localBuild: true,
    savedDigest: configId,
    kind: "local-build",
  },
  {
    name: "unverified config with legacy singleton evidence",
    id: configId,
    localBuild: false,
    savedDigest: configId,
    kind: null,
  },
  {
    name: "host platform mismatch",
    id: indexId,
    architecture: "arm64",
    kind: null,
  },
  { name: "immutable ID unavailable", id: indexId, missing: true, kind: null },
])(
  "resolves $name",
  async ({
    id,
    alias,
    savedDigest,
    localBuild,
    architecture,
    kind,
    missing,
  }) => {
    const inspect = vi.fn(() => {
      if (missing) return Promise.reject(new Error("image unavailable"));
      return Promise.resolve({
        Id: id,
        Os: "linux",
        Architecture: architecture ?? "amd64",
        RepoDigests: alias ? [ref(alias)] : [],
      });
    });
    const blobs = new Map([
      [indexId, indexBytes],
      [manifestId, manifestBytes],
      [configId, config],
    ]);
    const readMetadata = vi.fn((_id: string, digests: string[]) =>
      Promise.resolve(
        new Map(
          digests.flatMap((digest) => {
            const bytes = blobs.get(digest);
            return bytes ? [[digest, Buffer.from(bytes)] as const] : [];
          }),
        ),
      ),
    );
    const resolved = await resolveBaseIdentity(
      id,
      savedDigest
        ? {
            imageId: id,
            digest: savedDigest,
            ref: savedDigest === configId ? id : ref(savedDigest),
            ...(localBuild !== undefined
              ? { localBuild, nativeDigests: [id] }
              : {}),
          }
        : undefined,
      platform,
      {
        inspect,
        readMetadata,
        metadataTimeoutMs: 1_000,
        registry: {
          manifest(digest) {
            if (digest !== manifestId) return Promise.resolve(null);
            return Promise.resolve({
              digest,
              bytes: manifestBytes,
              size: Buffer.byteLength(manifestBytes),
              manifest,
            });
          },
        },
      },
    );
    expect(inspect.mock.calls).toEqual([[id]]);
    expect(resolved.localMissing).toBe(missing ?? false);
    expect(resolved.digest).toBe(
      missing ? undefined : (savedDigest ?? alias ?? id),
    );
    expect(resolved.identity).toEqual(
      kind
        ? {
            ...(kind === "index" ? { index: indexId } : {}),
            manifest: kind === "local-build" ? null : manifestId,
            config: configId,
            kind,
            platform,
          }
        : null,
    );
    expect(needsNativeBaseIdentity(resolved)).toBe(!kind);
    if (kind === "index")
      expect(readMetadata.mock.calls.every(([ref]) => ref === id)).toBe(true);
    if (missing || architecture || localBuild)
      expect(readMetadata).not.toHaveBeenCalled();
  },
);

it("rejects a saved pair that conflicts with Docker's selected manifest", async () => {
  const platformDigest = { digest: manifestId };
  const result = await resolveBaseIdentity(
    indexId,
    {
      imageId: indexId,
      nativeDigests: [shortAlias, configId],
    },
    platform,
    {
      inspect: () =>
        Promise.resolve({
          Id: indexId,
          Os: platform.os,
          Architecture: platform.architecture,
        }),
      inspectIndex: () =>
        Promise.resolve({
          Id: indexId,
          Descriptor: { digest: indexId },
          Manifests: [
            {
              ID: manifestId,
              Descriptor: platformDigest,
              Kind: "image",
              Available: true,
              ImageData: { Platform: platform },
            },
          ],
        }),
      bindings: { [manifestId]: [configId] },
    },
  );
  expect(result.identity).toBeNull();
  expect(result.localMissing).toBe(false);
});

it.each([
  "verified manifest",
  "different config",
  "different platform",
] as const)(
  "checks signed metadata for a dangling config ID with a %s",
  async (kind) => {
    const otherManifest = {
      ...manifest,
      config: { digest: hash("another config") },
    };
    const returned = kind === "different config" ? otherManifest : manifest;
    const bytes = JSON.stringify(returned);
    const signedManifest = hash(bytes);
    const lookup = vi.fn((digest: string) =>
      Promise.resolve(
        digest === signedManifest
          ? {
              digest,
              bytes,
              size: Buffer.byteLength(bytes),
              manifest: returned,
            }
          : null,
      ),
    );
    const result = await resolveBaseIdentity(
      configId,
      {
        imageId: configId,
        digest: indexId,
      },
      platform,
      {
        inspect: () =>
          Promise.resolve({
            Id: configId,
            Os: platform.os,
            Architecture:
              kind === "different platform" ? "arm64" : platform.architecture,
            RepoDigests: [],
          }),
        registry: { manifest: lookup },
        bindings: { [indexId]: [configId], [signedManifest]: [configId] },
      },
    );
    expect(lookup.mock.calls).toEqual(
      kind === "different platform" ? [] : [[indexId], [signedManifest]],
    );
    expect(result.identity).toEqual(
      kind === "verified manifest"
        ? { manifest: manifestId, config: configId, platform, kind: "config" }
        : null,
    );
    expect(result.buildRef).toBe(configId);
  },
);

it("verifies signed index members across bindings before resolving a dangling config ID", async () => {
  const otherConfig = hash(
    JSON.stringify({ ...platform, architecture: "arm64" }),
  );
  const otherManifest = { ...manifest, config: { digest: otherConfig } };
  const otherBytes = JSON.stringify(otherManifest);
  const otherManifestId = hash(otherBytes);
  const metadata = new Map([
    [otherManifestId, { manifest: otherManifest, bytes: otherBytes }],
    [manifestId, { manifest, bytes: manifestBytes }],
  ]);
  const lookup = vi.fn((digest: string) => {
    const found = metadata.get(digest);
    return Promise.resolve(
      found ? { ...found, digest, size: Buffer.byteLength(found.bytes) } : null,
    );
  });
  const result = await resolveBaseIdentity(configId, undefined, platform, {
    inspect: () =>
      Promise.resolve({
        Id: configId,
        Os: platform.os,
        Architecture: platform.architecture,
        RepoDigests: [],
      }),
    registry: { manifest: lookup },
    bindings: {
      [indexId]: [
        hash("pruned native manifest"),
        configId,
        otherManifestId,
        otherConfig,
      ].sort(),
      [shortAlias]: [manifestId, configId, otherManifestId, otherConfig].sort(),
    },
  });
  expect(lookup.mock.calls.slice(0, 3)).toEqual([
    [configId],
    [indexId],
    [shortAlias],
  ]);
  expect(lookup).toHaveBeenCalledWith(otherManifestId);
  expect(result.identity).toEqual({
    manifest: manifestId,
    config: configId,
    platform,
    kind: "config",
  });
  expect(result.buildRef).toBe(configId);
});

it("leaves a missing index unresolved when its saved pair is for another platform", async () => {
  const result = await resolveBaseIdentity(
    indexId,
    {
      imageId: indexId,
      nativeDigests: [manifestId, configId],
      nativePlatform: { os: "linux", architecture: "arm64" },
    },
    platform,
    {
      inspect: () => Promise.reject(new Error("image unavailable")),
    },
  );
  expect(result.identity).toBeNull();
  expect(result.nativeDigests).toBeUndefined();
  expect(result.localMissing).toBe(true);
});

it.each([
  {
    name: "no candidates",
    candidates: [],
    fail: [],
    attempts: [],
    selected: null,
  },
  {
    name: "first candidate passes",
    candidates: ["b", "a"],
    fail: [],
    attempts: ["a"],
    selected: "a",
  },
  {
    name: "the preferred Base",
    candidates: ["b", "a"],
    preferred: "b",
    fail: [],
    attempts: ["b"],
    selected: "b",
  },
  {
    name: "candidate failures",
    candidates: ["c", "b", "a", "a"],
    fail: ["a", "b"],
    attempts: ["a", "b", "c"],
    selected: "c",
  },
  {
    name: "all candidates fail",
    candidates: ["b", "a", "b"],
    fail: ["a", "b"],
    attempts: ["a", "b"],
    selected: null,
  },
])(
  "tries signed fixes in stable order with $name",
  async ({ candidates, fail, attempts, selected, preferred }) => {
    const failedDigests = new Set<string>(fail);
    const prepare = vi.fn((digest: string) => {
      if (failedDigests.has(digest)) return Promise.reject(new Error(digest));
      return Promise.resolve(digest);
    });
    const onFailure = vi.fn(() => Promise.resolve());
    const selection = selectAndPrepareCandidate(
      candidates,
      prepare,
      onFailure,
      preferred,
    );
    if (fail.length && !selected)
      await expect(selection).rejects.toThrow(fail[0]);
    else await expect(selection).resolves.toBe(selected);
    expect(prepare.mock.calls).toEqual(attempts.map((digest) => [digest]));
    expect(onFailure).toHaveBeenCalledTimes(fail.length);
    for (const [index, digest] of fail.entries())
      expect(onFailure).toHaveBeenNthCalledWith(
        index + 1,
        digest,
        expect.any(Error),
      );
  },
);
