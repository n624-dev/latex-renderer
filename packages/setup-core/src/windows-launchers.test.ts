import { execFileSync, spawnSync } from "node:child_process";
import {
  link,
  mkdtemp,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it } from "vitest";
import {
  manageWindowsLaunchers,
  windowsLauncherContents,
} from "./windows-launchers.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "windows-launcher-test-"));
  roots.push(root);
  return { root, install: join(root, "renderer"), bin: join(root, "commands") };
}
function legacyLauncherContents(
  install: string,
  bin: string,
  name: "latex-render" | "latex-renderer-mcp" | "n624-latex",
): string {
  return windowsLauncherContents(install, bin, name)
    .replace("managed external launcher v2", "managed external launcher v1")
    .replace(
      "process.argv.splice(1,0,c.entry)",
      "process.env.LATEX_RENDER_BASE_URL||='https://latex-render.n624.jp';process.argv.splice(1,0,c.entry)",
    );
}
describe("managed custom Windows launchers", () => {
  it("keeps arbitrary install paths as encoded data, not CMD or JavaScript source", () => {
    const install = "D:\\日本語 & 100% !test! 'app'",
      bin = "D:\\command path";
    const launcher = windowsLauncherContents(install, bin, "latex-render");
    expect(Buffer.from(launcher).every((byte) => byte < 128)).toBe(true);
    expect(launcher).not.toContain(install);
    expect(launcher).not.toContain("LATEX_RENDER_BASE_URL");
    expect(launcher).toContain("DisableDelayedExpansion");
    const encoded = /Buffer\.from\('([^']+)'/.exec(launcher)?.[1];
    expect(
      JSON.parse(Buffer.from(encoded ?? "", "base64").toString("utf8")),
    ).toEqual({
      install,
      bin,
      entry: win32.join(install, "app/latex-render.cjs"),
      cli: win32.join(bin, "latex-render.cmd"),
    });
  });
  it("passes the recorded drive path spelling to the public CLI for removal", () => {
    const install = "D:/LaTeXRenderer";
    const bin = "D:/User commands";
    const wrapper = windowsLauncherContents(install, bin, "n624-latex");
    const script = /node -e "(.+)" --/.exec(wrapper)?.[1];
    const env: NodeJS.ProcessEnv = {};
    runInNewContext(script ?? "", {
      Buffer,
      process: { env, argv: ["node", "setup", "remove"] },
      require: (entry: string) => (entry === "node:path" ? win32 : {}),
    });
    expect(env.LATEX_RENDER_INSTALL_DIRECTORY).toBe(install);
    expect(env.LATEX_RENDER_BIN_DIRECTORY).toBe(bin);
    expect(env.N624_LATEX_COMMAND).toBe("1");
  });
  it("installs and removes only exact owned launchers, preserving conflicts", async () => {
    const { install, bin } = await fixture();
    expect((await manageWindowsLaunchers(install, bin)).repaired).toHaveLength(
      2,
    );
    expect((await manageWindowsLaunchers(install, bin)).repaired).toHaveLength(
      0,
    );
    await writeFile(join(bin, "latex-renderer-mcp.cmd"), "user launcher");
    expect((await manageWindowsLaunchers(install, bin)).preserved).toEqual([
      "launcher:latex-renderer-mcp",
    ]);
    expect(
      (await manageWindowsLaunchers(install, bin, true)).preserved,
    ).toEqual(["launcher:latex-renderer-mcp"]);
    await expect(readFile(join(bin, "latex-render.cmd"))).rejects.toMatchObject(
      { code: "ENOENT" },
    );
    expect(await readFile(join(bin, "latex-renderer-mcp.cmd"), "utf8")).toBe(
      "user launcher",
    );
  });
  it("accepts the same external commands created by another start", async () => {
    const { install, bin } = await fixture();
    const results = await Promise.all([
      manageWindowsLaunchers(install, bin),
      manageWindowsLaunchers(install, bin),
    ]);
    expect(results.flatMap((result) => result.preserved)).toEqual([]);
    expect(results.flatMap((result) => result.repaired).sort()).toEqual([
      "launcher:latex-render",
      "launcher:latex-renderer-mcp",
    ]);
  });
  it("waits for a launcher that another start is still publishing", async () => {
    const { install, bin } = await fixture();
    await mkdir(bin, { recursive: true });
    const [linked, partial] = (
      ["latex-render", "latex-renderer-mcp"] as const
    ).map((name) => ({
      path: join(bin, `${name}.cmd`),
      contents: windowsLauncherContents(install, bin, name),
    })) as [
      { path: string; contents: string },
      { path: string; contents: string },
    ];
    await writeFile(linked.path, linked.contents);
    await link(linked.path, `${linked.path}.part-other`);
    await writeFile(partial.path, partial.contents.slice(0, 40));
    const finish = delay(100).then(async () => {
      await rm(`${linked.path}.part-other`);
      await delay(100);
      await writeFile(partial.path, partial.contents);
    });
    expect(await manageWindowsLaunchers(install, bin)).toEqual({
      repaired: [],
      preserved: [],
    });
    await finish;
  });
  it.each([false, true])(
    "completes a launcher whose second name was left behind (remove %s)",
    async (remove) => {
      const { install, bin } = await fixture();
      await manageWindowsLaunchers(install, bin);
      const launcher = join(bin, "latex-render.cmd");
      await link(launcher, `${launcher}.part-other`);
      await writeFile(`${launcher}.part-unrelated`, "other");
      expect(await manageWindowsLaunchers(install, bin, remove)).toEqual({
        repaired: [],
        preserved: [],
      });
      expect((await readdir(bin)).sort()).toEqual([
        ...(remove ? [] : ["latex-render.cmd"]),
        "latex-render.cmd.part-unrelated",
        ...(remove ? [] : ["latex-renderer-mcp.cmd"]),
      ]);
    },
  );
  it("upgrades exact legacy launchers and preserves modified ones", async () => {
    const { install, bin } = await fixture();
    await mkdir(bin, { recursive: true });
    for (const name of ["latex-render", "latex-renderer-mcp"] as const)
      await writeFile(
        join(bin, `${name}.cmd`),
        legacyLauncherContents(install, bin, name),
      );
    expect((await manageWindowsLaunchers(install, bin)).repaired).toEqual([
      "launcher:latex-render",
      "launcher:latex-renderer-mcp",
    ]);
    expect((await manageWindowsLaunchers(install, bin)).repaired).toEqual([]);
    for (const name of ["latex-render", "latex-renderer-mcp"] as const)
      expect(await readFile(join(bin, `${name}.cmd`), "utf8")).toBe(
        windowsLauncherContents(install, bin, name),
      );
    await writeFile(
      join(bin, "latex-render.cmd"),
      `${legacyLauncherContents(install, bin, "latex-render")}@rem custom\r\n`,
    );
    expect((await manageWindowsLaunchers(install, bin)).preserved).toEqual([
      "launcher:latex-render",
    ]);
    expect(
      (await manageWindowsLaunchers(install, bin, true)).preserved,
    ).toEqual(["launcher:latex-render"]);
  });
  it("keeps the released public launcher and manages the admin alias", async () => {
    const { install, bin } = await fixture();
    await mkdir(join(install, "bin"), { recursive: true });
    await mkdir(bin);
    for (const name of ["n624-latex.cmd", "latex-render-admin.cmd"])
      await writeFile(join(install, "bin", name), "payload launcher");
    const previous = previousPublicLauncher(install, bin);
    const launcher = join(bin, "n624-latex.cmd");
    await writeFile(launcher, previous);
    expect((await manageWindowsLaunchers(install, bin)).repaired).toContain(
      "launcher:latex-render-admin",
    );
    const current = await readFile(launcher, "utf8");
    expect(current).toBe(previous);
    const alias = join(bin, "latex-render-admin.cmd");
    expect(await readFile(alias, "utf8")).toBe(
      windowsLauncherContents(install, bin, "latex-render-admin"),
    );
    await writeFile(launcher, previous + "@rem custom\r\n");
    expect(
      (await manageWindowsLaunchers(install, bin, true)).preserved,
    ).toEqual(["launcher:n624-latex"]);
    await expect(readFile(alias)).rejects.toMatchObject({ code: "ENOENT" });
  });
  it("restores updated Windows launchers and removes only new ones on rollback", async () => {
    const { install, bin } = await fixture();
    await mkdir(join(install, "bin"), { recursive: true });
    await mkdir(bin);
    const previous = legacyLauncherContents(install, bin, "n624-latex");
    const launcher = join(bin, "n624-latex.cmd");
    await writeFile(launcher, previous);
    for (const name of ["n624-latex.cmd", "latex-render-admin.cmd"])
      await writeFile(join(install, "bin", name), "payload launcher");
    const undo: (() => Promise<void>)[] = [];
    await manageWindowsLaunchers(install, bin, false, undo);
    await writeFile(join(bin, "latex-render.cmd"), "custom");
    for (const restore of undo.reverse()) await restore();
    expect(await readFile(launcher, "utf8")).toBe(previous);
    expect(await readFile(join(bin, "latex-render.cmd"), "utf8")).toBe(
      "custom",
    );
    await expect(
      readFile(join(bin, "latex-render-admin.cmd")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("never replaces payload launchers when bin is already inside the install", async () => {
    const { install } = await fixture(),
      bin = join(install, "bin");
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, "latex-render.cmd"), "payload launcher");
    expect(await manageWindowsLaunchers(install, bin)).toEqual({
      repaired: [],
      preserved: [],
    });
    expect(await manageWindowsLaunchers(install, bin, true)).toEqual({
      repaired: [],
      preserved: [],
    });
    expect(await readFile(join(bin, "latex-render.cmd"), "utf8")).toBe(
      "payload launcher",
    );
  });
  it.runIf(process.platform === "win32")(
    "executes an actual custom CMD launcher with correct argv and environment",
    async () => {
      const { root, bin } = await fixture(),
        install = join(root, "日本語 & 100% !test! 'app'");
      await mkdir(join(install, "app"), { recursive: true });
      await writeFile(
        join(install, "app/latex-render.cjs"),
        "console.log(JSON.stringify({args:process.argv.slice(2),install:process.env.LATEX_RENDER_INSTALL_DIRECTORY,bin:process.env.LATEX_RENDER_BIN_DIRECTORY,base:process.env.LATEX_RENDER_BASE_URL??null,renderer:process.env.LATEX_RENDER_RENDERER_URL??null}));process.exitCode=7;",
      );
      await manageWindowsLaunchers(install, bin);
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        LATEX_RENDER_RENDERER_URL: "https://renderer.test",
      };
      delete env.LATEX_RENDER_BASE_URL;
      const result = spawnSync(
        "cmd.exe",
        [
          "/d",
          "/s",
          "/c",
          `""${join(bin, "latex-render.cmd")}" --version "two words""`,
        ],
        {
          encoding: "utf8",
          env,
          windowsVerbatimArguments: true,
          timeout: 15_000,
        },
      );
      expect(result.error).toBeUndefined();
      expect(result.status, result.stderr).toBe(7);
      expect(JSON.parse(result.stdout)).toEqual({
        args: ["--version", "two words"],
        install,
        bin,
        base: null,
        renderer: "https://renderer.test",
      });
    },
  );
});

// The native CI checkout is shallow. Full checkouts compare these wrappers
// and their continuation offsets with each shipped version below.
function payloadWrapper(publicCommand: boolean) {
  return [
    "@echo off",
    "setlocal",
    ...(publicCommand
      ? ['if /I "%~n0"=="n624-latex" set "N624_LATEX_COMMAND=1"']
      : []),
    'for %%I in ("%~dp0..") do set "LATEX_RENDER_INSTALL_DIRECTORY=%%~fI"',
    'node "%~dp0..\\app\\latex-render.cjs" %*',
    "",
  ].join("\n");
}

function previousPublicLauncher(install: string, bin: string) {
  return windowsLauncherContents(install, bin, "latex-render").replace(
    "process.argv.splice(1,0,c.entry)",
    "process.env.N624_LATEX_COMMAND='1';process.argv.splice(1,0,c.entry)",
  );
}

const tags = ["v1.6.9", ...Array.from({ length: 9 }, (_, i) => `v1.7.${i}`)];
it.runIf(spawnSync("git", ["cat-file", "-e", "v1.6.9^{commit}"]).status === 0)(
  "ends each replacement by the released CMD continuation offset",
  async () => {
    const install = "D:\\Client & 日本語",
      bin = "D:\\command path";
    const payload = await readFile("client/windows/latex-render.cmd", "utf8");
    for (const tag of tags) {
      const source = (file: string) =>
        execFileSync("git", ["show", tag + ":" + file], { encoding: "utf8" });
      const previous = source("client/windows/latex-render.cmd");
      expect(previous).toBe(payloadWrapper(tag !== "v1.6.9"));
      const offsets = ["\n", "\r\n"].map((eol) =>
        Buffer.byteLength(previous.replace(/\r?\n/g, eol)),
      );
      expect(
        Buffer.byteLength(payload.replace(/\r?\n/g, "\r\n")),
      ).toBeLessThanOrEqual(Math.min(...offsets));

      const names = ["latex-render", "latex-renderer-mcp"] as (
        "latex-render" | "latex-renderer-mcp" | "n624-latex"
      )[];
      if (tag !== "v1.6.9") names.push("n624-latex");
      const module = source("packages/setup-core/src/windows-launchers.ts");
      const wrappers = execFileSync(
        process.execPath,
        ["--input-type=module-typescript"],
        {
          input:
            module +
            `\nfor (const name of ${JSON.stringify(names)})
          console.log(JSON.stringify(windowsLauncherContents(${JSON.stringify(install)}, ${JSON.stringify(bin)}, name)));`,
          encoding: "utf8",
        },
      )
        .trim()
        .split(/\r?\n/);
      for (const [i, name] of names.entries()) {
        const released = JSON.parse(wrappers[i] ?? "") as string;
        const current = windowsLauncherContents(install, bin, name);
        expect(current).toBe(released);
      }
    }
  },
);

it.runIf(process.platform === "win32")(
  "keeps the updater exit code when CMD resumes in a replaced launcher",
  async () => {
    const { install, bin } = await fixture();
    await mkdir(join(install, "bin"), { recursive: true });
    await mkdir(join(install, "app"));
    await mkdir(bin);
    const payload = await readFile("client/windows/latex-render.cmd");
    await writeFile(
      join(install, "app", "win.cjs"),
      await readFile("client/windows/win.cjs"),
    );
    await writeFile(
      join(install, "app", "latex-render.cjs"),
      `
      const fs = require("node:fs");
      const [action, path] = process.argv.slice(2);
      if (action === "setup") fs.renameSync(path + ".new", path);
      console.log(action);
      process.exitCode = 7;
    `,
    );
    for (const external of [false, true]) {
      const path = join(
        external ? bin : join(install, "bin"),
        "n624-latex.cmd",
      );
      const old = external
        ? [previousPublicLauncher(install, bin)]
        : [false, true].flatMap((pub) =>
            ["\n", "\r\n"].map((eol) =>
              payloadWrapper(pub).replaceAll("\n", eol),
            ),
          );
      for (const previous of old) {
        await writeFile(path, previous);
        await writeFile(
          path + ".new",
          external
            ? windowsLauncherContents(install, bin, "n624-latex")
            : payload,
        );
        for (const action of ["setup", "doctor"]) {
          const result = spawnSync(
            "cmd.exe",
            ["/d", "/s", "/c", `""${path}" ${action} "${path}""`],
            {
              encoding: "utf8",
              windowsVerbatimArguments: true,
              timeout: 15000,
            },
          );
          expect(result.status, result.stderr).toBe(7);
          expect(result.stdout.trim()).toBe(action);
          expect(result.stderr).toBe("");
        }
      }
    }
  },
  30000,
);

it.runIf(process.platform === "win32")(
  "prints literal PowerShell launcher paths in both registration examples",
  async () => {
    const { root } = await fixture();
    const install = join(root, "Client $HOME `n 'one'");
    const script = await readFile("client/windows/install.ps1", "utf8");
    const examples = script.slice(
      script.indexOf("  $bin ="),
      script.indexOf("\n} finally"),
    );
    const result = spawnSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "$InstallDirectory = $env:TEST_INSTALL\n" + examples,
      ],
      { encoding: "utf8", env: { ...process.env, TEST_INSTALL: install } },
    );
    expect(result.status, result.stderr).toBe(0);
    const path = join(install, "bin", "n624-latex.cmd").replaceAll("'", "''");
    expect(result.stdout).toContain(`-- '${path}' mcp`);
    expect(result.stdout).toContain(`-- cmd /c '${path}' mcp`);
  },
);
