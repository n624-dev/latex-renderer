import { closeSync, constants, fstatSync, openSync, writeSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { isatty, ReadStream } from "node:tty";
import { oidcReviewWindow } from "./oidc-confirmation.mjs";
import { createOidcRecoveryServer } from "./oidc-recovery-server.mjs";
import {
  returnSetupAuthentication,
  returnSetupRetainedOidc,
} from "./server-setup-operations.mjs";

const failure = () => new Error("Authentication return failed");
const interrupts = ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"];

// Linux's controlling terminal (5:0). Never fall back to the command's
// output streams, a supplied path, or a pipe for either direction.
function tty(mode) {
  const fd = openSync(
    "/dev/tty",
    mode | constants.O_NOFOLLOW | constants.O_NOCTTY | constants.O_NONBLOCK,
  );
  try {
    const info = fstatSync(fd);
    if (
      fd < 3 ||
      !info.isCharacterDevice() ||
      info.rdev !== 0x500 ||
      !isatty(fd)
    )
      throw failure();
    return fd;
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

export function openTerminal() {
  if (
    process.platform !== "linux" ||
    !process.stdin.isTTY ||
    process.stdin.isRaw
  )
    throw failure();
  const output = tty(constants.O_WRONLY);
  let fd;
  try {
    fd = tty(constants.O_RDONLY);
    const input = new ReadStream(fd);
    return {
      input,
      write(line) {
        if (writeSync(output, line) !== Buffer.byteLength(line))
          throw failure();
      },
      close() {
        try {
          input.destroy();
        } finally {
          closeSync(output);
        }
      },
    };
  } catch (error) {
    if (fd !== undefined) closeSync(fd);
    closeSync(output);
    throw error;
  }
}

const local = {
  euid: () => process.geteuid?.(),
  signals: process,
  openTerminal,
  createOidcRecoveryServer,
  returnSetupAuthentication,
  returnSetupRetainedOidc,
};

// Internal only. Message hooks receive fixed choices and safe summary fields,
// never the review handle, owner, pairing proof or any browser material.
export async function runAuthenticationReturnTerminal(messages, host = local) {
  try {
    if (host.euid() !== 0) throw failure();
    const terminal = host.openTerminal();
    try {
      return await run(terminal, messages, host);
    } finally {
      terminal.close();
    }
  } catch {
    // Even a terminal write error can include the bytes it tried to write.
    throw failure();
  }
}

async function run({ input, write }, messages, host) {
  if (!input.isTTY || input.isRaw) throw failure();
  const { checkTime, remainingMs } = oidcReviewWindow();
  const controller = new globalThis.AbortController();
  const { signal } = controller;
  const cancel = () => controller.abort();
  const timer = globalThis.setTimeout(cancel, remainingMs());
  let reader,
    interaction,
    phase = "choice",
    budget = 0;

  function boundInput(chunk) {
    budget -= Buffer.byteLength(chunk);
    if (budget < 0 || chunk.includes("\x1b")) cancel();
  }
  function check(expected) {
    signal.throwIfAborted();
    checkTime();
    if (phase !== expected || reader.line || !input.isRaw || host.euid() !== 0)
      throw failure();
  }
  function show(message) {
    if (
      typeof message !== "string" ||
      !message.trim() ||
      message.length > 1024 ||
      /\p{Cc}/u.test(message)
    )
      throw failure();
    write(message + "\n");
  }
  async function ask(message) {
    show(message);
    budget = 128;
    try {
      const answer = await reader.question("", { signal });
      signal.throwIfAborted();
      checkTime();
      return answer;
    } finally {
      budget = 0;
    }
  }

  async function oidc() {
    check("review");
    phase = "owner";
    const ownerId = await ask(messages.owner());
    check("owner");
    if (!/^user_[a-f0-9]{32}$/u.test(ownerId)) {
      cancel();
      throw failure();
    }
    phase = "ready";
    return { ownerId, interact };
  }

  async function interact(url, backendSignal, review) {
    check("ready");
    phase = "waiting";
    const active = globalThis.AbortSignal.any([signal, backendSignal]);
    active.throwIfAborted();
    const server = host.createOidcRecoveryServer((value) => {
      check("waiting");
      active.throwIfAborted();
      if (typeof value !== "string" || !/^[\w-]{43}$/u.test(value))
        throw failure();
      phase = "paired";
      show(messages.pairing());
      active.throwIfAborted();
      write(value + "\n");
    });
    interaction = server(url, active, review);
    const reply = await interaction;
    active.throwIfAborted();
    check("paired");
    phase = "delivered";
    return reply;
  }

  try {
    for (const event of interrupts) host.signals.on(event, cancel);
    input.on("error", cancel);
    input.on("close", cancel);
    input.on("data", boundInput);
    reader = createInterface({
      input,
      output: new Writable({
        write(_data, _encoding, done) {
          done();
        },
      }),
      terminal: true,
      historySize: 0,
    });
    // A second line pasted with an answer cannot approve a later prompt.
    for (const event of ["line", "close", "error", "SIGINT", "SIGTSTP"])
      reader.on(event, cancel);
    check("choice");
    const choice = await ask(messages.choice("POLICY", "RETAINED"));
    if (choice !== "POLICY" && choice !== "RETAINED") return false;
    check("choice");
    const policy = choice === "POLICY";
    const kind = policy ? "policy" : "retained-secret";
    const operation = policy
      ? host.returnSetupAuthentication
      : host.returnSetupRetainedOidc;
    phase = "review";
    const applied = await operation(async (review) => {
      const { authMode } = review;
      const provider = authMode === "oidc" || authMode === "native";
      if (
        !Object.isFrozen(review) ||
        review.kind !== kind ||
        (!provider &&
          (!policy || !["password", "cloudflare-access"].includes(authMode)))
      )
        throw failure();
      check(provider ? "delivered" : "review");
      phase = "approval";
      const word = "RETURN " + choice;
      const answer = await ask(messages.approve(kind, authMode, word));
      check("approval");
      if (answer !== word) return null;
      phase = "approved";
      return review;
    }, oidc);
    if (applied === false) return false;
    if (applied !== true || phase !== "approved") throw failure();
    return true;
  } catch {
    if (signal.aborted && phase !== "approved") return false;
    throw failure();
  } finally {
    globalThis.clearTimeout(timer);
    cancel();
    try {
      reader?.close();
    } finally {
      input.off("data", boundInput);
      input.off("error", cancel);
      input.off("close", cancel);
      for (const event of interrupts) host.signals.off(event, cancel);
      // The backend's prompt deadline can win before the socket has closed.
      await interaction?.catch(() => {});
    }
  }
}
