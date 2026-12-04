#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { lstat } from "node:fs/promises";
import { URL } from "node:url";
import { createInitialServerSetupHost } from "./server-setup-initial-host.mjs";
import { prepareServerSetupMutationLock } from "./server-setup-prepare.mjs";
import { managedIngressPending } from "./managed-ingress-update.mjs";
import { recoverHostManagedIngress } from "./migrate-managed-ingress.mjs";
import { acquireMutationLock } from "./mutation-lock.mjs";
import { queueSetupRecoveryActivation } from "./setup-recovery-activation.mjs";

// Recovery shares the SAME RemainAfterExit dependency as historical auth
// recovery. It must finish before consumers and never starts them recursively
// from inside their systemd Requires/After chain.
async function main() {
  const finishIngress = process.argv[2] === "--finish-ingress-activation";
  if (
    process.geteuid?.() !== 0 ||
    process.argv.length !== (finishIngress ? 3 : 2)
  )
    throw new Error("Privileged boot recovery only");
  await prepareServerSetupMutationLock();
  const journal = await lstat(
    "/etc/latex-renderer/installation-transaction/journal.json",
  ).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (journal) {
    const host = await createInitialServerSetupHost("auto");
    const result = await host.recover(!finishIngress, finishIngress);
    // An unprovisioned database cannot start consumers until setup resumes.
    if (result.awaitingCredentials)
      throw new Error("Initial credentials required");
    return;
  }
  if (await managedIngressPending()) {
    try {
      const lock = await acquireMutationLock();
      try {
        if (
          (await recoverHostManagedIngress({ beforeStart: !finishIngress })) &&
          !finishIngress
        )
          queueSetupRecoveryActivation("ingress");
      } finally {
        await lock.release();
      }
    } catch (error) {
      console.error(`Managed Nginx update recovery failed: ${error.message}`);
      if (finishIngress) throw error;
    }
  }
  if (!finishIngress)
    execFileSync(
      process.execPath,
      [
        new URL("./configure-authentication.mjs", import.meta.url).pathname,
        "--recover-before-start",
      ],
      {
        timeout: 55_000,
        stdio: "ignore",
        env: { PATH: "/usr/local/bin:/usr/bin:/bin", LANG: "C.UTF-8" },
      },
    );
}
main().catch(() => {
  process.stderr.write(
    "Setup boot recovery failed; consumers must remain stopped. Inspect private recovery state.\n",
  );
  process.exitCode = 1;
});
