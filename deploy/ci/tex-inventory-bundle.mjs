import { createHash } from "node:crypto";
import { readBoundedFile } from "./bounded-file.mjs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  maxReceiptBytes,
  publicationIdentity,
  validateBaseReceipt,
} from "../scripts/ghcr-base-publication.mjs";
import {
  indexTexPlatforms,
  InvalidPublicationEvidence,
} from "./daily-tex-review.mjs";
import {
  inventoryPath,
  maxInventoryBytes,
  verifyPublishedInventory,
} from "./scan-base-vulnerabilities.mjs";

const magic = "tex1 ";
const headerBytes = magic.length + 64 + 1;
export const maxBundleBytes = headerBytes + maxReceiptBytes + maxInventoryBytes;

function requireValid(condition) {
  if (!condition) throw new InvalidPublicationEvidence();
}

export function bundleKey({ architecture, manifestDigest }) {
  requireValid(
    ["amd64", "arm64"].includes(architecture) &&
      typeof manifestDigest === "string" &&
      /^sha256:[a-f0-9]{64}$/.test(manifestDigest),
  );
  return architecture + "/" + manifestDigest.slice(7) + ".tex1";
}

function header(receipt, inventory) {
  const hash = createHash("sha256").update(receipt).update(inventory);
  return Buffer.from(magic + hash.digest("hex") + "\n");
}

// Only the compact, LF-terminated files emitted by bind. Re-encoding is
// a check against duplicate JSON keys and hidden data, never a replacement.
function checkPublic(platform, evidence) {
  const verified = verifyPublishedInventory(platform, evidence);
  if (!verified) return false;
  const { receipt, inventory } = verified;
  const pin = publicationIdentity(receipt);
  requireValid(Object.values(pin).every((value) => typeof value === "string"));
  const { schema, validated, architecture, imageId, scan } = receipt;
  const {
    databaseUpdatedAt,
    scannedAt,
    sbomDigest,
    reportDigest,
    texInventoryDigest,
  } = scan;
  const timestamp =
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/;
  requireValid(timestamp.test(databaseUpdatedAt) && timestamp.test(scannedAt));
  requireValid(
    isDeepStrictEqual(receipt, {
      schema,
      validated,
      ...pin,
      architecture,
      imageId,
      manifest: validateBaseReceipt(receipt, pin),
      scan: {
        imageId,
        databaseUpdatedAt,
        scannedAt,
        sbomDigest,
        reportDigest,
        texInventoryDigest,
      },
    }),
  );
  // The inventory schema also accepts arbitrary printable probe output.
  // Keep only recognized version banners with a public release suffix.
  for (const { banner, version } of inventory.engines) {
    if (banner !== null)
      requireValid(version && /\(TeX Live \d{4}\)$/.test(banner));
  }
  requireValid(
    evidence.receipt.equals(Buffer.from(JSON.stringify(receipt) + "\n")) &&
      evidence.inventory.equals(Buffer.from(JSON.stringify(inventory) + "\n")),
  );
  return true;
}

export async function produceTexBundle(directory, platform, expectedReceipt) {
  try {
    const key = bundleKey(platform);
    const arch = platform.architecture;
    const receipt = await readBoundedFile(
      join(directory, arch + ".json"),
      maxReceiptBytes,
    );
    if (expectedReceipt !== undefined)
      requireValid(receipt.equals(expectedReceipt));
    const inventory = await readBoundedFile(
      inventoryPath(directory, arch),
      maxInventoryBytes,
    );
    if (!checkPublic(platform, { receipt, inventory }))
      return { status: "unavailable" };
    return {
      status: "ok",
      key,
      bytes: Buffer.concat([header(receipt, inventory), receipt, inventory]),
    };
  } catch (error) {
    if (error?.code && !["ELOOP", "EISDIR"].includes(error.code))
      return { status: "unavailable" };
    return { status: "invalid" };
  }
}

// The caller authenticates the source and supplies registry identities
// independently. No identity is learned from the returned object.
export function texBundleReader(platforms, load) {
  const index = indexTexPlatforms(platforms);
  return async ({ architecture, manifestDigest }) => {
    const key = bundleKey({ architecture, manifestDigest });
    const platform = index?.unique.get(architecture + "/" + manifestDigest);
    const other = architecture === "amd64" ? "arm64" : "amd64";
    requireValid(!index?.unique.has(other + "/" + manifestDigest));
    requireValid(
      platform &&
        typeof platform.configDigest === "string" &&
        /^sha256:[a-f0-9]{64}$/.test(platform.configDigest) &&
        platform.configDigest !== manifestDigest,
    );
    const raw = await load(key, maxBundleBytes);
    if (raw === null) return null;
    try {
      requireValid(
        raw instanceof Uint8Array && raw.byteLength <= maxBundleBytes,
      );
      const bytes = Buffer.from(raw);
      const split = bytes.indexOf(10, headerBytes);
      requireValid(
        split >= headerBytes && split < headerBytes + maxReceiptBytes,
      );
      const receipt = bytes.subarray(headerBytes, split + 1);
      const inventory = bytes.subarray(split + 1);
      requireValid(
        inventory.length <= maxInventoryBytes &&
          bytes.subarray(0, headerBytes).equals(header(receipt, inventory)),
      );
      requireValid(checkPublic(platform, { receipt, inventory }));
      return { receipt, inventory };
    } catch {
      throw new InvalidPublicationEvidence();
    }
  };
}
