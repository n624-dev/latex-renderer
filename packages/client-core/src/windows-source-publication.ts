import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import type { AppError } from "@latex-renderer/shared";

const execFileAsync = promisify(execFile);

export async function checkWindowsSourceDirectory(
  directory: string,
  errors: { changedOutput: () => AppError; outputConflict: () => AppError },
  move?: { temporary: string; destination: string },
): Promise<void> {
  const windows = process.env.SystemRoot;
  if (!windows) throw errors.changedOutput();
  // Node lstat identifies junctions and symlinks, but does not expose the
  // reparse attribute for all tags. File.Move uses a non-replacing rename on
  // the same volume, whereas Node rename replaces an existing destination.
  const command = `
    $ErrorActionPreference = 'Stop'
    $chain = [Collections.Generic.Stack[string]]::new()
    $entry = [IO.DirectoryInfo]::new($env:LATEX_RENDER_SOURCE_DIRECTORY)
    while ($null -ne $entry) {
      $chain.Push($entry.FullName)
      $entry = $entry.Parent
    }
    foreach ($path in $chain) {
      $attributes = [IO.File]::GetAttributes($path)
      if (($attributes -band [IO.FileAttributes]::ReparsePoint) -or
          !($attributes -band [IO.FileAttributes]::Directory)) { exit 2 }
    }
    if ($env:LATEX_RENDER_SOURCE_TEMPORARY) {
      $attributes = [IO.File]::GetAttributes($env:LATEX_RENDER_SOURCE_TEMPORARY)
      if ($attributes -band ([IO.FileAttributes]::ReparsePoint -bor [IO.FileAttributes]::Directory)) { exit 2 }
      try {
        [IO.File]::Move($env:LATEX_RENDER_SOURCE_TEMPORARY, $env:LATEX_RENDER_SOURCE_DESTINATION)
      } catch {
        $cause = $_.Exception.GetBaseException()
        if (($cause.HResult -band 0xffff) -in 80, 183) { exit 3 }
        throw
      }
    }
  `;
  await execFileAsync(
    join(windows, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command],
    {
      windowsHide: true,
      env: {
        ...process.env,
        LATEX_RENDER_SOURCE_DIRECTORY: directory,
        LATEX_RENDER_SOURCE_TEMPORARY: move?.temporary ?? "",
        LATEX_RENDER_SOURCE_DESTINATION: move?.destination ?? "",
      },
    },
  ).catch((error: unknown) => {
    const code = (error as { code?: number } | null)?.code;
    if (code === 3) throw errors.outputConflict();
    if (code === 2) throw errors.changedOutput();
    throw error;
  });
}
