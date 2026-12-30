import { isFontFilename } from "@latex-renderer/contracts";
import type {
  FontBlob,
  OfficialFontPackManifest,
} from "@latex-renderer/contracts/font-supply";
import {
  StorageFileMismatchError,
  verifyStorageFile,
} from "@latex-renderer/database";
import { sha256Hex } from "@latex-renderer/shared";
import {
  requiredFontPackBlobs,
  verifyContents,
} from "./font-pack-inventory.js";
import type {
  FontPackReleasePin,
  VerifyFontProvenance,
} from "./font-pack-provenance.js";
import {
  verifyFontPackReleases,
  type DetachedPack,
} from "./official-font-pack.js";

// A local bundle reader. Only signed digest and length reach the reader.
export type OfflineFontReader = (
  sha256: string,
  size: number,
  signal: AbortSignal,
) => AsyncIterable<Uint8Array>;

export interface FontPackSource {
  pins: readonly FontPackReleasePin[];
  packs: ReadonlyMap<string, DetachedPack>;
  verify: (
    ...args: [...Parameters<VerifyFontProvenance>, AbortSignal]
  ) => ReturnType<VerifyFontProvenance>;
  storageRoot: string;
  read: OfflineFontReader;
}

export interface FontPackPlan {
  reused: FontBlob[];
  missing: FontBlob[];
  damaged: FontBlob[];
  retrieveBytes: number;
}

// Prepare one Worker selection. Repeated references can share an inspection,
// never the per-entry review, version or registration.
export function fontPackSelection(manifests: OfficialFontPackManifest[]) {
  const files = new Map<string, OfficialFontPackManifest["files"][number]>();
  const names = new Set<string>();
  for (const file of manifests.flatMap((manifest) => manifest.files)) {
    if (
      !isFontFilename(file.filename) ||
      file.license.rights.server !== "allow"
    )
      throw new Error("Unsupported font pack input");
    const prior = files.get(file.original.sha256);
    if (prior) {
      if (
        prior.filename !== file.filename ||
        JSON.stringify(prior.faces) !== JSON.stringify(file.faces)
      )
        throw new Error("Conflicting font pack faces");
      continue;
    }
    const name = file.filename.toLowerCase();
    if (files.size >= 16 || names.has(name))
      throw new Error("Invalid font pack selection");
    names.add(name);
    files.set(file.original.sha256, file);
  }
  return [...files.values()];
}

export async function storedBlob(
  root: string,
  blob: FontBlob,
  signal: AbortSignal,
): Promise<Buffer | "missing" | "damaged"> {
  // Keep the bytes hashed by the single-link, no-follow storage reader.
  // Never reopen by name after verification or depend on a GC reference.
  let bytes: Buffer | undefined;
  let offset = 0;
  try {
    await verifyStorageFile(
      root,
      "fonts/" + blob.sha256,
      blob,
      "Font",
      (chunk) => {
        signal.throwIfAborted();
        bytes ??= Buffer.alloc(blob.size);
        bytes.set(chunk, offset);
        offset += chunk.length;
      },
    );
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof StorageFileMismatchError) return "damaged";
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return "missing";
    // Unsafe paths, changing files and I/O failures are not cache misses.
    throw error;
  }
  if (!bytes || offset !== blob.size)
    throw new Error("Incomplete stored font blob");
  return bytes;
}

async function retrieve(
  { sha256, size }: FontBlob,
  read: OfflineFontReader,
  signal: AbortSignal,
  check: () => void,
) {
  const bytes = Buffer.alloc(size);
  let offset = 0;
  for await (const chunk of read(sha256, size, signal)) {
    check();
    if (
      !(chunk instanceof Uint8Array) ||
      !chunk.byteLength ||
      chunk.byteLength > size - offset
    )
      throw new Error("Invalid font pack transfer");
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  signal.throwIfAborted();
  if (offset !== size || sha256Hex(bytes) !== sha256)
    throw new Error("Incorrect font pack content");
  return bytes;
}

export async function stageFontPackContents(
  { pins, packs, verify, storageRoot, read }: FontPackSource,
  runtimeDigest: string,
  previous: ReadonlyMap<string, Buffer> | undefined,
  signal: AbortSignal,
  check: () => void,
) {
  const releases = await verifyFontPackReleases(
    pins,
    runtimeDigest,
    packs,
    (manifest, proof) => {
      check();
      return verify(manifest, proof, signal);
    },
  );
  check();
  const manifests = releases.map(({ manifest }) => manifest);
  const files = fontPackSelection(manifests);
  const { required } = requiredFontPackBlobs(manifests);
  const blobs = new Map<string, Buffer>();
  const plan: FontPackPlan = {
    reused: [],
    missing: [],
    damaged: [],
    retrieveBytes: 0,
  };
  for (const [sha256, size] of required) {
    check();
    const blob = { sha256, size };
    const prior = previous?.get(sha256);
    const bytes =
      prior && prior.length === size && sha256Hex(prior) === sha256
        ? prior
        : await storedBlob(storageRoot, blob, signal);
    if (typeof bytes === "string") {
      plan[bytes].push(blob);
      plan.retrieveBytes += size;
    } else {
      blobs.set(sha256, bytes);
      plan.reused.push(blob);
    }
  }
  // Finish all local checks before requesting any replacements. A damaged
  // registration stays untouched even when its replacement verifies.
  for (const blob of [...plan.missing, ...plan.damaged]) {
    check();
    blobs.set(blob.sha256, await retrieve(blob, read, signal, check));
  }
  check();
  verifyContents(manifests, blobs);
  return { releases, files, blobs, plan };
}
