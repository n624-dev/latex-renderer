import {
  installationReturnContext,
  publicAddressReturnStore,
} from "../../deploy/scripts/public-address-return-store.mjs";
import { ServerInstallStore } from "../../deploy/scripts/server-install-store.mjs";
import type { InstallationJournal } from "../../deploy/scripts/server-install-transaction.mjs";
import { online } from "./online-ingress.js";

const before =
  online().env.replaceAll("localhost", "old.example.test") +
  "PRIVATE_KEY=canary\nPASSWORD=canary\n";
export const publish = {
  machineId: "a".repeat(32),
  generation: "b".repeat(48),
  before,
  after: before.replaceAll("old.", "new."),
};

export function installation(context = publish) {
  const snapshot = (environment: string) => ({
    environment,
    ingressManagement: "managed",
    privateKey: "private-key-canary",
    nginx: "nginx",
    oidcSecret: null,
  });
  return {
    format: 1,
    id: context.generation,
    kind: "ingress",
    phase: "pending",
    units: ["latex-renderer-ingress.service"],
    before: snapshot(context.before),
    after: snapshot(context.after),
  } satisfies InstallationJournal;
}

// Generate the same canonical transition as a first publication. Only the
// absence of an earlier return record is synthetic.
export async function pendingReturn(journal = installation()) {
  const context = installationReturnContext(publish.machineId, journal);
  const setup = new ServerInstallStore("/fixture/installation-transaction", {});
  setup.privateRoot = () => Promise.resolve();
  setup.read = () => Promise.resolve(null);
  const publicAddressReturn = await publicAddressReturnStore(
    setup,
  ).preparePublication(context, null);
  return { ...journal, publicAddressReturn };
}
