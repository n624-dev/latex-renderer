#!/usr/bin/env node
import { lstat } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { isMainModule } from "./is-main-module.mjs";
import { createInitialServerSetupHost } from "./server-setup-initial-host.mjs";
import { prepareServerSetupMutationLock } from "./server-setup-prepare.mjs";
import { managedIngressPending } from "./managed-ingress-update.mjs";
import { recoverHostManagedIngress } from "./migrate-managed-ingress.mjs";
import { acquireMutationLock } from "./mutation-lock.mjs";
import { queueSetupRecoveryActivation } from "./setup-recovery-activation.mjs";
import {
  authenticationChangeStatus,
  createAuthenticationChangeHost,
} from "./configure-authentication.mjs";
import { recoverAuthenticationChange } from "./authentication-change.mjs";

async function retryBusyMutation(operation) {
  const deadline = globalThis.performance.now() + 10_000;
  for (;;) {
    try {
      return await operation();
    } catch (error) {
      if (
        error.code !== "MUTATION_LOCK_BUSY" ||
        globalThis.performance.now() >= deadline
      )
        throw error;
      await delay(250);
    }
  }
}

// Restore durable state before consumers start, then verify activation from a
// separate service ordered after this guard.
export async function recoverSetupAtBoot(finishActivation = false) {
  await prepareServerSetupMutationLock();
  const journal = await lstat(
    "/etc/latex-renderer/installation-transaction/journal.json",
  ).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  const beforeStart = !finishActivation;
  if (journal) {
    const result = await retryBusyMutation(async () => {
      const host = await createInitialServerSetupHost("auto");
      return host.recover(beforeStart, finishActivation);
    });
    // An unprovisioned database cannot start consumers until setup resumes.
    if (result.awaitingCredentials)
      throw new Error("Initial credentials required");
    return;
  }
  // A deployment can already own the lock while starting consumers.
  if (
    !(await managedIngressPending()) &&
    !(await authenticationChangeStatus())
  )
    return;
  const lock = await retryBusyMutation(acquireMutationLock);
  try {
    // Confirm the predecessor bytes before treating an ingress failure as an
    // activation failure. The two activation steps can then finish independently.
    const ingressRestored = await recoverHostManagedIngress({
      beforeStart: true,
    });
    const failures = [];
    if (finishActivation && ingressRestored) {
      await recoverHostManagedIngress({ beforeStart: false }).catch((error) => {
        failures.push(error);
      });
    }
    let needsActivation = ingressRestored;
    try {
      const authentication = await authenticationChangeStatus();
      if (authentication) {
        const { store, host } = createAuthenticationChangeHost(
          authentication.format === 2,
        );
        host.queueRecoveryActivation = () => {
          needsActivation = true;
        };
        await recoverAuthenticationChange(
          store,
          host,
          beforeStart,
          finishActivation,
        );
      }
    } catch (error) {
      failures.push(error);
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1)
      throw new AggregateError(failures, "Setup recovery activation failed");
    if (beforeStart && needsActivation) queueSetupRecoveryActivation();
  } finally {
    await lock.release();
  }
}

async function main() {
  const [action, ...extra] = process.argv.slice(2);
  if (
    process.geteuid?.() !== 0 ||
    extra.length ||
    ![undefined, "--finish-activation", "--finish-ingress-activation"].includes(
      action,
    )
  )
    throw new Error("Privileged boot recovery only");
  await recoverSetupAtBoot(action !== undefined);
}

if (isMainModule(import.meta.url))
  main().catch(() => {
    process.stderr.write(
      "Setup boot recovery failed. Inspect private recovery state.\n",
    );
    process.exitCode = 1;
  });
