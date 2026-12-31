import { reviewTerminal, reviewContent } from "./terminal-approval.mjs";
import { retentionCode } from "../../packages/server-setup-core/src/retention-options.mjs";
import { setupEnvironmentInventory } from "./server-settings-inventory.mjs";
import { freshImageUpdatePolicy } from "./image-update-policy.mjs";
import { Buffer } from "node:buffer";
import { createHmac, timingSafeEqual } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { parseArgs, TextDecoder } from "node:util";
import { setTimeout, clearTimeout } from "node:timers";
import { formatTerminal } from "../../packages/server-setup-core/src/terminal-messages.mjs";
import {
  initialServerSetupDefaults,
  lanHttpsInterfaceChoices,
  patchServerSetupReview,
  reviewServerSetupReadiness,
  SERVER_SETUP_SETTINGS,
  serverRuntimeReviewEnvironment,
  setupSettingsDiff,
  setupSettingsPatch,
  setupSettingsView,
  validateServerInitialInput,
  validateSetupOwnerRequest,
} from "../../packages/server-setup-core/src/index.mjs";
import { networkInterfaces } from "node:os";
import { installationSetupUnits } from "./server-setup-units.mjs";
import {
  setupExternalSteps,
  setupReviewWarnings,
} from "./setup-resource-review.mjs";
import {
  returnError,
  serverConfigHelp,
  serverConfigText,
  serverLanguage,
} from "./server-config-help.mjs";
import {
  rendererOutputModeHelp,
  rendererOutputRuntimeState,
  rendererOutputStatus,
  tmpfsOutputWarning,
} from "./renderer-output-settings.mjs";

function outputStatus(api, runtime) {
  if (api?.setupOutputStatus) return api.setupOutputStatus(runtime);
  const environment = Object.fromEntries(
    serverRuntimeReviewEnvironment(runtime),
  );
  if (environment.RENDERER_OUTPUT_MODE === "auto")
    return rendererOutputStatus(null);
  return rendererOutputStatus(rendererOutputRuntimeState(environment, null));
}

const errorClasses = {
  HOSTNAME_METHODS_UNPROVEN: [3, serverLanguage().t.hostnameUnproven],
  RETURN_TERMINAL_REQUIRED: [2, returnError("RETURN_TERMINAL_REQUIRED")],
  RETURN_CANCELLED: [2, returnError("RETURN_CANCELLED")],
  OIDC_TERMINAL_REQUIRED: [
    2,
    "Use an interactive terminal. To inspect the status, run server auth oidc status.",
  ],
  OIDC_CANCELLED: [2, "Cancelled or timed out. No approval was applied."],
  INVALID_INPUT: [
    2,
    "Check the command, setting types and applicable scope with server config schema.",
  ],
  UNSUPPORTED_DEPLOYMENT_MIGRATION: [
    2,
    "Existing setup preserves the deployment mode. Migration between Cloudflare and Standalone is unsupported.",
  ],
  STALE_APPROVAL: [
    2,
    "The host or candidate changed. Preview again before applying.",
  ],
  PERMISSION_DENIED: [
    3,
    "Run with sudo on the server and use regular private secret files owned by root or the invoking account.",
  ],
  OWNER_NOT_READY: [
    3,
    "Prepare an active Owner on the target sign-in method first.",
  ],
  AUTH_CREDENTIALS_NOT_READY: [
    3,
    "Prepare the required authentication secrets first.",
  ],
  OWNER_ALREADY_PREPARED: [
    2,
    "The Owner has this login method. Use --secret-only for an OIDC secret update.",
  ],
  ACTIVE_OIDC_PROVIDER: [
    2,
    "Disable the active OIDC provider before staging a secret for a different issuer or client.",
  ],
  OIDC_SECRET_REQUIRED: [
    3,
    "Stage an OIDC client secret for the selected issuer and client ID before applying.",
  ],
  OIDC_SECRET_PATH_MIGRATION_REQUIRED: [
    3,
    "Migrate OIDC_CLIENT_SECRET_FILE to the managed secret slot before applying.",
  ],
  OWNER_PREPARATION_COMMITTED: [
    4,
    "Owner preparation committed. Review the credential and host state before retrying.",
  ],
  OWNER_PREPARATION_INDETERMINATE: [
    4,
    "The Owner preparation result could not be verified. Check the credential and host state before retrying.",
  ],
  MUTATION_LOCK_BUSY: [
    4,
    "Another host operation is running. Check status before retrying.",
  ],
  HOST_INVENTORY_UNAVAILABLE: [
    4,
    "The installed server release does not provide an effective settings inventory. Update the server release before using config list or get.",
  ],
  OPERATION_FAILED: [
    4,
    "Setup failed. Check server config status and the local service state before retrying.",
  ],
  RECOVERY_REQUIRED: [
    5,
    "Inspect server config status, then run server config recover.",
  ],
  RETENTION_ALREADY_CONFIGURED: [
    2,
    "Use the Admin Web or admin backup retention to change an existing policy.",
  ],
  RETENTION_CONFIRMATION_REQUIRED: [
    2,
    "Review the current backup deletion plan and confirm again.",
  ],
};

const maxSecrets = 600 * 1024;
const approvals = /^v1\.[a-f0-9]{64}$/;
const commands = [
  "schema",
  "list",
  "get",
  "preview",
  "apply",
  "status",
  "recover",
  "ingress-policy",
  "backup-retention",
];
const retentionFlags = {
  "max-age-days": "maxAgeDays",
  "max-generations": "maxGenerations",
  "max-total-bytes": "maxTotalBytes",
};
const usage = [
  "server config schema",
  "server config list [--scope initial|existing|ingress]",
  "server config get NAME [--scope initial|existing|ingress]",
  "server config preview|apply [--scope initial|existing|ingress] --set NAME=VALUE [--set ...] [--reset NAME] [--file PATCH.json] [--approval ID] [--reason TEXT]",
  "server config status|recover",
  "server config ingress-policy status",
  "server config ingress-policy preview adopt|disable|enable",
  "server config ingress-policy apply adopt|disable|enable --approval ID",
  "server config backup-retention [--create | --max-age-days DAYS --max-generations COUNT --max-total-bytes BYTES [--confirm PREVIEW_TOKEN]]",
  "server auth prepare-owner --owner-id ID --method password|oidc|cloudflare-access [--set NAME=VALUE] [--approval ID]",
  "server auth oidc status | confirm --owner-id ID | discard",
  "server auth return",
  "server config|auth COMMAND --help",
  "server config|auth COMMAND ... --format json|text",
];

function fail(code, message) {
  throw Object.assign(new Error(message ?? errorClasses[code][1]), {
    setupCode: code,
    publicMessage: message,
  });
}

const fileFields = {
  "approval-key-file": "approvalKey",
  "owner-password-file": "password",
  "owner-subject-file": "subject",
  "oidc-client-secret-file": "oidcClientSecret",
  "tls-cert-file": "certificate",
  "tls-key-file": "privateKey",
  "lan-invitation-file": "lanInvitation",
};

const formats = ["json", "text"];

// Failures use the requested format too, so this does not need valid arguments.
function requestedText(args) {
  return args.some(
    (arg, index) =>
      arg === "--format=text" ||
      (arg === "--format" && args[index + 1] === "text"),
  );
}

function helpRequest(args) {
  const rest = args.filter(
    (arg, index) =>
      !/^--format=(?:json|text)$/.test(arg) &&
      !(arg === "--format" && formats.includes(args[index + 1])) &&
      !(args[index - 1] === "--format" && formats.includes(arg)),
  );
  const [group, name, flag] = rest;
  if (rest.length === 2 && name === "--help") return { action: "help" };
  if (
    rest.length === 3 &&
    flag === "--help" &&
    (group === "auth"
      ? ["prepare-owner", "oidc", "return"].includes(name)
      : commands.includes(name))
  )
    return { action: "help", name: `server ${group} ${name}` };
}

export function parseServerConfigArgs(args) {
  return parseCommand(args, false);
}

function parseCommand(args, allowReview) {
  const owner = args[0] === "auth";
  const action = args[1];
  const oidc = owner && action === "oidc";
  const returning = owner && action === "return";
  const policy = action === "ingress-policy";
  if (
    (policy || oidc || returning) &&
    ((policy && args[0] !== "config") ||
      args.includes("--") ||
      args.filter((arg) => arg === "--format" || arg.startsWith("--format="))
        .length > 1)
  )
    fail("INVALID_INPUT");
  if (args[0] === "config" && action === "hostname") {
    if (args.length !== 3 || !["change", "return", "recover"].includes(args[2]))
      fail("INVALID_INPUT");
    return { action, operation: args[2] };
  }
  const help = helpRequest(args);
  if (help) return help;
  if (
    !(owner
      ? action === "prepare-owner" || oidc || returning
      : args[0] === "config" && commands.includes(action))
  )
    fail("INVALID_INPUT");
  const change = ["preview", "apply", "prepare-owner"].includes(action);
  const string = { type: "string" };
  const boolean = { type: "boolean" };
  const options = {
    format: string,
    ...(["get", "list", "preview", "apply"].includes(action)
      ? { scope: string }
      : {}),
    ...(change
      ? {
          set: { ...string, multiple: true },
          reset: { ...string, multiple: true },
          file: string,
          "secrets-file": string,
          "secrets-stdin": boolean,
          ...Object.fromEntries(
            Object.keys(fileFields).map((name) => [name, string]),
          ),
        }
      : {}),
    ...(action === "apply" || action === "prepare-owner" || policy
      ? { approval: string }
      : {}),
    ...(action === "apply" ? { reason: string } : {}),
    ...(action === "backup-retention"
      ? {
          create: boolean,
          confirm: string,
          ...Object.fromEntries(
            Object.keys(retentionFlags).map((flag) => [flag, string]),
          ),
        }
      : {}),
    ...(oidc
      ? { "owner-id": string }
      : action === "prepare-owner"
        ? {
            "owner-id": string,
            method: string,
            "secret-only": boolean,
            "owner-login": string,
          }
        : {}),
    ...(change && !owner
      ? {
          "release-candidate": string,
          "deployment-user": string,
          "owner-name": string,
          "owner-login": string,
          "owner-email": string,
        }
      : {}),
  };
  let parsed;
  try {
    parsed = parseArgs({
      args: args.slice(2),
      options,
      tokens: true,
      allowPositionals: action === "get" || policy || oidc,
    });
  } catch {
    fail("INVALID_INPUT");
  }
  const { positionals, tokens, values } = parsed;
  const single = tokens.filter(
    (token) =>
      token.kind === "option" && !["reset", "set"].includes(token.name),
  );
  if (
    new Set(single.map((token) => token.name)).size !== single.length ||
    (action === "get" && positionals.length !== 1) ||
    (values.format !== undefined && !formats.includes(values.format)) ||
    (values.scope &&
      !["initial", "existing", "ingress"].includes(values.scope)) ||
    (action === "apply" &&
      !values.approval &&
      (!allowReview ||
        values.approval !== undefined ||
        values.format === "json" ||
        values["secrets-stdin"])) ||
    (values.approval && !approvals.test(values.approval)) ||
    (values["secrets-file"] && values["secrets-stdin"]) ||
    ((values["secrets-file"] || values["secrets-stdin"]) &&
      Object.keys(fileFields).some((name) => Object.hasOwn(values, name)))
  )
    fail("INVALID_INPUT");
  if (
    values.reason !== undefined &&
    (!values.reason.trim() ||
      values.reason.length > 500 ||
      /\p{Cc}/u.test(values.reason))
  )
    fail("INVALID_INPUT", "Use a --reason of 1 to 500 characters on one line.");
  if (oidc) {
    const [operation] = positionals;
    const id = values["owner-id"];
    if (
      positionals.length !== 1 ||
      (operation === "confirm"
        ? !/^user_[a-f0-9]{32}$/.test(id ?? "")
        : !["status", "discard"].includes(operation) || id !== undefined)
    )
      fail("INVALID_INPUT");
    return { action, operation, values };
  }
  if (policy) {
    const [operation, transition] = positionals;
    if (
      operation === "status"
        ? positionals.length !== 1 || values.approval !== undefined
        : !["preview", "apply"].includes(operation) ||
          positionals.length !== 2 ||
          !["adopt", "disable", "enable"].includes(transition) ||
          (operation === "apply"
            ? !approvals.test(values.approval ?? "")
            : values.approval !== undefined)
    )
      fail("INVALID_INPUT");
    return { action, values, operation, transition };
  }
  return { action, values, name: positionals[0] };
}

async function readFileInput(path, maximum, secret, invokingUid) {
  const handle = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  const bytes = Buffer.alloc(maximum + 1);
  try {
    const info = await handle.stat();
    if (
      !info.isFile() ||
      info.size > maximum ||
      (secret &&
        (![0, invokingUid].includes(info.uid) ||
          (info.mode & 0o7077) !== 0 ||
          info.nlink !== 1))
    )
      fail(secret ? "PERMISSION_DENIED" : "INVALID_INPUT");
    let length = 0;
    while (length < bytes.length) {
      const read = await handle.read(
        bytes,
        length,
        bytes.length - length,
        null,
      );
      if (!read.bytesRead) break;
      length += read.bytesRead;
    }
    const after = await handle.stat();
    if (
      length !== info.size ||
      after.mtimeMs !== info.mtimeMs ||
      after.ctimeMs !== info.ctimeMs
    )
      fail(secret ? "PERMISSION_DENIED" : "INVALID_INPUT");
    return new TextDecoder("utf-8", { fatal: true }).decode(
      bytes.subarray(0, length),
    );
  } finally {
    bytes.fill(0);
    await handle.close();
  }
}

async function readStdin(input) {
  if (input.isTTY)
    fail(
      "INVALID_INPUT",
      "Pipe a private input document into --secrets-stdin.",
    );
  const chunks = [];
  let length = 0;
  let timer;
  try {
    return await Promise.race([
      (async () => {
        for await (const bytes of input) {
          const chunk = Buffer.from(bytes);
          chunks.push(chunk);
          length += chunk.length;
          if (length > maxSecrets)
            fail("INVALID_INPUT", "Secret input exceeds the size limit.");
        }
        const bytes = Buffer.concat(chunks);
        try {
          return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        } finally {
          bytes.fill(0);
        }
      })(),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          input.destroy();
          reject(Object.assign(new Error(), { setupCode: "INVALID_INPUT" }));
        }, 30_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    for (const chunk of chunks) chunk.fill(0);
  }
}

function privateRecord(value, fields) {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !fields.includes(key))
  )
    fail(
      "INVALID_INPUT",
      "The private input document contains unsupported fields.",
    );
  return value;
}

async function readCredentials(values, input, uid) {
  if (values["secrets-stdin"]) return JSON.parse(await readStdin(input));
  if (values["secrets-file"])
    return JSON.parse(
      await readFileInput(values["secrets-file"], maxSecrets, true, uid),
    );
  const result = {};
  for (const [option, field] of Object.entries(fileFields)) {
    if (!Object.hasOwn(values, option)) continue;
    let content = await readFileInput(
      values[option],
      field === "certificate" ? 512 * 1024 : 16 * 1024,
      true,
      uid,
    );
    if (["certificate", "privateKey"].includes(field))
      (result.tls ??= {})[field] = content;
    else {
      content = content.replace(/\r?\n$/, "");
      if (field === "password" || field === "subject")
        (result.owner ??= {})[field] = content;
      else result[field] = content;
    }
  }
  return result;
}

function parseFlagValue(name, raw) {
  if (!Object.hasOwn(SERVER_SETUP_SETTINGS, name)) fail("INVALID_INPUT");
  const code = retentionCode(name, raw);
  if (code !== undefined) return code;
  switch (SERVER_SETUP_SETTINGS[name].type) {
    case "boolean":
      if (["true", "false"].includes(raw)) return raw === "true";
      break;
    case "integer":
      if (/^(?:0|[1-9][0-9]*)$/.test(raw)) return Number(raw);
      break;
    case "string[]":
      return raw.split(",");
    default:
      return raw;
  }
  fail("INVALID_INPUT", `Invalid type for ${name}.`);
}

async function readPatch(values, uid) {
  const patch = values.file
    ? setupSettingsPatch(
        JSON.parse(await readFileInput(values.file, 128 * 1024, false, uid)),
      )
    : {};
  const set = (name, value) => {
    if (
      !Object.hasOwn(SERVER_SETUP_SETTINGS, name) ||
      Object.hasOwn(patch, name)
    )
      fail("INVALID_INPUT");
    patch[name] = value;
  };
  for (const item of values.set ?? []) {
    const equals = item.indexOf("=");
    if (equals < 1) fail("INVALID_INPUT");
    const name = item.slice(0, equals);
    set(name, parseFlagValue(name, item.slice(equals + 1)));
  }
  for (const name of values.reset ?? []) set(name, null);
  return patch;
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, canonical(value[key])]),
  );
}

export function setupApprovalId(key, binding) {
  return (
    "v1." +
    createHmac("sha256", key)
      .update("n624-latex server setup approval v1\0")
      .update(JSON.stringify(canonical(binding)))
      .digest("hex")
  );
}

export function assertSetupApproval(expected, actual) {
  if (
    !approvals.test(actual ?? "") ||
    !timingSafeEqual(Buffer.from(expected), Buffer.from(actual))
  )
    fail("STALE_APPROVAL");
}

function initialCredentials(values, candidate, privateInput) {
  const owner = privateRecord(privateInput.owner ?? {}, [
    "displayName",
    "email",
    "loginName",
    "password",
    "subject",
  ]);
  const input = { ...privateInput, owner: { ...owner } };
  for (const [arg, name] of [
    ["owner-name", "displayName"],
    ["owner-email", "email"],
    ["owner-login", "loginName"],
  ]) {
    if (!Object.hasOwn(values, arg)) continue;
    if (Object.hasOwn(owner, name)) fail("INVALID_INPUT");
    input.owner[name] = values[arg];
  }
  if (values["deployment-user"]) {
    if (Object.hasOwn(input, "deploymentUser")) fail("INVALID_INPUT");
    input.deploymentUser = values["deployment-user"];
  }
  const checked = validateServerInitialInput(candidate, input);
  if (!checked.deploymentUser)
    fail("INVALID_INPUT", "Specify an existing non-root --deployment-user.");
  return checked;
}

function ownerRequest(values, credentials) {
  const owner = privateRecord(credentials.owner ?? {}, ["password", "subject"]);
  const {
    method,
    "owner-id": ownerId,
    "owner-login": loginName,
    "secret-only": secretOnly = false,
  } = values;
  try {
    if (
      (secretOnly && Object.keys(owner).length) ||
      (method === "password"
        ? Object.hasOwn(owner, "subject")
        : Object.hasOwn(owner, "password"))
    )
      throw new Error("Unexpected Owner credential");
    return validateSetupOwnerRequest({
      method,
      ownerId,
      loginName,
      secretOnly,
      ...owner,
      oidcClientSecret: credentials.oidcClientSecret,
    });
  } catch {
    fail(
      "INVALID_INPUT",
      "Supply an active Owner ID and an explicit credential matching the target method.",
    );
  }
}

function settingsResult(settings, scope) {
  return {
    scope,
    managerIdleEnabled:
      settings.find((setting) => setting.name === "idle.runtimeMode")
        ?.effective === "compact",
    settings,
  };
}

function previewResult(
  scope,
  candidate,
  reviewed,
  retention,
  id,
  redact,
  externalSteps,
  output,
) {
  const diff = setupSettingsDiff(
    reviewed.current,
    candidate,
    reviewed.overrides,
  );
  return {
    status: "previewed",
    scope,
    output,
    approval: id,
    validation: {
      valid: true,
      ownerReady: reviewed.ownerReady ?? null,
      hostPreflight: reviewed.unchanged ? "not-needed" : "deferred-until-apply",
      requiredCredentialFiles: reviewServerSetupReadiness(candidate, {
        previous: scope === "initial" ? undefined : reviewed.current,
      }).requiredCredentialFiles.map((file) => file.id),
    },
    diff: reviewed.unchanged ? [] : diff,
    credentialChanges: reviewed.credentialChanges ?? [],
    ...(scope === "ingress"
      ? { generatedConfigChanges: reviewed.generatedConfigChanges }
      : {}),
    warnings: reviewed.unchanged
      ? []
      : setupReviewWarnings(
          diff.filter(({ shadowed }) => shadowed),
          candidate,
          reviewed.overrides,
        ),
    impact: {
      changes: !reviewed.unchanged,
      services: reviewed.units,
      ...(candidate.deployment.authentication.deployment.mode === "standalone"
        ? {
            trustLoopbackProxy:
              (candidate.operator?.trustLoopbackProxy ??
                reviewed.current?.operator?.trustLoopbackProxy) === true,
          }
        : {}),
      ...(scope === "initial"
        ? { imageUpdatePolicy: reviewed.imageUpdatePolicy ?? null }
        : {}),
      cloudflareExternalSteps: externalSteps,
      ...retention,
      ...(redact ? { credentialsSubmitted: true } : {}),
    },
  };
}

export async function applyPreparedInitial(
  context,
  api,
  release,
  { candidate, credentials, machineId, reviewed, resumed },
) {
  const scope = "initial";
  let expected = reviewed;
  if (!resumed)
    expected = await api.inspectSetupOperation(scope, candidate, credentials);
  if (
    expected.binding.envelope.baseSha256 !==
      (reviewed.binding.preparedBaseSha256 ??
        reviewed.binding.envelope.baseSha256) ||
    expected.binding.pendingId !== reviewed.binding.pendingId
  )
    fail("STALE_APPROVAL");
  const result = await api.applySetupOperation(
    scope,
    candidate,
    credentials,
    async (actual) => {
      if (machineId !== (await context.machineIdentity()))
        fail("STALE_APPROVAL");
      if (JSON.stringify(expected.binding) !== JSON.stringify(actual.binding))
        fail("STALE_APPROVAL");
    },
    release,
  );
  await context.finish(release);
  return {
    status: result.unchanged ? "unchanged" : "applied",
    scope,
    output: outputStatus(api, candidate.runtime),
  };
}

function checkedSince(value) {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString() !== value
  )
    fail("OPERATION_FAILED");
  return value;
}

function requireAuthenticationHost(state) {
  if (!state?.release || !state.configured || !state.hasDb)
    fail("INVALID_INPUT");
  if (state.installationPending || state.preparation) fail("RECOVERY_REQUIRED");
}

async function authenticationReturnCommand(context, input, terminal) {
  if (!input?.isTTY || input.isRaw || !terminal?.isTTY)
    fail("RETURN_TERMINAL_REQUIRED");
  let state;
  try {
    state = await context.state();
  } catch {
    fail("OPERATION_FAILED");
  }
  requireAuthenticationHost(state);
  let applied;
  try {
    const { t, setup } = serverLanguage();
    const modes = {
      password: setup.password,
      native: setup.passwordAndOidc,
      oidc: "OIDC",
      "cloudflare-access": "Cloudflare Access",
    };
    applied = await context.authenticationReturn(state.release, {
      choice: (policy, retained) =>
        [
          t.returnSafety,
          formatTerminal(t.returnChoice, { policy, retained }),
        ].join(" "),
      owner: () => t.returnOwner,
      pairing: () => t.returnPairing,
      approve: (kind, mode, word) =>
        formatTerminal(t.returnApprove, {
          choice: kind === "policy" ? "POLICY" : "RETAINED",
          mode: modes[mode],
          word,
        }),
    });
  } catch {
    // Never classify a loader, terminal or backend exception by its contents.
    fail("OPERATION_FAILED");
  }
  if (applied === false) fail("RETURN_CANCELLED");
  if (applied !== true) fail("OPERATION_FAILED");
  return { status: "returned" };
}

async function oidcCommand({ operation, values }, api, input, terminal) {
  if (operation === "status") {
    const { currentConfirmed, present, since } =
      await api.setupOidcRetentionStatus();
    if (
      typeof currentConfirmed !== "boolean" ||
      typeof present !== "boolean" ||
      (!present && since !== null)
    )
      fail("OPERATION_FAILED");
    return {
      currentConfirmed,
      present,
      since: present ? checkedSince(since) : null,
    };
  }
  if (!input?.isTTY || !terminal?.isTTY) fail("OIDC_TERMINAL_REQUIRED");
  const { t } = serverLanguage();
  const controller = new globalThis.AbortController();
  const cancel = () => controller.abort();
  let reader, timer;
  const escape = (_text, key) => {
    if (key.name === "escape") cancel();
  };
  async function ask(message, answer) {
    if (!reader) {
      // Never echo a misplaced credential or retain it in terminal history.
      const muted = new Writable({
        write(_chunk, _encoding, done) {
          done();
        },
      });
      reader = createInterface({
        input,
        output: muted,
        terminal: true,
        historySize: 0,
      });
      input.prependListener("keypress", escape);
      input.prependListener("end", cancel);
      reader.on("SIGINT", cancel);
      reader.on("close", cancel);
      timer = setTimeout(cancel, 5 * 60_000);
    }
    const prompt = answer
      ? message + "\n" + formatTerminal(t.confirmSetup, { word: answer })
      : message;
    try {
      controller.signal.throwIfAborted();
      if (reader.line) fail("OIDC_CANCELLED");
      terminal.write(prompt + "\n");
      const line = await reader.question("", { signal: controller.signal });
      controller.signal.throwIfAborted();
      if (line === answer) return;
    } catch {
      // EOF, interruption and timeout never grant consent.
    }
    fail("OIDC_CANCELLED");
  }
  try {
    if (operation === "confirm") {
      const owner = values["owner-id"];
      const confirmed = await api.confirmSetupOidcGeneration(owner, {
        waitForSignIn: () => ask(formatTerminal(t.oidcSignIn, { owner }), ""),
        async approve(review) {
          await ask(t.oidcApprove, "CONFIRM");
          return review;
        },
      });
      if (confirmed === false) fail("OIDC_CANCELLED");
      if (confirmed !== true) fail("OPERATION_FAILED");
      return { status: "confirmed" };
    }
    const status = await api.reviewSetupOidcDiscard(async (since) => {
      await ask(
        [
          formatTerminal(t.oidcRetained, { since: checkedSince(since) }),
          t.oidcLeak,
          t.oidcDiscard,
        ].join("\n"),
        "DISCARD",
      );
      return true;
    });
    if (status === "cancelled") fail("OIDC_CANCELLED");
    if (!["unchanged", "discarded"].includes(status)) fail("OPERATION_FAILED");
    return { status };
  } finally {
    // The backend deadline can win while readline is awaiting an answer.
    clearTimeout(timer);
    cancel();
    input.off("keypress", escape);
    input.off("end", cancel);
    reader?.close();
  }
}

async function execute(parsed, context, { input, terminal }, phase) {
  const { action, values = {}, name } = parsed;
  if (action === "help")
    return {
      usage,
      commands: serverConfigHelp(name),
      outputModeHelp: rendererOutputModeHelp,
      outputModeWarning: tmpfsOutputWarning,
    };
  if (action === "schema")
    return {
      usage,
      outputModeWarning: tmpfsOutputWarning,
      settings: Object.entries(SERVER_SETUP_SETTINGS).map(([key, schema]) => ({
        name: key,
        ...schema,
      })),
      lanInterfaces: lanHttpsInterfaceChoices(networkInterfaces()),
      secretOptions: [
        "--secrets-stdin",
        "--secrets-file",
        ...Object.keys(fileFields).map((name) => "--" + name),
      ],
    };
  phase.value = "host";
  if (action === "hostname") {
    if (!input?.isTTY || input.isRaw || !terminal?.isTTY)
      fail("RETURN_TERMINAL_REQUIRED");
    let dispatched = false;
    try {
      const state = await context.state();
      const recovering = parsed.operation === "recover";
      if (
        !state.release ||
        !state.configured ||
        !state.hasDb ||
        state.preparation ||
        state.installationPending !== recovering
      )
        fail("OPERATION_FAILED");
      dispatched = true;
      const result = await context.hostname(state.release, parsed.operation);
      const expected = recovering
        ? ["restored", "completed"]
        : [parsed.operation === "change" ? "changed" : "returned"];
      if (!expected.includes(result?.status)) fail("OPERATION_FAILED");
      return {
        status: result.status,
        ...(result.audit === "failed" ? { audit: "failed" } : {}),
      };
    } catch (error) {
      if (dispatched) {
        let pending;
        try {
          pending = (await context.state()).installationPending;
        } catch {
          fail("RECOVERY_REQUIRED");
        }
        if (pending !== false) fail("RECOVERY_REQUIRED");
        if (
          parsed.operation !== "recover" &&
          error?.code === "HOSTNAME_METHODS_UNPROVEN"
        )
          fail("HOSTNAME_METHODS_UNPROVEN");
      }
      fail("OPERATION_FAILED");
    }
  }
  if (action === "return")
    return authenticationReturnCommand(context, input, terminal);
  const state = await context.state();
  if (action === "oidc") {
    requireAuthenticationHost(state);
    return oidcCommand(
      parsed,
      await context.installed(state.release),
      input,
      terminal,
    );
  }
  if (action === "ingress-policy") {
    if (!state.release || !state.configured || !state.hasDb)
      fail("INVALID_INPUT", "Complete initial server setup first.");
    if (state.installationPending || state.preparation)
      fail("RECOVERY_REQUIRED");
    const policy = await context.ingress(state.release);
    const { operation, transition } = parsed;
    const result = await policy[operation](transition, values.approval);
    const { status, templateVersion, approval, audit } = result;
    if (
      !["managed", "disabled", "unmanaged", "confirmation-required"].includes(
        status,
      ) ||
      (templateVersion !== undefined &&
        (typeof templateVersion !== "string" ||
          !/^\d+\.\d+\.\d+(?:-rc\.\d+)?$/.test(templateVersion))) ||
      (operation === "preview" &&
        (typeof approval !== "string" || !approvals.test(approval)))
    )
      fail("OPERATION_FAILED");
    return {
      ingressPolicy: status,
      operation,
      ...(transition ? { action: transition } : {}),
      ...(templateVersion ? { templateVersion } : {}),
      ...(operation === "preview" ? { approval } : {}),
      ...(operation === "apply"
        ? { audit: audit === "recorded" ? audit : "failed" }
        : {}),
    };
  }
  let api = state.release ? await context.installed(state.release) : null;
  phase.api = api;
  if (action === "backup-retention") {
    phase.value = "input";
    const limits = Object.entries(retentionFlags);
    const hasPolicy = limits.some(([flag]) => Object.hasOwn(values, flag));
    if (
      (values.create && (hasPolicy || values.confirm !== undefined)) ||
      (values.confirm !== undefined &&
        (!hasPolicy || !/^[a-f0-9]{64}$/.test(values.confirm))) ||
      (hasPolicy &&
        limits.some(
          ([flag, name]) =>
            !/^\d+$/.test(values[flag] ?? "") ||
            !Number.isSafeInteger(Number(values[flag])) ||
            Number(values[flag]) < (name === "maxTotalBytes" ? 0 : 1),
        ))
    )
      fail("INVALID_INPUT");
    phase.value = "host";
    if (!state.configured || !state.hasDb || !api)
      fail("INVALID_INPUT", "Complete initial server setup first.");
    if (state.installationPending) fail("RECOVERY_REQUIRED");
    return api.setupBackupRetention({
      ...(values.create ? { create: true } : {}),
      ...(hasPolicy
        ? {
            policy: Object.fromEntries(
              limits.map(([flag, name]) => [name, Number(values[flag])]),
            ),
          }
        : {}),
      ...(values.confirm !== undefined ? { confirmation: values.confirm } : {}),
    });
  }
  if (action === "status")
    return {
      status: "inspected",
      ...(api
        ? await api.setupOperationStatus()
        : { installation: null, authentication: null }),
      preparationPending: state.preparation !== null,
      installationPending: state.installationPending,
      configured: state.configured,
      output:
        (await api?.setupHostOutputStatus?.()) ?? rendererOutputStatus(null),
      // Absent for an installed release that does not report them.
      ...(state.configured && api?.setupDiagnostics
        ? { diagnostics: await api.setupDiagnostics() }
        : {}),
    };
  if (action === "recover") {
    if (state.installationPending && !api) fail("RECOVERY_REQUIRED");
    phase.value = "apply";
    const result = api
      ? await api.recoverSetupOperation()
      : { recovered: false };
    if (result.awaitingCredentials)
      fail(
        "RECOVERY_REQUIRED",
        "The initial transaction is waiting for the original inputs. Re-preview the original candidate and credentials to resume.",
      );
    if (
      state.preparation &&
      state.configured &&
      state.hasDb &&
      !state.installationPending &&
      state.release &&
      !result.recovered
    ) {
      await context.finish(state.release);
      return { status: "recovered", recovered: true };
    }
    if (!result.recovered && state.preparation)
      fail(
        "RECOVERY_REQUIRED",
        "Resume release preparation with the original release and deployment account.",
      );
    if (result.committed && state.preparation)
      await context.finish(state.release);
    return { status: result.recovered ? "recovered" : "unchanged", ...result };
  }

  const owner = action === "prepare-owner";
  const scope = values.scope ?? (state.configured ? "existing" : "initial");
  if (state.installationPending && !api) fail("RECOVERY_REQUIRED");
  if (owner && scope !== "existing") fail("INVALID_INPUT");
  if (!["get", "list"].includes(action))
    await api?.requireSetupIdle({
      allowInitialRetry: scope === "initial" && !state.configured,
    });
  if (
    (scope === "initial") === Boolean(state.configured) ||
    (scope !== "initial" && !api)
  )
    fail(
      "INVALID_INPUT",
      "The requested scope does not match the host's installation state.",
    );
  if (scope === "initial" && state.hasDb && !api) fail("RECOVERY_REQUIRED");
  if (scope === "initial" && values.reason !== undefined)
    fail(
      "INVALID_INPUT",
      "Use --reason with an existing or ingress change. Initial setup records the first Owner.",
    );
  const resumed =
    scope === "initial" ? await api?.setupInstallationResumeCandidate() : null;
  const base =
    scope === "initial"
      ? {
          current: resumed ?? initialServerSetupDefaults(),
          overrides: {},
        }
      : await api.readSetupHost({
          includeInventory: action === "list" || action === "get",
        });
  if (action === "list" || action === "get") {
    if (scope !== "initial" && !Array.isArray(base.inventory))
      fail("HOST_INVENTORY_UNAVAILABLE");
    const settings = setupSettingsView(
      base.current,
      base.overrides,
      base.configuredEnvironment,
    );
    const pendingInventory =
      scope === "initial" && state.installationPending
        ? await api?.readPendingInitialSetupInventory?.()
        : undefined;
    const inventory = setupEnvironmentInventory(
      base.current,
      { ...base, inventory: pendingInventory ?? base.inventory },
      { initial: scope === "initial" && !state.installationPending },
    );
    if (action === "list")
      return {
        ...settingsResult(settings, scope),
        inventory,
        output: outputStatus(api, base.current.runtime),
      };
    const setting = settings.find(
      (item) => item.name === name || item.environment === name,
    );
    const entry = inventory.find(
      (item) =>
        item.environment === name ||
        `${item.file}:${item.environment}` === name,
    );
    if (!setting && !entry)
      fail(
        "INVALID_INPUT",
        "Unknown setting. Use server config list or schema.",
      );
    return {
      scope,
      setting: setting ?? entry,
      ...(setting && entry && { inventory: entry }),
      ...(setting?.name === "runtime.outputMode" && {
        output: outputStatus(api, base.current.runtime),
      }),
    };
  }

  if (
    scope === "ingress" &&
    base.current.deployment.authentication.deployment.mode === "cloudflare"
  )
    fail("UNSUPPORTED_DEPLOYMENT_MIGRATION");
  phase.value = "input";
  const patch = await readPatch(values, context.invokingUid);
  if (
    owner &&
    Object.keys(patch).some((key) => !key.startsWith("authentication."))
  )
    fail("INVALID_INPUT");
  if (
    scope !== "initial" &&
    [
      "deployment-user",
      "owner-name",
      "owner-email",
      "release-candidate",
      ...(!owner ? ["owner-login"] : []),
    ].some((key) => Object.hasOwn(values, key))
  )
    fail("INVALID_INPUT");
  if (scope !== "initial" && Object.hasOwn(patch, "deploymentMode"))
    fail("UNSUPPORTED_DEPLOYMENT_MIGRATION");

  if (
    resumed &&
    Object.hasOwn(patch, "rendererImage") &&
    (patch.rendererImage === "managed" || patch.rendererImage === null)
  )
    patch.rendererImage = resumed.runtime.rendererImage;
  const candidate = patchServerSetupReview(base.current, patch, scope, {
    preserveOmittedIdle: Boolean(resumed),
  });
  if (scope === "initial" && state.hasDb && !state.installationPending)
    fail("RECOVERY_REQUIRED");
  if (
    scope === "initial" &&
    !/^sha256:[a-f0-9]{64}$/.test(candidate.runtime.rendererImage)
  )
    fail(
      "INVALID_INPUT",
      "For first installation use rendererImage=managed or a prepared local sha256 image ID.",
    );
  if (
    resumed &&
    candidate.runtime.rendererImage !== resumed.runtime.rendererImage
  )
    fail(
      "RECOVERY_REQUIRED",
      "Resume setup with the original prepared Runtime image.",
    );
  const privateInput = privateRecord(
    await readCredentials(values, input, context.invokingUid),
    [
      "approvalKey",
      ...(owner
        ? ["owner", "oidcClientSecret"]
        : scope === "initial"
          ? [
              "owner",
              "oidcClientSecret",
              "tls",
              "deploymentUser",
              "lanInvitation",
            ]
          : scope === "ingress"
            ? ["tls", "lanInvitation"]
            : []),
    ],
  );
  const { approvalKey, ...privateValues } = privateInput;
  const credentials = owner
    ? ownerRequest(values, privateValues)
    : scope === "initial"
      ? initialCredentials(values, candidate, privateValues)
      : privateValues;
  let key;
  if (approvalKey !== undefined) {
    if (typeof approvalKey !== "string" || !/^[a-f0-9]{64}$/.test(approvalKey))
      fail(
        "INVALID_INPUT",
        "The private approval key must be 32 random bytes encoded as lowercase hex.",
      );
    key = Buffer.from(approvalKey, "hex");
  } else if (scope === "initial")
    fail(
      "INVALID_INPUT",
      "Initial setup needs a private --approval-key-file or an approvalKey in the private input.",
    );
  else key = await api.setupApprovalKey();

  try {
    const initialState =
      scope === "initial"
        ? await context.initialState(state, values, credentials)
        : null;
    const machineId = await context.machineIdentity();
    const verifyMachine = async () => {
      if (machineId !== (await context.machineIdentity()))
        fail("STALE_APPROVAL");
    };
    const bind = (reviewed) => {
      if (
        (reviewed.current &&
          JSON.stringify(base.current) !== JSON.stringify(reviewed.current)) ||
        (reviewed.binding.hostId !== undefined &&
          reviewed.binding.hostId !== machineId)
      )
        fail("STALE_APPROVAL");
      return setupApprovalId(key, {
        scope,
        owner,
        release: state.release,
        candidate,
        credentials,
        initialState,
        machineId,
        host: reviewed.binding,
        overrides: reviewed.overrides,
      });
    };
    const inspect = async () =>
      owner
        ? api.prepareSetupOwner(candidate, credentials)
        : api
          ? api.inspectSetupOperation(scope, candidate, credentials)
          : {
              binding: await context.freshInstallationBinding(
                candidate,
                initialState,
              ),
              unchanged: false,
              units: installationSetupUnits(scope, candidate),
              imageUpdatePolicy: freshImageUpdatePolicy,
            };
    const apply = action === "apply" || (owner && Boolean(values.approval));
    if (!apply) {
      const reviewed = await inspect();
      const approval = bind(reviewed);
      if (owner)
        return {
          status: "previewed",
          scope,
          approval,
          validation: { valid: true },
          diff: [
            {
              ownerId: credentials.ownerId,
              method: credentials.method,
              provisionIdentity: !credentials.secretOnly,
              oidcSecret: reviewed.secretChanged ? "replace" : "unchanged",
            },
          ],
          impact: {
            changes: !reviewed.unchanged,
            services: reviewed.units,
            revokesOwnerSessions: !credentials.secretOnly,
          },
        };
      return previewResult(
        scope,
        candidate,
        reviewed,
        {
          ...(scope === "initial"
            ? { preparesRelease: !state.release, registersFirstOwner: true }
            : {}),
          ...(scope === "ingress" &&
          (credentials.tls || credentials.lanInvitation)
            ? { mayReplaceIngressCredentials: true }
            : {}),
        },
        approval,
        Object.keys(privateValues).length > 0,
        setupExternalSteps(candidate),
        outputStatus(api, candidate.runtime),
      );
    }

    const verify = (reviewed) =>
      assertSetupApproval(bind(reviewed), values.approval);
    // Installed operations call this only after acquiring the mutation lock.
    const confirm = async (reviewed) => {
      await verifyMachine();
      verify(reviewed);
    };
    phase.value = "apply";
    if (owner) {
      const result = await api.prepareSetupOwner(
        candidate,
        credentials,
        confirm,
        state.release,
      );
      return { status: result.unchanged ? "unchanged" : "applied", scope };
    }
    if (scope === "initial") {
      const reviewed = await inspect();
      verify(reviewed);
      const prepared = resumed
        ? { release: state.release, candidate }
        : await context.prepare(
            state,
            initialState,
            candidate,
            reviewed.binding,
          );
      const request = {
        candidate: prepared.candidate,
        credentials,
        machineId,
        reviewed,
        resumed: Boolean(resumed),
      };
      if (!state.release && context.applyPublished)
        return context.applyPublished(prepared.release, request);
      api = await context.installed(prepared.release);
      phase.api = api;
      return await applyPreparedInitial(
        context,
        api,
        prepared.release,
        request,
      );
    }
    const result = await api.applySetupOperation(
      scope,
      candidate,
      credentials,
      confirm,
      state.release,
      { reason: values.reason },
    );
    return {
      status: result.unchanged ? "unchanged" : "applied",
      scope,
      ...(result.audit
        ? { audit: result.audit }
        : // An older installed release applies the change without an audit row.
          values.reason !== undefined && !result.unchanged
          ? { audit: "unavailable" }
          : {}),
      output: outputStatus(api, candidate.runtime),
    };
  } finally {
    key.fill(0);
  }
}

async function classifyFailure(error, phase) {
  if (["EACCES", "EPERM", "ELOOP"].includes(error.code))
    return "PERMISSION_DENIED";
  const code =
    error.setupCode ??
    (Object.hasOwn(errorClasses, error.code ?? "") ? error.code : undefined);
  if (code || phase.value !== "apply") return code;
  try {
    const status = await phase.api?.setupOperationStatus();
    if (status?.installation || status?.authentication)
      return "RECOVERY_REQUIRED";
  } catch {
    return "RECOVERY_REQUIRED";
  }
}

// The published release applies the first configuration in its own process.
// Return a failure with its class, so the calling process can report it.
export async function runPublishedInitial(context, api, release, request) {
  try {
    return await applyPreparedInitial(context, api, release, request);
  } catch (error) {
    return {
      failure: {
        code:
          (await classifyFailure(error, { value: "apply", api })) ??
          "OPERATION_FAILED",
        publicMessage: error.publicMessage,
        status: error.status,
      },
    };
  }
}

export function publishedInitialResult(result) {
  if (!result.failure) return result;
  const { code, publicMessage, status } = result.failure;
  throw Object.assign(
    new Error("The first configuration could not be applied"),
    { setupCode: code, publicMessage, status },
  );
}

function hostnameError(code) {
  const { t } = serverLanguage();
  if (code === "HOSTNAME_METHODS_UNPROVEN") return t.hostnameUnproven;
  const status = "server config status";
  if (code === "RETURN_TERMINAL_REQUIRED")
    return formatTerminal(t.terminal, { option: status });
  if (code === "RECOVERY_REQUIRED")
    return formatTerminal(t.recovery, {
      status,
      recover: "server config hostname recover",
    });
  return formatTerminal(t.operationFailed, { command: status });
}

export async function runServerConfigCommand(
  args,
  context,
  { input, terminal, output, stdout = process.stdout },
) {
  const phase = { value: "input" };
  const oidc = args[0] === "auth" && args[1] === "oidc";
  const returning = args[0] === "auth" && args[1] === "return";
  const text = requestedText(args);
  const write = (result) =>
    text
      ? output(
          result,
          serverConfigText(
            result,
            args[1] === "ingress-policy",
            oidc,
            returning,
          ),
        )
      : output(result);
  try {
    if (!context.authorized) fail("PERMISSION_DENIED");
    const review =
      args[0] === "config" &&
      ["apply", "backup-retention"].includes(args[1]) &&
      input &&
      reviewTerminal(input, stdout);
    let parsed = parseCommand(args, Boolean(review));
    if (parsed.action === "apply" && parsed.values.approval === undefined) {
      const preview = await execute(
        { ...parsed, action: "preview" },
        context,
        { input, terminal },
        phase,
      );
      if (!review || !approvals.test(preview.approval)) fail("INVALID_INPUT");
      const plan = { format: 1, ok: true, ...preview };
      delete plan.approval;
      delete plan.previewToken;
      output(
        plan,
        reviewContent(
          serverLanguage().setup.reviewMenu,
          serverConfigText(plan),
          stdout.columns,
        ) + "\n",
      );
      if ((await review()) !== "y") return 2;
      // Reopen the patch and private files. The ordinary apply path checks
      // the resulting binding again under the host mutation lock.
      parsed = parseServerConfigArgs([
        ...args.slice(0, 2),
        "--approval",
        preview.approval,
        ...args.slice(2),
      ]);
    }
    let result = await execute(parsed, context, { input, terminal }, phase);
    if (
      review &&
      parsed.action === "backup-retention" &&
      !parsed.values.confirm &&
      parsed.values["max-age-days"] !== undefined &&
      parsed.values.format !== "json" &&
      result.status === "review" &&
      Array.isArray(result.proposedPlan?.delete) &&
      /^[a-f0-9]{64}$/.test(result.previewToken)
    ) {
      const plan = { format: 1, ok: true, ...result, limits: parsed.values };
      delete plan.approval;
      delete plan.previewToken;
      output(
        plan,
        reviewContent(
          serverLanguage().setup.reviewMenu,
          serverConfigText(plan),
          stdout.columns,
        ) + "\n",
      );
      if ((await review()) !== "y") return 2;
      parsed = parseServerConfigArgs([
        ...args,
        "--confirm",
        result.previewToken,
      ]);
      result = await execute(parsed, context, { input, terminal }, phase);
    }
    write({ format: 1, ok: true, ...result });
    return 0;
  } catch (error) {
    let code = await classifyFailure(error ?? {}, phase);
    code ??= phase.value === "input" ? "INVALID_INPUT" : "OPERATION_FAILED";
    const policy = args[1] === "ingress-policy";
    if (
      (policy || oidc || returning) &&
      (typeof code !== "string" || !Object.hasOwn(errorClasses, code))
    )
      code = "OPERATION_FAILED";
    const [exit, fallback] = errorClasses[code];
    const message =
      args[0] === "config" && args[1] === "hostname"
        ? hostnameError(code)
        : returning
          ? returnError(code)
          : oidc
            ? ({
                INVALID_INPUT:
                  "Check the installed server and run server auth oidc --help.",
                STALE_APPROVAL:
                  "The retained copy changed. Check server auth oidc status before retrying.",
                OPERATION_FAILED:
                  "The operation failed. Check server auth oidc status before retrying.",
              }[code] ?? fallback)
            : policy
              ? fallback
              : (error.publicMessage ?? fallback);
    write({
      format: 1,
      ok: false,
      error: { code, message },
      ...(policy && error.audit === "failed" ? { audit: "failed" } : {}),
    });
    return error?.status === 75 ? 75 : exit;
  }
}
