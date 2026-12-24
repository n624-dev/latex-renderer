import { createHash } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  readdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { Writable } from "node:stream";
import {
  doctorSetup,
  fetchDistribution,
  installDistribution,
  removeSetup,
  repairSetup,
  resolveSetupPaths,
  saveCredential,
  type ClientManifest,
  type CommandRunner,
} from "@latex-renderer/setup-core";
import yazl from "yazl";
import { afterEach, describe, expect, it } from "vitest";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((root) => rm(root, { recursive: true, force: true })),
  );
});

/** Output of `claude mcp get`, which has no Args line without arguments. */
function claudeRegistration(command: string, args: string[] = []): string {
  return [
    "latex-renderer:",
    "  Scope: User config (available in all your projects)",
    "  Status: ✔ Connected",
    "  Type: stdio",
    `  Command: ${command}`,
    ...(args.length === 0 ? [] : [`  Args: ${args.join(" ")}`]),
    "",
    "To remove this server, run: claude mcp remove latex-renderer -s user",
    "",
  ].join("\n");
}

describe("setup-core", () => {
  it.skipIf(process.platform === "win32").each(["linux", "darwin"] as const)(
    "canonicalizes relative Unix paths before installing on %s",
    async (platform) => {
      const root = await temporaryRoot();
      const relativeInstall = join(root, "install");
      const paths = testPaths(root);
      const distribution = await clientDistribution();
      const options = {
        ...distribution,
        ...paths,
        platform,
        installDirectory: relative(process.cwd(), relativeInstall),
        binDirectory: relative(process.cwd(), paths.binDirectory),
        skillTarget: "none" as const,
        mcpTarget: "none" as const,
        output: sink,
        warning: sink,
      };
      const result = await installDistribution({
        ...options,
      });
      expect(result.status.status).toBe("healthy");
      expect(await realpath(result.status.paths.cliLauncher)).toBe(
        await realpath(join(root, "install", "bin", "latex-render")),
      );
      const repeated = await installDistribution(options);
      expect(repeated.action).toBe("current");
      expect(repeated.status.status).toBe("healthy");
      await removeSetup({
        ...result.status.paths,
        keepCredential: true,
        keepSkills: true,
        output: sink,
        warning: sink,
      });
    },
  );

  it.skipIf(process.platform === "win32")("preserves a linked bin directory and reports a retained credential on uninstall", async () => {
    const root = await temporaryRoot();
    const paths = testPaths(root);
    const bin = join(root, "commands");
    await mkdir(bin);
    await symlink(bin, paths.binDirectory);
    const options = { ...paths, output: sink, warning: sink };
    const { status } = await installDistribution({
      ...await clientDistribution(),
      ...options,
      skillTarget: "none",
      mcpTarget: "none",
    });
    const key = `lrk_${"a".repeat(32)}_${"B".repeat(43)}`;
    await saveCredential(key, options);
    const file = status.paths.credentialPath;
    await chmod(file, 0o644);
    await writeFile(join(bin, "other"), "");
    const result = await removeSetup({ ...options, keepSkills: true });
    expect(result.removed).toBe(true);
    expect(result.preserved).toContain(`credential:${file}`);
    expect(await readFile(file, "utf8")).toBe(key);
    expect(await realpath(paths.binDirectory)).toBe(await realpath(bin));
    await expect(lstat(status.paths.cliLauncher)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("keeps a shared bin directory below a read-only parent on uninstall", async () => {
    const root = await temporaryRoot();
    const parent = join(root, "shared");
    const binDirectory = join(parent, "bin");
    await mkdir(binDirectory, { recursive: true });
    await writeFile(join(binDirectory, "other"), "");
    const options = { ...testPaths(root), binDirectory, output: sink, warning: sink };
    await installDistribution({
      ...await clientDistribution(),
      ...options,
      skillTarget: "none",
      mcpTarget: "none",
    });
    await chmod(parent, 0o555);
    try {
      const result = await removeSetup({ ...options, keepSkills: true });
      expect(result.removed).toBe(true);
      expect(await readdir(binDirectory)).toEqual(["other"]);
    } finally {
      await chmod(parent, 0o755);
    }
  });

  it.each([
    "suffix",
    "prefix",
    "argument",
    "cwd",
    "environment",
    "whitespace",
    "json",
    "claude-suffix",
    "claude-argument",
  ])("preserves edited MCP registrations (%s)", async (variant) => {
    const root = await temporaryRoot(),
      paths = testPaths(root);
    let registered = false,
      edited = false,
      removed = 0;
    const client = variant.startsWith("claude") ? "claude" : "codex";
    const runner: CommandRunner = (_command, args) => {
      if (args[0] === "--version")
        return { status: 0, stdout: "fixture", stderr: "" };
      if (args[1] === "get") {
        if (!registered) return { status: 1, stdout: "not found", stderr: "" };
        const expected = join(
          paths.installDirectory,
          "bin",
          "latex-renderer-mcp",
        );
        const command = !edited
          ? expected
          : variant === "prefix"
            ? `${expected}/other`
            : variant.includes("suffix")
              ? `${expected}-custom`
              : variant === "whitespace"
                ? `${expected} extra`
                : expected;
        const transport = {
          type: "stdio",
          command,
          args: edited && variant.endsWith("argument") ? ["--custom"] : [],
          ...(edited && variant === "cwd" ? { cwd: root } : {}),
          ...(edited && variant === "environment"
            ? { env: { CUSTOM: "1" } }
            : {}),
        };
        return {
          status: 0,
          stdout:
            edited && variant === "json"
              ? "invalid JSON"
              : client === "claude"
                ? claudeRegistration(command, transport.args)
                : JSON.stringify({ enabled: true, transport }),
          stderr: "",
        };
      }
      if (args[1] === "add") {
        registered = true;
        return { status: 0, stdout: "", stderr: "" };
      }
      if (args[1] === "remove") {
        removed++;
        return { status: 0, stdout: "", stderr: "" };
      }
      return { status: 1, stdout: "", stderr: "unexpected command" };
    };
    await installDistribution({
      ...(await clientDistribution()),
      ...paths,
      skillTarget: "none",
      mcpTarget: client,
      runner,
      output: sink,
      warning: sink,
    });
    edited = true;
    const result = await removeSetup({
      ...paths,
      runner,
      keepCredential: true,
      keepSkills: true,
      output: sink,
      warning: sink,
    });
    expect(removed).toBe(0);
    expect(result.preserved).toContain(
      `mcp:${client}:${variant === "json" ? "error" : "modified"}`,
    );
  });
  it.each([
    {
      install: undefined,
      bin: undefined,
      expectedInstall: "C:\\Users\\tester\\AppData\\Local\\LaTeXRenderer",
      expectedBin: "C:\\Users\\tester\\AppData\\Local\\LaTeXRenderer\\bin",
    },
    {
      install: "D:\\Tools\\Renderer",
      bin: undefined,
      expectedInstall: "D:\\Tools\\Renderer",
      expectedBin: "D:\\Tools\\Renderer\\bin",
    },
    {
      install: undefined,
      bin: "D:\\Commands",
      expectedInstall: "C:\\Users\\tester\\AppData\\Local\\LaTeXRenderer",
      expectedBin: "D:\\Commands",
    },
    {
      install: "D:\\Tools\\Renderer",
      bin: "D:\\Commands",
      expectedInstall: "D:\\Tools\\Renderer",
      expectedBin: "D:\\Commands",
    },
  ])(
    "keeps Windows launchers and PATH together: $expectedBin",
    ({ install, bin, expectedInstall, expectedBin }) => {
      const paths = resolveSetupPaths({
        platform: "win32",
        home: "C:\\Users\\tester",
        env: {},
        ...(install === undefined ? {} : { installDirectory: install }),
        ...(bin === undefined ? {} : { binDirectory: bin }),
      });
      expect(paths.installDirectory).toBe(expectedInstall);
      expect(paths.binDirectory).toBe(expectedBin);
      expect(paths.cliLauncher).toBe(`${expectedBin}\\latex-render.cmd`);
      expect(paths.mcpLauncher).toBe(`${expectedBin}\\latex-renderer-mcp.cmd`);
    },
  );
  it("rejects oversized manifest and archive responses before buffering them", async () => {
    const distribution = await clientDistribution();
    let archiveRequested = false;
    await expect(
      fetchDistribution({
        baseUri: "https://downloads.example.test/client/",
        fetchImpl: (input) => {
          if (requestUrl(input).includes("manifest.json"))
            return Promise.resolve(
              new Response(JSON.stringify(distribution.manifest), {
                headers: { "content-length": String(65 * 1024) },
              }),
            );
          archiveRequested = true;
          return Promise.resolve(
            new Response(new Uint8Array([0]), {
              headers: { "content-length": String(26 * 1024 * 1024) },
            }),
          );
        },
      }),
    ).rejects.toThrow("Manifest response exceeds");
    expect(archiveRequested).toBe(false);

    await expect(
      fetchDistribution({
        baseUri: "https://downloads.example.test/client/",
        fetchImpl: (input) => {
          if (requestUrl(input).includes("manifest.json"))
            return Promise.resolve(
              new Response(JSON.stringify(distribution.manifest)),
            );
          archiveRequested = true;
          return Promise.resolve(
            new Response(new Uint8Array([0]), {
              headers: { "content-length": String(26 * 1024 * 1024) },
            }),
          );
        },
      }),
    ).rejects.toThrow("Archive response exceeds");
    expect(archiveRequested).toBe(true);
  });

  it("stops reading an archive stream as soon as the hard size cap is crossed", async () => {
    const distribution = await clientDistribution();
    let chunksSent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (chunksSent >= 26) {
          controller.close();
          return;
        }
        chunksSent += 1;
        controller.enqueue(new Uint8Array(1024 * 1024));
      },
    });
    await expect(
      fetchDistribution({
        baseUri: "https://downloads.example.test/client/",
        fetchImpl: (input) =>
          Promise.resolve(
            requestUrl(input).includes("manifest.json")
              ? new Response(JSON.stringify(distribution.manifest))
              : new Response(body),
          ),
      }),
    ).rejects.toThrow("Archive response exceeds");
    expect(chunksSent).toBe(26);
  });

  it("rejects a truncated identity response but permits decoded content encoding", async () => {
    const distribution = await clientDistribution();
    await expect(
      fetchDistribution({
        baseUri: "https://downloads.example.test/client/",
        fetchImpl: (input) =>
          Promise.resolve(
            requestUrl(input).includes("manifest.json")
              ? new Response(JSON.stringify(distribution.manifest), {
                  headers: { "content-length": "999" },
                })
              : new Response(Uint8Array.from(distribution.archive)),
          ),
      }),
    ).rejects.toThrow("Manifest response length does not match Content-Length");

    await expect(
      fetchDistribution({
        baseUri: "https://downloads.example.test/client/",
        fetchImpl: (input) =>
          Promise.resolve(
            requestUrl(input).includes("manifest.json")
              ? new Response(JSON.stringify(distribution.manifest), {
                  headers: {
                    "content-encoding": "gzip",
                    "content-length": "12",
                  },
                })
              : new Response(Uint8Array.from(distribution.archive)),
          ),
      }),
    ).resolves.toMatchObject({ manifest: distribution.manifest });
  });

  it("installs once, persists managed state, and treats the same archive as current", async () => {
    const root = await temporaryRoot();
    const paths = testPaths(root);
    const distribution = await clientDistribution();

    const first = await installDistribution({
      ...distribution,
      ...paths,
      skillTarget: "none",
      mcpTarget: "none",
      output: sink,
      warning: sink,
    });
    const second = await installDistribution({
      ...distribution,
      ...paths,
      skillTarget: "none",
      mcpTarget: "none",
      output: sink,
      warning: sink,
    });

    expect(first.action).toBe("installed");
    expect(second.action).toBe("current");
    expect(second.backup).toBeUndefined();
    const state = JSON.parse(
      await readFile(
        join(paths.installDirectory, ".install-state.json"),
        "utf8",
      ),
    ) as Record<string, unknown>;
    expect(state).toMatchObject({
      format: 2,
      product: "latex-renderer-client",
      archiveSha256: distribution.manifest.sha256,
      skillTarget: "none",
      mcpTarget: "none",
    });
    expect(
      (await lstat(join(paths.binDirectory, "latex-render"))).isSymbolicLink(),
    ).toBe(true);
  });

  it("accepts an exact RC client manifest and rejects a mismatched archive name", async () => {
    const root = await temporaryRoot();
    const distribution = await clientDistribution();
    const candidate = {
      ...distribution,
      manifest: {
        ...distribution.manifest,
        version: "7.8.9-rc.1",
        archive: "latex-renderer-client-7.8.9-rc.1.zip",
      },
    };
    await expect(
      installDistribution({
        ...candidate,
        ...testPaths(root),
        skillTarget: "none",
        mcpTarget: "none",
        output: sink,
        warning: sink,
      }),
    ).resolves.toMatchObject({ version: "7.8.9-rc.1" });

    await expect(
      installDistribution({
        ...distribution,
        manifest: {
          ...distribution.manifest,
          version: "7.8.9-rc.1",
          archive: "latex-renderer-client-7.8.9.zip",
        },
        ...testPaths(await temporaryRoot()),
        skillTarget: "none",
        mcpTarget: "none",
        output: sink,
        warning: sink,
      }),
    ).rejects.toThrow("Client manifest is invalid");
  });

  it("refuses to replace a directory without valid managed ownership", async () => {
    const root = await temporaryRoot();
    const paths = testPaths(root);
    await mkdir(paths.installDirectory, { recursive: true });
    await writeFile(
      join(paths.installDirectory, "unrelated.txt"),
      "owned by user",
    );

    await expect(
      installDistribution({
        ...(await clientDistribution()),
        ...paths,
        skillTarget: "none",
        mcpTarget: "none",
        output: sink,
        warning: sink,
      }),
    ).rejects.toMatchObject({ code: "UNMANAGED_INSTALLATION" });
    await expect(
      readFile(join(paths.installDirectory, "unrelated.txt"), "utf8"),
    ).resolves.toBe("owned by user");
  });

  it("refuses lifecycle mutations when managed state is writable by others", async () => {
    const root = await temporaryRoot();
    const paths = testPaths(root);
    await installDistribution({
      ...(await clientDistribution()),
      ...paths,
      skillTarget: "none",
      mcpTarget: "none",
      output: sink,
      warning: sink,
    });
    await chmod(join(paths.installDirectory, ".install-state.json"), 0o666);

    await expect(
      removeSetup({
        ...paths,
        keepCredential: true,
        keepSkills: true,
        output: sink,
        warning: sink,
      }),
    ).rejects.toMatchObject({ code: "MANAGED_STATE_REQUIRED" });
    expect((await lstat(paths.installDirectory)).isDirectory()).toBe(true);
  });

  it("preserves conflicting launchers and MCP registrations", async () => {
    const root = await temporaryRoot();
    const paths = testPaths(root);
    await installDistribution({
      ...(await clientDistribution()),
      ...paths,
      skillTarget: "none",
      mcpTarget: "none",
      output: sink,
      warning: sink,
    });
    await rm(join(paths.binDirectory, "latex-render"), { force: true });
    await writeFile(join(paths.binDirectory, "latex-render"), "user launcher");
    const runner: CommandRunner = (_command, args) => {
      if (args[0] === "--version")
        return { status: 0, stdout: "1.0.0", stderr: "" };
      if (args[0] === "mcp" && args[1] === "get")
        return {
          status: 0,
          stdout: JSON.stringify({
            transport: { type: "stdio", command: "another-server", args: [] },
          }),
          stderr: "",
        };
      return { status: 1, stdout: "", stderr: "unexpected mutation" };
    };

    const result = await repairSetup({
      ...paths,
      mcpTarget: "codex",
      runner,
      output: sink,
      warning: sink,
    });

    expect(result.preserved).toContain("launcher:latex-render");
    expect(result.preserved).toContain("mcp:codex:conflict");
    await expect(
      readFile(join(paths.binDirectory, "latex-render"), "utf8"),
    ).resolves.toBe("user launcher");
  });

  it.each(["codex", "claude"] as const)(
    "registers and later removes only a %s entry created by setup",
    async (client) => {
      const root = await temporaryRoot();
      const paths = testPaths(root);
      let registered = false;
      const runner: CommandRunner = (_command, args) => {
        if (args[0] === "--version")
          return { status: 0, stdout: "1.0.0", stderr: "" };
        if (args[0] === "mcp" && args[1] === "get")
          return registered
            ? {
                status: 0,
                stdout:
                  client === "codex"
                    ? JSON.stringify({
                        enabled: true,
                        transport: {
                          type: "stdio",
                          command: join(
                            paths.installDirectory,
                            "bin",
                            "latex-renderer-mcp",
                          ),
                          args: [],
                        },
                      })
                    : claudeRegistration(
                        join(paths.installDirectory, "bin", "latex-renderer-mcp"),
                      ),
                stderr: "",
              }
            : { status: 1, stdout: "", stderr: "not found" };
        if (args[0] === "mcp" && args[1] === "add") {
          registered = true;
          return { status: 0, stdout: "added", stderr: "" };
        }
        if (args[0] === "mcp" && args[1] === "remove") {
          registered = false;
          return { status: 0, stdout: "removed", stderr: "" };
        }
        return { status: 1, stdout: "", stderr: "unexpected" };
      };

      const installed = await installDistribution({
        ...(await clientDistribution()),
        ...paths,
        skillTarget: "none",
        mcpTarget: client,
        runner,
        output: sink,
        warning: sink,
      });
      expect(installed.status.status).toBe("healthy");
      expect(installed.status.state?.managedMcpClients).toEqual([client]);
      expect(registered).toBe(true);

      await removeSetup({
        ...paths,
        runner,
        keepCredential: true,
        keepSkills: true,
        output: sink,
        warning: sink,
      });
      expect(registered).toBe(false);
    },
  );

  it("removes only managed launchers and preserves modified ones", async () => {
    const root = await temporaryRoot();
    const paths = testPaths(root);
    await installDistribution({
      ...(await clientDistribution()),
      ...paths,
      skillTarget: "none",
      mcpTarget: "none",
      output: sink,
      warning: sink,
    });
    await rm(join(paths.binDirectory, "latex-renderer-mcp"), { force: true });
    await writeFile(join(paths.binDirectory, "latex-renderer-mcp"), "custom");

    const result = await removeSetup({
      ...paths,
      keepCredential: true,
      keepSkills: true,
      output: sink,
      warning: sink,
    });

    expect(result.removed).toBe(true);
    expect(result.preserved).toContain("launcher:latex-renderer-mcp");
    await expect(lstat(paths.installDirectory)).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(
      readFile(join(paths.binDirectory, "latex-renderer-mcp"), "utf8"),
    ).resolves.toBe("custom");
  });

  it("stores a mode-0600 credential and never includes it in doctor JSON", async () => {
    const root = await temporaryRoot();
    const paths = testPaths(root);
    await installDistribution({
      ...(await clientDistribution()),
      ...paths,
      skillTarget: "none",
      mcpTarget: "none",
      output: sink,
      warning: sink,
    });
    const secret = `lrk_${"a".repeat(32)}_${"B".repeat(43)}`;
    await saveCredential(secret, {
      platform: "linux",
      home: root,
      env: { XDG_CONFIG_HOME: join(root, "config") },
    });
    const credential = resolveSetupPaths({
      platform: "linux",
      home: root,
      env: { XDG_CONFIG_HOME: join(root, "config") },
    }).credentialPath;
    expect((await lstat(credential)).mode & 0o777).toBe(0o600);

    const report = await doctorSetup({
      ...paths,
      env: {
        XDG_CONFIG_HOME: join(root, "config"),
        PATH: paths.binDirectory,
      },
    });
    expect(report.status).toBe("healthy");
    expect(JSON.stringify(report)).not.toContain(secret);
    expect(
      report.checks.find((check) => check.id === "credential")?.status,
    ).toBe("pass");
  });
});

const sink = new Writable({
  write(_chunk, _encoding, callback) {
    callback();
  },
});

function requestUrl(input: string | URL | Request): string {
  return input instanceof Request ? input.url : input.toString();
}

function testPaths(root: string): {
  platform: "linux";
  home: string;
  env: NodeJS.ProcessEnv;
  installDirectory: string;
  binDirectory: string;
} {
  return {
    platform: "linux",
    home: root,
    env: { XDG_CONFIG_HOME: join(root, "config") },
    installDirectory: join(root, "install"),
    binDirectory: join(root, "bin"),
  };
}

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "latex-setup-core-test-"));
  temporaryRoots.push(root);
  return root;
}

async function clientDistribution(): Promise<{
  manifest: ClientManifest;
  archive: Buffer;
}> {
  const archive = await zip([
    ["latex-renderer-client/app/latex-render.cjs", "cli"],
    ["latex-renderer-client/app/latex-renderer-mcp.cjs", "mcp"],
    ["latex-renderer-client/bin/latex-render", "#!/bin/sh\n"],
    ["latex-renderer-client/bin/latex-renderer-mcp", "#!/bin/sh\n"],
    [
      "latex-renderer-client/skill/scripts/install-skill.mjs",
      "export async function installSkillTargets(){return []} export async function removeSkillTargets(){return []}",
    ],
  ]);
  return {
    archive,
    manifest: {
      version: "0.2.0",
      archive: "latex-renderer-client-0.2.0.zip",
      sha256: createHash("sha256").update(archive).digest("hex"),
      size: archive.byteLength,
    },
  };
}

function zip(
  entries: ReadonlyArray<readonly [string, string]>,
): Promise<Buffer> {
  const archive = new yazl.ZipFile();
  for (const [name, value] of entries)
    archive.addBuffer(Buffer.from(value), name, {
      mtime: new Date("1980-01-01T00:00:00Z"),
      mode: 0o644,
    });
  archive.end();
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    archive.outputStream.on("data", (chunk: Buffer) => chunks.push(chunk));
    archive.outputStream.on("error", reject);
    archive.outputStream.on("end", () => resolve(Buffer.concat(chunks)));
  });
}
