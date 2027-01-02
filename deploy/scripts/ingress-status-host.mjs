import { execFileSync } from "node:child_process";
import { importServerSetupReview } from "../../packages/server-setup-core/src/runtime-review.mjs";
import { ingressGeneration } from "../../packages/server-setup-core/src/ingress-generation.mjs";
import { ingressGroup } from "./ingress-installation.mjs";
import { ingressRuntimeCommands } from "./ingress-runtime-commands.mjs";
import { installationStore } from "./server-install-files.mjs";
import { produceIngressStatus } from "./ingress-status.mjs";

const check = ingressRuntimeCommands("recover-online", { automatic: false });
export function statusArguments(file, args) {
  if (file !== "/usr/bin/getent" && file !== "/usr/bin/busctl")
    throw new Error("Unsupported query");
  return check(file, args);
}
function query(file, args) {
  return execFileSync(file, statusArguments(file, args), {
    env: { PATH: "/usr/bin:/bin", LANG: "C" },
    encoding: "utf8",
    timeout: 100,
    killSignal: "SIGKILL",
    maxBuffer: 65536,
    stdio: ["ignore", "pipe", "ignore"],
  });
}

// This private sample comes from the enclosing helper, never the socket.
export async function observeInstallation(sample, run = query) {
  const { nonce, checkedAt, reason, recovery, shippedUnit } = sample;
  if (
    !shippedUnit ||
    typeof shippedUnit !== "string" ||
    !Number.isSafeInteger(checkedAt) ||
    typeof recovery !== "string"
  )
    return null;
  const store = installationStore(ingressGroup(run));
  const read = store.read.bind(store);
  async function generation() {
    const env = await read(store.slot("environment"));
    return ingressGeneration(importServerSetupReview(env).deployment.ingress);
  }
  return produceIngressStatus(
    {
      checkedAt,
      shippedUnit,
      recovery,
      run,
      read,
      generation,
      manualOverride: false,
      qualification: async () => ({
        nonce,
        checkedAt,
        reason,
        generation: await generation(),
      }),
    },
    nonce,
  );
}
