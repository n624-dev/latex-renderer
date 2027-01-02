import { runWindowsCredential } from "@latex-renderer/setup-core/windows-credential";
import { AppError } from "@latex-renderer/shared";

export function saveWindowsKey(path: string, key: string): void {
  try {
    runWindowsCredential("save", path, process.env, key);
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    if (error.code === "CREDENTIAL_STORE_FAILED")
      throw new AppError("CREDENTIAL_FAILED", "DPAPI storage failed");
    throw withNextStep(error);
  }
}

// Returns undefined only when no key has been saved.
export function loadWindowsKey(path: string): string | undefined {
  try {
    return runWindowsCredential("loadAdmin", path, process.env);
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    if (error.code === "CREDENTIAL_NOT_FOUND") return undefined;
    throw withNextStep(error);
  }
}

function withNextStep(error: AppError): AppError {
  return new AppError(
    error.code,
    error.code === "CREDENTIAL_RUNTIME_FAILED"
      ? "Windows PowerShell could not save or read the admin key. Check that powershell.exe runs on this computer, or set the key in LATEX_RENDER_ADMIN_API_KEY."
      : "The saved admin key could not be read. Save it again with auth login --api-key-stdin.",
    error.status,
  );
}
