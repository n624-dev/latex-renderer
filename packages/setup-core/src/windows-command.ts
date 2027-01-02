import { lstatSync } from "node:fs";
import { win32 } from "node:path";

export interface WindowsCommand {
  readonly file: string;
  readonly args: readonly string[];
  readonly env: NodeJS.ProcessEnv;
  readonly verbatim: boolean;
}

/** Finds a command in PATH, including the .cmd files that npm creates, and
 * never in the current directory. Returns undefined if it cannot be run. */
export function windowsCommand(
  command: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
): WindowsCommand | undefined {
  const file = findCommand(command, variable(env, "PATH"));
  if (file === undefined || !/\.cmd$/i.test(file))
    return file === undefined
      ? undefined
      : { file, args, env, verbatim: false };
  const values = [file, ...args];
  if (values.some((value) => /["\r\n\0]/.test(value))) return undefined;
  // cmd.exe expands a variable only once, so %, & and other symbols in these
  // quoted values stay plain text. A closing quote needs doubled backslashes.
  const quoted = values.map(
    (value, index) =>
      [
        `LATEX_RENDERER_ARGUMENT_${index}`,
        `"${value.replace(/\\+$/, "$&$&")}"`,
      ] as const,
  );
  return {
    file: win32.join(
      variable(env, "SystemRoot") || "C:\\Windows",
      "System32",
      "cmd.exe",
    ),
    args: [
      "/d",
      "/v:off",
      "/s",
      "/c",
      `"${quoted.map(([name]) => `%${name}%`).join(" ")}"`,
    ],
    env: {
      ...env,
      ...Object.fromEntries(quoted),
      // The command file itself must not start programs from this directory.
      NoDefaultCurrentDirectoryInExePath: "1",
    },
    verbatim: true,
  };
}

function findCommand(command: string, path: string): string | undefined {
  const names = win32.extname(command)
    ? [command]
    : [`${command}.exe`, `${command}.cmd`];
  for (const entry of path.split(";")) {
    const directory = entry.replaceAll('"', "");
    if (!win32.isAbsolute(directory)) continue;
    for (const name of names) {
      const file = win32.join(directory, name);
      try {
        // Microsoft Store commands are links that only lstat can read.
        if (!lstatSync(file).isDirectory()) return file;
      } catch {
        // Not in this directory.
      }
    }
  }
  return undefined;
}

function variable(env: NodeJS.ProcessEnv, name: string): string {
  const key = Object.keys(env).find(
    (key) => key.toLowerCase() === name.toLowerCase(),
  );
  return (key && env[key]) || "";
}
