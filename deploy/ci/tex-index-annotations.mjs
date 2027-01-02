import { createHash } from "node:crypto";
import { deflateSync, inflateSync } from "node:zlib";
import {
  basePlatforms,
  texInventoryPrefix as prefix,
} from "../scripts/ghcr-base-publication.mjs";
import { InvalidPublicationEvidence } from "./daily-tex-review.mjs";
import { maxBundleBytes, texBundleReader } from "./tex-inventory-bundle.mjs";

const oci = "application/vnd.oci.image.index.v1+json";
const architectures = ["amd64", "arm64"];
const compressedLimit = 128 * 1024;
export const indexLimit = 384 * 1024;
const archiveLimit = 512 * 1024;
const digest = (bytes) =>
  "sha256:" + createHash("sha256").update(bytes).digest("hex");

function check(condition) {
  if (!condition) throw new InvalidPublicationEvidence();
}

function bounded(bytes, limit) {
  return (
    typeof bytes === "string" &&
    bytes.length <= limit &&
    Buffer.byteLength(bytes) <= limit &&
    bytes.isWellFormed()
  );
}

function parseIndex(bytes) {
  const index = JSON.parse(bytes);
  // Only accept the publisher's compact JSON encoding. Reject duplicate keys
  // and any normalization that would change existing descriptor bytes.
  check(JSON.stringify(index) === bytes);
  const descriptors = basePlatforms(index);
  if (index.annotations !== undefined)
    check(
      index.annotations &&
        typeof index.annotations === "object" &&
        !Array.isArray(index.annotations) &&
        Object.values(index.annotations).every(
          (value) => typeof value === "string",
        ),
    );
  return { index, descriptors };
}

async function verify(bytes, descriptor, platform) {
  check(descriptor?.digest === platform.manifestDigest);
  const read = texBundleReader([platform], () => Promise.resolve(bytes));
  const evidence = await read(platform);
  const { manifest } = JSON.parse(evidence.receipt.toString("utf8"));
  check(
    manifest.size === descriptor.size &&
      manifest.mediaType === descriptor.mediaType,
  );
}

// Only for an unclaimed publicationIndex candidate. No registry or archive IO.
export async function annotateNewTexIndex(bytes, children, bundles) {
  try {
    if (!bounded(bytes, indexLimit)) return bytes;
    const { index, descriptors } = parseIndex(bytes);
    if (
      index.mediaType !== oci ||
      Object.keys(index.annotations ?? {}).some((key) => key.startsWith(prefix))
    )
      return bytes;
    const originals = architectures.map((arch) => children[arch]);
    const platforms = architectures.map((architecture, i) => {
      const child = originals[i];
      const descriptor = descriptors[architecture];
      check(
        bounded(child, archiveLimit) &&
          Buffer.byteLength(child) === descriptor.size &&
          digest(child) === descriptor.digest,
      );
      const manifest = JSON.parse(child);
      check(
        manifest.schemaVersion === 2 &&
          manifest.mediaType === descriptor.mediaType,
      );
      return {
        architecture,
        manifestDigest: descriptor.digest,
        configDigest: manifest.config.digest,
      };
    });
    let result = bytes;
    for (const platform of platforms) {
      try {
        const arch = platform.architecture;
        const raw = bundles[arch];
        if (!(raw instanceof Uint8Array) || raw.byteLength > maxBundleBytes)
          continue;
        const bundle = Buffer.from(raw);
        await verify(bundle, descriptors[arch], platform);
        const value = deflateSync(bundle, {
          level: 9,
          maxOutputLength: compressedLimit,
        }).toString("base64");
        const annotations = { ...index.annotations, [prefix + arch]: value };
        const candidate = JSON.stringify({ ...index, annotations });
        if (Buffer.byteLength(candidate) > indexLimit) continue;
        // baseBindingArchive stores an array of strings inside a JSON tag message.
        const message = JSON.stringify([candidate, ...originals]);
        if (Buffer.byteLength(JSON.stringify({ message })) > archiveLimit)
          continue;
        index.annotations = annotations;
        result = candidate;
      } catch {
        // Optional evidence for one architecture cannot suppress the other.
      }
    }
    return result;
  } catch {
    return bytes;
  }
}

// The caller authenticates the exact parent digest independently of the index.
export async function readTexIndexBundle(bytes, trustedDigest, platform) {
  try {
    check(bounded(bytes, indexLimit) && digest(bytes) === trustedDigest);
    const { index, descriptors } = parseIndex(bytes);
    const arch = platform.architecture;
    check(
      architectures.includes(arch) &&
        descriptors[arch].digest === platform.manifestDigest,
    );
    const value = index.annotations?.[prefix + arch];
    if (value === undefined) return null;
    check(
      index.mediaType === oci &&
        value.length <= 4 * Math.ceil(compressedLimit / 3),
    );
    const compressed = Buffer.from(value, "base64");
    check(
      compressed.length <= compressedLimit &&
        compressed.toString("base64") === value,
    );
    const { buffer, engine } = inflateSync(compressed, {
      maxOutputLength: maxBundleBytes,
      info: true,
    });
    check(engine.bytesWritten === compressed.length);
    await verify(buffer, descriptors[arch], platform);
    return buffer;
  } catch {
    throw new InvalidPublicationEvidence();
  }
}
