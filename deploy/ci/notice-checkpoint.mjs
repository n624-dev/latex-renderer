import { isUtf8 } from "node:buffer";
import { lstat, open, realpath, unlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { readBoundedFile } from "./bounded-file.mjs";
import { validNoticeCheckpoint } from "./daily-notice.mjs";

// Four sets of up to 65,536 hashes plus per-finding architecture lists.
const limit = 16 * 1024 ** 2;

async function checkDirectory(directory) {
  const info = await lstat(directory);
  if (
    !info.isDirectory() ||
    info.uid !== process.getuid() ||
    info.mode & 0o077 ||
    (await realpath(directory)) !== directory
  )
    throw new Error("Unsafe notice directory");
}

async function readPrevious(path) {
  try {
    const bytes = await readBoundedFile(path, limit);
    if (isUtf8(bytes)) {
      const text = bytes.toString("utf8");
      const state = JSON.parse(text);
      // Reject duplicate properties and alternate encodings.
      if (validNoticeCheckpoint(state) && text.trim() === JSON.stringify(state))
        return state;
    }
  } catch (error) {
    if (error?.code === "ENOENT") return;
  }
  console.warn("::warning::Ignoring invalid daily notice checkpoint.");
}

export async function noticeCheckpoint(runnerTemp, report) {
  if (
    !runnerTemp ||
    runnerTemp === "/" ||
    resolve(runnerTemp) !== runnerTemp ||
    dirname(report) !== runnerTemp ||
    resolve(report) !== report
  )
    throw new Error("Expected a report directly under RUNNER_TEMP");
  const directory = join(runnerTemp, "base-notice");
  await checkDirectory(directory);
  const next = join(directory, "next.json");
  const existing = async (path) =>
    lstat(path).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
  const output = await existing(report);
  if (
    (output && (!output.isFile() || output.nlink !== 1)) ||
    (await existing(next))
  )
    throw new Error("Unsafe report or occupied notice destination");
  return {
    previousNotice: await readPrevious(join(directory, "previous.json")),
    async prepare(result) {
      if (
        !result.groups.length ||
        result.notScanned.length ||
        !result.noticeState
      )
        return;
      const bytes = Buffer.from(JSON.stringify(result.noticeState) + "\n");
      if (
        bytes.length > limit ||
        !validNoticeCheckpoint(JSON.parse(bytes.toString()))
      )
        throw new Error("Invalid next notice checkpoint");
      await checkDirectory(directory);
      const file = await open(next, "wx", 0o600);
      try {
        try {
          await file.writeFile(bytes);
        } finally {
          await file.close();
        }
      } catch (error) {
        await unlink(next);
        throw error;
      }
    },
  };
}
