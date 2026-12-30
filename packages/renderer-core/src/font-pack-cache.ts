import { isDeepStrictEqual } from "node:util";
import { fontEngines } from "@latex-renderer/contracts";
import {
  fontBlobSchema,
  fontInspectionSchema,
  type FontBlob,
  type FontInspection,
  type FontPackOperation,
  type OfficialFontPackManifest,
} from "@latex-renderer/contracts/font-supply";
import {
  assertDistinctFontFaces,
  assertMinimumFreeStorage,
} from "@latex-renderer/database";
import { unavailable } from "@latex-renderer/database/font-handoff";
import { sha256Hex } from "@latex-renderer/shared";
import {
  stageFontPackContents,
  type FontPackSource,
} from "./font-pack-retrieval.js";
import { inspectDirectBatch } from "./font-preparation-inspector.js";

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

interface PackWorker {
  workerUid: number;
  minFreeStorageBytes: number;
  operation: FontPackOperation;
  loader: {
    storageRoot: string;
    signal: AbortSignal;
    current: () => FontPackOperation | undefined;
    load: (
      operation: FontPackOperation,
      inspections: readonly FontInspection[],
      input: CacheInput,
      signal: AbortSignal,
      check: () => void,
    ) => ReturnType<FontPackPreparation["generateAndLoad"]>;
  };
}

type Adapters =
  Pick<FontPackPreparation, "inspect" | "generateAndLoad"> | PackWorker;

// Only called with the private result of stageFontPackContents. Keep one
// authenticated batch even though the cache consumes inspections one by one.
async function packInspector(
  { workerUid, minFreeStorageBytes, operation }: PackWorker,
  storageRoot: string,
  staged: Staged,
  caller: AbortSignal,
  check: () => void,
): Promise<FontPackPreparation["inspect"]> {
  const { files, releases, blobs } = staged;
  if (
    releases.at(-1)?.attestation.subject.manifestSha256 !==
      operation.manifestSha256 ||
    sha256Hex(JSON.stringify(files)) !== operation.filesSha256 ||
    files.reduce((count, file) => count + file.faces.length, 0) > 32 ||
    (operation.engine === "xelatex" &&
      files.some((file) => /\.ttc$/i.test(file.filename)))
  )
    throw unavailable();
  const digest = sha256Hex(
    JSON.stringify([operation, releases.map((r) => r.attestation)]),
  );
  const { results } = await inspectDirectBatch(
    workerUid,
    caller,
    check,
    {
      storageRoot,
      checkSpace(bytes) {
        const minimum = minFreeStorageBytes + bytes;
        if (!Number.isSafeInteger(minimum)) throw unavailable();
        assertMinimumFreeStorage(storageRoot, minimum);
      },
    },
    () => ({
      userId: operation.ownerId,
      header: Buffer.from("font-pack-inspection-v1 " + digest + "\n"),
      files,
      snapshot: () => blobs,
    }),
  );
  if (results.length !== files.length) throw unavailable();
  let index = 0;
  return (filename, input, signal) => {
    const result = results[index++];
    if (!result || signal !== caller || result.inspection.filename !== filename)
      throw unavailable();
    const bytes = blobs.get(result.inspection.original.sha256);
    if (!bytes || !bytes.equals(input)) throw unavailable();
    return Promise.resolve({ bytes, inspection: result.inspection });
  };
}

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
  adapters: Adapters,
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
    "loader" in adapters
      ? (input, caller) =>
          adapters.loader.load(
            adapters.operation,
            inspections,
            input,
            caller,
            check,
          )
      : adapters.generateAndLoad,
    signal,
    check,
    "loader" in adapters ? adapters.operation.challenge : undefined,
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
    const { inspect } = request;
    if (typeof inspect !== "function") throw unavailable();
    return this.#prepare(request, {
      inspect,
      generateAndLoad: request.generateAndLoad,
    });
  }

  async prepareWithWorker(
    request: Omit<FontPackPreparation, "inspect" | "generateAndLoad">,
    worker: PackWorker,
  ) {
    const { workerUid, minFreeStorageBytes, loader } = worker;
    const { isCurrent, ...source } = request;
    const operation = structuredClone(worker.operation);
    const { operationId, ownerId, targetId, revision } = operation;
    if (
      source.storageRoot !== loader.storageRoot ||
      typeof operationId !== "string" ||
      !/^updop_[A-Za-z0-9_-]{1,80}$/.test(operationId) ||
      typeof ownerId !== "string" ||
      !ownerId.trim() ||
      ownerId.length > 128 ||
      !Number.isSafeInteger(targetId) ||
      targetId <= 0 ||
      !Number.isSafeInteger(revision) ||
      revision < 0 ||
      !Number.isSafeInteger(minFreeStorageBytes) ||
      minFreeStorageBytes < 0 ||
      source.runtimeDigest !== operation.runtimeDigest ||
      source.engine !== operation.engine ||
      source.recipeSha256 !== operation.recipeSha256
    )
      throw unavailable();
    return this.#prepare(
      {
        ...source,
        signal: AbortSignal.any([source.signal, loader.signal]),
        isCurrent: () =>
          Object.is(isCurrent(), true) &&
          isDeepStrictEqual(operation, loader.current()),
      },
      { workerUid, minFreeStorageBytes, operation, loader },
    );
  }

  async #prepare(
    request: Omit<FontPackPreparation, "inspect" | "generateAndLoad">,
    adapters: Adapters,
  ) {
    if (this.#busy) throw new Error("Font cache preparation in progress");
    this.#busy = true;
    try {
      const { runtimeDigest, engine, recipeSha256, isCurrent } = request;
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
      check();
      const inspect =
        "inspect" in adapters
          ? adapters.inspect
          : await packInspector(
              adapters,
              request.storageRoot,
              staged,
              signal,
              check,
            );
      const generation = await prepareCache(
        staged,
        { runtimeDigest, engine, recipeSha256 },
        inspect,
        adapters,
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
