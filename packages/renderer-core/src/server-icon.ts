import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { dirname, basename } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { iconDispatchSchema } from "@latex-renderer/contracts/font-supply";
import { assertMinimumFreeStorage } from "@latex-renderer/database";
import {
  directoryPath,
  dispatchBytes,
  openFontWorkspace,
  requestLimit,
  unavailable,
} from "@latex-renderer/database/font-handoff";
import { AppError, sha256Hex } from "@latex-renderer/shared";
import { withBufferedIntake } from "@latex-renderer/zip-validation";
import { exchangeFontRequest } from "./font-dispatch.js";

const length = 3 * (32 ** 2 + 180 ** 2);
function chunk(type: string, data: Buffer) {
  const result = Buffer.alloc(12 + data.length);
  result.writeUInt32BE(data.length);
  result.write(type, 4);
  data.copy(result, 8);
  result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4);
  return result;
}

// Only a fixed number of raw pixels crosses the isolation boundary.
// Neither input chunks nor compressed data from the reader reach the browser.
export function encodeServerIcon(pixels: Buffer) {
  if (pixels.length !== length) throw unavailable();
  function png(size: number, start: number) {
    const head = Buffer.alloc(13);
    head.writeUInt32BE(size);
    head.writeUInt32BE(size, 4);
    head[8] = 8;
    head[9] = 2;
    const rows = Buffer.alloc(size * (size * 3 + 1));
    for (let row = 0; row < size; row++) {
      const from = start + row * size * 3;
      pixels.copy(rows, 1 + row * (size * 3 + 1), from, from + size * 3);
    }
    return Buffer.concat([
      Buffer.from("89504e470d0a1a0a", "hex"),
      chunk("IHDR", head),
      chunk("IDAT", deflateSync(rows)),
      chunk("IEND", Buffer.alloc(0)),
    ]).toString("base64");
  }
  return { icon: png(32, 0), touch: png(180, 32 * 32 * 3) };
}

export async function dispatchServerIcon(
  root: string,
  userId: string,
  workerUid: number,
  minFree: number,
  input: Buffer,
  caller: AbortSignal,
) {
  const apiUid = process.geteuid?.();
  if (
    !apiUid ||
    !Number.isSafeInteger(workerUid) ||
    workerUid <= 0 ||
    !input.length ||
    input.length > 45056
  )
    throw unavailable();
  const signal = AbortSignal.any([caller, AbortSignal.timeout(60000)]);
  const expires = Date.now() + 60000;
  const check = () => {
    signal.throwIfAborted();
    if (Date.now() >= expires) throw unavailable();
  };
  const data = Buffer.concat([Buffer.from("server-icon-v1\n"), input]);
  const request = dispatchBytes(
    iconDispatchSchema.parse({
      kind: "server-icon-v1",
      attempt: randomUUID(),
      expires,
      transfer: sha256Hex(data),
      files: [
        { filename: "icon.png", size: input.length, sha256: sha256Hex(input) },
      ],
    }),
  );
  const footprint = {
    bytes: requestLimit + data.length + length + 65,
    inodes: 4,
  };
  return withBufferedIntake(root, userId, footprint, async (workspace) => {
    check();
    assertMinimumFreeStorage(root, minFree + footprint.bytes);
    const directory = await openFontWorkspace(
      root,
      basename(dirname(workspace)),
      apiUid,
    );
    try {
      await writeFile(directoryPath(directory) + "upload", data, {
        flag: "wx",
        mode: 0o640,
        signal,
      });
      return await exchangeFontRequest(
        directory,
        workerUid,
        request,
        length + 65,
        signal,
        check,
        (reply, digest) => {
          if (!reply.subarray(0, 65).equals(Buffer.from(digest + "\n")))
            throw unavailable();
          if (reply.subarray(65).equals(Buffer.from("INVALID_FONT")))
            throw new AppError("INVALID_REQUEST", "Invalid server icon", 400);
          return encodeServerIcon(reply.subarray(65));
        },
      );
    } finally {
      await directory.close();
    }
  });
}
