import { ingressGeneration } from "../../packages/server-setup-core/src/ingress-generation.mjs";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  classifyIngressManagement,
  decodeIngressManagementRecord,
  encodeIngressManagementRecord,
} from "../../packages/server-setup-core/src/ingress-management.mjs";
import {
  encodeHttpsStatus,
  unavailableHttps,
} from "../../packages/server-setup-core/src/https-management.mjs";
import { ingressInstallationEvidence } from "./ingress-installation.mjs";
import { installationJournal } from "./server-install-files.mjs";

// The admitted owner supplies the live _ingress_status_qualification result.
export async function produceIngressStatus(host, nonce) {
  try {
    if (typeof nonce !== "string" || !/^[a-f0-9]{32}$/.test(nonce)) return null;
    const checkedAt = host.checkedAt ?? Date.now();
    if (
      !Number.isSafeInteger(checkedAt) ||
      checkedAt > Date.now() ||
      Date.now() - checkedAt > 1000
    )
      return null;
    const generation = await host.generation();
    if (typeof generation !== "string" || !/^[a-f0-9]{64}$/.test(generation))
      return null;
    const recovery = await installationJournal.pendingTransaction();
    if (host.recovery !== undefined && host.recovery !== recovery) return null;
    let status = { ...unavailableHttps, recovery };
    if (recovery === "none") {
      if (typeof host.read !== "function" || typeof host.run !== "function")
        return null;
      const inspect = () =>
        ingressInstallationEvidence(
          host.manualOverride,
          host,
          false,
          host.shippedUnit,
        );
      const { installation, identity } = await inspect();
      if (ingressGeneration(installation.ingress) !== generation) return null;
      const { status: policy } = classifyIngressManagement(installation);
      const refusal = await host.qualification(nonce);
      if (
        refusal.generation !== generation ||
        refusal.nonce !== nonce ||
        !Number.isSafeInteger(refusal.checkedAt) ||
        refusal.checkedAt < checkedAt ||
        refusal.checkedAt > Date.now() ||
        Object.keys(refusal).length !== 4
      )
        return null;
      if (policy === "unmanaged") {
        // Only report drift when a canonical enabled record proves it.
        const record = decodeIngressManagementRecord(
          installation.record.contents,
        );
        const expected = decodeIngressManagementRecord(
          encodeIngressManagementRecord(installation.ingress),
        );
        if (
          record.disabledId ||
          record.inputSha256 !== expected.inputSha256 ||
          record.configSha256 ===
            createHash("sha256")
              .update(installation.config.contents)
              .digest("hex")
        )
          return null;
      }
      status = { policy, eligibility: refusal.reason, recovery };
      const again = await inspect();
      if (
        !isDeepStrictEqual(installation, again.installation) ||
        !isDeepStrictEqual(identity, again.identity)
      )
        return null;
    }
    if (
      recovery !== (await installationJournal.pendingTransaction()) ||
      generation !== (await host.generation())
    )
      return null;
    return encodeHttpsStatus(nonce, generation, checkedAt, status);
  } catch {
    return null;
  }
}
