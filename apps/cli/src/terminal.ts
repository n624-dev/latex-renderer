import { Help, type Command } from "commander";
import { terminalDisplayLocale } from "@latex-renderer/shared/locale";
import {
  terminalMessages,
  formatTerminal as format,
} from "../../../packages/server-setup-core/src/terminal-messages.mjs";
import {
  terminalHelp,
  parserDiagnostic,
} from "../../../packages/server-setup-core/src/terminal-help.mjs";
import { wrapTerminal } from "../../../packages/server-setup-core/src/text-view.mjs";
import { menuText as m } from "./menu-messages.js";
import { humanText, humanDiagnostic } from "./messages.js";

const locale = terminalDisplayLocale(process.env);
const t = terminalMessages(locale);
export const documentHelp = {
  planHelp: format(t.planHelp, { option: "--plan-hash" }),
  retentionQuestion: t.retentionQuestion,
  pick: t.pickHelp + "\n" + format(t.pickKeys, { keys: "▲▼" }),
  deniedList: t.deniedList,
  untitled: t.untitled,
  listOneOffSources: t.listOneOffSources,
  sourceFileName: t.sourceFileName,
  sourceProject: t.sourceProject,
  sourceDate: t.sourceDate,
  jobDownload: t.jobDownload,
  showOutputRetention: t.showOutputRetention,
  outputHours: t.outputHours,
  immediateCleanup: t.immediateCleanup,
  jobBundle: t.jobBundle,
  reviewedPlanHash: t.reviewedPlanHash,
  cursor: format(t.cursor, { field: "nextCursor" }),
};
export const localized = locale !== "en";
export function recoveryMessages(messages: typeof t) {
  return {
    check: (command: string, status?: string) =>
      status
        ? format(messages.checkJob, { command, status })
        : format(messages.run, { command }),
    draft: (key: string) =>
      format(messages.draftRetry, { option: "--idempotency-key", key }),
    replay: (command: string) => format(messages.replay, { command }),
    retryLookup: (command: string) => format(messages.retryLookup, { command }),
  };
}
export const recoveryLabels = recoveryMessages(t);

export function missingFilesHint() {
  return format(t.addMissing, { option: "--add-file <path=local>" });
}

export function configureDocumentHelp(program: Command) {
  const descriptions: Record<string, string> = {
    auth: m.account,
    login: humanText("storeARenderApiKeyRead"),
    status: m.details,
    list: m.list,
    add: m.create,
    use: t.default,
    remove: m.remove,
    migrate: humanText("useSavedKey", { origin: "<url>" }),
    render: m.render,
    source: m.source,
    upload: m.upload,
    final: m.final,
    "mark-final": t.markFinal,
    "unmark-final": t.unmarkFinal,
    get: m.details,
    jobs: m.jobs,
    create: m.create,
    rename: m.rename,
    delete: m.remove,
    cancel: m.cancel,
    download: m.download,
    "retry-svg": t.retrySvg,
    show: m.details,
    open: m.open,
    put: m.addFile,
    save: m.save,
    check: m.check,
    edit: m.edit,
    capabilities: m.capabilities,
    packages: m.packages,
    fonts: m.fonts,
    search: m.search,
  };
  const options: Record<string, string> = {
    "--api-key-stdin": humanText("storeARenderApiKeyRead"),
    "--url": humanText("connectionUrl"),
    "--confirm-origin": t.confirmUrl,
    "--yes": t.confirm,
    "--cursor": documentHelp.cursor,
    "--font-version": m.version,
    "--license-name": t.licenseName,
    "--license-file": t.licenseFile,
    "--output": t.target,
    "--expected-selection-revision": format(t.selection, {
      command: "projects final",
    }),
  };
  function visit(command: Command) {
    const label = descriptions[command.name()];
    if (label && (!command.description() || command.name().includes("final")))
      command.description(label);
    command.configureHelp({
      ...terminalHelp(t),
      optionDescription(option) {
        let description = Help.prototype.optionDescription.call(this, option);
        if (option.long === "--expected-selection-revision" || !description)
          description = options[option.long ?? ""] ?? description;
        if (option.long === "--skill-target" || option.long === "--mcp-target")
          description = description.replace(", or ", ", ");
        return option.mandatory
          ? description + " (" + t.required + ")"
          : description;
      },
    });
    command.commands.forEach(visit);
  }
  visit(program);
}
export function parserOutput(text: string) {
  return localized && text.startsWith("error:")
    ? humanLine(parserDiagnostic(text, t)) + "\n"
    : text;
}
export function documentExamples(text: string) {
  if (!localized) return text;
  return wrapTerminal(
    text.replace(
      "Local MCP (stdio)  n624-latex mcp",
      format(t.localMcp, { command: "n624-latex mcp" }),
    ),
    process.stdout.columns,
  );
}

export function humanLine(text: string) {
  return localized ? wrapTerminal(text, process.stderr.columns) : text;
}
export function documentDiagnostic(message: string) {
  if (!localized) return humanDiagnostic(message);
  const translated = humanDiagnostic(message);
  if (translated !== message) return translated;
  if (message.startsWith("Manage the installed client with "))
    return format(t.manage, {
      manager: message.slice("Manage the installed client with ".length),
    });
  if (message.includes(" must be both,")) {
    const [option = "", values = ""] = message.split(" must be ");
    return format(t.choicesFor, {
      option,
      values: values.replace(", or ", ", "),
    });
  }
  if (
    message.startsWith("Job ") &&
    message.endsWith(" was accepted. Check its status before submitting again.")
  )
    return format(t.accepted, { id: message.split(" ")[1] ?? "" });
  if (message.startsWith("Project does not contain "))
    return format(t.missingFile, {
      path: message.slice("Project does not contain ".length),
    });
  const tooLarge = /^(Source ZIP|Project files) exceeds? (\d+) bytes$/.exec(
    message,
  );
  if (tooLarge)
    return tooLarge[1] === "Source ZIP"
      ? format(t.fileLimit, { path: "ZIP", limit: `${tooLarge[2] ?? ""} B` })
      : format(t.projectLimit, { limit: tooLarge[2] ?? "" });
  if (
    message.startsWith("Symlink is not allowed: ") ||
    message.startsWith("Project entry is not a regular file: ")
  )
    return format(t.regular, {
      path: message.slice(message.indexOf(": ") + 2),
    });
  const messages = new Map([
    ["Credential target URL is invalid", format(t.invalidId, { field: "URL" })],
    ["Credential target URL must not contain user information", t.url],
    [
      "Credential target URL must use HTTPS (HTTP is allowed only for loopback)",
      t.https,
    ],
    ["Credential target origin is not trusted", t.trustUrl],
    ["Project must contain at least one .tex file", t.texRequired],
    ["Artifact output directory cannot be the project root", t.path],
    ["Artifact output directory changed while writing", t.path],
    ["PDF output directory changed while downloading", t.path],
    ["Artifact size or SHA256 is invalid", t.verify],
    [
      "Downloaded artifact does not match its advertised size and SHA256",
      t.verify,
    ],
    [
      "Artifact metadata is invalid or exceeds the 1 GiB/10000 entry transaction limit",
      t.downloadLimit,
    ],
    ["Server returned duplicate artifact paths", t.unsafePaths],
    ["Server returned an unsafe preview path", t.unsafePaths],
    ["Server returned an unsafe SVG artifact path", t.unsafePaths],
    ["Server returned more than 100 previews", t.previewCount],
    [
      ".latexrenderignore must be a regular file, not a symbolic link",
      format(t.regular, { path: ".latexrenderignore" }),
    ],
    [
      ".latexrenderignore must not exceed 1 MiB",
      format(t.fileLimit, { path: ".latexrenderignore", limit: "1 MiB" }),
    ],
    ["This transport cannot request ungenerated pages", t.noPreview],
    ["This transport does not support SVG-only retries", t.noSvg],
    [
      "Open a terminal or use a connection subcommand",
      format(t.connect, { command: "connection --help" }),
    ],
    ["Revision id is invalid", format(t.invalidId, { field: "revisionId" })],
    ["Unknown error", t.retryStatus],
    [
      "Local operation interrupted. Check the status of any accepted Job before submitting again.",
      t.interrupted,
    ],
    [
      "The local operation timed out. Check the status of any accepted Job before submitting again.",
      [t.timeout, t.beforeRetry].join("\n"),
    ],
    [
      "Local status-wait timeout. This client did not cancel the server Job; check its status or cancel it explicitly",
      [
        t.timeout,
        format(t.jobRunning, {
          status: "jobs get <id>",
          cancel: "jobs cancel <id>",
        }),
      ].join("\n"),
    ],
    ["The local PDF workflow was interrupted.", t.interrupted],
    [
      "Local rendering workflow was interrupted after the server accepted the Job",
      t.interrupted,
    ],
    ["The server did not return a Job admission reply.", t.noReply],
    ["Output must be a .pdf file", t.pdfPath],
    ["The renderer returned no valid PDF", t.badPdf],
    [
      "Invalid render idempotency key",
      format(t.invalidId, { field: "--idempotency-key" }),
    ],
    ["Source must be a project directory or .zip file", t.input],
    ["Source ZIP is empty", t.input],
    [
      "Requested preview page is outside the PDF",
      format(t.previewRange, { option: "--preview-page" }),
    ],
    ["Preview metadata is not available", t.noPreview],
    ["The server did not provide the requested PNG size", t.noPreview],
    [
      "Set at most one of dpi, longEdgePx, widthPx and heightPx, as an integer within its range",
      format(t.pngSize, {
        options: "--dpi, --long-edge-px, --width-px, --height-px",
      }),
    ],
    [
      "A PNG size needs selected preview pages and cannot be used with PDF-only downloads",
      format(t.pngPages, { pages: "--preview-page", pdf: "--pdf-only" }),
    ],
  ]);
  return messages.get(message) ?? message;
}
