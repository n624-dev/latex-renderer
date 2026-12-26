import assert from "node:assert/strict";
import { mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";

const maintenance = [
  "update-recovery-gc",
  "cleanup",
  "image-refresh",
  "update-refresh",
  "image-operation-watchdog",
  "image-log-cleanup",
  "backup",
  "audit-export",
  "host-runtime-refresh",
  "worker-reconcile",
  "engine-idle",
  "lan-renew",
  "public-mcp-gateway-backup",
];
const refreshTimers = ["image", "update"].map(
  (name) => `latex-renderer-${name}-refresh.timer`,
);
const triggers = [
  ...maintenance.map((name) => `latex-renderer-${name}.timer`),
  "latex-renderer-cleanup-follow-up.timer",
  "latex-renderer-host-runtime-refresh.path",
];
const jobs = [
  ...maintenance.map((name) => `latex-renderer-${name}.service`),
  "latex-renderer-backup-control@*.service",
  "latex-renderer-backup-verify.service",
  "latex-renderer-sqlite-wal-reader.service",
];

export async function withRestoration(action, restore) {
  let failure;
  try {
    return await action();
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    restoreHost(restore, failure);
  }
}

export function restoreHost(restore, failure) {
  try {
    restore();
  } catch (error) {
    if (!failure) throw error;
    throw new AggregateError(
      [failure, error],
      "Host test and restoration both failed",
      { cause: error },
    );
  }
}

export function maintenancePause(
  run,
  {
    root = "/run/systemd/system",
    // An image check that just started can download and verify the TeX image.
    limitMs = 600_000,
    now = () => performance.now(),
    wait = (ms) => delay(ms),
  } = {},
) {
  const ctl = (...args) =>
    run("/usr/bin/systemctl", args, {
      timeout: 30_000,
      stdio: "pipe",
      encoding: "utf8",
    }).trim();
  const stopped = new Set();
  const stop = (units, restore = units) => {
    if (!units.length) return;
    for (const unit of restore) stopped.add(unit);
    ctl("stop", ...units);
  };
  const activeTriggers = () =>
    ctl(
      "list-units",
      "--plain",
      "--no-legend",
      "--no-pager",
      "--state=active,activating",
      ...triggers,
    )
      .split("\n")
      .filter(Boolean)
      .map((line) => line.trim().split(/\s+/, 1)[0]);
  const resume = (units = [...stopped]) => {
    if (!units.length) return;
    ctl("start", ...units);
    const expected = units.filter((unit) => triggers.includes(unit));
    if (expected.length) {
      const active = activeTriggers();
      for (const unit of expected)
        assert(active.includes(unit), `Failed to restore ${unit}`);
    }
    for (const unit of units) stopped.delete(unit);
  };
  const resumeIdle = () =>
    resume(
      [...stopped].filter((unit) =>
        /^latex-renderer-(engine-idle|worker-reconcile)\.timer$/.test(unit),
      ),
    );

  // Discover again after each deployment. Older releases lack some triggers,
  // and a deployment can enable new ones while the others are still stopped.
  async function pause(required = []) {
    let active = activeTriggers();
    for (const name of required) {
      const timer = `latex-renderer-${name}.timer`;
      assert(active.includes(timer), `Deployment did not start ${timer}`);
      assert.equal(
        ctl("show", "-p", "UnitFileState", "--value", timer),
        "enabled",
        timer,
      );
    }
    // A queued start can still show an inactive service when the timer stops.
    const deadline = now() + limitMs;
    for (;;) {
      stop(active);
      const busy =
        ctl("list-jobs", "--no-legend", "--no-pager", ...jobs, ...triggers) ||
        ctl(
          "list-units",
          "--plain",
          "--no-legend",
          "--no-pager",
          "--state=active,activating,deactivating,reloading",
          ...jobs,
        );
      active = activeTriggers();
      if (!busy && !active.length) return;
      const remaining = deadline - now();
      assert(
        remaining > 0,
        `Timed out waiting for host maintenance: ${busy || active.join(", ")}`,
      );
      if (!active.length) await wait(Math.min(250, remaining));
    }
  }
  const deployed = (candidate = false) =>
    pause([
      "update-refresh",
      "image-refresh",
      "image-operation-watchdog",
      "image-log-cleanup",
      ...(candidate ? ["update-recovery-gc"] : []),
    ]);
  // Once the systemd tree is replaced, only predecessor triggers may return.
  function restoreFrom(activeUnits) {
    stopped.clear();
    for (const unit of activeUnits)
      if (triggers.includes(unit)) stopped.add(unit);
  }
  function withRefresh(action) {
    for (const timer of refreshTimers)
      assert(stopped.has(timer), `Refresh timer was not active: ${timer}`);
    return withDeferredRefresh(ctl, action, root);
  }
  return {
    pause,
    deployed,
    resume,
    resumeIdle,
    stop,
    restoreFrom,
    withRefresh,
    paused: (unit) => stopped.has(unit),
  };
}

// Keep the real timers active without firing missed calendar events.
async function withDeferredRefresh(run, action, root) {
  const files = [];
  const check = (unit, expected) => {
    const state = run("show", unit, "--property=ActiveState", "--value").trim();
    assert.equal(state, expected, `${unit} was ${state}, expected ${expected}`);
  };
  return withRestoration(
    async () => {
      for (const timer of refreshTimers) {
        check(timer, "inactive");
        const directory = join(root, timer + ".d");
        mkdirSync(directory, { recursive: true });
        const path = join(directory, "90-ci-cutover.conf");
        writeFileSync(
          path,
          "[Timer]\nOnCalendar=\nOnActiveSec=1d\nPersistent=false\n",
          { flag: "wx" },
        );
        files.push(path);
      }
      run("daemon-reload");
      run("start", ...refreshTimers);
      for (const timer of refreshTimers) check(timer, "active");
      const result = await action(check);
      for (const timer of refreshTimers) check(timer, "active");
      return result;
    },
    () => {
      try {
        if (files.length === refreshTimers.length)
          run("stop", ...refreshTimers);
      } finally {
        for (const path of files) unlinkSync(path);
        if (files.length) run("daemon-reload");
      }
    },
  );
}

export function verifyRefreshCutover(
  run,
  reconcile,
  root = "/run/systemd/system",
) {
  return withDeferredRefresh(
    run,
    async (check) => {
      let checked = false;
      await reconcile((...args) => {
        const result = run(...args);
        if (
          args[0] === "stop" &&
          args.at(-1) === "latex-renderer-internal-api.socket"
        ) {
          for (const timer of refreshTimers) check(timer, "inactive");
          for (const suffix of ["socket", "service"])
            check(`latex-renderer-standalone-gateway.${suffix}`, "inactive");
          checked = true;
        }
        return result;
      });
      assert(checked, "Backend cutover was not observed");
    },
    root,
  );
}
