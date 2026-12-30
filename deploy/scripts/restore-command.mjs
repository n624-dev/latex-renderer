import {
  formatTerminal,
  terminalMessages,
} from "../../packages/server-setup-core/src/terminal-messages.mjs";
import { wrapTerminal } from "../../packages/server-setup-core/src/text-view.mjs";
import {
  terminalSetupText as t,
  terminalSetupLocale,
} from "./setup-messages.mjs";
import { runRestore } from "./server-restore.mjs";
import { restoreHost } from "./restore-host.mjs";

const usage = [
  "server restore preview ARCHIVE",
  "server restore apply ARCHIVE --approval ID",
  "server restore recover",
].join("\n");
const messages = new Map([
  ["OWNER_NOT_READY", "OWNER_NOT_READY"],
  ["RESTORE_RECOVER", "restoreRequired"],
  ["RESTORE_SPACE", "restoreSpace"],
  ["RESTORE_CHANGED", "restoreChanged"],
  ["RESTORE_VERSION", "restoreVersion"],
  ["RESTORE_BUSY", "restoreBusy"],
  ["MUTATION_LOCK_BUSY", "restoreBusy"],
]);
function failure(error) {
  return {
    code: messages.has(error.code) ? error.code : "RESTORE_FAILED",
    message: t(messages.get(error.code) ?? "restoreFailed"),
  };
}
function output(result) {
  if (result.approval && !result.phase)
    return {
      ...result,
      warning:
        t("restoreWarning") +
        " " +
        t("ticketRestore") +
        " " +
        t(result.restoreFonts ? "replaceFonts" : "keepFonts"),
    };
  return {
    ...result,
    message:
      t(
        result.phase === "committed"
          ? "restoreDone"
          : result.phase === "rolledBack"
            ? "restoreUndo"
            : "restoreIdle",
      ) + (result.fontsourcePaused ? " " + t("restoreFontsourcePaused") : ""),
  };
}
function restoreHelp() {
  const locale = terminalSetupLocale();
  const words = terminalMessages(locale);
  return locale === "en"
    ? usage
    : wrapTerminal(
        [
          usage,
          t("restoreWarning"),
          formatTerminal(words.approval, { option: "--approval ID" }),
          formatTerminal(words.restore, { command: "server restore recover" }),
        ].join("\n"),
        process.stdout.columns,
      );
}
export async function restoreCommand(args, print, host) {
  if (args.length === 1 && args[0] === "--help") {
    print(restoreHelp());
    return 0;
  }
  const [action, name, flag, approval] = args;
  if (!(
    (action === "recover" && args.length === 1) ||
    (action === "preview" && args.length === 2) ||
    (action === "apply" &&
      args.length === 4 &&
      flag === "--approval" &&
      approval)
  )) {
    print(restoreHelp());
    return 1;
  }
  try {
    print(
      JSON.stringify(
        output(
          await runRestore(host ?? restoreHost(), { action, name, approval }),
        ),
      ),
    );
    return 0;
  } catch (error) {
    print(JSON.stringify(failure(error)));
    return 1;
  }
}

export async function restoreMenu(io, host) {
  const name = (await io.ask(t("restorePrompt") + " ")).trim();
  if (!name) return { applied: false };
  try {
    host ??= restoreHost();
    if (name === "RECOVER") {
      if ((await io.ask(t("confirmRecovery") + " ")).trim() !== "RECOVER")
        return { applied: false };
      const result = await runRestore(host, { action: "recover" });
      io.print(output(result).message);
      return { applied: result.phase === "committed" };
    }
    const preview = await runRestore(host, { action: "preview", name });
    io.print(JSON.stringify(preview, null, 2));
    io.print(output(preview).warning);
    const approval = (await io.ask(t("restoreConfirm") + " ")).trim();
    if (approval !== preview.approval) {
      if (approval) io.print(t("restoreChanged"));
      return { applied: false };
    }
    const result = await runRestore(host, { action: "apply", name, approval });
    io.print(output(result).message);
    return { applied: true };
  } catch (error) {
    io.print(failure(error).message);
    return { applied: false };
  }
}
