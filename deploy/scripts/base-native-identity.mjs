import { baseRepository, nativeBaseIdentities } from "./ghcr-base-publication.mjs";
import { needsNativeBaseIdentity } from "./security-advisories.mjs";

export function nativeManifestFromDocker(info, ref, indexDigest, arch) {
  if (info.Id !== indexDigest || info.Descriptor?.digest !== indexDigest ||
      info.Os !== "linux" || info.Architecture !== arch || !info.RepoDigests?.includes(ref) ||
      !Array.isArray(info.Manifests)) return null;
  const native = info.Manifests.filter((item) =>
    item?.Kind === "image" && item.Available === true &&
    item.ImageData?.Platform?.os === "linux" && item.ImageData.Platform.architecture === arch);
  return native.length === 1 && /^sha256:[a-f0-9]{64}$/.test(native[0].ID ?? "") &&
    native[0].ID === native[0].Descriptor?.digest ? native[0].ID : null;
}

export async function resolveBaseNativeIdentity(base, { catalog, arch, registry, inspectManifest, readMetadata }) {
  if (!needsNativeBaseIdentity(base)) return;
  const parent = base.ref === `${baseRepository}@${base.digest}` ? base.digest : base.imageId;
  if (!["amd64", "arm64"].includes(arch)) return;
  const ref = `${baseRepository}@${parent}`;
  const bindings = catalog?.platformDigests;
  const hostImage = base.os === "linux" && base.architecture === arch;
  const localManifest = base.localMissing ? null : base.imageId === parent
    ? await inspectManifest?.(ref, parent, arch).catch(() => null)
    : hostImage ? base.imageId : null;
  const signedConfig = localManifest && bindings?.[localManifest];
  if (signedConfig?.length === 1) {
    base.nativeDigests = [localManifest, signedConfig[0]];
  } else {
    const native = await nativeBaseIdentities(parent, arch, registry).catch(() => null);
    // For a local index ID, verify the manifest Docker selected. Registry
    // metadata alone cannot tell us which manifest is present in Docker.
    if (native && (base.imageId === native.config || base.imageId === native.manifest ||
        localManifest === native.manifest)) {
      base.nativeDigests = [native.manifest, native.config];
    } else if (!base.localMissing && readMetadata && (native || localManifest || bindings?.[parent])) {
      const digests = [parent, ...(bindings?.[parent] ?? [])];
      if (native) digests.push(native.manifest, native.config);
      if (localManifest) digests.push(localManifest);
      const metadata = await readMetadata(ref, [...new Set(digests)]).catch(() => null);
      const verified = await nativeBaseIdentities(localManifest ?? parent, arch, {
        manifest(digest) {
          const bytes = metadata?.get(digest);
          return bytes && { digest, size: bytes.length, manifest: JSON.parse(bytes) };
        },
      }).catch(() => null);
      const config = JSON.parse(metadata?.get(verified?.config) ?? "null");
      if (verified && (localManifest === verified.manifest ||
          (config?.os === "linux" && config.architecture === arch))) {
        base.nativeDigests = [verified.manifest, verified.config];
      }
    }
  }
  if (base.nativeDigests?.length !== 2 && localManifest && base.imageId === parent)
    base.nativeDigests = [localManifest];
  if (base.nativeDigests?.length === 2 && !base.digest) {
    base.ref = ref;
    base.digest = parent;
  }
}
