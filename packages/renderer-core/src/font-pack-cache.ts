import { fontEngines } from "@latex-renderer/contracts";
import {
  fontBlobSchema,
  fontInspectionSchema,
  type FontBlob,
  type FontInspection,
  type OfficialFontPackManifest,
} from "@latex-renderer/contracts/font-supply";
import { assertDistinctFontFaces } from "@latex-renderer/database";
import { sha256Hex } from "@latex-renderer/shared";
import {
  stageFontPackContents,
  type FontPackSource,
} from "./font-pack-retrieval.js";

interface CacheTarget {
  runtimeDigest: string;
  engine: "lualatex" | "xelatex";
  recipeSha256: string;
}

interface CacheInput extends CacheTarget {
  inputSha256: string;
  challenge?: string;
  fonts: { inspection: FontInspection; bytes: Buffer }[];
}

// Both calls belong to the admitted, restricted Worker. The adapter must
// finish cleanup before settling, including on abort. There is no fallback.
export interface FontPackPreparation extends FontPackSource, CacheTarget {
  signal: AbortSignal;
  isCurrent: () => boolean;
  inspect: (
    filename: string,
    input: Buffer,
    signal: AbortSignal,
  ) => Promise<{ bytes: Buffer; inspection: FontInspection }>;
  generateAndLoad: (
    input: CacheInput,
    signal: AbortSignal,
  ) => Promise<{
    runtimeDigest: string;
    engine: CacheTarget["engine"];
    inputSha256: string;
    cache: FontBlob;
    bytes: Uint8Array;
    loaded: { sha256: string; faceIndex: number }[];
  }>;
}

type Staged = Awaited<ReturnType<typeof stageFontPackContents>>;

function copy(bytes: Uint8Array) {
  const result = Buffer.alloc(bytes.byteLength);
  result.set(bytes);
  return result;
}

function copyBlob(blobs: Staged["blobs"], hash: string) {
  const bytes = blobs.get(hash);
  if (!bytes) throw new Error("Missing staged font");
  return copy(bytes);
}

function checkedInspection(
  file: OfficialFontPackManifest["files"][number],
  engine: CacheTarget["engine"],
  result: Awaited<ReturnType<FontPackPreparation["inspect"]>>,
) {
  const { bytes } = result;
  const inspection = fontInspectionSchema.parse(result.inspection);
  if (
    !Buffer.isBuffer(bytes) ||
    bytes.length !== file.original.size ||
    sha256Hex(bytes) !== file.original.sha256 ||
    inspection.filename !== file.filename ||
    inspection.unpack !== null ||
    inspection.original.size !== file.original.size ||
    inspection.original.sha256 !== file.original.sha256 ||
    inspection.faces.length !== file.faces.length ||
    !fontEngines(inspection.faces)?.includes(engine) ||
    inspection.faces.some((face, index) => {
      const signed = file.faces[index];
      return (
        face.index !== signed?.index ||
        face.family !== signed.family ||
        face.style !== signed.style ||
        face.postScriptName !== signed.postScriptName ||
        face.weight !== signed.weight
      );
    })
  )
    throw new Error("Inspection does not match requested font");
  return inspection;
}

async function prepareCache(
  staged: Staged,
  target: CacheTarget,
  inspect: FontPackPreparation["inspect"],
  generateAndLoad: FontPackPreparation["generateAndLoad"],
  signal: AbortSignal,
  check: () => void,
) {
  const inspections: FontInspection[] = [];
  for (const file of staged.files) {
    check();
    const result = await inspect(
      file.filename,
      copyBlob(staged.blobs, file.original.sha256),
      signal,
    );
    check();
    inspections.push(checkedInspection(file, target.engine, result));
  }
  assertDistinctFontFaces(inspections);
  const { bytes, cache, inputSha256 } = await generateVerifiedCache(
    target,
    inspections,
    (hash) => copyBlob(staged.blobs, hash),
    generateAndLoad,
    signal,
    check,
  );
  return {
    blobs: staged.blobs,
    bytes,
    metadata: {
      ...target,
      inputSha256,
      cache,
      inspections,
      releases: staged.releases,
      plan: staged.plan,
    },
  };
}

export async function generateVerifiedCache(
  target: CacheTarget,
  inspections: FontInspection[],
  read: (hash: string) => Buffer,
  generateAndLoad: FontPackPreparation["generateAndLoad"],
  signal: AbortSignal,
  check: () => void,
  challenge?: string,
) {
  const inputSha256 = sha256Hex(
    JSON.stringify({ ...target, inspections, challenge }),
  );
  const expected = inspections.flatMap(({ output, faces }) =>
    faces.map(({ index }) => ({ sha256: output.sha256, faceIndex: index })),
  );
  check();
  const result = await generateAndLoad(
    {
      ...target,
      inputSha256,
      ...(challenge !== undefined && { challenge }),
      fonts: inspections.map((inspection) => ({
        inspection: structuredClone(inspection),
        bytes: read(inspection.output.sha256),
      })),
    },
    signal,
  );
  check();
  const cache = fontBlobSchema.parse(result.cache);
  if (
    result.runtimeDigest !== target.runtimeDigest ||
    result.engine !== target.engine ||
    result.inputSha256 !== inputSha256 ||
    !Array.isArray(result.loaded) ||
    result.loaded.length !== expected.length ||
    expected.some(({ sha256, faceIndex }, i) => {
      const loaded = result.loaded[i];
      return loaded?.sha256 !== sha256 || loaded.faceIndex !== faceIndex;
    }) ||
    !(result.bytes instanceof Uint8Array) ||
    result.bytes.byteLength !== cache.size
  )
    throw new Error("Invalid font cache or load result");
  const bytes = copy(result.bytes);
  if (sha256Hex(bytes) !== cache.sha256)
    throw new Error("Damaged generated font cache");
  return { bytes, cache, inputSha256 };
}

type Generation = Awaited<ReturnType<typeof prepareCache>>;

// One disposable slot per admitted target. A handoff pins a complete snapshot
// even while another attempt runs. No shared storage writes or selection changes.
export class FontPackCache {
  #prepared?: Generation;
  #busy = false;

  get current() {
    const generation = this.#prepared;
    if (!generation) return undefined;
    return {
      ...structuredClone(generation.metadata),
      readBlob: (sha256: string) => copyBlob(generation.blobs, sha256),
      readCache: () => copy(generation.bytes),
    };
  }

  async prepare(request: FontPackPreparation) {
    if (this.#busy) throw new Error("Font cache preparation in progress");
    this.#busy = true;
    try {
      const {
        runtimeDigest,
        engine,
        recipeSha256,
        isCurrent,
        inspect,
        generateAndLoad,
      } = request;
      if (
        !["lualatex", "xelatex"].includes(engine) ||
        !fontBlobSchema.shape.sha256.safeParse(recipeSha256).success
      )
        throw new Error("Invalid font cache target");
      const timeout = 300_000;
      const deadline = performance.now() + timeout;
      const signal = AbortSignal.any([
        request.signal,
        AbortSignal.timeout(timeout),
      ]);
      const check = () => {
        signal.throwIfAborted();
        const current = isCurrent();
        if (typeof current !== "boolean" || !current)
          throw new Error("Stale font cache preparation");
        if (performance.now() >= deadline)
          throw new Error("Font cache preparation timed out");
        signal.throwIfAborted();
      };
      check();
      const staged = await stageFontPackContents(
        request,
        runtimeDigest,
        this.#prepared?.blobs,
        signal,
        check,
      );
      const generation = await prepareCache(
        staged,
        { runtimeDigest, engine, recipeSha256 },
        inspect,
        generateAndLoad,
        signal,
        check,
      );
      const plan = structuredClone(generation.metadata.plan);
      check();
      this.#prepared = generation;
      return plan;
    } finally {
      this.#busy = false;
    }
  }
}
