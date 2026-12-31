import { randomBytes } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { isDeepStrictEqual } from "node:util";
import { formatTerminal } from "../../packages/server-setup-core/src/terminal-messages.mjs";
import { openTerminal } from "./authentication-return-terminal.mjs";
import { serverLanguage } from "./server-config-help.mjs";
import { runInstalledHostname } from "./server-setup-initial-host.mjs";
import { hostnameOrigin } from "./public-address-return-host.mjs";

const local = {
  openTerminal,
  runInstalledHostname,
  signals: process,
  euid: () => process.geteuid?.(),
};
const interrupts = ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"];
function requireLocal(ok) {
  if (!ok) throw failure();
}

function failure() {
  return new Error("Hostname operation failed");
}

// Only the controlling terminal sees the review. No approval IDs or
// browser credentials can be supplied by the command, stdin or environment.
export async function runHostnameTerminal(operation, host = local) {
  try {
    requireLocal(
      host.euid() === 0 && ["change", "return", "recover"].includes(operation),
    );
    const terminal = host.openTerminal();
    try {
      return await interact(operation, host, terminal);
    } finally {
      terminal.close();
    }
  } catch (error) {
    // Loader, terminal and transaction failures may contain private data.
    if (operation !== "recover" && error?.code === "HOSTNAME_METHODS_UNPROVEN")
      throw Object.assign(new Error("Hostname operation unavailable"), {
        code: "HOSTNAME_METHODS_UNPROVEN",
      });
    throw failure();
  }
}

async function interact(operation, host, { input, write }) {
  requireLocal(input.isTTY && !input.isRaw);
  const { t, setup } = serverLanguage();
  const controller = new globalThis.AbortController();
  const { signal } = controller;
  const cancel = () => controller.abort();
  let reader,
    budget = 0,
    phase = "start",
    plan,
    evidence,
    command;
  const bound = (chunk) => {
    budget -= Buffer.byteLength(chunk);
    if (budget < 0 || chunk.includes("\x1b")) cancel();
  };
  function check() {
    signal.throwIfAborted();
    requireLocal(
      host.euid() === 0 &&
        input.isTTY &&
        input.isRaw &&
        !input.destroyed &&
        !input.readableEnded &&
        !reader.line,
    );
  }
  function show(line) {
    check();
    requireLocal(
      typeof line === "string" &&
        line.trim() &&
        line.length <= 1536 &&
        !/\p{Cc}/u.test(line),
    );
    write(line + "\n");
  }
  async function ask(prompt, backend = globalThis.AbortSignal.timeout(300000)) {
    const active = globalThis.AbortSignal.any([signal, backend]);
    active.throwIfAborted();
    show(prompt);
    budget = 512;
    try {
      const answer = await reader.question("", { signal: active });
      active.throwIfAborted();
      check();
      return answer;
    } finally {
      budget = 0;
    }
  }
  async function authorize(action, origin, backend) {
    const word = action + " " + origin + " " + randomBytes(6).toString("hex");
    requireLocal(
      (await ask(formatTerminal(t.hostnameType, { word }), backend)) === word,
    );
  }
  function details({
    currentOrigin,
    destinationOrigin,
    accessScope,
    generation,
  }) {
    requireLocal(
      hostnameOrigin(currentOrigin).port ===
        hostnameOrigin(destinationOrigin).port &&
        currentOrigin !== destinationOrigin &&
        ["local", "lan", "internet"].includes(accessScope) &&
        /^[a-f0-9]{48}$/.test(generation),
    );
    show(
      formatTerminal(t.hostnamePlan, {
        current: currentOrigin,
        target: destinationOrigin,
      }),
    );
    show(setup.publicExposure + "  " + accessScope);
    show(formatTerminal(t.operation, { id: generation }));
  }
  async function approve(review) {
    requireLocal(
      phase === "start" &&
        Object.isFrozen(review) &&
        review.operation === command.operation &&
        review.credentialChanges.length === 0 &&
        (review.operation === "publish"
          ? review.destinationOrigin === command.publicOrigin
          : review.destinationOrigin === review.previousOrigin),
    );
    phase = "review";
    details(review);
    if (review.previousOrigin) {
      hostnameOrigin(review.previousOrigin);
      show(
        formatTerminal(t.hostnamePrevious, { origin: review.previousOrigin }),
      );
    }
    show(setup.applyStopsTheFixedServiceSet);
    await authorize(
      operation === "change" ? "CHANGE" : "RETURN",
      review.destinationOrigin,
    );
    plan = review;
    phase = "approved";
    return review.reviewSha256;
  }
  function ready(value) {
    check();
    const { origin, methods, committed, generation, accessScope, expiresAt } =
      value;
    hostnameOrigin(origin);
    requireLocal(
      committed
        ? phase === "recover" || phase === "commit"
        : phase === "approved" &&
            origin === plan.destinationOrigin &&
            generation === plan.generation &&
            accessScope === plan.accessScope,
    );
    requireLocal(
      Date.now() < expiresAt &&
        expiresAt <= Date.now() + 300000 &&
        ["password", "oidc", "password,oidc"].includes(methods.join(",")),
    );
    phase = committed ? "retry" : "owner";
    evidence = {
      origin,
      generation,
      accessScope,
      expiresAt,
      methods: [...methods],
    };
    show(
      formatTerminal(t.hostnameOwner, {
        origin,
        time: new Date(expiresAt).toISOString(),
      }),
    );
    for (const method of methods)
      show(
        (method === "password" ? setup.password : "OIDC") +
          "  " +
          origin +
          (method === "password" ? "/login/" : "/auth/oidc/start"),
      );
    show("GET " + origin + "/admin/api/v1/me");
  }
  async function confirm(review, backend) {
    requireLocal(
      phase === "owner" &&
        Object.isFrozen(review) &&
        review.currentOrigin === plan.currentOrigin &&
        review.destinationOrigin === evidence.origin &&
        review.generation === evidence.generation &&
        review.accessScope === evidence.accessScope &&
        review.expiresAt === evidence.expiresAt &&
        isDeepStrictEqual(review.methods, evidence.methods) &&
        review.adminRead === evidence.origin + "/admin/api/v1/me" &&
        /^[a-f0-9]{64}$/.test(review.confirmationSha256),
    );
    phase = "decision";
    details(review);
    show(
      setup.loginOwner +
        "  " +
        review.methods.join(", ") +
        "  GET " +
        review.adminRead +
        "  200",
    );
    await authorize("COMMIT", review.destinationOrigin, backend);
    requireLocal(Date.now() < evidence.expiresAt);
    phase = "confirmed";
    return review.confirmationSha256;
  }
  function checkCommit() {
    check();
    requireLocal(phase === "confirmed" && Date.now() < evidence.expiresAt);
    phase = "commit";
  }
  try {
    for (const event of interrupts) host.signals.on(event, cancel);
    input.on("error", cancel);
    input.on("close", cancel);
    input.on("data", bound);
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
    for (const event of ["line", "close", "error", "SIGINT", "SIGTSTP"])
      reader.on(event, cancel);
    check();
    if (operation === "change") {
      const publicOrigin = await ask(t.hostnameInput);
      hostnameOrigin(publicOrigin);
      command = { operation: "publish", publicOrigin };
    } else if (operation === "return") command = { operation: "consume" };
    else {
      requireLocal((await ask(setup.confirmRecovery)) === "RECOVER");
      phase = "recover";
      command = { operation: "recover" };
    }
    const result = await host.runInstalledHostname(
      Object.freeze(command),
      Object.freeze({ signal, check, approve, ready, confirm, checkCommit }),
    );
    const recovery = operation === "recover";
    requireLocal(
      recovery
        ? result.recovered === true &&
            (phase === "retry"
              ? result.committed === true
              : phase === "recover" && result.rolledBack === true)
        : result.installed === true && ["commit", "retry"].includes(phase),
    );
    show(recovery ? setup.recoveredAndVerified : setup.applied);
    if (result.audit === "failed") show(setup.auditWriteFailed);
    return {
      status: recovery
        ? result.committed
          ? "completed"
          : "restored"
        : operation === "change"
          ? "changed"
          : "returned",
      ...(result.audit === "failed" ? { audit: "failed" } : {}),
    };
  } finally {
    cancel();
    try {
      reader?.close();
    } finally {
      input.off("data", bound);
      input.off("error", cancel);
      input.off("close", cancel);
      for (const event of interrupts) host.signals.off(event, cancel);
    }
  }
}
