import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { realpath } from "node:fs/promises";
import {
  classifyIngressManagement,
  disableIngressRecord,
  matchingIngressRecord,
} from "../../packages/server-setup-core/src/ingress-management.mjs";
import { readSetupMachineId } from "./server-install-files.mjs";
import { controlledServerSetupRelease } from "./server-setup-initial-host.mjs";
import { ingressInstallationEvidence } from "./ingress-installation.mjs";
import { ingressPolicyAudit, recordSetupAudit } from "./server-setup-audit.mjs";
import { withHostMutationLock } from "./mutation-lock.mjs";
import { assertSetupApproval, setupApprovalId } from "./server-config-cli.mjs";
import {
  requireSetupIdle,
  setupApprovalKey,
} from "./server-setup-operations.mjs";

export {
  ingressGroup,
  ingressPropertyArgs,
  ingressService,
  ingressInstallationEvidence,
} from "./ingress-installation.mjs";

function command(path, args) {
  return execFileSync(path, args, {
    env: { PATH: "/usr/bin:/bin", LANG: "C" },
    encoding: "utf8",
    timeout: 5000,
    maxBuffer: 65536,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

// An additional manual override can veto the persisted policy, never bypass it.
/**
 * @param {boolean | undefined} manualOverride
 * @param {{run?: typeof command, read?: import("./server-install-store.mjs").ServerInstallStore["read"]}} [options]
 */
export async function inspectOnlineIngress(manualOverride, options) {
  return (await onlineEvidence(manualOverride, options)).classification;
}

async function onlineEvidence(manualOverride, { run = command, read } = {}) {
  const unsafe = { classification: { status: "unmanaged" } };
  try {
    const { installation, store } = await ingressInstallationEvidence(
      manualOverride,
      { run, read },
    );
    const { ingress, config, record, rendererGid: gid } = installation;
    const classification = classifyIngressManagement(installation);
    if (classification.status === "unmanaged") return unsafe;
    return {
      classification,
      store,
      gid,
      previous: record?.contents ?? null,
      proof: matchingIngressRecord(ingress, config.contents),
    };
  } catch {
    return unsafe;
  }
}

const system = {
  lock: withHostMutationLock,
  audit: recordSetupAudit,
  idle: requireSetupIdle,
  key: setupApprovalKey,
  machine: readSetupMachineId,
  async release() {
    const release = await controlledServerSetupRelease();
    if (release !== (await realpath("/opt/latex-renderer/current")))
      throw new Error("Installed release changed");
    return release;
  },
  write: (store, slot, value, check) =>
    store.write(slot, value, check, undefined, { exclusive: true }),
};

// Only the privileged setup adapter supplies dependencies. The caller must
// request a specific transition and separately present the reviewed approval.
export function ingressPolicy(host = system) {
  async function review(action, applying = false) {
    await host.idle();
    const evidence = await onlineEvidence(false, host);
    const { classification, proof, previous, gid } = evidence;
    const { status, templateVersion } = classification;
    if (
      !proof ||
      !(
        (action === "adopt" && status === "confirmation-required") ||
        (action === "disable" &&
          (status === "managed" || status === "confirmation-required")) ||
        (action === "enable" && status === "disabled")
      )
    )
      throw Object.assign(new Error("Ineligible ingress policy change"), {
        setupCode: applying ? "STALE_APPROVAL" : "INVALID_INPUT",
      });
    const binding = {
      scope: "ingress-management",
      action,
      status,
      templateVersion,
      proof,
      previous,
      gid,
      release: await host.release(),
      machineId: await host.machine(),
    };
    const key = await host.key();
    try {
      return { approval: setupApprovalId(key, binding), evidence };
    } finally {
      key.fill(0);
    }
  }

  return {
    async status() {
      await host.idle();
      await host.release();
      return inspectOnlineIngress(false, host);
    },
    async preview(action) {
      const { approval, evidence } = await review(action);
      return { ...evidence.classification, action, approval };
    },
    async apply(action, approval) {
      if (typeof approval !== "string")
        throw new Error("Setup approval required");
      return host.lock(async () => {
        const verify = async () => {
          const current = await review(action, true);
          assertSetupApproval(current.approval, approval);
          return current.evidence;
        };
        const { store, proof, classification } = await verify();
        // A fresh identity prevents reuse of an enable approval after a later opt-out.
        const record =
          action === "disable"
            ? disableIngressRecord(proof, randomBytes(32).toString("hex"))
            : proof;
        const status = action === "disable" ? "disabled" : "managed";
        const audit = (result) =>
          host.audit(
            ingressPolicyAudit(action, classification.status, status, result),
          );
        await host.idle();
        try {
          await host.write(
            store,
            store.slot("ingressManagement"),
            record,
            async () => {
              await verify();
              await host.idle();
            },
          );
        } catch (error) {
          if (
            error.code !== "RECOVERY_REQUIRED" &&
            error.setupCode !== "STALE_APPROVAL" &&
            (await audit("failure")) === "failed"
          )
            error.audit = "failed";
          throw error;
        }
        return { status, audit: await audit("success") };
      });
    },
  };
}
