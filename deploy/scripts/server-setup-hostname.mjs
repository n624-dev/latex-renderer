import { isDeepStrictEqual } from "node:util";
import { generateManagedIngressFiles } from "../../packages/server-setup-core/src/ingress-management.mjs";
import { importServerSetupReview } from "../../packages/server-setup-core/src/runtime-review.mjs";
import {
  createAuthenticationChangeHost,
  authenticationChangeStatus,
} from "./configure-authentication.mjs";
import {
  installationJournal,
  installationStore,
  readSetupMachineId,
} from "./server-install-files.mjs";
import {
  installationReturnContext,
  publicAddressReturnStore,
} from "./public-address-return-store.mjs";
import { planPublicAddressReturn } from "./public-address-return.mjs";

const pending = () => installationJournal.journal({ forSetup: true });

export async function requireWebRecovery() {
  if ((await pending())?.publicAddressReturn)
    throw new Error("Hostname recovery requires the local terminal");
}

// A read-only observation. Never enter terminal admission (including rehearsal),
// acquire the mutation lock or pass a record, origin or journal to the browser.
export async function setupHostname(review, recovery) {
  const { ingress, authentication } = review.deployment;
  const supported =
    ingress?.mode === "standalone" && ingress.tlsProvider === "custom";
  if (!supported && recovery !== "ingress") return { status: "unsupported" };
  let unproven = false;
  let evidence = "signInMethod";
  try {
    const { hostnameMethodsProven, hostnameOrigin } =
      await import("./public-address-return-host.mjs");
    unproven = !hostnameMethodsProven(authentication.authentication);
    evidence = "localRecovery";
    const journal = await pending();
    const authPending = await authenticationChangeStatus();
    if (recovery !== (journal?.kind ?? false) || authPending)
      return { status: "unavailable", unproven, evidence };
    if (journal && !journal.publicAddressReturn) return { status: "other" };
    if (!supported) return { status: "unavailable", unproven, evidence };
    evidence = "hostSource";
    const { gid } = createAuthenticationChangeHost();
    const store = installationStore(gid);
    const read = (name) => store.read(store.slot(name));
    const environment = await read("environment");
    if (!isDeepStrictEqual(importServerSetupReview(environment), review))
      throw new Error();
    if (journal) {
      // During replacement either snapshot can be installed. Commit and
      // restored activation each require one specific environment.
      const before = environment === journal.before.environment;
      const after = environment === journal.after.environment;
      if (
        (!before && !after) ||
        (journal.phase === "committed" && !after) ||
        (journal.phase === "restoring-activation" && !before)
      )
        throw new Error();
    }
    evidence = "hostnameMachine";
    const machine = await readSetupMachineId();
    evidence = "hostnameRecord";
    const records = publicAddressReturnStore(store);
    async function observe() {
      evidence = "hostnameRecord";
      if (journal) {
        await records.assertState(
          installationReturnContext(machine, journal),
          journal.publicAddressReturn,
          journal.phase === "committed" ? "committed" : "prior",
        );
        return null;
      }
      return records.read(machine, environment);
    }
    const contents = await observe();
    if (!journal) {
      evidence = "publicUrl";
      hostnameOrigin(ingress.publicOrigin);
      evidence = "hostnameRecord";
      if (contents !== null)
        hostnameOrigin(
          planPublicAddressReturn(contents, machine, environment).patch
            .publicOrigin,
        );
      if (!unproven) {
        evidence = "nginx";
        const expected = generateManagedIngressFiles(ingress);
        if (
          (await read("nginx")) !== expected.nginx ||
          (await read("ingressManagement")) !== expected.ingressManagement
        )
          throw new Error();
      }
    }
    // Concurrent local setup can invalidate a sample between any two reads.
    if ((await observe()) !== contents) throw new Error();
    evidence = "hostSource";
    if ((await read("environment")) !== environment) throw new Error();
    evidence = "hostnameMachine";
    if ((await readSetupMachineId()) !== machine) throw new Error();
    evidence = "localRecovery";
    if (
      (await authenticationChangeStatus()) ||
      !isDeepStrictEqual(await pending(), journal)
    )
      throw new Error();
    if (journal) return { status: "recover" };
    return {
      status: unproven ? "unproven" : "review",
      record: contents !== null,
    };
  } catch {
    return { status: "unavailable", unproven, evidence };
  }
}
