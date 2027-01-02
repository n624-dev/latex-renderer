import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, win32 } from "node:path";
import { Writable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  completeLauncherUpdate,
  defaultCommandRunner,
  doctorSetup,
  inspectSetup,
  installDistribution,
  repairSetup,
  removeSetup,
  type CommandRunner,
} from "@latex-renderer/setup-core";
import yazl from "yazl";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, link: vi.fn(actual.link) };
});

const roots: string[] = [];
const sink = new Writable({
  write(_chunk, _encoding, callback) {
    callback();
  },
});
afterEach(async () => {
  vi.mocked(link).mockReset();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "windows-setup-layout-"));
  roots.push(root);
  const commands: string[] = [];
  const runner: CommandRunner = (command, args) => {
    commands.push(`${command} ${args.join(" ")}`);
    return {
      status: command === "powershell.exe" ? 10 : 1,
      stdout: "",
      stderr: "",
    };
  };
  const archive = new yazl.ZipFile();
  for (const name of [
    "app/latex-render.cjs",
    "app/latex-renderer-mcp.cjs",
    "bin/latex-render.cmd",
    "bin/n624-latex.cmd",
    "bin/latex-renderer-mcp.cmd",
    "skill/scripts/install-skill.mjs",
  ])
    archive.addBuffer(Buffer.from("fixture"), `latex-renderer-client/${name}`);
  archive.end();
  const chunks: Buffer[] = [];
  for await (const chunk of archive.outputStream) chunks.push(chunk as Buffer);
  const bytes = Buffer.concat(chunks);
  return {
    root,
    commands,
    options: {
      platform: "win32" as const,
      home: root,
      env: { LOCALAPPDATA: join(root, "local"), APPDATA: join(root, "config") },
      installDirectory: join(root, "custom install"),
      output: sink,
      warning: sink,
      runner,
    },
    distribution: {
      archive: bytes,
      manifest: {
        version: "1.7.8",
        archive: "latex-renderer-client-1.7.8.zip",
        sha256: createHash("sha256").update(bytes).digest("hex"),
        size: bytes.length,
      },
    },
  };
}

// Use native filesystem separators for the Windows setup fixtures on Unix.
async function externalSetup() {
  if (process.platform !== "win32")
    vi.spyOn(win32, "join").mockImplementation(join);
  const f = await fixture();
  return {
    ...f.options,
    ...f.distribution,
    binDirectory: join(f.root, "custom commands"),
    skillTarget: "none" as const,
    mcpTarget: "none" as const,
  };
}

it("leaves external commands unchanged until the Windows installer finishes skill setup", async () => {
  const options = await externalSetup();
  const { status } = await installDistribution(options);
  const { installDirectory, binDirectory, statePath } = status.paths;
  const pending = join(installDirectory, "app", "launchers.pending");
  const alias = "latex-render-admin.cmd";
  const state = { ...status.state };
  delete state.windowsLauncherLayout;
  await writeFile(statePath, JSON.stringify(state));
  await writeFile(pending, "");
  await writeFile(join(installDirectory, "bin", alias), "payload");
  vi.stubEnv("LATEX_RENDER_INSTALL_DIRECTORY", installDirectory);
  vi.stubEnv("LATEX_RENDER_BIN_DIRECTORY", binDirectory);
  const platform = process.platform;
  Object.defineProperty(process, "platform", { value: "win32" });
  try {
    await completeLauncherUpdate(join(installDirectory, "app"));
    await expect(readFile(join(binDirectory, alias))).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(await readFile(pending, "utf8")).toBe("");
    await writeFile(statePath, JSON.stringify(status.state));
    await writeFile(join(binDirectory, "latex-render.cmd"), "custom");
    const warning = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    await completeLauncherUpdate(join(installDirectory, "app"));
    expect(warning).toHaveBeenCalledWith(
      expect.stringContaining("latex-render.cmd"),
    );
    await expect(readFile(pending)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(join(binDirectory, alias), "utf8")).toContain(
      "managed external launcher v2",
    );
  } finally {
    Object.defineProperty(process, "platform", { value: platform });
  }
});

it("installs a self-contained external command for a 1.7.8 payload without win.cjs", async () => {
  const options = await externalSetup();
  await installDistribution(options);
  const wrapper = await readFile(
    join(options.binDirectory, "n624-latex.cmd"),
    "utf8",
  );
  expect(wrapper).toContain("require(c.entry)");
  expect(wrapper).not.toContain("win.cjs");
});

it.each(["EPERM", "ENOTSUP", "EISDIR", "ENOSYS", "EINVAL"])(
  "creates external launchers exclusively when link returns %s",
  async (code) => {
    const options = await externalSetup();
    const { status } = await installDistribution(options);
    const conflict = status.paths.cliLauncher;
    await rm(conflict);
    await rm(status.paths.mcpLauncher);
    const error = Object.assign(new Error(code), { code });
    vi.mocked(link)
      .mockImplementationOnce(async () => {
        await writeFile(conflict, "custom");
        throw error;
      })
      .mockRejectedValue(error);
    const result = await repairSetup(options);
    expect(result.preserved).toContain("launcher:latex-render");
    expect(await readFile(conflict, "utf8")).toBe("custom");
    expect((await readdir(options.binDirectory)).sort()).toEqual([
      "latex-render.cmd",
      "latex-renderer-mcp.cmd",
      "n624-latex.cmd",
    ]);
    expect(await readFile(result.status.paths.mcpLauncher, "utf8")).toContain(
      "managed external launcher v2",
    );
  },
);

it("uses recorded Windows paths for equivalent setup options", async () => {
  const recorded = await externalSetup();
  const runner: CommandRunner = (command, args) => {
    const result = recorded.runner(command, args);
    const entry = recorded.binDirectory.replaceAll("'", "''");
    return command === "powershell.exe" &&
      args.at(-1)?.includes(`-ieq '${entry}'`)
      ? { ...result, status: 0 }
      : result;
  };
  const { status } = await installDistribution({ ...recorded, runner });
  expect(status.state?.windowsUserPathAdded).toBe(false);
  const options = {
    ...recorded,
    runner,
    installDirectory: recorded.installDirectory.replaceAll("\\", "/") + "/",
    binDirectory: recorded.binDirectory.replaceAll("\\", "/") + "/",
  };
  expect((await inspectSetup(options)).status).toBe("healthy");
  expect((await doctorSetup(options)).status).toBe("healthy");
  const repair = await repairSetup(options);
  expect(repair.repaired).not.toContain("path.windows_user");
  expect(repair.status.state?.windowsUserPathAdded).toBe(false);
  expect(repair.preserved).toEqual([]);
  expect(repair.status.state?.binDirectory).toBe(recorded.binDirectory);
  const removed = await removeSetup({
    ...options,
    keepCredential: true,
    keepSkills: true,
  });
  expect(removed.preserved).toEqual([]);
  for (const path of [status.paths.cliLauncher, status.paths.mcpLauncher])
    await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
});

it("requires the dispatcher when the payload command uses it", async () => {
  const options = await externalSetup();
  await installDistribution(options);
  await writeFile(
    join(options.installDirectory, "bin", "latex-render.cmd"),
    await readFile("client/windows/latex-render.cmd"),
  );
  expect((await doctorSetup(options)).status).toBe("degraded");
  await expect(repairSetup(options)).rejects.toMatchObject({
    code: "INSTALLATION_INCOMPLETE",
  });
});

it("recognises the printed Claude command with spaces and preserves ambiguous arguments", async () => {
  const options = await externalSetup();
  let argsText = "";
  const changes: string[] = [];
  const runner: CommandRunner = (client, args) => {
    if (client !== "claude") return options.runner(client, args);
    if (args[1] === "get")
      return argsText
        ? {
            status: 0,
            stdout: `Type: stdio\nCommand: cmd\nArgs: ${argsText}\n`,
            stderr: "",
          }
        : { status: 1, stdout: "not found", stderr: "" };
    if (args[0] === "mcp") changes.push(args.join(" "));
    return { status: 0, stdout: "", stderr: "" };
  };
  const setup = { ...options, runner, mcpTarget: "claude" as const };
  const { status } = await installDistribution(setup);
  expect(status.state?.managedMcpClients).toEqual(["claude"]);
  changes.length = 0;
  argsText = `/c ${join(options.installDirectory, "bin", "n624-latex.cmd")} mcp`;
  expect((await doctorSetup(setup)).status).toBe("healthy");
  expect((await inspectSetup(setup)).status).toBe("healthy");
  argsText = `/c ${status.paths.mcpLauncher}`;
  expect((await inspectSetup(setup)).status).toBe("healthy");
  const removed = await removeSetup({
    ...setup,
    keepCredential: true,
    keepSkills: true,
  });
  expect(removed.preserved).toContain("mcp:claude:modified");
  expect(changes).toEqual([]);
});

describe.runIf(process.platform === "win32")(
  "Windows setup filesystem integration (no registry mutations)",
  () => {
    it("uses the requested bin for actual launchers, PATH, state, repair and removal", async () => {
      const f = await fixture(),
        options = {
          ...f.options,
          installDirectory: f.options.installDirectory.replaceAll("\\", "/"),
          binDirectory: join(f.root, "custom commands"),
        };
      const installed = await installDistribution({
        ...options,
        ...f.distribution,
        skillTarget: "none",
        mcpTarget: "none",
      });
      expect(installed.status.paths.cliLauncher).toBe(
        join(options.binDirectory, "latex-render.cmd"),
      );
      expect(installed.status.state?.binDirectory).toBe(options.binDirectory);
      expect(
        await readFile(installed.status.paths.cliLauncher, "utf8"),
      ).toContain("managed external launcher v2");
      expect(
        f.commands.some((command) => command.includes(options.binDirectory)),
      ).toBe(true);
      const native = {
        ...options,
        installDirectory: f.options.installDirectory,
      };
      expect((await inspectSetup(native)).status).toBe("healthy");
      expect((await repairSetup(native)).preserved).toEqual([]);
      await removeSetup({ ...native, keepCredential: true, keepSkills: true });
      for (const name of ["latex-render.cmd", "n624-latex.cmd"])
        await expect(
          readFile(join(options.binDirectory, name)),
        ).rejects.toMatchObject({ code: "ENOENT" });
    });
    it("repairs pre-fix state without deleting a previous PATH entry", async () => {
      const f = await fixture();
      const installed = await installDistribution({
        ...f.options,
        ...f.distribution,
        skillTarget: "none",
        mcpTarget: "none",
      });
      const path = installed.status.paths.statePath;
      const legacy = JSON.parse(await readFile(path, "utf8")) as Record<
        string,
        unknown
      >;
      delete legacy.windowsLauncherLayout;
      legacy.binDirectory = join(f.root, "old-default/bin");
      legacy.windowsUserPathAdded = true;
      await writeFile(path, JSON.stringify(legacy));
      f.commands.length = 0;
      const result = await repairSetup(f.options);
      expect(result.status.state?.binDirectory).toBe(
        join(f.options.installDirectory, "bin"),
      );
      expect(result.status.state?.windowsLauncherLayout).toBe(1);
      expect(
        f.commands.some((command) =>
          command.includes(String(legacy.binDirectory)),
        ),
      ).toBe(false);
    });
    it("preserves a conflicting custom launcher and reports degraded status", async () => {
      const f = await fixture(),
        binDirectory = join(f.root, "commands");
      await mkdir(binDirectory);
      await writeFile(join(binDirectory, "latex-render.cmd"), "user command");
      const result = await installDistribution({
        ...f.options,
        binDirectory,
        ...f.distribution,
        skillTarget: "none",
        mcpTarget: "none",
      });
      expect(
        result.status.checks.find((check) => check.id === "launcher.cli")
          ?.status,
      ).toBe("fail");
      expect(
        await readFile(join(binDirectory, "latex-render.cmd"), "utf8"),
      ).toBe("user command");
    });
  },
);

describe.runIf(process.platform === "win32")("Windows AI tool commands", () => {
  // The same lines as a command file that npm writes for a global package.
  const npmCommand = [
    "@ECHO off",
    "GOTO start",
    ":find_dp0",
    "SET dp0=%~dp0",
    "EXIT /b",
    ":start",
    "SETLOCAL",
    "CALL :find_dp0",
    'IF EXIST "%dp0%\\node.exe" (',
    '  SET "_prog=%dp0%\\node.exe"',
    ") ELSE (",
    '  SET "_prog=node"',
    "  SET PATHEXT=%PATHEXT:;.JS;=;%",
    ")",
    'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\record.cjs" %*',
    "",
  ].join("\r\n");

  it("registers with tools that npm installed as command files", async () => {
    const f = await fixture();
    // npm's own file cannot handle "&" or "^" in its folder.
    const tools = join(f.root, "tools (x) %USERNAME% ! '");
    const symbols = "a & b (c) ^ %USERNAME% ! ' =,";
    const current = join(f.root, "current");
    const log = join(f.root, "log.jsonl");
    await mkdir(tools);
    await mkdir(current);
    for (const client of ["codex", "claude"]) {
      await writeFile(join(tools, `${client}.cmd`), npmCommand);
      // npm also writes a shell script without an extension.
      await writeFile(join(tools, client), "#!/bin/sh\n");
    }
    await writeFile(
      join(tools, "record.cjs"),
      `const args = process.argv.slice(2);
require("node:fs").appendFileSync(process.env.LR_TEST_LOG, JSON.stringify(args) + "\\n");
if (args[1] === "get") { console.error("not found"); process.exitCode = 1; }
`,
    );
    for (const name of ["codex", "claude", "node", "cmd"])
      await writeFile(
        join(current, `${name}.cmd`),
        '@echo "wrong program">>"%LR_TEST_LOG%"\r\n',
      );
    vi.stubEnv("LR_TEST_LOG", log);
    vi.stubEnv(
      "PATH",
      `${tools};${dirname(process.execPath)};${process.env.PATH ?? ""}`,
    );
    const original = process.cwd();
    process.chdir(current);
    try {
      const installed = await installDistribution({
        ...f.options,
        ...f.distribution,
        installDirectory: join(f.root, `install ${symbols}`),
        binDirectory: join(f.root, `commands ${symbols}`),
        runner: (command, args, env) =>
          command === "powershell.exe"
            ? { status: 0, stdout: "", stderr: "" }
            : defaultCommandRunner(command, args, env),
        skillTarget: "none",
        mcpTarget: "both",
      });
      const launcher = installed.status.paths.mcpLauncher;
      expect(installed.status.state?.managedMcpClients).toEqual([
        "codex",
        "claude",
      ]);
      const calls = (await readFile(log, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as unknown);
      expect(calls.slice(0, 6)).toEqual([
        ["--version"],
        ["mcp", "get", "latex-renderer", "--json"],
        ["mcp", "add", "latex-renderer", "--", "cmd", "/c", launcher],
        ["--version"],
        ["mcp", "get", "latex-renderer"],
        [
          "mcp",
          "add",
          "--scope",
          "user",
          "latex-renderer",
          "--",
          "cmd",
          "/c",
          launcher,
        ],
      ]);
    } finally {
      process.chdir(original);
    }
  }, 60_000);

  it("does not run a tool that exists only in the current folder", async () => {
    const { root } = await fixture();
    const marker = join(root, "ran");
    await writeFile(join(root, "codex.cmd"), '@echo ran>"%LR_TEST_LOG%"\r\n');
    vi.stubEnv("LR_TEST_LOG", marker);
    vi.stubEnv("PATH", `;.;${dirname(process.execPath)}`);
    const original = process.cwd();
    process.chdir(root);
    try {
      expect(defaultCommandRunner("codex", ["--version"]).status).not.toBe(0);
      await expect(readFile(marker)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      process.chdir(original);
    }
  });

  it("passes only complete arguments to command files", async () => {
    const root = join((await fixture()).root, "a & b (c) ^ %USERNAME% !");
    const log = join(root, "log");
    await mkdir(root);
    await writeFile(join(root, "codex.cmd"), '@node "%~dp0record.cjs" %*\r\n');
    await writeFile(
      join(root, "record.cjs"),
      "process.stdout.write(JSON.stringify(process.argv.slice(2)));process.exitCode=7;",
    );
    vi.stubEnv("PATH", `${root};${dirname(process.execPath)}`);
    const args = ["", "two words", "C:\\end\\", "%PATH%", "a|b>c", "日本語"];
    const result = defaultCommandRunner("codex", args);
    expect(result.status).toBe(7);
    expect(JSON.parse(result.stdout)).toEqual(args);
    for (const value of [`x" & echo bad>"${log}`, "x\r\necho bad"])
      expect(defaultCommandRunner("codex", [value])).toMatchObject({
        status: null,
        stdout: "",
      });
    await expect(readFile(log)).rejects.toMatchObject({ code: "ENOENT" });
  });
});

// Changes the real user PATH and restores it, so only disposable CI machines.
describe.runIf(process.platform === "win32" && process.env.CI)(
  "Windows user PATH",
  () => {
    function powershell(script: string, env: NodeJS.ProcessEnv = {}) {
      const result = spawnSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `$ErrorActionPreference='Stop';$k=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment',$true);${script}`,
        ],
        { encoding: "utf8", timeout: 30_000, env: { ...process.env, ...env } },
      );
      expect(result.status, result.stderr).toBe(0);
      return result.stdout;
    }
    const read = () =>
      JSON.parse(
        powershell(
          "if($k.GetValueNames() -contains 'Path'){@{kind=[string]$k.GetValueKind('Path');value=$k.GetValue('Path','','DoNotExpandEnvironmentNames')}|ConvertTo-Json -Compress}else{'null'}",
        ),
      ) as { kind: string; value: string } | null;
    const write = (path: ReturnType<typeof read>) =>
      path
        ? powershell(
            "$k.SetValue('Path',$env:LR_TEST_VALUE,$env:LR_TEST_KIND)",
            { LR_TEST_VALUE: path.value, LR_TEST_KIND: path.kind },
          )
        : powershell("$k.DeleteValue('Path',$false)");

    // Counts the messages that tell other programs about a changed variable.
    async function listen() {
      const script = `Add-Type -ReferencedAssemblies System.Windows.Forms -TypeDefinition 'using System;using System.Runtime.InteropServices;using System.Windows.Forms;public class Listener:Form{protected override void WndProc(ref Message m){if(m.Msg==0x1A&&Marshal.PtrToStringAuto(m.LParam)=="Environment")Console.WriteLine("changed");base.WndProc(ref m);}}'
$f=New-Object Listener;[void]$f.Handle;[Console]::WriteLine('ready')
while($true){[Windows.Forms.Application]::DoEvents();Start-Sleep -Milliseconds 20}`;
      const child = spawn(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-EncodedCommand",
          Buffer.from(script, "utf16le").toString("base64"),
        ],
        { stdio: ["ignore", "pipe", "ignore"] },
      );
      let output = "";
      child.stdout.on("data", (chunk: Buffer) => (output += String(chunk)));
      const count = () => output.split("changed").length - 1;
      await vi.waitFor(() => expect(output).toContain("ready"), 30_000);
      return {
        count,
        more: (than: number) =>
          vi.waitFor(() => expect(count()).toBeGreaterThan(than), 5_000),
        stop: () => child.kill(),
      };
    }

    it.each(["ExpandString", "String"])(
      "changes only its own entry in a %s value and tells other programs",
      async (kind) => {
        const f = await fixture();
        const binDirectory = join(f.root, "it's commands");
        const options = {
          ...f.options,
          binDirectory,
          runner: defaultCommandRunner,
        };
        const value = "%LR_TEST_HOME%\\tools;;C:\\plain folder\\";
        vi.stubEnv("LR_TEST_HOME", f.root);
        const original = read();
        const listener = await listen();
        try {
          write({ kind, value });
          const installed = await installDistribution({
            ...options,
            ...f.distribution,
            skillTarget: "none",
            mcpTarget: "none",
          });
          expect(read()).toEqual({ kind, value: `${value};${binDirectory}` });
          expect(installed.status.state?.windowsUserPathAdded).toBe(true);
          await listener.more(0);
          const count = listener.count();
          await removeSetup({
            ...options,
            keepCredential: true,
            keepSkills: true,
          });
          expect(read()).toEqual({ kind, value });
          await listener.more(count);
        } finally {
          listener.stop();
          write(original);
        }
      },
      120_000,
    );

    it("recognises its folder through a variable and adds it to an unset PATH", async () => {
      const f = await fixture();
      const options = {
        ...f.options,
        ...f.distribution,
        binDirectory: join(f.root, "commands"),
        runner: defaultCommandRunner,
        skillTarget: "none" as const,
        mcpTarget: "none" as const,
      };
      const existing = {
        kind: "ExpandString",
        value: "%LR_TEST_HOME%\\commands;C:\\other",
      };
      vi.stubEnv("LR_TEST_HOME", f.root);
      const original = read();
      try {
        write(existing);
        const { status } = await installDistribution(options);
        expect(status.state?.windowsUserPathAdded).toBe(false);
        expect(read()).toEqual(existing);
        write(null);
        expect((await repairSetup(options)).repaired).toContain(
          "path.windows_user",
        );
        expect(read()?.value).toBe(options.binDirectory);
      } finally {
        write(original);
      }
    }, 120_000);
  },
);
