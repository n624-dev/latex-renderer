import { spawnSync } from "node:child_process";
import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { afterEach, describe, expect, it } from "vitest";
import { clientRendererBaseUrl, PUBLIC_ORIGIN } from "@latex-renderer/shared";

const roots: string[] = [];
const names = ["latex-render", "latex-renderer-mcp"] as const;
const cases = [
  { label: "none", values: {}, expected: PUBLIC_ORIGIN },
  {
    label: "base",
    values: { LATEX_RENDER_BASE_URL: "https://base.test" },
    expected: "https://base.test",
  },
  {
    label: "renderer",
    values: { LATEX_RENDER_RENDERER_URL: "https://renderer.test" },
    expected: "https://renderer.test",
  },
  {
    label: "gateway",
    values: { LATEX_RENDER_GATEWAY_URL: "https://gateway.test" },
    expected: "https://gateway.test",
  },
  {
    label: "renderer and gateway",
    values: {
      LATEX_RENDER_RENDERER_URL: "https://renderer.test",
      LATEX_RENDER_GATEWAY_URL: "https://gateway.test",
    },
    expected: "https://renderer.test",
  },
  {
    label: "all",
    values: {
      LATEX_RENDER_BASE_URL: "https://base.test",
      LATEX_RENDER_RENDERER_URL: "https://renderer.test",
      LATEX_RENDER_GATEWAY_URL: "https://gateway.test",
    },
    expected: "https://base.test",
  },
] as const;

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("bundled client launchers", () => {
  it.runIf(process.platform !== "win32")(
    "passes the same arguments, environment, directory and exit status to Local MCP",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "client mcp "));
      roots.push(root);
      const bin = join(root, "bin");
      const links = join(root, "links");
      await mkdir(bin);
      await mkdir(links);
      await mkdir(join(root, "app"));
      for (const name of ["n624-latex", "latex-renderer-mcp"]) {
        const source = name === "n624-latex" ? "latex-render" : name;
        await writeFile(
          join(bin, name),
          await readFile(join(process.cwd(), "client/unix", source)),
          { mode: 0o755 },
        );
        await symlink(join(bin, name), join(links, name));
      }
      await writeFile(
        join(root, "app/latex-renderer-mcp.cjs"),
        `process.stdout.write(JSON.stringify({
          argv: process.argv, cwd: process.cwd(),
          cli: process.env.LATEX_RENDER_CLI_PATH,
          bin: process.env.LATEX_RENDER_BIN_DIRECTORY,
          install: process.env.LATEX_RENDER_INSTALL_DIRECTORY,
          command: process.env.N624_LATEX_COMMAND,
        })); process.exitCode = 7;`,
      );
      const options = { cwd: root, encoding: "utf8", timeout: 15000 } as const;
      const args = ["--example", "two words", "mcp"];
      const existing = spawnSync(
        join(links, "latex-renderer-mcp"),
        args,
        options,
      );
      const current = spawnSync(
        join(links, "n624-latex"),
        ["mcp", ...args],
        options,
      );
      expect(existing.status, existing.stderr).toBe(7);
      expect(current.status, current.stderr).toBe(existing.status);
      expect(current.stdout).toBe(existing.stdout);
      expect(current.stderr).toBe(existing.stderr);
    },
  );

  it.runIf(process.platform !== "win32")(
    "starts Local MCP from latex-render",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "client alias "));
      roots.push(root);
      await mkdir(join(root, "bin"));
      await mkdir(join(root, "app"));
      const launcher = join(root, "bin/latex-render");
      await writeFile(launcher, await readFile("client/unix/latex-render"), {
        mode: 0o755,
      });
      const setup = join(root, "setup.cjs");
      await writeFile(
        setup,
        "exports.completeLauncherUpdate = async () => {};",
      );
      await build({
        entryPoints: ["client/cli.ts"],
        outfile: join(root, "app/latex-render.cjs"),
        bundle: true,
        platform: "node",
        format: "cjs",
        alias: { "@latex-renderer/setup-core": setup },
        external: ["../apps/*"],
      });
      await writeFile(
        join(root, "app/latex-renderer-mcp.cjs"),
        "console.log(JSON.stringify(process.argv.slice(2))); process.exitCode = 7;",
      );
      const result = spawnSync(launcher, ["mcp", "two words"], {
        encoding: "utf8",
        timeout: 15_000,
      });
      expect(result.status, result.stderr).toBe(7);
      expect(JSON.parse(result.stdout)).toEqual(["two words"]);
    },
  );

  it.each([
    { args: ["main.tex"], message: "Run n624-latex setup to configure" },
    {
      args: ["lualatex", "main.tex"],
      message: "Run n624-latex setup to configure",
    },
    { args: ["admin", "--help"], message: "Admin CLI" },
  ])("accepts $args from latex-render", async ({ args, message }) => {
    const home = await mkdtemp(join(tmpdir(), "client-alias-"));
    roots.push(home);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: home,
      APPDATA: home,
      XDG_CONFIG_HOME: home,
      LC_ALL: "en_US.UTF-8",
      LANGUAGE: "",
    };
    for (const name of Object.keys(env))
      if (/^(LATEX_RENDER|N624_LATEX)_/.test(name)) env[name] = undefined;
    const result = spawnSync(
      process.execPath,
      ["--import", "tsx", "apps/cli/src/index.ts", ...args],
      { encoding: "utf8", env, timeout: 15_000 },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(message);
  });

  it.each(cases)(
    "resolves $label with the shared direct-client fallback",
    ({ values, expected }) => {
      expect(clientRendererBaseUrl(values)).toBe(expected);
    },
  );
  it.runIf(process.platform !== "win32")(
    "passes endpoint variables through on Unix without hiding legacy fallbacks",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "client-launcher-endpoint-"));
      roots.push(root);
      const bin = join(root, "bin");
      const app = join(root, "app");
      await mkdir(bin);
      await mkdir(app);
      for (const name of names) {
        await writeFile(
          join(bin, name),
          await readFile(join(process.cwd(), "client", "unix", name)),
          { mode: 0o755 },
        );
        await writeFile(
          join(app, `${name}.cjs`),
          "console.log(JSON.stringify({base:process.env.LATEX_RENDER_BASE_URL??null,renderer:process.env.LATEX_RENDER_RENDERER_URL??null,gateway:process.env.LATEX_RENDER_GATEWAY_URL??null}));",
        );
      }
      for (const name of names)
        for (const testCase of cases) {
          const values: Readonly<Record<string, string | undefined>> =
            testCase.values;
          const env = { ...process.env };
          delete env.LATEX_RENDER_BASE_URL;
          delete env.LATEX_RENDER_RENDERER_URL;
          delete env.LATEX_RENDER_GATEWAY_URL;
          Object.assign(env, values);
          const result = spawnSync(join(bin, name), [], {
            encoding: "utf8",
            env,
            timeout: 15_000,
          });
          expect(
            result.status,
            `${name}: ${testCase.label}: ${result.stderr}`,
          ).toBe(0);
          expect(JSON.parse(result.stdout)).toEqual({
            base: values.LATEX_RENDER_BASE_URL ?? null,
            renderer: values.LATEX_RENDER_RENDERER_URL ?? null,
            gateway: values.LATEX_RENDER_GATEWAY_URL ?? null,
          });
        }
    },
  );

  it.runIf(process.platform === "win32")(
    "passes endpoint variables through on Windows without hiding legacy fallbacks",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "client-launcher-endpoint-"));
      roots.push(root);
      const bin = join(root, "bin");
      const app = join(root, "app");
      await mkdir(bin);
      await mkdir(app);
      await writeFile(
        join(app, "win.cjs"),
        await readFile("client/windows/win.cjs"),
      );
      for (const name of names) {
        await writeFile(
          join(bin, `${name}.cmd`),
          await readFile(
            join(process.cwd(), "client", "windows", `${name}.cmd`),
          ),
        );
        await writeFile(
          join(app, `${name}.cjs`),
          "console.log(JSON.stringify({base:process.env.LATEX_RENDER_BASE_URL??null,renderer:process.env.LATEX_RENDER_RENDERER_URL??null,gateway:process.env.LATEX_RENDER_GATEWAY_URL??null}));",
        );
      }
      for (const name of names)
        for (const testCase of cases) {
          const values: Readonly<Record<string, string | undefined>> =
            testCase.values;
          const env = { ...process.env };
          delete env.LATEX_RENDER_BASE_URL;
          delete env.LATEX_RENDER_RENDERER_URL;
          delete env.LATEX_RENDER_GATEWAY_URL;
          Object.assign(env, values);
          const command = join(bin, `${name}.cmd`);
          const result = spawnSync(
            "cmd.exe",
            ["/d", "/s", "/c", `""${command}""`],
            {
              encoding: "utf8",
              env,
              windowsVerbatimArguments: true,
              timeout: 15_000,
            },
          );
          expect(
            result.status,
            `${name}: ${testCase.label}: ${result.stderr}`,
          ).toBe(0);
          expect(JSON.parse(result.stdout)).toEqual({
            base: values.LATEX_RENDER_BASE_URL ?? null,
            renderer: values.LATEX_RENDER_RENDERER_URL ?? null,
            gateway: values.LATEX_RENDER_GATEWAY_URL ?? null,
          });
        }
    },
  );
});

it.skipIf(process.platform === "win32")(
  "uses the server MCP bundle alongside an older APT client",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "managed-server-"));
    roots.push(root);
    const launcher = join(root, "n624-latex");
    await writeFile(join(root, "apt"), "#!/bin/sh\nexit 9\n", { mode: 0o755 });
    await writeFile(
      join(root, "latex-renderer-mcp.cjs"),
      "console.log(JSON.stringify(process.argv.slice(2))); process.exitCode = 7;",
    );
    const source = await readFile(
      "deploy/scripts/n624-latex-launcher.sh",
      "utf8",
    );
    await writeFile(
      launcher,
      source
        .replaceAll("/usr/bin/n624-latex", '"$FIXTURE/apt"')
        .replaceAll("/usr/local/bin/node", '"$NODE"')
        .replace("/usr/local/lib/n624-latex", '"$FIXTURE"'),
      { mode: 0o755 },
    );
    const options = {
      encoding: "utf8",
      env: { FIXTURE: root, NODE: process.execPath },
    } as const;
    const result = spawnSync(launcher, ["mcp", "two words"], options);
    expect(result.status, result.stderr).toBe(7);
    expect(JSON.parse(result.stdout)).toEqual(["two words"]);
    expect(spawnSync(launcher, ["--version"], options).status).toBe(9);
  },
);
