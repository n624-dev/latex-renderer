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
import { join, win32 } from "node:path";
import { Writable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  completeLauncherUpdate,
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
