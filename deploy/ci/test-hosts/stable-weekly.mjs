import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { URL } from "node:url";
import { promisify } from "node:util";
import { buildFileDigest } from "../../scripts/release-build-digest.mjs";
import {
  readSetupDatabase,
  setupDatabasePath,
} from "../../scripts/server-setup-state.mjs";
import {
  installedController,
  verifyControllerIdentity,
} from "../installed-update-apply.mjs";
import { stage } from "./transition-stage.mjs";

const updates = "/admin/api/v1/system/font-updates";
const rows = (sql, ...args) =>
  readSetupDatabase(setupDatabasePath, (db) => db.prepare(sql).all(...args));
async function stored(hash) {
  assert.match(hash, /^[a-f0-9]{64}$/);
  assert.equal(
    await buildFileDigest("/var/lib/latex-renderer/storage/fonts/" + hash),
    hash,
  );
}

export async function registration(actor, id, source) {
  const [font] = rows(
    "SELECT id,sha256,origin AS provider FROM font_versions WHERE id=? AND owner_user_id=? AND scope=? AND state='ready' AND origin=?",
    id,
    actor.id,
    actor.scope,
    source,
  );
  assert(font);
  await stored(font.sha256);
  assert(["fontsource", "google-fonts"].includes(source));
  const [active] = rows(
    `SELECT o.id AS operation, t.id AS targetId, o.type,
    json_extract(o.pin_json,'$.version') AS version,
    json_extract(e.record_json,'$.original.sha256') AS original
    FROM font_update_registrations r
    JOIN font_update_operations o ON o.id=r.operation_id
    JOIN font_update_targets t ON t.id=o.target_id
    JOIN font_registration_evidence e ON e.font_id=r.font_id
    JOIN font_family_lookups l ON l.operation_id=o.id
    WHERE r.position=0 AND r.font_id=? AND o.status='succeeded' AND o.role='active'
      AND json_extract(o.pin_json,'$.source')=t.provider
      AND json_extract(o.pin_json,'$.version')=o.requested_version
      AND t.owner_user_id=? AND t.provider=? AND json_extract(l.lookup_json,'$.source')=?`,
    id,
    actor.id,
    source,
    source,
  );
  assert(active?.version);
  assert.match(active.original, /^[0-9a-f]{64}$/);
  return { ...font, ...active };
}

// Timers are paused during upgrade validation. Start the actual scheduled
// oneshot for each check. Avoid installing a newer application if Latest changes.
export async function scheduledRefresh(slot, target, show) {
  const call = await installedController();
  const state = async () => {
    const s = await call("/v1/state");
    verifyControllerIdentity(s, target, slot);
    assert.equal(s.activeOperationId, null);
    assert.equal(s.lastError, null);
    assert.equal(s.persistenceError, null);
    assert.equal(s.updater.candidateSlotId, null);
    assert.equal(s.updater.pending, false);
    assert.equal(s.updater.bootstrap, false);
    return s;
  };
  const before = await state();
  assert.deepEqual(before.policy, { mode: "automatic", channel: "stable" });
  const unit = "latex-renderer-update-refresh.service";
  assert.equal(show(unit, "User"), "latex-renderer");
  assert.equal(show(unit, "ProtectSystem"), "strict");
  try {
    await call("/v1/policy", { mode: "notify", channel: "stable" });
    assert.equal((await state()).policy.mode, "notify");
    const start = Date.now();
    execFileSync("/usr/bin/systemctl", ["start", unit], {
      timeout: 120000,
      stdio: "ignore",
    });
    assert.equal(show(unit, "Result"), "success");
    const event = (await state()).refreshEvents.at(-1);
    assert.equal(event.result, "success");
    assert.match(event.id, /^[a-f0-9]{32}$/);
    assert(!before.refreshEvents?.some((e) => e.id === event.id));
    assert(Date.parse(event.at) >= start && Date.parse(event.at) <= Date.now());
    return event;
  } finally {
    await call("/v1/policy", before.policy);
    assert.deepEqual((await state()).policy, before.policy);
  }
}

export async function monitor(mode, start) {
  const code = await readFile(
    new URL("./stable-font-probe.mjs", import.meta.url),
    "utf8",
  );
  const result = promisify(execFile)(
    "/usr/sbin/runuser",
    [
      "-u",
      "latex-renderer",
      "--",
      "/usr/bin/env",
      "-i",
      "PATH=/usr/local/bin:/usr/bin:/bin",
      "/usr/local/bin/node",
      "--input-type=module",
      "--eval",
      code,
      mode,
    ],
    {
      cwd: "/opt/latex-renderer/current",
      timeout: 230000,
      maxBuffer: 16384,
    },
  );
  const { child } = result;
  child.stdin.end();
  try {
    await Promise.race([
      once(child.stdout, "data").then(([chunk]) =>
        assert.equal(chunk.toString(), "ready\n"),
      ),
      result,
    ]);
    await start();
    // Search can end before the provider reaches the Worker. Do not turn
    // that into an inspection result or wait for a non-existent request.
    if (mode === "search" && child.exitCode === null) {
      await Promise.race([result, delay(500)]);
      if (child.exitCode === null) return null;
    }
    const { stdout } = await result;
    return JSON.parse(stdout.trim().split("\n")[1]);
  } finally {
    if (child.exitCode === null) child.kill();
    await result.catch(() => {});
  }
}

async function outcome(admin, shared, event, probe) {
  const deadline = Date.now() + 120000;
  // A no-change probe does not issue an operation. Require the independent
  // Worker receipt even when the family page says the scheduler is active.
  await delay(3000);
  for (;;) {
    assert(Date.now() < deadline, "No settled scheduled font result");
    const attempts = rows(
      "SELECT id,status,role,error FROM font_update_operations WHERE target_id=? AND type='automatic-apply'",
      shared.targetId,
    );
    assert(attempts.length <= 1);
    const op = attempts[0];
    if (op)
      assert.match(
        op.id,
        new RegExp("^updop_font_" + event.id + "_[A-Za-z0-9_-]{42}$"),
      );
    if (op?.status === "running") {
      await delay(1000);
      continue;
    }
    const [current] = rows(
      `SELECT r.font_id FROM font_update_operations o JOIN font_update_registrations r
      ON r.operation_id=o.id WHERE o.target_id=? AND o.role='active' AND r.position=0`,
      shared.targetId,
    );
    const active = await registration(admin, current.font_id, shared.provider);
    assert.equal(active.targetId, shared.targetId);
    const item = (await admin.families()).items.find((i) => i.id === active.id);
    assert(item);
    if (op?.status !== "failed") assert.equal(item.automaticActive, true);
    const proof = {
      active: active.sha256,
      previous: shared.sha256,
      probe,
      automaticActive: item.automaticActive,
      previousVersion: shared.version,
      activeVersion: active.version,
    };
    if (op?.status === "succeeded") {
      assert.equal(op.role, "active");
      assert.equal(active.operation, op.id);
      assert.notEqual(active.version, shared.version);
      assert.equal(active.original, probe.original);
      assert.equal(active.sha256, probe.output);
      assert.equal(
        rows(
          "SELECT role FROM font_update_operations WHERE id=?",
          shared.operation,
        )[0].role,
        "last_good",
      );
      await stored(shared.sha256);
      return { ...proof, execution: "applied", operation: op.id };
    }
    assert.deepEqual(active, shared);
    if (op) {
      assert.equal(op.status, "failed");
      assert(op.error && op.role === null);
      return {
        ...proof,
        execution: "failed-preserved",
        operation: op.id,
        error: op.error,
      };
    }
    assert.equal(active.original, probe.original);
    assert.equal(active.sha256, probe.output);
    return { ...proof, execution: "reinspected-unchanged" };
  }
}

export async function checkWeekly({
  admin,
  shared,
  user,
  personal,
  slot,
  target,
  show,
  record,
  ctl,
  worker,
}) {
  await stage("stable-font-refresh");
  const event = await scheduledRefresh(slot, target, show).catch(
    async (error) => {
      await record("stable-font-weekly", {
        slot,
        weekElapsed: false,
        saved: false,
        execution: "refresh-unverified",
      });
      throw error;
    },
  );
  const context = { slot, event, weekElapsed: false };
  if (!shared) {
    await record("stable-font-weekly", {
      ...context,
      saved: false,
      execution: "admin-registration-unverified",
    });
    throw new Error("Missing admin provider registration");
  }
  const view = await admin.api(updates);
  assert.equal(view.truncated, false);
  assert.equal(view.targets.length, shared.targetId ? 1 : 0);
  if (!shared.targetId) {
    console.log("QUESTION No eligible remote admin family for weekly check");
    await record("stable-font-weekly", {
      ...context,
      saved: false,
      execution: "no-eligible-family",
    });
    throw new Error(
      "Weekly validation requires an actual provider registration",
    );
  }
  const [before] = view.targets;
  assert.equal(before.id, shared.targetId);
  assert(["fontsource", "google-fonts"].includes(shared.provider));
  assert.equal(before.provider, shared.provider);
  context.provider = before.provider;
  assert.deepEqual(before.configured, {
    enabled: true,
    normalUpdates: false,
    securityUpdates: false,
    pinned: false,
  });
  assert.equal(shared.type, "apply");
  await stage("stable-font-save");
  const enable = async () => {
    const { id } = before;
    const settings = {
      enabled: true,
      normalUpdates: true,
      securityUpdates: false,
    };
    const saved = await admin.api(updates, "PATCH", {
      id,
      ...settings,
      expectedRevision: before.revision,
      reason: "Verify weekly font updates",
    });
    assert.equal(saved.id, id);
    assert.equal(saved.revision, before.revision + 1);
    assert.deepEqual(saved.configured, { ...settings, pinned: false });
    const [live] = (await admin.api(updates)).targets;
    assert.equal(live.id, id);
    assert.deepEqual(live.configured, saved.configured);
    const eligible = rows(
      "SELECT id FROM font_update_targets WHERE enabled=1 AND normal_updates=1 AND pin_json IS NULL",
    );
    assert.deepEqual(
      eligible.map((row) => row.id),
      [id],
    );
    Object.assign(context, {
      saved: true,
      id,
      revision: saved.revision,
      normal: true,
      security: false,
    });
  };
  try {
    // Keep the real API and scheduler running. Stop socket activation too
    // on compact hosts, and restore both units even if the check fails.
    const socket = "latex-renderer-worker.socket";
    const units =
      show(socket, "ActiveState") === "active" ? [socket, worker] : [worker];
    ctl("start", worker);
    try {
      await stage("stable-font-worker-offline");
      ctl("stop", ...units);
      for (const unit of units)
        assert.equal(show(unit, "ActiveState"), "inactive");
      const failed = await monitor("offline", enable);
      for (const unit of units)
        assert.equal(show(unit, "ActiveState"), "inactive");
      const state = await (await installedController())("/v1/state");
      verifyControllerIdentity(state, target, slot);
      assert.deepEqual(state.refreshEvents.at(-1), event);
      assert.deepEqual(
        await registration(admin, shared.id, shared.provider),
        shared,
      );
      assert.equal(
        rows(
          "SELECT id FROM font_update_operations WHERE target_id=? AND type='automatic-apply'",
          shared.targetId,
        ).length,
        0,
      );
      context.offline = {
        ...failed,
        event,
        preserved: shared.sha256,
        stage: "before-admission",
      };
    } finally {
      ctl("start", ...units);
    }
    await stage("stable-font-weekly");
    const probe = await monitor("online", async () => {
      context.event = await scheduledRefresh(slot, target, show);
    });
    assert.notEqual(context.offline.request, probe.request);
    const checked = await outcome(admin, shared, context.event, probe);
    assert(
      [shared.original, probe.original].includes(context.offline.original),
    );
    const current = await (await installedController())("/v1/state");
    verifyControllerIdentity(current, target, slot);
    assert.deepEqual(current.refreshEvents.at(-1), context.event);
    if (personal) {
      assert(personal.targetId);
      assert.deepEqual(
        await registration(user, personal.id, "google-fonts"),
        personal,
      );
      const family = (await user.families()).items.find(
        (item) => item.id === personal.id,
      );
      assert.equal(family?.automaticActive, false);
      assert.equal(family.automaticReason, "disabled");
      assert.equal(
        rows(
          "SELECT o.id FROM font_update_operations o JOIN font_update_targets t ON t.id=o.target_id WHERE t.owner_user_id=? AND o.type='automatic-apply'",
          user.id,
        ).length,
        0,
      );
      const [targetRow] = rows(
        "SELECT revision,normal_updates FROM font_update_targets WHERE id=? AND owner_user_id=?",
        personal.targetId,
        user.id,
      );
      assert.equal(targetRow.normal_updates, 0);
      await user.api(
        updates,
        "PATCH",
        {
          id: personal.targetId,
          enabled: true,
          normalUpdates: true,
          securityUpdates: false,
          expectedRevision: targetRow.revision,
          reason: "Verify user cannot enable weekly updates",
        },
        403,
      );
      assert.deepEqual(
        rows(
          "SELECT revision,normal_updates FROM font_update_targets WHERE id=? AND owner_user_id=?",
          personal.targetId,
          user.id,
        ),
        [targetRow],
      );
      context.personal = {
        fontId: personal.id,
        preserved: personal.sha256,
        automaticOperations: 0,
        reason: family.automaticReason,
        writeDenied: true,
      };
    }
    await record("stable-font-weekly", { ...context, ...checked });
  } catch (error) {
    await record("stable-font-weekly", { ...context, execution: "unverified" });
    throw error;
  }
}
