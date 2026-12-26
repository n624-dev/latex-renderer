import { describe, expect, it } from "vitest";
import {
  verifyBuilderBase,
  requireBuilderPath,
  requireBuildSpace,
} from "../deploy/scripts/runtime-builder.mjs";
import {
  activeRuntimeBuilder,
  verifyBuilderImage,
} from "../deploy/scripts/runtime-builder-image.mjs";

describe("Image Manager builder boundary", () => {
  it("requires a private builder directory and a socket owned by that account", () => {
    const directory = {
      uid: 1100,
      mode: 0o700,
      isSocket: () => false,
      isDirectory: () => true,
    };
    const socket = {
      uid: 1100,
      mode: 0o660,
      isSocket: () => true,
      isDirectory: () => false,
    };
    requireBuilderPath(directory, 1100);
    requireBuilderPath(socket, 1100, true);
    expect(() => requireBuilderPath(directory, 1101)).toThrow();
    expect(() =>
      requireBuilderPath({ ...directory, mode: 0o750 }, 1100),
    ).toThrow();
    expect(() => requireBuilderPath(socket, 1101, true)).toThrow();
    expect(() =>
      requireBuilderPath({ ...socket, mode: 0o666 }, 1100, true),
    ).toThrow();
    expect(() => requireBuilderPath(directory, 1100, true)).toThrow();
  });
  it("adds simultaneous store requirements on the same device", () => {
    const volume = (fsid: number, bavail: number, gib: number) => ({
      fs: { fsid, bavail, bsize: 1024 ** 3 },
      gib,
    });
    requireBuildSpace([volume(1, 32, 32), volume(2, 16, 16)]);
    expect(() =>
      requireBuildSpace([volume(1, 47, 32), volume(1, 47, 16)]),
    ).toThrow();
    expect(() =>
      requireBuildSpace([volume(1, 100, 32), volume(2, 15, 16)]),
    ).toThrow();
  });
  it("rejects worker aliases and native IDs outside the verified manifest", async () => {
    const digest = "sha256:" + "a".repeat(64),
      config = "sha256:" + "b".repeat(64),
      other = "sha256:" + "c".repeat(64);
    const registry = {
      manifest: (id: string) =>
        Promise.resolve({
          digest: id,
          manifest: {
            schemaVersion: 2,
            mediaType: "application/vnd.oci.image.manifest.v1+json",
            config: { digest: config },
          },
        }),
    };
    const base = { digest, imageId: config, nativeDigests: [digest, config] };
    await expect(verifyBuilderBase(base, registry, "amd64")).resolves.toEqual([
      digest,
      config,
    ]);
    for (const change of [
      { imageId: other },
      { digests: [other] },
      { nativeDigests: [digest, other] },
      { localBuild: true },
    ])
      await expect(
        verifyBuilderBase({ ...base, ...change }, registry, "amd64"),
      ).rejects.toThrow();
  });
  it("does not upgrade historical evidence or accept a replaced image", () => {
    const runtimeImageId = "sha256:" + "a".repeat(64),
      baseImageId = "sha256:" + "b".repeat(64),
      identity = "c".repeat(64);
    const old = {
      version: 1,
      runtimeImageId,
      baseImageId,
      baseDigest: baseImageId,
    };
    const current = {
      ...old,
      runtimeIdentity: identity,
      runtimeBuildProof: old,
    };
    expect(activeRuntimeBuilder(current)).toBe("worker");
    expect(activeRuntimeBuilder(null)).toBe("unknown");
    const proof = {
      ...old,
      builder: "manager" as const,
      identity,
      configDigest: runtimeImageId,
      layers: [baseImageId, runtimeImageId],
    };
    const info = {
      Id: runtimeImageId,
      RootFS: { Layers: proof.layers },
      Config: {
        Labels: {
          "jp.n624.latex-renderer.runtime-identity": identity,
          "jp.n624.latex-renderer.base-image-id": baseImageId,
        },
      },
    };
    verifyBuilderImage(info, proof, runtimeImageId);
    expect(activeRuntimeBuilder({ ...current, runtimeBuildProof: proof })).toBe(
      "manager",
    );
    for (const image of [
      { ...info, Id: baseImageId },
      { ...info, RootFS: { Layers: [runtimeImageId] } },
      { ...info, Config: {} },
    ])
      expect(() => verifyBuilderImage(image, proof, runtimeImageId)).toThrow();
    expect(() => verifyBuilderImage(info, proof, baseImageId)).toThrow();
  });
});
