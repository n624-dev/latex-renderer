import { createHash, randomUUID } from "node:crypto";
import {
  constants,
  fsyncSync,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  renameSync,
  unlinkSync,
  type BigIntStats,
} from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import type { FontBlob } from "@latex-renderer/contracts/font-supply";
import {
  openStorageDirectory,
  StorageFileMismatchError,
  verifyStorageFile,
} from "@latex-renderer/database";
import { directoryPath } from "@latex-renderer/database/font-handoff";
import { AppError } from "@latex-renderer/shared";
import { syncFile } from "../../../deploy/scripts/durable-storage.mjs";

export function requireRepair(value: unknown): asserts value {
  if (!value)
    throw new AppError("FONT_CONFLICT", "Font repair plan changed", 409);
}

// The public inventory reports unreadable files as damaged. Only stable
// size/hash failures and actual absence are actionable in a repair plan.
export async function diagnoseFile(
  root: string,
  blob: FontBlob,
  signal?: AbortSignal,
): Promise<"missing" | "damaged" | undefined> {
  try {
    await verifyStorageFile(
      root,
      "fonts/" + blob.sha256,
      blob,
      "Font",
      signal && (() => signal.throwIfAborted()),
    );
  } catch (error) {
    signal?.throwIfAborted();
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "missing";
    if (!signal || error instanceof StorageFileMismatchError) return "damaged";
    throw error;
  }
}

const workspace = ".font-repair";

function stat(path: string) {
  return lstatSync(path, { bigint: true, throwIfNoEntry: false });
}

function identity(path: string) {
  const file = stat(path);
  return file ? fileIdentity(file) : null;
}

function fileIdentity(file: BigIntStats) {
  requireRepair(file.isFile());
  return [
    file.dev,
    file.ino,
    file.size,
    file.ctimeNs,
    file.mtimeNs,
    file.nlink,
  ].join("/");
}

function requirePair(live: string, pending: string, expected: string | null) {
  requireRepair(
    expected !== null &&
      identity(live) === expected &&
      identity(pending) === expected,
  );
}

// Only the interrupted link/unlink sequence admits two names. Pin the inode
// through the entire read without relaxing the ordinary storage verifier.
async function verifyInterruptedPair(
  live: string,
  pending: string,
  expected: string,
  blob: FontBlob,
  signal: AbortSignal,
) {
  requirePair(live, pending, expected);
  const handle = await open(
    live,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const file = await handle.stat({ bigint: true });
    requireRepair(
      fileIdentity(file) === expected &&
        file.nlink === 2n &&
        file.size === BigInt(blob.size),
    );
    const hash = createHash("sha256");
    const chunk = Buffer.alloc(Math.min(blob.size, 64 * 1024));
    let offset = 0;
    while (offset < blob.size) {
      signal.throwIfAborted();
      const { bytesRead } = await handle.read(
        chunk,
        0,
        Math.min(chunk.length, blob.size - offset),
        offset,
      );
      requireRepair(bytesRead > 0);
      hash.update(chunk.subarray(0, bytesRead));
      offset += bytesRead;
    }
    const after = await handle.stat({ bigint: true });
    signal.throwIfAborted();
    requireRepair(
      fileIdentity(after) === expected && hash.digest("hex") === blob.sha256,
    );
    requirePair(live, pending, expected);
  } finally {
    await handle.close();
  }
}

function checkDirectory(directory: FileHandle, path: string) {
  requireRepair(realpathSync(directoryPath(directory)) === path);
}

function privateDirectory(directory: FileHandle, root: string) {
  checkDirectory(directory, join(root, workspace));
  const info = fstatSync(directory.fd);
  requireRepair(info.uid === process.geteuid?.() && !(info.mode & 0o077));
}

// The single repair writer holds the fonts directory flock. Publication
// and collection also take the SQLite write lock under the snapshot guard.
export async function observeFiles(
  root: string,
  directory: FileHandle,
  blobs: FontBlob[],
  signal: AbortSignal,
  verified?: (blob: FontBlob) => void,
) {
  const observations = [];
  for (const blob of blobs) {
    signal.throwIfAborted();
    const path = directoryPath(directory) + blob.sha256;
    const file = stat(path);
    const before = file ? fileIdentity(file) : null;
    let kind: "linked" | "missing" | "damaged" | undefined;
    if (file && file.nlink === 2n) {
      // Only a crash between our no-clobber link and removal of the private
      // name is recoverable. Leave every other multiple link alone.
      const work = await openStorageDirectory(root, [workspace]);
      try {
        privateDirectory(work, root);
        requireRepair(before);
        await verifyInterruptedPair(
          path,
          directoryPath(work) + "pending-" + blob.sha256,
          before,
          blob,
          signal,
        );
        privateDirectory(work, root);
        kind = "linked";
      } finally {
        await work.close();
      }
    } else {
      kind = await diagnoseFile(root, blob, signal);
    }
    requireRepair(
      identity(path) === before && (kind === "missing") === (before === null),
    );
    if (kind === undefined && before !== null) verified?.(blob);
    observations.push({ blob, before, kind });
  }
  checkDirectory(directory, join(root, "fonts"));
  return observations;
}

type Observations = Awaited<ReturnType<typeof observeFiles>>;

export function unchanged(
  root: string,
  directory: FileHandle,
  files: Observations,
) {
  checkDirectory(directory, join(root, "fonts"));
  for (const { blob, before } of files)
    requireRepair(identity(directoryPath(directory) + blob.sha256) === before);
}

export async function repairStorage(
  root: string,
  directory: FileHandle,
  files: Observations,
  signal: AbortSignal,
  guarded: (write: () => void) => Promise<void>,
  prepare: () => Promise<Map<string, Buffer>>,
) {
  const base = await openStorageDirectory(root, []);
  try {
    await guarded(() => {
      unchanged(root, directory, files);
      checkDirectory(base, root);
      if (!stat(directoryPath(base) + workspace))
        mkdirSync(directoryPath(base) + workspace, { mode: 0o700 });
      fsyncSync(base.fd);
    });
  } finally {
    await base.close();
  }
  const work = await openStorageDirectory(root, [workspace]);
  const staged = new Map<string, string>();
  try {
    for (const { blob, kind } of files) {
      signal.throwIfAborted();
      if (kind === "damaged")
        await syncFile(directoryPath(directory) + blob.sha256);
    }
    await guarded(() => {
      privateDirectory(work, root);
      unchanged(root, directory, files);
      for (const file of files) {
        if (!file.kind) continue;
        const hash = file.blob.sha256;
        const live = directoryPath(directory) + hash;
        const pending = directoryPath(work) + "pending-" + hash;
        if (file.kind === "linked") {
          requirePair(live, pending, file.before);
          continue;
        }
        // An interrupted private write is disposable. Never reclaim a
        // quarantine entry, a link, or an unrecognized file.
        const leftover = stat(pending);
        if (leftover) {
          requireRepair(
            leftover.isFile() &&
              leftover.nlink === 1n &&
              Number(leftover.uid) === process.geteuid?.(),
          );
          unlinkSync(pending);
        }
        if (file.kind === "damaged") {
          const evidence =
            directoryPath(work) + "damaged-" + hash + "-" + randomUUID();
          requireRepair(!stat(evidence) && identity(live) === file.before);
          renameSync(live, evidence);
          fsyncSync(work.fd);
          file.before = null;
        }
      }
      fsyncSync(work.fd);
      fsyncSync(directory.fd);
    });
    const replacements = await prepare();
    for (const { blob, kind } of files) {
      if (!kind || kind === "linked") continue;
      const bytes = replacements.get(blob.sha256);
      requireRepair(bytes);
      const name = "pending-" + blob.sha256;
      const path = directoryPath(work) + name;
      const handle = await open(path, "wx", 0o640);
      try {
        await handle.writeFile(bytes, { signal });
        await handle.sync();
        const stamp = identity(path);
        requireRepair(stamp);
        await verifyStorageFile(
          root,
          workspace + "/" + name,
          blob,
          "Font",
          () => signal.throwIfAborted(),
        );
        requireRepair(identity(path) === stamp);
        staged.set(blob.sha256, stamp);
      } catch (error) {
        const file = fstatSync(handle.fd, { bigint: true });
        const current = stat(path);
        if (
          file.nlink === 1n &&
          current?.dev === file.dev &&
          current.ino === file.ino
        )
          unlinkSync(path);
        throw error;
      } finally {
        await handle.close();
      }
    }
    await guarded(() => {
      privateDirectory(work, root);
      unchanged(root, directory, files);
      for (const { blob, kind, before } of files) {
        if (kind !== "linked") continue;
        const pending = directoryPath(work) + "pending-" + blob.sha256;
        signal.throwIfAborted();
        requirePair(directoryPath(directory) + blob.sha256, pending, before);
        unlinkSync(pending);
      }
      for (const [hash, stamp] of staged) {
        const pending = directoryPath(work) + "pending-" + hash;
        requireRepair(identity(pending) === stamp);
        // Even a writer outside SQLite cannot lose a good destination.
        linkSync(pending, directoryPath(directory) + hash);
        unlinkSync(pending);
      }
      fsyncSync(directory.fd);
      fsyncSync(work.fd);
    });
  } finally {
    try {
      for (const [hash, stamp] of staged) {
        const path = directoryPath(work) + "pending-" + hash;
        if (identity(path) === stamp) unlinkSync(path);
      }
    } finally {
      await work.close();
    }
  }
}
