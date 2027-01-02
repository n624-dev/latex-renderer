import { actionQuestion } from "../../packages/server-setup-core/src/terminal-picker.mjs";
import {
  reviewTerminal,
  reviewText,
  applyPrompt,
} from "./terminal-approval.mjs";
import { wrapTerminal } from "../../packages/server-setup-core/src/text-view.mjs";
import { terminalMessages } from "../../packages/server-setup-core/src/terminal-messages.mjs";
import {
  terminalSetupLocale,
  terminalSetupText as t,
} from "./setup-messages.mjs";
import {
  keyCommandMessages,
  setupKeyOperation,
} from "./ticket-key-command.mjs";
import { relayOperation } from "./relay-https-change.mjs";

export const setupRelay = (input) => setupKeyOperation(input, relayOperation);

function message(result) {
  if (result.offline && !result.error) return t("relayOffline");
  return t(result.error ?? result.issue ?? "relayReady");
}

function describe(result, words) {
  const lines = [t("relayHttps")];
  if (result.origin) lines.push(result.origin);
  if (typeof result.enabled === "boolean")
    lines.push(t(result.enabled ? "enabled" : "disabled"));
  if (result.offline && result.issue) lines.push(t(result.issue));
  lines.push(
    words && result.error === "ticketRecover"
      ? words.recovery
      : message(result),
  );
  if (result.approval)
    lines.push(
      t(result.action === "enable" ? "relayEnable" : "relayDisable"),
      ...(result.offline
        ? []
        : [t(result.createIdentity ? "relayCreate" : "relayKeep")]),
      ...result.units,
      result.approval,
    );
  if (result.approval && words) lines.push(words.approval);
  return lines.join("\n");
}

function relayPlan(result) {
  const words = terminalMessages(terminalSetupLocale());
  return reviewText(
    actionQuestion(
      t(result.action === "enable" ? "relayEnable" : "relayDisable"),
      terminalSetupLocale(),
    ),
    [
      ...(result.origin ? [[words.publicAddress, result.origin]] : []),
      [
        words.plannedAction,
        t(
          result.offline
            ? "relayOffline"
            : result.createIdentity
              ? "relayCreate"
              : "relayKeep",
        ),
      ],
      ...(result.offline && result.issue ? [["", t(result.issue)]] : []),
      ...(result.units?.length
        ? [[t("ticketServices"), result.units.join(", ")]]
        : []),
    ],
  );
}
export async function relayCommand(
  args,
  print,
  run = setupRelay,
  review = reviewTerminal(),
) {
  const usage =
    "server ai https status|enable|disable [--approval ID] [--json]";
  const [action, ...flags] = args;
  if (action === "--help" && !flags.length) {
    print(usage + "\n" + keyCommandMessages().approvalHelp);
    return 0;
  }
  let json = false,
    approval = "";
  const invalid = () => {
    print(
      args.includes("--json")
        ? JSON.stringify({ error: "invalidSettings", message: usage })
        : usage,
    );
    return 2;
  };
  if (!["status", "enable", "disable"].includes(action)) return invalid();
  while (flags.length) {
    const flag = flags.shift();
    if (flag === "--json" && !json) json = true;
    else if (
      flag === "--approval" &&
      !approval &&
      action !== "status" &&
      /^[a-f0-9]{64}$/.test(flags[0] ?? "")
    )
      approval = flags.shift();
    else return invalid();
  }
  const input = { action, approval };
  let result = await run(input);
  const displayed = result.approval;
  if (
    review &&
    !json &&
    action !== "status" &&
    !approval &&
    !result.error &&
    displayed
  ) {
    print(relayPlan(result));
    if ((await review()) !== "y") return 2;
    result = await run({ ...input, approval: displayed });
  }
  if (json) print(JSON.stringify({ ...result, message: message(result) }));
  else
    print(
      wrapTerminal(
        describe(result, keyCommandMessages()),
        process.stdout.columns,
      ),
    );
  return result.error ? (result.error === "ticketRecover" ? 5 : 4) : 0;
}

export async function relayMenu(io, choose, run = setupRelay) {
  const state = await run({ action: "status" });
  io.print(describe(state));
  if (state.error || (!state.enabled && !state.reachable)) return;
  const action = state.enabled ? "disable" : "enable";
  if (
    (await choose(
      io,
      [t(state.enabled ? "relayDisable" : "relayEnable")],
      t("selectSetting"),
    )) !== 0
  )
    return;
  const preview = await run({ action });
  if (!preview.approval || preview.error) return io.print(describe(preview));
  io.print(relayPlan(preview));
  if ((await io.ask(applyPrompt())) !== "y") return;
  io.print(describe(await run({ action, approval: preview.approval })));
}
