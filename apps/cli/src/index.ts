#!/usr/bin/env node
import { operationMessages } from "@latex-renderer/shared/ai-messages";
import {
  documentExamples,
  documentHelp,
  localized,
  configureDocumentHelp,
  documentDiagnostic as humanDiagnostic,
  parserOutput,
  humanLine,
  recoveryLabels,
} from "./terminal.js";
import {
  cliCatalog,
  humanText,
  humanJobStatus,
  humanResourceWait,
} from "./messages.js";
import { fileOptions, reviewFiles, type FileOptions } from "./preflight.js";
import { connectionMenu } from "./connection-menu.js";
import { clientMenu } from "./menu.js";
import { menuText } from "./menu-messages.js";
import { structureCheckLines } from "./menu-results.js";
import { menuTerminal, terminalText, writeMenuLine } from "./menu-terminal.js";
import {
  authoringError,
  registerAuthoring,
  registerJobReads,
} from "./authoring.js";
import { Writable } from "node:stream";
import { spawnSync } from "node:child_process";
import { existsSync, openAsBlob } from "node:fs";
import { writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { RendererClient } from "@latex-renderer/api-client";
import {
  sourceSearchNotice,
  terminalDisplayLocale,
} from "@latex-renderer/shared/locale";
import {
  renderFailureRecovery,
  jobStatuses,
  type JobStatus,
  quotaDiagnostic,
  renderRecoveryMessage,
  compileProjectPdf,
  downloadJobArtifacts,
  downloadJobBundle,
  openLocalTarget,
  planProjectRevisionCleanup,
  getJob,
  renderProject,
  renderEngineSchema,
  renderSource,
  saveJobSource,
  saveRevisionSource,
  saveSourceDownload,
  requestJobAction,
  retryJob,
  retrySvgJob,
  submitProjectRevisionRender,
  uploadProjectSource,
  withClientOperationDeadline,
  type ClientCoreEvent,
  type RenderProjectResult,
  type RenderEngine,
  previewResolutionModes,
} from "@latex-renderer/client-core";
import { stripVTControlCharacters } from "node:util";
import {
  AppError,
  CLIENT_VERSION,
  pageSize,
  clientRendererBaseUrl,
  publicPreviewErrorDetails,
  reportedConnectionCause,
} from "@latex-renderer/shared";
import {
  DEFAULT_DISTRIBUTION_URI,
  clientConnections,
  configurePackageIntegrations,
  doctorSetup,
  fetchDistribution,
  inspectSetup,
  installDistribution,
  removeSetup,
  repairSetup,
  type McpTarget,
  type SetupStatus,
  type SkillTarget,
  type SystemClientPackage,
} from "@latex-renderer/setup-core";
import { createSetupWebActions, runSetupWeb } from "@latex-renderer/setup-web";
import { Command, CommanderError, Option } from "commander";

const quietWriter = new Writable({
  write(_chunk, _encoding, callback) {
    callback();
  },
});

// Both names accept the same commands. Only n624-latex opens the settings page
// for a plain `setup` in a terminal; scripts rely on latex-render updating.
const publicCommand = process.env.N624_LATEX_COMMAND === "1";
const commandName = "n624-latex";
const idempotencyKeyHelp = humanText("idempotencyKeyHelp");
const packageManager = (["apt", "winget", "homebrew"] as const).find(
  (manager) => manager === process.env.N624_LATEX_PACKAGE,
);

function packageManagedError(): AppError {
  return new AppError(
    packageManager === "apt" ? "APT_MANAGED_CLIENT" : "PACKAGE_MANAGED_CLIENT",
    `Manage the installed client with ${packageManager === "apt" ? "APT" : packageManager === "winget" ? "WinGet" : "Homebrew"} (n624-latex)`,
    400,
  );
}

const program = new Command()
  .exitOverride()
  .configureOutput({
    writeErr: (value) => {
      if (!requestedJsonMode() && !menuSession)
        process.stderr.write(parserOutput(value));
    },
  })
  .name(commandName)
  .version(CLIENT_VERSION)
  .option("--json", humanText("writeOneStructuredJsonResultTo"))
  .option("--profile <name>", menuText.connection);

program.addHelpText("after", () =>
  documentExamples(
    `\n${humanText("compileADocumentN624LatexMain")}\nLocal MCP (stdio)  n624-latex mcp\n  codex mcp add latex-renderer -- n624-latex mcp\n  claude mcp add --scope user latex-renderer -- n624-latex mcp`,
  ),
);
const compile = (name: string, engine?: RenderEngine) =>
  fileOptions(program.command(name, { hidden: engine === undefined }))
    .description(humanText("compileATexDocumentWithThis"))
    .argument("<file>")
    .option("--font <id>", humanText("selectFont"), selectFont)
    .option("-o, --output <file>", humanText("writeThePdfToThisPath"))
    .action(
      async (
        input: string,
        options: FileOptions & { output?: string; font?: string[] },
      ) => {
        const result = await runLocalRenderOperation(
          async (signal, remainingMs) => {
            let client: RendererClient;
            try {
              client = await configuredClient();
            } catch (error) {
              if (
                (error as NodeJS.ErrnoException).code === "ENOENT" ||
                (error as NodeJS.ErrnoException).code === "CREDENTIAL_NOT_FOUND"
              )
                throw new AppError(
                  "CREDENTIAL_REQUIRED",
                  "Run n624-latex setup to configure the renderer client",
                  401,
                );
              throw error;
            }
            return compileProjectPdf(client, input, {
              ...options,
              reviewFiles: reviewFiles(
                options,
                menuSession ? menuTerminal : undefined,
                isJsonMode(),
              ),
              fontIds: options.font,
              engine,
              signal,
              remainingMs,
            });
          },
        );
        const warningCounts = result.diagnostics && {
          warnings: result.diagnostics.warnings.length,
          earlierWarningsOmitted: result.diagnostics.earlierWarningsOmitted,
        };
        showWarningCounts(warningCounts);
        if (menuSession) {
          menuSession.result = result;
          if (result.pdf !== undefined) printLine(result.pdf);
          return;
        }
        if (result.pdf !== undefined) {
          emitSuccess(
            "compile",
            {
              jobId: result.job.id,
              pdf: result.pdf,
              ...(warningCounts &&
                (warningCounts.warnings ||
                  warningCounts.earlierWarningsOmitted) && { warningCounts }),
            },
            () => printLine(`${result.pdf}`),
          );
          return;
        }
        const error = {
          code: result.job.errorCode ?? "RENDER_FAILED",
          message:
            result.job.errorMessage ?? `Render ended with ${result.job.status}`,
        };
        if (isJsonMode())
          writeJson({ success: false, command: "compile", result, error });
        else {
          const diagnostic = (value: string) =>
            stripVTControlCharacters(value)
              .replaceAll(/\s+/g, " ")
              .slice(0, 500);
          const message = humanDiagnostic(
            result.job.errorMessage ??
              humanText("renderEnded", {
                status: humanJobStatus(result.job.status),
              }),
          );
          process.stderr.write(`${diagnostic(message)} (${result.job.id})\n`);
          for (const item of result.diagnostics?.errors.slice(0, 10) ?? []) {
            if (
              message ===
              `${item.file}${item.line === null ? "" : `:${item.line}`}: ${item.message}`
            )
              continue;
            process.stderr.write(
              `${diagnostic(item.file)}${item.line === null ? "" : `:${item.line}`}: ${diagnostic(item.message)}\n`,
            );
          }
        }
        process.exitCode = 2;
      },
    );
compile("compile");
for (const engine of renderEngineSchema.options) compile(engine, engine);

const auth = program.command("auth");
const authLogin = auth
  .command("login")
  .requiredOption("--api-key-stdin")
  .option("--url <url>");
authLogin.action(async (options: { url?: string }) => {
  const secret = (await readStdin()).trim();
  if (!/^lrk_[a-f0-9]{32}_[A-Za-z0-9_-]{43}$/.test(secret))
    throw new AppError("INVALID_API_KEY", "Input is not a render API key", 400);
  await saveConnectionCredential(secret, options.url);
  emitSuccess("auth.login", { stored: true }, () => {
    process.stdout.write(humanText("credentialStored") + "\n");
  });
});

auth.command("status").action(async () => {
  try {
    const { origin, credentialSource, name } =
      await clientConnections().resolve(activeProfile());
    const environmentVariable = "LATEX_RENDER_API_KEY";
    const result = {
      configured: true,
      origin,
      credentialSource,
      ...(credentialSource === "profile"
        ? { profile: name }
        : { environmentVariable }),
    };
    emitSuccess("auth.status", result, () => {
      process.stdout.write(
        humanText("credentialIsConfigured") +
          "\n" +
          humanConnectionStatus(origin, name ?? environmentVariable),
      );
    });
  } catch (error) {
    if (!(error instanceof AppError) || error.code !== "CREDENTIAL_NOT_FOUND")
      throw error;
    const parsed = URL.parse(clientRendererBaseUrl(process.env));
    const origin =
      parsed && ["https:", "http:"].includes(parsed.protocol)
        ? parsed.origin
        : null;
    const result = { configured: false, origin, credentialSource: "none" };
    if (isJsonMode())
      writeJson({
        success: false,
        command: "auth.status",
        error: normalizeError(error),
        result,
      });
    else
      process.stderr.write(
        `${commandName}: ${humanDiagnostic(error.message)}\n` +
          humanConnectionStatus(origin, humanText("noCredentialSource")),
      );
    process.exitCode = 1;
  }
});

function humanConnectionStatus(origin: string | null, source: string): string {
  return (
    humanText("connectionStatus", { origin: origin ?? "—", source }) + "\n"
  );
}

auth
  .command("logout")
  .description(humanText("removeSelectedProfile"))
  .option("--remove-legacy", humanText("removeLegacy"))
  .action(async (options: { removeLegacy?: boolean }) => {
    const outcome = await clientConnections().logout(
      activeProfile(),
      options.removeLegacy ? "both" : "profile",
    );
    const { result } = outcome;
    const { profileRemoved, legacyRemoved, legacyCredentialPath } = result;
    const report = (output: NodeJS.WritableStream) => {
      if (profileRemoved) output.write(humanText("profileRemoved") + "\n");
      if (legacyRemoved) output.write(humanText("credentialRemoved") + "\n");
      if (result.removed && !profileRemoved && !legacyRemoved)
        output.write(humanText("noProfileSelected") + "\n");
      if (legacyCredentialPath)
        output.write(
          humanText("legacyRemains", { path: legacyCredentialPath }) + "\n",
        );
    };
    if ("error" in outcome) {
      if (!isJsonMode()) {
        report(process.stderr);
        throw outcome.error;
      }
      writeJson({
        success: false,
        command: "auth.logout",
        error: normalizeError(outcome.error),
        result,
      });
      process.exitCode = 1;
      return;
    }
    emitSuccess("auth.logout", result, () => report(process.stdout));
  });

const connection = program
  .command("connection")
  .description(humanText("manageConnections"));
connection.action(async () => {
  if (isJsonMode())
    throw new AppError(
      "CLI_USAGE_ERROR",
      "Choose a connection subcommand for JSON output",
      400,
    );
  await connectionMenu();
});
connection.command("list").action(async () => {
  const connections = await clientConnections().list();
  emitSuccess("connection.list", { connections }, () => {
    for (const item of connections)
      process.stdout.write(
        `${item.default ? "*" : " "} ${item.name}  ${item.origin}\n`,
      );
  });
});
connection
  .command("add")
  .argument("<name>")
  .argument("<url>")
  .requiredOption("--api-key-stdin")
  .action(async (name: string, url: string) => {
    await clientConnections().save(name, url, (await readStdin()).trim());
    emitSuccess("connection.add", { name }, () =>
      process.stdout.write(humanText("credentialStored") + "\n"),
    );
  });
connection
  .command("use")
  .argument("<name>")
  .action(async (name: string) => {
    await clientConnections().select(name);
    emitSuccess("connection.use", { name }, () =>
      process.stdout.write(name + "\n"),
    );
  });
connection
  .command("remove")
  .argument("<name>")
  .requiredOption("--yes")
  .action(async (name: string) => {
    await clientConnections().remove(name);
    emitSuccess("connection.remove", { name }, () =>
      process.stdout.write(humanText("credentialRemoved") + "\n"),
    );
  });
connection
  .command("migrate")
  .argument("<name>")
  .argument("<url>")
  .requiredOption("--confirm-origin")
  .action(async (name: string, url: string) => {
    await clientConnections().migrate(name, url);
    emitSuccess("connection.migrate", { name }, () =>
      process.stdout.write(humanText("credentialStored") + "\n"),
    );
  });

interface SetupCommandOptions {
  baseUri?: string;
  installDirectory?: string;
  binDirectory?: string;
  skillTarget?: SkillTarget;
  mcpTarget?: McpTarget;
  apiKeyStdin?: boolean;
  keepCredential?: boolean;
  keepSkills?: boolean;
  gui?: boolean;
}

const setup = program
  .command("setup")
  .description(humanText("installOrUpdateTheManagedCross"))
  .option("--base-uri <url>", humanText("clientDistributionBaseUrl"))
  .option(
    "--install-directory <path>",
    humanText("managedInstallationDirectory"),
  )
  .option("--bin-directory <path>", humanText("commandLauncherDirectory"))
  .option("--skill-target <target>", "both, codex, claude, or none")
  .option("--mcp-target <target>", "both, codex, claude, or none")
  .option("--api-key-stdin", humanText("storeARenderApiKeyRead"))
  .option("--gui", humanText("openTheLoopbackOnlyLocalSetup"))
  .action(async (options: SetupCommandOptions) => {
    if (
      packageManager &&
      options.apiKeyStdin === true &&
      options.gui !== true
    ) {
      await saveConnectionCredential((await readStdin()).trim());
      emitSuccess("setup", { configured: true }, () =>
        process.stdout.write(humanText("credentialStored") + "\n"),
      );
      return;
    }
    const interactiveDefault =
      publicCommand &&
      process.stdin.isTTY &&
      !isJsonMode() &&
      Object.keys(options).length === 0;
    if (
      options.gui === true ||
      (packageManager && !isJsonMode()) ||
      interactiveDefault
    ) {
      if (isJsonMode())
        throw new AppError(
          "INTERACTIVE_JSON_CONFLICT",
          "setup --gui cannot be combined with --json",
          400,
        );
      if (options.apiKeyStdin === true)
        throw new AppError(
          "INTERACTIVE_STDIN_CONFLICT",
          "setup --gui cannot be combined with --api-key-stdin",
          400,
        );
      const core = setupCoreOptions(options);
      const webOptions = {
        ...core,
        distributionBaseUri: options.baseUri ?? DEFAULT_DISTRIBUTION_URI,
        profile: activeProfile(),
      };
      if (packageManager) {
        const actions = createSetupWebActions(webOptions);
        actions.update = () => Promise.reject(packageManagedError());
        actions.repair = (targets) =>
          packageManager === "apt" || !core.systemPackage
            ? Promise.reject(packageManagedError())
            : configurePackageIntegrations({
                ...core,
                systemPackage: core.systemPackage,
                ...targets,
                output: quietWriter,
                warning: quietWriter,
              });
        await runSetupWeb({ ...webOptions, actions, packageManager });
      } else await runSetupWeb(webOptions);
      return;
    }
    if (packageManager) throw packageManagedError();
    const distribution = await fetchDistribution({
      baseUri: options.baseUri ?? DEFAULT_DISTRIBUTION_URI,
    });
    const result = await installDistribution({
      ...distribution,
      ...setupCoreOptions(options),
      skillTarget: parseTarget(options.skillTarget ?? "both", "skill target"),
      mcpTarget: parseTarget(options.mcpTarget ?? "both", "MCP target"),
      ...(isJsonMode() ? { output: quietWriter, warning: quietWriter } : {}),
    });
    if (options.apiKeyStdin === true)
      await saveConnectionCredential((await readStdin()).trim());
    emitSuccess("setup", result, () => {
      process.stdout.write(
        `Setup ${result.action}: ${result.installDirectory} (${result.version})\n`,
      );
      printSetupStatus(result.status);
    });
  });

setup
  .command("integrations")
  .option("--mcp-target <target>", humanText("mcpTarget"))
  .option("--skill-target <target>", humanText("skillTarget"))
  .description(humanText("configureAiIntegrationsForAWinget"))
  .action(async (options: SetupCommandOptions) => {
    const merged = setupSubcommandOptions(options);
    const core = setupCoreOptions(merged);
    if (!core.systemPackage || packageManager === "apt")
      throw new AppError(
        "DESKTOP_PACKAGE_REQUIRED",
        "This command is for WinGet or Homebrew installations",
        400,
      );
    const result = await configurePackageIntegrations({
      ...core,
      systemPackage: core.systemPackage,
      skillTarget: parseTarget(merged.skillTarget ?? "both", "skill target"),
      mcpTarget: parseTarget(merged.mcpTarget ?? "both", "MCP target"),
      ...(isJsonMode() || menuSession
        ? { output: quietWriter, warning: quietWriter }
        : {}),
    });
    emitSuccess("setup.integrations", result, () => {
      for (const item of result.repaired)
        process.stdout.write(
          humanText("configuredIntegration", { item }) + "\n",
        );
      for (const item of result.preserved)
        process.stdout.write(
          humanText("preservedIntegration", { item }) + "\n",
        );
    });
  });

setup
  .command("status")
  .description(humanText("inspectTheManagedClientWithoutChanging"))
  .action(async (options: SetupCommandOptions) => {
    const result = await inspectSetup({
      ...setupCoreOptions(setupSubcommandOptions(options)),
      profile: activeProfile(),
    });
    emitSuccess("setup.status", result, () => printSetupStatus(result));
    if (result.status !== "healthy") process.exitCode = 2;
  });

setup
  .command("repair")
  .option("--mcp-target <target>", humanText("mcpTarget"))
  .option("--skill-target <target>", humanText("skillTarget"))
  .description(humanText("repairOnlySettingsOwnedByThis"))
  .action(async (options: SetupCommandOptions) => {
    if (packageManager) throw packageManagedError();
    const merged = setupSubcommandOptions(options);
    const result = await repairSetup({
      ...setupCoreOptions(merged),
      ...(merged.skillTarget
        ? { skillTarget: parseTarget(merged.skillTarget, "skill target") }
        : {}),
      ...(merged.mcpTarget
        ? { mcpTarget: parseTarget(merged.mcpTarget, "MCP target") }
        : {}),
      ...(isJsonMode() || menuSession
        ? { output: quietWriter, warning: quietWriter }
        : {}),
    });
    if (merged.apiKeyStdin === true)
      await saveConnectionCredential((await readStdin()).trim());
    emitSuccess("setup.repair", result, () => {
      process.stdout.write(
        humanText("repairedItems", { count: result.repaired.length }) + "\n",
      );
      if (result.preserved.length > 0)
        process.stdout.write(
          humanText("preservedItems", { count: result.preserved.length }) +
            "\n",
        );
      printSetupStatus(result.status);
    });
  });

setup
  .command("remove")
  .description(humanText("removeTheManagedClientAndOwned"))
  .requiredOption("--yes", humanText("confirmRemoval"))
  .option("--keep-credential", humanText("keepTheStoredRenderApiKey"))
  .option("--keep-skills", humanText("keepInstalledCodexAndClaudeSkills"))
  .action(async (options: SetupCommandOptions) => {
    if (packageManager) throw packageManagedError();
    const merged = setupSubcommandOptions(options);
    const result = await removeSetup({
      ...setupCoreOptions(merged),
      keepCredential: merged.keepCredential === true,
      keepSkills: merged.keepSkills === true,
      ...(isJsonMode() || menuSession
        ? { output: quietWriter, warning: quietWriter }
        : {}),
    });
    emitSuccess("setup.remove", result, () => {
      if (!result.removed)
        process.stdout.write(humanText("managedClientIsNotInstalled") + "\n");
      if (result.preserved.length > 0)
        process.stdout.write(
          humanText("preservedItems", { count: result.preserved.length }) +
            "\n",
        );
    });
  });

program
  .command("doctor")
  .description(humanText("diagnoseRuntimeInstallationCredentialSkillAnd"))
  .option(
    "--install-directory <path>",
    humanText("managedInstallationDirectory"),
  )
  .option("--bin-directory <path>", humanText("commandLauncherDirectory"))
  .action(async (options: SetupCommandOptions) => {
    const result = await doctorSetup({
      ...setupCoreOptions(options),
      profile: activeProfile(),
    });
    emitSuccess("doctor", result, () => printSetupStatus(result));
    if (result.status !== "healthy") process.exitCode = 2;
  });

function selectFont(id: string, ids: string[] = []) {
  if (!/^font_[a-f0-9]{32}$/.test(id))
    throw new AppError("FONT_NOT_FOUND", humanText("fontMissing"), 400);
  if (ids.length >= 16)
    throw new AppError("FONT_LIMIT", humanText("fontLimit"), 400);
  if (ids.includes(id))
    throw new AppError("FONT_CONFLICT", humanText("fontConflict"), 400);
  return [...ids, id];
}

const fonts = program.command("fonts").description(humanText("manageFonts"));
function invalidFontSample(): never {
  throw new AppError(
    "CLI_USAGE_ERROR",
    `--characters — ${humanText("fontSample")}`,
    400,
  );
}

function explainFontCheck(
  report: Awaited<ReturnType<RendererClient["checkFonts"]>>,
  sampled: boolean,
) {
  if (!report.diagnosis) {
    process.stderr.write(humanText("fontNoDiagnosis") + "\n");
    return;
  }
  report.diagnosis.items.forEach(({ state, guidance }, index) => {
    if (state !== "tex_environment") return;
    const hint =
      guidance?.action === "tex_environment" ? ` (${guidance.packageId})` : "";
    process.stderr.write(
      `diagnosis.items[${index}]${hint} — ${humanText("fontTexAdvice")}\n`,
    );
  });
  if (sampled) process.stderr.write(humanText("fontCoverage") + "\n");
}

function fontResult(action: string, result: unknown, explain?: () => void) {
  emitSuccess("fonts." + action, result, () => {
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    explain?.();
  });
}
fonts
  .command("check")
  .description(humanText("checkFonts"))
  .argument("<source-project-or-job>")
  .argument("[revision]")
  .option("--diagnosis", humanText("fontDiagnosis"))
  .option(
    "--characters <text>",
    humanText("fontSample"),
    (value: string, previous?: string) => {
      if (previous !== undefined || !value.length || value.length > 32)
        invalidFontSample();
      return value;
    },
  )
  .option("--entrypoint <path>", humanText("texEntrypoint"))
  .addOption(
    new Option(
      "--engine <engine>",
      humanText("compileATexDocumentWithThis"),
    ).choices(renderEngineSchema.options),
  )
  .option("--font <id>", humanText("selectFont"), selectFont)
  .action(
    async (
      id: string,
      revisionId: string | undefined,
      options: {
        entrypoint?: string;
        engine?: string;
        font?: string[];
        diagnosis?: boolean;
        characters?: string;
      },
    ) => {
      const sourceOptions =
        options.engine !== undefined ||
        options.entrypoint !== undefined ||
        options.font !== undefined;
      if (/^job_[a-f0-9]{32}$/.test(id)) {
        if (
          revisionId !== undefined ||
          sourceOptions ||
          options.diagnosis ||
          options.characters !== undefined
        )
          throw new AppError("CLI_USAGE_ERROR", humanText("fontJobOnly"), 400);
        const result = await (
          await configuredClient()
        ).runAuthoringOperation("get_render_diagnostics", {
          jobId: id,
          limit: 25,
        });
        return fontResult("check", result);
      }
      if (revisionId !== undefined && sourceOptions)
        throw new AppError("FONT_REVISION", humanText("fontSourceOnly"), 400);
      const { characters, diagnosis } = options;
      if (characters !== undefined && !diagnosis) invalidFontSample();
      if (
        (id.startsWith("project_") && !revisionId) ||
        (id.startsWith("source_") && revisionId !== undefined)
      )
        throw new AppError(
          "CLI_USAGE_ERROR",
          `${humanText("checkFonts")} — fonts check <sourceId> | fonts check <projectId> <revisionId>`,
          400,
        );
      const input =
        revisionId !== undefined
          ? { projectId: id, revisionId }
          : {
              sourceId: id,
              entrypoint: options.entrypoint ?? "main.tex",
              engine: renderEngineSchema.parse(options.engine ?? "lualatex"),
              fontIds: options.font,
            };
      const report = await (
        await configuredClient()
      ).checkFonts(
        diagnosis
          ? {
              ...input,
              diagnosis: characters === undefined ? {} : { characters },
            }
          : input,
      );
      fontResult(
        "check",
        report,
        diagnosis
          ? () => explainFontCheck(report, characters !== undefined)
          : undefined,
      );
    },
  );
fonts
  .command("import")
  .description(humanText("importFonts"))
  .argument("<file>")
  .action(async (path: string) => {
    const result = await runLocalRenderOperation(async (signal) =>
      (await configuredClient()).importFonts(await openAsBlob(path), signal),
    );
    fontResult("import", result);
  });
fonts
  .command("export")
  .description(humanText("exportFonts"))
  .argument("<file>")
  .argument("<ids...>")
  .action(async (path: string, ids: string[]) => {
    const data = await runLocalRenderOperation(async (signal) =>
      (await configuredClient()).exportFonts(ids, signal),
    );
    try {
      await writeFile(path, data, { flag: "wx", mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST")
        throw new AppError("OUTPUT_CONFLICT", humanText("fileExists"), 409);
      throw error;
    }
    fontResult("export", { path, bytes: data.length });
  });
fonts
  .command("diagnose")
  .description(humanText("diagnoseFonts"))
  .option("--repair <plan>", humanText("repairFonts"))
  .action(async (options: { repair?: string }) =>
    fontResult(
      "diagnose",
      await (await configuredClient()).diagnoseFonts(options.repair),
    ),
  );
fonts
  .command("upload")
  .description(humanText("uploadFont"))
  .argument("<file>")
  .requiredOption("--font-version <version>")
  .requiredOption("--license-name <name>")
  .requiredOption("--license-file <path>")
  .action(
    async (
      path: string,
      options: {
        fontVersion: string;
        licenseName: string;
        licenseFile: string;
      },
    ) => {
      const result = await runLocalRenderOperation(async (signal) => {
        const client = await configuredClient();
        const license = await openAsBlob(options.licenseFile);
        if (license.size > 65536)
          throw new AppError(
            "FONT_DECLARATION",
            humanText("fontDeclaration"),
            400,
          );
        const contents = await license.arrayBuffer();
        let licenseText: string;
        try {
          licenseText = new TextDecoder("utf8", { fatal: true }).decode(
            contents,
          );
        } catch {
          throw new AppError(
            "FONT_DECLARATION",
            humanText("fontDeclaration"),
            400,
          );
        }
        const file = await openAsBlob(path);
        if (file.size > 32 * 1024 ** 2)
          throw new AppError("FONT_TOO_LARGE", humanText("fontSize"), 413);
        return client.uploadFont(
          {
            filename: basename(path),
            version: options.fontVersion,
            licenseName: options.licenseName,
            licenseText,
          },
          file,
          signal,
        );
      });
      fontResult("upload", result);
    },
  );
fonts
  .command("list")
  .description(humanText("listFonts"))
  .option("--cursor <cursor>")
  .option("--page-size <count>", "1–50")
  .action(async (options: { cursor?: string; pageSize?: string }) =>
    fontResult(
      "list",
      await (
        await configuredClient()
      ).listFonts(
        options.cursor,
        undefined,
        options.pageSize === undefined ? undefined : Number(options.pageSize),
      ),
    ),
  );
fonts
  .command("show")
  .description(humanText("showFont"))
  .argument("<id>")
  .action(async (id: string) =>
    fontResult("show", await (await configuredClient()).showFont(id)),
  );
for (const [action, label] of [
  ["share", "shareFont"],
  ["disable", "disableFont"],
  ["delete", "deleteFont"],
] as const) {
  const command = fonts
    .command(action)
    .description(humanText(label))
    .argument("<id>");
  if (action !== "disable") command.requiredOption("--yes", humanText(label));
  command.action(async (id: string) =>
    fontResult(action, await (await configuredClient()).changeFont(id, action)),
  );
}

const engineOption = () =>
  new Option("--engine <engine>", menuText.engine).choices(
    renderEngineSchema.options,
  );
fileOptions(program.command("render"))
  .addOption(engineOption())
  .option("--font <id>", humanText("selectFont"), selectFont)
  .argument("[path]", humanText("projectDirectoryOrZip"))
  .option("--source <id>", humanText("reuseAnUploadedSource"))
  .option("--idempotency-key <key>", idempotencyKeyHelp)
  .option("--entrypoint <path>", humanText("texEntrypoint"), "main.tex")
  .option("--output <directory>", humanText("outputDirectory"))
  .option("--svg", humanText("alsoExportEachOutermostMathAnd"))
  .option("--open", humanText("openThePdfAfterSuccess"))
  .action(
    async (
      path: string | undefined,
      options: FileOptions & {
        open?: boolean;
        svg?: boolean;
        source?: string;
        font?: string[];
        engine?: RenderEngine;
        idempotencyKey?: string;
        entrypoint: string;
        output?: string;
      },
    ) => {
      if (options.source !== undefined && path !== undefined)
        throw new AppError(
          "CLI_USAGE_ERROR",
          "Specify either a project path or --source, not both",
          400,
        );
      if (
        options.source !== undefined &&
        (options.checkFiles || options.addFile)
      )
        throw new AppError(
          "CLI_USAGE_ERROR",
          humanText("invalidAuthoringInput"),
          400,
        );
      const renderOptions = {
          engine: options.engine,
          fontIds: options.font,
          entrypoint: options.entrypoint,
          idempotencyKey: options.idempotencyKey,
          outputs:
            options.svg === true
              ? (["pdf", "svg"] as const)
              : (["pdf"] as const),
          ...(options.output === undefined
            ? {}
            : { outputDirectory: options.output }),
          ...(isJsonMode() ? {} : { onEvent: humanRenderEvent }),
        },
        result = await runLocalRenderOperation(async (signal, remainingMs) => {
          const client = await configuredClient();
          return options.source === undefined
            ? renderProject(client, path ?? ".", {
                reviewFiles: reviewFiles(
                  options,
                  menuSession ? menuTerminal : undefined,
                  isJsonMode(),
                ),
                ...renderOptions,
                signal,
                remainingMs,
              })
            : renderSource(client, options.source, {
                ...renderOptions,
                signal,
                remainingMs,
              });
        });
      showWarningCounts(result.artifacts.warningCounts);
      const pdf = result.artifacts.pdf;
      if (
        options.open === true &&
        pdf !== undefined &&
        !(await openLocalTarget(pdf))
      )
        process.stderr.write(humanText("pdfWasSavedButOpeningIt") + "\n");
      if (result.job.status === "succeeded") {
        emitSuccess("render", result, () => {
          if (menuSession)
            printLine(
              humanText("downloadComplete", {
                directory: result.outputDirectory,
              }),
            );
        });
        return;
      }
      emitRenderFailure(result);
      process.exitCode = 2;
    },
  );

const sources = program.command("source");
sources
  .command("upload")
  .argument("<path>", humanText("projectDirectoryOrZip"))
  .action(async (path: string) => {
    const result = await runLocalRenderOperation(async (signal) =>
      uploadProjectSource(await configuredClient(), path, {
        signal,
        ...(isJsonMode() ? {} : { onEvent: humanRenderEvent }),
      }),
    );
    emitSuccess("source.upload", result, () => {
      printLine(
        humanText(result.uploadRequired ? "inputUploaded" : "inputReused", {
          id: result.sourceId,
        }),
      );
    });
  });

sources
  .command("list")
  .description(documentHelp.listOneOffSources)
  .option("--file-name <text>", documentHelp.sourceFileName)
  .option("--project <text>", documentHelp.sourceProject)
  .option("--date <YYYY-MM-DD>", documentHelp.sourceDate)
  .option("--created-from <UTC>", humanText("sourceFrom"))
  .option("--created-before <UTC>", humanText("sourceBefore"))
  .option("--cursor <cursor>", documentHelp.cursor)
  .action(
    async (options: {
      cursor?: string;
      fileName?: string;
      project?: string;
      date?: string;
      createdFrom?: string;
      createdBefore?: string;
    }) => {
      const result = await (await configuredClient()).listSources(options);
      emitSuccess("source.list", result, () => {
        printData(result);
        const notice = sourceSearchNotice(
          terminalDisplayLocale(process.env),
          result.skippedFileNameCount,
        );
        if (notice) printLine(notice);
      });
    },
  );
sources
  .command("get")
  .description(humanText("showOneOffSource"))
  .argument("<id>")
  .action(async (id: string) => {
    const source = await (await configuredClient()).getSource(id);
    emitSuccess("source.get", source, () => printData(source));
  });
sources
  .command("download")
  .description(humanText("downloadOneOffSource"))
  .argument("<id>")
  .option("--file <path>", humanText("downloadOneSourceFile"))
  .option("--output <directory>", humanText("outputDirectory"), ".render")
  .action(async (id: string, options: { file?: string; output: string }) => {
    const result = await runLocalRenderOperation(async (signal) =>
      saveSourceDownload(
        await configuredClient(),
        {
          sourceId: id,
          ...(options.file === undefined ? {} : { path: options.file }),
        },
        options.output,
        { signal },
      ),
    );
    emitSuccess("source.download", result, () => printLine(result.path));
  });

const projects = program
  .command("projects")
  .description(humanText("manageSavedProjectsSharedWithWeb"));
async function projectFinalVersion(
  command: string,
  projectId: string,
  update?: Parameters<RendererClient["projectFinalVersion"]>[1],
) {
  const result = await (
    await configuredClient()
  ).projectFinalVersion(projectId, update);
  emitSuccess(`projects.${command}`, result, () => printData(result));
}
projects
  .command("final")
  .description("Show the Project's final version")
  .argument("<project-id>")
  .action((id: string) => projectFinalVersion("final", id));
projects
  .command("mark-final")
  .description("Keep an exact saved revision Job's outputs without expiry")
  .argument("<project-id>")
  .argument("<revision-id>")
  .argument("<job-id>")
  .option(
    "--expected-selection-revision <token>",
    "require the selection revision returned by projects final",
  )
  .action(
    (
      id: string,
      revisionId: string,
      jobId: string,
      options: { expectedSelectionRevision?: string },
    ) =>
      projectFinalVersion("mark-final", id, {
        expectedSelectionRevision: options.expectedSelectionRevision ?? null,
        target: { revisionId, jobId },
      }),
  );
projects
  .command("unmark-final")
  .description(
    "Restore the marked Job's original expiry, which may already have passed",
  )
  .argument("<project-id>")
  .argument("<selection-revision>")
  .action((id: string, expectedSelectionRevision: string) =>
    projectFinalVersion("unmark-final", id, {
      expectedSelectionRevision,
      target: null,
    }),
  );
async function projectOperation(
  command: string,
  run: (client: RendererClient) => Promise<unknown>,
) {
  const result = await run(await configuredClient());
  emitSuccess(`projects.${command}`, result, () => printData(result));
}
projects
  .command("retention")
  .description(documentHelp.showOutputRetention)
  .argument("<project-id>")
  .argument("[cursor-job-id]")
  .action((projectId: string, cursor?: string) =>
    projectOperation("retention", (client) =>
      client.runAuthoringOperation("get_project_output_retention", {
        projectId,
        cursor,
      }),
    ),
  );
projects
  .command("set-retention")
  .description(humanText("reviewOutputRetention"))
  .argument("<project-id>")
  .argument(
    "<timed|final|latest|all|individual|pin|release|release-all|hours|inherit|cleanup>",
  )
  .argument("[revision-id]")
  .argument("[job-id]")
  .option("--hours <hours>", documentHelp.outputHours, Number)
  .option("--cursor <cursor>", documentHelp.cursor)
  .option("--immediate", documentHelp.immediateCleanup)
  .option("--plan-hash <hash>", documentHelp.reviewedPlanHash)
  .action(
    (
      projectId: string,
      change: string,
      revisionId: string | undefined,
      jobId: string | undefined,
      options: {
        planHash?: string;
        immediate?: boolean;
        hours?: number;
        cursor?: string;
      },
    ) =>
      projectOperation("set-retention", (client) =>
        client.runAuthoringOperation("update_project_output_retention", {
          projectId,
          change,
          ...options,
          ...(revisionId === undefined
            ? {}
            : { target: { revisionId, jobId } }),
        }),
      ),
  );
projects
  .command("storage")
  .description(humanText("showProjectStorage"))
  .argument("<project-id>")
  .action((projectId: string) =>
    projectOperation("storage", (client) =>
      client.runAuthoringOperation(
        "get_project_storage_usage",
        {
          projectId,
          storageDiagnostics: "v2",
        },
        { includeUserLimits: true },
      ),
    ),
  );
for (const [name, description, isProtected] of [
  ["protect", "protectRevision", true],
  ["unprotect", "unprotectRevision", false],
] as const)
  projects
    .command(name)
    .description(humanText(description))
    .argument("<project-id>")
    .argument("<revision-id>")
    .action((projectId: string, revisionId: string) =>
      projectOperation(name, (client) =>
        client.runAuthoringOperation("protect_project_revision", {
          projectId,
          revisionId,
          protected: isProtected,
        }),
      ),
    );
projects
  .command("plan-cleanup")
  .description(humanText("planRevisionCleanup"))
  .argument("<project-id>")
  .argument("<revision-ids...>")
  .action((projectId: string, revisionIds: string[]) =>
    projectOperation("plan-cleanup", (client) =>
      planProjectRevisionCleanup(client, projectId, revisionIds),
    ),
  );
projects
  .command("cleanup")
  .description(humanText("removePlannedRevisions"))
  .argument("<project-id>")
  .argument("<revision-ids...>")
  .requiredOption("--plan-hash <hash>", humanText("cleanupPlanHash"))
  .requiredOption("--yes", humanText("confirmRemoval"))
  .action(
    (projectId: string, revisionIds: string[], options: { planHash: string }) =>
      projectOperation("cleanup", (client) =>
        client.runAuthoringOperation("apply_project_revision_cleanup", {
          projectId,
          revisionIds,
          planHash: options.planHash,
        }),
      ),
  );
projects
  .command("cleanup-status")
  .description(humanText("showCleanupResult"))
  .argument("<project-id>")
  .argument("<plan-hash>")
  .action((projectId: string, planHash: string) =>
    projectOperation("cleanup-status", (client) =>
      client.runAuthoringOperation("get_project_revision_cleanup_status", {
        projectId,
        planHash,
      }),
    ),
  );
projects
  .command("list")
  .option("--cursor <cursor>")
  .action(async (options: { cursor?: string }) => {
    const result = await (await configuredClient()).listProjects(options);
    emitSuccess("projects.list", result, () => printData(result));
  });
projects
  .command("get")
  .argument("<id>")
  .option("--cursor <cursor>")
  .action(async (id: string, options: { cursor?: string }) => {
    const result = await (await configuredClient()).getProject(id, options);
    emitSuccess("projects.get", result, () => printData(result));
  });
projects
  .command("jobs")
  .argument("<project-id>")
  .argument("<revision-id>")
  .option("--cursor <cursor>")
  .action(
    async (
      projectId: string,
      revisionId: string,
      options: { cursor?: string },
    ) => {
      const result = await (
        await configuredClient()
      ).listProjectRevisionJobs(projectId, revisionId, options);
      emitSuccess("projects.jobs", result, () => printData(result));
    },
  );
projects
  .command("source")
  .description(humanText("downloadRevisionSource"))
  .argument("<project-id>")
  .argument("<revision-id>")
  .option("--output <directory>", humanText("outputDirectory"), ".render")
  .action(
    async (
      projectId: string,
      revisionId: string,
      options: { output: string },
    ) => {
      const result = await runLocalRenderOperation(async (signal) => {
        const client = await configuredClient();
        if (!/^revision_[a-f0-9]{32}$/.test(revisionId))
          throw new AppError("CLI_USAGE_ERROR", "Revision id is invalid", 400);
        return {
          projectId,
          revisionId,
          ...(await saveRevisionSource(
            client,
            projectId,
            revisionId,
            options.output,
            signal,
          )),
        };
      });
      emitSuccess("projects.source", result, () => printLine(result.path));
    },
  );
projects
  .command("create")
  .argument("<name>")
  .option("--idempotency-key <key>", idempotencyKeyHelp)
  .action(async (name: string, options: { idempotencyKey?: string }) => {
    const result = await (
      await configuredClient()
    ).createProject(name, options.idempotencyKey);
    emitSuccess("projects.create", result, () => printLine(result.id));
  });
projects
  .command("rename")
  .argument("<id>")
  .argument("<name>")
  .action(async (id: string, name: string) => {
    const result = await (await configuredClient()).renameProject(id, name);
    emitSuccess("projects.rename", result, () =>
      printLine(`${result.id}: ${result.displayName}`),
    );
  });
const revisionZipWarning =
  operationMessages[terminalDisplayLocale(process.env)].revisionZip;
projects
  .command("delete")
  .argument("<id>")
  .requiredOption("--yes", revisionZipWarning)
  .action(async (id: string) => {
    const client = await configuredClient();
    if (!menuSession && !isJsonMode())
      process.stderr.write(revisionZipWarning + "\n");
    await client.deleteProject(id);
    emitSuccess("projects.delete", { id, deleted: true }, () =>
      printLine(humanText("projectDeleted", { id })),
    );
  });
projects
  .command("save")
  .addOption(engineOption())
  .option("--font <id>", humanText("selectFont"), selectFont)
  .description(humanText("uploadALocalSourceAndAttach"))
  .argument("<project-id>")
  .argument("<path>")
  .option("--entrypoint <path>", humanText("texEntrypoint"), "main.tex")
  .option("--name <name>", humanText("revisionDisplayName"))
  .option("--svg", humanText("usePdfAndSvgAsInitial"))
  .action(
    async (
      projectId: string,
      path: string,
      options: {
        entrypoint: string;
        name?: string;
        svg?: boolean;
        font?: string[];
        engine?: RenderEngine;
      },
    ) => {
      const { source, revision } = await runLocalRenderOperation(
        async (signal) => {
          const client = await configuredClient();
          const source = await uploadProjectSource(client, path, { signal });
          const filename = basename(resolve(path));
          const revision = await client.attachProjectRevision(
            {
              projectId,
              sourceId: source.sourceId,
              engine: options.engine,
              fontIds: options.font,
              entrypoint: options.entrypoint,
              displayName: options.name ?? filename,
              originalFilename: filename,
              outputs: options.svg ? ["pdf", "svg"] : ["pdf"],
            },
            { signal },
          );
          return { source, revision };
        },
      );
      emitSuccess("projects.save", { source, revision }, () =>
        printLine(`${revision.id} (${source.sourceId})`),
      );
    },
  );
projects
  .command("render")
  .description(humanText("queueAJobForAnExact"))
  .argument("<project-id>")
  .argument("<revision-id>")
  .option("--svg", humanText("usePdfAndSvgInsteadOf"))
  .option("--idempotency-key <key>", idempotencyKeyHelp)
  .action(
    async (
      projectId: string,
      revisionId: string,
      options: { svg?: boolean; idempotencyKey?: string },
    ) => {
      const result = await runLocalRenderOperation(async (signal) =>
        submitProjectRevisionRender(
          await configuredClient(),
          projectId,
          revisionId,
          {
            idempotencyKey: options.idempotencyKey,
            ...(options.svg ? { outputs: ["pdf", "svg"] } : {}),
            signal,
          },
        ),
      );
      emitSuccess(
        "projects.render",
        { projectId, revisionId, jobId: result.jobId },
        () => printLine(result.jobId),
      );
    },
  );

const runAuthoring: Parameters<typeof registerAuthoring>[1] = async (
  name,
  operation,
) => {
  const result = await runLocalRenderOperation(async (signal) =>
    operation(await configuredClient(), signal),
  ).catch((error: unknown) => authoringError(error, name));
  emitSuccess(name, result, () => {
    printData(result);
    if (!menuSession && name === "jobs.manifest")
      for (const line of structureCheckLines(result))
        process.stderr.write(line + "\n");
  });
};
registerAuthoring(program, runAuthoring);
const jobs = program.command("jobs");
registerJobReads(jobs, runAuthoring);
jobs
  .command("list")
  .description(menuText.history)
  .addOption(new Option("--status <status>").choices([...jobStatuses]))
  .option("--cursor <cursor>")
  .option(
    "--page-size <size>",
    `1–100 (${pageSize(undefined)})`,
    (value: string) => pageSize(value),
  )
  .action(
    async (options: {
      status?: JobStatus;
      cursor?: string;
      pageSize?: number;
    }) => {
      const result = await (await configuredClient()).listJobs(options);
      emitSuccess("jobs.list", result, () => printData(result));
    },
  );
jobs
  .command("get")
  .argument("<id>")
  .action(async (id: string) => {
    const job = await getJob(await configuredClient(), id);
    emitSuccess("jobs.get", { job }, () => {
      printData(job);
    });
  });

jobs
  .command("cancel")
  .argument("<id>")
  .action(async (id: string) => {
    const result = await requestJobAction(
      await configuredClient(),
      id,
      "cancel",
    );
    emitSuccess("jobs.cancel", result, () => {
      printLine(humanText("cancelRequested", { id }));
    });
  });

jobs
  .command("delete")
  .argument("<id>")
  .requiredOption("--yes")
  .action(async (id: string) => {
    const result = await requestJobAction(
      await configuredClient(),
      id,
      "delete",
    );
    emitSuccess("jobs.delete", result, () => {
      printLine(humanText("deleteRequested", { id }));
    });
  });

jobs
  .command("download")
  .description(documentHelp.jobDownload)
  .argument("<id>")
  .option("--output <directory>", humanText("outputDirectory"), ".render")
  .option("--pdf-only", humanText("downloadTheCommittedPdfWithoutWaiting"))
  .option("--include-source", humanText("includeJobSource"))
  .option("--bundle", documentHelp.jobBundle)
  .option(
    "--preview-page <pages...>",
    humanText("generateSelectedPreviewPages1100"),
  )
  .option("--dpi <number>", humanText("previewDpi"))
  .option("--long-edge-px <number>", humanText("previewLongEdge"))
  .option("--width-px <number>", humanText("previewWidth"))
  .option("--height-px <number>", humanText("previewHeight"))
  .action(
    async (
      id: string,
      options: {
        output: string;
        includeSource?: boolean;
        bundle?: boolean;
        pdfOnly?: boolean;
        previewPage?: string[];
        dpi?: string;
        longEdgePx?: string;
        widthPx?: string;
        heightPx?: string;
      },
    ) => {
      if (
        options.bundle &&
        (options.pdfOnly ||
          options.previewPage !== undefined ||
          previewResolutionModes.some((mode) => options[mode] !== undefined))
      )
        throw new AppError(
          "INVALID_REQUEST",
          cliCatalog("en").jobBundleConflict,
          400,
        );
      const previewResolution = Object.fromEntries(
        previewResolutionModes.flatMap((mode) => {
          const value = options[mode];
          if (value === undefined) return [];
          // Anything but a plain integer becomes NaN and is rejected.
          return [[mode, /^[1-9][0-9]*$/.test(value) ? Number(value) : NaN]];
        }),
      );
      const result = await runLocalRenderOperation(
        async (signal, remainingMs) => {
          const client = await configuredClient();
          if (options.bundle)
            return downloadJobBundle(client, id, options.output, {
              signal,
              remainingMs,
              ...(isJsonMode() ? {} : { onEvent: humanRenderEvent }),
            });
          let source: Awaited<ReturnType<typeof saveJobSource>> | undefined;
          const downloaded = await downloadJobArtifacts(
            client,
            id,
            options.output,
            {
              signal,
              remainingMs,
              ...(isJsonMode() ? {} : { onEvent: humanRenderEvent }),
              ...(options.pdfOnly === true ? { pdfOnly: true } : {}),
              ...(options.previewPage === undefined
                ? {}
                : { previewPages: options.previewPage.map(Number) }),
              previewResolution,
              // The Source and the outputs are saved together or not at all.
              ...(options.includeSource === true
                ? {
                    prepareOutput: async (directory: string) => {
                      source = await saveJobSource(
                        client,
                        await getJob(client, id, signal),
                        directory,
                        signal,
                      );
                    },
                  }
                : {}),
            },
          );
          return source === undefined
            ? downloaded
            : {
                ...downloaded,
                source: {
                  ...source,
                  path: join(downloaded.outputDirectory, basename(source.path)),
                },
              };
        },
      );
      emitSuccess("jobs.download", result, () => {
        printLine(
          humanText("downloadComplete", { directory: result.outputDirectory }),
        );
      });
    },
  );

jobs
  .command("retry")
  .description(humanText("retryAnEntireJob"))
  .argument("<id>")
  .option("--idempotency-key <key>", idempotencyKeyHelp)
  .action(async (id: string, options: { idempotencyKey?: string }) => {
    const result = await runLocalRenderOperation(async (signal) =>
      retryJob(await configuredClient(), id, { ...options, signal }),
    );
    emitSuccess("jobs.retry", result, () => {
      printLine(`${result.jobId}: ${humanJobStatus(result.status)}`);
    });
  });

jobs
  .command("retry-svg")
  .argument("<id>")
  .option("--output <directory>", humanText("outputDirectory"), ".render")
  .action(async (id: string, options: { output: string }) => {
    const result = await runLocalRenderOperation(async (signal, remainingMs) =>
      retrySvgJob(await configuredClient(), id, options.output, {
        signal,
        remainingMs,
        ...(isJsonMode() ? {} : { onEvent: humanRenderEvent }),
      }),
    );
    showWarningCounts(result.artifacts.warningCounts);
    emitSuccess("jobs.retry-svg", result, () => {
      if (result.job.errorMessage)
        process.stderr.write(terminalText(result.job.errorMessage) + "\n");
      process.stdout.write(
        result.job.status === "succeeded"
          ? humanText("svgRetrySucceededOriginalPdfRetained") + "\n"
          : humanText("partialSuccessOriginalPdfRetainedSvg") + "\n",
      );
    });
    if (result.job.status !== "succeeded") process.exitCode = 2;
  });

const interactive =
  process.stdin.isTTY && process.stdout.isTTY && !requestedJsonMode();
let menuSession: { result?: unknown } | undefined;

program
  .command("menu", { hidden: !interactive })
  .description(menuText.menu)
  .action(async () => {
    if (!interactive || isJsonMode())
      throw new AppError("TERMINAL_REQUIRED", menuText.terminal, 400);
    const initialProfile = activeProfile();
    const select = (name: string | undefined) =>
      program.setOptionValue("profile", name);
    menuSession = {};
    try {
      await clientMenu(
        menuTerminal,
        runMenuCommand,
        initialProfile,
        select,
        failureLines,
        packageManager,
      );
    } finally {
      select(initialProfile);
      menuSession = undefined;
    }
  });

// Parse only a known leaf. Keep free text in --option=value or after --.
// Commander resets the leaf on each parse.
async function runMenuCommand(
  path: string,
  operands: string[] = [],
  options: string[] = [],
): Promise<unknown> {
  let command = program;
  for (const name of path.split(" ")) {
    const child = command.commands.find((item) => item.name() === name);
    if (!child) throw new Error(path);
    command = child;
  }
  if (!menuSession || command.commands.length) throw new Error(path);
  menuSession.result = undefined;
  const previous = process.exitCode;
  try {
    await command.parseAsync([...options, "--", ...operands], { from: "user" });
    return menuSession.result;
  } finally {
    process.exitCode = previous;
  }
}

if (localized) configureDocumentHelp(program);
const userArgs = process.argv.slice(2);
if (interactive && userArgs.length === 0) userArgs.push("menu");
if (userArgs[0] === "admin") {
  const entry = join(dirname(process.argv[1] ?? ""), "latex-render-admin.mjs");
  if (!existsSync(entry)) {
    process.stderr.write(humanText("thisInstallationDoesNotContainThe") + "\n");
    process.exitCode = 1;
  } else {
    const child = spawnSync(process.execPath, [entry, ...userArgs.slice(1)], {
      stdio: "inherit",
    });
    if (child.error !== undefined)
      process.stderr.write(`${child.error.message}\n`);
    process.exitCode = child.status ?? 1;
  }
} else {
  let first = 0;
  while (first < userArgs.length) {
    const value = userArgs[first];
    if (value === "--profile") first += 2;
    else if (value === "--json" || value?.startsWith("--profile=")) first++;
    else break;
  }
  const input = userArgs[first];
  if (input !== undefined && !input.startsWith("-") && /\.tex$/i.test(input))
    userArgs.splice(first, 0, "compile");
  void program
    .parseAsync(userArgs, { from: "user" })
    .catch((error: unknown) => {
      if (
        error instanceof CommanderError &&
        ["commander.helpDisplayed", "commander.version"].includes(error.code)
      ) {
        process.exitCode = 0;
        return;
      }
      if (isJsonMode()) {
        const normalized = normalizeError(error);
        writeJson({
          success: false,
          command: parsedCommandName(program),
          error: normalized,
        });
      } else if (!(error instanceof CommanderError)) {
        const [message = "", ...guidance] = failureLines(error);
        process.stderr.write(humanLine(`${commandName}: ${message}`) + "\n");
        for (const line of guidance)
          process.stderr.write(humanLine(line) + "\n");
      }
      process.exitCode =
        error instanceof CommanderError
          ? error.exitCode
          : error instanceof AppError &&
              error.code === "CLIENT_OPERATION_INTERRUPTED"
            ? 130
            : 1;
    });
}

async function runLocalRenderOperation<T>(
  operation: (signal: AbortSignal, remainingMs: () => number) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const interrupt = () =>
    controller.abort(
      new AppError(
        "CLIENT_OPERATION_INTERRUPTED",
        "Local operation interrupted. Check the status of any accepted Job before submitting again.",
        499,
      ),
    );
  process.once("SIGINT", interrupt);
  try {
    return await withClientOperationDeadline(operation, {
      signal: controller.signal,
    });
  } finally {
    process.off("SIGINT", interrupt);
  }
}

async function configuredClient(): Promise<RendererClient> {
  const { origin, apiKey } = await clientConnections().resolve(activeProfile());
  return new RendererClient(origin, apiKey, {
    displayLocale: terminalDisplayLocale(process.env),
    storageDiagnostics: "v2",
  });
}

function activeProfile() {
  return program.opts<{ profile?: string }>().profile;
}

async function saveConnectionCredential(
  secret: string,
  url?: string,
): Promise<void> {
  const store = clientConnections();
  const { name, origin } = await store.target(activeProfile(), url);
  await store.save(name, origin, secret);
}

function humanRenderEvent(event: ClientCoreEvent): void {
  if (event.type === "source.ready") {
    printLine(
      humanText(event.uploadRequired ? "sourceUploaded" : "sourceReused", {
        id: event.sourceId,
      }),
    );
    return;
  }
  if (event.type === "job.queued") {
    printLine(humanText("jobQueued", { id: event.jobId }));
    return;
  }
  if (event.type !== "job.status") return;
  // The server text is untrusted. Bound it before it is shown.
  const resourceWait = (
    menuSession && event.resourceWait
      ? terminalText(event.resourceWait)
      : event.resourceWait
  )
    ?.replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .slice(0, 300);
  const wait = resourceWait ? humanResourceWait(resourceWait) : undefined;
  const status = `${humanJobStatus(event.status)}${wait ? ` — ${wait}` : ""}`;
  if (menuSession) return printLine(status);
  process.stdout.write(`\r${status.padEnd(160)}`);
  if (isTerminalStatus(event.status)) process.stdout.write("\n");
}

function printData(value: unknown) {
  // Menu lookups and pickers format the structured result themselves.
  if (!menuSession) process.stdout.write(JSON.stringify(value, null, 2) + "\n");
}

function printLine(value: string) {
  if (menuSession) writeMenuLine(menuTerminal, value);
  else process.stdout.write(value + "\n");
}

function emitSuccess(
  command: string,
  result: unknown,
  humanOutput: () => void,
): void {
  if (menuSession) {
    menuSession.result = result;
    if (command !== "connection.list") humanOutput();
  } else if (isJsonMode()) writeJson({ success: true, command, result });
  else humanOutput();
}

function showWarningCounts(counts?: {
  warnings: number;
  earlierWarningsOmitted: number;
}) {
  if (
    !counts ||
    (!counts.warnings && !counts.earlierWarningsOmitted) ||
    isJsonMode()
  )
    return;
  const message = humanText("warningCounts", counts);
  if (menuSession) printLine(message);
  else process.stderr.write(message + "\n");
}

function emitRenderFailure(result: RenderProjectResult): void {
  const error = {
    code: result.job.errorCode ?? "RENDER_FAILED",
    message:
      result.job.errorMessage ?? `Render ended with ${result.job.status}`,
  };
  if (menuSession) menuSession.result = result;
  else if (isJsonMode())
    writeJson({ success: false, command: "render", result, error });
  else {
    if (result.job.stages?.pdf.status === "succeeded")
      process.stderr.write(
        humanText("partialSuccessPdfAndPreviewsWere") + "\n",
      );
    process.stderr.write(terminalText(humanDiagnostic(error.message)) + "\n");
  }
}

// The menu and single commands show the same explanation and recovery steps.
function failureLines(error: unknown): string[] {
  const profile = activeProfile() ?? process.env.LATEX_RENDER_PROFILE;
  const recovery = renderRecoveryMessage(
    renderFailureRecovery(error),
    profile ? `${commandName} --profile ${profile}` : commandName,
    recoveryLabels,
  );
  const quota = quotaDiagnostic(error);
  // The cause code stays outside the translated sentence.
  const connectionCause = reportedConnectionCause(error);
  return [
    `${error instanceof Error ? humanDiagnostic(error.message) : humanDiagnostic("Unknown error")}${connectionCause === undefined ? "" : ` (${connectionCause})`}`,
    ...[quota?.storageUsage, quota?.storageGuidance].flatMap((text) =>
      text ? [stripVTControlCharacters(text)] : [],
    ),
    ...cleanupRetention(error).map(
      ({ id, reasons }) => `${id}: ${reasons.join(", ")}`,
    ),
    ...(recovery ? [recovery] : []),
  ];
}

// The API client accepts only known reason codes in this field.
function cleanupRetention(error: unknown) {
  const retention = (
    error instanceof AppError ? error.details?.cleanupRetention : undefined
  ) as
    | {
        retainedRevisions: { revisionId: string; reasons: string[] }[];
        retainedSources: { sourceId: string; reasons: string[] }[];
      }
    | undefined;
  return [
    ...(retention?.retainedRevisions ?? []).map(({ revisionId, reasons }) => ({
      id: revisionId,
      reasons,
    })),
    ...(retention?.retainedSources ?? []).map(({ sourceId, reasons }) => ({
      id: sourceId,
      reasons,
    })),
  ];
}

function normalizeError(error: unknown) {
  if (error instanceof AppError)
    return {
      code: error.code,
      message: error.message,
      status: error.status,
      ...(error.code === "MISSING_FILES"
        ? { missingFiles: error.details?.missingFiles }
        : {}),
      ...(error.details?.currentVersion === undefined
        ? {}
        : { currentVersion: error.details.currentVersion }),
      ...renderFailureRecovery(error),
      ...publicPreviewErrorDetails(error),
      ...(error.details?.cleanupRetention === undefined
        ? {}
        : { cleanupRetention: error.details.cleanupRetention }),
      details:
        quotaDiagnostic(error) ??
        (reportedConnectionCause(error) === undefined
          ? undefined
          : { cause: reportedConnectionCause(error) }),
    };
  if (error instanceof CommanderError)
    return {
      code: "CLI_USAGE_ERROR",
      message: error.message,
      status: 400,
    };
  // A failed fetch only says "fetch failed"; keep the network cause code
  // (such as ECONNREFUSED or ECONNRESET) without any URL or response body.
  const cause =
    error instanceof Error
      ? (error.cause as { code?: unknown } | undefined)
      : undefined;
  const causeCode =
    typeof cause?.code === "string" && /^[A-Z][A-Z0-9_]{1,40}$/.test(cause.code)
      ? ` (${cause.code})`
      : "";
  return {
    code: "INTERNAL_ERROR",
    message:
      (error instanceof Error ? error.message : "Unknown error") + causeCode,
  };
}

function parsedCommandName(root: Command): string {
  const path: string[] = [];
  let current = root;
  for (;;) {
    // Commander has already consumed option values. Only registered children
    // can extend the operation name; positional data is never an identifier.
    const child = current.commands.find(
      (command) =>
        command.name() === current.args[0] ||
        command.aliases().includes(current.args[0] ?? ""),
    );
    if (child === undefined) return path.join(".");
    path.push(child.name());
    current = child;
  }
}

function isJsonMode(): boolean {
  return (
    program.opts<{ json?: boolean }>().json === true || requestedJsonMode()
  );
}

function requestedJsonMode(): boolean {
  return process.argv.includes("--json");
}

function writeJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

function setupCoreOptions(options: SetupCommandOptions): {
  installDirectory?: string;
  binDirectory?: string;
  systemPackage?: SystemClientPackage;
} {
  const directory =
    packageManager === "apt"
      ? "/usr/lib/n624-latex/client"
      : process.env.LATEX_RENDER_INSTALL_DIRECTORY;
  const binDirectory =
    packageManager === "apt"
      ? "/usr/bin"
      : process.env.LATEX_RENDER_BIN_DIRECTORY;
  if (
    packageManager &&
    (!directory ||
      !binDirectory ||
      !isAbsolute(directory) ||
      !isAbsolute(binDirectory))
  ) {
    throw new AppError(
      "PACKAGE_INSTALLATION_INVALID",
      "The package launcher must supply absolute paths",
      400,
    );
  }
  return {
    ...(options.installDirectory
      ? { installDirectory: options.installDirectory }
      : {}),
    ...(options.binDirectory ? { binDirectory: options.binDirectory } : {}),
    ...(packageManager && directory && binDirectory
      ? {
          systemPackage: {
            manager: packageManager,
            version: CLIENT_VERSION,
            directory,
            binDirectory,
          },
        }
      : {}),
  };
}

function setupSubcommandOptions(
  options: SetupCommandOptions,
): SetupCommandOptions {
  return { ...setup.opts<SetupCommandOptions>(), ...options };
}

function parseTarget(value: string | undefined, label: string): SkillTarget {
  if (
    value === "both" ||
    value === "codex" ||
    value === "claude" ||
    value === "none"
  )
    return value;
  throw new AppError(
    "INVALID_SETUP_TARGET",
    `${label} must be both, codex, claude, or none`,
    400,
  );
}

function printSetupStatus(status: SetupStatus): void {
  process.stdout.write(
    humanText("setupStatus", { status: status.status }) + "\n",
  );
  for (const check of status.checks)
    printLine(
      `${check.status.toUpperCase().padEnd(4)} ${check.id}: ${humanDiagnostic(check.message)}${
        check.path ? ` (${check.path})` : ""
      }`,
    );
}

function isTerminalStatus(status: string): boolean {
  return [
    "succeeded",
    "failed",
    "timeout",
    "canceled",
    "rejected",
    "deleted",
    "expired",
  ].includes(status);
}

async function readStdin(): Promise<string> {
  let value = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) value += String(chunk);
  return value;
}
