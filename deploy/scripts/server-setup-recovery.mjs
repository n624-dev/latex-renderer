#!/usr/bin/env node
import { fileURLToPath, URL } from "node:url";
import { recoverHostApplication } from "./host-mutation-boot.mjs";
import { prepareServerSetupMutationLock } from "./server-setup-prepare.mjs";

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
  await recoverHostApplication(
    fileURLToPath(new URL("../..", import.meta.url)),
    finishIngress,
  );
}
main().catch(() => {
  process.stderr.write(
    "Setup boot recovery failed; consumers must remain stopped. Inspect private recovery state.\n",
  );
  process.exitCode = 1;
});
