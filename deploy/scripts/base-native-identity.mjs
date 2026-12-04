import { createHash } from "node:crypto";
import { baseRepository, nativeBaseIdentities } from "./ghcr-base-publication.mjs";
import { needsNativeBaseIdentity } from "./security-advisories.mjs";
import { runCapture } from "./command-output.mjs";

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

async function exportedNativeIdentity(ref, root, arch, digests, localManifest, readMetadata, timeoutMs) {
  const deadline = globalThis.performance.now() + timeoutMs;
  const metadata = new Map();
  const requested = new Set();
  async function load(wanted) {
    const missing = [...new Set(wanted)].filter((digest) => !requested.has(digest));
    if (!missing.length) return;
    const remaining = Math.ceil(deadline - globalThis.performance.now());
    if (remaining <= 0) throw new Error("Local Base metadata export timed out");
    for (const digest of missing) requested.add(digest);
    for (const [digest, bytes] of await readMetadata(ref, missing, remaining))
      metadata.set(digest, bytes);
  }

  await load(digests);
  const verified = await nativeBaseIdentities(root, arch, {
    async manifest(digest) {
      await load([digest]);
      const bytes = metadata.get(digest);
      return bytes && { digest, size: bytes.length, manifest: JSON.parse(bytes) };
    },
  });
  if (localManifest === verified.manifest) return verified;
  // Without Docker manifest inspection, check that the config exported with
  // the verified native descriptor is for the host platform.
  await load([verified.config]);
  const config = JSON.parse(metadata.get(verified.config) ?? "null");
  return config?.os === "linux" && config.architecture === arch ? verified : null;
}

export async function resolveBaseNativeIdentity(base, {
  catalog, arch, registry, inspectManifest, readMetadata, metadataTimeoutMs,
}) {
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
    } else if (!base.localMissing && readMetadata &&
        (native || localManifest || bindings?.[parent] || (hostImage && base.imageId === parent))) {
      const digests = [parent, ...(bindings?.[parent] ?? [])];
      if (native) digests.push(native.manifest, native.config);
      if (localManifest) digests.push(localManifest);
      // A pruned index alias may have no signed binding of its own. Export
      // by immutable ID and follow the native descriptor in the saved index.
      const verified = await exportedNativeIdentity(base.imageId, localManifest ?? parent,
        arch, digests, localManifest, readMetadata, metadataTimeoutMs).catch(() => null);
      if (verified) base.nativeDigests = [verified.manifest, verified.config];
    }
  }
  if (base.nativeDigests?.length !== 2 && localManifest && base.imageId === parent)
    base.nativeDigests = [localManifest];
  if (base.nativeDigests?.length === 2 && !base.digest) {
    base.ref = ref;
    base.digest = parent;
  }
}

export async function readLocalBaseMetadata(ref, digests, { env, timeoutMs }) {
  // Containerd-backed Docker exports the original OCI blobs, including on
  // engines without platform-specific inspect. Stream past layers and only
  // return the requested, hash-verified metadata. Extract no files.
  const exported = await runCapture("/bin/bash", [
    "-o", "pipefail", "-c",
    `docker image save "$1" | tar --extract --file=- --wildcards --to-command '
      case " $BASE_METADATA_BLOBS " in
        *" $TAR_FILENAME "*)
          [ "$TAR_SIZE" -le 2097152 ] || exit 1
          printf "%s " "$TAR_FILENAME"
          base64 -w0 && printf "\\n"
          ;;
      esac
    ' -- "blobs/sha256/*"`,
    "verify-base", ref,
  ], {
    timeoutMs,
    // Killing Bash alone leaves both the producer and extractor running.
    killProcessGroup: true,
    env: {
      ...env,
      TAR_OPTIONS: "",
      BASE_METADATA_BLOBS: digests.map((digest) => `blobs/sha256/${digest.slice(7)}`).join(" "),
    },
  });
  const metadata = new Map();
  for (const record of exported.trimEnd().split("\n")) {
    const [path, encoded] = record.split(" ");
    const bytes = Buffer.from(encoded ?? "", "base64");
    const digest = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
    if (digests.includes(digest) && path === `blobs/sha256/${digest.slice(7)}`)
      metadata.set(digest, bytes);
  }
  return metadata;
}
