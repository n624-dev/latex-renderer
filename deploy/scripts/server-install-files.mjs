import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  ServerInstallStore,
  installationJournalSlots,
} from "./server-install-store.mjs";
import { installationSnapshotDigest } from "./server-install-transaction.mjs";

const settingsRoot = "/etc/latex-renderer";
export const installationJournalRoot = join(
  settingsRoot,
  "installation-transaction",
);

export const installationJournal = Object.freeze(
  new ServerInstallStore(installationJournalRoot, installationJournalSlots),
);

export const oidcSecretSlot = (environmentPath, gid) => ({
  path: join(dirname(environmentPath), "secrets/oidc-client-secret"),
  mode: 0o440,
  maximum: 16 * 1024,
  gid,
});

export function installationStore(gid) {
  const file = (name, mode, maximum, group = gid) => ({
    path: join(settingsRoot, name),
    mode,
    maximum,
    gid: group,
  });
  const environment = file("renderer.env", 0o640, 128 * 1024);
  return new ServerInstallStore(installationJournalRoot, {
    environment,
    certificate: file("secrets/https-cert.pem", 0o440, 512 * 1024),
    privateKey: file("secrets/https-key.pem", 0o440, 16 * 1024),
    nginx: file("ingress-nginx.conf", 0o640, 64 * 1024),
    ingressManagement: file("ingress-management.json", 0o600, 4096, 0),
    oidcSecret: oidcSecretSlot(environment.path, gid),
    updateEnv: file("update-manager.env", 0o600, 4096, 0),
    lanConfig: file("lan-https-client.json", 0o640, 65536),
    lanInvitation: file("secrets/lan-registration.json", 0o600, 4096, 0),
  });
}

export async function readSetupMachineId() {
  const file = await open(
    "/etc/machine-id",
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const info = await file.stat();
    if (!info.isFile() || info.uid !== 0 || info.mode & 0o022)
      throw new Error("Untrusted setup machine identity");
    const bytes = Buffer.alloc(34);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    const id = bytes
      .subarray(0, bytesRead)
      .toString("latin1")
      .replace(/\n$/, "");
    if (id.length !== 32 || !/^(?!0{32})[a-f0-9]{32}$/.test(id))
      throw new Error("Invalid setup machine identity");
    return id;
  } finally {
    await file.close();
  }
}

export function assertFreshInstallationBinding(reviewed, actual) {
  if (
    actual.hostId !== reviewed.hostId ||
    actual.envelope.baseSha256 !== reviewed.envelope.baseSha256
  )
    throw Object.assign(new Error("Fresh installation host changed"), {
      code: "STALE_APPROVAL",
    });
}

export async function freshInstallationBinding(
  store,
  candidate,
  deploymentUser,
  hostId,
) {
  hostId ??= await readSetupMachineId();
  const before = await store.snapshot(candidate, { allowMissingParents: true });
  // install-host.sh creates this file only if missing. Every other destination
  // must still match the approved snapshot after preparation.
  const prepared =
    before.updateEnv === null
      ? { ...before, updateEnv: `UPDATE_DEPLOY_USER=${deploymentUser}\n` }
      : before;
  return {
    hostId,
    envelope: { candidate, baseSha256: installationSnapshotDigest(before) },
    pendingId: null,
    preparedBaseSha256: installationSnapshotDigest(prepared),
  };
}
