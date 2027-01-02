import { terminalMessages } from "../../packages/server-setup-core/src/terminal-messages.mjs";
import { httpsOrigin } from "./server-host-commands.mjs";
import { URL } from "node:url";
import {
  terminalText,
  textView,
  terminalWidth,
} from "../../packages/server-setup-core/src/text-view.mjs";
import {
  chooseTerminal,
  writeReviewFields,
  menuBack,
  interrupted,
  terminalIO,
  readMenuAnswer,
} from "../../packages/server-setup-core/src/terminal-picker.mjs";
import {
  terminalSetupLocale,
  terminalSetupText as t,
} from "./setup-messages.mjs";

export function setupTerminal(input, output, questions, controller) {
  const { signal } = controller;
  const picker = terminalIO(input, output, signal);
  const ask = picker.ask;
  async function read(operation) {
    signal.throwIfAborted();
    let answer;
    try {
      answer = await operation();
    } catch (error) {
      if (error !== interrupted) throw error;
      controller.abort();
    }
    if (answer === null) controller.abort();
    signal.throwIfAborted();
    return answer;
  }
  picker.ask = (move) => read(() => ask(move));
  const question = async (prompt) => {
    const answer = await read(() =>
      readMenuAnswer(input, questions, undefined, prompt, signal),
    );
    if (answer === undefined) throw menuBack;
    return answer;
  };
  return { picker, question };
}

export async function choose(io, options, label, words) {
  if (io.picker) {
    const backFirst =
      label.includes("[") ||
      ["selectSetting", "backupChoose", "chooseSecretOnly"].some(
        (key) => label === t(key),
      );
    const index = await chooseTerminal(
      io.picker,
      label,
      options,
      t("back"),
      terminalSetupLocale(),
      words,
      backFirst,
    );
    return index ?? -1;
  }
  for (const [index, option] of options.entries())
    io.print(`${index + 1}. ${option}`);
  const value = (await io.ask(label + " ")).trim();
  if (!value) return -1;
  if (words) {
    const answer = value.toLowerCase();
    const named = words.findIndex(
      (word, index) =>
        word === answer || options[index].toLowerCase() === answer,
    );
    if (named >= 0) return named;
  }
  const index = Number(value) - 1;
  if (!Number.isInteger(index) || index < 0 || index >= options.length) {
    io.print(t("invalidChoice"));
    return -1;
  }
  return index;
}

export async function passwordInput(io) {
  const password = await io.askSecret(t("ownerPasswordHidden") + " ");
  if (password !== (await io.askSecret(t("confirmOwnerPasswordHidden") + " ")))
    throw new Error(t("passwordMismatch"));
  return password;
}

export const hostChoices = () => [
  t("hostReadiness"),
  t("updateRecovery"),
  t("optionalChatGptConnection"),
  t("localRecovery"),
  t("ticketKeys"),
  t("relayHttps"),
];

function ready(value) {
  return value == null ? "?" : t(value ? "hostReady" : "hostNotReady");
}

function printPair(io, label, value) {
  const line = terminalText(label) + " " + terminalText(value);
  if (terminalWidth(line) > (io.columns ?? 80)) {
    io.print(terminalText(label));
    io.print("  " + terminalText(value));
  } else io.print(line);
}

function showReadiness(io, status) {
  if (!status) throw new Error("Unavailable");
  io.print(`Owner ${ready(status.ownerReady)}`);
  for (const { service, state } of status.services ?? []) {
    printPair(io, service, state);
  }
  if (!status.services) io.print("services ?");
  for (const credential of status.credentials ?? []) {
    printPair(io, credential.id, ready(credential.ready));
  }
  if (!status.credentials) io.print("credentials ?");
}

// Keep the exact value distinguishable from literal backslashes and controls.
function reviewValue(value) {
  return JSON.stringify(value).replace(
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
    (character) => "\\u{" + character.codePointAt(0).toString(16) + "}",
  );
}

async function approved(io, label, targets = []) {
  io.print(t(label));
  for (const [, value] of targets) {
    if (terminalText(value) !== value) throw new Error("Unsafe target");
  }
  writeReviewFields(
    { columns: io.columns, write: (line) => io.print(line) },
    targets,
  );
  return (await io.ask(t("typeApplyToApplyAnythingElse") + " ")) === "APPLY";
}

const agentChoices = [
  "agentRegister",
  "agentRotate",
  "agentStatus",
  "agentStop",
  "agentRetire",
];

export async function offerAgent(io, operations) {
  try {
    if (process.geteuid?.() !== 0) throw new Error("Root required");
    io.print(t("optionalChatGptConnection"));
    const choice = await choose(
      io,
      [t("skipChatGptConnection"), t("agentRegister"), t("relayHttps")],
      ">",
    );
    if (choice === 2) await openRelay(io);
    if (choice === 1) await agentAction(io, operations, "agentRegister");
  } catch (error) {
    if (error === menuBack) return;
    if (error.name === "AbortError") throw error;
    io.print(t("hostFailure"));
  }
}

async function openRelay(io) {
  const { relayMenu } = await import("./relay-https-command.mjs");
  await relayMenu(io, choose);
}

async function agentAction(io, operations, action) {
  if (!action) return;
  if (action === "agentStatus") {
    const state = await operations.agent("status");
    for (const name of ["LoadState", "ActiveState", "UnitFileState"])
      printPair(io, name, state[name] ?? "?");
    return;
  }
  const connect = action === "agentRegister" || action === "agentRotate";
  let origin;
  if (connect) {
    origin = (await io.askSecret(t("gatewayOrigin") + " ")).trim();
    if (!origin) return;
    httpsOrigin(origin);
  }
  if (
    !(await approved(io, action, connect ? [[t("gatewayOrigin"), origin]] : []))
  )
    return;
  await operations.agent(
    {
      agentRegister: "register",
      agentRotate: "rotate",
      agentStop: "stop",
      agentRetire: "retire",
    }[action],
    origin,
  );
  io.print(t(connect ? "agentRegistered" : "hostDone"));
}

const localLabel = (action) =>
  action === "retire" ? "retireLegacyKey" : action;
const localChoices = [
  "bootstrap",
  "provisionOwner",
  "listUsers",
  "enableUser",
  "issueKey",
  "revokeAll",
  "diagnose",
  "repair",
  "retire",
  "revokeTicket",
];
const targets = () => ({
  enableUser: [t("userId")],
  issueKey: [t("serviceId")],
  repair: ["Web / MCP " + t("keyId")],
  retire: [t("keyId"), t("replacementKey")],
  revokeTicket: ["kid", t("ticketExpiry"), t("ticketReason")],
});

async function ownerInput(io, action) {
  const methods = ["password", "oidc", "cloudflare-access"];
  const authMode = methods[await choose(io, methods, t("prepareMethod"))];
  if (!authMode && io.picker) throw menuBack;
  if (!authMode) return;
  const input = { authMode };
  if (action === "bootstrap") {
    input.displayName = (
      await io.ask(t("initialOwnerDisplayName") + " ")
    ).trim();
    if (!input.displayName) return;
    const email = (
      await io.ask(t("ownerEmailOptionalNeverUsedTo") + " ")
    ).trim();
    if (email) input.email = email;
  } else {
    input.ownerId = (await io.ask(t("prepareOwnerId") + " ")).trim();
    if (!input.ownerId) return;
    io.print(t("ownerSessionImpact"));
  }
  if (authMode === "password") {
    input.loginName = (await io.ask(t("ownerLoginName") + " ")).trim();
    if (!input.loginName) return;
    input.password = await passwordInput(io);
    if (!input.password) return;
  } else {
    input.issuer = await io.askSecret(t("issuerUrl") + " (HTTPS) ");
    if (!input.issuer) return;
    const issuer = URL.parse(input.issuer);
    if (
      issuer?.protocol !== "https:" ||
      issuer.username ||
      issuer.password ||
      issuer.search ||
      issuer.hash
    )
      throw new Error("Unsafe issuer");
    input.subject = await io.askSecret(t("exactProviderSubjectNotEmail") + " ");
    if (!input.subject) return;
  }
  return input;
}

async function localAction(io, operations) {
  const action =
    localChoices[
      await choose(
        io,
        localChoices.map((key) => t(localLabel(key))),
        t("selectSetting"),
      )
    ];
  if (!action) return;
  let input;
  if (action === "bootstrap" || action === "provisionOwner") {
    input = await ownerInput(io, action);
    if (!input) return;
    const words = terminalMessages(terminalSetupLocale());
    const details = [
      input.ownerId
        ? [t("userId"), input.ownerId]
        : [t("displayName"), input.displayName],
      ...(input.email ? [[words.email, reviewValue(input.email)]] : []),
      [t("signInMethod"), input.authMode],
      ...(input.loginName
        ? [[t("ownerLoginName"), input.loginName]]
        : [
            [words.signInSource, input.issuer],
            [words.signInSourceId, reviewValue(input.subject)],
          ]),
    ];
    if (!(await approved(io, action, details))) return;
  } else if (action !== "listUsers" && action !== "diagnose") {
    const values = [];
    const prompts = targets()[action] ?? [];
    for (const label of prompts) {
      const value = (await io.ask(label + " ")).trim();
      if (!value) return;
      values.push(value);
    }
    if (
      !(await approved(
        io,
        localLabel(action),
        values.map((value, i) => [
          prompts[i],
          action === "revokeTicket" && i === 2 ? reviewValue(value) : value,
        ]),
      ))
    )
      return;
    input = values;
  }
  const result = await operations.local(action, input);
  if (action === "issueKey") {
    if (
      typeof result !== "string" ||
      !/^lra_[a-f0-9]{32}_[A-Za-z0-9_-]{43}$/.test(result)
    )
      throw new Error("Invalid credential");
    io.print(result);
    return;
  }
  if (action === "listUsers") {
    for (const { id, display_name, email, role, status } of result)
      io.print(textView({ id, display_name, email, role, status }).trimEnd());
  } else if (action === "diagnose") {
    for (const {
      channel,
      userId,
      accountId,
      keyId,
      userStatus,
      accountStatus,
      validMapping,
      revokedAt,
      activeOtherKeys,
    } of result.issues)
      io.print(
        textView({
          channel,
          userId,
          accountId,
          keyId,
          userStatus,
          accountStatus,
          validMapping,
          revokedAt,
          activeOtherKeys,
        }).trimEnd(),
      );
    for (const {
      keyId,
      userId,
      accountId,
      kind,
      revokedAt,
      expiresAt,
    } of result.legacyKeys)
      io.print(
        textView({
          legacyKeyId: keyId,
          userId,
          accountId,
          kind,
          revokedAt,
          expiresAt,
        }).trimEnd(),
      );
  } else if (action === "revokeAll" && Number.isSafeInteger(result))
    io.print(String(result));
  else if (action === "bootstrap" && /^user_[a-f0-9]{32}$/.test(result))
    io.print(result);
  else if (action === "repair" || action === "retire")
    io.print(textView({ [action]: result }).trimEnd());
  io.print(t("hostDone"));
}

export async function runHostChoice(io, operations, index) {
  for (;;) {
    try {
      return await hostChoice(io, operations, index);
    } catch (error) {
      if (error !== menuBack) throw error;
    }
  }
}
async function hostChoice(io, operations, index) {
  try {
    if (process.geteuid?.() !== 0) throw new Error("Root required");
    switch (index) {
      case 0:
        return showReadiness(io, await operations.diagnostics());
      case 1: {
        const { pending, points, bytes } = await operations.recovery();
        io.print(
          t("updateRecovery") +
            " " +
            t(pending ? "recoveryPending" : "recoveryClear"),
        );
        io.print(`${bytes} B`);
        for (const point of points)
          printPair(
            io,
            point.id,
            `${new Date(point.createdAt).toISOString()} ${point.archive.bytes} B`,
          );
        break;
      }
      case 2:
        await agentAction(
          io,
          operations,
          agentChoices[
            await choose(
              io,
              agentChoices.map((key) => t(key)),
              t("selectSetting"),
            )
          ],
        );
        break;
      case 5:
        await openRelay(io);
        break;
      case 4: {
        const { ticketMenu } = await import("./ticket-key-command.mjs");
        await ticketMenu(io, choose);
        break;
      }
      case 3:
        await localAction(io, operations);
        break;
    }
  } catch (error) {
    if (error === menuBack) throw error;
    if (error.name === "AbortError") throw error;
    if (
      error.code === "LOCAL_SCHEMA_MISMATCH" ||
      error.code === "LOCAL_UPDATE_PENDING"
    ) {
      io.print(
        t(
          error.code === "LOCAL_SCHEMA_MISMATCH"
            ? "localSchemaMismatch"
            : "recoveryPending",
        ),
      );
      io.print("sudo n624-latex server recovery status");
    } else
      io.print(
        t(
          error.code === "INVALID_EXPIRY"
            ? "ticketExpiryInvalid"
            : "hostFailure",
        ),
      );
  }
}
