import {
  fontPackAttestationSchema,
  maxOfficialFontManifestBytes,
  officialFontPackManifestBytes,
  officialFontPackManifestSchema,
  type FontPackAttestation,
  type OfficialFontPackManifest,
  type OfficialFontPackRef,
} from "@latex-renderer/contracts/font-supply";
import { sha256Hex } from "@latex-renderer/shared";
import { assembleInventory, verifyContents } from "./font-pack-inventory.js";
import {
  verifyFontPackProvenance,
  checkDetachedProof,
  type FontPackReleasePin,
  type VerifyFontProvenance,
} from "./font-pack-provenance.js";

type ReviewedPack = Omit<OfficialFontPackManifest, "format" | "inventory">;
type Blobs = ReadonlyMap<string, Uint8Array>;
export type DetachedPack = { manifest: Uint8Array; provenance: Uint8Array };

// Limit work before schema validation can produce an error for each element.
// Even 16 collections with all faces, reserved names and documents fit here.
function boundMetadata(value: unknown) {
  let remaining = 8192;
  function visit(item: unknown, depth: number) {
    if (--remaining < 0 || depth > 8)
      throw new RangeError("Font pack metadata too complex");
    if (typeof item === "string" && item.length > 256)
      throw new RangeError("Oversized font pack field");
    if (item && typeof item === "object") {
      if (Array.isArray(item) && item.length > 32)
        throw new RangeError("Oversized font pack list");
      for (const key of Object.keys(item)) {
        if (key.length > 64) throw new RangeError("Oversized font pack key");
        visit(Reflect.get(item, key), depth + 1);
      }
    }
  }
  visit(value, 0);
}

function checkIdentities({
  runtimeDigests,
  tools,
  files,
}: OfficialFontPackManifest) {
  if (
    new Set(runtimeDigests).size !== runtimeDigests.length ||
    new Set(tools.map((tool) => tool.name)).size !== tools.length ||
    files.some(
      ({ filename, faces }) =>
        /\.(ttf|otf)$/i.test(filename) && faces.length !== 1,
    )
  )
    throw new Error("Ambiguous font pack metadata");
}

// Publisher input comes from reviewed source records. No signing or fetching.
export function assembleOfficialFontPack(
  reviewed: ReviewedPack,
  created: string,
  blobs: Blobs,
) {
  boundMetadata(reviewed);
  if ("format" in reviewed || "inventory" in reviewed)
    throw new Error("Unexpected generated font pack fields");
  const { tools, files } = officialFontPackManifestSchema.shape;
  const inventory = assembleInventory(
    { tools: tools.parse(reviewed.tools), files: files.parse(reviewed.files) },
    created,
    blobs,
  );
  const parsed = officialFontPackManifestSchema.parse({
    ...reviewed,
    format: "official-font-pack-v1",
    inventory: { sha256: sha256Hex(inventory), size: inventory.byteLength },
  });
  checkIdentities(parsed);
  const manifest = officialFontPackManifestBytes(parsed);
  const subject = { ...parsed.pack, manifestSha256: sha256Hex(manifest) };
  return { manifest, inventory, subject };
}

function parseManifest(bytes: Uint8Array) {
  const value: unknown = JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(bytes),
  );
  boundMetadata(value);
  const manifest = officialFontPackManifestSchema.parse(value);
  if (!Buffer.from(officialFontPackManifestBytes(manifest)).equals(bytes))
    throw new Error("Noncanonical official font manifest");
  checkIdentities(manifest);
  return manifest;
}

// Pins come from an independent release record, root first. Only return the
// dependency order once the entire closure has passed verification. This
// authorizes planning only. Both callers must still verifyContents.
export async function verifyFontPackReleases(
  pins: readonly FontPackReleasePin[],
  runtimeDigest: string,
  packs: ReadonlyMap<string, DetachedPack>,
  verify: VerifyFontProvenance,
) {
  if (typeof verify !== "function") throw new Error("Missing offline verifier");
  return readReleases(pins, runtimeDigest, packs, verify);
}

// Reconstruct an archive without asserting authenticity or refreshing trust.
export function inspectArchivedReleases(
  pins: readonly FontPackReleasePin[],
  runtimeDigest: string,
  packs: ReadonlyMap<string, DetachedPack>,
) {
  return readReleases(pins, runtimeDigest, packs, null);
}

async function readReleases(
  pins: readonly FontPackReleasePin[],
  runtimeDigest: string,
  packs: ReadonlyMap<string, DetachedPack>,
  verify: VerifyFontProvenance | null,
) {
  const root = pins[0];
  if (!root || pins.length > 17 || packs.size !== pins.length)
    throw new Error("Invalid font pack set");
  // Snapshot all pins before yielding to the verifier.
  const releases = new Map(
    pins.map(({ sourceCommit, ...receipt }) => {
      const attestation = fontPackAttestationSchema.parse(receipt);
      return [
        attestation.subject.id,
        { ...attestation, sourceCommit },
      ] as const;
    }),
  );
  if (releases.size !== pins.length)
    throw new Error("Duplicate font pack release");
  const visiting = new Set<string>();
  const verified = new Map<
    string,
    {
      manifest: OfficialFontPackManifest;
      attestation: FontPackAttestation;
    }
  >();

  async function visit(ref: OfficialFontPackRef) {
    const { id, version, manifestSha256 } = ref;
    const pin = releases.get(id);
    if (
      !pin ||
      pin.subject.version !== version ||
      pin.subject.manifestSha256 !== manifestSha256 ||
      visiting.has(id)
    )
      throw new Error("Missing, conflicting or circular font pack dependency");
    if (verified.has(id)) return;
    visiting.add(id);
    const pack = packs.get(id);
    if (
      !pack ||
      Object.keys(pack).length !== 2 ||
      !(pack.manifest instanceof Uint8Array) ||
      !pack.manifest.byteLength ||
      pack.manifest.byteLength > maxOfficialFontManifestBytes
    )
      throw new Error("Invalid detached font pack");
    // Keep the parser's snapshot private even if the verifier retains its
    // input after returning. These bytes will determine every blob request.
    const bytes = Uint8Array.from(pack.manifest);
    const sourceCommit = pin.sourceCommit;
    if (verify)
      await verifyFontPackProvenance(
        pin,
        Buffer.from(bytes),
        pack.provenance,
        verify,
      );
    else checkDetachedProof(pin, bytes, pack.provenance);
    const attestation = { subject: pin.subject, bundle: pin.bundle };
    const manifest = parseManifest(bytes);
    if (
      manifest.pack.id !== id ||
      manifest.pack.version !== version ||
      manifest.sourceCommit !== sourceCommit ||
      !manifest.runtimeDigests.includes(runtimeDigest)
    )
      throw new Error("Incompatible font pack release");
    for (const dependency of manifest.dependencies) await visit(dependency);
    visiting.delete(id);
    verified.set(id, { manifest, attestation });
  }

  await visit(root.subject);
  if (verified.size !== releases.size)
    throw new Error("Unrelated font pack release");
  return [...verified.values()];
}

export async function verifyOfficialFontPack(
  pins: readonly FontPackReleasePin[],
  runtimeDigest: string,
  packs: ReadonlyMap<string, DetachedPack>,
  blobs: Blobs,
  verify: VerifyFontProvenance,
) {
  const result = await verifyFontPackReleases(
    pins,
    runtimeDigest,
    packs,
    verify,
  );
  verifyContents(
    result.map(({ manifest }) => manifest),
    blobs,
  );
  return result;
}
