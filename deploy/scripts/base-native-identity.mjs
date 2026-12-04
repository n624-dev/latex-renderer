import { createHash } from "node:crypto";
import { baseRepository, nativeBaseIdentities } from "./ghcr-base-publication.mjs";
import { runCapture } from "./command-output.mjs";

const digestPattern = /^sha256:[a-f0-9]{64}$/;

function matchesPlatform(platform, host) {
  return platform?.os === host.os && platform.architecture === host.architecture &&
    (!platform.variant || (host.architecture === "arm64" && platform.variant === "v8"));
}

function nativeManifestFromDocker(info, imageId, platform) {
  if (info?.Id !== imageId || info.Descriptor?.digest !== imageId ||
      !Array.isArray(info.Manifests)) return null;
  const native = info.Manifests.filter((item) =>
    item?.Kind === "image" && item.Available === true &&
    matchesPlatform(item.ImageData?.Platform, platform));
  return native.length === 1 && digestPattern.test(native[0].ID ?? "") &&
    native[0].ID !== imageId && native[0].ID === native[0].Descriptor?.digest ? native[0].ID : null;
}

async function exportedIdentity(imageId, selected, platform, hints, readMetadata, timeoutMs) {
  const deadline = globalThis.performance.now() + timeoutMs;
  const metadata = new Map();
  const requested = new Set();
  async function load(digests) {
    const missing = [...new Set(digests)].filter((digest) => !requested.has(digest));
    if (!missing.length) return;
    const remaining = Math.ceil(deadline - globalThis.performance.now());
    if (remaining <= 0) throw new Error("Local Base metadata export timed out");
    for (const digest of missing) requested.add(digest);
    for (const [digest, bytes] of await readMetadata(imageId, missing, remaining))
      metadata.set(digest, bytes);
  }
  async function read(digest) {
    await load([digest]);
    const bytes = metadata.get(digest);
    if (!bytes || bytes.length > 2 * 1024 * 1024 ||
        `sha256:${createHash("sha256").update(bytes).digest("hex")}` !== digest) return null;
    return { digest, size: bytes.length, manifest: JSON.parse(bytes) };
  }
  await load([selected ?? imageId, ...hints]);
  const native = await nativeBaseIdentities(selected ?? imageId, platform.architecture, { manifest: read }, { local: true });
  if (selected) return { ...native, index: imageId };
  const config = await read(native.config);
  return matchesPlatform(config?.manifest, platform) ? native : null;
}

export async function resolveBaseIdentity(imageId, saved, platform, {
  inspect, validateLocal, inspectIndex, registry, readMetadata, metadataTimeoutMs = 15_000,
  bindings, repository = baseRepository, requestedDigest, resolveMetadata = true,
}) {
  if (!digestPattern.test(imageId ?? "")) return { ...saved, imageId, identity: null, local: null, localMissing: false };
  if (saved?.imageId && saved.imageId !== imageId)
    throw new Error("Saved Base does not match the immutable image ID");
  const local = await inspect(imageId).catch(() => null);
  if (local && local.Id !== imageId)
    throw new Error("Docker returned a different immutable Base image ID");
  if (local) validateLocal?.(local);

  const prefix = `${repository}@`;
  const aliases = (local?.RepoDigests ?? []).filter((ref) => ref.startsWith(prefix))
    .map((ref) => ref.slice(prefix.length)).filter((digest) => digestPattern.test(digest));
  const boundRoots = Object.keys(bindings ?? {}).filter((digest) => bindings[digest].includes(imageId));
  const digest = saved?.digest ?? requestedDigest ?? aliases[0] ??
    (local ? imageId : Object.hasOwn(bindings ?? {}, imageId) ? imageId : boundRoots[0]);
  // Preserve the saved digest for advisories. Build through an alias that
  // still resolves locally, or use the immutable image ID.
  const buildDigest = aliases.includes(digest) ? digest : aliases[0];
  const base = {
    ...saved, imageId, digest, local, localMissing: !local, identity: null,
    ref: saved?.ref ?? (digest && (requestedDigest || digest !== imageId || aliases.includes(digest)) ? prefix + digest : digest),
    buildRef: buildDigest ? prefix + buildDigest : imageId,
    digests: [...new Set([...(saved?.digests ?? []), ...aliases, ...boundRoots])].filter((alias) => alias !== digest),
    nativeDigests: undefined, nativePlatform: undefined,
  };

  const hostMatches = local && matchesPlatform({
    os: local.Os, architecture: local.Architecture, variant: local.Variant,
  }, platform);
  if (local && !hostMatches) return base;
  const finish = (native, kind) => ({
    ...base,
    identity: { ...native, platform, kind },
    nativePlatform: platform,
    nativeDigests: native.manifest ? [native.manifest, native.config] : [native.config],
  });

  const savedPlatformMatches = !saved?.nativePlatform || matchesPlatform(saved.nativePlatform, platform);
  const savedDigests = saved?.imageId === imageId && savedPlatformMatches && Array.isArray(saved.nativeDigests)
    ? saved.nativeDigests : [];
  const [manifest, config] = savedDigests;
  const savedPair = savedDigests.length === 2 &&
    digestPattern.test(manifest ?? "") && digestPattern.test(config ?? "") && manifest !== config;
  const indexInfo = local && inspectIndex && (resolveMetadata || savedPair) &&
    (imageId !== config && imageId !== manifest)
    ? await inspectIndex(imageId).catch(() => null) : null;
  const selected = nativeManifestFromDocker(indexInfo ?? local, imageId, platform);

  // A protected pair was recorded for this immutable ID. If Docker exposes
  // the native selection, check it again before reusing the saved evidence.
  if (savedPair && (!selected || selected === manifest)) {
    return finish({
      ...(imageId !== manifest && imageId !== config ? { index: imageId } : {}),
      manifest, config,
    }, imageId === config ? "config" : imageId === manifest ? "manifest" : "index");
  }
  if (saved?.localBuild === true && savedDigests.length === 1 && saved.ref === imageId && manifest === imageId && !selected &&
      (!local?.Descriptor || local.Descriptor.digest !== imageId)) {
    return finish({ manifest: null, config: imageId }, "local-build");
  }
  if (!resolveMetadata && (!requestedDigest || aliases.includes(requestedDigest))) return base;

  const signed = selected && bindings?.[selected];
  let native = signed?.length === 1 ? { index: imageId, manifest: selected, config: signed[0] } : null;
  if (!native && registry) {
    // Binding members mix manifest and config digests and can outlive the index.
    const roots = new Set([digest, aliases[0], selected, ...boundRoots]);
    const members = hostMatches
      ? boundRoots.flatMap((root) => bindings[root]).filter((member) => member !== imageId) : [];
    for (const candidate of new Set([...roots, ...members])) {
      if (!digestPattern.test(candidate ?? "")) continue;
      const metadata = await nativeBaseIdentities(candidate, platform.architecture, registry).catch(() => null);
      if (!metadata) continue;
      const matchesNativeId = imageId === metadata.manifest || imageId === metadata.config;
      const verified = roots.has(candidate)
        ? (hostMatches && matchesNativeId) || selected === metadata.manifest ||
          (!local && metadata.index && matchesNativeId)
        // A member must be a standalone manifest whose config Docker inspected for this host.
        : hostMatches && !metadata.index && metadata.config === imageId;
      if (!verified) continue;
      native = matchesNativeId ? metadata : { ...metadata, index: imageId };
      break;
    }
  }
  if (!native && local && readMetadata) {
    const hints = bindings?.[digest] ?? [];
    native = await exportedIdentity(imageId, selected, platform, hints, readMetadata, metadataTimeoutMs).catch(() => null);
  }
  if (!native || (selected && selected !== native.manifest) ||
      (savedPair && (manifest !== native.manifest || config !== native.config))) return base;
  return finish(native, imageId === native.config ? "config" : imageId === native.manifest ? "manifest" : "index");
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
