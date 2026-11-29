import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { AppError } from "./index.js";
import { SourceZipWriter, sortZipFiles } from "./source-zip.js";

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
  const writer = new SourceZipWriter(maximum, tooLarge);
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
    if (file.bytes !== undefined) member.push(file.bytes);
    else {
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
