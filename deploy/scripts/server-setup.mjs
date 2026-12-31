#!/usr/bin/env node
import { isMainModule } from "./is-main-module.mjs";
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  readMenuAnswer,
  terminalIO,
} from "../../packages/server-setup-core/src/terminal-picker.mjs";
import { Writable } from "node:stream";
import { promisify } from "node:util";
import {
  importServerSetupReview,
  setupAuditWarning,
} from "../../packages/server-setup-core/src/index.mjs";
import { runServerSetupCui, runSetupBackupCui } from "./server-setup-cui.mjs";
import {
  controlledServerSetupRelease,
  createInitialServerSetupHost,
} from "./server-setup-initial-host.mjs";
import { freshPreflight } from "./server-setup-preflight.mjs";
import { setupAgent, setupUpdateRecovery } from "./server-host-commands.mjs";
import { offerAgent } from "./server-host-cui.mjs";
import { prepareServerApplication } from "./server-setup-prepare.mjs";
import {
  createExistingSetupWizardHost,
  readSetupHost,
  setupBackupRetention,
  setupDiagnostics,
  setupLocalRecovery,
} from "./server-setup-operations.mjs";
import { createAuthenticationChangeHost } from "./configure-authentication.mjs";

export { setupAgent, setupUpdateRecovery };

const command = promisify(execFile);
const setupEntry = "deploy/scripts/server-setup.mjs";
const maxPreparedHostMessageBytes = 1024 * 1024;
const preparedHostActions = ["--inspect", "--setup-apply", "--recover"];
const preparedHostErrorCodes = new Set([
  "SETTINGS_CHANGED",
  "RECOVERY_REQUIRED",
  "OWNER_NOT_READY",
  "OWNER_ALREADY_PREPARED",
  "ACTIVE_OIDC_PROVIDER",
  "OIDC_SECRET_PATH_MIGRATION_REQUIRED",
  "OIDC_SECRET_REQUIRED",
  "OWNER_PREPARATION_COMMITTED",
  "OWNER_PREPARATION_INDETERMINATE",
]);

async function requireRootParents(path, uid = 0) {
  for (let parent = path; ; parent = dirname(parent)) {
    const info = await lstat(parent);
    if (
      !info.isDirectory() ||
      ![0, uid].includes(info.uid) ||
      info.mode & 0o022 ||
      (await realpath(parent)) !== parent
    )
      throw new Error("Setup requires root-controlled directories");
    if (parent === "/") return;
  }
}

export async function serverSetupChildEnvironment(extraCa, uid = 0) {
  const environment = { PATH: "/usr/local/bin:/usr/bin:/bin", LANG: "C.UTF-8" };
  if (extraCa !== undefined) {
    if (typeof extraCa !== "string" || !extraCa.startsWith("/"))
      throw new Error("Extra CA trust requires an absolute path");
    const ca = await realpath(extraCa);
    await requireRootParents(dirname(ca), uid);
    const info = await lstat(ca);
    if (
      !info.isFile() ||
      info.uid !== uid ||
      info.mode & 0o022 ||
      info.size < 1 ||
      info.size > 2 * 1024 ** 2
    )
      throw new Error(
        "Extra CA trust must be a bounded root-controlled regular file",
      );
    environment.NODE_EXTRA_CA_CERTS = ca;
  }
  return Object.freeze(environment);
}

export async function createPreparedServerSetupHost({
  deferReview = false,
} = {}) {
  if (process.geteuid?.() !== 0)
    throw new Error("Server setup must run as root");
  await requireRootParents("/etc/latex-renderer");
  const environment = await serverSetupChildEnvironment(
    process.env.NODE_EXTRA_CA_CERTS,
  );
  const release = await controlledServerSetupRelease();
  const entry = join(release, setupEntry);
  const info = await lstat(entry);
  if (!info.isFile() || info.uid !== 0 || info.mode & 0o022)
    throw new Error("The installed setup entrypoint must be root controlled");

  async function run(action, input) {
    let reply;
    try {
      const request = JSON.stringify(input);
      const operation = command(
        "/usr/bin/python3",
        [
          "-I",
          "-B",
          "-S",
          "/usr/local/libexec/privileged-runtime.py",
          "setup",
          "existing",
          release,
          action,
        ],
        {
          // Recovery uses the same Worker drain/readiness budget as apply.
          timeout: ["--setup-apply", "--recover"].includes(action)
            ? 25 * 60_000
            : 30_000,
          maxBuffer: maxPreparedHostMessageBytes,
          env: {
            ...environment,
            ...(process.env.NODE_USE_SYSTEM_CA === "1"
              ? { NODE_USE_SYSTEM_CA: "1" }
              : {}),
            // Only for the audit log.
            ...(process.env.SUDO_UID ? { SUDO_UID: process.env.SUDO_UID } : {}),
          },
        },
      );
      // The review and Owner credentials travel over the private pipe.
      operation.child.stdin?.on("error", () => {}).end(request);
      reply = JSON.parse((await operation).stdout);
    } catch {
      throw new Error(
        "Prepared host operation failed; inspect private recovery state",
      );
    }
    if (preparedHostErrorCodes.has(reply.code) || reply.audit === "failed")
      throw Object.assign(new Error("Prepared host operation failed"), {
        code: preparedHostErrorCodes.has(reply.code)
          ? reply.code
          : "OPERATION_FAILED",
        ...setupAuditWarning(reply),
      });
    return reply.result;
  }

  async function current() {
    const { store } = createAuthenticationChangeHost();
    const journal = await store.journal();
    return journal
      ? importServerSetupReview(journal.before)
      : (await readSetupHost()).current;
  }
  if (!deferReview) await current();
  const host = createExistingSetupWizardHost(release, current);
  return Object.freeze({
    ...host,
    preview: (candidate, preparation) =>
      run("--inspect", { candidate, preparation }),
    apply: (review) => run("--setup-apply", review),
    recover: () => run("--recover", "terminal"),
    recoverWeb: () => run("--recover", "web"),
  });
}

async function runPreparedHostOperation(action) {
  if (process.geteuid?.() !== 0 || !preparedHostActions.includes(action))
    throw new Error("Invalid prepared host operation");
  const release = await controlledServerSetupRelease();
  if (import.meta.filename !== join(release, setupEntry))
    throw new Error("Prepared host release changed");
  const host = createExistingSetupWizardHost(release);
  let result;
  try {
    // All prepared operations use the bounded private pipe. A missing
    // recovery source must never fall back to terminal privileges.
    if (action === "--recover" && process.stdin.isTTY)
      throw new Error("Prepared recovery requires the private pipe");
    const chunks = [];
    let length = 0;
    for await (const chunk of process.stdin) {
      length += chunk.length;
      if (length > maxPreparedHostMessageBytes)
        throw new Error("Setup request too large");
      chunks.push(chunk);
    }
    const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (action === "--recover") {
      if (input !== "web" && input !== "terminal")
        throw new Error("Invalid setup recovery source");
      result = await (input === "web" ? host.recoverWeb() : host.recover());
    } else {
      result =
        action === "--inspect"
          ? await host.preview(input.candidate, input.preparation)
          : await host.apply(input);
    }
  } catch (error) {
    const warning = setupAuditWarning(error);
    if (!preparedHostErrorCodes.has(error.code) && !warning.audit) throw error;
    process.stdout.write(
      JSON.stringify({
        code: preparedHostErrorCodes.has(error.code)
          ? error.code
          : "OPERATION_FAILED",
        ...warning,
      }),
    );
    return;
  }
  process.stdout.write(JSON.stringify({ result }));
}

async function main() {
  const [mode, scope, ...rest] = process.argv.slice(2);
  if (mode === "--existing-operation" && rest.length === 0)
    return runPreparedHostOperation(scope);
  if (
    !["--cui", "--web"].includes(mode) ||
    !["--existing", "--initial", "--ingress"].includes(scope)
  )
    throw new Error(
      "usage: server-setup.mjs --cui|--web --existing|--initial|--ingress [--lan ADDRESS --allow-network CIDR --acknowledge-plaintext-lan] (prepared host only)",
    );
  const webOptions = {};
  for (let i = 0; i < rest.length; i++) {
    if (mode !== "--web") throw new Error("LAN options require Web frontend");
    if (rest[i] === "--lan" && !webOptions.listenAddress)
      webOptions.listenAddress = rest[++i];
    else if (rest[i] === "--allow-network")
      (webOptions.allowedNetworks ??= []).push(rest[++i]);
    else if (
      rest[i] === "--acknowledge-plaintext-lan" &&
      !webOptions.acknowledgePlaintextLan
    )
      webOptions.acknowledgePlaintextLan = true;
    else throw new Error("Invalid setup listener options");
  }
  if (webOptions.acknowledgePlaintextLan && !webOptions.listenAddress)
    throw new Error("LAN acknowledgement requires explicit address");
  if (
    mode === "--cui" &&
    (process.geteuid?.() !== 0 || !process.stdin.isTTY || !process.stdout.isTTY)
  )
    throw new Error("CUI requires root and a trusted interactive terminal");
  if (scope === "--initial") await prepareServerApplication();
  const recoveringRestore =
    mode === "--cui" &&
    scope === "--existing" &&
    (await (await import("./restore-host.mjs")).restorePending());
  const host = recoveringRestore
    ? null
    : scope === "--existing"
      ? await createPreparedServerSetupHost({ deferReview: mode === "--cui" })
      : await createInitialServerSetupHost(
          scope === "--initial" ? "initial" : "ingress",
          { readOnly: scope === "--ingress" },
        );
  const ingressPolicy =
    scope === "--initial" || recoveringRestore || webOptions.listenAddress
      ? undefined
      : (await import("./n624-latex-server.mjs")).setupIngressPolicy;
  if (mode === "--cui") {
    const operations = {
      ingressPolicy,
      notifications: (await import("./setup-notifications.mjs"))
        .setupNotifications,
      agent: setupAgent,
      diagnostics: setupDiagnostics,
      recovery: setupUpdateRecovery,
      local: setupLocalRecovery,
    };
    let muted = false;
    const output = new Writable({
      write(chunk, _encoding, callback) {
        if (!muted) process.stdout.write(chunk);
        callback();
      },
    });
    Object.defineProperty(output, "columns", {
      get: () => process.stdout.columns,
    });
    const controller = new globalThis.AbortController();
    const abort = () => controller.abort();
    process.on("SIGINT", abort);
    const question = async (prompt) => {
      controller.signal.throwIfAborted();
      const answer = await readMenuAnswer(
        process.stdin,
        output,
        undefined,
        prompt,
      );
      if (answer == null) abort();
      controller.signal.throwIfAborted();
      return answer;
    };
    const picker = terminalIO();
    const ask = picker.ask;
    picker.ask = async (move) => {
      controller.signal.throwIfAborted();
      const answer = await ask(move);
      if (answer == null) abort();
      controller.signal.throwIfAborted();
      return answer;
    };
    try {
      const io = {
        picker,
        recoveringRestore,
        get columns() {
          return process.stdout.columns;
        },
        ask: question,
        askSecret: async (prompt) => {
          process.stdout.write(prompt);
          muted = true;
          try {
            return await question("");
          } finally {
            muted = false;
            process.stdout.write("\n");
          }
        },
        readFile: async (path, maximum) => {
          const handle = await open(
            path,
            constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
          );
          try {
            const info = await handle.stat();
            if (!info.isFile() || info.size < 1 || info.size > maximum)
              throw new Error("Invalid bounded PEM file");
            const bytes = Buffer.alloc(maximum + 1);
            const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
            if (bytesRead !== info.size)
              throw new Error("PEM file changed while reading");
            return bytes.subarray(0, bytesRead).toString("utf8");
          } finally {
            await handle.close();
          }
        },
        print: (message) => process.stdout.write(`${message}\n`),
      };
      if (recoveringRestore) {
        const { restoreMenu } = await import("./restore-command.mjs");
        return await restoreMenu(io);
      }
      const result = await runServerSetupCui(
        host,
        io,
        scope === "--existing" ? operations : undefined,
        async () => {
          const { finishSetup } = await import("./n624-latex-server.mjs");
          await finishSetup(await controlledServerSetupRelease());
        },
      );
      if (scope === "--initial" && result.applied) {
        await runSetupBackupCui(setupBackupRetention, io);
        if (!controller.signal.aborted) await offerAgent(io, operations);
      }
    } catch (error) {
      if (!controller.signal.aborted || error.name !== "AbortError")
        throw error;
    } finally {
      process.off("SIGINT", abort);
    }
  } else {
    const { startServerSetupWeb } = await import("./server-setup-web.mjs");
    if (webOptions.listenAddress)
      process.stdout.write(
        "WARNING: temporary plaintext HTTP on a trusted LAN exposes bootstrap credentials to that network. Prefer SSH forwarding. Never use an untrusted/public network.\n",
      );
    const dashboard = await import("./server-setup-dashboard.mjs");
    const prerequisites = {};
    if (scope === "--initial") {
      // Recheck after provisioning. A resumed installation may be short of space.
      await freshPreflight(prerequisites).catch(() => {
        prerequisites.incomplete = true;
      });
    }
    const web = await startServerSetupWeb(host, {
      ingressPolicy,
      dashboard,
      prerequisites,
      openHost: (section) =>
        section === "network"
          ? createInitialServerSetupHost("ingress", { readOnly: true })
          : createPreparedServerSetupHost(),
      ...webOptions,
      ...(scope === "--initial"
        ? { backupRetention: setupBackupRetention }
        : {}),
    });
    process.stdout.write(
      `Private one-use setup URL (expires in 5 minutes):\n${web.bootstrapUrl}\nUse a same-host browser or SSH port forwarding. Never publish this port or share this URL.\n`,
    );
    const stop = () => web.close();
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    await web.closed;
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
  }
}
if (isMainModule(import.meta.url)) {
  main().catch(() => {
    process.stderr.write(
      "Server setup failed. Use a prepared managed host and inspect private recovery state; no installation was certified.\n",
    );
    process.exitCode = 1;
  });
}
