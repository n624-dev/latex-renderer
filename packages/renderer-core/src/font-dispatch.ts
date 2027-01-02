import { randomUUID } from "node:crypto";
import { open, rename, writeFile, type FileHandle } from "node:fs/promises";
import {
  fontUploadTimeoutMs,
  maxFontHeaderBytes,
} from "@latex-renderer/contracts/font-upload";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import type { FontInspection } from "@latex-renderer/contracts/font-supply";
import {
  directoryPath,
  dispatchBytes,
  fontInputFormat,
  fontSwitchHeader,
  fontSwitchRegistrations,
  maxFontTransferBytes,
  type FontSwitchSelection,
  parseDispatch,
  readOwnedFile,
  replyLimit,
  familyRequestLimit,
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
export function verifyReply(reply: Buffer, digest: string, inputs: Input[]) {
  if (!reply.subarray(0, 65).equals(Buffer.from(digest + "\n")))
    throw unavailable();
  if (reply.subarray(65).equals(Buffer.from("INVALID_FONT")))
    throw new AppError("INVALID_FONT", "Invalid or unsupported font", 400);
  let offset = 65;
  // Declarations may differ between registrations. One reader must report
  // the same ordered faces for identical originals in this batch.
  const seen = new Map<string, FontInspection["faces"]>();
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
    const hash = inspection.original.sha256;
    const previous = seen.get(hash);
    if (previous && !isDeepStrictEqual(previous, inspection.faces))
      throw unavailable();
    seen.set(hash, inspection.faces);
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
  filename: string | readonly string[],
  output: Buffer | readonly Buffer[],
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
  if (header.length > maxFontHeaderBytes + 1) throw unavailable();
  const names = typeof filename === "string" ? [filename] : filename;
  const files = Buffer.isBuffer(output) ? [output] : output;
  if (
    files.length !== fontSwitchRegistrations(selection).length ||
    names.length !== files.length ||
    files.reduce((total, file) => total + file.length, 0) >
      (files.length === 1 ? 1 : 2) * maxFontTransferBytes
  )
    throw unavailable();
  const inputs = files.map((bytes, i) => {
    const name = names[i];
    if (!name || !Buffer.isBuffer(bytes) || bytes.length > maxFontTransferBytes)
      throw unavailable();
    fontInputFormat(name, bytes);
    return { declaration: { filename: name }, bytes: Buffer.from(bytes) };
  });
  const data = Buffer.concat([header, ...inputs.map((input) => input.bytes)]);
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
    inputs.length > 1,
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
  family = false,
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
    ...(family && { kind: "font-family-v1" }),
  });
  return exchangeFontRequest(
    directory,
    workerUid,
    data,
    family ? 128 : replyLimit(inputs.length),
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
  accept: (reply: Buffer, digest: string) => T | Promise<T>,
  ready?: () => Promise<T | undefined>,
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
      const warmed = await ready?.();
      if (warmed !== undefined) return warmed;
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
          familyRequestLimit,
        );
        if (!data.equals(current)) throw unavailable();
        check();
        return await accept(result, sha256Hex(data));
      }
      await delay(100, undefined, { signal });
    }
  } finally {
    await lease.release();
  }
}
