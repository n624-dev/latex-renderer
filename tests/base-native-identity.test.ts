import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { readLocalBaseMetadata, resolveBaseIdentity } from "../deploy/scripts/base-native-identity.mjs";
import { baseRepository } from "../deploy/scripts/ghcr-base-publication.mjs";
import { needsNativeBaseIdentity, selectAndPrepareCandidate } from "../deploy/scripts/security-advisories.mjs";

const hash = (bytes: string) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
const platform = { os: "linux", architecture: "amd64" };
const config = JSON.stringify(platform);
const configId = hash(config);
const manifest = {
  schemaVersion: 2, mediaType: "application/vnd.oci.image.manifest.v1+json",
  config: { digest: configId },
};
const manifestBytes = JSON.stringify(manifest);
const manifestId = hash(manifestBytes);
const indexBytes = JSON.stringify({
  schemaVersion: 2, mediaType: "application/vnd.oci.image.index.v1+json",
  manifests: [{ digest: manifestId, size: Buffer.byteLength(manifestBytes), mediaType: manifest.mediaType, platform }],
});
const indexId = hash(indexBytes);
const shortAlias = hash("registry alias");
const ref = (digest: string) => `${baseRepository}@${digest}`;

it.each([
  ["--help", [configId]],
  [ref(indexId), [configId]],
  [indexId, ["blobs/sha256/invalid"]],
])("rejects invalid Base metadata export parameters for %s", async (id, digests) => {
  await expect(readLocalBaseMetadata(id, digests, { env: {}, timeoutMs: 100 }))
    .rejects.toThrow("Invalid immutable Base metadata request");
});

it.each([
  { name: "registry config ID with a RepoDigest", id: configId, alias: manifestId, kind: "config" },
  { name: "registry config ID with a saved digest and no RepoDigests", id: configId, savedDigest: manifestId, kind: "config" },
  { name: "native manifest ID", id: manifestId, kind: "manifest" },
  { name: "dangling local index", id: indexId, kind: "index" },
  { name: "index under a pruned recorded alias", id: indexId, savedDigest: shortAlias, kind: "index" },
  { name: "manager-built config", id: configId, localBuild: true, savedDigest: configId, kind: "local-build" },
  { name: "unverified config with legacy singleton evidence", id: configId, localBuild: false, savedDigest: configId, kind: null },
  { name: "host platform mismatch", id: indexId, architecture: "arm64", kind: null },
  { name: "immutable ID unavailable", id: indexId, missing: true, kind: null },
])("resolves $name", async ({ id, alias, savedDigest, localBuild, architecture, kind, missing }) => {
  const inspect = vi.fn(() => {
    if (missing) return Promise.reject(new Error("image unavailable"));
    return Promise.resolve({
      Id: id, Os: "linux", Architecture: architecture ?? "amd64", RepoDigests: alias ? [ref(alias)] : [],
    });
  });
  const blobs = new Map([[indexId, indexBytes], [manifestId, manifestBytes], [configId, config]]);
  const readMetadata = vi.fn((_id: string, digests: string[]) =>
    Promise.resolve(new Map(digests.flatMap((digest) => {
      const bytes = blobs.get(digest);
      return bytes ? [[digest, Buffer.from(bytes)] as const] : [];
    }))));
  const resolved = await resolveBaseIdentity(id, savedDigest ? {
    imageId: id, digest: savedDigest, ref: savedDigest === configId ? id : ref(savedDigest),
    ...(localBuild !== undefined ? { localBuild, nativeDigests: [id] } : {}),
  } : undefined, platform, {
    inspect, readMetadata, metadataTimeoutMs: 1_000,
    registry: {
      manifest(digest) {
        if (digest !== manifestId) return Promise.resolve(null);
        return Promise.resolve({ digest, bytes: manifestBytes, size: Buffer.byteLength(manifestBytes), manifest });
      },
    },
  });
  expect(inspect.mock.calls).toEqual([[id]]);
  expect(resolved.localMissing).toBe(missing ?? false);
  expect(resolved.digest).toBe(missing ? undefined : savedDigest ?? alias ?? id);
  expect(resolved.identity).toEqual(kind ? {
    ...(kind === "index" ? { index: indexId } : {}),
    manifest: kind === "local-build" ? null : manifestId, config: configId, kind, platform,
  } : null);
  expect(needsNativeBaseIdentity(resolved)).toBe(!kind);
  if (kind === "index") expect(readMetadata.mock.calls.every(([ref]) => ref === id)).toBe(true);
  if (missing || architecture || localBuild) expect(readMetadata).not.toHaveBeenCalled();
});

it("rejects a saved pair that conflicts with Docker's selected manifest", async () => {
  const platformDigest = { digest: manifestId };
  const result = await resolveBaseIdentity(indexId, {
    imageId: indexId, nativeDigests: [shortAlias, configId],
  }, platform, {
    inspect: () => Promise.resolve({ Id: indexId, Os: platform.os, Architecture: platform.architecture }),
    inspectIndex: () => Promise.resolve({
      Id: indexId, Descriptor: { digest: indexId },
      Manifests: [{
        ID: manifestId, Descriptor: platformDigest, Kind: "image", Available: true,
        ImageData: { Platform: platform },
      }],
    }),
    bindings: { [manifestId]: [configId] },
  });
  expect(result.identity).toBeNull();
  expect(result.localMissing).toBe(false);
});

it.each(["verified manifest", "different config", "different platform"] as const)(
  "checks signed metadata for a dangling config ID with a %s", async (kind) => {
    const otherManifest = { ...manifest, config: { digest: hash("another config") } };
    const returned = kind === "different config" ? otherManifest : manifest;
    const bytes = JSON.stringify(returned);
    const signedManifest = hash(bytes);
    const lookup = vi.fn((digest: string) => Promise.resolve(digest === signedManifest
      ? { digest, bytes, size: Buffer.byteLength(bytes), manifest: returned } : null));
    const result = await resolveBaseIdentity(configId, {
      imageId: configId, digest: indexId,
    }, platform, {
      inspect: () => Promise.resolve({
        Id: configId, Os: platform.os, Architecture: kind === "different platform" ? "arm64" : platform.architecture,
        RepoDigests: [],
      }),
      registry: { manifest: lookup },
      bindings: { [indexId]: [configId], [signedManifest]: [configId] },
    });
    expect(lookup.mock.calls).toEqual(kind === "different platform" ? [] : [[indexId], [signedManifest]]);
    expect(result.identity).toEqual(kind === "verified manifest"
      ? { manifest: manifestId, config: configId, platform, kind: "config" } : null);
    expect(result.buildRef).toBe(configId);
  },
);

it("verifies signed index members across bindings before resolving a dangling config ID", async () => {
  const otherConfig = hash(JSON.stringify({ ...platform, architecture: "arm64" }));
  const otherManifest = { ...manifest, config: { digest: otherConfig } };
  const otherBytes = JSON.stringify(otherManifest);
  const otherManifestId = hash(otherBytes);
  const metadata = new Map([
    [otherManifestId, { manifest: otherManifest, bytes: otherBytes }],
    [manifestId, { manifest, bytes: manifestBytes }],
  ]);
  const lookup = vi.fn((digest: string) => {
    const found = metadata.get(digest);
    return Promise.resolve(found ? { ...found, digest, size: Buffer.byteLength(found.bytes) } : null);
  });
  const result = await resolveBaseIdentity(configId, undefined, platform, {
    inspect: () => Promise.resolve({ Id: configId, Os: platform.os, Architecture: platform.architecture, RepoDigests: [] }),
    registry: { manifest: lookup },
    bindings: {
      [indexId]: [hash("pruned native manifest"), configId, otherManifestId, otherConfig].sort(),
      [shortAlias]: [manifestId, configId, otherManifestId, otherConfig].sort(),
    },
  });
  expect(lookup.mock.calls.slice(0, 3)).toEqual([[configId], [indexId], [shortAlias]]);
  expect(lookup).toHaveBeenCalledWith(otherManifestId);
  expect(result.identity).toEqual({ manifest: manifestId, config: configId, platform, kind: "config" });
  expect(result.buildRef).toBe(configId);
});

it("leaves a missing index unresolved when its saved pair is for another platform", async () => {
  const result = await resolveBaseIdentity(indexId, {
    imageId: indexId, nativeDigests: [manifestId, configId],
    nativePlatform: { os: "linux", architecture: "arm64" },
  }, platform, {
    inspect: () => Promise.reject(new Error("image unavailable")),
  });
  expect(result.identity).toBeNull();
  expect(result.nativeDigests).toBeUndefined();
  expect(result.localMissing).toBe(true);
});

it.each([
  { name: "no candidates", candidates: [], fail: [], attempts: [], selected: null },
  { name: "first candidate passes", candidates: ["b", "a"], fail: [], attempts: ["a"], selected: "a" },
  { name: "the preferred Base", candidates: ["b", "a"], preferred: "b", fail: [], attempts: ["b"], selected: "b" },
  { name: "candidate failures", candidates: ["c", "b", "a", "a"], fail: ["a", "b"], attempts: ["a", "b", "c"], selected: "c" },
  { name: "all candidates fail", candidates: ["b", "a", "b"], fail: ["a", "b"], attempts: ["a", "b"], selected: null },
])("tries signed fixes in stable order with $name", async ({ candidates, fail, attempts, selected, preferred }) => {
  const failedDigests = new Set<string>(fail);
  const prepare = vi.fn((digest: string) => {
    if (failedDigests.has(digest)) return Promise.reject(new Error(digest));
    return Promise.resolve(digest);
  });
  const onFailure = vi.fn(() => Promise.resolve());
  const selection = selectAndPrepareCandidate(candidates, prepare, onFailure, preferred);
  if (fail.length && !selected) await expect(selection).rejects.toThrow(fail[0]);
  else await expect(selection).resolves.toBe(selected);
  expect(prepare.mock.calls).toEqual(attempts.map((digest) => [digest]));
  expect(onFailure).toHaveBeenCalledTimes(fail.length);
  for (const [index, digest] of fail.entries())
    expect(onFailure).toHaveBeenNthCalledWith(index + 1, digest, expect.any(Error));
});
