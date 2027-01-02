import { fontPreparationScopes } from "@latex-renderer/contracts";
import { pickFields } from "./picker.js";
import { keyWords } from "./terminal.js";
import { formatTerminal } from "../../../packages/server-setup-core/src/terminal-messages.mjs";
import { fontLabels, fontSaveHelp, fontUpdateHelp } from "./font-updates.js";
import { fontsourceLabels } from "./system-status.js";
import { commandLabels, optionLabels, conditionLabels } from "./labels.js";
import { adminLabels, locale, words } from "./terminal.js";
import { terminalHelp } from "../../../packages/server-setup-core/src/terminal-help.mjs";
import { wrapTerminal } from "../../../packages/server-setup-core/src/text-view.mjs";
import { humanText } from "./messages.js";
import { Help, type Command } from "commander";

// Examples use fixture IDs and never place credentials on the command line.
// prettier-ignore
const commands: Readonly<Record<string, readonly [string, string]>> = {
  "": ["Operate the renderer through the Admin API", "system status --json"],
  notifications: [humanText("notifications"), "notifications list"],
  "notifications list": [humanText("notificationList"), "notifications list --all"],
  "notifications get": [humanText("notificationGet"), "notifications get <id>"],
  "notifications seen": [humanText("notificationSeen"), "notifications seen <id> --yes"],
  auth: ["Manage the local Admin API credential", "auth login --help"],
  "auth login": ["Store an Admin API key from stdin", "auth login --api-key-stdin < ./private/admin-key"],
  "auth logout": ["Remove the stored Admin API key from this computer", "auth logout"],
  users: ["Manage renderer users", "users list"],
  "users requests": [humanText("sign_in_pending"), "users requests list"],
  "users requests list": [humanText("sign_in_pending"), "users requests list"],
  "users requests approve": [humanText("approveRequest"), "users requests approve <id> --role user --yes"],
  "users requests decline": [humanText("declineRequest"), "users requests decline <id> --yes"],
  "users list": ["List and search users", "users list --query example --page-size 20"],
  "users get": [humanText("userUsage"), "users get <user-id>"],
  "users create": ["Create a user with Password or external authentication", "users create --display-name Example --role user --authentication external --subject <provider-subject>"],
  "users disable": ["Disable a user", "users disable <user-id> --yes"],
  "users enable": ["Re-enable a user", "users enable <user-id> --yes"],
  "users update": ["Update a user", "users update <user-id> --role admin --yes"],
  "users set-password": ["Set a user's password", "users set-password <user-id> --login-name example --password-stdin --reason Rotation --yes < ./private/password"],
  "users unlink-identity": ["Unlink an external identity", "users unlink-identity <user-id> <identity-id> --reason Retired --yes"],
  "service-accounts": ["Manage service accounts", "service-accounts list"],
  "service-accounts list": ["List service accounts", "service-accounts list --page-size 20"],
  "service-accounts get": ["Read a service account", "service-accounts get <account-id>"],
  "service-accounts create": ["Create a service account for a user", "service-accounts create --user <user-id> --name Example --client-type generic"],
  "service-accounts disable": ["Disable a service account", "service-accounts disable <account-id> --yes"],
  "service-accounts enable": ["Re-enable a service account", "service-accounts enable <account-id> --yes"],
  "service-accounts update": ["Update a service account", "service-accounts update <account-id> --name Example --yes"],
  "service-accounts delete": ["Disable an account and revoke its keys", "service-accounts delete <account-id> --yes"],
  "api-keys": ["Manage API keys", "api-keys list"],
  "api-keys list": ["List API key metadata", "api-keys list --service-account-id <account-id> --page-size 20"],
  "api-keys get": ["Read API key metadata", "api-keys get <key-id>"],
  "api-keys create": ["Issue an API key with explicit scopes", "api-keys create --service-account <account-id> --name Example --scope render:create"],
  "api-keys revoke": ["Revoke an API key", "api-keys revoke <key-id> --yes"],
  "api-keys rotate": ["Replace an API key", "api-keys rotate <key-id> --yes"],
  jobs: ["Inspect and manage render jobs", "jobs list --status failed"],
  "jobs list": ["List and filter jobs", "jobs list --status failed --page-size 20"],
  "jobs get": ["Read a job and its available artifacts", "jobs get <job-id>"],
  "jobs download": ["Download a job artifact or archive", "jobs download <job-id> --artifact result.pdf --output ./result.pdf"],
  "jobs render-targets": ["List render targets", "jobs render-targets"],
  "jobs render-capabilities": ["List the Runtime's TeX engines and verified output support", "jobs render-capabilities --json"],
  "jobs bulk-delete": ["Delete completed jobs", "jobs bulk-delete <job-id> <job-id> --yes"],
  "jobs cancel": ["Request job cancellation", "jobs cancel <job-id> --yes"],
  "jobs delete": ["Delete a completed job", "jobs delete <job-id> --yes"],
  "jobs retry-svg": ["Retry SVG generation", "jobs retry-svg <job-id> --yes"],
  "jobs retry": ["Submit a job for retry", "jobs retry <job-id> --yes"],
  sources: ["Manage render Sources", "sources list"],
  "sources list": ["List and filter Sources", "sources list --page-size 20"],
  "sources download": [words.inputDownload, "sources download <source-id> --file main.tex --reason Support --output ./main.tex"],
  "sources get": ["Read a Source", "sources get <source-id>"],
  "sources create": ["Register a local Source", "sources create ./project --key <key-id> --render --entrypoint main.tex --engine xelatex --yes"],
  "sources render": ["Render an existing Source", "sources render <source-id> --api-key-id <key-id> --entrypoint main.tex --engine pdflatex --yes"],
  "sources reference": ["Issue a short-lived Source reference", "sources reference <source-id> --api-key-id <key-id> --yes"],
  "sources delete": ["Delete an unreferenced Source", "sources delete <source-id> --yes"],
  maintenance: ["Control maintenance mode", "maintenance status"],
  "maintenance status": ["Read maintenance mode", "maintenance status"],
  "maintenance enable": ["Enable reject-new-jobs, read-only, or lockdown mode", "maintenance enable --mode reject-new-jobs --reason Maintenance --yes"],
  "maintenance disable": ["Disable maintenance mode", "maintenance disable --yes"],
  "ticket-keys": ["Manage ticket signing key revocations", "ticket-keys list"],
  "ticket-keys list": ["List ticket signing keys and revocations", "ticket-keys list"],
  "ticket-keys revoke": ["Revoke a ticket signing key through the given expiry", "ticket-keys revoke <kid> --expires-at 2030-01-01T00:00:00Z --reason Rotation --yes"],
  worker: ["Control the render worker", "worker status"],
  "worker status": ["Read worker and rendering state", "worker status"],
  "worker pause": ["Pause the worker", "worker pause --yes"],
  "worker resume": ["Resume the worker", "worker resume --yes"],
  "worker drain": ["Request a worker drain", "worker drain --yes"],
  system: ["Inspect status and runtime settings", "system status"],
  "system status": ["Read system status, including the effective output mode and output protection", "system status --json"],
  "system font-updates": [fontLabels.fontUpdates, "system font-updates --json"],
  "system set-font-updates": [fontLabels.fontPreferences, "system set-font-updates 1 --expected-revision 0 --enabled on --normal-updates on --security-updates off --reason Review --yes"],
  "system preview-fontsource": [fontsourceLabels.fontsourcePreview, "system preview-fontsource"],
  "system confirm-fontsource": [fontsourceLabels.fontsourceConfirm, "system confirm-fontsource --preview-token <preview-token> --yes"],
  "system config": ["Read current runtime settings and their effective sources", "system config --json"],
  "system plan-retention": [words.planRetention, "system plan-retention outputs --json"],
  "system apply-retention": [words.applyRetention, "system apply-retention outputs --plan-hash <hash> --reason Capacity --yes"],
  "system config preview": ["Preview a new Job retention policy", "system config preview source_retention_hours 336 --json"],
  "system config set": ["Set a runtime override", "system config set max_queue_length 40 --reason Capacity --yes"],
  "system config reset": ["Return a runtime setting to its host default", "system config reset max_queue_length --reason Capacity --yes"],
  backup: ["Inspect and schedule backups and manage retention", "backup status"],
  "backup status": ["Read backup and verification status", "backup status"],
  "backup create": ["Request a backup and return its current status", "backup create"],
  "backup verify": ["Request backup verification and return its current status", "backup verify"],
  "backup retention": ["Show retention or preview all three proposed limits", "backup retention --max-age-days 7 --max-generations 3 --max-total-bytes 0"],
  "backup retention set": ["Confirm all three proposed retention limits", "backup retention --max-age-days 7 --max-generations 3 --max-total-bytes 0 set --preview-token <token> --reason Capacity --yes"],
  audit: ["Read the Admin API audit trail", "audit list"],
  "audit list": ["List and filter audit entries by page", "audit list --result success --page 1 --page-size 20"],
  tex: ["Manage the TeX environment", "tex status"],
  "tex status": ["Read TeX environment state", "tex status"],
  "tex images": ["List available TeX images", "tex images"],
  "tex languages": ["List or search the language collection catalog", "tex languages --search japanese"],
  "tex country": ["Manage the TeX country setting", "tex country set --help"],
  "tex country set": ["Set the TeX country using a two-letter country code", "tex country set JP"],
  "tex country clear": ["Clear the TeX country setting", "tex country clear"],
  "tex apply": ["Apply an image with exactly one language selection mode", "tex apply --image latest --clear-languages --auto-update off --reason Testing --yes"],
  "tex policy": ["Set the normal cadence and security update preference", "tex policy --normal weekly --security on --reason Maintenance --yes"],
  "tex history": ["List the last 50 TeX operations with their reason and result", "tex history"],
  "tex operation": ["Read a TeX operation snapshot by ID", "tex operation <operation-id>"],
  "tex rollback": ["Roll back the TeX image and wait for its operation", "tex rollback --reason Recovery --yes"],
  "tex revalidate": ["Revalidate the TeX image and wait for its operation", "tex revalidate --reason Testing --yes"],
  "tex cleanup": ["Clean up unused images and wait for its operation", "tex cleanup --reason Maintenance --yes"],
  "tex refresh": ["Check for signed security advisories and scheduled Base updates", "tex refresh --reason Maintenance --yes"],
  "tex packages": ["List or search installed TeX packages", "tex packages latex"],
  "tex fonts": ["List or search available fonts", "tex fonts serif"],
  update: ["Manage application releases and update policy", "update status"],
  "update status": ["Read release, policy and last operation state", "update status"],
  "update check": ["Check an available application release", "update check"],
  "update policy": ["Change the stable-channel update policy", "update policy --mode notify --reason Maintenance --yes"],
  "update refresh": ["Refresh the list of update candidates", "update refresh --reason Maintenance --yes"],
  "update apply": ["Apply a release and wait for application and Updater confirmation", "update apply --reason Maintenance --yes"],
  "update rollback": ["Roll back the application and wait for confirmation", "update rollback --reason Recovery --yes"],
  "update operation": ["Read an application update operation snapshot by ID", "update operation <operation-id>"],
};

const optionDescriptions: Readonly<Record<string, string>> = {
  "--api-key-stdin": "read the key from redirected stdin",
  "--clear-email": "remove the current email address",
  "--client-type": "codex, claude-code, mcp, ci, or generic",
  "--cursor": "opaque nextCursor from the previous page",
  "--entrypoint": "relative path to the TeX entrypoint",
  "--email": "account email address",
  "--dpi": "PNG density, with --artifact previews/page-N.png",
  "--email-at-provider": "email address reported by the external provider",
  "--expires-at": "ISO 8601 expiration timestamp",
  "--height-px": "PNG height in pixels, with --artifact previews/page-N.png",
  "--from": "ISO 8601 start timestamp",
  "--idempotency-key": "reuse the same key for the same Source request",
  "--language": "one or more collection IDs from tex languages",
  "--long-edge-px":
    "PNG long edge in pixels, with --artifact previews/page-N.png",
  "--mode": "operation mode shown in the command example and reference",
  "--output": "new destination file path",
  "--page": "positive page number",
  "--page-size": "positive number of entries per page",
  "--preferred-username": "username reported by the external provider",
  "--preview-token": "token returned by backup retention preview",
  "--reason": "reason recorded in the audit log",
  "--role": "user, admin, or owner",
  "--svg": "request SVG as well as PDF",
  "--to": "ISO 8601 end timestamp",
  "--width-px": "PNG width in pixels, with --artifact previews/page-N.png",
  "--yes": "confirm the operation",
};

const conditions: Readonly<Record<string, string>> = {
  "users get":
    "system config set max_user_active_jobs 3 --user <id> --reason Capacity --yes\nsystem config reset max_user_storage_bytes --user <id> --reason Capacity --yes",
  "maintenance enable": humanText("emergencyStop"),
  "system status":
    "Use --json to inspect rendering.output for the configured and effective modes, limit enforcement, and the last output check.\nTmpfs is not recommended. Large documents can run out of memory because TeX and its output share host RAM.\nrendering.admission shows the last measurement for starting work: current values, limits, every unmet condition, waiting time, and findings about the settings. rendering.shortageLimit shows whether the automatic limit for new Jobs is set and active. fresh is false when the Worker is stopped or a render is running.\nhealth keeps the services, Docker, new Jobs and starting renders apart. idle is a normal stop, waiting ends when host resources recover, and unknown or unverified means there is no current evidence. health.metrics shows whether this host provides metrics.\nmanagementWork lists scheduled management tasks that wait, with the reasons and the end of the longest wait.",
  "system config set":
    "Use allow or deny for allow_project_artifact_pinning and timed, final, individual, latest or all for project_output_mode. Numeric limits take a non-negative integer. renderer_memory_psi_limit_percent and renderer_io_psi_limit_percent take a percentage above 0 and up to 100, or off. New work waits while the full avg10 value of host pressure is at or above the limit. Off removes only that check, so work can start while the host is overloaded. resource_shortage_limit_minutes takes 5 to 1440, or 0 to turn it off. New Jobs are rejected after no Job could start for that many minutes in a row because the host is short of resources. Only an owner can relax a limit.",
  "auth logout":
    "This does not revoke the key. Use api-keys revoke to end its validity on the server.",
  "users create":
    "Password requires --login-name and --password-stdin. External requires --subject.",
  "users update":
    "Supply at least one field. Use either --email or --clear-email.",
  "api-keys create":
    "Omit --expires-at for a key without an expiry. The key appears once on stdout.",
  "jobs download":
    "A PNG has 150 DPI unless you set one of --dpi, --long-edge-px, --width-px, or --height-px.",
  "service-accounts update": "Supply --name, --client-type, or both.",
  "sources create": "Use --engine with --render. The default is LuaLaTeX.",
  "sources render": "The default engine is LuaLaTeX.",
  "backup retention":
    "Supply all three limits to preview, or omit them all to read the current policy.",
  "backup retention set":
    "Supply all three limits before set. Use the preview token if the plan requires confirmation.",
  "tex apply":
    "Use exactly one of --language, --all-languages, or --clear-languages.",
};

const localized = locale !== "en";
const names: Readonly<Record<string, string>> = localized
  ? commandLabels()
  : {};
const options: Readonly<Record<string, string>> = localized
  ? optionLabels()
  : {};
const notes: Readonly<Record<string, string>> = localized
  ? conditionLabels()
  : {};

export function configureAdminHelp(command: Command, path = ""): void {
  const entry = commands[path];
  if (entry !== undefined) {
    const [description, example] = entry;
    if (names[path] || !command.description())
      command.description(names[path] ?? description);
    const note = [
      notes[path] ?? conditions[path],
      pickFields(command, path).positional ||
      path === "service-accounts create" ||
      path === "sources create" ||
      path === "api-keys create"
        ? words.pickHelp + "\n" + formatTerminal(words.pickKeys, { keys: "▲▼" })
        : undefined,
      path === "api-keys rotate" ? humanText("rotationEffect") : undefined,
      path === "api-keys create"
        ? [
            keyWords.renderingKey + " (render:create, render:read:own)",
            keyWords.advancedActions + " (--scope)",
          ].join("\n")
        : undefined,
      path === "system apply-retention" ||
      path === "backup retention set" ||
      path === "system confirm-fontsource"
        ? formatTerminal(words.planHelp, {
            option:
              path !== "system apply-retention"
                ? "--preview-token"
                : "--plan-hash",
          })
        : undefined,
      path === "system font-updates"
        ? fontUpdateHelp.join("\n")
        : path === "system set-font-updates"
          ? fontSaveHelp.join("\n")
          : undefined,
      path === "system confirm-fontsource"
        ? fontsourceLabels.fontsourceRisk
        : undefined,
      path === "jobs download" || path === "sources download"
        ? words.inputGrant
        : undefined,
      path === "jobs download"
        ? "n624-latex admin jobs download <job-id> --include-source --reason Support --output ./job.zip"
        : undefined,
    ]
      .filter(Boolean)
      .join("\n");
    if (note)
      command.addHelpText(
        "after",
        () =>
          "\n" +
          (localized ? wrapTerminal(note, process.stdout.columns) : note),
      );
    command.addHelpText("after", () => {
      const line = `${words.example}: n624-latex admin ${example}`;
      return (
        "\n" +
        (process.stdout.isTTY
          ? wrapTerminal(line, process.stdout.columns)
          : line)
      );
    });
  }
  if (localized)
    for (const option of command.options) {
      const flag = option.long ?? "";
      if (
        option.description &&
        (["--user", "--role", "--login-name"].includes(flag) ||
          (flag === "--preview-token" &&
            path === "system confirm-fontsource") ||
          (flag === "--reason" &&
            (path === "jobs download" || path === "sources download")))
      )
        continue;
      option.description =
        options[flag] ??
        (option.description || optionDescriptions[flag] || "").replace(
          ", or ",
          ", ",
        );
    }
  if (path === "api-keys create") {
    const scope = command.options.find((option) => option.long === "--scope");
    if (scope) {
      const note = localized
        ? adminLabels.renderReadOwnNote
        : "This key can read the input files and results of the user linked to the service account.";
      const prepare = localized
        ? adminLabels.preparePrivateFonts
        : "Local MCP can add private fonts for the key owner from sources allowed by the administrator.";
      scope.description = `${scope.description || "Scopes"} (render:read:own) ${note} (render:fonts:prepare) ${prepare} (+ ${fontPreparationScopes.join(" + ")})`;
    }
  }
  command.configureHelp({
    showGlobalOptions: true,
    ...(localized ? terminalHelp(words) : {}),
    optionDescription(option) {
      const description =
        Help.prototype.optionDescription.call(this, option) ||
        optionDescriptions[option.long ?? ""] ||
        option.name().replaceAll("-", " ");
      return option.mandatory
        ? `${description} (${words.required})`
        : description;
    },
  });
  for (const child of command.commands) {
    configureAdminHelp(child, path ? `${path} ${child.name()}` : child.name());
  }
}
