import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { basename, dirname } from "node:path";
import {
  fontArchiveDispatchSchema,
  fontSupplyDispatchSchema,
} from "@latex-renderer/contracts/font-supply";
import { fontUploadTimeoutMs } from "@latex-renderer/contracts/font-upload";
import { assertMinimumFreeStorage } from "@latex-renderer/database";
import {
  bindFontSupply,
  directoryPath,
  dispatchBytes,
  inspectionLines,
  openFontWorkspace,
  prepareFontSupply,
  readOwnedFile,
  requestLimit,
  supplyPrefixBytes,
  unavailable,
  type CurrentFontSupply,
  type issueFontSupply,
} from "@latex-renderer/database/font-handoff";
import { sha256Hex } from "@latex-renderer/shared";
import { withBufferedIntake } from "@latex-renderer/zip-validation";
import { exchangeFontRequest } from "./font-dispatch.js";

// Always close the issuer's handle, including failures before slot admission.
// A Worker-owned response alone cannot prove the receipt was consumed.
export async function dispatchApprovedFontSupply(
  config: Parameters<typeof dispatchFontSupply>[0],
  approval: ReturnType<typeof issueFontSupply>,
  input: Buffer,
) {
  try {
    const evidence = await dispatchFontSupply(
      config,
      approval.current,
      input,
      approval.signal,
      approval.deadline,
    );
    approval.complete();
    return evidence;
  } catch (error) {
    approval.revoke();
    throw error;
  }
}

// Private inspection only. The operation owner supplies the live review and
// a fresh attempt shared with the Worker outside the intake workspace.
export async function dispatchFontSupply(
  {
    storageRoot,
    workerUid,
    minFreeStorageBytes,
    checkSpace,
  }: {
    storageRoot: string;
    workerUid: number;
    minFreeStorageBytes: number;
    checkSpace?: (bytes: number) => void;
  },
  current: CurrentFontSupply,
  input: Buffer,
  caller: AbortSignal,
  operationDeadline = Infinity,
) {
  caller.throwIfAborted();
  const apiUid = process.geteuid?.() ?? 0;
  const {
    review,
    check: authorized,
    header,
    kind,
    file,
    archive,
    replyPrefix,
    replyLimit,
  } = bindFontSupply(current);
  const { userId, supply } = review;
  if (
    !apiUid ||
    !Number.isSafeInteger(workerUid) ||
    workerUid <= 0 ||
    !Number.isSafeInteger(minFreeStorageBytes) ||
    minFreeStorageBytes < 0 ||
    !Buffer.isBuffer(input) ||
    input.length !== file.size
  )
    throw unavailable();
  const start = Date.now();
  const expires = Math.min(
    review.expiresAt,
    start + fontUploadTimeoutMs,
    operationDeadline,
  );
  const budget = Math.max(0, expires - start);
  const deadline = performance.now() + budget;
  const signal = AbortSignal.any([caller, AbortSignal.timeout(budget)]);
  const check = () => {
    authorized();
    signal.throwIfAborted();
    if (Date.now() >= expires || performance.now() >= deadline)
      throw unavailable();
  };
  const footprint = {
    bytes: header.length + input.length + requestLimit + replyLimit + 36,
    inodes: 4,
  };
  check();
  const evidence = await withBufferedIntake(
    storageRoot,
    userId,
    footprint,
    async (workspace) => {
      check();
      checkSpace?.(footprint.bytes);
      assertMinimumFreeStorage(
        storageRoot,
        minFreeStorageBytes + footprint.bytes,
      );
      const data = Buffer.concat([header, input]);
      const artifactBytes = data.subarray(header.length);
      const plan = archive ?? prepareFontSupply(supply, artifactBytes);
      plan.checkInput(artifactBytes);
      const schema = archive
        ? fontArchiveDispatchSchema
        : fontSupplyDispatchSchema;
      const request = dispatchBytes(
        schema.parse({
          kind,
          attempt: randomUUID(),
          expires,
          transfer: sha256Hex(data),
          files: [file],
        }),
      );
      const directory = await openFontWorkspace(
        storageRoot,
        basename(dirname(workspace)),
        apiUid,
      );
      try {
        check();
        await writeFile(directoryPath(directory) + "upload", data, {
          flag: "wx",
          mode: 0o640,
          signal,
        });
        check();
        const result = await exchangeFontRequest(
          directory,
          workerUid,
          request,
          replyLimit,
          signal,
          check,
          (reply, digest) => {
            if (
              !reply.subarray(0, 65).equals(Buffer.from(digest + "\n")) ||
              reply.length <= supplyPrefixBytes
            )
              throw unavailable();
            const response = reply.subarray(supplyPrefixBytes);
            const result = plan.verify(artifactBytes, response);
            const verified =
              "files" in result
                ? result.files[0]
                : {
                    ...result,
                    ...inspectionLines(response, true),
                  };
            if (
              !verified ||
              !reply
                .subarray(0, supplyPrefixBytes)
                .equals(replyPrefix(digest, response, verified.optionsBytes))
            )
              throw unavailable();
            return {
              ...verified,
              ...(archive && { artifactBytes }),
              reviewSha256: review.reviewSha256,
            };
          },
        );
        check();
        if (
          !data.equals(
            await readOwnedFile(directory, "upload", apiUid, data.length),
          )
        )
          throw unavailable();
        return result;
      } finally {
        await directory.close();
      }
    },
  );
  check();
  return evidence;
}
