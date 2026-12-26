import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import { AppError } from "./index.js";
import { SourcePathIndex } from "./source-path.js";
import {
  SourceZipWriter,
  sortZipFiles,
  sourceZipBlockSize,
} from "./source-zip.js";

const bufferedBlocksPerTurn = 2;

export type SourceZipFile = {
  path: string;
  bytes?: Uint8Array | undefined;
  absolutePath?: string | undefined;
  size?: number | undefined;
  stream?: AsyncIterable<Uint8Array> | Iterable<Uint8Array> | undefined;
};

/** Stream ZIP records after the caller has validated paths and input limits. */
export async function* sourceZipChunks(
  files: readonly SourceZipFile[],
  maximum: number,
  tooLarge: () => Error,
  signal?: AbortSignal,
): AsyncGenerator<Uint8Array> {
  const names = new SourcePathIndex();
  for (const file of files) {
    const path = file.path.replaceAll("\\", "/");
    const conflict = names.add(path);
    if (conflict !== undefined)
      throw new AppError(
        "ZIP_DUPLICATE_PATH",
        `Source paths conflict when letter case and Unicode form are ignored: ${conflict}, ${path}`,
        422,
      );
  }
  const writer = new SourceZipWriter(maximum, tooLarge);
  let bufferedBlocks = 0;
  for (const { file, name } of sortZipFiles(files, (file) => file.path)) {
    signal?.throwIfAborted();
    const path = file.path.replaceAll("\\", "/");
    if (
      name.length === 0 ||
      name.length > 0xffff ||
      /^[a-z]:|^\/|\/$/i.test(path) ||
      path.split("/").includes("..")
    )
      throw new AppError(
        "INVALID_SOURCE_PATH",
        "Source path must name a file",
        422,
      );
    const member = writer.member();
    const bytes = file.bytes;
    if (bytes !== undefined) {
      // Count the final push in writer.add even for empty or block-aligned files.
      for (
        let offset = 0;
        offset <= bytes.length;
        offset += sourceZipBlockSize
      ) {
        if (bufferedBlocks === bufferedBlocksPerTurn) {
          await yieldToEventLoop();
          signal?.throwIfAborted();
          bufferedBlocks = 0;
        }
        member.push(bytes.subarray(offset, offset + sourceZipBlockSize));
        bufferedBlocks++;
      }
    } else {
      const size = file.size ?? 0;
      const input =
        file.stream ??
        (file.absolutePath === undefined
          ? undefined
          : size === 0
            ? []
            : (createReadStream(file.absolutePath, {
                end: size - 1,
                signal,
              }) as AsyncIterable<Buffer>));
      if (input === undefined)
        throw new Error(`Source file has no readable content: ${file.path}`);
      let received = 0;
      for await (const chunk of input) {
        signal?.throwIfAborted();
        received += chunk.byteLength;
        if (received > size) throw sourceChanged();
        member.push(chunk);
      }
      if (received !== size) throw sourceChanged();
    }
    yield* writer.add(name, member);
  }
  for (const file of files) {
    signal?.throwIfAborted();
    if (file.absolutePath === undefined) continue;
    const metadata = await stat(file.absolutePath);
    if (!metadata.isFile() || metadata.size !== file.size)
      throw sourceChanged();
  }
  yield* writer.finish();
}

function sourceChanged(): AppError {
  return new AppError(
    "SOURCE_FILE_CHANGED",
    "Source changed while its ZIP was being generated",
    409,
  );
}
