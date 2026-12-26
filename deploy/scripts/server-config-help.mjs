// Help and readable output for `server config` and `server auth`.
import { textView } from "../../packages/server-setup-core/src/text-view.mjs";

const scope = [
  "--scope initial|existing|ingress",
  "Part of the setup to use. The default is existing on an installed host and initial otherwise.",
];
const changes = [
  ["--set NAME=VALUE", "Change one setting. Repeat it for more settings."],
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
const format = [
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
];

export function serverConfigHelp(name) {
  return commands
    .filter(({ command }) => name === undefined || command === name)
    .map(({ options, required = [], ...help }) => ({
      ...help,
      required,
      options: [...options, format].map(([option, description]) => ({
        option,
        description,
      })),
    }));
}

function helpText({ commands, usage, outputModeHelp, outputModeWarning }) {
  if (commands.length > 1)
    return [
      "Usage:",
      ...usage.map((line) => "  sudo n624-latex " + line),
      "",
      "Commands:",
      ...commands.map(
        ({ command, description }) => `  ${command}\n    ${description}`,
      ),
      "",
      "Add --help to a command for its options and an example.",
      "",
      ...outputModeHelp,
      outputModeWarning,
      "",
    ].join("\n");
  const [help] = commands;
  return [
    `Usage: sudo n624-latex ${[help.command, help.arguments, ...help.required].filter(Boolean).join(" ")} [options]`,
    "",
    help.description,
    "",
    "Options:",
    ...help.options.map(
      ({ option, description }) => `  ${option}\n    ${description}`,
    ),
    "",
    `Example:\n  sudo n624-latex ${help.example}`,
    "",
  ].join("\n");
}

const pick = (rows, names) =>
  rows.map((row) =>
    Object.fromEntries(names.map((name) => [name, row[name] ?? null])),
  );

/** The readable form leaves out columns that do not fit a terminal. The JSON
 * result stays the complete form. */
export function serverConfigText(result) {
  if (result.commands) return helpText(result);
  const view = { ...result };
  delete view.format;
  delete view.ok;
  if (!result.ok) return textView(view);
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
        effective: secret ? "(secret)" : effective,
        source,
        reason,
      }),
    );
  return textView(view);
}
