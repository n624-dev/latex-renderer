import fs from "node:fs";
import { request } from "node:http";
import { connect } from "node:net";
import { networkInterfaces } from "node:os";
import { connect as tlsConnect } from "node:tls";
import { authenticationChangeStatus } from "./configure-authentication.mjs";
import { checkIngressCandidate } from "./ingress-candidate-probe.mjs";
import { checkLanBridge } from "./ingress-lan-bridge.mjs";
import {
  composeIngressReload,
  ingressCommandRunner,
} from "./ingress-reload-entry.mjs";
import { ingressReloadHost } from "./ingress-reload-host.mjs";
import { inheritedMutationStdio } from "./inherited-mutation-lock.mjs";
import { heldMutationIdentity } from "./legacy-mutation-holder.mjs";
import {
  acquireMutationLock,
  guardHostMutation,
  openHostMutationLockForPath,
} from "./mutation-lock.mjs";
import { installationStore } from "./server-install-files.mjs";

export { ingressCommandRunner };

const system = {
  euid: () => process.geteuid(),
  acquireMutationLock,
  guardHostMutation,
  openHostMutationLockForPath,
  heldMutationIdentity,
  authenticationChangeStatus,
  installationStore,
  run: ingressCommandRunner(),
  checkIngressCandidate,
  checkLanBridge,
  transport: {
    proc: fs,
    interfaces: networkInterfaces,
    connect,
    tlsConnect,
    request,
  },
};

// The updater owns the AsyncLocalStorage descriptor until this promise
// settles. Admission may also supply a borrowed fd via acquireMutationLock.
// Neither a descriptor number nor an inode match alone proves ownership.
async function acquire(io) {
  const [inherited] = inheritedMutationStdio([]);
  return inherited === undefined
    ? io.acquireMutationLock()
    : io.guardHostMutation({ fd: inherited, async release() {} });
}

/**
 * Internal root adapter. The trusted caller supplies a synchronous veto,
 * never a frontend flag. Only an explicit false permits inspection.
 * @param {() => boolean | undefined} manualOverride
 * @param {typeof system} [io]
 * @returns {ReturnType<typeof import("./ingress-reload.mjs").ingressReload>}
 */
export function createIngressReload(manualOverride, io = system) {
  return composeIngressReload(
    manualOverride,
    io,
    () => acquire(io),
    ingressReloadHost,
  );
}
