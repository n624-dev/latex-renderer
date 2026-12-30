import { createHash } from "node:crypto";
import type {
  FontBlob,
  OfficialFontPackManifest,
} from "@latex-renderer/contracts/font-supply";
import { sha256Hex } from "@latex-renderer/shared";

type ReviewedPack = Pick<OfficialFontPackManifest, "tools" | "files">;
type Blobs = ReadonlyMap<string, Uint8Array>;
const maxInventoryBytes = 256 * 1024;
const maxContentBytes = 64 * 1024 ** 2;

function fileBlobs({ original, license }: ReviewedPack["files"][number]) {
  return [
    original,
    license.licenseText,
    license.evidence,
    ...license.documents.map((doc) => doc.blob),
  ];
}

// A reproducible SPDX 2.3 file inventory. The signed per-file reviews carry
// the rights decisions, even when several registrations share one blob.
function spdxInventory(
  { tools, files }: ReviewedPack,
  created: unknown,
  checksums: ReadonlyMap<string, string>,
) {
  if (
    typeof created !== "string" ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(created) ||
    new Date(created).toISOString() !== created.replace("Z", ".000Z")
  )
    throw new Error("Invalid font inventory timestamp");
  const creationInfo = {
    created,
    creators: tools.map(({ name, version }) => `Tool: ${name}-${version}`),
  };
  const hashes = new Set(files.flatMap(fileBlobs).map((blob) => blob.sha256));
  const entries = [...hashes].map((hash) => ({
    SPDXID: `SPDXRef-${hash}`,
    fileName: `./blobs/sha256/${hash}`,
    checksums: [
      { algorithm: "SHA256", checksumValue: hash },
      { algorithm: "SHA1", checksumValue: checksums.get(hash) },
    ],
    licenseConcluded: "NOASSERTION",
    copyrightText: "NOASSERTION",
  }));
  const id = sha256Hex(JSON.stringify([creationInfo, entries]));
  const bytes = Buffer.from(
    JSON.stringify({
      spdxVersion: "SPDX-2.3",
      dataLicense: "CC0-1.0",
      SPDXID: "SPDXRef-DOCUMENT",
      name: "Font pack inventory",
      documentNamespace: `https://github.com/n624-dev/latex-renderer/spdx/${id}`,
      creationInfo,
      files: entries,
      relationships: entries.map((entry) => ({
        spdxElementId: "SPDXRef-DOCUMENT",
        relationshipType: "DESCRIBES",
        relatedSpdxElement: entry.SPDXID,
      })),
    }),
  );
  if (bytes.length > maxInventoryBytes)
    throw new RangeError("Oversized font inventory");
  return bytes;
}

export function fontContentBudget() {
  const sizes = new Map<string, number>();
  const required = new Map<string, number>();
  let total = 0;
  function record({ sha256, size }: FontBlob, requiredBlob = true) {
    if (sizes.has(sha256) && sizes.get(sha256) !== size)
      throw new Error("Inconsistent font pack blob size");
    sizes.set(sha256, size);
    if (requiredBlob && !required.has(sha256)) {
      required.set(sha256, size);
      total += size;
      if (total > maxContentBytes)
        throw new RangeError("Oversized font pack contents");
    }
  }
  return { record, required, total: () => total };
}

// Resolve the entire graph before looking up even the first blob. Upstream
// artifacts constrain sizes and identities but are never retrieval targets.
export function requiredFontPackBlobs(
  manifests: (Pick<ReviewedPack, "files"> & { inventory?: FontBlob })[],
) {
  const { record, required, total } = fontContentBudget();
  const licenses = new Set<string>();
  const inventories = new Set<string>();
  const originals = new Map<string, string>();
  for (const { inventory, files } of manifests) {
    if (inventory) {
      if (inventory.size > maxInventoryBytes)
        throw new RangeError("Oversized font inventory");
      record(inventory);
      inventories.add(inventory.sha256);
    }
    const members = new Set<string>();
    for (const file of files) {
      const { source, itemId, version, artifact } = file.source;
      const key = JSON.stringify([source, itemId, version, artifact.sha256]);
      if (
        members.has(key) ||
        (originals.has(key) && originals.get(key) !== file.original.sha256)
      )
        throw new Error("Ambiguous reviewed font member");
      members.add(key);
      originals.set(key, file.original.sha256);
      record(artifact, false);
      for (const blob of fileBlobs(file)) record(blob);
      licenses.add(file.license.licenseText.sha256);
    }
  }
  return { required, licenses, inventories, total: total() };
}

function verifyBlobs(
  manifests: (ReviewedPack & { inventory?: FontBlob })[],
  blobs: Blobs,
) {
  const { required, licenses, inventories, total } =
    requiredFontPackBlobs(manifests);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const checksums = new Map<string, string>();
  const documents = new Map<string, Uint8Array>();
  for (const [hash, size] of required) {
    const bytes = blobs.get(hash);
    if (
      !(bytes instanceof Uint8Array) ||
      bytes.byteLength !== size ||
      sha256Hex(bytes) !== hash
    )
      throw new Error("Missing or corrupt font pack blob");
    // SPDX 2.3 file metadata only. Integrity always requires SHA-256 above.
    checksums.set(hash, createHash("sha1").update(bytes).digest("hex"));
    if (inventories.has(hash)) documents.set(hash, bytes);
    if (licenses.has(hash)) {
      const text = decoder.decode(bytes);
      if (!text.trim() || text.includes("\0"))
        throw new Error("Invalid font pack licence");
    }
  }
  return { checksums, documents, total };
}

export function assembleInventory(
  pack: ReviewedPack,
  created: string,
  blobs: Blobs,
) {
  const { checksums, total } = verifyBlobs([pack], blobs);
  const inventory = spdxInventory(pack, created, checksums);
  if (total + inventory.length > maxContentBytes)
    throw new RangeError("Oversized font pack contents");
  return inventory;
}

export function verifyContents(
  manifests: OfficialFontPackManifest[],
  blobs: Blobs,
) {
  const { checksums, documents } = verifyBlobs(manifests, blobs);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  for (const manifest of manifests) {
    const hash = manifest.inventory.sha256;
    const document: unknown = JSON.parse(decoder.decode(documents.get(hash)));
    if (
      !document ||
      typeof document !== "object" ||
      !("creationInfo" in document) ||
      !document.creationInfo ||
      typeof document.creationInfo !== "object" ||
      !("created" in document.creationInfo) ||
      sha256Hex(
        spdxInventory(manifest, document.creationInfo.created, checksums),
      ) !== hash
    )
      throw new Error("Inconsistent font pack inventory");
  }
}
