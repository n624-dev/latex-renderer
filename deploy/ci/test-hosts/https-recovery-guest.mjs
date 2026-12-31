// This guest has its own runner and journal. Only bounded public identities
// cross the restart. No path or command comes from a record.
import assert from "node:assert/strict";
import { readFileSync, writeSync } from "node:fs";
import { appendFile } from "node:fs/promises";
import { sourceRef } from "../https-builds-policy.mjs";
import { requirePairGuest } from "./https-pair-guest.mjs";
import { sha256 } from "./https-pair.mjs";
import { stage } from "./transition-stage.mjs";
import { baseline } from "./transition.mjs";
import {
  observeConfigRecovery,
  requireHistoricalAccess,
  stageConfigRecovery,
} from "./https-config-recovery.mjs";

const stream = "/var/lib/transition.jsonl";
const hash = /^(?!0{64}$)[a-f0-9]{64}$/;
const boot = /^(?!0{32}$)[a-f0-9]{32}$/;
const encode = (item) => JSON.stringify(item) + "\n";

export function recoveryBinding(env) {
  const architecture = env.CI_ARCHITECTURE;
  requirePairGuest(env, sourceRef, architecture);
  assert(
    env.HTTPS_CONFIG_RECOVERY === "true" &&
      env.HTTPS_PREDECESSOR_GUEST === "false" &&
      env.HOST_LABEL === "debian" &&
      env.RECOVERY_CELL === "debian-" + architecture + "-classic" &&
      env.GITHUB_REF === sourceRef,
  );
  assert.match(env.GITHUB_RUN_ATTEMPT, /^[1-9]\d*$/);
  assert.match(env.GITHUB_SHA, /^[a-f0-9]{40}$/);
  assert.match(env.RECOVERY_ARCHIVE, /^sha256:[a-f0-9]{64}$/);
  assert.match(env.RECOVERY_PACKAGE, hash);
  assert.match(env.RELEASE_TAG, /^v\d+\.\d+\.\d+-rc\.[1-9]\d*$/);
  return {
    runId: env.GITHUB_RUN_ID,
    attempt: env.GITHUB_RUN_ATTEMPT,
    sourceRef,
    tag: env.RELEASE_TAG,
    architecture,
    commit: env.GITHUB_SHA,
    archive: env.RECOVERY_ARCHIVE,
    packageDigest: env.RECOVERY_PACKAGE,
    recoveryOnly: true,
    qualified: false,
    published: false,
  };
}

function requireFields(record, fixed, hashes) {
  assert.deepEqual(
    Object.keys(record).sort(),
    [...Object.keys(fixed), ...hashes].sort(),
  );
  for (const [name, value] of Object.entries(fixed))
    assert.equal(record[name], value);
  for (const name of hashes) assert.match(record[name], hash);
}

export function recoveryContext(target, slot, historical, control) {
  const binding = recoveryBinding(process.env);
  assert(
    target.sourceRef === sourceRef &&
      target.tag === binding.tag &&
      target.commit === binding.commit &&
      target.digest === binding.archive &&
      control.phase === "https-control-pair" &&
      control.guard === "compatible" &&
      control.prerequisitesOnly === true &&
      control.qualified === false &&
      control.published === false &&
      control.architecture === binding.architecture &&
      control.commit === binding.commit &&
      control.digest === binding.archive &&
      control.packageDigest === binding.packageDigest &&
      control.retained.slot === slot,
  );
  return async (journal, seed) => {
    assert.equal(sha256(journal.before.nginx), control.oldConfig);
    assert.equal(sha256(journal.before.ingressManagement), control.oldRecord);
    assert.equal(sha256(journal.after.nginx), control.candidateConfig);
    await stage("config-guest");
    const pending = await stageConfigRecovery({
      target,
      slot,
      historical,
      journal,
      seed,
    });
    await stage("config-binding");
    assert.equal(pending.config, control.candidateConfig);
    assert.equal(pending.record, sha256(journal.after.ingressManagement));
    assert.equal(pending.oldConfig, control.oldConfig);
    assert.equal(pending.oldRecord, control.oldRecord);
    const record = { ...binding, ...pending, controlGuard: control.guard };
    const line = encode(record);
    checkPending(readFileSync(stream, "utf8") + line, binding);
    await stage("config-append");
    await appendFile(stream, line);
  };
}

function records(bytes, limit) {
  assert(Buffer.byteLength(bytes) <= limit && bytes.endsWith("\n"));
  return bytes
    .slice(0, -1)
    .split("\n")
    .map((line) => {
      const record = JSON.parse(line);
      assert(JSON.stringify(record) === line);
      return record;
    });
}

export function checkPending(bytes, binding) {
  const prefix = records(bytes, 16384);
  const pending = prefix.pop();
  const [paused, ready, applied] = prefix;
  requireHistoricalAccess(prefix, pending);
  for (const item of [paused, ready, applied]) {
    assert.match(item.boot, boot);
    assert.match(item.slot, hash);
    assert.deepEqual(item.baseline, baseline);
    assert(
      item.mode === "classic" &&
        item.architecture === binding.architecture &&
        item.commit === binding.commit &&
        item.digest === binding.archive,
    );
  }
  assert(
    paused.boot !== ready.boot &&
      ready.boot === applied.boot &&
      paused.slot !== ready.slot &&
      ready.slot === applied.slot &&
      paused.version === binding.tag.slice(1).replace("-rc.", "~rc.") &&
      paused.verifier === "symlink" &&
      paused.policy === "fenced" &&
      paused.passiveInstall === true &&
      paused.lockBusy === true &&
      ready.policy === "complete" &&
      ready.notify === true &&
      ready.restoredUnits === true,
  );
  requireFields(
    pending,
    {
      ...binding,
      phase: "recording",
      failure: "unchanged-worker",
      controlGuard: "compatible",
      boot: applied.boot,
      slot: applied.slot,
    },
    [
      "application",
      "lock",
      "master",
      "worker",
      "files",
      "peer",
      "config",
      "record",
      "oldConfig",
      "oldRecord",
      "journal",
    ],
  );
  assert(
    pending.config !== pending.oldConfig &&
      pending.record !== pending.oldRecord,
  );
  return { pending, paused: paused.boot };
}

// The runner checks its own package, archive and three PID 1 invocations.
// Only these two allowlisted records may reach the artifact before cleanup.
export function checkedRecovery(bytes, result, env, boots) {
  const binding = recoveryBinding(env);
  const { pending, paused } = checkPending(bytes, binding);
  const [finished, ...extra] = records(result, 4096);
  assert.equal(extra.length, 0);
  assert.match(finished.boot, boot);
  assert.deepEqual([paused, pending.boot, finished.boot], boots);
  assert.equal(new Set(boots).size, 3);
  requireFields(
    finished,
    {
      ...binding,
      phase: "https-config-recovered",
      applicationRollbackProven: false,
      pendingDigest: sha256(encode(pending)),
      boot: boots[2],
      slot: pending.slot,
      application: pending.application,
      oldConfig: pending.oldConfig,
      oldRecord: pending.oldRecord,
      peer: pending.peer,
      routes: true,
      cleared: true,
      scheduled: true,
      beforeTimer: true,
    },
    ["lock", "retained", "initialWorker", "worker"],
  );
  assert(
    finished.lock !== pending.lock && finished.retained !== pending.journal,
  );
  assert.equal(
    new Set([pending.worker, finished.initialWorker, finished.worker]).size,
    3,
  );
  return encode(pending) + encode(finished);
}

export async function resumeRecovery() {
  try {
    const binding = recoveryBinding(process.env);
    const bytes = readFileSync(0, "utf8");
    const { pending } = checkPending(bytes, binding);
    assert(bytes === readFileSync(stream, "utf8"));
    const result = await observeConfigRecovery(sourceRef, pending, () => {
      assert.equal(writeSync(1, "S"), 1);
    });
    assert(bytes === readFileSync(stream, "utf8"));
    process.stdout.write(
      encode({
        ...binding,
        ...result,
        pendingDigest: sha256(encode(pending)),
        scheduled: true,
      }),
    );
  } catch {
    throw new Error("Disposable HTTPS recovery observation failed");
  }
}
