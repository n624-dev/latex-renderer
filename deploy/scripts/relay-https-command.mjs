import { terminalSetupText as t } from "./setup-messages.mjs";
import { setupKeyOperation } from "./ticket-key-command.mjs";
import { relayOperation } from "./relay-https-change.mjs";

export const setupRelay = (input) => setupKeyOperation(input, relayOperation);

function message(result) {
  return t(result.error ?? result.issue ?? "relayReady");
}

function describe(result) {
  const lines = [t("relayHttps")];
  if (result.origin) lines.push(result.origin);
  if (typeof result.enabled === "boolean")
    lines.push(t(result.enabled ? "enabled" : "disabled"));
  lines.push(message(result));
  if (result.approval)
    lines.push(
      t(result.action === "enable" ? "relayEnable" : "relayDisable"),
      t(result.createIdentity ? "relayCreate" : "relayKeep"),
      ...result.units,
      result.approval,
    );
  return lines.join("\n");
}

export async function relayCommand(args, print, run = setupRelay) {
  const usage =
    "server ai https status|enable|disable [--approval ID] [--json]";
  const [action, ...flags] = args;
  if (action === "--help" && !flags.length) {
    print(usage);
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
  const result = await run({ action, approval });
  if (json) print(JSON.stringify({ ...result, message: message(result) }));
  else
    print(
      describe(result) +
        (result.approval ? "\n" + t("ticketConfirm") + " --approval ID" : ""),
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
  io.print(describe(preview));
  if (
    !preview.approval ||
    (await io.ask(t("ticketConfirm") + " ")).trim() !== preview.approval
  )
    return;
  io.print(describe(await run({ action, approval: preview.approval })));
}
