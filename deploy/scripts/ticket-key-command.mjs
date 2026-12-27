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
import { terminalSetupText as t } from "./setup-messages.mjs";
import { textView } from "../../packages/server-setup-core/src/text-view.mjs";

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
function guidance(result) {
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
  if (result.action !== "remove") notes.push(t("ticketWait"), t("ticketLeak"));
  if (result.approval) notes.push(t("ticketConfirm") + " --approval ID");
  return notes;
}
function describe(result) {
  return [textView(result).trimEnd(), ...guidance(result)].join("\n");
}
export async function ticketCommand(args, print, run = setupTickets) {
  const [action, ...flags] = args;
  if (action === "--help" && !flags.length) {
    print(
      [
        usage,
        t("ticketHelp"),
        t("ticketWait"),
        t("ticketLeak"),
        t("ticketRecover"),
      ].join("\n"),
    );
    return 0;
  }
  const kid = action === "remove" ? flags.shift() : "";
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
    (action === "remove" && !kid) ||
    (action === "status" ? reason || approval : !reason.trim())
  ) {
    print(usage);
    return 2;
  }
  const result = await run({ action, kid, reason, approval });
  const message = guidance(result).join(" ");
  print(
    format === "text"
      ? describe(result)
      : JSON.stringify({ ...result, message }),
  );
  return result.error ? (result.error === "ticketRecover" ? 5 : 4) : 0;
}
export async function ticketMenu(io, choose, run = setupTickets) {
  const status = await run({ action: "status" });
  io.print(describe(status));
  if (status.error) return;
  const ids = status.verification
    .filter((key) => key.removable)
    .map((key) => key.kid);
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
  io.print(describe(preview));
  if (
    !preview.approval ||
    (await io.ask(t("ticketConfirm") + " ")).trim() !== preview.approval
  )
    return;
  io.print(describe(await run({ ...input, approval: preview.approval })));
}
