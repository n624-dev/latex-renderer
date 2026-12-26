import { constants, type BigIntStats, type Stats } from "node:fs";
import { access, lstat, mkdir } from "node:fs/promises";
import { AppError } from "@latex-renderer/shared";

export function assertOutputDirectory(
  info: Pick<
    Stats | BigIntStats,
    "isDirectory" | "isSymbolicLink" | "uid" | "mode"
  >,
): void {
  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    (process.getuid !== undefined && Number(info.uid) !== process.getuid()) ||
    (process.platform !== "win32" && (Number(info.mode) & 0o022) !== 0)
  )
    throw new AppError(
      "UNSAFE_OUTPUT_DIRECTORY",
      "Artifact output directory must be owned by the current user and not group/world writable",
      400,
    );
}

// Publication creates and renames entries here. Check this before a render.
export async function assertWritableDirectory(path: string): Promise<void> {
  try {
    await access(path, constants.W_OK | constants.X_OK);
  } catch (error) {
    if (
      !["EACCES", "EPERM", "EROFS"].includes(
        (error as NodeJS.ErrnoException).code ?? "",
      )
    )
      throw error;
    throw new AppError(
      "UNSAFE_OUTPUT_DIRECTORY",
      "Artifact output parent directory must be writable by the current user",
      400,
    );
  }
}

export function assertOutputFile(info: Stats | BigIntStats): void {
  if (!info.isFile() || info.isSymbolicLink() || Number(info.nlink) !== 1)
    throw new AppError(
      "UNSAFE_OUTPUT_PATH",
      "Artifact output path must be a regular, single-link file",
      400,
    );
}

export async function optionalOutputStat(
  path: string,
): Promise<Stats | undefined> {
  return lstat(path).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  });
}

export async function ensureSecureDirectory(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  assertOutputDirectory(await lstat(path));
}

export async function assertSafeOutputFile(path: string): Promise<void> {
  const info = await optionalOutputStat(path);
  if (info !== undefined) assertOutputFile(info);
}
