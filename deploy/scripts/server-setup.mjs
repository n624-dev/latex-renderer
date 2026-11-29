#!/usr/bin/env node
import { isMainModule } from "./is-main-module.mjs";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { dirname } from "node:path";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { validateServerSetupReview } from "../../packages/server-setup-core/src/index.mjs";
import { runServerSetupCui } from "./server-setup-cui.mjs";
import { startServerSetupWeb } from "./server-setup-web.mjs";
import { createInitialServerSetupHost } from "./server-setup-initial-host.mjs";
import { prepareServerApplication } from "./server-setup-prepare.mjs";
import { importServerSetupReview } from "../../packages/server-setup-core/src/index.mjs";

import {
  createExistingSetupWizardHost,
  readSetupHost,
} from "./server-setup-operations.mjs";
import { controlledServerSetupRelease } from "./server-setup-initial-host.mjs";
import { createAuthenticationChangeHost } from "./configure-authentication.mjs";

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

export async function createPreparedServerSetupHost() {
  if (process.geteuid?.() !== 0)
    throw new Error("Server setup must run as root");
  await requireRootParents("/etc/latex-renderer");
  await serverSetupChildEnvironment(process.env.NODE_EXTRA_CA_CERTS);
  const release = await controlledServerSetupRelease();
  async function current() {
    const { store } = createAuthenticationChangeHost();
    const journal = await store.journal();
    return journal
      ? importServerSetupReview(journal.before)
      : (await readSetupHost()).current;
  }
  validateServerSetupReview(await current());
  return createExistingSetupWizardHost(release, current);
}

async function main() {
  const [mode, scope, ...rest] = process.argv.slice(2);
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
  if (scope === "--initial") await prepareServerApplication();
  const host =
    scope === "--existing"
      ? await createPreparedServerSetupHost()
      : await createInitialServerSetupHost(
          scope === "--initial" ? "initial" : "ingress",
          { readOnly: scope === "--ingress" },
        );
  if (mode === "--cui") {
    if (!process.stdin.isTTY || !process.stdout.isTTY)
      throw new Error("CUI requires a trusted interactive terminal");
    let muted = false;
    const output = new Writable({
      write(chunk, _encoding, callback) {
        if (!muted) process.stdout.write(chunk);
        callback();
      },
    });
    const terminal = createInterface({
      input: process.stdin,
      output,
      terminal: true,
      historySize: 0,
    });
    try {
      await runServerSetupCui(host, {
        ask: (prompt) => terminal.question(prompt),
        askSecret: async (prompt) => {
          process.stdout.write(prompt);
          muted = true;
          try {
            return await terminal.question("");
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
      });
    } finally {
      terminal.close();
    }
  } else {
    if (webOptions.listenAddress)
      process.stdout.write(
        "WARNING: temporary plaintext HTTP on a trusted LAN exposes bootstrap credentials to that network. Prefer SSH forwarding. Never use an untrusted/public network.\n",
      );
    const web = await startServerSetupWeb(host, webOptions);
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
