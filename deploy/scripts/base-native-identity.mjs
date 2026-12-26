import { createHash } from "node:crypto";
import {
  baseRepository,
  nativeBaseIdentities,
} from "./ghcr-base-publication.mjs";
import { runCapture } from "./command-output.mjs";

const digestPattern = /^sha256:[a-f0-9]{64}$/;

function matchesPlatform(platform, host) {
  return (
    platform?.os === host.os &&
    platform.architecture === host.architecture &&
    (!platform.variant ||
      (host.architecture === "arm64" && platform.variant === "v8"))
  );
}

function nativeManifestFromDocker(info, imageId, platform) {
  if (
    info?.Id !== imageId ||
    info.Descriptor?.digest !== imageId ||
    !Array.isArray(info.Manifests)
  )
    return null;
  const native = info.Manifests.filter(
    (item) =>
      item?.Kind === "image" &&
      item.Available === true &&
      matchesPlatform(item.ImageData?.Platform, platform),
  );
  return native.length === 1 &&
    digestPattern.test(native[0].ID ?? "") &&
    native[0].ID !== imageId &&
    native[0].ID === native[0].Descriptor?.digest
    ? native[0].ID
    : null;
}

async function exportedIdentity(
  imageId,
  selected,
  platform,
  hints,
  readMetadata,
  timeoutMs,
) {
  const deadline = globalThis.performance.now() + timeoutMs;
  const metadata = new Map();
  const requested = new Set();
  async function load(digests) {
    const missing = [...new Set(digests)].filter(
      (digest) => !requested.has(digest),
    );
    if (!missing.length) return;
    const remaining = Math.ceil(deadline - globalThis.performance.now());
    if (remaining <= 0) throw new Error("Local Base metadata export timed out");
    for (const digest of missing) requested.add(digest);
    for (const [digest, bytes] of await readMetadata(
      imageId,
      missing,
      remaining,
    ))
      metadata.set(digest, bytes);
  }
  async function read(digest) {
    await load([digest]);
    const bytes = metadata.get(digest);
    if (
      !bytes ||
      bytes.length > 2 * 1024 * 1024 ||
      `sha256:${createHash("sha256").update(bytes).digest("hex")}` !== digest
    )
      return null;
    return { digest, size: bytes.length, manifest: JSON.parse(bytes) };
  }
  const rootId = selected ?? imageId;
  await load([rootId, ...hints]);
  const root = await read(rootId);
  // A config-addressed image can be exported without a registry manifest.
  if (
    !selected &&
    root?.manifest?.rootfs?.type === "layers" &&
    root.manifest.schemaVersion === undefined
  )
    return matchesPlatform(root.manifest, platform)
      ? { manifest: null, config: imageId }
      : null;
  const native = await nativeBaseIdentities(
    rootId,
    platform.architecture,
    {
      manifest: (digest) => (digest === rootId ? root : read(digest)),
    },
    { local: true },
  );
  if (selected) return { ...native, index: imageId };
  const config = await read(native.config);
  return matchesPlatform(config?.manifest, platform) ? native : null;
}

export async function resolveBaseIdentity(
  imageId,
  saved,
  platform,
  {
    inspect,
    validateLocal,
    inspectIndex,
    registry,
    readMetadata,
    metadataTimeoutMs = 15_000,
    bindings,
    repository = baseRepository,
    requestedDigest,
    resolveMetadata = true,
  },
) {
  if (!digestPattern.test(imageId ?? ""))
    return {
      ...saved,
      imageId,
      identity: null,
      local: null,
      localMissing: false,
    };
  if (saved?.imageId && saved.imageId !== imageId)
    throw new Error("Saved Base does not match the immutable image ID");
  const local = await inspect(imageId).catch(() => null);
  if (local && local.Id !== imageId)
    throw new Error("Docker returned a different immutable Base image ID");
  if (local) validateLocal?.(local);

  const prefix = `${repository}@`;
  const aliases = (local?.RepoDigests ?? [])
    .filter((ref) => ref.startsWith(prefix))
    .map((ref) => ref.slice(prefix.length))
    .filter((digest) => digestPattern.test(digest));
  const boundRoots = Object.keys(bindings ?? {}).filter((digest) =>
    bindings[digest].includes(imageId),
  );
  const digest =
    saved?.digest ??
    requestedDigest ??
    aliases[0] ??
    (local
      ? imageId
      : Object.hasOwn(bindings ?? {}, imageId)
        ? imageId
        : boundRoots[0]);
  // Preserve the saved digest for advisories. Build through an alias that
  // still resolves locally, or use the immutable image ID.
  const buildDigest = aliases.includes(digest) ? digest : aliases[0];
  const base = {
    ...saved,
    imageId,
    digest,
    local,
    localMissing: !local,
    identity: null,
    ref:
      saved?.ref ??
      (digest &&
      (requestedDigest || digest !== imageId || aliases.includes(digest))
        ? prefix + digest
        : digest),
    buildRef: buildDigest ? prefix + buildDigest : imageId,
    digests: [
      ...new Set([...(saved?.digests ?? []), ...aliases, ...boundRoots]),
    ].filter((alias) => alias !== digest),
    nativeDigests: undefined,
    nativePlatform: undefined,
  };

  const hostMatches =
    local &&
    matchesPlatform(
      {
        os: local.Os,
        architecture: local.Architecture,
        variant: local.Variant,
      },
      platform,
    );
  if (local && !hostMatches) return base;
  const finish = (native, kind) => ({
    ...base,
    identity: { ...native, platform, kind },
    nativePlatform: platform,
    nativeDigests: native.manifest
      ? [native.manifest, native.config]
      : [native.config],
  });

  const savedPlatformMatches =
    !saved?.nativePlatform || matchesPlatform(saved.nativePlatform, platform);
  const savedDigests =
    saved?.imageId === imageId &&
    savedPlatformMatches &&
    Array.isArray(saved.nativeDigests)
      ? saved.nativeDigests
      : [];
  const [manifest, config] = savedDigests;
  const savedPair =
    savedDigests.length === 2 &&
    digestPattern.test(manifest ?? "") &&
    digestPattern.test(config ?? "") &&
    manifest !== config;
  const indexInfo =
    local &&
    inspectIndex &&
    (resolveMetadata || savedPair) &&
    imageId !== config &&
    imageId !== manifest
      ? await inspectIndex(imageId).catch(() => null)
      : null;
  const selected = nativeManifestFromDocker(
    indexInfo ?? local,
    imageId,
    platform,
  );

  // A protected pair was recorded for this immutable ID. If Docker exposes
  // the native selection, check it again before reusing the saved evidence.
  if (savedPair && (!selected || selected === manifest)) {
    return finish(
      {
        ...(imageId !== manifest && imageId !== config
          ? { index: imageId }
          : {}),
        manifest,
        config,
      },
      imageId === config
        ? "config"
        : imageId === manifest
          ? "manifest"
          : "index",
    );
  }
  if (
    saved?.localBuild === true &&
    savedDigests.length === 1 &&
    saved.ref === imageId &&
    manifest === imageId &&
    !selected &&
    (!local?.Descriptor || local.Descriptor.digest !== imageId)
  ) {
    return finish({ manifest: null, config: imageId }, "local-build");
  }
  if (
    !resolveMetadata &&
    (!requestedDigest || aliases.includes(requestedDigest))
  )
    return base;

  const signed = selected && bindings?.[selected];
  let native =
    signed?.length === 1
      ? { index: imageId, manifest: selected, config: signed[0] }
      : null;
  if (!native && registry) {
    // Binding members mix manifest and config digests and can outlive the index.
    const roots = new Set([digest, aliases[0], selected, ...boundRoots]);
    const members = hostMatches
      ? boundRoots
          .flatMap((root) => bindings[root])
          .filter((member) => member !== imageId)
      : [];
    for (const candidate of new Set([...roots, ...members])) {
      if (!digestPattern.test(candidate ?? "")) continue;
      const metadata = await nativeBaseIdentities(
        candidate,
        platform.architecture,
        registry,
      ).catch(() => null);
      if (!metadata) continue;
      const matchesNativeId =
        imageId === metadata.manifest || imageId === metadata.config;
      const verified = roots.has(candidate)
        ? (hostMatches && matchesNativeId) ||
          selected === metadata.manifest ||
          (!local && metadata.index && matchesNativeId)
        : // A member must be a standalone manifest whose config Docker inspected for this host.
          hostMatches && !metadata.index && metadata.config === imageId;
      if (!verified) continue;
      native = matchesNativeId ? metadata : { ...metadata, index: imageId };
      break;
    }
  }
  if (!native && local && readMetadata) {
    const hints = bindings?.[digest] ?? [];
    native = await exportedIdentity(
      imageId,
      selected,
      platform,
      hints,
      readMetadata,
      metadataTimeoutMs,
    ).catch(() => null);
    if (native?.manifest === null) {
      // Only a unique single-platform binding identifies the manifest for this config.
      const candidates = boundRoots.filter(
        (root) => root !== imageId && bindings[root].length === 1,
      );
      if (candidates.length === 1)
        native = { manifest: candidates[0], config: imageId };
    }
  }
  if (
    !native ||
    (selected && selected !== native.manifest) ||
    (savedPair && (manifest !== native.manifest || config !== native.config))
  )
    return base;
  return finish(
    native,
    imageId === native.config
      ? "config"
      : imageId === native.manifest
        ? "manifest"
        : "index",
  );
}

// Docker exports metadata as regular tar entries. Read their fixed headers
// and skip layer bodies without buffering them or extracting anything to disk.
const tarBlockSize = 512;
const maxMetadataBytes = 2 * 1024 * 1024;

function tarEntrySize(header, override) {
  const field = header.subarray(124, 136);
  const octal = field.toString("latin1").split("\0", 1)[0].trim();
  let size = /^[0-7]+$/.test(octal) ? Number.parseInt(octal, 8) : NaN;
  if (override !== undefined)
    size = /^\d+$/.test(override) ? Number(override) : NaN;
  else if (field.readUInt32BE(0) === 0x80000000)
    size = Number(field.readBigUInt64BE(4));
  if (
    !Number.isSafeInteger(size) ||
    size > Number.MAX_SAFE_INTEGER - tarBlockSize
  )
    throw new Error("Invalid Base archive entry size");
  return size;
}

function paxAttributes(bytes) {
  const attributes = new Map();
  for (let offset = 0; offset < bytes.length;) {
    const space = bytes.indexOf(32, offset);
    if (space === -1) throw new Error("Invalid Base archive PAX header");
    const length = Number(bytes.toString("latin1", offset, space));
    const end = offset + length;
    if (
      !Number.isSafeInteger(length) ||
      end <= space + 1 ||
      end > bytes.length ||
      bytes[end - 1] !== 10
    )
      throw new Error("Invalid Base archive PAX record");
    const record = bytes.toString("utf8", space + 1, end - 1);
    const equals = record.indexOf("=");
    if (equals < 1) throw new Error("Invalid Base archive PAX attribute");
    attributes.set(record.slice(0, equals), record.slice(equals + 1));
    offset = end;
  }
  return attributes;
}

export async function readLocalBaseMetadata(
  imageId,
  digests,
  { env, timeoutMs },
) {
  if (
    typeof imageId !== "string" ||
    !digestPattern.test(imageId) ||
    !Array.isArray(digests) ||
    !digests.every(
      (digest) => typeof digest === "string" && digestPattern.test(digest),
    )
  )
    throw new Error("Invalid immutable Base metadata request");
  const requested = new Map(
    digests.map((digest) => [`blobs/sha256/${digest.slice(7)}`, digest]),
  );
  const legacyName = digests.includes(imageId)
    ? `${imageId.slice(7)}.json`
    : null;
  const seen = new Set();
  const metadata = new Map();
  let legacyConfig;
  let oci = false;
  const header = Buffer.alloc(tarBlockSize);
  let headerBytes = 0;
  let remaining = 0;
  let selected;
  let pax;
  let longName;
  const globalPax = new Map();
  let ended = false;

  await runCapture("/usr/bin/docker", ["image", "save", "--", imageId], {
    timeoutMs,
    env,
    onStdout(chunk) {
      let offset = 0;
      while (offset < chunk.length && !ended) {
        if (remaining) {
          const length = Math.min(remaining, chunk.length - offset);
          if (selected) {
            selected.written += chunk.copy(
              selected.bytes,
              selected.written,
              offset,
              offset + length,
            );
          }
          remaining -= length;
          offset += length;
          if (selected && remaining === 0) {
            if (selected.extension === "L")
              longName = selected.bytes.toString("utf8").split("\0", 1)[0];
            else if (selected.extension === "x")
              pax = paxAttributes(selected.bytes);
            else if (selected.extension === "g") {
              for (const [key, value] of paxAttributes(selected.bytes)) {
                if (key !== "path" && key !== "size") continue;
                if (value) globalPax.set(key, value);
                else globalPax.delete(key);
              }
            } else {
              const actual = `sha256:${createHash("sha256").update(selected.bytes).digest("hex")}`;
              if (actual === selected.digest) {
                if (selected.legacy) legacyConfig = selected.bytes;
                else metadata.set(actual, selected.bytes);
              }
            }
            selected = undefined;
          }
          continue;
        }

        const length = Math.min(
          tarBlockSize - headerBytes,
          chunk.length - offset,
        );
        headerBytes += chunk.copy(header, headerBytes, offset, offset + length);
        offset += length;
        if (headerBytes < tarBlockSize) continue;
        headerBytes = 0;
        if (header.every((byte) => byte === 0)) {
          ended = true;
          continue;
        }

        const type = String.fromCharCode(header[156]);
        const extended = type === "L" || type === "g" || type === "x";
        const size = tarEntrySize(
          header,
          extended ? undefined : (pax?.get("size") ?? globalPax.get("size")),
        );
        remaining = Math.ceil(size / tarBlockSize) * tarBlockSize;
        if (extended) {
          if (size > 64 * 1024)
            throw new Error("Base archive extension exceeds the size limit");
          if (size)
            selected = {
              extension: type,
              bytes: Buffer.alloc(size),
              written: 0,
            };
          continue;
        }
        const prefix =
          header.toString("latin1", 257, 263) === "ustar\0"
            ? header.toString("utf8", 345, 500).split("\0", 1)[0]
            : "";
        const member = header.toString("utf8", 0, 100).split("\0", 1)[0];
        const name =
          pax?.get("path") ??
          longName ??
          globalPax.get("path") ??
          (prefix ? `${prefix}/${member}` : member);
        pax = undefined;
        longName = undefined;
        if (
          name === "oci-layout" ||
          name === "index.json" ||
          name.startsWith("blobs/sha256/")
        )
          oci = true;
        const legacy = name === legacyName;
        const digest = legacy ? imageId : requested.get(name);
        if (!digest) continue;
        if (seen.has(name)) throw new Error("Duplicate Base metadata member");
        seen.add(name);
        if (header[156] !== 0 && header[156] !== 48) continue;
        if (size > maxMetadataBytes)
          throw new Error("Base metadata blob exceeds the size limit");
        if (size)
          selected = { digest, legacy, bytes: Buffer.alloc(size), written: 0 };
      }
    },
  });
  if (!ended) throw new Error("Truncated Base image archive");
  // Select the layout only after the full stream, regardless of member order.
  if (!oci && legacyConfig) metadata.set(imageId, legacyConfig);
  return metadata;
}
