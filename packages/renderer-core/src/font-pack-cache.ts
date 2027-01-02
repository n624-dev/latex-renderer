import {
  fontBlobSchema,
  type FontBlob,
  type FontInspection,
} from "@latex-renderer/contracts/font-supply";
import { sha256Hex } from "@latex-renderer/shared";

// Shared restricted load protocol used by repair and the host proof.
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
export interface FontLoadAdapter {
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

function copy(bytes: Uint8Array) {
  const result = Buffer.alloc(bytes.byteLength);
  result.set(bytes);
  return result;
}

export async function generateVerifiedCache(
  target: CacheTarget,
  inspections: FontInspection[],
  read: (hash: string) => Buffer,
  generateAndLoad: FontLoadAdapter["generateAndLoad"],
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
