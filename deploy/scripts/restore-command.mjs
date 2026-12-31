import {
  chooseTerminal,
  terminalIO,
  writeMenuLine,
} from "../../packages/server-setup-core/src/terminal-picker.mjs";
import { reviewTerminal } from "./terminal-approval.mjs";
import { textView } from "../../packages/server-setup-core/src/text-view.mjs";
import {
  formatTerminal,
  terminalMessages,
} from "../../packages/server-setup-core/src/terminal-messages.mjs";
import { wrapTerminal } from "../../packages/server-setup-core/src/text-view.mjs";
import {
  terminalSetupText as t,
  terminalSetupLocale,
} from "./setup-messages.mjs";
import { runRestore, listRestoreArchives } from "./server-restore.mjs";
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
function restoreHelp(interactive = false) {
  const locale = terminalSetupLocale();
  const words = terminalMessages(locale);
  const synopsis = interactive
    ? usage
        .replaceAll(" ARCHIVE", " [ARCHIVE]")
        .replace("--approval ID", "[--approval ID]") +
      "\n" +
      words.archiveHelp
    : usage;
  return locale === "en"
    ? synopsis
    : wrapTerminal(
        [
          synopsis,
          t("restoreWarning"),
          formatTerminal(words.approval, { option: "--approval ID" }),
          formatTerminal(words.restore, { command: "server restore recover" }),
        ].join("\n"),
        process.stdout.columns,
      );
}
export async function restoreCommand(
  args,
  print,
  host,
  review = reviewTerminal(),
  io = terminalIO(),
) {
  if (args.length === 1 && args[0] === "--help") {
    print(restoreHelp(true));
    return 0;
  }
  if (review && args.length === 1 && ["apply", "preview"].includes(args[0])) {
    try {
      host ??= restoreHost();
      const files = await listRestoreArchives(host);
      const words = terminalMessages(terminalSetupLocale());
      if (!files.length) {
        writeMenuLine(io, words.empty);
        return 1;
      }
      const index = await chooseTerminal(
        io,
        "server restore " + args[0],
        files.map(
          ({ name, bytes, modifiedAt }) =>
            modifiedAt.toISOString() + "  " + bytes + " B  " + name,
        ),
        words.back,
      );
      if (index == null) return 1;
      args = [args[0], files[index].name];
    } catch (error) {
      print(JSON.stringify(failure(error)));
      return 1;
    }
  }
  const [action, name, flag] = args;
  let approval = args[3];
  const interactive =
    review &&
    action === "apply" &&
    args.length === 2 &&
    name &&
    !name.startsWith("-");
  if (!(
    interactive ||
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
    if (interactive) {
      host ??= restoreHost();
      const plan = await runRestore(host, { action: "preview", name });
      const displayed = plan.approval;
      print(
        wrapTerminal(textView(output(plan)).trimEnd(), process.stdout.columns),
      );
      if (!displayed || (await review(name)) !== name) return 1;
      approval = displayed;
    }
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
