// Unwired. Only while A is serving, outside the staging lock and release fixture.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ingressGeneration } from "../../../packages/server-setup-core/src/ingress-generation.mjs";
import { encodeHttpsStatus } from "../../../packages/server-setup-core/src/https-management.mjs";
import { stageLegacyUnitPolicy } from "../../scripts/host-mutation-policy.mjs";
import { ingressInstallationEvidence } from "../../scripts/ingress-installation.mjs";
import { legacyFileIdentity } from "../../scripts/ingress-legacy-reload.mjs";
import { HOST_MUTATION_DIRECTORY } from "../../scripts/mutation-lock.mjs";
import { runtimeGuard } from "../../scripts/server-host-commands.mjs";
import {
  installedController,
  verifyControllerIdentity,
} from "../installed-update-apply.mjs";
import { sha256 } from "./https-pair.mjs";
import {
  checkPredecessorHost,
  predecessorProcess,
  query,
  show,
} from "./https-predecessor-guest.mjs";

const unit = "latex-renderer-update-manager.service";
const fragment = "/etc/systemd/system/" + unit;
const relay = fragment + ".d/90-ci-system-ca.conf";
const helper = "/usr/local/libexec/latex-renderer-update-helper";
const refusal = {
  policy: "managed",
  eligibility: "host-unproven",
  recovery: "none",
};

/** @param {(key: string) => string} property */
export function checkControllerSandbox(property, pid) {
  assert.match(pid, /^(?!1$)[1-9]\d*$/);
  for (const [key, value] of Object.entries({
    LoadState: "loaded",
    ActiveState: "active",
    SubState: "running",
    MainPID: pid,
    ControlPID: "0",
    FragmentPath: fragment,
    NeedDaemonReload: "no",
    Transient: "no",
    User: "latex-renderer-update",
    Group: "latex-renderer",
    ProtectSystem: "strict",
    NoNewPrivileges: "no",
    BindPaths: "",
    BindReadOnlyPaths: "",
  }))
    assert.equal(property(key), value);
  assert.deepEqual(property("ReadWritePaths").split(" ").sort(), [
    "/opt/latex-renderer/generation-locks",
    "/run/latex-renderer",
    "/var/lib/latex-renderer/update-manager",
  ]);
  assert.deepEqual(property("DropInPaths").split(" "), [
    fragment + ".d/30-host-mutation.conf",
    relay,
    fragment + ".d/zz-host-policy.conf",
  ]);
  const invocation = property("InvocationID");
  assert.match(invocation, /^(?!0{32})[a-f0-9]{32}$/);
  return invocation;
}

async function snapshot({ target, httpsBuilds }, serving, call) {
  const a = httpsBuilds.previous;
  assert(
    Object.isFrozen(httpsBuilds) &&
      Object.isFrozen(a) &&
      Object.isFrozen(httpsBuilds.current),
  );
  assert.equal(httpsBuilds.current.commit, target.commit);
  assert.equal(httpsBuilds.current.digest, target.digest);
  assert(
    serving.prerequisitesOnly === true &&
      serving.published === false &&
      serving.qualified === false,
  );
  assert.equal(a.commit, serving.commit);
  assert.equal(a.digest, serving.digest);
  assert.match(serving.slot, /^[a-f0-9]{64}$/);
  const state = await call("/v1/state");
  verifyControllerIdentity(state, a, serving.slot);
  assert(
    state.policy.mode === "notify" &&
      state.activeOperationId === null &&
      state.persistenceError === null &&
      state.updater.pending === false &&
      state.updater.candidateSlotId === null &&
      state.updater.bootstrap === false,
  );
  const { pid, runtime } = await predecessorProcess(serving.slot);
  assert.deepEqual(runtime, serving.runtime);
  const invocation = checkControllerSandbox((key) => show(unit, key), pid);
  const { installation, identity, store } = await ingressInstallationEvidence(
    false,
    { run: query },
    false,
  );
  assert.equal(sha256(installation.config.contents), serving.oldConfig);
  assert.equal(sha256(installation.record.contents), serving.oldRecord);
  const files = await checkCallerFiles(
    target.source,
    store,
    fs,
    pid,
    installation.rendererGid,
  );
  return {
    pid,
    invocation,
    files,
    identity,
    lastOperationId: state.lastOperationId,
    generation: ingressGeneration(installation.ingress),
  };
}

// A bind over the launcher leaves the installed bytes visible to the host
// and changes what sudo would run. Check both views across each sealed read.
export async function checkCallerFiles(root, store, proc, pid, gid) {
  const files = [];
  async function check(path, mode, expected, group = 0) {
    const id = legacyFileIdentity(proc, pid, path);
    const contents = await store.read({
      path,
      gid: group,
      mode,
      maximum: 512 * 1024,
    });
    assert(contents === expected);
    assert.equal(legacyFileIdentity(proc, pid, path), id);
    files.push(id);
  }
  const source = (path) => readFile(join(root, "deploy", path), "utf8");
  await check(fragment, 0o644, await source("systemd/" + unit));
  await stageLegacyUnitPolicy(async (name, bytes) => {
    if (name.startsWith(unit + ".d/"))
      await check("/etc/systemd/system/" + name, 0o644, bytes);
  });
  // provision-update-host retains this controller drop-in across boots.
  await check(relay, 0o644, "[Service]\nEnvironment=NODE_USE_SYSTEM_CA=1\n");
  await check(
    "/etc/sudoers.d/latex-renderer-update",
    0o440,
    await source("sudoers.d/latex-renderer-update"),
  );
  await check(
    helper,
    0o755,
    await source("scripts/update-manager-helper-launcher.sh"),
  );
  await check(
    runtimeGuard,
    0o755,
    await source("scripts/privileged-runtime.py"),
  );
  await check(
    "/usr/local/libexec/latex-renderer-updater-slot-entry.mjs",
    0o644,
    await source("scripts/updater-slot-entry.mjs"),
  );
  await check(HOST_MUTATION_DIRECTORY + "/mutation.lock", 0o440, "", gid);
  await check(
    "/opt/latex-renderer/update-staging/update-helper.lock",
    0o600,
    "",
  );
  return files;
}

// The installed relay already checks canonical wire bytes. Require the exact
// refusal for this nonce, current settings and one unchanged observation.
export async function observeRefusal(capture, call) {
  const before = await capture();
  const nonce = randomBytes(16).toString("hex");
  const started = globalThis.performance.now();
  const start = Date.now();
  const result = await call("/v1/ingress-status?nonce=" + nonce);
  const end = Date.now();
  assert(
    start <= result.checkedAt &&
      result.checkedAt <= end &&
      end - start <= 1000 &&
      globalThis.performance.now() - started <= 1000,
  );
  const expected = encodeHttpsStatus(
    nonce,
    before.generation,
    result.checkedAt,
    refusal,
  );
  assert(expected);
  assert.deepEqual(result, JSON.parse(expected));
  assert.deepEqual(await capture(), before);
  return {
    prerequisitesOnly: true,
    refusal: refusal.eligibility,
    published: false,
    qualified: false,
  };
}

export async function checkServingCaller(context, serving) {
  try {
    const scope = async () =>
      assert.equal(
        await checkPredecessorHost(context.root, context.target),
        serving.architecture,
      );
    await scope();
    const call = await installedController();
    const result = await observeRefusal(
      () => snapshot(context, serving, call),
      call,
    );
    await scope();
    return result;
  } catch {
    throw new Error("Disposable HTTPS caller unverified");
  }
}
