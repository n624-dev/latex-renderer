import { isDeepStrictEqual } from "node:util";
import assert from "node:assert/strict";
import { lstat, readFile, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { RecoveryStore } from "../scripts/update-recovery.mjs";
import {
  applyWithInstalledController,
  installedController,
  verifyControllerIdentity,
  verifyInstalledEnvelope,
  verifySelectedUpdater,
  waitForInstalledController,
} from "./installed-update-apply.mjs";
import {
  expectedSchema,
  readRecoveryDatabase,
  verifiedOwnerSession,
  verifyPredecessorFixture,
  verifyUpdateRecoveryPoint,
} from "./predecessor-recovery.mjs";
import { ciHostname, standaloneSmokeArgs } from "./standalone-fixture.mjs";

// Inspect the installed files without invoking the installer, which can repair
// a missing module or migrate a known predecessor.
const bootstrapModules = [
  "mutation-lock.mjs",
  "published-release.mjs",
  "release-archive.mjs",
  "release-attestation.mjs",
  "release-version.mjs",
  "updater-bootstrap.mjs",
  "updater-entry.mjs",
  "updater-slots.mjs",
];

export async function verifyBootstrap(directory, source) {
  assert.deepEqual((await readdir(directory)).sort(), bootstrapModules);
  for (const name of bootstrapModules) {
    const path = join(directory, name);
    assert(
      (await lstat(path)).isFile(),
      `Expected a regular bootstrap module: ${name}`,
    );
    const expected = await readFile(join(source, "deploy/scripts", name));
    assert(
      (await readFile(path)).equals(expected),
      `Installed bootstrap v1 differs: ${name}`,
    );
  }
}

async function verifyManagedHost(slots, release) {
  const { state, updater } = await verifySelectedUpdater(slots, release);
  assert.equal(state.candidate, null);
  const info = await waitForInstalledController(await installedController());
  verifyControllerIdentity(info, release, state.current);
  assert.equal(info.activeOperationId, null);
  assert.equal(info.persistenceError, null);
  assert.equal(info.lastError, null);
  await verifyInstalledEnvelope(release.source, updater);
  await verifyBootstrap(join(slots.root, "bootstrap-v1"), release.source);
  return {
    current: state.current,
    previous: state.previous,
    policy: info.policy,
  };
}

export async function ownerUpdates(options, request = globalThis.fetch) {
  const { session, csrf, csrfToken } = await verifiedOwnerSession(
    options,
    request,
  );
  assert(
    typeof csrfToken === "string" &&
      csrfToken.length > 0 &&
      csrf === `__Host-latex_renderer_csrf=${csrfToken}`,
    "Missing or mismatched owner CSRF token",
  );
  const origin = `https://${ciHostname}`;
  const post = async (action, payload, status) => {
    const response = await request(`${origin}/admin/api/v1/updates/${action}`, {
      method: "POST",
      headers: {
        Origin: origin,
        Cookie: `${session}; ${csrf}`,
        "X-CSRF-Token": csrfToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        ...payload,
        reason: "Validate update from current Stable",
      }),
      redirect: "error",
      signal: globalThis.AbortSignal.timeout(
        action === "apply" ? 100_000 : 35_000,
      ),
    });
    const result = await response.json();
    if (response.status !== status)
      throw Object.assign(
        new Error(`Admin update ${action} returned HTTP ${response.status}`),
        {
          status: response.status,
          code: result.error?.code,
        },
      );
    return result;
  };
  return {
    setPolicy: (policy) => post("policy", policy, 200),
    apply: (version) => post("apply", { version }, 202),
  };
}

const getty = "getty@tty1.service";

export async function gettyState(run, phase) {
  try {
    const boot = (
      await readFile("/proc/sys/kernel/random/boot_id", "utf8")
    ).trim();
    const fields = run(
      "/usr/bin/systemctl",
      [
        "show",
        getty,
        "--property=ActiveState,SubState,Result,InvocationID,StateChangeTimestampMonotonic,ExecMainStatus,NRestarts",
      ],
      { encoding: "utf8", stdio: "pipe" },
    );
    const state = {
      boot,
      ...Object.fromEntries(
        fields
          .trim()
          .split("\n")
          .map((line) => line.split("=")),
      ),
    };
    console.log("stable-host", phase, getty, state);
    return state;
  } catch {
    console.log("stable-host", phase, getty, "unverified");
    return null;
  }
}

export function unchangedGetty(before, after) {
  return (
    before?.ActiveState === "failed" &&
    before.SubState === "failed" &&
    /^[a-f0-9-]{36}$/.test(before.boot) &&
    /^[1-9][0-9]*$/.test(before.StateChangeTimestampMonotonic) &&
    !!before.Result &&
    before.Result !== "success" &&
    isDeepStrictEqual(before, after)
  );
}

export async function updateFromCurrentStable({
  root,
  run,
  slots,
  baseline,
  target,
  activationDropIn,
  maintenance,
  completeDeferredRuntimeRebuild,
  fixture,
  passwordFile,
  data,
  sentinel,
  hostChecks,
}) {
  const admin = await ownerUpdates({ fixture, passwordFile });
  // A reset to the default notify policy must be observable. Refresh timers
  // are paused and Apply requests the exact version, including an RC.
  const policy = { channel: "stable", mode: "automatic" };
  await admin.setPolicy(policy);
  const before = await verifyManagedHost(slots, baseline);
  assert.deepEqual(before.policy, policy);
  await hostChecks?.beforeApply(before.current, root);
  const databaseBefore = readRecoveryDatabase(undefined, fixture.job.id);
  await applyWithInstalledController({
    run,
    slots,
    from: baseline,
    release: target,
    adminApply: admin.apply,
  });
  await maintenance.deployed(true);
  // The real controller has committed the operation and the transport fixture
  // has been removed. Let the installed service perform its normal cutover.
  await rm(join(activationDropIn, "90-ci-explicit-activation.conf"));
  run("/usr/bin/systemctl", ["daemon-reload"]);
  run("/usr/bin/systemctl", [
    "start",
    "latex-renderer-updater-activate.service",
  ]);
  const after = await verifyManagedHost(slots, target);
  assert.equal(after.previous, before.current);
  assert.deepEqual(after.policy, before.policy);
  const recovery = new RecoveryStore("/var/lib/latex-renderer-update-recovery");
  await assert.rejects(lstat(join(recovery.root, "operation.json")), {
    code: "ENOENT",
  });
  const { retained } = await verifyUpdateRecoveryPoint({
    root,
    recovery,
    release: baseline,
    databaseBefore,
    data,
    run,
  });
  await verifyPredecessorFixture(fixture, await expectedSchema(target.source));
  assert.equal(await readFile(sentinel, "utf8"), data);
  await completeDeferredRuntimeRebuild();
  run("/usr/bin/env", standaloneSmokeArgs);
  await hostChecks?.afterApply(
    after.current,
    { fixture, passwordFile },
    retained,
  );
  maintenance.resume();
  let unitFailure;
  try {
    const failed = run(
      "/usr/bin/systemctl",
      ["list-units", "--failed", "--no-legend", "--no-pager", "--plain"],
      { encoding: "utf8", stdio: "pipe" },
    );
    // The hosted runner's temporary disk is outside the product. Its mount can
    // fail at boot. Only stable guests also have pre-deploy tty1 evidence.
    const units = failed
      .split("\n")
      .filter((line) => line.trim() && !line.startsWith("mnt.mount "));
    const tty = units.findIndex((line) => line.startsWith(getty + " "));
    if (hostChecks && tty >= 0) {
      const afterGetty = await gettyState(run, "after-update");
      if (unchangedGetty(hostChecks.initialGetty, afterGetty)) {
        console.log("stable-host unchanged pre-deploy failure", getty);
        units.splice(tty, 1);
      }
    }
    assert.deepEqual(units, [], "Failed systemd units");
  } catch (error) {
    if (!hostChecks) throw error;
    unitFailure = error;
    console.error(error);
  }
  try {
    await hostChecks?.restore({
      root,
      slots,
      slot: after.current,
      fixture,
      passwordFile,
      sentinel,
      data,
      recovery,
      databaseBefore,
      retained,
    });
  } catch (error) {
    if (unitFailure)
      throw new AggregateError(
        [unitFailure, error],
        "Systemd and recovery checks failed",
        { cause: error },
      );
    throw error;
  }
  if (unitFailure) throw unitFailure;
  console.log(
    JSON.stringify({
      event: "release.update_e2e.passed",
      baseline: hostChecks ? "stable-host" : "current-stable",
      baselineTag: baseline.tag,
      baselineCommit: baseline.commit,
      previousSlot: before.current,
      tag: target.tag,
      commit: target.commit,
      digest: target.digest,
      slot: after.current,
      policy: after.policy,
      render: true,
    }),
  );
}
