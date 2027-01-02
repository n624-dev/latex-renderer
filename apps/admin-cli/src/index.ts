#!/usr/bin/env node
import { withQuery } from "./query.js";
import {
  retentionCode,
  retentionOptions,
  retentionWord,
  readableRetentionRow,
} from "../../../packages/server-setup-core/src/retention-options.mjs";
import { humanText, notificationLabel } from "./messages.js";
import { randomUUID } from "node:crypto";
import { createWriteStream, realpathSync } from "node:fs";
import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { addAbortSignal, Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { Command, Option } from "commander";
import {
  textView,
  wrapTerminal,
} from "../../../packages/server-setup-core/src/text-view.mjs";
import { RendererClient } from "@latex-renderer/api-client";
import { uploadProjectSource } from "@latex-renderer/client-core";
import {
  adminMutationReasonSchema,
  defaultRenderEngine,
  previewResolutionModes,
  renderEngineSchema,
  sourceRenderResponseSchema,
  sourceTicketResponseSchema,
  type RenderEngine,
} from "@latex-renderer/contracts";
import {
  ADMIN_API_PREFIX,
  AppError,
  CLIENT_VERSION,
  PUBLIC_ORIGIN,
  credentialUrl,
  readApiKeyReceipt,
  type ResourceLimits,
} from "@latex-renderer/shared";
import { terminalDisplayLocale } from "@latex-renderer/shared/locale";
import { adminApiBaseUrl } from "./base-url.js";
import {
  AdminHttpError,
  record as asRecord,
  reportAdminError,
} from "./diagnostics.js";
import { formatTerminal } from "../../../packages/server-setup-core/src/terminal-messages.mjs";
import { adminLabels, locale as terminalLocale, words } from "./terminal.js";
import { configureAdminHelp } from "./help.js";
import { auditText } from "./audit.js";
import { fontPreferencesSchema } from "@latex-renderer/contracts/font-supply";
import {
  fontLabels,
  fontPreferencesOutput,
  fontUpdatesOutput,
} from "./font-updates.js";
import { fontsourceLabels, systemStatusOutput } from "./system-status.js";
import {
  installPicker,
  cancelled,
  validPreview,
  type PickerContext,
} from "./picker.js";
import {
  terminalIO,
  menuBack,
  interrupted,
} from "../../../packages/server-setup-core/src/terminal-picker.mjs";
import { openAdminMenu } from "./menu.js";
import { loadWindowsKey, saveWindowsKey } from "./windows-key.js";
import {
  pollUpdateOperation,
  UpdateOperationUnconfirmedError,
} from "./update-operation.js";

function adminCredentialPath(): string {
  return process.platform === "win32"
    ? join(
        process.env.APPDATA ?? homedir(),
        "latex-renderer",
        "admin-credential.bin",
      )
    : join(
        process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"),
        "latex-renderer",
        "admin-credential",
      );
}

const REQUEST_TIMEOUT_MS = 30_000;
const UPDATE_START_TIMEOUT_MS = 100_000;
const TRANSFER_TIMEOUT_MS = 30 * 60_000;
// Admin API gives each of at most two backup controls 100 seconds, after up to
// 15 seconds of waiting for another change.
const BACKUP_TIMEOUT_MS = 235_000;

export const program = new Command()
  .name("n624-latex admin")
  .version(CLIENT_VERSION)
  .option("--json", "write results as JSON and diagnostics as JSON lines")
  .addOption(
    new Option(
      "--format <format>",
      "text shows tables and key: value lines. json is the same as --json.",
    )
      .choices(["json", "text"])
      .conflicts("json"),
  )
  .exitOverride()
  .configureOutput({
    outputError: () => {}, // Report parser errors without echoing argv.
    writeErr: (text) => {
      if (!jsonOutput()) process.stderr.write(text);
    },
  });
const auth = program.command("auth");
auth
  .command("login")
  .requiredOption("--api-key-stdin")
  .action(async () => {
    const key = (await readStdin()).trim();
    if (!/^lra_[a-f0-9]{32}_[A-Za-z0-9_-]{43}$/.test(key))
      throw new AppError("INVALID_KEY", "Input is not an admin API key", 400);
    await saveKey(key);
    if (jsonOutput()) print({ stored: true });
    else process.stdout.write(humanText("adminCredentialStored") + "\n");
  });
auth.command("logout").action(async () => {
  const removed = await removeKey();
  const environmentKey = Boolean(process.env.LATEX_RENDER_ADMIN_API_KEY);
  if (jsonOutput()) {
    print({ removed, environmentKey });
    return;
  }
  process.stdout.write(
    humanText(removed ? "adminCredentialRemoved" : "adminCredentialMissing") +
      "\n",
  );
  if (environmentKey)
    process.stderr.write(
      terminalLocale === "en"
        ? "LATEX_RENDER_ADMIN_API_KEY is still set and will be used.\n"
        : wrapTerminal(
            formatTerminal(words.env, {
              variable: "LATEX_RENDER_ADMIN_API_KEY",
            }),
            process.stderr.columns,
          ) + "\n",
    );
});

const users = program.command("users");
addReadCommands(users, "/users");
users
  .command("create")
  .option("--email <email>")
  .requiredOption("--display-name <name>")
  .requiredOption("--role <role>")
  .requiredOption("--authentication <type>", "password or external")
  .option("--login-name <name>", humanText("passwordLoginName"))
  .option("--password-stdin", humanText("readTheInitialPasswordFromStandard"))
  .option("--subject <subject>", humanText("externalProviderSubject"))
  .option("--preferred-username <name>")
  .option("--email-at-provider <email>")
  .action(
    async (o: {
      email?: string;
      displayName: string;
      role: string;
      authentication: string;
      loginName?: string;
      passwordStdin?: boolean;
      subject?: string;
      preferredUsername?: string;
      emailAtProvider?: string;
    }) => {
      if (
        !["password", "external"].includes(o.authentication) ||
        (o.authentication === "password"
          ? !o.loginName ||
            !o.passwordStdin ||
            o.subject !== undefined ||
            o.preferredUsername !== undefined ||
            o.emailAtProvider !== undefined
          : !o.subject || o.loginName !== undefined || o.passwordStdin)
      )
        throw new AppError(
          "INVALID_OPTION",
          "Choose password with --login-name and --password-stdin, or external with --subject",
          400,
        );
      const authentication =
        o.authentication === "password"
          ? {
              type: "password",
              loginName: o.loginName,
              password: (await readStdin()).replace(/\r?\n$/, ""),
            }
          : {
              type: "external",
              subject: o.subject,
              ...(o.preferredUsername === undefined
                ? {}
                : { preferredUsername: o.preferredUsername }),
              ...(o.emailAtProvider === undefined
                ? {}
                : { emailAtProvider: o.emailAtProvider }),
            };
      print(
        await request("POST", "/users", {
          displayName: o.displayName,
          role: o.role,
          ...(o.email === undefined ? {} : { email: o.email }),
          authentication,
        }),
      );
    },
  );
users
  .command("disable")
  .argument("<id>")
  .requiredOption("--yes")
  .action(async (id: string) =>
    print(await request("POST", `/users/${id}/disable`, {})),
  );
users
  .command("enable")
  .argument("<id>")
  .requiredOption("--yes")
  .action(async (id: string) =>
    print(await request("POST", `/users/${id}/enable`, {})),
  );
users
  .command("update")
  .description("Update a user's display name, email, or role")
  .argument("<id>")
  .option("--display-name <name>")
  .option("--email <email>")
  .option("--clear-email")
  .option("--role <role>")
  .requiredOption("--yes")
  .action(
    async (
      id: string,
      options: {
        displayName?: string;
        email?: string;
        clearEmail?: boolean;
        role?: string;
      },
    ) => {
      const { displayName, email, clearEmail, role } = options;
      if (
        (clearEmail && email !== undefined) ||
        (!clearEmail &&
          [displayName, email, role].every((value) => value === undefined))
      )
        throw new AppError(
          "INVALID_OPTION",
          "Choose fields to update; use either --email or --clear-email",
          400,
        );
      print(
        await request("PATCH", `/users/${encodeURIComponent(id)}`, {
          displayName,
          email: clearEmail ? null : email,
          role,
        }),
      );
    },
  );
users
  .command("set-password")
  .description("Update a user's password and revoke their active sessions")
  .argument("<id>")
  .requiredOption("--login-name <name>")
  .requiredOption(
    "--password-stdin",
    humanText("readTheNewPasswordFromStandard"),
  )
  .requiredOption("--reason <reason>")
  .requiredOption("--yes")
  .action(
    async (id: string, options: { loginName: string; reason: string }) => {
      const password = (await readStdin()).replace(/\r?\n$/, "");
      print(
        await request("POST", `/users/${encodeURIComponent(id)}/password`, {
          loginName: options.loginName,
          password,
          reason: options.reason,
        }),
      );
    },
  );
users
  .command("unlink-identity")
  .description("Unlink an external login identity from a user")
  .argument("<id>")
  .argument("<identity-id>")
  .requiredOption("--reason <reason>")
  .requiredOption("--yes")
  .action(async (id: string, identity: string, options: { reason: string }) =>
    print(
      await request(
        "POST",
        `/users/${encodeURIComponent(id)}/identities/${encodeURIComponent(identity)}/unlink`,
        {
          reason: options.reason,
        },
      ),
    ),
  );

const requests = users.command("requests");
requests
  .command("list")
  .action(async () => print(await request("GET", "/users/requests")));
requests
  .command("approve")
  .argument("<id>")
  .addOption(new Option("--role <role>").choices(["user", "admin", "owner"]))
  .option("--user <id>", humanText("linkExisting"))
  .requiredOption("--yes")
  .action(async (id: string, o: { role?: string; user?: string }) => {
    if (Boolean(o.role) === Boolean(o.user))
      throw new AppError("INVALID_REQUEST", "--role | --user", 400);
    print(
      await request(
        "POST",
        "/users/requests/" + encodeURIComponent(id) + "/approve",
        o.user ? { userId: o.user } : { role: o.role },
      ),
    );
  });
requests
  .command("decline")
  .argument("<id>")
  .requiredOption("--yes")
  .action(async (id: string) =>
    print(
      await request(
        "POST",
        "/users/requests/" + encodeURIComponent(id) + "/decline",
        {},
      ),
    ),
  );

const accounts = program.command("service-accounts");
addReadCommands(accounts, "/service-accounts");
accounts
  .command("create")
  .requiredOption("--user <id>")
  .requiredOption("--name <name>")
  .requiredOption("--client-type <type>")
  .action(async (o: { user: string; name: string; clientType: string }) =>
    print(
      await request("POST", "/service-accounts", {
        ownerUserId: o.user,
        name: o.name,
        clientType: o.clientType,
      }),
    ),
  );
accounts
  .command("disable")
  .argument("<id>")
  .requiredOption("--yes")
  .action(async (id: string) =>
    print(await request("POST", `/service-accounts/${id}/disable`, {})),
  );
accounts
  .command("enable")
  .argument("<id>")
  .requiredOption("--yes")
  .action(async (id: string) =>
    print(await request("POST", `/service-accounts/${id}/enable`, {})),
  );
accounts
  .command("update")
  .description("Update a service account's name or client type")
  .argument("<id>")
  .option("--name <name>")
  .option("--client-type <type>")
  .requiredOption("--yes")
  .action(
    async (
      id: string,
      { name, clientType }: { name?: string; clientType?: string },
    ) => {
      if (name === undefined && clientType === undefined)
        throw new AppError(
          "INVALID_OPTION",
          "Supply --name or --client-type",
          400,
        );
      print(
        await request("PATCH", `/service-accounts/${encodeURIComponent(id)}`, {
          name,
          clientType,
        }),
      );
    },
  );
accounts
  .command("delete")
  .description("Disable a service account and revoke all of its API keys")
  .argument("<id>")
  .requiredOption("--yes")
  .action(async (id: string) => {
    await request("DELETE", `/service-accounts/${encodeURIComponent(id)}`);
    print({ id, disabled: true });
  });

const retryKeyHelp = "reuse the same key to reconcile a lost retry response";
const jobs = program.command("jobs");
addReadCommands(jobs, "/jobs", ["--status <status>", "--source-id <id>"]);
jobs
  .command("download")
  .description(
    "Download an individual artifact or a ZIP of the available artifacts",
  )
  .argument("<id>")
  .requiredOption("--output <path>")
  .option(
    "--reason <reason>",
    formatTerminal(words.reason, { option: "--reason" }),
  )
  .option("--include-source", words.includeInput)
  .option("--artifact <name>", "relative artifact path, for example result.pdf")
  .option("--dpi <number>")
  .option("--long-edge-px <number>")
  .option("--width-px <number>")
  .option("--height-px <number>")
  .action(
    async (
      id: string,
      options: {
        output: string;
        artifact?: string;
        reason?: string;
        includeSource?: boolean;
      } & Partial<Record<(typeof previewResolutionModes)[number], string>>,
    ) => {
      if (!/^job_[a-f0-9]{32}$/.test(id))
        throw new AppError("INVALID_JOB_ID", "A valid Job ID is required", 400);
      if (options.includeSource && options.artifact !== undefined)
        throw new AppError(
          "INVALID_OPTION",
          "Choose either --include-source or --artifact.",
          400,
        );
      if (!options.includeSource && options.reason !== undefined)
        throw new AppError(
          "INVALID_OPTION",
          "Use --reason only with --include-source.",
          400,
        );
      if (options.includeSource) requireDownloadReason(options.reason);
      const name = options.artifact;
      const base = `/jobs/${encodeURIComponent(id)}`;
      const size = previewResolutionModes.flatMap((mode) => {
        const value = options[mode];
        return value === undefined ? [] : [[mode, value] as const];
      });
      if (
        size.length > 1 ||
        (size.length > 0 && !/^previews\/[^/]+$/.test(name ?? "")) ||
        size.some(([, value]) => !/^[1-9][0-9]*$/.test(value))
      )
        throw new AppError(
          "INVALID_OPTION",
          "Set one PNG size as a positive integer, together with --artifact previews/page-N.png",
          400,
        );
      let path = `${base}/archive`;
      if (name !== undefined) {
        const parts = name.split("/");
        if (parts.some((part) => !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(part)))
          throw new AppError(
            "INVALID_ARTIFACT",
            "Use the relative artifact path listed by jobs get",
            400,
          );
        const collection =
          parts.length === 2 && parts[0] === "previews" ? "" : "artifacts/";
        path = withQuery(
          `${base}/${collection}${parts.map(encodeURIComponent).join("/")}`,
          Object.fromEntries(size),
        );
      }
      if (options.includeSource)
        await download(base + "/download", options.output, {
          reason: options.reason,
          includeSource: true,
        });
      else await download(path, options.output);
      print({ id, output: options.output, artifact: name ?? null });
    },
  );
jobs
  .command("render-targets")
  .description("List available render credentials and input limits")
  .action(async () => print(await request("GET", "/jobs/render-targets")));
jobs
  .command("render-capabilities")
  .action(async () => print(await requestRenderCapabilities()));
jobs
  .command("bulk-delete")
  .description("Delete a list of completed jobs")
  .argument("<ids...>")
  .requiredOption("--yes")
  .action(async (ids: string[]) =>
    print(await request("POST", "/jobs/bulk-delete", { ids })),
  );
jobs
  .command("cancel")
  .argument("<id>")
  .requiredOption("--yes")
  .action(async (id: string) =>
    print(await request("POST", `/jobs/${encodeURIComponent(id)}/cancel`)),
  );
jobs
  .command("delete")
  .argument("<id>")
  .requiredOption("--yes")
  .action(async (id: string) => {
    await request("DELETE", `/jobs/${encodeURIComponent(id)}`);
    print({ id, accepted: true });
  });
jobs
  .command("retry-svg")
  .argument("<id>")
  .option("--idempotency-key <key>", retryKeyHelp)
  .requiredOption("--yes")
  .action(async (id: string, options: { idempotencyKey?: string }) =>
    print(
      await request(
        "POST",
        `/jobs/${encodeURIComponent(id)}/retry-svg`,
        undefined,
        {
          "Idempotency-Key": options.idempotencyKey ?? randomUUID(),
        },
      ),
    ),
  );
jobs
  .command("retry")
  .argument("<id>")
  .option("--idempotency-key <key>", retryKeyHelp)
  .requiredOption("--yes")
  .action(async (id: string, options: { idempotencyKey?: string }) =>
    print(
      await request(
        "POST",
        `/jobs/${id}/retry`,
        {},
        { "Idempotency-Key": options.idempotencyKey ?? randomUUID() },
      ),
    ),
  );
const keys = program.command("api-keys");
addReadCommands(keys, "/api-keys", ["--service-account-id <id>"]);
keys
  .command("create")
  .requiredOption("--service-account <id>")
  .requiredOption("--name <name>")
  .requiredOption("--scope <scope...>")
  .option("--expires-at <date>")
  .action(
    async (o: {
      serviceAccount: string;
      name: string;
      scope: string[];
      expiresAt?: string;
    }) =>
      print(
        await issueApiKey(
          `/service-accounts/${encodeURIComponent(o.serviceAccount)}/api-keys`,
          { name: o.name, scopes: o.scope, expiresAt: o.expiresAt },
          "created",
          "Match the key name, service account, and creation time.",
        ),
      ),
  );
keys
  .command("revoke")
  .argument("<id>")
  .requiredOption("--yes")
  .action(async (id: string) =>
    print(await request("POST", `/api-keys/${id}/revoke`, {})),
  );
keys
  .command("rotate")
  .argument("<id>")
  .requiredOption("--yes")
  .action(async (id: string) =>
    print(
      await issueApiKey(
        `/api-keys/${encodeURIComponent(id)}/rotate`,
        {},
        "rotated",
        "Match the audit metadata field replaces to the original key ID. Use the entry's target ID for the new key.",
      ),
    ),
  );

const maintenance = program.command("maintenance");
maintenance.command("status").action(async () => {
  const status = asRecord(await request("GET", "/system/status"));
  print({ maintenance: status.maintenance });
  if (!jsonOutput() && status.maintenance === "lockdown")
    process.stdout.write(humanText("emergencyStop") + "\n");
});
maintenance
  .command("enable")
  .requiredOption("--mode <mode>")
  .requiredOption("--reason <reason>")
  .requiredOption("--yes")
  .action(async (o: { mode: string; reason: string }) => {
    print(
      await request("POST", "/system/maintenance/enable", {
        mode: o.mode,
        reason: o.reason,
      }),
    );
    if (!jsonOutput() && o.mode === "lockdown")
      process.stdout.write(humanText("emergencyStop") + "\n");
  });
maintenance
  .command("disable")
  .requiredOption("--yes")
  .action(async () =>
    print(await request("POST", "/system/maintenance/disable", {})),
  );
const ticketKeys = program.command("ticket-keys");
ticketKeys
  .command("list")
  .action(async () => print(await request("GET", "/system/ticket-keys")));
ticketKeys
  .command("revoke")
  .argument("<kid>")
  .requiredOption("--reason <reason>")
  .requiredOption("--expires-at <date>")
  .requiredOption("--yes")
  .action(async (kid: string, o: { reason: string; expiresAt: string }) =>
    print(
      await request("POST", `/system/ticket-keys/${kid}/revoke`, {
        reason: o.reason,
        expiresAt: o.expiresAt,
      }),
    ),
  );
const worker = program.command("worker");
worker.command("status").action(async () => {
  const status = asRecord(await request("GET", "/system/status"));
  print({ worker: status.worker, rendering: status.rendering });
});
for (const action of ["pause", "resume", "drain"] as const)
  worker
    .command(action)
    .requiredOption("--yes")
    .action(async () => print(await request("POST", `/worker/${action}`, {})));

function sourceEngineOption(): Option {
  return new Option("--engine <engine>").choices(renderEngineSchema.options);
}

function requestRenderCapabilities(signal?: AbortSignal) {
  return request("GET", "/jobs/render-capabilities", undefined, {}, signal);
}

export async function loadRenderEngines(
  signal?: AbortSignal,
): Promise<readonly RenderEngine[]> {
  try {
    const deadline = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const capabilities = asRecord(
      await requestRenderCapabilities(
        signal ? AbortSignal.any([deadline, signal]) : deadline,
      ),
    );
    const engines = renderEngineSchema
      .array()
      .min(1)
      .safeParse(capabilities.engines);
    if (capabilities.engineVerification === "verified" && engines.success)
      return engines.data;
  } catch {
    signal?.throwIfAborted();
  }
  return [defaultRenderEngine];
}

const sources = program.command("sources");
addReadCommands(
  sources,
  "/sources",
  ["--status <status>"],
  ["--page-size <size>", "--cursor <cursor>"],
);
sources
  .command("download")
  .description(words.inputDownload)
  .argument("<id>")
  .requiredOption(
    "--reason <reason>",
    formatTerminal(words.reason, { option: "--reason" }),
  )
  .requiredOption("--output <path>", words.target)
  .option(
    "--file <path>",
    formatTerminal(words.artifact, { command: "sources get <id>" }),
  )
  .action(
    async (
      id: string,
      options: { output: string; reason: string; file?: string },
    ) => {
      if (!/^source_[a-f0-9]{32}$/.test(id))
        throw new AppError(
          "INVALID_SOURCE_ID",
          "Provide a valid sourceId.",
          400,
        );
      requireDownloadReason(options.reason);
      await download(`/sources/${id}/download`, options.output, {
        file: options.file,
        reason: options.reason,
      });
      print({ id, output: options.output, file: options.file ?? null });
    },
  );
sources
  .command("create")
  .description(humanText("registerAndOptionallyRenderSource"))
  .argument("<path>")
  .requiredOption("--key <apiKeyId>", humanText("sourceOwnerKey"))
  .option("--render", humanText("renderSourceAfterRegistration"))
  .option("--entrypoint <path>")
  .addOption(sourceEngineOption())
  .option("--svg")
  .option("--idempotency-key <key>")
  .requiredOption("--yes")
  .action(
    async (
      path: string,
      options: SourceRenderOptions & { key: string; render?: boolean },
    ) => {
      if (options.engine !== undefined && !options.render)
        throw new AppError(
          "INVALID_OPTION",
          "sources create requires --render when --engine is supplied",
          400,
        );
      const idempotencyKey = options.idempotencyKey ?? randomUUID();
      const base = adminBaseUrl();
      const renderer = new RendererClient(base.origin, "", {
        trustedRendererOrigins: [PUBLIC_ORIGIN],
      });
      const { sourceId } = await uploadProjectSource(
        {
          async sourceLimits() {
            const targets = asRecord(
              await request("GET", "/jobs/render-targets"),
            );
            return targets.sourceLimits as ResourceLimits | undefined;
          },
          async createSource(size, sha256, key) {
            return sourceTicketResponseSchema.parse(
              await request(
                "POST",
                "/jobs/source-tickets",
                { apiKeyId: options.key, size, sha256, engine: options.engine },
                { "Idempotency-Key": key },
              ),
            );
          },
          async uploadSource(ticket, zipPath, size, options) {
            if (ticket.uploadUrl !== undefined) {
              const url = credentialUrl(ticket.uploadUrl);
              if (
                url.pathname !== `/api/v1/sources/${ticket.sourceId}/content` ||
                url.search ||
                url.hash
              )
                throw new AppError(
                  "INVALID_SOURCE_TICKET",
                  "Invalid Source upload URL",
                  502,
                );
            }
            await renderer
              .uploadSource(ticket, zipPath, size, options)
              .catch((error: unknown) => {
                const status = error instanceof AppError ? error.status : 503;
                const code =
                  error instanceof AppError
                    ? error.code
                    : "SOURCE_UPLOAD_FAILED";
                throw new AdminHttpError(status, { error: { code } });
              });
          },
        },
        path,
        { idempotencyKey, signal: AbortSignal.timeout(TRANSFER_TIMEOUT_MS) },
      );
      let jobId: string | undefined;
      try {
        if (options.render) {
          const job = sourceRenderResponseSchema.parse(
            await renderAdminSource(sourceId, {
              ...options,
              apiKeyId: options.key,
              idempotencyKey,
            }),
          );
          jobId = job.jobId;
        }
      } finally {
        print({ sourceId, jobId });
      }
    },
  );
sources
  .command("render")
  .description("Render an existing source with the specified render API key ID")
  .argument("<id>")
  .requiredOption("--api-key-id <id>")
  .option("--entrypoint <path>")
  .addOption(sourceEngineOption())
  .option("--svg")
  .option("--idempotency-key <key>")
  .requiredOption("--yes")
  .action(
    async (id: string, options: SourceRenderOptions & { apiKeyId: string }) =>
      print(await renderAdminSource(id, options)),
  );
sources
  .command("reference")
  .description(
    "Issue a short-lived source reference for the specified render API key ID",
  )
  .argument("<id>")
  .requiredOption("--api-key-id <id>")
  .requiredOption("--yes")
  .action(async (id: string, { apiKeyId }: { apiKeyId: string }) =>
    print(
      await request("POST", `/sources/${encodeURIComponent(id)}/source-ref`, {
        apiKeyId,
      }),
    ),
  );
sources
  .command("delete")
  .description("Delete an unreferenced source")
  .argument("<id>")
  .requiredOption("--yes")
  .action(async (id: string) => {
    await request("DELETE", `/sources/${encodeURIComponent(id)}`);
    print({ id, accepted: true });
  });
const system = program.command("system");
system.command("status").action(async () => {
  const value = await request("GET", "/system/status");
  const text =
    !jsonOutput() &&
    (inMenu || program.opts<{ format?: string }>().format === "text");
  const status = systemStatusOutput(value, text);
  if (text && status) process.stdout.write(textView(status));
  else print(status ?? value);
});
type EffectiveSetting = {
  key: string;
  value: number | "off";
  source: "database" | "host" | "default";
  fallback: number | "off";
  unit: string;
  minimum: number;
  maximum: number;
  appliesToNewJobs?: true;
};
const configSourceLabels = {
  database: "adminOverride",
  host: "hostSetting",
  default: "builtInDefault",
} as const;
const systemConfig = system.command("config").action(async () => {
  const response = await request("GET", "/system/config");
  const config = asRecord(response);
  const effective = config.effective as EffectiveSetting[] | undefined;
  if (!Array.isArray(effective)) {
    print(response);
    return;
  }
  if (jsonOutput()) {
    print({
      ...config,
      effective: effective.map((entry) => ({
        ...entry,
        hostDefault: entry.fallback,
        adminOverride: entry.source === "database" ? entry.value : null,
      })),
    });
    return;
  }
  for (const entry of effective) process.stdout.write(settingSummary(entry));
});

function settingSummary({ appliesToNewJobs, ...entry }: EffectiveSetting) {
  const source = humanText(configSourceLabels[entry.source]);
  const scope =
    entry.key === "max_queue_length"
      ? terminalLocale === "en"
        ? "Pending job limit"
        : adminLabels.maximumQueueLength
      : entry.key === "project_output_mode"
        ? humanText("projectOutputMode")
        : entry.key === "allow_project_artifact_pinning"
          ? humanText("pinningSetting")
          : entry.key === "source_history_retention_days" ||
              entry.key === "audit_log_retention_days"
            ? humanText("nextSystemCleanup")
            : "";
  const options = retentionOptions(entry.key);
  if (options) {
    const describe = (value: number | "off") =>
      [
        retentionWord(entry.key, value, humanText),
        retentionWord(entry.key, value),
      ]
        .filter(Boolean)
        .join(" ");
    return `${entry.key} ${scope} (${options.join(" | ")})\n  ${describe(entry.value)} (${source}) ${humanText("hostSetting")} ${describe(entry.fallback)}\n`;
  }
  return (
    entry.key +
    (scope ? " " + scope : "") +
    "\n  " +
    humanText("runtimeSettingSummary", { ...entry, source }) +
    (appliesToNewJobs
      ? "\n  " + humanText("retentionImpact", { count: 0 })
      : "") +
    "\n"
  );
}

async function menuSettings(signal: AbortSignal) {
  try {
    const { effective } = asRecord(
      await request(
        "GET",
        "/system/config",
        undefined,
        {},
        AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
      ),
    );
    if (Array.isArray(effective))
      return (effective as EffectiveSetting[]).map(settingSummary).join("");
  } catch {
    // A write-only key can still supply the setting by name.
    signal.throwIfAborted();
  }
  return "";
}

function configInteger(key: string, raw: string): number {
  const options = retentionOptions(key);
  if (options) {
    const code = retentionCode(key, raw);
    if (code !== undefined) return code;
    if (!/^[0-9]+$/.test(raw))
      throw new AppError("INVALID_OPTION", options.join(" | "), 400);
  }
  const value = Number(raw);
  if (!/^[0-9]+$/.test(raw) || !Number.isSafeInteger(value))
    throw new AppError(
      "INVALID_OPTION",
      humanText("configIntegerRequired"),
      400,
    );
  return value;
}
function configValue(key: string, raw: string): number | "off" {
  if (!key.endsWith("_psi_limit_percent")) return configInteger(key, raw);
  if (raw === "off") return raw;
  if (!/^[0-9]{1,3}(?:\.[0-9]{1,2})?$/.test(raw))
    throw new AppError(
      "INVALID_OPTION",
      humanText("configPercentageRequired"),
      400,
    );
  return Number(raw);
}

for (const action of ["plan", "apply"] as const) {
  const command = system
    .command(action + "-retention")
    .argument("<kind>", "outputs | sources")
    .option("--user <id>", words.userId)
    .option(
      "--cursor <cursor>",
      formatTerminal(words.cursor, { field: "nextCursor" }),
    );
  if (action === "apply")
    command
      .requiredOption("--plan-hash <hash>", words.reviewedPlanHash)
      .requiredOption("--reason <reason>")
      .requiredOption("--yes");
  command.action(
    async (
      kind: string,
      options: {
        user?: string;
        cursor?: string;
        reason?: string;
        planHash?: string;
      },
    ) => {
      print(
        await request("POST", "/system/retention", {
          kind,
          userId: options.user,
          cursor: options.cursor,
          reason: options.reason,
          planHash: options.planHash,
        }),
      );
    },
  );
}
function printSetting(key: string, value: unknown) {
  if (
    !jsonOutput() &&
    (inMenu || program.opts<{ format?: string }>().format === "text") &&
    retentionOptions(key)
  ) {
    process.stdout.write(
      textView(readableRetentionRow(asRecord(value), undefined, key)),
    );
    return;
  }
  print(value);
}
const retentionHelp = `${humanText("pinningSetting")} (allow | deny) ${humanText("projectOutputMode")} (timed | final | individual | latest | all)`;
systemConfig
  .command("preview")
  .description(humanText("previewRetentionChange"))
  .argument("<key>")
  .argument("[value]", humanText("previewRetentionReset") + " " + retentionHelp)
  .option("--user <id>", humanText("retentionUser"))
  .action(
    async (
      key: string,
      raw: string | undefined,
      options: { user?: string },
    ) => {
      const result = await request(
        "GET",
        withQuery("/system/config/preview", {
          key,
          ...(raw === undefined
            ? {}
            : { value: String(configInteger(key, raw)) }),
          ...(options.user !== undefined && { userId: options.user }),
        }),
      );
      if (
        jsonOutput() ||
        options.user !== undefined ||
        [
          "allow_project_artifact_pinning",
          "source_history_retention_days",
          "audit_log_retention_days",
          "project_output_mode",
        ].includes(key)
      ) {
        printSetting(key, result);
        return;
      }
      const {
        currentValue,
        proposedValue,
        existingItemsChanged,
        unit,
        effectiveHours,
        sharedSourceDeadlineMayExtend,
      } = asRecord(result);
      const oneOff = asRecord(asRecord(effectiveHours).oneOff);
      const project = asRecord(asRecord(effectiveHours).project);
      if (
        typeof currentValue !== "number" ||
        typeof proposedValue !== "number" ||
        typeof existingItemsChanged !== "number" ||
        typeof unit !== "string" ||
        (effectiveHours !== undefined &&
          [
            oneOff.current,
            oneOff.proposed,
            project.current,
            project.proposed,
          ].some((hours) => typeof hours !== "number"))
      )
        throw new AppError(
          "INVALID_ADMIN_RESPONSE",
          "The Admin API returned an invalid retention preview.",
          502,
        );
      const displayUnit =
        unit === "hours"
          ? "hour"
          : unit === "days"
            ? "day"
            : unit === "bytes"
              ? "byte"
              : undefined;
      const number = new Intl.NumberFormat(
        terminalDisplayLocale(process.env),
        displayUnit === undefined
          ? undefined
          : {
              style: "unit",
              unit: displayUnit,
              unitDisplay: "long",
            },
      );
      const range = (current: number, proposed: number) =>
        `${number.format(current)} → ${number.format(proposed)}`;
      const lines = [
        `${key} ${effectiveHours ? humanText("retentionConfigured") + " " : ""}${range(currentValue, proposedValue)}`,
      ];
      if (effectiveHours) {
        lines.push(
          `${humanText("retentionOneOffEffective")} ${range(oneOff.current as number, oneOff.proposed as number)}`,
          `${humanText("retentionProjectEffective")} ${range(project.current as number, project.proposed as number)}`,
        );
      }
      lines.push(humanText("retentionImpact", { count: existingItemsChanged }));
      if (sharedSourceDeadlineMayExtend === true)
        lines.push(humanText("retentionSharedSource"));
      process.stdout.write(lines.join("\n") + "\n");
    },
  );
systemConfig
  .command("set")
  .argument("<key>")
  .argument("<value>", retentionHelp)
  .requiredOption("--reason <reason>")
  .requiredOption("--yes")
  .option("--user <id>", humanText("retentionUser"))
  .action(
    async (
      key: string,
      raw: string,
      options: { reason: string; user?: string },
    ) => {
      const value = configValue(key, raw);
      printSetting(
        key,
        await request("PATCH", "/system/config", {
          userId: options.user,
          key,
          value,
          reason: options.reason,
        }),
      );
    },
  );
systemConfig
  .command("reset")
  .description(humanText("returnToHostDefault"))
  .argument("<key>")
  .requiredOption("--reason <reason>", humanText("reasonRecordedInTheAuditLog"))
  .requiredOption("--yes")
  .option("--user <id>", humanText("retentionUser"))
  .action(async (key: string, options: { reason: string; user?: string }) =>
    printSetting(
      key,
      await request("POST", "/system/config/reset", {
        userId: options.user,
        key,
        reason: options.reason,
      }),
    ),
  );

function fontText() {
  return (
    !jsonOutput() &&
    (inMenu || program.opts<{ format?: string }>().format === "text")
  );
}
system.command("font-updates").action(async () => {
  const text = fontText();
  const value = fontUpdatesOutput(
    await request("GET", "/system/font-updates"),
    text,
  );
  if (text) process.stdout.write(textView(value));
  else print(value);
});

system
  .command("set-font-updates")
  .argument("<id>", fontLabels.target)
  .requiredOption(
    "--expected-revision <revision>",
    "system font-updates --json → revision",
  )
  .requiredOption("--enabled <on|off>", fontLabels.enabled)
  .requiredOption("--normal-updates <on|off>", fontLabels.fontWeekly)
  .requiredOption("--security-updates <on|off>", fontLabels.securityTexUpdates)
  .requiredOption("--reason <reason>", humanText("reasonRecordedInTheAuditLog"))
  .requiredOption("--yes")
  .action(
    async (
      id: string,
      options: {
        expectedRevision: string;
        enabled: string;
        normalUpdates: string;
        securityUpdates: string;
        reason: string;
      },
    ) => {
      const decimal = (s: string) =>
        /^(0|[1-9][0-9]*)$/.test(s) ? Number(s) : NaN;
      const { data } = fontPreferencesSchema.safeParse({
        id: decimal(id),
        expectedRevision: decimal(options.expectedRevision),
        enabled: parseOnOff(options.enabled, "--enabled"),
        normalUpdates: parseOnOff(options.normalUpdates, "--normal-updates"),
        securityUpdates: parseOnOff(
          options.securityUpdates,
          "--security-updates",
        ),
        reason: options.reason,
      });
      if (!data)
        throw new AppError(
          "INVALID_ARGUMENTS",
          "Check the target, revision and reason with --help.",
          400,
        );
      const text = fontText();
      const result = fontPreferencesOutput(
        await request("PATCH", "/system/font-updates", data),
        data,
        text,
      );
      if (text) process.stdout.write(textView(result));
      else print(result);
    },
  );

system.command("preview-fontsource").action(async () => {
  const { previewToken } = asRecord(
    await request("POST", "/system/fontsource/preview", {}),
  );
  if (!validPreview(previewToken))
    throw new AppError(
      "FONTSOURCE_REVIEW_FAILED",
      fontsourceLabels.fontsourceFailed,
      502,
    );
  print({ message: fontsourceLabels.fontsourceRisk, previewToken });
});
system
  .command("confirm-fontsource")
  .requiredOption(
    "--preview-token <token>",
    formatTerminal(words.token, { command: "system preview-fontsource" }),
  )
  .requiredOption("--yes")
  .action(async ({ previewToken }: { previewToken: string }) => {
    if (!validPreview(previewToken))
      throw new AppError(
        "INVALID_ARGUMENTS",
        fontsourceLabels.fontsourceFailed,
        400,
      );
    const result = asRecord(
      await request("POST", "/system/fontsource/confirm", { previewToken }),
    );
    if (result.fontsourcePaused !== false)
      throw new AppError(
        "FONTSOURCE_REVIEW_FAILED",
        fontsourceLabels.fontsourceFailed,
        502,
      );
    print({ fontsourcePaused: false });
  });

function requestBackup(method: string, path: string, body?: unknown) {
  return request(
    method,
    path,
    body,
    {},
    AbortSignal.timeout(BACKUP_TIMEOUT_MS),
  );
}

function printBackupStatus(value: unknown) {
  const { nextRuns, automaticVerification, verificationOutcome, ...status } =
    asRecord(value);
  if (
    (!nextRuns && !automaticVerification && !verificationOutcome) ||
    jsonOutput() ||
    (!inMenu && program.opts<{ format?: string }>().format !== "text")
  )
    return print(value);
  // The unit can still show a previous invocation's failure. Keep that
  // diagnostic in JSON and use the archive-specific outcome for display.
  const fields: Record<string, string> = {};
  if (automaticVerification === "disabled")
    fields[humanText("backupAutomatic")] = humanText("disabled");
  if (automaticVerification || verificationOutcome) {
    const unit = asRecord(status.verification ?? {});
    delete status.verification;
    if (automaticVerification === "unknown")
      fields[humanText("lastVerification")] = humanText("unknown");
    else if (automaticVerification !== "no_key") {
      if (
        ["activating", "active", "deactivating"].includes(String(unit.active))
      )
        process.stdout.write(humanText("backupChecking") + "\n");
      else if (verificationOutcome === "failed")
        process.stdout.write(humanText("backupCheckFailed") + "\n");
      else if (verificationOutcome === "succeeded")
        process.stdout.write(humanText("latestVerified") + "\n");
    }
  }
  const runs = asRecord(nextRuns ?? {});
  for (const [key, label] of [
    ["backup", "nextBackup"],
    ["verification", "nextBackupVerification"],
    ["cleanup", "nextSystemCleanup"],
  ] as const) {
    const run = runs[key];
    if (
      key === "verification" &&
      (automaticVerification === "unknown" ||
        automaticVerification === "disabled") &&
      !run
    )
      continue;
    if (key === "verification" && automaticVerification === "no_key")
      fields[humanText(label)] = humanText("backupNoKey");
    else if (key === "verification" && automaticVerification === "waiting")
      fields[humanText(label)] = humanText("cleanupBackupPending");
    else if (
      key === "verification" &&
      automaticVerification === "after_backup" &&
      run !== "waiting"
    )
      fields[humanText(label)] =
        humanText("backupAutomatic") +
        (typeof run === "string" ? " " + run : "");
    else if (run === null) fields[humanText(label)] = humanText("notScheduled");
    else if (typeof run === "string")
      fields[humanText(label)] =
        run === "waiting" ? humanText("workWaiting") : run;
  }
  process.stdout.write(textView({ ...status, ...fields }));
}

const backup = program.command("backup");
backup
  .command("status")
  .action(async () =>
    printBackupStatus(await requestBackup("GET", "/backups/status")),
  );
for (const action of ["create", "verify"] as const)
  backup
    .command(action)
    .action(async () =>
      printBackupStatus(await requestBackup("POST", `/backups/${action}`)),
    );

const retention = backup
  .command("retention")
  .description(humanText("showOrPreviewBackupRetention"))
  .option("--max-age-days <days>", humanText("backupRetentionMaxAge"))
  .option(
    "--max-generations <count>",
    humanText("backupRetentionMaxGenerations"),
  )
  .option("--max-total-bytes <bytes>", humanText("backupRetentionMaxBytes"))
  .action(async (options: BackupRetentionOptions) => {
    const path = "/backups/retention";
    const preview = Object.keys(options).length > 0;
    if (preview) parseBackupRetentionLimits(options);
    print(
      await requestBackup(
        "GET",
        preview ? withQuery(path, { ...options }) : path,
      ),
    );
  });
retention
  .command("set")
  .description(humanText("confirmBackupRetention"))
  .configureHelp({ showGlobalOptions: true })
  .requiredOption("--reason <reason>", humanText("reasonRecordedInTheAuditLog"))
  .option("--preview-token <token>")
  .requiredOption("--yes")
  .action(async (_options: unknown, command: Command) => {
    const options = command.optsWithGlobals<
      BackupRetentionOptions & { reason: string; previewToken?: string }
    >();
    const result = await requestBackup("POST", "/backups/retention", {
      ...parseBackupRetentionLimits(options),
      reason: options.reason,
      previewToken: options.previewToken,
    });
    print(result);
    if (asRecord(asRecord(result).prune).status === "failed")
      throw new AppError(
        "BACKUP_PRUNE_FAILED",
        humanText("backupRetentionSavedPruneFailed"),
        503,
      );
  });

program
  .command("audit")
  .command("list")
  .option("--page <page>")
  .option("--page-size <size>")
  .option("--action <action>")
  .option("--actor <actor>")
  .option("--target <target>")
  .option("--result <result>")
  .addOption(new Option("--view <view>").choices(["entries", "operations"]))
  .addOption(
    new Option("--outcome <outcome>").choices([
      "succeeded",
      "failed",
      "in_progress",
      "no_result",
    ]),
  )
  .option("--from <timestamp>")
  .option("--to <timestamp>")
  .action(async (filters: Record<string, string>) => {
    const human =
      inMenu || program.opts<{ format?: string }>().format === "text";
    const value = await request(
      "GET",
      withQuery(
        "/audit-logs",
        human ? { ...filters, view: filters.view ?? "operations" } : filters,
      ),
    );
    if (human)
      process.stdout.write(auditText(value as Parameters<typeof auditText>[0]));
    else print(value);
  });

const tex = program
  .command("tex")
  .description(humanText("manageTheTexLiveBaseImage"));
tex.command("status").action(async () => {
  const state = await request("GET", "/tex-environment/state");
  const warning = asRecord(asRecord(state).runningAffectedImage);
  const advisoryIdentifiers = [warning.advisoryIds, warning.cves].flatMap(
    (values) =>
      Array.isArray(values)
        ? values.filter((id): id is string => typeof id === "string")
        : [],
  );
  if (!jsonOutput() && advisoryIdentifiers.length)
    process.stderr.write(
      terminalLocale === "en"
        ? `WARNING: Running an affected image (${advisoryIdentifiers.join(", ")}).\n`
        : wrapTerminal(
            formatTerminal(words.advisory, {
              ids: advisoryIdentifiers.join(", "),
            }),
            process.stderr.columns,
          ) + "\n",
    );
  print(state);
});
tex
  .command("images")
  .action(async () => print(await request("GET", "/tex-environment/images")));
tex
  .command("languages")
  .option(
    "--search <query>",
    humanText("filterTheSharedLanguageCatalogWithout"),
  )
  .action(async (o: { search?: string }) => {
    const value = asRecord(await request("GET", "/tex-environment/languages"));
    const query = o.search?.trim().toLocaleLowerCase("en") ?? "";
    const items = Array.isArray(value.items)
      ? value.items.filter((entry) => {
          if (!query) return true;
          const item = asRecord(entry);
          return [item.id, item.name, item.description]
            .filter((part): part is string => typeof part === "string")
            .some((part) => part.toLocaleLowerCase("en").includes(query));
        })
      : [];
    print({ ...value, items });
  });
const texCountry = tex.command("country");
texCountry
  .command("set")
  .argument("<country>")
  .action(async (country: string) =>
    print(
      await request("POST", "/tex-environment/country", {
        country: country.toUpperCase(),
      }),
    ),
  );
texCountry
  .command("clear")
  .action(async () =>
    print(await request("POST", "/tex-environment/country", { country: null })),
  );
tex
  .command("policy")
  .addOption(
    new Option("--normal <mode>", "normal automatic update cadence").choices([
      "daily",
      "weekly",
      "monthly",
      "manual",
    ]),
  )
  .option("--security <on|off>", "enable or disable security automatic updates")
  .requiredOption("--reason <reason>", "reason recorded in the audit log")
  .requiredOption("--yes")
  .action(async (o: { normal?: string; security?: string; reason: string }) => {
    if (o.normal === undefined && o.security === undefined)
      throw new AppError(
        "INVALID_OPTION",
        "Specify --normal, --security, or both",
        400,
      );
    print(
      await request("POST", "/tex-environment/update-policy", {
        ...(o.normal === undefined ? {} : { normalAutoUpdateMode: o.normal }),
        ...(o.security === undefined
          ? {}
          : {
              securityAutoUpdateEnabled: parseOnOff(o.security, "security"),
            }),
        reason: o.reason,
      }),
    );
  });
tex
  .command("apply")
  .requiredOption(
    "--image <selector>",
    "latest, YYYY-MM-DD, YYYY-MM-DD-rN, weekly:YYYY-Www, monthly:YYYY-MM, or sha256:...",
  )
  .option("--language <collection...>")
  .option(
    "--all-languages",
    humanText("selectEveryLanguageCollectionReturnedBy"),
  )
  .option(
    "--clear-languages",
    humanText("selectZeroOptionalLanguageCollections"),
  )
  .option(
    "--auto-update <on|off>",
    "use on with latest for Daily, or off for Manual",
  )
  .option(
    "--override-security-update",
    "allow an affected image or removal of an active signed fix",
  )
  .option(
    "--rebuild-if-missing <on|off>",
    humanText("rebuildAnUnavailableDatedImageLocally"),
    "on",
  )
  .requiredOption("--reason <reason>", "reason recorded in the audit log")
  .requiredOption("--yes")
  .action(
    async (o: {
      image: string;
      language?: string[];
      allLanguages?: boolean;
      clearLanguages?: boolean;
      autoUpdate?: string;
      overrideSecurityUpdate?: boolean;
      rebuildIfMissing: string;
      reason: string;
    }) => {
      const selectionModes =
        Number(Boolean(o.allLanguages)) +
        Number(Boolean(o.clearLanguages)) +
        Number((o.language?.length ?? 0) > 0);
      if (selectionModes !== 1)
        throw new AppError(
          "INVALID_OPTION",
          "Choose exactly one of --language, --all-languages, or --clear-languages",
          400,
        );
      let languages = o.clearLanguages ? [] : (o.language ?? []);
      if (o.allLanguages) {
        const catalog = asRecord(
          await request("GET", "/tex-environment/languages"),
        );
        if (catalog.catalogUnavailable === true) {
          throw new AppError(
            "TEX_LANGUAGE_CATALOG_UNAVAILABLE",
            "Cannot use --all-languages while the TeX Live language catalog is unavailable",
            503,
          );
        }
        languages = Array.isArray(catalog.items)
          ? catalog.items
              .map((item) => asRecord(item).id)
              .filter((id): id is string => typeof id === "string")
          : [];
      }
      await runTexMutation("/tex-environment/apply", {
        selector: parseImageSelector(o.image),
        languages,
        ...(o.autoUpdate === undefined
          ? {}
          : {
              autoUpdate: parseOnOff(o.autoUpdate, "auto-update"),
            }),
        ...(o.overrideSecurityUpdate ? { overrideSecurityUpdate: true } : {}),
        rebuildIfMissing: parseOnOff(o.rebuildIfMissing, "rebuild-if-missing"),
        reason: o.reason,
      });
    },
  );
tex.command("history").action(async () => {
  const history = await request("GET", "/tex-environment/operations");
  if (!inMenu || jsonOutput()) return print(history);
  const { items } = asRecord(history);
  if (!Array.isArray(items))
    throw new AppError(
      "INVALID_ADMIN_RESPONSE",
      humanText("texEnvironmentOperationFailed"),
      502,
    );
  process.stdout.write(
    humanText("texHistory") + " " + String(items.length) + "\n",
  );
  for (const item of items) {
    const { id, type, startedAt, updateReason, status } = asRecord(item);
    const fields = { id, type, startedAt, updateReason, status };
    if (
      Object.values(fields).some(
        (value) => value != null && typeof value !== "string",
      )
    )
      throw new AppError(
        "INVALID_ADMIN_RESPONSE",
        humanText("texEnvironmentOperationFailed"),
        502,
      );
    process.stdout.write(textView(fields));
  }
});
tex
  .command("operation")
  .argument("<id>")
  .action(async (id: string) =>
    print(
      await request(
        "GET",
        `/tex-environment/operations/${encodeURIComponent(id)}`,
      ),
    ),
  );
tex
  .command("rollback")
  .option(
    "--override-security-update",
    "allow an affected image or removal of an active signed fix",
  )
  .requiredOption("--reason <reason>", "reason recorded in the audit log")
  .requiredOption("--yes")
  .action(async (o: { reason: string; overrideSecurityUpdate?: boolean }) =>
    runTexMutation("/tex-environment/rollback", {
      reason: o.reason,
      ...(o.overrideSecurityUpdate ? { overrideSecurityUpdate: true } : {}),
    }),
  );
for (const [action, path] of [
  ["revalidate", "/tex-environment/revalidate"],
  ["cleanup", "/tex-environment/cleanup"],
  ["refresh", "/tex-environment/refresh"],
] as const)
  tex
    .command(action)
    .requiredOption("--reason <reason>", "reason recorded in the audit log")
    .requiredOption("--yes")
    .action(async (o: { reason: string }) =>
      runTexMutation(path, { reason: o.reason }),
    );
tex
  .command("packages")
  .argument("[query]")
  .action(async (query?: string) =>
    print(
      await request(
        "GET",
        `/tex-environment/inventory/packages${query ? `?q=${encodeURIComponent(query)}` : ""}`,
      ),
    ),
  );
tex
  .command("fonts")
  .argument("[query]")
  .action(async (query?: string) =>
    print(
      await request(
        "GET",
        `/tex-environment/inventory/fonts${query ? `?q=${encodeURIComponent(query)}` : ""}`,
      ),
    ),
  );

const update = program
  .command("update")
  .description(humanText("updateTheSelfHostedLatexRenderer"));
update.command("status").action(async () => {
  const state = await request("GET", "/updates/state");
  if (!jsonOutput() && asRecord(asRecord(state).policy).mode === "notify") {
    const reason = asRecord(state).policyReason;
    if (reason === "preflight" || reason === "rollback")
      process.stderr.write(
        humanText(
          reason === "preflight" ? "policyPreflight" : "policyRollback",
        ) + "\n",
      );
  }
  print(state);
});
update
  .command("check")
  .argument("[version]")
  .action(async (version?: string) =>
    print(await request("POST", "/updates/check", version ? { version } : {})),
  );
update
  .command("policy")
  .requiredOption("--mode <notify|automatic>")
  .requiredOption("--reason <reason>", "reason recorded in the audit log")
  .requiredOption("--yes")
  .action(async (options: { mode: string; reason: string }) => {
    if (
      !(["notify", "automatic"] as const).includes(
        options.mode as "notify" | "automatic",
      )
    ) {
      throw new AppError(
        "INVALID_OPTION",
        "mode must be notify or automatic",
        400,
      );
    }
    print(
      await request("POST", "/updates/policy", {
        channel: "stable",
        mode: options.mode,
        reason: options.reason,
      }),
    );
  });
update
  .command("refresh")
  .requiredOption("--reason <reason>", "reason recorded in the audit log")
  .requiredOption("--yes")
  .action(async (options: { reason: string }) =>
    print(
      await request("POST", "/updates/refresh", { reason: options.reason }),
    ),
  );
update
  .command("apply")
  .argument("[version]")
  .requiredOption("--reason <reason>", "reason recorded in the audit log")
  .requiredOption("--yes")
  .action(async (version: string | undefined, options: { reason: string }) =>
    runUpdateMutation("/updates/apply", {
      ...(version ? { version } : {}),
      reason: options.reason,
    }),
  );
update
  .command("rollback")
  .requiredOption("--reason <reason>", "reason recorded in the audit log")
  .requiredOption("--yes")
  .action(async (options: { reason: string }) =>
    runUpdateMutation("/updates/rollback", { reason: options.reason }),
  );
update
  .command("operation")
  .argument("<id>")
  .action(async (id: string) =>
    print(
      await request("GET", `/updates/operations/${encodeURIComponent(id)}`),
    ),
  );

const notifications = program.command("notifications");
notifications
  .command("list")
  .option("--all", humanText("notificationAll"))
  .action(async ({ all }: { all?: boolean }) =>
    printNotifications(
      await request("GET", all ? "/notifications?all=true" : "/notifications"),
    ),
  );
notifications
  .command("get")
  .argument("<id>")
  .action(async (id: string) =>
    printNotifications(
      await request("GET", `/notifications/${encodeURIComponent(id)}`),
    ),
  );
notifications
  .command("seen")
  .argument("<id>")
  .requiredOption("--yes")
  .action(async (id: string) =>
    printNotifications(
      await request("POST", `/notifications/${encodeURIComponent(id)}/seen`),
    ),
  );

function printNotifications(value: unknown) {
  if (jsonOutput()) return print(value);
  const describe = (input: unknown) => {
    const item = asRecord(input);
    const cause = item.cause;
    const message = notificationLabel(cause);
    return message ? { message, ...item } : item;
  };
  const { items, delivery } = asRecord(value);
  process.stdout.write(
    textView(
      Array.isArray(items)
        ? {
            items: items.map(describe),
            ...(Array.isArray(delivery) ? { delivery } : {}),
          }
        : describe(value),
    ),
  );
}

configureAdminHelp(program);
const parseInteractive = installPicker(program);
type AdminStdin = Readable & { readonly isTTY?: boolean };
let commandInput: AdminStdin | undefined;
let terminalSecret: string | undefined;
let inMenu = false;

export async function runAdminCli(
  argv = process.argv,
  stdin: AdminStdin = process.stdin,
): Promise<number> {
  // Commander restores its initial option state before every parse.
  commandInput = stdin;
  try {
    await run(argv, stdin);
    return 0;
  } catch (error) {
    if (error === interrupted) return 130;
    if (error === cancelled || error === menuBack) return 1;
    return reportAdminError(error, jsonOutput());
  } finally {
    commandInput = undefined;
  }
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    throw error;
  }
}

if (isMainModule()) {
  const code = await runAdminCli();
  if (code !== 0) process.exitCode = code;
}

function jsonOutput(): boolean {
  const { json, format } = program.opts<{ json?: boolean; format?: string }>();
  return json === true || format === "json";
}

async function run(argv: string[], stdin: AdminStdin): Promise<void> {
  const args = argv.slice(2);
  if (
    !stdin.isTTY ||
    !process.stdout.isTTY ||
    args.some(
      (arg, i) =>
        ["--json", "--help", "-h", "--format=json", "help"].includes(arg) ||
        (arg === "--format" && args[i + 1] === "json"),
    )
  ) {
    await program.parseAsync(argv);
    return;
  }
  const controller = new AbortController();
  const ctx: PickerContext = {
    io: terminalIO(stdin, process.stdout, controller.signal),
    request,
    backup: requestBackup,
    limits: parseBackupRetentionLimits,
  };
  if (args.length) return parseInteractive(ctx, args);
  ctx.menu = { parent: [], controller };
  for (;;) {
    try {
      const invocation = await openAdminMenu(
        program,
        loadRenderEngines,
        menuSettings,
        ctx,
      );
      if (invocation === undefined) return;
      inMenu = true;
      terminalSecret = invocation.secret;
      delete invocation.secret;
      try {
        return await parseInteractive(ctx, invocation.args);
      } finally {
        terminalSecret = undefined;
        inMenu = false;
      }
    } catch (error) {
      if (error !== menuBack) throw error;
    }
  }
}

function addReadCommands(
  group: Command,
  path: string,
  extraFlags: readonly string[] = [],
  getFlags: readonly string[] = [],
): void {
  const list = group
    .command("list")
    .option("--page-size <size>")
    .option("--cursor <cursor>")
    .option("--query <query>");
  for (const flag of extraFlags) list.option(flag);
  list.action(async (filters: Record<string, string>) =>
    print(await request("GET", withQuery(path, filters))),
  );
  const get = group.command("get").argument("<id>");
  for (const flag of getFlags) get.option(flag);
  get.action(async (id: string, filters: Record<string, string>) => {
    const result = await request(
      "GET",
      withQuery(`${path}/${encodeURIComponent(id)}`, filters),
    );
    if (
      path === "/users" &&
      !jsonOutput() &&
      (inMenu || program.opts<{ format?: string }>().format === "text")
    ) {
      const user = asRecord(result);
      const retention = user.retention;
      process.stdout.write(
        textView(
          Array.isArray(retention)
            ? {
                ...user,
                retention: retention.map((row: unknown) =>
                  readableRetentionRow(asRecord(row)),
                ),
              }
            : result,
        ),
      );
      return;
    }
    print(result);
  });
}

interface BackupRetentionOptions {
  maxAgeDays?: string;
  maxGenerations?: string;
  maxTotalBytes?: string;
}

function parseBackupRetentionLimits(options: BackupRetentionOptions) {
  const { maxAgeDays, maxGenerations, maxTotalBytes } = options;
  const days = Number(maxAgeDays);
  const generations = Number(maxGenerations);
  const bytes = Number(maxTotalBytes);
  if (
    ![maxAgeDays, maxGenerations, maxTotalBytes].every(
      (value) => value !== undefined && /^\d+$/.test(value),
    ) ||
    ![days, generations, bytes].every(Number.isSafeInteger) ||
    days < 1 ||
    generations < 1
  )
    throw new AppError(
      "INVALID_OPTION",
      humanText("backupRetentionLimitsRequired"),
      400,
    );
  return {
    maxAgeDays: days,
    maxGenerations: generations,
    maxTotalBytes: bytes,
  };
}

async function request(
  method: string,
  path: string,
  body?: unknown,
  extraHeaders: Readonly<Record<string, string>> = {},
  signal = AbortSignal.timeout(
    method === "POST" &&
      ["/updates/apply", "/updates/rollback", "/updates/refresh"].includes(path)
      ? UPDATE_START_TIMEOUT_MS
      : REQUEST_TIMEOUT_MS,
  ),
  receiptGuidance?: string,
): Promise<unknown> {
  const pending = fetchAdmin(
    await prepareAdminRequest(method, path, body, extraHeaders, signal),
    signal,
  );
  const read = (response: Response) =>
    readAdminResponse(response).catch((error: unknown) => {
      if (signal.aborted) throw requestTimeout();
      if (error instanceof TypeError)
        throw new AppError(
          "ADMIN_CONNECTION_FAILED",
          "The Admin API response was interrupted. Check operation state before retrying a write.",
          503,
        );
      throw error;
    });
  return receiptGuidance === undefined
    ? read(await pending)
    : readApiKeyReceipt(pending, read, receiptGuidance);
}

function fetchAdmin(
  args: [URL, RequestInit],
  signal: AbortSignal,
): Promise<Response> {
  return fetch(...args).catch(() => {
    if (signal.aborted) throw requestTimeout();
    throw new AppError(
      "ADMIN_CONNECTION_FAILED",
      "Could not reach the Admin API. Check connectivity and operation state before retrying a write.",
      503,
    );
  });
}

function requestTimeout(): AppError {
  return new AppError(
    "ADMIN_REQUEST_TIMEOUT",
    "The request timed out. Check operation state before retrying a write.",
    504,
  );
}

async function readAdminResponse(response: Response): Promise<unknown> {
  if (!response.ok) throw await readAdminHttpError(response);
  const body = await response.text();
  if (body === "") return null;
  try {
    return JSON.parse(body) as unknown;
  } catch {
    throw new AppError(
      "INVALID_ADMIN_RESPONSE",
      "The Admin API returned invalid JSON. Check the configured origin and operation state.",
      502,
    );
  }
}

async function readAdminHttpError(response: Response): Promise<AdminHttpError> {
  return new AdminHttpError(
    response.status,
    await response.json().catch(() => null),
  );
}

function issueApiKey(
  path: string,
  body: unknown,
  action: "created" | "rotated",
  match: string,
) {
  const guidance =
    "API key receipt is uncertain. The server may have issued a key. Before retrying, use an active admin credential to check recent entries with " +
    `audit list --action api_key.${action} --result success. ${match} ` +
    "Verify the new key with api-keys get <id>, revoke it with api-keys revoke <id> --yes, then issue a fresh key with api-keys create.";
  return request("POST", path, body, {}, undefined, guidance);
}

interface SourceRenderOptions {
  entrypoint?: string;
  engine?: RenderEngine;
  svg?: boolean;
  idempotencyKey?: string;
}

function renderAdminSource(
  id: string,
  options: SourceRenderOptions & { apiKeyId: string },
) {
  return request(
    "POST",
    `/sources/${encodeURIComponent(id)}/render`,
    {
      apiKeyId: options.apiKeyId,
      entrypoint: options.entrypoint,
      engine: options.engine,
      outputs: options.svg ? ["pdf", "svg"] : ["pdf"],
    },
    { "Idempotency-Key": options.idempotencyKey ?? randomUUID() },
  );
}

function adminBaseUrl(): URL {
  return adminApiBaseUrl(
    process.env.LATEX_RENDER_BASE_URL ?? process.env.LATEX_RENDER_ADMIN_API_URL,
    PUBLIC_ORIGIN,
    process.env.LATEX_RENDER_TRUSTED_ADMIN_ORIGINS,
  );
}

async function prepareAdminRequest(
  method: string,
  path: string,
  body?: unknown,
  extraHeaders: Readonly<Record<string, string>> = {},
  signal?: AbortSignal,
): Promise<[URL, RequestInit]> {
  const base = adminBaseUrl();
  const accessId = process.env.CF_ACCESS_CLIENT_ID,
    accessSecret = process.env.CF_ACCESS_CLIENT_SECRET;
  if (Boolean(accessId) !== Boolean(accessSecret))
    throw new AppError(
      "CONFIG_REQUIRED",
      "Configure both Cloudflare Access service-token fields, or neither for Standalone",
      400,
    );
  const url = new URL(`${ADMIN_API_PREFIX}${path}`, base);
  return [
    url,
    {
      method,
      headers: {
        Authorization: `Bearer ${await loadKey()}`,
        "Accept-Language": terminalDisplayLocale(process.env),
        ...(accessId && accessSecret
          ? {
              "CF-Access-Client-Id": accessId,
              "CF-Access-Client-Secret": accessSecret,
            }
          : {}),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...extraHeaders,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "error",
      ...(signal === undefined ? {} : { signal }),
    },
  ];
}

function requireDownloadReason(reason: string | undefined) {
  if (!adminMutationReasonSchema.safeParse(reason).success)
    throw new AppError(
      "INVALID_OPTION",
      "Give a reason with --reason using 1–500 characters.",
      400,
    );
}

async function download(
  path: string,
  destination: string,
  body?: unknown,
): Promise<void> {
  const temporary = await mkdtemp(
    join(dirname(destination), ".latex-renderer-download-"),
  );
  const signal = AbortSignal.timeout(TRANSFER_TIMEOUT_MS);
  try {
    const response = await fetchAdmin(
      await prepareAdminRequest(
        body === undefined ? "GET" : "POST",
        path,
        body,
        {},
        signal,
      ),
      signal,
    );
    if (!response.ok) throw await readAdminHttpError(response);
    if (response.body === null)
      throw new AppError(
        "DOWNLOAD_EMPTY",
        "The download returned no content",
        502,
      );
    const staged = join(temporary, "download");
    await pipeline(
      Readable.fromWeb(
        response.body as import("node:stream/web").ReadableStream<Uint8Array>,
      ),
      createWriteStream(staged, { flags: "wx", mode: 0o600 }),
      { signal },
    );
    await link(staged, destination);
  } catch (error) {
    if (signal.aborted) throw requestTimeout();
    throw error;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

function operationError(
  kind: "tex" | "update",
  reason: "FAILED" | "UNCONFIRMED",
  id?: string,
): AppError {
  const lookup = id ? `${kind} operation ${id}` : `${kind} status`;
  return new AppError(
    `${kind.toUpperCase()}_OPERATION_${reason}`,
    reason === "FAILED"
      ? `Operation failed. Check: ${lookup}`
      : `Operation result is unconfirmed. Check ${lookup} before resubmitting.`,
    reason === "FAILED" ? 500 : 503,
    id === undefined ? undefined : { operationId: id },
  );
}

function startOperation(kind: "tex" | "update", path: string, body: unknown) {
  return request("POST", path, body).catch((error: unknown) => {
    if (
      error instanceof AppError &&
      ([
        "ADMIN_CONNECTION_FAILED",
        "ADMIN_REQUEST_TIMEOUT",
        "INVALID_ADMIN_RESPONSE",
      ].includes(error.code) ||
        (error instanceof AdminHttpError &&
          error.code === "ADMIN_HTTP_ERROR" &&
          (error.status === 408 || error.status >= 500)))
    )
      throw operationError(kind, "UNCONFIRMED");
    throw error;
  });
}

function operationProgress(
  kind: "tex" | "update",
  operationId: string,
  status?: string,
): void {
  if (jsonOutput()) {
    process.stderr.write(
      `${JSON.stringify({ progress: { operation: kind, operationId, status } })}\n`,
    );
    return;
  }
  if (kind === "tex" && status === "reconnecting") {
    process.stderr.write(
      humanText("texEnvironmentReconnectingToAdminApi") + "\n",
    );
    return;
  }
  if (terminalLocale !== "en") {
    const line =
      status === undefined
        ? formatTerminal(words.operation, { id: operationId })
        : formatTerminal(words.operationState, { id: operationId, status });
    process.stderr.write(wrapTerminal(line, process.stderr.columns) + "\n");
    return;
  }
  const label = kind === "tex" ? "TeX environment" : "Application update";
  process.stderr.write(
    status === undefined
      ? `${label} operation: ${operationId}\n`
      : `${label}: ${status}\n`,
  );
}

async function runTexMutation(path: string, body: unknown): Promise<void> {
  const final = await waitTexOperation(await startOperation("tex", path, body));
  print(final);
  const value = asRecord(final);
  if (value.status === "failed" && typeof value.id === "string")
    throw operationError("tex", "FAILED", value.id);
}

async function waitTexOperation(initial: unknown): Promise<unknown> {
  const { id } = asRecord(initial);
  if (typeof id !== "string" || !/^imgop_[A-Za-z0-9_-]{1,100}$/.test(id))
    throw operationError("tex", "UNCONFIRMED");
  operationProgress("tex", id);
  const deadline = performance.now() + 90 * 60_000;
  let lastStatus = "";
  let failures = 0;
  while (performance.now() < deadline) {
    let current: unknown;
    try {
      current = await request(
        "GET",
        `/tex-environment/operations/${encodeURIComponent(id)}`,
        undefined,
        {},
        AbortSignal.timeout(
          Math.max(
            1,
            Math.min(
              REQUEST_TIMEOUT_MS,
              Math.floor(deadline - performance.now()),
            ),
          ),
        ),
      );
      failures = 0;
    } catch (error) {
      if (
        ++failures >= 60 ||
        (error instanceof AdminHttpError &&
          [401, 403, 404].includes(error.status))
      )
        throw operationError("tex", "UNCONFIRMED", id);
      if (lastStatus !== "reconnecting") {
        operationProgress("tex", id, "reconnecting");
        lastStatus = "reconnecting";
      }
      await sleep(1_000);
      continue;
    }
    const record = asRecord(current);
    if (record.id !== id) throw operationError("tex", "UNCONFIRMED", id);
    const status =
      record.status === "running" ||
      record.status === "succeeded" ||
      record.status === "failed"
        ? record.status
        : "unknown";
    if (status !== lastStatus) {
      operationProgress("tex", id, status);
      lastStatus = status;
    }
    if (status === "succeeded" || status === "failed") return current;
    await sleep(1_500);
  }
  throw operationError("tex", "UNCONFIRMED", id);
}

async function runUpdateMutation(path: string, body: unknown): Promise<void> {
  const final = await waitUpdateOperation(
    await startOperation("update", path, body),
  );
  print(final);
  const value = asRecord(final);
  if (
    (value.status === "unconfirmed" || value.status === "failed") &&
    typeof value.id === "string"
  )
    throw operationError(
      "update",
      value.status === "failed" ? "FAILED" : "UNCONFIRMED",
      value.id,
    );
}

async function waitUpdateOperation(initial: unknown): Promise<unknown> {
  const { id } = asRecord(initial);
  if (typeof id !== "string" || !/^updop_[A-Za-z0-9_]{1,100}$/.test(id))
    throw operationError("update", "UNCONFIRMED");
  try {
    return await pollUpdateOperation(initial, {
      read: (id, timeoutMs) =>
        request(
          "GET",
          `/updates/operations/${encodeURIComponent(id)}`,
          undefined,
          {},
          AbortSignal.timeout(timeoutMs),
        ),
      sleep,
      now: () => performance.now(),
      onOperation: (id) => operationProgress("update", id),
      onStatus: (status) => operationProgress("update", id, status),
    });
  } catch (error) {
    if (error instanceof UpdateOperationUnconfirmedError)
      throw operationError(
        "update",
        "UNCONFIRMED",
        error.operationId ?? undefined,
      );
    throw error;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function saveKey(key: string): Promise<void> {
  const credentialPath = adminCredentialPath();
  await mkdir(dirname(credentialPath), { recursive: true, mode: 0o700 });
  const temporary = `${credentialPath}.part-${randomUUID()}`;
  try {
    if (process.platform === "win32") saveWindowsKey(temporary, key);
    else {
      await writeFile(temporary, key, { mode: 0o600, flag: "wx" });
      await chmod(temporary, 0o600);
    }
    await rename(temporary, credentialPath);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}
// Forgets the key on this computer only. api-keys revoke ends its validity.
async function removeKey(): Promise<boolean> {
  try {
    await unlink(adminCredentialPath());
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw new AppError(
      "CREDENTIAL_REMOVAL_FAILED",
      "The stored Admin API credential could not be removed.",
      500,
    );
  }
}
async function loadKey(): Promise<string> {
  if (process.env.LATEX_RENDER_ADMIN_API_KEY)
    return process.env.LATEX_RENDER_ADMIN_API_KEY;
  const credentialPath = adminCredentialPath();
  const missing = () =>
    new AppError(
      "CREDENTIAL_MISSING",
      "No Admin API credential is available. Use auth login --api-key-stdin.",
      401,
    );
  if (process.platform !== "win32") {
    const info = await lstat(credentialPath).catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        throw missing();
      throw error;
    });
    if (
      !info.isFile() ||
      (info.mode & 0o077) !== 0 ||
      info.uid !== (process.geteuid?.() ?? info.uid)
    )
      throw new AppError(
        "CREDENTIAL_PERMISSIONS",
        "Admin credential must be a regular file owned by the current user with mode 0600",
        401,
      );
    const key = (await readFile(credentialPath, "utf8")).trim();
    if (!key) throw missing();
    return key;
  }
  const key = loadWindowsKey(credentialPath);
  if (key === undefined) throw missing();
  return key;
}
async function readStdin(): Promise<string> {
  if (terminalSecret !== undefined) {
    const value = terminalSecret;
    terminalSecret = undefined;
    return boundedCredential(value);
  }
  const guidance =
    "Supply the credential by redirecting stdin, then close the stream.";
  const stdin = commandInput ?? process.stdin;
  if (stdin.isTTY) throw new AppError("INPUT_REQUIRED", guidance, 400);
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  let value = "";
  stdin.setEncoding("utf8");
  addAbortSignal(signal, stdin);
  try {
    for await (const chunk of stdin)
      value = boundedCredential(value + String(chunk));
  } catch (error) {
    if (signal.aborted) throw new AppError("INPUT_TIMEOUT", guidance, 400);
    throw error;
  }
  if (value === "" || value === "\n" || value === "\r\n")
    throw new AppError("INPUT_REQUIRED", guidance, 400);
  return value;
}

function boundedCredential(value: string): string {
  if (Buffer.byteLength(value, "utf8") > 8192)
    throw new AppError(
      "INPUT_TOO_LARGE",
      "Credential input exceeds the size limit",
      400,
    );
  return value;
}
function print(value: unknown): void {
  if (program.opts<{ format?: string }>().format === "text") {
    process.stdout.write(textView(value));
    return;
  }
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}
function parseOnOff(value: string, name: string): boolean {
  if (value === "on") return true;
  if (value === "off") return false;
  throw new AppError("INVALID_OPTION", `${name} must be on or off`, 400);
}
function parseImageSelector(value: string): {
  mode: "latest" | "date" | "revision" | "weekly" | "monthly" | "digest";
  value?: string | null;
} {
  if (value === "latest") return { mode: "latest", value: null };
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return { mode: "date", value };
  if (/^\d{4}-\d{2}-\d{2}-r(?:[2-9]|[1-9]\d)$/.test(value))
    return { mode: "revision", value };
  if (/^monthly:\d{4}-(?:0[1-9]|1[0-2])$/.test(value))
    return { mode: "monthly", value: value.slice(8) };
  if (/^weekly:\d{4}-W(?:0[1-9]|[1-4]\d|5[0-3])$/.test(value))
    return { mode: "weekly", value: value.slice(7) };
  if (/^sha256:[a-f0-9]{64}$/.test(value)) return { mode: "digest", value };
  throw new AppError(
    "INVALID_IMAGE_SELECTOR",
    "Image must be latest, YYYY-MM-DD, YYYY-MM-DD-rN (2-99), weekly:YYYY-Www (01-53), monthly:YYYY-MM, or sha256:<digest>",
    400,
  );
}
