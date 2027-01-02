import { actionQuestion } from "../../packages/server-setup-core/src/terminal-picker.mjs";
import { readableRetentionRow } from "../../packages/server-setup-core/src/retention-options.mjs";
// Help and readable output for `server config` and `server auth`.
import { setupTexts, terminalSetupLocale } from "./setup-messages.mjs";
import {
  terminalMessages,
  formatTerminal as format,
} from "../../packages/server-setup-core/src/terminal-messages.mjs";
import { rendererOutputModes } from "../../packages/server-setup-core/src/output-mode.mjs";
import {
  textView,
  wrapTerminal,
} from "../../packages/server-setup-core/src/text-view.mjs";

function returnHelp(t) {
  return [
    t.returnSafety,
    format(t.returnChoice, { policy: "POLICY", retained: "RETAINED" }),
    "OIDC — " + t.returnPairing,
  ].join("\n");
}

export function returnError(code, t = terminalMessages("en")) {
  const status = "server config status";
  switch (code) {
    case "INVALID_INPUT":
      return format(t.run, { command: "server auth return --help" });
    case "PERMISSION_DENIED":
      return format(t.sudo, { command: "n624-latex server auth return" });
    case "RECOVERY_REQUIRED":
      return format(t.recovery, { status, recover: "server config recover" });
    case "RETURN_TERMINAL_REQUIRED":
      return t.returnSafety;
    case "RETURN_CANCELLED":
      return t.returnCancelled;
    default:
      return [t.beforeRetry, format(t.run, { command: status })].join(" ");
  }
}

const scope = [
  "--scope initial|existing|ingress",
  "Part of the setup to use. The default is existing on an installed host and initial otherwise.",
];
const changes = [
  [
    "--set NAME=VALUE",
    "Repeat to change several settings. Use allow or deny for operator.allowProjectArtifactPinning and timed, final, individual, latest or all for operator.projectOutputMode.",
  ],
  ["--reset NAME", "Return one setting to its default. Repeatable."],
  ["--file PATCH.json", "Read setting changes from a JSON object."],
];
const privateInput = [
  [
    "--secrets-stdin | --secrets-file FILE",
    "Read all private values from one JSON document.",
  ],
  [
    "--approval-key-file FILE",
    "Private key for the approval ID. Required for initial setup without a JSON document.",
  ],
];
const initialOwner = [
  ["--deployment-user USER", "Existing non-root account. Initial setup only."],
  [
    "--owner-name NAME, --owner-login LOGIN, --owner-email EMAIL",
    "First Owner. Initial setup only.",
  ],
  [
    "--owner-password-file FILE | --owner-subject-file FILE",
    "Private sign-in value of the first Owner. Initial setup only.",
  ],
  [
    "--oidc-client-secret-file FILE",
    "OpenID Connect client secret. Initial setup only.",
  ],
  [
    "--release-candidate vX.Y.Z-rc.N",
    "Install this release candidate. Initial setup only.",
  ],
  [
    "--tls-cert-file FILE, --tls-key-file FILE",
    "Custom HTTPS certificate and key. Initial and ingress setup.",
  ],
  [
    "--lan-invitation-file FILE",
    "Akebi Keyless invitation. Initial and ingress setup.",
  ],
];
const formatOption = [
  "--format json|text",
  "json (default) prints one JSON object. text prints tables for reading.",
];

const commands = [
  {
    command: "server config schema",
    description:
      "List every setting that setup can change, with its type, range, default and scopes.",
    options: [],
    example: "server config schema --format text",
  },
  {
    command: "server config list",
    description:
      "Show the current settings, where each value comes from and why some values cannot be changed here.",
    options: [scope],
    example: "server config list --format text",
  },
  {
    command: "server config get",
    description: "Show one setting by its dotted or environment name.",
    arguments: "NAME",
    options: [scope],
    example: "server config get runtime.maxQueueLength",
  },
  {
    command: "server config preview",
    description:
      "Check changes and show the differences, affected services, warnings and an approval ID. Nothing is changed.",
    options: [scope, ...changes, ...privateInput, ...initialOwner],
    example: "server config preview --set runtime.maxQueueLength=70",
  },
  {
    command: "server config apply",
    description:
      "Apply the reviewed changes. Repeat the options of the preview exactly.",
    required: ["--approval ID"],
    options: [
      ["--approval ID", "Approval ID from server config preview."],
      [
        "--reason TEXT",
        "Reason for the audit log, up to 500 characters. Existing and ingress setup.",
      ],
      scope,
      ...changes,
      ...privateInput,
      ...initialOwner,
    ],
    example:
      'server config apply --approval ID --set runtime.maxQueueLength=70 --reason "More users"',
  },
  {
    command: "server config status",
    description:
      "Show pending setup work, service states, missing credentials, warnings and the output mode. No service is started.",
    options: [],
    example: "server config status --format text",
  },
  {
    command: "server config recover",
    description: "Finish or undo a setup change that was interrupted.",
    options: [],
    example: "server config recover",
  },
  {
    command: "server config ingress-policy",
    arguments:
      "status | preview adopt|disable|enable | apply adopt|disable|enable --approval ID",
    description: terminalMessages("en").ingressPolicy,
    options: [
      [
        "--approval ID",
        "Use the approval ID from the matching ingress-policy preview.",
      ],
    ],
    example: "server config ingress-policy preview adopt --format text",
  },
  {
    command: "server config backup-retention",
    description:
      "Review and confirm the first backup deletion policy after installation.",
    options: [
      ["--create", "Create the first backup."],
      ["--max-age-days DAYS", "Keep backups for this many days."],
      ["--max-generations COUNT", "Keep at most this many backups."],
      [
        "--max-total-bytes BYTES",
        "Total size for all backups. 0 keeps only the protected backups.",
      ],
      ["--confirm PREVIEW_TOKEN", "Confirm the reviewed policy."],
    ],
    example:
      "server config backup-retention --max-age-days 30 --max-generations 14 --max-total-bytes 107374182400",
  },
  {
    command: "server auth prepare-owner",
    description:
      "Prepare an existing Owner for another sign-in method. Without --approval it only shows a preview.",
    required: ["--owner-id ID", "--method METHOD"],
    options: [
      ["--owner-id ID", "User ID of an active Owner."],
      [
        "--method password|oidc|cloudflare-access",
        "Sign-in method to prepare.",
      ],
      ["--approval ID", "Approval ID from the preview. Applies the change."],
      ["--owner-login LOGIN", "Login name. Password sign-in only."],
      [
        "--owner-password-file FILE | --owner-subject-file FILE",
        "Private sign-in value.",
      ],
      [
        "--oidc-client-secret-file FILE",
        "OpenID Connect client secret to store.",
      ],
      ["--secret-only", "Replace only the OpenID Connect client secret."],
      ...changes,
      ...privateInput,
    ],
    example:
      "server auth prepare-owner --owner-id ID --method password --owner-login admin --owner-password-file owner-password",
  },
  {
    command: "server auth oidc",
    arguments: "status | confirm --owner-id ID | discard",
    description: [
      terminalMessages("en").oidcHelp,
      terminalMessages("en").oidcLeak,
    ].join(" "),
    options: [["--owner-id ID", setupTexts("en").prepareOwnerId]],
    example: "server auth oidc status --format text",
  },
  {
    command: "server auth return",
    description: returnHelp(terminalMessages("en")),
    options: [],
    example: "server auth return",
  },
];

export function serverConfigHelp(name) {
  return commands
    .filter(({ command }) => name === undefined || command === name)
    .map(({ options, required = [], ...help }) => ({
      ...help,
      required,
      options: [...options, formatOption].map(([option, description]) => ({
        option,
        description,
      })),
    }));
}

export function serverLanguage() {
  const locale = terminalSetupLocale();
  return {
    english: locale === "en",
    t: terminalMessages(locale),
    setup: setupTexts(locale),
  };
}

export function outputHelp({ setup: s, t }) {
  return [
    format(t.outputModes, {
      setting: "runtime.outputMode (RENDERER_OUTPUT_MODE)",
      modes: rendererOutputModes.join(", "),
    }),
    t.autoStorage,
    s.outputAutomaticWarning,
    format(t.storage, { modes: "zfs-quota, btrfs-quota, external-storage" }),
    format(t.changeMode, {
      preview: "server config preview",
      apply: "server config apply",
      status: "server config status",
    }),
    s.outputTmpfsWarning,
  ];
}

export function outputWarning(output, { english, setup: s, t }) {
  if (english || !output.warning) return output.warning;
  if (output.backend === "tmpfs") return s.outputTmpfsWarning;
  if (!["monitored", "pending"].includes(output.backend)) return output.warning;
  const helper =
    "/usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/http-services.mjs";
  return [
    output.backend === "pending"
      ? s.outputAutomaticWarning
      : s.outputLiveMonitoring,
    s.outputMonitoringWarning,
    format(t.install, { packages: "e2fsprogs, quota" }),
    format(t.rootCommands, {
      stop: helper + " stop latex-renderer-worker.service",
      restart: "systemctl restart latex-renderer-output.service",
      start: helper + " start latex-renderer-worker.service",
    }),
  ].join("\n");
}

// Only the human view uses these descriptions. JSON retains the original strings.
function readableCommands(entries, { t, setup: s }) {
  const initial = (option) => format(t.initial, { option });
  const descriptions = {
    "server config schema": t.schema,
    "server config list": t.settings,
    "server config get": t.get,
    "server config preview": t.review,
    "server config apply": [t.applySettings, t.samePreview].join("\n"),
    "server config status": t.serverStatus,
    "server config recover": t.recover,
    "server config ingress-policy": t.ingressPolicy,
    "server config backup-retention": t.backupPolicy,
    "server auth prepare-owner": format(t.prepareOwner, {
      approval: "--approval",
    }),
    "server auth oidc": [t.oidcHelp, t.oidcLeak].join(" "),
    "server auth return": returnHelp(t),
  };
  const flags = {
    "--scope": t.scopeDefault,
    "--set": t.setOption,
    "--reset": t.resetOption,
    "--file": t.patch,
    "--secrets-stdin": t.secretInput,
    "--approval-key-file": format(t.approvalKey, {
      file: "--approval-key-file",
      field: "approvalKey",
    }),
    "--deployment-user": format(t.nonRoot, { option: "--deployment-user" }),
    "--owner-name": s.initialOwnerImpact,
    "--owner-password-file": t.privateLogin,
    "--oidc-client-secret-file": s.stageSecretImpact,
    "--release-candidate": t.candidate,
    "--tls-cert-file": t.tls,
    "--lan-invitation-file": t.lan,
    "--format": t.serverFormat,
    "--approval": format(t.approval, { option: "--approval" }),
    "--reason": [
      format(t.reason, { option: "--reason" }),
      format(t.reasonScope, { option: "--reason" }),
    ].join("\n"),
    "--create": t.backupFirst,
    "--max-age-days": t.backupDays,
    "--max-generations": t.backupCount,
    "--max-total-bytes": [t.limitBytes, t.zero].join("\n"),
    "--confirm": format(t.backupConfirm, { option: "--confirm" }),
    "--owner-id": t.ownerId,
    "--method": t.method,
    "--owner-login": t.login,
    "--secret-only": format(t.secretOnly, { option: "--secret-only" }),
  };
  const firstOnly = new Set(initialOwner.slice(0, 4).map(([option]) => option));
  return entries.map((entry) => ({
    ...entry,
    description: descriptions[entry.command] ?? entry.description,
    options: entry.options.map(({ option, description }) => {
      const flag = option.split(" ")[0];
      const text =
        entry.command === "server auth oidc" && flag === "--owner-id"
          ? s.prepareOwnerId
          : (flags[flag] ?? description);
      return {
        option,
        description:
          entry.command !== "server auth prepare-owner" && firstOnly.has(option)
            ? [
                text,
                initial(
                  option
                    .split(/, | \| /)
                    .map((part) => part.split(" ")[0])
                    .join(", "),
                ),
              ].join("\n")
            : text,
      };
    }),
  }));
}

function helpText(result, language) {
  const { usage, outputModeHelp, outputModeWarning } = result;
  const { english, t } = language;
  const localized = english
    ? result.commands
    : readableCommands(result.commands, language);
  const entries = localized.map((entry) =>
    entry.command === "server config apply"
      ? {
          ...entry,
          required: [],
          description: entry.description + "\n" + t.approvalHelp,
        }
      : entry.command === "server config backup-retention"
        ? {
            ...entry,
            description:
              entry.description +
              "\n" +
              format(t.planHelp, { option: "--confirm" }),
          }
        : entry,
  );
  const lines = (values) =>
    values
      .map((line) =>
        english || (!process.stdout.isTTY && line.startsWith("  sudo "))
          ? line
          : wrapTerminal(line, process.stdout.columns),
      )
      .join("\n");
  if (entries.length > 1)
    return lines([
      t.usage + ":",
      ...usage.map((line) => "  sudo n624-latex " + line),
      "",
      t.commands + ":",
      ...entries.flatMap(({ command, description }) => [
        "  " + command,
        "    " + description.replaceAll("\n", "\n    "),
      ]),
      "",
      english
        ? "Add --help to a command for its options and an example."
        : format(t.moreHelp, { option: "--help" }),
      "",
      ...(english
        ? [...outputModeHelp, outputModeWarning]
        : outputHelp(language)),
      "",
    ]);
  const [help] = entries;
  return lines([
    `${t.usage}: sudo n624-latex ${[help.command, help.arguments, ...help.required].filter(Boolean).join(" ")} [${english ? "options" : t.options}]`,
    "",
    help.description,
    "",
    t.options + ":",
    ...help.options.flatMap(({ option, description }) => [
      "  " + option,
      "    " + description.replaceAll("\n", "\n    "),
    ]),
    "",
    t.example + ":",
    "  sudo n624-latex " + help.example,
    "",
  ]);
}

function readableError({ code, message }, { t, setup: s }) {
  const account = format(t.nonRoot, { option: "--deployment-user" });
  const secretKey = format(t.approvalKey, {
    file: "--approval-key-file",
    field: "approvalKey",
  });
  const preview = "server config preview";
  const status = "server config status";
  const schema = "server config schema";
  const messages = new Map([
    [
      "Use a --reason of 1 to 500 characters on one line.",
      format(t.reason, { option: "--reason" }),
    ],
    [
      "Pipe a private input document into --secrets-stdin.",
      format(t.pipeSecrets, { option: "--secrets-stdin" }),
    ],
    ["Secret input exceeds the size limit.", t.secretSize],
    ["The private input document contains unsupported fields.", t.secretFields],
    ["Specify an existing non-root --deployment-user.", account],
    [
      "Supply an active Owner ID and an explicit credential matching the target method.",
      t.ownerId,
    ],
    [
      "Complete initial server setup first.",
      format(t.setupFirst, { command: "server setup" }),
    ],
    [
      "The initial transaction is waiting for the original inputs. Re-preview the original candidate and credentials to resume.",
      format(t.resumeSetup, { command: preview }),
    ],
    [
      "Resume release preparation with the original release and deployment account.",
      t.resumeRelease,
    ],
    [
      "The requested scope does not match the host's installation state.",
      format(t.scope, { option: "--scope" }),
    ],
    [
      "Use --reason with an existing or ingress change. Initial setup records the first Owner.",
      format(t.reasonScope, { option: "--reason" }),
    ],
    [
      "Unknown setting. Use server config list or schema.",
      format(t.unknownSetting, { list: "server config list", schema }),
    ],
    [
      "For first installation use rendererImage=managed or a prepared local sha256 image ID.",
      format(t.image, { setting: "rendererImage=managed" }),
    ],
    ["Resume setup with the original prepared Runtime image.", t.resumeImage],
    [
      "The private approval key must be 32 random bytes encoded as lowercase hex.",
      format(t.randomKey, { field: "approvalKey" }),
    ],
    [
      "Initial setup needs a private --approval-key-file or an approvalKey in the private input.",
      secretKey,
    ],
  ]);
  if (messages.has(message)) return messages.get(message);
  if (message.startsWith("Invalid type for "))
    return format(t.invalidType, {
      name: message.slice("Invalid type for ".length, -1),
      command: schema,
    });
  const errors = {
    INVALID_INPUT: [s.invalidSettings, format(t.run, { command: schema })].join(
      "\n",
    ),
    UNSUPPORTED_DEPLOYMENT_MIGRATION: t.migration,
    STALE_APPROVAL: [
      s.restoreChanged,
      format(t.run, { command: preview }),
    ].join("\n"),
    PERMISSION_DENIED: t.permission,
    AUTH_CREDENTIALS_NOT_READY: s.INVALID_INITIAL_CREDENTIALS,
    OWNER_ALREADY_PREPARED: [
      s.OWNER_ALREADY_PREPARED,
      format(t.secretOnly, { option: "--secret-only" }),
    ].join("\n"),
    MUTATION_LOCK_BUSY: s.restoreBusy,
    HOST_INVENTORY_UNAVAILABLE: t.inventory,
    OPERATION_FAILED: format(t.operationFailed, { command: status }),
    RECOVERY_REQUIRED: format(t.recovery, {
      status,
      recover: "server config recover",
    }),
    RETENTION_ALREADY_CONFIGURED: format(t.retentionSet, {
      command: "admin backup retention",
    }),
  };
  return errors[code] ?? s[code] ?? message;
}

const pick = (rows, names) =>
  rows.map((row) =>
    Object.fromEntries(names.map((name) => [name, row[name] ?? null])),
  );

/** The readable form leaves out columns that do not fit a terminal. The JSON
 * result stays the complete form. */
export function serverConfigText(
  result,
  policy = false,
  oidc = false,
  returning = false,
) {
  const language = serverLanguage();
  if (result.commands) return helpText(result, language);
  if (returning) {
    if (result.ok) return language.t.returnDone + "\n";
    return (
      result.error.code +
      "\n" +
      returnError(result.error.code, language.t) +
      "\n"
    );
  }
  if (oidc) {
    const { t, setup } = language;
    if (result.ok) {
      if (result.status)
        return (
          (result.status === "confirmed" ? t.oidcConfirmed : t.oidcEmpty) + "\n"
        );
      return [
        result.currentConfirmed ? t.oidcConfirmed : t.oidcUnconfirmed,
        result.present
          ? format(t.oidcRetained, { since: result.since })
          : t.oidcEmpty,
        "",
      ].join("\n");
    }
    const message = {
      OIDC_TERMINAL_REQUIRED: format(t.terminal, {
        option: "server auth oidc status",
      }),
      OIDC_CANCELLED: setup.cancelledNoSettingsApplied,
      INVALID_INPUT: format(t.run, { command: "server auth oidc --help" }),
      STALE_APPROVAL: [
        t.beforeRetry,
        format(t.run, { command: "server auth oidc status" }),
      ].join("\n"),
      OPERATION_FAILED: format(t.operationFailed, {
        command: "server auth oidc status",
      }),
    }[result.error.code];
    if (message) return result.error.code + "\n" + message + "\n";
  }
  if (
    policy &&
    result.error &&
    ["STALE_APPROVAL", "INVALID_INPUT", "OPERATION_FAILED"].includes(
      result.error.code,
    )
  ) {
    const { t, setup } = language;
    const message = {
      STALE_APPROVAL: setup.restoreChanged,
      INVALID_INPUT: setup.invalidSettings,
      OPERATION_FAILED: setup.hostFailure,
    }[result.error.code];
    return [
      result.error.code,
      message,
      format(t.run, { command: "server config ingress-policy --help" }),
      ...(result.audit === "failed" ? [setup.auditWriteFailed] : []),
      "",
    ].join("\n");
  }
  if (result.ok && result.ingressPolicy) {
    const { t, setup } = language;
    const state = {
      managed: t.ingressManaged,
      disabled: t.ingressDisabled,
      "confirmation-required": t.ingressConfirm,
      unmanaged: t.ingressUnmanaged,
    }[result.ingressPolicy];
    return [
      t.ingressPolicy,
      setup.currentStatus + "  " + state,
      ...(result.templateVersion
        ? [t.version + " " + result.templateVersion]
        : []),
      ...(result.operation === "preview"
        ? [
            setup.change +
              "  " +
              result.action +
              " (" +
              (result.action === "disable" ? setup.disabled : setup.enabled) +
              ")",
            format(t.approval, { option: "--approval" }),
            "sudo n624-latex server config ingress-policy apply " +
              result.action +
              " --approval " +
              result.approval,
          ]
        : []),
      ...(result.audit === "failed" ? [setup.auditWriteFailed] : []),
      "",
    ].join("\n");
  }
  const view = { ...result };
  delete view.format;
  delete view.ok;
  if (!result.ok) {
    if (language.english || !view.error) return textView(view);
    view.error = {
      ...view.error,
      message: readableError(view.error, language),
    };
    return wrapTerminal(textView(view), process.stdout.columns);
  }
  if (!language.english && view.outputModeWarning)
    view.outputModeWarning = language.setup.outputTmpfsWarning;
  if (!language.english && view.output?.warning)
    view.output = {
      ...view.output,
      warning: outputWarning(view.output, language),
    };
  const translate = language.english ? undefined : (key) => language.setup[key];
  const readable = (row) => readableRetentionRow(row, translate);
  for (const key of ["settings", "setting", "inventory", "diff"]) {
    const value = view[key];
    if (Array.isArray(value)) view[key] = value.map(readable);
    else if (value && typeof value === "object") view[key] = readable(value);
  }
  if (Array.isArray(view.settings)) {
    if (view.secretOptions) {
      delete view.usage;
      view.settings = view.settings.map(
        ({
          name,
          type,
          values,
          unit,
          minimum,
          maximum,
          default: fallback,
          scopes,
        }) => ({
          name,
          type: values ? values.join("|") : type,
          unit: unit ?? null,
          minimum: minimum ?? null,
          maximum: maximum ?? null,
          default: fallback ?? null,
          scopes: Array.isArray(scopes) ? scopes.join(",") : (scopes ?? null),
        }),
      );
    } else
      view.settings = pick(view.settings, [
        "name",
        "effective",
        "host",
        "override",
        "default",
        "unit",
      ]);
  }
  if (Array.isArray(view.inventory))
    view.inventory = view.inventory.map(
      ({ environment, file, effective, source, reason, secret }) => ({
        environment,
        file,
        effective:
          secret && !language.english
            ? "(" + language.t.secret + ")"
            : secret
              ? "(secret)"
              : effective,
        source,
        reason,
      }),
    );
  // Interactive review copies omit the token. Ordinary previews still
  // carry it and must remain usable without a terminal.
  const text = textView(view);
  if (
    view.status === "previewed" &&
    Array.isArray(view.diff) &&
    !Object.hasOwn(view, "approval")
  )
    return (
      text +
      actionQuestion(language.t.applySettings, terminalSetupLocale()) +
      "\n"
    );
  if (
    view.status === "review" &&
    view.limits &&
    Array.isArray(view.proposedPlan?.delete) &&
    !Object.hasOwn(view, "previewToken")
  )
    return (
      text +
      actionQuestion(language.setup.backupConfirm, terminalSetupLocale()) +
      "\n"
    );
  return text;
}
