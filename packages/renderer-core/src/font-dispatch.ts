import { randomUUID } from "node:crypto";
import { open, rename, writeFile, type FileHandle } from "node:fs/promises";
import {
  fontUploadTimeoutMs,
  maxFontHeaderBytes,
} from "@latex-renderer/contracts/font-upload";
import { setTimeout as delay } from "node:timers/promises";
import {
  directoryPath,
  dispatchBytes,
  fontInputFormat,
  fontSwitchHeader,
  maxFontTransferBytes,
  type FontSwitchSelection,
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
  const frames = inputs.map(({ declaration, bytes }) => {
    const end = reply.indexOf(10, offset);
    if (end < 0) throw unavailable();
    const frame = reply.subarray(offset, end);
    offset = end + 1;
    const { inspection } = verifyFontInspection(
      declaration.filename,
      bytes,
      frame,
    );
    return { inspection, frame };
  });
  if (offset !== reply.length) throw unavailable();
  return frames;
}

// Preserve the exact Worker-owned frame for private staging. Legacy intake
// continues to receive only the faces it needs for publication.
export async function dispatchFontFrames(
  directory: FileHandle,
  workerUid: number,
  inputs: Input[],
  transfer: string,
  expires: number,
  signal: AbortSignal,
  check: () => void,
) {
  return dispatch(
    directory,
    workerUid,
    inputs,
    transfer,
    expires,
    signal,
    check,
    verifyReply,
  );
}

export async function dispatchFonts(
  ...args: Parameters<typeof dispatchFontFrames>
) {
  const results = await dispatchFontFrames(...args);
  return results.map(({ inspection }) => inspection.faces);
}

// Internal only, in a reserved B3 workspace. This acknowledgment conveys
// no reusable load evidence. Reconcile lost replies against operation state.
export async function dispatchFontSwitch(
  directory: FileHandle,
  workerUid: number,
  selection: FontSwitchSelection,
  filename: string,
  output: Buffer,
  caller: AbortSignal,
  authorize: () => void,
) {
  return dispatchFontSelectionSwitch(
    directory,
    workerUid,
    selection,
    [{ filename, bytes: output }],
    caller,
    authorize,
  );
}

export async function dispatchFontSelectionSwitch(
  directory: FileHandle,
  workerUid: number,
  selection: FontSwitchSelection,
  outputs: readonly { filename: string; bytes: Buffer }[],
  caller: AbortSignal,
  authorize: () => void,
) {
  const expires = Date.now() + fontUploadTimeoutMs;
  const signal = AbortSignal.any([
    caller,
    AbortSignal.timeout(fontUploadTimeoutMs),
  ]);
  const check = () => {
    signal.throwIfAborted();
    if (Date.now() >= expires) throw unavailable();
    authorize();
  };
  check();
  const header = fontSwitchHeader(selection);
  if (
    outputs.length !== (selection.registrations?.length ?? 1) ||
    header.length > maxFontHeaderBytes + 1
  )
    throw unavailable();
  let size = 0;
  const inputs = outputs.map(({ filename, bytes }) => {
    fontInputFormat(filename, bytes);
    size += bytes.length;
    if (size > maxFontTransferBytes) throw unavailable();
    return { declaration: { filename }, bytes };
  });
  const data = Buffer.concat([header, ...inputs.map(({ bytes }) => bytes)]);
  // Dispatch the same snapshot even if the caller reuses its buffers.
  let offset = header.length;
  for (const input of inputs) {
    input.bytes = data.subarray(offset, offset + input.bytes.length);
    offset += input.bytes.length;
  }
  await writeFile(directoryPath(directory) + "upload", data, {
    flag: "wx",
    mode: 0o640,
    signal,
  });
  await dispatch(
    directory,
    workerUid,
    inputs,
    sha256Hex(data),
    expires,
    signal,
    check,
    (reply, digest) => {
      if (!reply.equals(Buffer.from(digest + "\nFONT_SWITCHED")))
        throw unavailable();
    },
  );
}

async function dispatch<T>(
  directory: FileHandle,
  workerUid: number,
  inputs: Input[],
  transfer: string,
  expires: number,
  signal: AbortSignal,
  check: () => void,
  accept: (reply: Buffer, digest: string, inputs: Input[]) => T,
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
  return exchangeFontRequest(
    directory,
    workerUid,
    data,
    replyLimit(inputs.length),
    signal,
    check,
    (reply, digest) => accept(reply, digest, inputs),
  );
}

// Both protocols use the same locked request and Worker-owned result.
export async function exchangeFontRequest<T>(
  directory: FileHandle,
  workerUid: number,
  data: Buffer,
  limit: number,
  signal: AbortSignal,
  check: () => void,
  accept: (reply: Buffer, digest: string) => T,
) {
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
        limit,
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
        return accept(result, sha256Hex(data));
      }
      await delay(100, undefined, { signal });
    }
  } finally {
    await lease.release();
  }
}
