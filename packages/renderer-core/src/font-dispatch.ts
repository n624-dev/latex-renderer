import { randomUUID } from "node:crypto";
import { open, rename, type FileHandle } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import {
  directoryPath,
  dispatchBytes,
  fontInputFormat,
  parseDispatch,
  readOwnedFile,
  replyLimit,
  requestLimit,
  unavailable,
  verifyFontInspection,
} from "@latex-renderer/database/font-handoff";
import { AppError, sha256Hex } from "@latex-renderer/shared";
import { acquireMutationLockOnHandle } from "../../../deploy/scripts/mutation-lock.mjs";
import {
  notifyWorker,
  workerIdleConfiguration,
} from "../../../deploy/scripts/worker-demand.mjs";

type Input = { declaration: { filename: string }; bytes: Buffer };

// One exact request digest followed by one B2 frame per file, in order.
// Do not split an untrusted response into an unbounded number of lines.
function verifyReply(reply: Buffer, digest: string, inputs: Input[]) {
  if (!reply.subarray(0, 65).equals(Buffer.from(digest + "\n")))
    throw unavailable();
  if (reply.subarray(65).equals(Buffer.from("INVALID_FONT")))
    throw new AppError("INVALID_FONT", "Invalid or unsupported font", 400);
  let offset = 65;
  const faces = inputs.map(({ declaration, bytes }) => {
    const end = reply.indexOf(10, offset);
    if (end < 0) throw unavailable();
    const frame = reply.subarray(offset, end);
    offset = end + 1;
    return verifyFontInspection(declaration.filename, bytes, frame).inspection
      .faces;
  });
  if (offset !== reply.length) throw unavailable();
  return faces;
}

export async function dispatchFonts(
  directory: FileHandle,
  workerUid: number,
  inputs: Input[],
  transfer: string,
  expires: number,
  signal: AbortSignal,
  check: () => void,
) {
  const files = inputs.map(({ declaration: { filename }, bytes }) => {
    fontInputFormat(filename, bytes);
    return { sha256: sha256Hex(bytes), size: bytes.length, filename };
  });
  const data = dispatchBytes({
    attempt: randomUUID(),
    expires,
    transfer,
    files,
  });
  parseDispatch(data);
  const path = directoryPath(directory);
  const file = await open(path + "font-pending", "wx", 0o640);
  const lease = await acquireMutationLockOnHandle(file);
  try {
    await file.writeFile(data);
    check();
    await rename(path + "font-pending", path + "font-request");
    // Lost hints and an idle exit racing publication cannot strand a live
    // request. The socket carries only the existing one-byte wake hint.
    const idle = workerIdleConfiguration().enabled;
    let wakeAt = 0;
    for (;;) {
      check();
      if (idle && performance.now() >= wakeAt) {
        wakeAt = performance.now() + 5000;
        void notifyWorker();
      }
      const result = await readOwnedFile(
        directory,
        "font-result",
        workerUid,
        replyLimit(inputs.length),
      ).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT")
          throw unavailable();
      });
      if (result) {
        const current = await readOwnedFile(
          directory,
          "font-request",
          process.geteuid?.() ?? 0,
          requestLimit,
        );
        if (!data.equals(current)) throw unavailable();
        check();
        return verifyReply(result, sha256Hex(data), inputs);
      }
      await delay(100, undefined, { signal });
    }
  } finally {
    await lease.release();
  }
}
