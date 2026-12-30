import {
  fontPackEvidenceSchema,
  officialFontPackManifestBytes,
  type FontPackEvidence,
} from "@latex-renderer/contracts/font-supply";
import { sha256Hex } from "@latex-renderer/shared";
import {
  requiredFontPackBlobs,
  verifyContents,
} from "./font-pack-inventory.js";
import { fontPackSelection, storedBlob } from "./font-pack-retrieval.js";
import type {
  FontPackReleasePin,
  VerifyFontProvenance,
} from "./font-pack-provenance.js";
import {
  inspectArchivedReleases,
  verifyFontPackReleases,
  type DetachedPack,
} from "./official-font-pack.js";

interface Trust {
  pins: readonly FontPackReleasePin[];
  verify: VerifyFontProvenance;
}

export interface OfflinePackEvidence extends Trust {
  runtimeDigest: string;
  packs: ReadonlyMap<string, DetachedPack>;
}

type Releases = Awaited<ReturnType<typeof verifyFontPackReleases>>;

// Build the exact same index on admission and on archive inspection. Include
// every review, even when B14 selects a repeated original only once.
export function indexReleases(releases: Releases, runtimeDigest: string) {
  const manifests = releases.map(({ manifest }) => manifest);
  const files = fontPackSelection(manifests);
  for (const { files } of manifests)
    for (const {
      license: { rights },
    } of files)
      if (rights.backup !== "allow" || rights.restore !== "allow")
        throw new Error("Font pack cannot be retained");
  const { required } = requiredFontPackBlobs(manifests);
  const sizes = new Map(required);
  const records = releases.map(({ manifest, attestation }) => {
    const { subject, bundle } = attestation;
    const manifestSize = officialFontPackManifestBytes(manifest).length;
    for (const { sha256, size } of [
      { sha256: subject.manifestSha256, size: manifestSize },
      bundle,
    ]) {
      if (sizes.has(sha256) && sizes.get(sha256) !== size)
        throw new Error("Inconsistent font pack size");
      sizes.set(sha256, size);
    }
    return {
      pin: { ...attestation, sourceCommit: manifest.sourceCommit },
      manifestSize,
      inventory: manifest.inventory,
      dependencies: manifest.dependencies,
    };
  });
  const evidence = fontPackEvidenceSchema.parse({
    runtimeDigest,
    filesSha256: sha256Hex(JSON.stringify(files)),
    releases: records,
    blobs: [...sizes].map(([sha256, size]) => ({ sha256, size })),
  });
  return { manifests, files, required, evidence };
}

// Capture the detached inputs actually seen by the offline verifier. Neither
// a mutable reader nor a later change to the caller's map can substitute them.
export async function preparePackEvidence(
  { pins, packs, runtimeDigest, verify }: OfflinePackEvidence,
  read: (hash: string) => Buffer,
  check: () => void,
) {
  const blobs = new Map<string, Buffer>();
  const releases = await verifyFontPackReleases(
    pins,
    runtimeDigest,
    packs,
    (manifest, proof) => {
      check();
      for (const bytes of [manifest, proof])
        blobs.set(sha256Hex(bytes), Buffer.from(bytes));
      return verify(manifest, proof);
    },
  );
  check();
  const { manifests, required, evidence } = indexReleases(
    releases,
    runtimeDigest,
  );
  for (const [hash, size] of required) {
    check();
    const bytes = read(hash);
    if (bytes.length !== size) throw new Error("Incorrect pack blob size");
    blobs.set(hash, Buffer.from(bytes));
  }
  verifyContents(manifests, blobs);
  return {
    evidence,
    readBlob: (hash: string) => {
      const bytes = blobs.get(hash);
      if (!bytes) throw new Error("Missing font pack blob");
      return bytes;
    },
  };
}

async function checkStoredPack(
  root: string,
  evidence: FontPackEvidence,
  trust: Trust | null,
  signal = AbortSignal.timeout(300_000),
) {
  const { runtimeDigest, blobs, releases } = evidence;
  const contents = new Map<string, Buffer>();
  for (const blob of blobs) {
    const bytes = await storedBlob(root, blob, signal);
    if (typeof bytes === "string")
      throw new Error("Missing or damaged font pack evidence");
    contents.set(blob.sha256, bytes);
  }
  const packs = new Map<string, DetachedPack>();
  for (const {
    pin: { subject, bundle },
  } of releases) {
    const manifest = contents.get(subject.manifestSha256);
    const provenance = contents.get(bundle.sha256);
    if (!manifest || !provenance)
      throw new Error("Incomplete detached font pack");
    packs.set(subject.id, { manifest, provenance });
  }
  const checked = trust
    ? await verifyFontPackReleases(
        trust.pins,
        runtimeDigest,
        packs,
        trust.verify,
      )
    : await inspectArchivedReleases(
        releases.map(({ pin }) => pin).reverse(),
        runtimeDigest,
        packs,
      );
  const rebuilt = indexReleases(checked, runtimeDigest);
  if (JSON.stringify(rebuilt.evidence) !== JSON.stringify(evidence))
    throw new Error("Font pack references do not match the archive");
  verifyContents(rebuilt.manifests, contents);
}

// Only the application supplies the current release pins and offline adapter.
// The archive path deliberately returns no usable switch authorization.
export function packSwitchVerifier({ pins, verify }: Trust) {
  return async (
    root: string,
    evidence: FontPackEvidence,
    signal?: AbortSignal,
  ) => {
    await checkStoredPack(root, evidence, { pins, verify }, signal);
    return true;
  };
}

export async function checkPackArchive(
  root: string,
  evidence: FontPackEvidence,
) {
  await checkStoredPack(root, evidence, null);
}
