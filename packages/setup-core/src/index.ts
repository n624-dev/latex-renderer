import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  chmod,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readlink,
  readdir,
  realpath,
  rename,
  rm,
  rmdir,
  symlink,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, posix, relative, resolve, win32 } from "node:path";
import process from "node:process";
import { pathToFileURL, URL } from "node:url";
import { crc32, inflateRawSync } from "node:zlib";
import { AppError } from "@latex-renderer/shared";
import {
  hasExternalWindowsBin,
  manageWindowsLaunchers,
  windowsLauncherContents,
} from "./windows-launchers.js";
import { windowsCommand } from "./windows-command.js";
import { runWindowsCredential } from "./windows-credential.js";
import {
  deleteCredentialFile,
  readCredentialFile,
  writeCredentialFile,
} from "./credential-storage.js";
import {
  environmentApiKey,
  rendererConnectionProfiles,
} from "./connection-profiles.js";

export { clientSetupFailureDiagnostic } from "./failure-diagnostic.js";

export const DEFAULT_DISTRIBUTION_URI =
  "https://latex-render.n624.jp/downloads/client/";
const PAYLOAD_NAME = "latex-renderer-client";
const STATE_FILE = ".install-state.json";
const MAXIMUM_ARCHIVE_BYTES = 25 * 1024 * 1024;
const MAXIMUM_MANIFEST_BYTES = 64 * 1024;
const MAXIMUM_EXPANDED_BYTES = 100 * 1024 * 1024;
const MCP_SERVER_NAME = "latex-renderer";
const RELEASE_VERSION_PATTERN =
  /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-rc\.[1-9][0-9]*)?$/;

export type SkillTarget = "both" | "codex" | "claude" | "none";
export type McpTarget = "both" | "codex" | "claude" | "none";
export type SetupPlatform = "win32" | "darwin" | "linux";

export interface ClientManifest {
  readonly version: string;
  readonly archive: string;
  readonly sha256: string;
  readonly size: number;
}

export interface SetupPaths {
  readonly platform: SetupPlatform;
  readonly home: string;
  readonly installDirectory: string;
  readonly binDirectory: string;
  readonly statePath: string;
  readonly credentialPath: string;
  readonly cliLauncher: string;
  readonly mcpLauncher: string;
  readonly skillRoot: string;
}

export interface ManagedSetupState {
  readonly format: 2;
  readonly product: "latex-renderer-client";
  readonly version: string;
  readonly archiveSha256: string;
  readonly platform: SetupPlatform;
  readonly installDirectory: string;
  readonly binDirectory: string;
  readonly skillTarget: SkillTarget;
  readonly mcpTarget: McpTarget;
  readonly managedMcpClients: readonly ("codex" | "claude")[];
  readonly windowsUserPathAdded: boolean;
  readonly windowsLauncherLayout?: 1;
  /** Skill of the replaced client, until an update has refreshed the Skills. */
  readonly previousSkillSource?: string;
  readonly installedAt: string;
  readonly updatedAt: string;
}

export interface DiagnosticCheck {
  readonly id: string;
  readonly status: "pass" | "warn" | "fail";
  readonly message: string;
  readonly path?: string;
}

export interface SetupStatus {
  readonly status: "not_installed" | "healthy" | "degraded";
  readonly version?: string;
  readonly platform: SetupPlatform;
  readonly paths: SetupPaths;
  readonly checks: readonly DiagnosticCheck[];
  readonly state?: ManagedSetupState;
}

export interface SetupResult {
  readonly action: "installed" | "updated" | "current";
  readonly version: string;
  readonly installDirectory: string;
  readonly binDirectory: string;
  readonly backup?: string;
  readonly status: SetupStatus;
}

export interface RepairResult {
  readonly repaired: readonly string[];
  readonly preserved: readonly string[];
  readonly status: SetupStatus;
}

export interface RemoveResult {
  readonly removed: boolean;
  readonly preserved: readonly string[];
  readonly installDirectory: string;
}

export interface CommandResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly error?: string;
}

export type CommandRunner = (
  command: string,
  args: readonly string[],
  env?: NodeJS.ProcessEnv,
) => CommandResult;

interface SkillInstallerModule {
  installSkillTargets(options: {
    target: Exclude<SkillTarget, "none">;
    source: string;
    previousSource?: string;
    home: string;
    output: NodeJS.WritableStream;
    warning: NodeJS.WritableStream;
  }): Promise<readonly { status: string; destination: string }[]>;
  removeSkillTargets(options: {
    target: "both";
    source: string;
    home: string;
    output: NodeJS.WritableStream;
    warning: NodeJS.WritableStream;
  }): Promise<readonly { status: string; destination: string }[]>;
}

export type ClientPackageManager = "apt" | "winget" | "homebrew";

export interface SystemClientPackage {
  readonly manager: ClientPackageManager;
  readonly version: string;
  readonly directory: string;
  readonly binDirectory: string;
}

interface CoreOptions {
  systemPackage?: SystemClientPackage;
  readonly platform?: NodeJS.Platform;
  readonly home?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly installDirectory?: string;
  readonly binDirectory?: string;
  readonly runner?: CommandRunner;
  readonly output?: NodeJS.WritableStream;
  readonly warning?: NodeJS.WritableStream;
}

interface SetupInspectionOptions extends CoreOptions {
  readonly profile?: string | undefined;
}

export function supportedPlatform(
  platform: NodeJS.Platform = process.platform,
): SetupPlatform {
  if (platform === "win32" || platform === "darwin" || platform === "linux")
    return platform;
  throw new AppError(
    "UNSUPPORTED_PLATFORM",
    `Unsupported client platform: ${platform}`,
    400,
  );
}

export function defaultInstallDirectory({
  platform = process.platform,
  home = homedir(),
  env = process.env,
}: {
  platform?: NodeJS.Platform;
  home?: string;
  env?: NodeJS.ProcessEnv;
} = {}): string {
  const checked = supportedPlatform(platform);
  const pathApi = checked === "win32" ? win32 : posix;
  if (checked === "win32")
    return pathApi.join(
      env.LOCALAPPDATA ?? pathApi.join(home, "AppData", "Local"),
      "LaTeXRenderer",
    );
  if (checked === "darwin")
    return pathApi.join(
      home,
      "Library",
      "Application Support",
      "LaTeXRenderer",
    );
  return pathApi.join(
    env.XDG_DATA_HOME ?? pathApi.join(home, ".local", "share"),
    "latex-renderer",
  );
}

export function defaultBinDirectory({
  platform = process.platform,
  home = homedir(),
  env = process.env,
}: {
  platform?: NodeJS.Platform;
  home?: string;
  env?: NodeJS.ProcessEnv;
} = {}): string {
  const checked = supportedPlatform(platform);
  if (checked === "win32")
    return win32.join(defaultInstallDirectory({ platform, home, env }), "bin");
  return posix.join(env.XDG_BIN_HOME ?? posix.join(home, ".local", "bin"));
}

export function credentialPath({
  platform = process.platform,
  home = homedir(),
  env = process.env,
}: {
  platform?: NodeJS.Platform;
  home?: string;
  env?: NodeJS.ProcessEnv;
} = {}): string {
  const checked = supportedPlatform(platform);
  if (checked === "win32")
    return win32.join(env.APPDATA ?? home, "latex-renderer", "credential.bin");
  return posix.join(
    env.XDG_CONFIG_HOME ?? posix.join(home, ".config"),
    "latex-renderer",
    "credential",
  );
}

export function resolveSetupPaths(options: CoreOptions = {}): SetupPaths {
  const platform = supportedPlatform(options.platform);
  const home = options.home ?? homedir();
  const env = options.env ?? process.env;
  const requestedInstallDirectory =
    options.installDirectory ??
    env.LATEX_RENDER_INSTALL_DIRECTORY ??
    defaultInstallDirectory({ platform, home, env });
  const installDirectory =
    platform === "win32"
      ? requestedInstallDirectory
      : posix.resolve(requestedInstallDirectory);
  const requestedBinDirectory =
    options.binDirectory ??
    env.LATEX_RENDER_BIN_DIRECTORY ??
    (platform === "win32"
      ? win32.join(installDirectory, "bin")
      : defaultBinDirectory({ platform, home, env }));
  const pathApi = platform === "win32" ? win32 : posix;
  const binDirectory =
    platform === "win32"
      ? requestedBinDirectory
      : posix.resolve(requestedBinDirectory);
  if (
    platform === "win32" &&
    [installDirectory, binDirectory].some(
      (path) => !win32.isAbsolute(path) || /[\r\n\0";]/.test(path),
    )
  )
    throw new AppError(
      "INVALID_SETUP_PATH",
      "Windows installation and bin directories must be absolute paths without quotes, semicolons or control characters",
      400,
    );
  return {
    platform,
    home,
    installDirectory,
    binDirectory,
    statePath: pathApi.join(installDirectory, STATE_FILE),
    credentialPath: credentialPath({ platform, home, env }),
    cliLauncher:
      platform === "win32"
        ? pathApi.join(binDirectory, "latex-render.cmd")
        : pathApi.join(binDirectory, "latex-render"),
    mcpLauncher: pathApi.join(
      binDirectory,
      platform === "win32" ? "latex-renderer-mcp.cmd" : "latex-renderer-mcp",
    ),
    skillRoot: pathApi.join(installDirectory, "skill"),
  };
}

export async function fetchDistribution({
  baseUri = DEFAULT_DISTRIBUTION_URI,
  fetchImpl = globalThis.fetch,
}: {
  baseUri?: string;
  fetchImpl?: typeof fetch;
} = {}): Promise<{ manifest: ClientManifest; archive: Buffer }> {
  const base = new URL(baseUri.endsWith("/") ? baseUri : `${baseUri}/`);
  const fresh = randomUUID();
  const manifestResponse = await fetchImpl(
    new URL(`manifest.json?fresh=${fresh}`, base),
    { cache: "no-store", redirect: "error" },
  );
  if (!manifestResponse.ok)
    throw new Error(
      `Manifest download failed: HTTP ${manifestResponse.status}`,
    );
  const manifest = validateManifest(
    JSON.parse(
      (
        await readResponseBytes(
          manifestResponse,
          MAXIMUM_MANIFEST_BYTES,
          "Manifest",
        )
      ).toString("utf8"),
    ),
  );
  const archiveResponse = await fetchImpl(
    new URL(`${manifest.archive}?fresh=${fresh}`, base),
    { cache: "no-store", redirect: "error" },
  );
  if (!archiveResponse.ok)
    throw new Error(`Archive download failed: HTTP ${archiveResponse.status}`);
  const archive = await readResponseBytes(
    archiveResponse,
    MAXIMUM_ARCHIVE_BYTES,
    "Archive",
  );
  verifyArchive(manifest, archive);
  return { manifest, archive };
}

async function readResponseBytes(
  response: Response,
  maximumBytes: number,
  label: "Manifest" | "Archive",
): Promise<Buffer> {
  const contentLengthHeader = response.headers.get("content-length");
  const contentEncoding = response.headers
    .get("content-encoding")
    ?.toLowerCase();
  let expectedBytes: number | undefined;
  if (contentLengthHeader !== null) {
    if (!/^\d+$/.test(contentLengthHeader))
      throw new Error(`${label} response Content-Length is invalid`);
    expectedBytes = Number(contentLengthHeader);
    if (!Number.isSafeInteger(expectedBytes) || expectedBytes > maximumBytes)
      throw new Error(
        `${label} response exceeds the ${maximumBytes}-byte download limit`,
      );
  }
  const body = response.body;
  if (body === null) throw new Error(`${label} response body is unavailable`);
  const reader = body.getReader();
  const chunks: Buffer[] = [];
  let receivedBytes = 0;
  try {
    for (;;) {
      const result = await reader.read();
      if (result.done) break;
      receivedBytes += result.value.byteLength;
      if (receivedBytes > maximumBytes)
        throw new Error(
          `${label} response exceeds the ${maximumBytes}-byte download limit`,
        );
      chunks.push(Buffer.from(result.value));
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
  if (
    expectedBytes !== undefined &&
    (contentEncoding === undefined || contentEncoding === "identity") &&
    receivedBytes !== expectedBytes
  )
    throw new Error(`${label} response length does not match Content-Length`);
  return Buffer.concat(chunks, receivedBytes);
}

export async function installDistribution({
  manifest,
  archive,
  skillTarget,
  mcpTarget,
  ...options
}: CoreOptions & {
  manifest: ClientManifest;
  archive: Uint8Array;
  skillTarget?: SkillTarget;
  mcpTarget?: McpTarget;
}): Promise<SetupResult> {
  const checkedManifest = validateManifest(manifest);
  const bytes = Buffer.from(archive);
  verifyArchive(checkedManifest, bytes);
  const paths = resolveSetupPaths(options);
  const output = options.output ?? process.stdout;
  const warning = options.warning ?? process.stderr;
  const existingState = await readManagedState(paths);
  const installExists = await exists(paths.installDirectory);
  if (installExists && existingState.kind !== "managed")
    throw new AppError(
      "UNMANAGED_INSTALLATION",
      `Refusing to replace installation directory without valid managed state: ${paths.installDirectory}`,
      409,
    );
  const previous =
    existingState.kind === "managed" ? existingState.state : undefined;
  skillTarget ??= previous?.skillTarget ?? "both";
  mcpTarget ??= previous?.mcpTarget ?? "both";
  validateTarget(skillTarget, "skillTarget");
  validateTarget(mcpTarget, "mcpTarget");

  if (
    existingState.kind === "managed" &&
    existingState.state.archiveSha256 === checkedManifest.sha256 &&
    (await payloadIsComplete(paths.installDirectory, paths.platform))
  ) {
    const repaired = await repairSetup({
      ...options,
      skillTarget,
      mcpTarget,
    });
    output.write(
      `LaTeX Renderer client ${checkedManifest.version} is current at ${paths.installDirectory}\n`,
    );
    return {
      action: "current",
      version: checkedManifest.version,
      installDirectory: paths.installDirectory,
      binDirectory: paths.binDirectory,
      status: repaired.status,
    };
  }

  const temporaryRoot = await mkdtemp(join(tmpdir(), "latex-renderer-client-"));
  const undoLaunchers: (() => Promise<void>)[] = [];
  let backup: string | undefined;
  try {
    await extractClientArchive(bytes, temporaryRoot);
    const payload = join(temporaryRoot, PAYLOAD_NAME);
    if (!(await payloadIsComplete(payload, paths.platform)))
      throw new Error("Client archive payload is incomplete");
    const staging = `${paths.installDirectory}.staging-${process.pid}-${Date.now()}`;
    await mkdir(dirname(paths.installDirectory), { recursive: true });
    await rm(staging, { recursive: true, force: true });
    await cp(payload, staging, { recursive: true, errorOnExist: true });
    const now = new Date().toISOString();
    const backupDirectory = `${paths.installDirectory}.backup-${timestamp()}`;
    const recorded = previous ? launcherPaths(paths, previous) : paths;
    const baseState: ManagedSetupState = {
      format: 2,
      product: "latex-renderer-client",
      version: checkedManifest.version,
      archiveSha256: checkedManifest.sha256,
      platform: paths.platform,
      installDirectory: recorded.installDirectory,
      binDirectory: recorded.binDirectory,
      skillTarget,
      mcpTarget,
      managedMcpClients: previous?.managedMcpClients ?? [],
      windowsUserPathAdded:
        previous !== undefined &&
        normalizePath(previous.binDirectory, paths.platform) ===
          normalizePath(paths.binDirectory, paths.platform)
          ? previous.windowsUserPathAdded
          : false,
      ...(previous
        ? {
            previousSkillSource:
              previous.previousSkillSource ?? join(backupDirectory, "skill"),
          }
        : {}),
      installedAt: previous?.installedAt ?? now,
      updatedAt: now,
    };
    // The state moves with the payload, so an interrupted update can be repeated.
    await writeManagedState(
      { ...paths, statePath: join(staging, STATE_FILE) },
      baseState,
    );
    if (installExists) {
      await rename(paths.installDirectory, backupDirectory);
      backup = backupDirectory;
    }
    try {
      await rename(staging, paths.installDirectory);
    } catch (error) {
      await rm(staging, { recursive: true, force: true });
      if (backup && !(await exists(paths.installDirectory)))
        await rename(backup, paths.installDirectory);
      throw error;
    }

    const repair = await repairSetup({
      ...options,
      skillTarget,
      mcpTarget,
      undoLaunchers,
    });
    output.write(
      `LaTeX Renderer client ${checkedManifest.version} ${
        installExists ? "updated" : "installed"
      } at ${paths.installDirectory}\n`,
    );
    if (paths.platform !== "win32")
      output.write(`Command launchers: ${paths.binDirectory}\n`);
    output.write("Open client settings with: n624-latex setup\n");
    return {
      action: installExists ? "updated" : "installed",
      version: checkedManifest.version,
      installDirectory: paths.installDirectory,
      binDirectory: paths.binDirectory,
      ...(backup ? { backup } : {}),
      status: repair.status,
    };
  } catch (error) {
    if (backup && (await exists(backup))) {
      await rm(paths.installDirectory, { recursive: true, force: true });
      await rename(backup, paths.installDirectory);
      for (const undo of undoLaunchers.reverse())
        await undo().catch(() =>
          warning.write("Could not restore a command launcher.\n"),
        );
      warning.write("Installation failed; the previous client was restored.\n");
    }
    throw error;
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
}

export async function inspectSetup(
  options: SetupInspectionOptions = {},
): Promise<SetupStatus> {
  const paths = resolveSetupPaths(options);
  const { profile } = options;
  const runner = options.runner ?? defaultCommandRunner;
  const env = {
    ...(options.env ?? process.env),
    LATEX_RENDER_SKIP_LAUNCHER_UPDATE: "1",
  };
  const inspectConnection = () => inspectCredential(paths, env, profile);
  if (options.systemPackage !== undefined) {
    const { directory, version, manager } = options.systemPackage;
    const managedPaths = packageSetupPaths(paths, options.systemPackage);
    const checks: DiagnosticCheck[] = [];
    for (const [id, name] of [
      ["client.cli", "latex-render.cjs"],
      ["client.mcp", "latex-renderer-mcp.cjs"],
      ["client.admin", "latex-render-admin.mjs"],
    ] as const) {
      const path = join(directory, "app", name);
      const present = await isFile(path);
      checks.push({
        id,
        path,
        status: present ? "pass" : "fail",
        message: present
          ? `${manager}-managed payload is present`
          : `${manager}-managed payload is missing`,
      });
    }
    checks.push(await inspectConnection());
    return {
      status: checks.some((check) => check.status === "fail")
        ? "degraded"
        : "healthy",
      version,
      platform: paths.platform,
      paths: managedPaths,
      checks,
    };
  }
  const stateResult = await readManagedState(paths);
  if (stateResult.kind === "absent") {
    const unmanagedDirectory = await exists(paths.installDirectory);
    return {
      status: unmanagedDirectory ? "degraded" : "not_installed",
      platform: paths.platform,
      paths,
      checks: [
        {
          id: "installation.state",
          status: unmanagedDirectory ? "fail" : "warn",
          message: unmanagedDirectory
            ? "Installation directory exists without managed state and will be preserved"
            : "Managed installation state was not found",
          path: paths.statePath,
        },
        ...(profile === undefined && environmentApiKey(env) === undefined
          ? []
          : [await inspectConnection()]),
      ],
    };
  }
  if (stateResult.kind === "invalid")
    return {
      status: "degraded",
      platform: paths.platform,
      paths,
      checks: [
        {
          id: "installation.state",
          status: "fail",
          message: stateResult.message,
          path: paths.statePath,
        },
        ...(profile === undefined ? [] : [await inspectConnection()]),
      ],
    };

  const state = stateResult.state;
  const checks: DiagnosticCheck[] = [
    {
      id: "installation.state",
      status: "pass",
      message: `Managed state format ${state.format} is valid`,
      path: paths.statePath,
    },
  ];
  for (const [id, file] of [
    ["client.cli", join(paths.installDirectory, "app", "latex-render.cjs")],
    [
      "client.mcp",
      join(paths.installDirectory, "app", "latex-renderer-mcp.cjs"),
    ],
  ] as const) {
    checks.push(
      (await isFile(file)) &&
        (id !== "client.cli" ||
          paths.platform !== "win32" ||
          (await windowsPayloadLauncherIsComplete(paths.installDirectory)))
        ? {
            id,
            status: "pass",
            message: "Installed payload is present",
            path: file,
          }
        : {
            id,
            status: "fail",
            message: "Installed payload is missing",
            path: file,
          },
    );
  }
  const recorded = launcherPaths(paths, state);
  checks.push(await inspectLauncher(recorded, "cli"));
  checks.push(await inspectLauncher(recorded, "mcp"));
  checks.push(await inspectConnection());
  checks.push(...(await inspectSkillTargets(paths, state.skillTarget)));
  checks.push(
    ...inspectMcpTargets(
      recorded,
      state.mcpTarget,
      state.managedMcpClients,
      (command, args) => runner(command, args, env),
    ),
  );
  return {
    status: checks.some((check) => check.status === "fail")
      ? "degraded"
      : "healthy",
    version: state.version,
    platform: paths.platform,
    paths,
    checks,
    state,
  };
}

function packageSetupPaths(
  paths: SetupPaths,
  { directory, binDirectory, manager }: SystemClientPackage,
): SetupPaths {
  const pathApi = paths.platform === "win32" ? win32 : posix;
  const extension = manager === "winget" ? ".exe" : "";
  return {
    ...paths,
    installDirectory: directory,
    binDirectory,
    statePath: pathApi.join(directory, STATE_FILE),
    cliLauncher: pathApi.join(binDirectory, `n624-latex${extension}`),
    mcpLauncher: pathApi.join(binDirectory, `latex-renderer-mcp${extension}`),
    skillRoot: pathApi.join(directory, "skill"),
  };
}

export async function configurePackageIntegrations({
  skillTarget,
  mcpTarget,
  ...options
}: CoreOptions & {
  systemPackage: SystemClientPackage;
  skillTarget?: SkillTarget;
  mcpTarget?: McpTarget;
}): Promise<RepairResult> {
  const paths = packageSetupPaths(
    resolveSetupPaths(options),
    options.systemPackage,
  );
  const env = { ...(options.env ?? process.env) };
  delete env.LATEX_RENDER_INSTALL_DIRECTORY;
  delete env.LATEX_RENDER_BIN_DIRECTORY;
  const legacyOptions = { platform: paths.platform, home: paths.home, env };
  const legacy = await readManagedState(resolveSetupPaths(legacyOptions));
  const saved = legacy.kind === "managed" ? legacy.state : undefined;
  skillTarget ??= saved?.skillTarget ?? "both";
  mcpTarget ??= saved?.mcpTarget ?? "both";
  validateTarget(skillTarget, "skillTarget");
  validateTarget(mcpTarget, "mcpTarget");
  const legacyPaths =
    legacy.kind === "managed"
      ? resolveSetupPaths({
          ...legacyOptions,
          binDirectory: legacy.state.binDirectory,
        })
      : undefined;
  const repaired: string[] = [];
  const preserved: string[] = [];
  if (skillTarget !== "none") {
    const skill = await loadSkillInstaller(paths);
    const results = await skill.installSkillTargets({
      target: skillTarget,
      source: paths.skillRoot,
      ...(legacyPaths ? { previousSource: legacyPaths.skillRoot } : {}),
      home: paths.home,
      output: options.output ?? process.stdout,
      warning: options.warning ?? process.stderr,
    });
    for (const result of results) {
      (result.status.startsWith("preserved") ? preserved : repaired).push(
        `skill:${result.destination}`,
      );
    }
  }
  const runner = options.runner ?? defaultCommandRunner;
  const command = { command: paths.mcpLauncher, args: [] };
  // Existing entries may carry restrictions that the AI clients' inspection
  // commands do not expose. Leave those entries intact and add missing ones.
  const mcp = repairMcpTargets(paths, mcpTarget, [], runner, command);
  return {
    repaired: [...repaired, ...mcp.repaired],
    preserved: [...preserved, ...mcp.preserved],
    status: await inspectSetup(options),
  };
}

export async function doctorSetup(
  options: SetupInspectionOptions = {},
): Promise<SetupStatus> {
  const status = await inspectSetup(options);
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  const runtime: DiagnosticCheck[] = [
    {
      id: "runtime.platform",
      status: "pass",
      message: `Supported platform: ${status.platform}`,
    },
    Number.isSafeInteger(nodeMajor) && nodeMajor >= 24
      ? {
          id: "runtime.node",
          status: "pass",
          message: `Node.js ${process.versions.node}`,
        }
      : {
          id: "runtime.node",
          status: "fail",
          message: `Node.js 24 or newer is required; found ${process.versions.node}`,
        },
    inspectPathEnvironment(status.paths, options.env ?? process.env),
  ];
  const checks = [...runtime, ...status.checks];
  return {
    ...status,
    status:
      status.status === "not_installed"
        ? "not_installed"
        : checks.some((check) => check.status === "fail")
          ? "degraded"
          : "healthy",
    checks,
  };
}

export async function repairSetup({
  skillTarget,
  mcpTarget,
  undoLaunchers,
  ...options
}: CoreOptions & {
  skillTarget?: SkillTarget;
  mcpTarget?: McpTarget;
  undoLaunchers?: (() => Promise<void>)[];
} = {}): Promise<RepairResult> {
  const paths = resolveSetupPaths(options);
  const stateResult = await readManagedState(paths);
  if (stateResult.kind !== "managed")
    throw new AppError(
      "MANAGED_STATE_REQUIRED",
      stateResult.kind === "invalid"
        ? stateResult.message
        : "Managed installation state was not found",
      409,
    );
  if (!(await payloadIsComplete(paths.installDirectory, paths.platform)))
    throw new AppError(
      "INSTALLATION_INCOMPLETE",
      "Installed client payload is incomplete; run setup to reinstall it",
      409,
    );
  const output = options.output ?? process.stdout;
  const warning = options.warning ?? process.stderr;
  const { previousSkillSource, ...currentState } = stateResult.state;
  const selectedSkill = skillTarget ?? stateResult.state.skillTarget;
  const selectedMcp = mcpTarget ?? stateResult.state.mcpTarget;
  const recorded = launcherPaths(paths, stateResult.state);
  validateTarget(selectedSkill, "skillTarget");
  validateTarget(selectedMcp, "mcpTarget");
  const repaired: string[] = [];
  const preserved: string[] = [];

  if (paths.platform === "win32") {
    const launchers = await manageWindowsLaunchers(
      recorded.installDirectory,
      recorded.binDirectory,
      false,
      undoLaunchers,
    );
    repaired.push(...launchers.repaired);
    preserved.push(...launchers.preserved);
    const pathResult = ensureWindowsUserPath(
      recorded.binDirectory,
      options.runner ?? defaultCommandRunner,
    );
    if (pathResult === "added") repaired.push("path.windows_user");
    else if (pathResult === "failed") preserved.push("path.windows_user");
  } else {
    const launchers = await installUnixLaunchers(
      paths,
      output,
      warning,
      undoLaunchers,
    );
    repaired.push(...launchers.repaired);
    preserved.push(...launchers.preserved);
  }

  if (selectedSkill !== "none") {
    const skill = await loadSkillInstaller(paths);
    const results = await skill.installSkillTargets({
      target: selectedSkill,
      source: paths.skillRoot,
      ...(previousSkillSource ? { previousSource: previousSkillSource } : {}),
      home: paths.home,
      output,
      warning,
    });
    for (const result of results) {
      if (result.status.startsWith("preserved"))
        preserved.push(`skill:${result.destination}`);
      else repaired.push(`skill:${result.destination}`);
    }
  }
  if (previousSkillSource) await writeManagedState(paths, currentState);

  const mcp = repairMcpTargets(
    recorded,
    selectedMcp,
    stateResult.state.managedMcpClients,
    options.runner ?? defaultCommandRunner,
  );
  repaired.push(...mcp.repaired);
  preserved.push(...mcp.preserved);
  const windowsPathAdded =
    (normalizePath(stateResult.state.binDirectory, paths.platform) ===
      normalizePath(paths.binDirectory, paths.platform) &&
      stateResult.state.windowsUserPathAdded) ||
    repaired.includes("path.windows_user");
  const nextState: ManagedSetupState = {
    ...currentState,
    binDirectory: recorded.binDirectory,
    ...(paths.platform === "win32"
      ? { windowsLauncherLayout: 1 as const }
      : {}),
    skillTarget: selectedSkill,
    mcpTarget: selectedMcp,
    managedMcpClients: mcp.managed,
    windowsUserPathAdded: windowsPathAdded,
    updatedAt: new Date().toISOString(),
  };
  await writeManagedState(paths, nextState);
  await rm(join(paths.installDirectory, "app", "launchers.pending"), {
    force: true,
  });
  return { repaired, preserved, status: await inspectSetup(options) };
}

export async function removeSetup({
  keepCredential = false,
  keepSkills = false,
  ...options
}: CoreOptions & {
  keepCredential?: boolean;
  keepSkills?: boolean;
} = {}): Promise<RemoveResult> {
  const paths = resolveSetupPaths(options);
  const stateResult = await readManagedState(paths);
  if (stateResult.kind === "absent")
    return {
      removed: false,
      preserved: [],
      installDirectory: paths.installDirectory,
    };
  if (stateResult.kind === "invalid")
    throw new AppError("MANAGED_STATE_REQUIRED", stateResult.message, 409);
  const state = stateResult.state;
  const recorded = launcherPaths(paths, state);
  const output = options.output ?? process.stdout;
  const warning = options.warning ?? process.stderr;
  const preserved: string[] = [];

  if (!keepSkills) {
    const skill = await loadSkillInstaller(paths);
    const results = await skill.removeSkillTargets({
      target: "both",
      source: paths.skillRoot,
      home: paths.home,
      output,
      warning,
    });
    for (const result of results)
      if (result.status.startsWith("preserved"))
        preserved.push(`skill:${result.destination}`);
  }
  preserved.push(
    ...removeMcpTargets(
      recorded,
      state.managedMcpClients,
      options.runner ?? defaultCommandRunner,
    ),
  );
  for (const item of preserved) {
    if (!item.startsWith("mcp:")) continue;
    const [, client, reason] = item.split(":");
    output.write(
      `Left the latex-renderer MCP registration in ${client} (${reason}).\n`,
    );
  }
  if (paths.platform !== "win32")
    preserved.push(...(await removeUnixLaunchers(paths, output, warning)));
  else {
    preserved.push(
      ...(
        await manageWindowsLaunchers(
          recorded.installDirectory,
          recorded.binDirectory,
          true,
        )
      ).preserved,
    );
    if (state.windowsUserPathAdded)
      removeWindowsUserPath(
        state.binDirectory,
        options.runner ?? defaultCommandRunner,
      );
  }

  await rm(paths.installDirectory, { recursive: true, force: true });
  if (!keepCredential) {
    const connections = rendererConnectionProfiles({
      platform: paths.platform,
      path: paths.credentialPath,
      env: options.env ?? process.env,
    });
    for (const { name } of await connections.list())
      await connections.remove(name);
    await removeIfEmpty(join(dirname(paths.credentialPath), "connections"));
    try {
      await deleteCredential(options);
    } catch (error) {
      // The client is already gone. Report the file instead of failing now.
      if (
        !(error instanceof AppError) ||
        !["CREDENTIAL_PERMISSIONS", "CREDENTIAL_RUNTIME_FAILED"].includes(
          error.code,
        )
      )
        throw error;
      preserved.push(`credential:${paths.credentialPath}`);
      warning.write(
        `Kept credential file ${paths.credentialPath}. ${error.message}\n`,
      );
    }
    await removeIfEmpty(dirname(paths.credentialPath));
  }
  output.write("LaTeX Renderer client was removed.\n");
  return { removed: true, preserved, installDirectory: paths.installDirectory };
}

export async function saveCredential(
  secret: string,
  options: Pick<CoreOptions, "platform" | "home" | "env"> = {},
): Promise<void> {
  const paths = resolveSetupPaths(options);
  await writeCredentialFile(
    {
      platform: paths.platform,
      path: paths.credentialPath,
      env: options.env ?? process.env,
    },
    secret,
  );
}

export async function loadCredential(
  options: Pick<CoreOptions, "platform" | "home" | "env"> = {},
): Promise<string> {
  const env = options.env ?? process.env;
  const fromEnvironment = environmentApiKey(env);
  if (fromEnvironment !== undefined) return fromEnvironment;
  const paths = resolveSetupPaths({ ...options, env });
  return readCredentialFile({
    platform: paths.platform,
    path: paths.credentialPath,
    env,
  });
}

export async function deleteCredential(
  options: Pick<CoreOptions, "platform" | "home" | "env"> = {},
): Promise<boolean> {
  const paths = resolveSetupPaths(options);
  return deleteCredentialFile({
    platform: paths.platform,
    path: paths.credentialPath,
    env: options.env ?? process.env,
  });
}

export function clientConnections(
  options: Pick<CoreOptions, "platform" | "home" | "env"> = {},
) {
  const paths = resolveSetupPaths(options);
  return rendererConnectionProfiles({
    platform: paths.platform,
    path: paths.credentialPath,
    env: options.env ?? process.env,
  });
}

export async function extractClientArchive(
  archive: Uint8Array,
  destination: string,
): Promise<void> {
  const bytes = Buffer.from(archive);
  const eocd = findEndOfCentralDirectory(bytes);
  const entries = bytes.readUInt16LE(eocd + 10);
  const centralSize = bytes.readUInt32LE(eocd + 12);
  const centralOffset = bytes.readUInt32LE(eocd + 16);
  if (
    bytes.readUInt16LE(eocd + 4) !== 0 ||
    bytes.readUInt16LE(eocd + 6) !== 0 ||
    bytes.readUInt16LE(eocd + 8) !== entries ||
    centralOffset + centralSize > eocd
  )
    throw new Error("Multi-disk or malformed ZIP archives are not supported");
  if (entries > 200) throw new Error("Client archive has too many entries");
  const seen = new Set<string>();
  let cursor = centralOffset;
  let expandedBytes = 0;
  for (let index = 0; index < entries; index++) {
    if (cursor + 46 > bytes.length || bytes.readUInt32LE(cursor) !== 0x02014b50)
      throw new Error("Client archive central directory is malformed");
    const flags = bytes.readUInt16LE(cursor + 8);
    const method = bytes.readUInt16LE(cursor + 10);
    const expectedCrc = bytes.readUInt32LE(cursor + 16);
    const compressedSize = bytes.readUInt32LE(cursor + 20);
    const expandedSize = bytes.readUInt32LE(cursor + 24);
    const nameLength = bytes.readUInt16LE(cursor + 28);
    const extraLength = bytes.readUInt16LE(cursor + 30);
    const commentLength = bytes.readUInt16LE(cursor + 32);
    const localOffset = bytes.readUInt32LE(cursor + 42);
    const end = cursor + 46 + nameLength + extraLength + commentLength;
    if (end > bytes.length)
      throw new Error("Client archive entry is truncated");
    const name = bytes
      .subarray(cursor + 46, cursor + 46 + nameLength)
      .toString("utf8");
    validateEntryName(name, seen);
    cursor = end;
    if (name.endsWith("/")) continue;
    if ((flags & 1) !== 0)
      throw new Error("Encrypted ZIP entries are not supported");
    if (method !== 0 && method !== 8)
      throw new Error(`Unsupported ZIP compression method: ${method}`);
    if (
      localOffset + 30 > bytes.length ||
      bytes.readUInt32LE(localOffset) !== 0x04034b50
    )
      throw new Error("Client archive local header is malformed");
    const localNameLength = bytes.readUInt16LE(localOffset + 26);
    const localExtraLength = bytes.readUInt16LE(localOffset + 28);
    const localName = bytes
      .subarray(localOffset + 30, localOffset + 30 + localNameLength)
      .toString("utf8");
    if (
      localName !== name ||
      bytes.readUInt16LE(localOffset + 6) !== flags ||
      bytes.readUInt16LE(localOffset + 8) !== method
    )
      throw new Error("Client archive local and central headers do not match");
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataOffset + compressedSize;
    if (dataEnd > bytes.length)
      throw new Error("Client archive data is truncated");
    const compressed = bytes.subarray(dataOffset, dataEnd);
    const content =
      method === 0 ? Buffer.from(compressed) : inflateRawSync(compressed);
    expandedBytes += content.byteLength;
    if (
      content.byteLength !== expandedSize ||
      expandedBytes > MAXIMUM_EXPANDED_BYTES
    )
      throw new Error("Client archive expanded size is invalid");
    if (crc32(content) >>> 0 !== expectedCrc)
      throw new Error(`Client archive CRC check failed: ${name}`);
    const destinationPath = join(destination, ...name.split("/"));
    await mkdir(dirname(destinationPath), { recursive: true });
    await writeFile(destinationPath, content, { mode: 0o644, flag: "wx" });
  }
  if (cursor !== centralOffset + centralSize)
    throw new Error("Client archive central directory size is invalid");
}

export const defaultCommandRunner: CommandRunner = (
  command,
  args,
  env = process.env,
) => {
  const resolved =
    process.platform === "win32"
      ? windowsCommand(command, args, env)
      : { file: command, args, env, verbatim: false };
  if (!resolved)
    return {
      status: null,
      stdout: "",
      stderr: "",
      error: `${command} could not be started`,
    };
  const result = spawnSync(resolved.file, [...resolved.args], {
    env: resolved.env,
    windowsVerbatimArguments: resolved.verbatim,
    encoding: "utf8",
    windowsHide: true,
    timeout: 15_000,
    shell: false,
  });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    ...(result.error ? { error: result.error.message } : {}),
  };
};

async function readManagedState(
  paths: SetupPaths,
  useRecordedBin = false,
): Promise<
  | { kind: "absent" }
  | { kind: "invalid"; message: string }
  | { kind: "managed"; state: ManagedSetupState }
> {
  const info = await lstat(paths.statePath).catch((error: unknown) => {
    if (isErrnoException(error) && error.code === "ENOENT") return undefined;
    throw error;
  });
  if (info === undefined) return { kind: "absent" };
  if (!info.isFile())
    return {
      kind: "invalid",
      message: "Managed installation state is not a regular file",
    };
  if (
    paths.platform !== "win32" &&
    ((info.mode & 0o022) !== 0 ||
      info.uid !== (process.geteuid?.() ?? info.uid))
  )
    return {
      kind: "invalid",
      message:
        "Managed installation state must be owned by the current user and not group/world writable",
    };
  const raw = await readFile(paths.statePath, "utf8").catch(
    (error: unknown) => {
      if (isErrnoException(error) && error.code === "ENOENT") return undefined;
      throw error;
    },
  );
  if (raw === undefined) return { kind: "absent" };
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return {
      kind: "invalid",
      message: "Managed installation state is not valid JSON",
    };
  }
  // Unix MCP registrations invoke the payload directly, without a bin override.
  if (
    useRecordedBin &&
    isRecord(value) &&
    typeof value.binDirectory === "string" &&
    posix.isAbsolute(value.binDirectory)
  )
    paths = { ...paths, binDirectory: value.binDirectory };
  const normalized = normalizeState(value, paths);
  return normalized
    ? { kind: "managed", state: normalized }
    : {
        kind: "invalid",
        message: "Managed installation state has an unsupported format",
      };
}

// Windows wrappers encode the original path strings. A pre-layout state may
// name a different bin directory, in which case keep the requested location.
function launcherPaths(
  paths: SetupPaths,
  state: ManagedSetupState,
): SetupPaths {
  if (paths.platform !== "win32") return paths;
  return resolveSetupPaths({
    ...paths,
    installDirectory: state.installDirectory,
    binDirectory:
      normalizePath(state.binDirectory, paths.platform) ===
      normalizePath(paths.binDirectory, paths.platform)
        ? state.binDirectory
        : paths.binDirectory,
  });
}

function normalizeState(
  value: unknown,
  paths: SetupPaths,
): ManagedSetupState | undefined {
  if (!isRecord(value)) return undefined;
  if (
    value.format === 2 &&
    value.product === "latex-renderer-client" &&
    typeof value.version === "string" &&
    RELEASE_VERSION_PATTERN.test(value.version) &&
    typeof value.archiveSha256 === "string" &&
    /^[a-f0-9]{64}$/.test(value.archiveSha256) &&
    value.platform === paths.platform &&
    typeof value.installDirectory === "string" &&
    normalizePath(value.installDirectory, paths.platform) ===
      normalizePath(paths.installDirectory, paths.platform) &&
    typeof value.binDirectory === "string" &&
    (normalizePath(value.binDirectory, paths.platform) ===
      normalizePath(paths.binDirectory, paths.platform) ||
      // Pre-fix clients recorded a default PATH directory even when the actual
      // Windows payload was installed elsewhere. Repair adopts the corrected
      // directory; the old PATH entry is preserved, not guessed/deleted.
      (paths.platform === "win32" &&
        value.windowsLauncherLayout === undefined &&
        win32.isAbsolute(value.binDirectory) &&
        !/[\r\n\0";]/.test(value.binDirectory))) &&
    (value.windowsLauncherLayout === undefined ||
      value.windowsLauncherLayout === 1) &&
    (value.previousSkillSource === undefined ||
      typeof value.previousSkillSource === "string") &&
    isTarget(value.skillTarget) &&
    isTarget(value.mcpTarget) &&
    Array.isArray(value.managedMcpClients) &&
    value.managedMcpClients.every(
      (item) => item === "codex" || item === "claude",
    ) &&
    typeof value.windowsUserPathAdded === "boolean" &&
    typeof value.installedAt === "string" &&
    typeof value.updatedAt === "string"
  )
    return value as unknown as ManagedSetupState;
  if (
    value.format === 1 &&
    typeof value.version === "string" &&
    RELEASE_VERSION_PATTERN.test(value.version) &&
    value.platform === paths.platform &&
    typeof value.installedAt === "string"
  )
    return {
      format: 2,
      product: "latex-renderer-client",
      version: value.version,
      archiveSha256: "0".repeat(64),
      platform: paths.platform,
      installDirectory: paths.installDirectory,
      binDirectory: paths.binDirectory,
      skillTarget: "both",
      mcpTarget: "both",
      managedMcpClients: [],
      windowsUserPathAdded: false,
      installedAt: value.installedAt,
      updatedAt: value.installedAt,
    };
  return undefined;
}

async function writeManagedState(
  paths: SetupPaths,
  state: ManagedSetupState,
): Promise<void> {
  const temporary = `${paths.statePath}.part-${randomUUID()}`;
  const previous = `${paths.statePath}.previous-${randomUUID()}`;
  await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, {
    mode: 0o600,
    flag: "wx",
  });
  const existed = await exists(paths.statePath);
  try {
    if (existed) await rename(paths.statePath, previous);
    await rename(temporary, paths.statePath);
    if (paths.platform !== "win32") await chmod(paths.statePath, 0o600);
    if (existed) await rm(previous, { force: true });
  } catch (error) {
    await rm(temporary, { force: true });
    if (existed && !(await exists(paths.statePath)) && (await exists(previous)))
      await rename(previous, paths.statePath);
    throw error;
  }
}

// Previous installers extract the pending marker and register only the names
// they know. Complete just the launchers on the first managed CLI or MCP start.
export async function completeLauncherUpdate(app: string): Promise<void> {
  const marker = join(app, "launchers.pending");
  if (
    process.env.LATEX_RENDER_SKIP_LAUNCHER_UPDATE === "1" ||
    process.env.N624_LATEX_PACKAGE ||
    !process.env.LATEX_RENDER_INSTALL_DIRECTORY ||
    !(await isFile(marker))
  )
    return;
  try {
    const paths = resolveSetupPaths();
    if (
      (await realpath(paths.installDirectory)) !==
      (await realpath(dirname(app)))
    )
      return;
    const result = await readManagedState(
      paths,
      paths.platform !== "win32" && !process.env.LATEX_RENDER_BIN_DIRECTORY,
    );
    if (result.kind !== "managed") return;
    const { installDirectory, binDirectory, windowsLauncherLayout } =
      result.state;
    if (paths.platform === "win32") {
      // Released installers publish the layout only after skill setup succeeds.
      if (windowsLauncherLayout !== 1) return;
      const { preserved } = await manageWindowsLaunchers(
        installDirectory,
        binDirectory,
      );
      for (const item of preserved)
        process.stderr.write(
          `Preserved existing command launcher: ${join(binDirectory, item.slice("launcher:".length) + ".cmd")}\n`,
        );
    } else {
      await installUnixLaunchers(
        { ...paths, binDirectory },
        undefined,
        process.stderr,
      );
    }
    await rm(marker, { force: true });
  } catch {
    process.stderr.write(
      "Could not complete the launcher update. Run n624-latex setup repair.\n",
    );
  }
}

const unixLaunchers = [
  "latex-render",
  "latex-renderer-mcp",
  "n624-latex",
  "latex-render-admin",
];

async function installUnixLaunchers(
  paths: SetupPaths,
  output: NodeJS.WritableStream | undefined,
  warning: NodeJS.WritableStream,
  undoLaunchers?: (() => Promise<void>)[],
): Promise<{ repaired: string[]; preserved: string[] }> {
  await mkdir(paths.binDirectory, { recursive: true, mode: 0o755 });
  const repaired: string[] = [];
  const preserved: string[] = [];
  for (const name of unixLaunchers) {
    const destination = join(paths.binDirectory, name);
    const target = join(paths.installDirectory, "bin", name);
    const payload = await lstat(target).catch((error: unknown) => {
      if (
        isErrnoException(error) &&
        error.code === "ENOENT" &&
        (name === "n624-latex" || name === "latex-render-admin")
      )
        return undefined;
      throw error;
    });
    if (!payload) continue;
    if (!payload.isFile() || payload.nlink !== 1) {
      warning.write(`Preserved existing command launcher: ${target}\n`);
      preserved.push(`launcher:${name}`);
      continue;
    }
    if ((payload.mode & 0o777) !== 0o755) {
      const file = await open(
        target,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        const current = await file.stat();
        if (
          current.dev !== payload.dev ||
          current.ino !== payload.ino ||
          current.nlink !== 1
        )
          throw new Error("Command launcher changed during setup");
        await file.chmod(0o755);
      } finally {
        await file.close();
      }
    }
    try {
      await symlink(target, destination);
      undoLaunchers?.push(async () => {
        if ((await readlink(destination).catch(() => undefined)) === target)
          await rm(destination);
      });
      output?.write(`Installed command launcher: ${destination}\n`);
      repaired.push(`launcher:${name}`);
      continue;
    } catch (error) {
      if (!isErrnoException(error) || error.code !== "EEXIST") throw error;
    }
    if ((await lstat(destination)).isSymbolicLink()) {
      const current = resolve(
        dirname(destination),
        await readlink(destination),
      );
      if (current === resolve(target)) continue;
    }
    warning.write(`Preserved existing command launcher: ${destination}\n`);
    preserved.push(`launcher:${name}`);
  }
  return { repaired, preserved };
}

async function removeUnixLaunchers(
  paths: SetupPaths,
  output: NodeJS.WritableStream,
  warning: NodeJS.WritableStream,
): Promise<string[]> {
  const preserved: string[] = [];
  for (const name of unixLaunchers) {
    const destination = join(paths.binDirectory, name);
    const info = await lstat(destination).catch(() => undefined);
    if (!info) continue;
    if (info.isSymbolicLink()) {
      const current = resolve(
        dirname(destination),
        await readlink(destination),
      );
      const expected = resolve(paths.installDirectory, "bin", name);
      if (current === expected) {
        await rm(destination, { force: true });
        output.write(`Removed command launcher: ${destination}\n`);
        continue;
      }
    }
    warning.write(`Preserved existing command launcher: ${destination}\n`);
    preserved.push(`launcher:${name}`);
  }
  await removeIfEmpty(paths.binDirectory);
  return preserved;
}

async function inspectLauncher(
  paths: SetupPaths,
  type: "cli" | "mcp",
): Promise<DiagnosticCheck> {
  const name = type === "cli" ? "latex-render" : "latex-renderer-mcp";
  const destination = type === "cli" ? paths.cliLauncher : paths.mcpLauncher;
  const info = await lstat(destination).catch(() => undefined);
  if (!info)
    return {
      id: `launcher.${type}`,
      status: "fail",
      message: "Command launcher is missing",
      path: destination,
    };
  if (
    paths.platform === "win32" &&
    info.isFile() &&
    info.nlink === 1 &&
    (!hasExternalWindowsBin(paths.installDirectory, paths.binDirectory) ||
      (info.size < 16_384 &&
        (await readFile(destination, "utf8")) ===
          windowsLauncherContents(
            paths.installDirectory,
            paths.binDirectory,
            name,
          )))
  )
    return {
      id: `launcher.${type}`,
      status: "pass",
      message: "Command launcher is installed",
      path: destination,
    };
  if (info.isSymbolicLink()) {
    const current = resolve(dirname(destination), await readlink(destination));
    const expected = resolve(paths.installDirectory, "bin", name);
    if (current === expected)
      return {
        id: `launcher.${type}`,
        status: "pass",
        message: "Managed command launcher is current",
        path: destination,
      };
  }
  return {
    id: `launcher.${type}`,
    status: "fail",
    message: "Command launcher is not owned by this installation",
    path: destination,
  };
}

async function inspectCredential(
  paths: SetupPaths,
  env: NodeJS.ProcessEnv,
  profile?: string,
): Promise<DiagnosticCheck> {
  const connections = rendererConnectionProfiles({
    platform: paths.platform,
    path: paths.credentialPath,
    env,
  });
  if (
    profile !== undefined ||
    env.LATEX_RENDER_PROFILE !== undefined ||
    environmentApiKey(env) !== undefined ||
    (await connections.defaultName()) !== undefined
  ) {
    try {
      const selected = await connections.resolve(profile);
      return {
        id: "credential",
        status: "pass",
        message: `Renderer connection: ${selected.name ?? "LATEX_RENDER_API_KEY"} ${selected.origin}`,
      };
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      return { id: "credential", status: "fail", message: error.message };
    }
  }
  const info = await lstat(paths.credentialPath).catch(() => undefined);
  if (!info)
    return {
      id: "credential",
      status: "warn",
      message: "Render API credential is not configured",
      path: paths.credentialPath,
    };
  if (!info.isFile())
    return {
      id: "credential",
      status: "fail",
      message: "Credential path is not a regular file",
      path: paths.credentialPath,
    };
  if (paths.platform !== "win32" && (info.mode & 0o077) !== 0)
    return {
      id: "credential",
      status: "fail",
      message: "Credential file permissions must be 0600",
      path: paths.credentialPath,
    };
  if (paths.platform === "win32") {
    try {
      runWindowsCredential("probe", paths.credentialPath, env);
    } catch (error) {
      return {
        id: "credential",
        status: "fail",
        message:
          error instanceof AppError
            ? `${error.code}: ${error.message}`
            : "Windows DPAPI credential verification failed",
        path: paths.credentialPath,
      };
    }
  }
  return {
    id: "credential",
    status: "pass",
    message:
      paths.platform === "win32"
        ? "DPAPI credential can be decrypted by the current Windows account"
        : "Protected credential file is present",
    path: paths.credentialPath,
  };
}

async function inspectSkillTargets(
  paths: SetupPaths,
  target: SkillTarget,
): Promise<DiagnosticCheck[]> {
  if (target === "none") return [];
  const locations = {
    codex: join(paths.home, ".agents", "skills", MCP_SERVER_NAME),
    claude: join(paths.home, ".claude", "skills", MCP_SERVER_NAME),
  };
  const selected = selectedTargets(target);
  return Promise.all(
    selected.map(async (name) => {
      const destination = locations[name];
      if (!(await isDirectory(destination)))
        return {
          id: `skill.${name}`,
          status: "fail" as const,
          message: `${name} skill is missing`,
          path: destination,
        };
      if (await directoriesEqual(destination, paths.skillRoot))
        return {
          id: `skill.${name}`,
          status: "pass" as const,
          message: `${name} skill is current`,
          path: destination,
        };
      return {
        id: `skill.${name}`,
        status: "warn" as const,
        message: `${name} skill was modified and will be preserved`,
        path: destination,
      };
    }),
  );
}

async function loadSkillInstaller(
  paths: SetupPaths,
): Promise<SkillInstallerModule> {
  const installer = join(paths.skillRoot, "scripts", "install-skill.mjs");
  if (!(await isFile(installer)))
    throw new AppError(
      "SKILL_INSTALLER_MISSING",
      `Safe skill installer is missing: ${installer}`,
      409,
    );
  return (await import(pathToFileURL(installer).href)) as SkillInstallerModule;
}

function inspectMcpTargets(
  paths: SetupPaths,
  target: McpTarget,
  managed: readonly ("codex" | "claude")[],
  runner: CommandRunner,
): DiagnosticCheck[] {
  return selectedTargets(target).map((client) => {
    const inspection = inspectMcpTarget(paths, client, runner);
    const ownership =
      inspection === "current" && managed.includes(client)
        ? "managed"
        : "existing";
    if (inspection === "unavailable")
      return {
        id: `mcp.${client}`,
        status: "warn",
        message: `${client} CLI is unavailable; MCP registration was skipped`,
      };
    if (inspection === "missing")
      return {
        id: `mcp.${client}`,
        status: "fail",
        message: `${client} MCP registration is missing`,
      };
    if (inspection === "error")
      return {
        id: `mcp.${client}`,
        status: "warn",
        message: `${client} MCP registration could not be inspected and was preserved`,
      };
    if (inspection === "conflict")
      return {
        id: `mcp.${client}`,
        status: "fail",
        message: `${client} MCP registration exists with a different command and was preserved`,
      };
    return {
      id: `mcp.${client}`,
      status: "pass",
      message: `${client} MCP registration is current (${ownership})`,
    };
  });
}

function repairMcpTargets(
  paths: SetupPaths,
  target: McpTarget,
  previouslyManaged: readonly ("codex" | "claude")[],
  runner: CommandRunner,
  command = mcpCommand(paths),
): {
  repaired: string[];
  preserved: string[];
  managed: ("codex" | "claude")[];
} {
  const repaired: string[] = [];
  const preserved: string[] = [];
  const managed = [...previouslyManaged];
  for (const client of selectedTargets(target)) {
    const inspection = inspectMcpTarget(paths, client, runner, command);
    if (inspection === "unavailable") {
      preserved.push(`mcp:${client}:unavailable`);
      continue;
    }
    if (inspection === "conflict" || inspection === "error") {
      preserved.push(`mcp:${client}:${inspection}`);
      continue;
    }
    if (inspection === "current" || inspection === "equivalent") continue;
    if (!addMcpTarget(client, command, runner)) {
      preserved.push(`mcp:${client}:failed`);
      continue;
    }
    repaired.push(`mcp:${client}`);
    if (!managed.includes(client)) managed.push(client);
  }
  return { repaired, preserved, managed };
}

function addMcpTarget(
  client: "codex" | "claude",
  command: ReturnType<typeof mcpCommand>,
  runner: CommandRunner,
): boolean {
  return (
    runner(client, [
      "mcp",
      "add",
      ...(client === "claude" ? ["--scope", "user"] : []),
      MCP_SERVER_NAME,
      "--",
      command.command,
      ...command.args,
    ]).status === 0
  );
}

function removeMcpTargets(
  paths: SetupPaths,
  managed: readonly ("codex" | "claude")[],
  runner: CommandRunner,
): string[] {
  const preserved: string[] = [];
  for (const client of selectedTargets("both")) {
    const inspection = inspectMcpTarget(paths, client, runner);
    if (!managed.includes(client)) {
      if (["equivalent", "current", "conflict"].includes(inspection))
        preserved.push(`mcp:${client}:existing`);
      continue;
    }
    if (inspection === "missing") continue;
    if (inspection !== "current") {
      preserved.push(
        `mcp:${client}:${inspection === "conflict" || inspection === "equivalent" ? "modified" : inspection}`,
      );
      continue;
    }
    const result = runner(client, ["mcp", "remove", MCP_SERVER_NAME]);
    if (result.status !== 0) preserved.push(`mcp:${client}:remove_failed`);
  }
  return preserved;
}

function inspectMcpTarget(
  paths: SetupPaths,
  client: "codex" | "claude",
  runner: CommandRunner,
  expected = mcpCommand(paths),
): "unavailable" | "missing" | "current" | "equivalent" | "conflict" | "error" {
  // Only the exact automatic registration can qualify for managed removal.
  function classify(matches: (command: string, args: string[]) => boolean) {
    if (matches(expected.command, expected.args)) return "current";
    const windows = paths.platform === "win32";
    const path = windows ? win32 : posix;
    for (const name of windows
      ? ["n624-latex", "n624-latex.cmd", "n624-latex.exe"]
      : ["n624-latex"]) {
      for (const launcher of [
        name,
        path.join(paths.installDirectory, "bin", name),
        path.join(paths.binDirectory, name),
      ]) {
        if (
          matches(launcher, ["mcp"]) ||
          (windows && matches("cmd", ["/c", launcher, "mcp"]))
        )
          return "equivalent";
      }
    }
    return "conflict";
  }

  const version = runner(client, ["--version"]);
  if (version.status !== 0) return "unavailable";
  const result = runner(client, [
    "mcp",
    "get",
    MCP_SERVER_NAME,
    ...(client === "codex" ? ["--json"] : []),
  ]);
  if (result.status !== 0)
    return /not found|no mcp server|does not exist|not configured|unknown server/i.test(
      `${result.stdout}\n${result.stderr}`,
    )
      ? "missing"
      : "error";
  if (client === "codex") {
    try {
      const value: unknown = JSON.parse(result.stdout);
      if (!value || typeof value !== "object") return "error";
      const entry = value as Record<string, unknown>;
      if (!entry.transport || typeof entry.transport !== "object")
        return "error";
      const transport = entry.transport as Record<string, unknown>;
      return entry.enabled === true &&
        (entry.name === undefined || entry.name === MCP_SERVER_NAME) &&
        transport.type === "stdio" &&
        (transport.cwd === undefined || transport.cwd === null) &&
        (transport.env === undefined ||
          transport.env === null ||
          (typeof transport.env === "object" &&
            !Array.isArray(transport.env) &&
            Object.keys(transport.env).length === 0)) &&
        (transport.env_vars === undefined ||
          transport.env_vars === null ||
          (Array.isArray(transport.env_vars) &&
            transport.env_vars.length === 0))
        ? classify(
            (command, args) =>
              transport.command === command &&
              Array.isArray(transport.args) &&
              transport.args.length === args.length &&
              transport.args.every((arg, index) => arg === args[index]),
          )
        : "conflict";
    } catch {
      return "error";
    }
  }
  // Claude's get command is textual. Accept only unambiguous labelled fields,
  // never a path occurring in a heading, suffix, diagnostic or other command.
  const fields = new Map<string, string>();
  for (const line of result.stdout.split(/\r?\n/)) {
    if (/^\s*(Environment|Env|Cwd|Working directory):/i.test(line))
      return "conflict";
    const match = /^\s*(Type|Command|Args):\s*(.*?)\s*$/.exec(line);
    const name = match?.[1],
      value = match?.[2];
    if (name === undefined || value === undefined) continue;
    if (fields.has(name)) return "error";
    fields.set(name, value);
  }
  if (fields.get("Type") !== "stdio") return "conflict";
  const match = classify(
    (command, args) =>
      fields.get("Command") === command &&
      // Claude omits the Args line for a command without arguments.
      (fields.get("Args") ?? "") === args.join(" "),
  );
  // Joined text can confirm the displayed command but loses argument boundaries.
  return match === "current" && expected.args.some((arg) => /\s/.test(arg))
    ? "equivalent"
    : match;
}

function mcpCommand(paths: SetupPaths): { command: string; args: string[] } {
  const launcher =
    paths.platform === "win32"
      ? paths.mcpLauncher
      : join(paths.installDirectory, "bin", "latex-renderer-mcp");
  return paths.platform === "win32"
    ? { command: "cmd", args: ["/c", launcher] }
    : { command: launcher, args: [] };
}

// Registry access keeps %variables% and the value type, which
// SetEnvironmentVariable would replace with their current text.
function windowsUserPathScript(directory: string, change: string): string {
  // PowerShell also accepts typographic quotes as single quotes.
  const entry = `'${directory.replace(/['‘’‚‛]/g, "$&$&")}'`;
  return (
    "$ErrorActionPreference='Stop';" +
    "$k=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment',$true);" +
    "$t='String';if($k.GetValueNames() -contains 'Path'){$t=[string]$k.GetValueKind('Path')};" +
    "$p=[string]$k.GetValue('Path','','DoNotExpandEnvironmentNames');" +
    `$d=${entry};$own={$_.TrimEnd('\\') -ieq ${entry}.TrimEnd('\\') -or ($t -eq 'ExpandString' -and ` +
    "[Environment]::ExpandEnvironmentVariables($_).TrimEnd('\\') -ieq $d.TrimEnd('\\'))};" +
    "$e=@($p -split ';');$found=@($e|Where-Object $own).Count -gt 0;" +
    change +
    "$k.SetValue('Path',$n,$t);$k.Close();" +
    // Removing an unused variable tells other programs to read the values again.
    "[Environment]::SetEnvironmentVariable('LATEX_RENDERER_PATH_CHANGED',$null,'User');exit 10"
  );
}

function ensureWindowsUserPath(
  directory: string,
  runner: CommandRunner,
): "current" | "added" | "failed" {
  const script = windowsUserPathScript(
    directory,
    "if($found){exit 0};$n=$p+$(if($p -and !$p.EndsWith(';')){';'})+$d;",
  );
  const result = runner("powershell.exe", [
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    script,
  ]);
  return result.status === 0
    ? "current"
    : result.status === 10
      ? "added"
      : "failed";
}

function removeWindowsUserPath(directory: string, runner: CommandRunner): void {
  const script = windowsUserPathScript(
    directory,
    "if(!$found){exit 0};$n=@($e|Where-Object {!(&$own)}) -join ';';",
  );
  runner("powershell.exe", [
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    script,
  ]);
}

function inspectPathEnvironment(
  paths: SetupPaths,
  env: NodeJS.ProcessEnv,
): DiagnosticCheck {
  const delimiter = paths.platform === "win32" ? ";" : ":";
  const pathValue = env.PATH ?? env.Path ?? "";
  const entries = pathValue
    .split(delimiter)
    .filter(Boolean)
    .map((entry) => normalizePath(entry, paths.platform));
  const expected = normalizePath(paths.binDirectory, paths.platform);
  return entries.includes(expected)
    ? {
        id: "runtime.path",
        status: "pass",
        message: "Command directory is present in PATH",
        path: paths.binDirectory,
      }
    : {
        id: "runtime.path",
        status: "warn",
        message:
          "Command directory is not present in the current PATH; open a new terminal or add it",
        path: paths.binDirectory,
      };
}

function normalizePath(value: string, platform: SetupPlatform): string {
  const valueNormalized = (platform === "win32" ? win32 : posix).normalize(
      value,
    ),
    normalized = stripTrailingSeparators(valueNormalized);
  return platform === "win32" ? normalized.toLowerCase() : normalized;
}

function stripTrailingSeparators(value: string): string {
  let end = value.length;
  while (end > 0 && (value[end - 1] === "/" || value[end - 1] === "\\"))
    end -= 1;
  return value.slice(0, end);
}

function validateManifest(value: unknown): ClientManifest {
  if (
    !isRecord(value) ||
    typeof value.version !== "string" ||
    !RELEASE_VERSION_PATTERN.test(value.version) ||
    typeof value.archive !== "string" ||
    value.archive !== `latex-renderer-client-${value.version}.zip` ||
    typeof value.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(value.sha256) ||
    !Number.isSafeInteger(value.size) ||
    (value.size as number) <= 0 ||
    (value.size as number) > MAXIMUM_ARCHIVE_BYTES
  )
    throw new Error("Client manifest is invalid");
  return value as unknown as ClientManifest;
}

function verifyArchive(manifest: ClientManifest, archive: Buffer): void {
  if (archive.byteLength !== manifest.size)
    throw new Error("Client archive size verification failed");
  const digest = createHash("sha256").update(archive).digest("hex");
  if (digest !== manifest.sha256)
    throw new Error("Client archive SHA-256 verification failed");
}

function validateEntryName(name: string, seen: Set<string>): void {
  if (
    !name.startsWith(`${PAYLOAD_NAME}/`) ||
    name.includes("\\") ||
    name.includes("\0") ||
    name.split("/").some((part) => part === "" || part === "." || part === "..")
  )
    throw new Error(`Unsafe client archive entry: ${name}`);
  if (seen.has(name))
    throw new Error(`Duplicate client archive entry: ${name}`);
  seen.add(name);
}

function findEndOfCentralDirectory(bytes: Buffer): number {
  const minimum = Math.max(0, bytes.length - 65_557);
  for (let offset = bytes.length - 22; offset >= minimum; offset--) {
    if (
      bytes.readUInt32LE(offset) === 0x06054b50 &&
      offset + 22 + bytes.readUInt16LE(offset + 20) === bytes.length
    )
      return offset;
  }
  throw new Error("Client archive end record was not found");
}

function validateTarget(
  value: string,
  name: string,
): asserts value is SkillTarget {
  if (!isTarget(value))
    throw new Error(`${name} must be both, codex, claude, or none`);
}

function isTarget(value: unknown): value is SkillTarget {
  return (
    value === "both" ||
    value === "codex" ||
    value === "claude" ||
    value === "none"
  );
}

export { selectedTargets };

function selectedTargets(target: SkillTarget): ("codex" | "claude")[] {
  if (target === "both") return ["codex", "claude"];
  if (target === "none") return [];
  return [target];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}

async function payloadIsComplete(
  root: string,
  platform: SetupPlatform,
): Promise<boolean> {
  return (
    (await isFile(join(root, "app", "latex-render.cjs"))) &&
    (await isFile(join(root, "app", "latex-renderer-mcp.cjs"))) &&
    (await isFile(join(root, "skill", "scripts", "install-skill.mjs"))) &&
    (platform === "win32"
      ? await windowsPayloadLauncherIsComplete(root)
      : await isFile(join(root, "bin", "latex-render")))
  );
}

async function windowsPayloadLauncherIsComplete(
  root: string,
): Promise<boolean> {
  const launcher = join(root, "bin", "latex-render.cmd");
  return (
    (await isFile(launcher)) &&
    ((await isFile(join(root, "app", "win.cjs"))) ||
      !(await readFile(launcher, "utf8")).includes("win.cjs"))
  );
}

async function isFile(item: string): Promise<boolean> {
  return (await lstat(item).catch(() => undefined))?.isFile() === true;
}

async function isDirectory(item: string): Promise<boolean> {
  return (await lstat(item).catch(() => undefined))?.isDirectory() === true;
}

async function directoriesEqual(left: string, right: string): Promise<boolean> {
  if (!(await isDirectory(left)) || !(await isDirectory(right))) return false;
  return (await directoryDigest(left)) === (await directoryDigest(right));
}

async function directoryDigest(root: string): Promise<string> {
  const hash = createHash("sha256");
  for (const item of await walkDirectory(root)) {
    hash.update(relative(root, item.path).replaceAll("\\", "/"));
    hash.update("\0");
    hash.update(item.type);
    hash.update("\0");
    if (item.type === "file") hash.update(await readFile(item.path));
    else if (item.type === "symlink") hash.update(await readlink(item.path));
    hash.update("\0");
  }
  return hash.digest("hex");
}

async function walkDirectory(
  directory: string,
): Promise<
  { path: string; type: "directory" | "file" | "symlink" | "special" }[]
> {
  const result: {
    path: string;
    type: "directory" | "file" | "symlink" | "special";
  }[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const item = join(directory, entry.name);
    if (entry.isDirectory()) {
      result.push({ path: item, type: "directory" });
      result.push(...(await walkDirectory(item)));
    } else if (entry.isFile()) result.push({ path: item, type: "file" });
    else if (entry.isSymbolicLink())
      result.push({ path: item, type: "symlink" });
    else result.push({ path: item, type: "special" });
  }
  return result.sort((left, right) => left.path.localeCompare(right.path));
}

async function exists(item: string): Promise<boolean> {
  return (await lstat(item).catch(() => undefined)) !== undefined;
}

async function removeIfEmpty(directory: string): Promise<void> {
  // Leave a directory with other files alone, also under a read-only parent.
  const entries = await readdir(directory).catch(() => undefined);
  if (entries?.length !== 0) return;
  await rmdir(directory).catch((error: unknown) => {
    if (
      !["ENOENT", "ENOTDIR", "ENOTEMPTY", "EEXIST"].includes(
        (error as NodeJS.ErrnoException).code ?? "",
      )
    )
      throw error;
  });
}

function timestamp(): string {
  return new Date().toISOString().replaceAll(/[-:.TZ]/g, "");
}

export { setupDiagnosticCatalog } from "./user-diagnostics.js";
