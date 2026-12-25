import { randomUUID } from "node:crypto";
import {
  link,
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, win32 } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

type Launcher =
  "latex-render" | "latex-renderer-mcp" | "n624-latex" | "latex-render-admin";

/** ASCII-only CMD source: Unicode/%/!/quotes in install paths stay in data, not
 * command source. Execute the bundled entry with normal Node argv semantics. */
export function windowsLauncherContents(
  installDirectory: string,
  binDirectory: string,
  name: Launcher,
): string {
  return launcherContents(installDirectory, binDirectory, name, 2);
}

function launcherContents(
  installDirectory: string,
  binDirectory: string,
  name: Launcher,
  version: 1 | 2,
): string {
  const encoded = Buffer.from(
    JSON.stringify({
      install: installDirectory,
      bin: binDirectory,
      entry: win32.join(
        installDirectory,
        "app",
        name === "latex-render-admin"
          ? "latex-render-admin.mjs"
          : `${name === "n624-latex" ? "latex-render" : name}.cjs`,
      ),
      cli: win32.join(binDirectory, "latex-render.cmd"),
    }),
  ).toString("base64");
  const dispatch =
    name === "n624-latex" ? "process.env.N624_LATEX_COMMAND='1';" : "";
  const script = `const c=JSON.parse(Buffer.from('${encoded}','base64').toString('utf8'));process.env.LATEX_RENDER_INSTALL_DIRECTORY=c.install;process.env.LATEX_RENDER_BIN_DIRECTORY=c.bin;process.env.LATEX_RENDER_CLI_PATH=c.cli;${dispatch}${version === 1 ? "process.env.LATEX_RENDER_BASE_URL||='https://latex-render.n624.jp';" : ""}process.argv.splice(1,0,c.entry);${name === "latex-render-admin" ? "import(require('node:url').pathToFileURL(c.entry))" : "require(c.entry)"}`;
  return `@echo off\r\n@rem latex-renderer managed external launcher v${version}\r\nsetlocal DisableDelayedExpansion\r\nnode -e "${script}" -- %*\r\n`;
}

export function hasExternalWindowsBin(
  installDirectory: string,
  binDirectory: string,
): boolean {
  return (
    win32.resolve(installDirectory, "bin").toLowerCase() !==
    win32.resolve(binDirectory).toLowerCase()
  );
}

export async function manageWindowsLaunchers(
  installDirectory: string,
  binDirectory: string,
  remove = false,
  undoLaunchers?: (() => Promise<void>)[],
): Promise<{ repaired: string[]; preserved: string[] }> {
  const result = { repaired: [] as string[], preserved: [] as string[] };
  if (!hasExternalWindowsBin(installDirectory, binDirectory)) return result;
  if (!remove) await mkdir(binDirectory, { recursive: true });
  for (const name of [
    "latex-render",
    "latex-renderer-mcp",
    "n624-latex",
    "latex-render-admin",
  ] as const) {
    if ((name === "n624-latex" || name === "latex-render-admin") && !remove) {
      const installed = await lstat(
        join(installDirectory, "bin", `${name}.cmd`),
      ).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code === "ENOENT")
          return undefined;
        throw error;
      });
      if (!installed?.isFile()) continue;
    }
    const destination = join(binDirectory, `${name}.cmd`),
      expected = windowsLauncherContents(installDirectory, binDirectory, name);
    const current = await readLauncher(destination, expected).catch(
      (error: unknown) => {
        if ((error as NodeJS.ErrnoException).code === "ENOENT")
          return undefined;
        throw error;
      },
    );
    if (current === undefined) {
      if (!remove) {
        // Exclusive creation never overwrites another install/user's launcher.
        try {
          await publishLauncher(destination, expected, true);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
          if (!(await isCurrentLauncher(destination, expected)))
            result.preserved.push(`launcher:${name}`);
          continue;
        }
        undoLaunchers?.push(async () => {
          if (await isCurrentLauncher(destination, expected))
            await rm(destination);
        });
        result.repaired.push(`launcher:${name}`);
      }
    } else if (current.contents !== undefined) {
      const { contents } = current;
      const legacy =
        name !== "latex-render-admin" &&
        contents === launcherContents(installDirectory, binDirectory, name, 1);
      if (contents === expected || legacy) {
        if (remove) await rm(destination);
        else if (legacy) {
          await publishLauncher(destination, expected);
          undoLaunchers?.push(async () => {
            if (await isCurrentLauncher(destination, expected))
              await publishLauncher(destination, contents);
          });
          result.repaired.push(`launcher:${name}`);
        }
      } else result.preserved.push(`launcher:${name}`);
    } else result.preserved.push(`launcher:${name}`);
  }
  return result;
}

/** Reads a launcher. `contents` is undefined if the file cannot be one of ours.
 * Another start publishes its launcher in short steps: the file briefly has a
 * second name, or only a first part of its contents on volumes without hard
 * links. Such a file is read again until it is complete or a second has passed.
 * A second name that remains is from a start that ended early and is removed. */
async function readLauncher(destination: string, expected: string) {
  for (let attempt = 0; ; attempt++) {
    const info = await lstat(destination);
    const contents =
      info.isFile() && info.nlink === 1 && info.size < 16_384
        ? await readFile(destination, "utf8")
        : undefined;
    const incomplete =
      (info.isFile() && info.nlink === 2) ||
      (contents !== undefined &&
        contents !== expected &&
        expected.startsWith(contents));
    if (attempt === 50 && info.isFile() && info.nlink === 2)
      await removeSecondName(destination);
    else if (!incomplete || attempt >= 50) return { contents };
    else await delay(20);
  }
}

async function removeSecondName(destination: string) {
  const { ino } = await lstat(destination, { bigint: true });
  const directory = dirname(destination);
  for (const name of await readdir(directory)) {
    if (!name.startsWith(`${basename(destination)}.part-`)) continue;
    const path = join(directory, name);
    const info = await lstat(path, { bigint: true }).catch(() => undefined);
    if (info?.ino === ino) await rm(path, { force: true });
  }
}

async function isCurrentLauncher(destination: string, expected: string) {
  return (await readLauncher(destination, expected)).contents === expected;
}

async function publishLauncher(
  destination: string,
  contents: string,
  create = false,
) {
  const temporary = `${destination}.part-${randomUUID()}`;
  try {
    await writeFile(temporary, contents, { flag: "wx", mode: 0o600 });
    if (create) {
      try {
        await link(temporary, destination);
      } catch (error) {
        // Windows can report ERROR_INVALID_FUNCTION as EISDIR.
        const code = (error as NodeJS.ErrnoException).code;
        const unsupported = ["EPERM", "ENOTSUP", "EISDIR", "ENOSYS", "EINVAL"];
        if (!code || !unsupported.includes(code)) throw error;
        await writeFile(destination, contents, { flag: "wx", mode: 0o600 });
      }
      await rm(temporary, { force: true });
    } else await rename(temporary, destination);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}
