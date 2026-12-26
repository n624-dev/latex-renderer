import { randomUUID } from "node:crypto";
import { constants, type BigIntStats, type Stats } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  open,
  rename,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname } from "node:path";
import { AppError } from "@latex-renderer/shared";
import { ownershipError, runWindowsCredential } from "./windows-credential.js";

export interface CredentialFile {
  readonly platform: "linux" | "darwin" | "win32";
  readonly path: string;
  readonly env: NodeJS.ProcessEnv;
}

export async function writeCredentialFile(
  { platform, path, env }: CredentialFile,
  secret: string,
): Promise<void> {
  if (!/^lrk_[a-f0-9]{32}_[A-Za-z0-9_-]{43}$/.test(secret))
    throw new AppError("INVALID_API_KEY", "Input is not a render API key", 400);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.part-${randomUUID()}`;
  try {
    if (platform === "win32")
      runWindowsCredential("save", temporary, env, secret);
    else {
      await writeFile(temporary, secret, { mode: 0o600, flag: "wx" });
      await chmod(temporary, 0o600);
    }
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function readCredentialFile({
  platform,
  path,
  env,
}: CredentialFile): Promise<string> {
  if (platform === "win32") return runWindowsCredential("load", path, env);
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  ).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ELOOP")
      throw permissionsError();
    throw error;
  });
  try {
    checkPrivateFile(await file.stat());
    return (await file.readFile("utf8")).trim();
  } finally {
    await file.close();
  }
}

function checkPrivateFile(info: Stats | BigIntStats): void {
  if (
    !info.isFile() ||
    Number(info.mode) & 0o077 ||
    Number(info.uid) !== (process.geteuid?.() ?? Number(info.uid))
  )
    throw permissionsError();
}

export async function deleteCredentialFile({
  platform,
  path,
  env,
}: CredentialFile) {
  const info = await lstat(path, { bigint: true }).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return null;
  });
  if (!info) return false;
  if (platform === "win32") {
    if (!info.isFile()) throw ownershipError();
    runWindowsCredential("checkOwner", path, env);
  } else checkPrivateFile(info);
  const current = await lstat(path, { bigint: true });
  if (
    !current.isFile() ||
    current.dev !== info.dev ||
    current.ino !== info.ino ||
    current.ctimeNs !== info.ctimeNs ||
    current.mtimeNs !== info.mtimeNs ||
    current.size !== info.size
  )
    throw ownershipError();
  await unlink(path);
  return true;
}

function permissionsError(): AppError {
  return new AppError(
    "CREDENTIAL_PERMISSIONS",
    "Credential file must be a regular file owned by the current user with mode 0600",
    401,
  );
}
