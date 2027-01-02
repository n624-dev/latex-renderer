import {
  chooseTerminal,
  menuBack,
  interrupted,
  alignColumns,
  localDate,
  terminalIO,
  writeMenuLine,
} from "../../packages/server-setup-core/src/terminal-picker.mjs";
import { reviewTerminal, reviewContent } from "./terminal-approval.mjs";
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
function restorePlan(plan) {
  const view = output(plan);
  delete view.approval;
  return reviewContent(t("restoreMenu"), textView(view));
}
async function pickRecovery(io, error) {
  const locale = terminalSetupLocale();
  writeMenuLine(io, failure(error).message);
  const index = await chooseTerminal(
    io,
    t("restoreMenu"),
    ["RECOVER"],
    terminalMessages(locale).back,
    locale,
  );
  if (index === 0) return "RECOVER";
}
async function pickArchive(host, io, action, menu = false) {
  let files;
  try {
    files = await listRestoreArchives(host);
  } catch (error) {
    if (!menu) throw error;
    // Recovery has its own admission checks and does not need a usable archive.
    return pickRecovery(io, error);
  }
  const locale = terminalSetupLocale();
  const words = terminalMessages(locale);
  if (!files.length && !menu) {
    writeMenuLine(io, words.empty);
    return;
  }
  const labels = alignColumns(
    files.map(({ name, bytes, modifiedAt }) => [
      name,
      localDate(modifiedAt.toISOString(), locale),
      bytes + " B",
    ]),
  );
  if (menu) labels.push("RECOVER");
  const index = await chooseTerminal(
    io,
    t("restoreMenu") + "  " + action,
    labels,
    words.back,
    locale,
  );
  if (index != null) return files[index]?.name ?? "RECOVER";
}
export async function restoreCommand(
  args,
  print,
  host,
  review = reviewTerminal(),
  io = terminalIO(),
) {
  if (args.length === 1 && args[0] === "--help") {
    print(restoreHelp(Boolean(review)));
    return 0;
  }
  const picking =
    review && args.length === 1 && ["apply", "preview"].includes(args[0]);
  if (picking) {
    try {
      host ??= restoreHost();
      const selected = await pickArchive(host, io, args[0]);
      if (!selected) return 1;
      args = [args[0], selected];
    } catch (error) {
      if (error === interrupted) return 1;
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
      print(restorePlan(plan));
      if (!displayed || (await review(name)) !== name) return 1;
      approval = displayed;
    }
    const result = await runRestore(host ?? restoreHost(), {
      action,
      name,
      approval,
    });
    if (picking && action === "preview") print(restorePlan(result));
    else if (interactive) print(output(result).message);
    else print(JSON.stringify(output(result)));
    return 0;
  } catch (error) {
    print(JSON.stringify(failure(error)));
    return 1;
  }
}

async function confirmRecovery(io, host) {
  if ((await io.ask(t("confirmRecovery") + " ")).trim() !== "RECOVER")
    return { applied: false };
  const result = await runRestore(host ?? restoreHost(), { action: "recover" });
  io.print(output(result).message);
  return { applied: result.phase === "committed" };
}

async function applyFromMenu(io, host, name) {
  const preview = await runRestore(host, { action: "preview", name });
  io.print(restorePlan(preview));
  const approval = preview.approval;
  const answer = await io.ask(
    formatTerminal(terminalMessages(terminalSetupLocale()).confirmSetup, {
      word: name,
    }) + " ",
  );
  if (!approval || answer !== name) {
    if (answer) io.print(t("restoreChanged"));
    return { applied: false };
  }
  const result = await runRestore(host, { action: "apply", name, approval });
  io.print(output(result).message);
  return { applied: true };
}

export async function restoreMenu(io, host) {
  for (;;) {
    let name;
    try {
      if (io.picker && !io.recoveringRestore) {
        host ??= restoreHost();
        name = await pickArchive(host, io.picker, "apply", true);
        if (!name) throw menuBack;
      } else {
        name = (await io.ask(t("restorePrompt") + " ")).trim();
      }
      if (!name) return { applied: false };
      if (name === "RECOVER") return await confirmRecovery(io, host);
      host ??= restoreHost();
      try {
        return await applyFromMenu(io, host, name);
      } catch (error) {
        if (!io.picker || error.code !== "RESTORE_RECOVER") throw error;
        // The setup command returns when this menu closes. Offer recovery now.
        if (!(await pickRecovery(io.picker, error))) throw menuBack;
        return await confirmRecovery(io, host);
      }
    } catch (error) {
      if (error === menuBack && name) continue;
      if (error === menuBack || error.name === "AbortError") throw error;
      io.print(failure(error).message);
      return { applied: false };
    }
  }
}
