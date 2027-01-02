import {
  chooseTerminal,
  actionQuestion,
  interrupted,
  terminalIO,
  writeMenuLine,
} from "../../packages/server-setup-core/src/terminal-picker.mjs";
import {
  reviewTerminal,
  reviewContent,
  applyPrompt,
} from "./terminal-approval.mjs";
import {
  formatTerminal,
  terminalMessages,
} from "../../packages/server-setup-core/src/terminal-messages.mjs";
import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { withHostMutationLock } from "./mutation-lock.mjs";
import { controlledServerSetupRelease } from "./server-setup-initial-host.mjs";
import { requireSetupIdle } from "./server-setup-operations.mjs";
import { createAuthenticationChangeHost } from "./configure-authentication.mjs";
import {
  requireUpdateIdle,
  restorePending,
  restoreServices,
} from "./restore-host.mjs";
import { ticketOperation } from "./ticket-key-change.mjs";
import {
  terminalSetupText as t,
  terminalSetupLocale,
} from "./setup-messages.mjs";
import {
  textView,
  wrapTerminal,
} from "../../packages/server-setup-core/src/text-view.mjs";

const usage = [
  "server ticket-keys status [--format json|text]",
  "server ticket-keys rotate --reason TEXT [--approval ID] [--format json|text]",
  "server ticket-keys remove KID --reason TEXT [--approval ID] [--format json|text]",
].join("\n");

export function setupTickets(input) {
  return setupKeyOperation(input, ticketOperation);
}

export async function setupKeyOperation(input, operation) {
  try {
    if (process.geteuid?.() !== 0) throw new Error();
    return await withHostMutationLock(async () => {
      const release = await controlledServerSetupRelease();
      if (
        (await realpath("/opt/latex-renderer/current")) !== release ||
        import.meta.filename !==
          join(release, "deploy/scripts/ticket-key-command.mjs")
      )
        throw new Error();
      const { store, host } = createAuthenticationChangeHost();
      if (await store.journal()) return { error: "ticketRecover" };
      await requireSetupIdle();
      await requireUpdateIdle();
      if (await restorePending()) return { error: "restoreBusy" };
      if (input.action !== "status") restoreServices().available();
      try {
        return await operation(store, host, input, release);
      } catch (error) {
        if (await store.journal()) return { error: "ticketRecover" };
        throw error;
      }
    });
  } catch (error) {
    if (["RESTORE_BUSY", "MUTATION_LOCK_BUSY"].includes(error.code))
      return { error: "restoreBusy" };
    return {
      error: [
        "relayIdentity",
        "relayUndo",
        "ticketUnsupported",
        "ticketUndo",
        "ticketWait",
        "ticketReason",
        "restoreChanged",
        "hostNotReady",
      ].includes(error.code)
        ? error.code
        : "hostFailure",
    };
  }
}
export function keyCommandMessages() {
  const words = terminalMessages(terminalSetupLocale());
  return {
    approvalHelp: words.approvalHelp,
    approval: formatTerminal(words.approval, { option: "--approval ID" }),
    recovery: formatTerminal(words.recovery, {
      status: "sudo n624-latex server config status",
      recover: "sudo n624-latex server config recover",
    }),
    leak: words.leak,
  };
}
function guidance(result, words) {
  if (words && result.error === "ticketRecover") return [words.recovery];
  if (result.error) return [t(result.error)];
  const notes = [
    t(
      result.approval
        ? "ticketHelp"
        : result.action
          ? "hostDone"
          : "ticketKeys",
    ),
  ];
  if (result.action !== "remove")
    notes.push(t("ticketWait"), words?.leak ?? t("ticketLeak"));
  if (result.approval)
    notes.push(words?.approval ?? t("ticketConfirm") + " --approval ID");
  return notes;
}
function describe(result, words) {
  const notes = guidance(result, words).join("\n");
  return [
    textView(result).trimEnd(),
    words ? wrapTerminal(notes, process.stdout.columns) : notes,
  ].join("\n");
}
function ticketPlan(result) {
  const view = { ...result };
  delete view.approval;
  const words = terminalMessages(terminalSetupLocale());
  const title =
    result.action === "remove"
      ? formatTerminal(words.deleteTarget, {
          target: t("ticketKeys") + " " + result.kid,
        })
      : actionQuestion(t("rotate"), terminalSetupLocale());
  return reviewContent(
    title,
    [
      textView(view).trimEnd(),
      t("ticketHelp"),
      ...(result.action === "remove" ? [] : [t("ticketWait"), words.leak]),
    ].join("\n"),
  );
}
export async function ticketCommand(
  args,
  print,
  run = setupTickets,
  review = reviewTerminal(),
  io = terminalIO(),
) {
  const [action, ...flags] = args;
  if (action === "--help" && !flags.length) {
    const words = keyCommandMessages();
    print(
      wrapTerminal(
        [
          review ? usage.replace("remove KID", "remove [KID]") : usage,
          t("ticketHelp"),
          t("ticketWait"),
          words.leak,
          words.approval,
          words.approvalHelp,
        ].join("\n"),
        process.stdout.columns,
      ),
    );
    return 0;
  }
  const picking =
    review &&
    action === "remove" &&
    flags[0]?.startsWith("--") &&
    !args.includes("--approval") &&
    !args.includes("--json") &&
    !args.some((v, i) => v === "--format" && args[i + 1] === "json");
  let kid = action === "remove" && !picking ? flags.shift() : "";
  const options = new Map();
  while (flags.length) {
    const flag = flags.shift(),
      value = flags.shift();
    if (
      !["--format", "--reason", "--approval"].includes(flag) ||
      !value ||
      options.has(flag)
    ) {
      print(usage);
      return 2;
    }
    options.set(flag, value);
  }
  const format = options.get("--format") ?? "json",
    reason = options.get("--reason") ?? "",
    approval = options.get("--approval") ?? "";
  if (
    !["text", "json"].includes(format) ||
    !["status", "rotate", "remove"].includes(action) ||
    (action === "remove" && !kid && !picking) ||
    (action === "status" ? reason || approval : !reason.trim())
  ) {
    print(usage);
    return 2;
  }
  if (picking) {
    const status = await run({ action: "status" });
    if (status.error) {
      print(describe(status, keyCommandMessages()));
      return status.error === "ticketRecover" ? 5 : 4;
    }
    const words = terminalMessages(terminalSetupLocale());
    writeMenuLine(io, status.activeKid + "  " + words.keyInUse);
    for (const key of status.verification)
      if (!key.removable)
        writeMenuLine(
          io,
          key.kid +
            "  " +
            t("ticketWait") +
            (key.removeAfter ? "  " + key.removeAfter : ""),
        );
    const ids = status.verification
      .filter((key) => key.removable === true && key.kid !== status.activeKid)
      .map((key) => key.kid);
    if (!ids.length) {
      writeMenuLine(io, words.empty);
      return 2;
    }
    const index = await chooseTerminal(
      io,
      t("ticketRemove"),
      ids,
      words.back,
      terminalSetupLocale(),
    ).catch((error) => {
      if (error !== interrupted) throw error;
      return null;
    });
    if (index == null) return 2;
    kid = ids[index];
  }
  const input = { action, kid, reason, approval };
  let result = await run(input);
  const displayed = result.approval;
  if (
    review &&
    !args.includes("--json") &&
    options.get("--format") !== "json" &&
    action !== "status" &&
    !approval &&
    !result.error &&
    displayed
  ) {
    print(ticketPlan(result));
    if ((await review()) !== "y") return 2;
    result = await run({ ...input, approval: displayed });
  }

  print(
    format === "text"
      ? describe(result, keyCommandMessages())
      : JSON.stringify({ ...result, message: guidance(result).join(" ") }),
  );
  return result.error ? (result.error === "ticketRecover" ? 5 : 4) : 0;
}
export async function ticketMenu(io, choose, run = setupTickets) {
  const status = await run({ action: "status" });
  io.print(describe(status));
  if (status.error) return;
  const ids = status.verification
    .filter((key) => key.removable === true && key.kid !== status.activeKid)
    .map((key) => key.kid);
  io.print(
    status.activeKid + "  " + terminalMessages(terminalSetupLocale()).keyInUse,
  );
  for (const key of status.verification)
    if (!key.removable)
      io.print(
        key.kid + "  " + t("ticketWait") + "  " + (key.removeAfter ?? ""),
      );
  const selection = await choose(
    io,
    [t("rotate"), ...ids.map((id) => t("ticketRemove") + " " + id)],
    t("ticketKeys"),
  );
  if (selection < 0) return;
  const reason = (await io.ask(t("ticketReason") + " ")).trim();
  if (!reason) return;
  const input = {
    action: selection === 0 ? "rotate" : "remove",
    kid: ids[selection - 1] ?? "",
    reason,
  };
  const preview = await run(input);
  if (!preview.approval || preview.error) return io.print(describe(preview));
  io.print(ticketPlan(preview));
  if ((await io.ask(applyPrompt())) !== "y") return;
  io.print(describe(await run({ ...input, approval: preview.approval })));
}
