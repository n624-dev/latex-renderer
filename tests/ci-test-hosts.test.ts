import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";

const pinnedBase =
  "ghcr.io/n624-dev/latex-renderer-texlive@sha256:" + "a".repeat(64);
const missingLayer =
  "failed to copy: httpReadSeeker: failed open: could not fetch content descriptor sha256:" +
  "b".repeat(64) +
  " (application/vnd.docker.image.rootfs.diff.tar.gzip) from remote: not found";

it.each([
  [pinnedBase, missingLayer, 3],
  [pinnedBase.replace("a".repeat(64), "c".repeat(64)), missingLayer, 1],
  [pinnedBase.replace(/@sha256:.*$/, ":latest"), missingLayer, 1],
  [pinnedBase, "manifest unknown", 1],
  [pinnedBase, "HTTP 404\n" + missingLayer, 1],
  [pinnedBase, "digest mismatch\n" + missingLayer, 1],
  [pinnedBase, "unauthorized\n" + missingLayer, 1],
  [
    pinnedBase,
    missingLayer.replace("rootfs.diff.tar.gzip", "manifest.v2+json"),
    1,
  ],
] as const)(
  "keeps the native Base pin and fails after bounded attempts for %s %s",
  (image, message, count) => {
    const preload = `
    import child from "node:child_process";
    import timers from "node:timers/promises";
    import {syncBuiltinESMExports} from "node:module";
    timers.setTimeout = async () => {};
    child.spawnSync = (program,args) => {
      console.log([program,...args].join(" "));
      return {status:1,stderr:process.env.FAILURE};
    };
    syncBuiltinESMExports();
  `;
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        "data:text/javascript," + encodeURIComponent(preload),
        "deploy/ci/retry-download.mjs",
        "docker",
        "pull",
        image,
      ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: "",
          FAILURE: message + "\n",
          CI_TRANSITION_BASE_DIGEST: "sha256:" + "a".repeat(64),
        },
        timeout: 5000,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    expect(result.status).toBe(1);
    expect(result.stdout).toBe(("docker pull " + image + "\n").repeat(count));
    expect(result.stderr.split(message)).toHaveLength(count + 1);
  },
);

function runContainerRestart(
  startResult: "timeout" | "success",
  exitCode = 130,
) {
  return spawnSync(
    "bash",
    [
      "-c",
      `
      docker() { echo "unbounded $1" >&3; exit 1; }
      sleep() { echo "unexpected boot retry" >&2; exit 1; }
      boot=1
      timeout() {
        echo "$1 $2 $3 $4" >&3
        shift 3
        case "$1 \${3:-}" in
          "start "*)
            if [[ "$START_RESULT" == timeout ]]; then return 124; fi
            boot=2
            ;;
          "exec uname") uname -m ;;
          "exec /usr/bin/env")
            [[ "$*" == *"/usr/bin/node /usr/local/lib/stage0-runuser.mjs" ]] || return 1
            echo "runuser check on boot $boot" >&3 ;;
          "exec /usr/bin/python3")
            if [[ "$*" == *"stage0-host-state.py"* ]]; then return 0; fi
            [[ "$*" == *"-I -B -S /usr/local/lib/stage0-transient.py" ]] || return 1
            echo "manifest check on boot $boot" >&3 ;;
          "exec findmnt") echo tmpfs ;;
          "exec systemctl")
            if [[ "\${*:4}" == "show --property=InvocationID --value stage0-record.service" ]]; then
              echo "invocation-$boot"
            fi
            ;;
          "inspect {{.State.Pid}}") echo 123 ;;
          "inspect {{.State.StartedAt}}") echo "2026-12-12T00:00:0\${boot}Z" ;;
          "inspect {{.State.ExitCode}}") echo "$EXIT_CODE" ;;
        esac
      }
      unset GITHUB_STEP_SUMMARY
      exec 3>&1
      source "$0"
      `,
      "deploy/ci/test-hosts/container-restart.sh",
      "test",
      `test@sha256:${"a".repeat(64)}`,
    ],
    {
      encoding: "utf8",
      timeout: 5000,
      env: {
        ...process.env,
        START_RESULT: startResult,
        EXIT_CODE: String(exitCode),
      },
    },
  );
}

it.skipIf(process.platform !== "linux")(
  "requires bounded Docker calls through test host startup, restart and cleanup",
  () => {
    const result = runContainerRestart("timeout");
    expect(result.status, result.stderr).toBe(124);
    const calls = result.stdout.trim().split("\n");
    for (const call of calls) {
      expect(call).toMatch(/^--kill-after=[1-9]\d*s [1-9]\d*s docker \w+$/);
    }
    expect(calls.map((call) => call.split(" ").at(-1))).toEqual(
      expect.arrayContaining([
        "build",
        "run",
        "exec",
        "inspect",
        "stop",
        "start",
        "logs",
        "rm",
        "volume",
        "image",
      ]),
    );
    const stop = calls.find((call) => call.endsWith(" docker stop"));
    expect(Number.parseInt(stop?.split(" ")[1] ?? "", 10)).toBeGreaterThan(30);
  },
);

it.skipIf(process.platform !== "linux").each([0, 137])(
  "rejects Docker exit code %i after stopping systemd",
  (exitCode) => {
    const result = runContainerRestart("success", exitCode);
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain(
      "systemd did not stop the container cleanly.",
    );
    expect(result.stdout).not.toContain("docker start");
  },
);

it.skipIf(process.platform !== "linux")(
  "recognizes a fresh boot when Docker reuses the host PID of PID 1",
  () => {
    const result = runContainerRestart("success");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).not.toContain("unbounded");
    expect(result.stdout).toContain("runuser check on boot 2");
    expect(result.stdout).toContain("manifest check on boot 2");
    expect(result.stdout).toContain(
      "2026-12-12T00:00:01Z/invocation-1 → 2026-12-12T00:00:02Z/invocation-2",
    );
  },
);

it("requires verification of the single archive created after recovery", async () => {
  const { verifyNewBackup } =
    await import("../deploy/ci/test-hosts/transition.mjs");
  const prior = { name: "before.tar.age" };
  const backup = { name: "after.tar.age" };
  const receipt = {
    archive: backup.name,
    verifiedAt: new Date(1000).toISOString(),
  };
  expect(() =>
    verifyNewBackup([prior], [prior, backup], 1000, receipt),
  ).not.toThrow();
  expect(() =>
    verifyNewBackup([prior], [prior], 1000, {
      ...receipt,
      archive: prior.name,
    }),
  ).toThrow();
  expect(() =>
    verifyNewBackup([prior], [prior, backup], 1000, {
      ...receipt,
      archive: prior.name,
    }),
  ).toThrow();
  expect(() => verifyNewBackup([prior], [backup], 1001, receipt)).toThrow();
});

it("accepts a verified advisory checkpoint or a newly recorded absence", async () => {
  const { verifyAdvisoryRefresh } =
    await import("../deploy/ci/test-hosts/transition.mjs");
  const at = (time: number) => new Date(time).toISOString();
  const digest = "sha256:" + "1".repeat(64);
  const securityCatalog = { commit: "0".repeat(40), digest };
  const published = {
    securityCatalog,
    securityCheck: { checkedAt: at(1500), checkpointDigest: digest },
  };
  // An unpublished catalog leaves the previous check time unchanged.
  const absent = {
    advisoryPublicationAbsentAt: 1500,
    securityCheck: { checkedAt: at(500) },
  };
  for (const state of [published, absent])
    expect(() => verifyAdvisoryRefresh(state, 1000, 2000)).not.toThrow();
  for (const state of [
    { ...absent, advisoryPublicationAbsentAt: 999 },
    { securityCheck: { checkedAt: at(1500) } },
    {
      securityCatalog: { commit: "0".repeat(40) },
      securityCheck: { checkedAt: at(1500) },
    },
    { securityCatalog, securityCheck: { checkpointDigest: digest } },
    {
      securityCatalog,
      securityCheck: { checkedAt: at(999), checkpointDigest: digest },
    },
  ])
    expect(() => verifyAdvisoryRefresh(state, 1000, 2000)).toThrow();
});

it("retries only exact exit-75 refusals through the shared deadline", async () => {
  const { retryHostJob } =
    await import("../deploy/ci/installed-update-apply.mjs");
  const lock = "Host operation in progress.";
  const job = "Wait for the current host job to finish.";
  const queued = "Wait for queued host jobs to finish.";
  const helper = "Wait for the Updater helper service to finish.";
  const unit =
    "Check latex-renderer-image-operation-watchdog.service before retrying.";
  const retry = "Retry sudo /usr/bin/n624-latex server update-preflight.";
  const busy = (stderr: string, status = 75) =>
    Object.assign(new Error("exit"), { status, stderr });
  let time = 0;
  const options = {
    now: () => time,
    wait: (ms: number) => {
      time += ms;
      return Promise.resolve();
    },
  };
  for (const detail of [
    lock,
    job,
    queued,
    helper,
    unit,
    "Wait for refresh, activation and maintenance to finish.",
    "Wait for a ready, idle controller.",
  ]) {
    for (const message of [
      `Update preflight unavailable. ${detail} ${retry}\n`,
      `Update preflight paused. ${detail} ${retry}\n`,
      `The earlier preflight is still paused (recorded phase: fenced). Maintenance fence files are present. Affected services may be stopped.\n${detail}\n${retry}\n`,
    ]) {
      const error = busy(message);
      const action = vi
        .fn()
        .mockImplementationOnce(() => {
          throw error;
        })
        .mockReturnValue("killed");
      expect(await retryHostJob(action, options)).toBe("killed");
      expect(action).toHaveBeenCalledTimes(2);
    }
  }
  const wrapped = `Update preflight unavailable. ${lock} ${retry}`;
  for (const error of [
    busy(wrapped, 1),
    busy(lock),
    busy(wrapped + "\nother failure"),
    busy("Update preflight paused. " + retry),
    busy(wrapped.replace(lock, "Controller readiness timed out.")),
  ]) {
    await expect(
      retryHostJob(() => {
        throw error;
      }, options),
    ).rejects.toBe(error);
  }
  expect(time).toBe(105_000);
  const recovery = { ...options, recovery: true };
  await expect(
    retryHostJob(() => {
      throw busy(wrapped);
    }, recovery),
  ).rejects.toThrow();
  await expect(
    retryHostJob(() => {
      throw busy(lock);
    }, recovery),
  ).rejects.toThrow();
  expect(time).toBe(225_000);
  await expect(
    retryHostJob(() => {
      time += 116_000;
      throw busy(wrapped);
    }, options),
  ).rejects.toThrow();
  expect(time).toBe(341_000);
});

it("accepts only a vanished renderer unit when stopping transient jobs", async () => {
  const { stopRendererUnits } =
    await import("../deploy/ci/predecessor-recovery.mjs");
  const unit = "latex-renderer-update-manager-restart-123.timer";
  const missing = {
    status: 5,
    stderr: `Failed to stop ${unit}: Unit ${unit} not loaded.\n`,
  };
  const stop = (error: unknown) =>
    stopRendererUnits(() => {
      throw error;
    }, "latex-renderer-*.timer");
  expect(() => stop(missing)).not.toThrow();
  for (const error of [
    { ...missing, stderr: "" },
    { ...missing, stderr: missing.stderr + "Failed to stop another unit" },
    { ...missing, signal: "SIGTERM" },
    { ...missing, stderr: "Access denied" },
  ])
    expect(() => stop(error)).toThrow();
});

it.each(["success", "stop", "timeout", "checkpoint", "expired"])(
  "drains database jobs and restores active triggers during idle backup (%s)",
  async (scenario) => {
    const { idleDatabase } =
      await import("../deploy/ci/test-hosts/transition.mjs");
    const reconcile = "latex-renderer-worker-reconcile.service";
    const worker = "latex-renderer-worker.service";
    const triggers = [
      "update-recovery-gc.timer",
      "image-refresh.timer",
      "update-refresh.timer",
      "image-operation-watchdog.timer",
      "worker-reconcile.timer",
      "cleanup.timer",
      "worker.socket",
      "api.socket",
      "api.service",
      "backup-control.socket",
    ].map((name) => "latex-renderer-" + name);
    const active = new Set(triggers);
    let queued = true,
      checkpoint = false;
    const run = (
      command: string,
      [verb, ...args]: string[],
      options: { timeout: number },
    ) => {
      expect(options.timeout).toBe(30_000);
      if (command === "/usr/sbin/runuser") {
        expect(active.size).toBe(0);
        if (scenario === "checkpoint") throw new Error("checkpoint failed");
        checkpoint = true;
      } else if (
        verb === "list-units" &&
        args.includes("latex-renderer-cleanup.timer")
      ) {
        return [...active]
          .filter((unit) => args.includes(unit))
          .map((unit) => unit + " loaded active waiting")
          .join("\n");
      } else if (verb === "show")
        return active.has(args.at(-1) ?? "") ? "active" : "inactive";
      else if (verb === "stop") {
        for (const unit of args) active.delete(unit);
        if (scenario === "stop") throw new Error("stop failed");
      } else if (verb === "start") {
        for (const unit of args) active.add(unit);
      } else if (verb === "list-jobs") {
        expect(args).toContain(reconcile);
        expect(active.has("latex-renderer-worker-reconcile.timer")).toBe(false);
        if (queued) return "123 " + reconcile + " start waiting";
      } else if (verb === "list-units") {
        expect(args).toContain("latex-renderer-cleanup.service");
        if (active.has(reconcile))
          return reconcile + " loaded activating start";
      }
      return "";
    };
    const wait = () => {
      if (queued) active.add(reconcile);
      else {
        active.delete(reconcile);
        active.add(worker);
      }
      queued = false;
      return Promise.resolve();
    };
    const work = (...args: Parameters<typeof run>) => {
      if (scenario === "expired" && checkpoint)
        throw new Error("no time left for work");
      return run(...args);
    };
    const idle = idleDatabase(work, {
      control: run,
      wait,
      limitMs: scenario === "timeout" ? 0 : 60_000,
    });
    if (scenario === "success" || scenario === "expired") {
      const resume = await idle;
      expect(checkpoint).toBe(true);
      expect(active.size).toBe(0);
      if (scenario === "expired") {
        const { withRestoration } =
          await import("../deploy/ci/host-maintenance.mjs");
        await expect(
          withRestoration(() => {
            throw new Error("backup timeout");
          }, resume),
        ).rejects.toThrow("backup timeout");
      } else resume();
    } else {
      await expect(idle).rejects.toThrow(
        scenario === "timeout"
          ? /Timed out.*worker-reconcile/
          : scenario + " failed",
      );
    }
    expect(active).toEqual(new Set(triggers));
  },
);

it("compares installed definitions and live renderer instances across package installation", async () => {
  const { rendererUnits } =
    await import("../deploy/ci/test-hosts/transition.mjs");
  const inventory = (id: string) =>
    rendererUnits((_cmd: string, verb: string, ...args: string[]) => {
      if (verb === "list-unit-files")
        return [
          "update-manager.service",
          "image-manager.service",
          "backup.timer",
          "update-refresh.timer",
          "status@.service",
        ]
          .map((unit) => "latex-renderer-" + unit + " enabled")
          .join("\n");
      if (verb === "list-units")
        return (
          "latex-renderer-status@1.service loaded active running\n" +
          "latex-renderer-output-quota@5-10-994.service loaded inactive dead"
        );
      expect(args).toEqual(
        expect.arrayContaining([
          "latex-renderer-status@1.service",
          "latex-renderer-backup.timer",
          "latex-renderer-image-manager.service",
        ]),
      );
      expect(args).not.toContain("latex-renderer-status@.service");
      expect(args.join(" ")).not.toContain("output-quota@");
      expect(args.join(" ")).toContain("InvocationID");
      return (
        "Id=latex-renderer-image-manager.service\nActiveState=active\nInvocationID=" +
        id
      );
    });
  expect(inventory("a")).not.toEqual(inventory("b"));
});

it("installs the baseline before compact reconciliation and reloads both barriers before resuming", () => {
  const driver = readFileSync("deploy/ci/update-e2e.mjs", "utf8");
  const order = [
    "latex-renderer-updater-activate.service.d",
    "latex-renderer-update-manager-restart-.service.d",
    'run("/usr/bin/systemctl", ["daemon-reload"])',
    "return resumeTransition(",
    "await deploy(",
    'transitionHost && process.env.TRANSITION_MODE === "compact"',
    'RENDERER_RUNTIME_MODE: "compact"',
    "/opt/latex-renderer/current/deploy/scripts/http-services.mjs",
    "await compactControllerReady()",
    "return pauseTransition(",
  ];
  let previous = -1;
  for (const step of order) {
    const index = driver.indexOf(step);
    expect(index, step).toBeGreaterThan(previous);
    previous = index;
  }
});

it("requires a terminal failure from the same refresh invocation and operation", async () => {
  const { failedRefresh } =
    await import("../deploy/ci/test-hosts/transition.mjs");
  const id = "imgop_1100_test";
  const invocation = "a".repeat(32);
  const error = "Advisory catalog unavailable (HTTP 503)";
  const op = {
    id,
    type: "refresh",
    status: "failed",
    error,
    startedAt: new Date(1100).toISOString(),
    finishedAt: new Date(1900).toISOString(),
  };
  const journal =
    JSON.stringify({
      event: "image_refresh.status",
      operationId: id,
      status: "failed",
    }) +
    "\nError: " +
    error;
  const check = (changes = {}, log = journal, prior = "previous") =>
    failedRefresh(
      prior,
      1000,
      2000,
      (path: string) =>
        Promise.resolve(
          path.endsWith("/state.json")
            ? { lastOperationId: id, lastApplyError: error }
            : { ...op, ...changes },
        ),
      (cmd: string, ...args: string[]) => {
        if (cmd === "/usr/bin/systemctl") return invocation;
        expect(args).toContain("_SYSTEMD_INVOCATION_ID=" + invocation);
        expect(args).toContain(
          "_SYSTEMD_UNIT=latex-renderer-image-refresh.service",
        );
        return log;
      },
    );
  expect(await check()).toEqual({ since: 1100, until: 1900, message: error });
  for (const change of [
    { status: "running" },
    { status: "succeeded" },
    { type: "apply" },
    { id: "other" },
    { startedAt: new Date(999).toISOString() },
    { finishedAt: new Date(2001).toISOString() },
    { finishedAt: null },
    { error: "local failure" },
  ])
    expect(await check(change)).toBeUndefined();
  for (const log of [
    "",
    journal.replace(id, "other"),
    journal.replace("failed", "running"),
    journal.replace(error, "local process failure"),
  ])
    expect(await check({}, log)).toBeUndefined();
  expect(await check({}, journal, id)).toBeUndefined();
});

it("waits only for outer lock acquisition with a separate timeout status", () => {
  const source = readFileSync("deploy/ci/test-hosts/transition.mjs", "utf8");
  const probe = source.slice(
    source.indexOf('await stage("lock-contention")'),
    source.indexOf("return before;"),
  );
  expect(probe).toMatch(
    /"--timeout",\s*"120",\s*"--conflict-exit-code",\s*"200"/,
  );
  expect(probe).not.toContain("--nonblock");
  expect(probe).toContain("assert.equal(busy.status, 75)");
});

it("retains the failed idle checkpoint and the failed trigger restoration", async () => {
  const { idleDatabase } =
    await import("../deploy/ci/test-hosts/transition.mjs");
  const errors = [new Error("checkpoint"), new Error("restore")] as const;
  const run = (command: string, [verb, ...args]: string[]) => {
    if (command.endsWith("runuser")) throw errors[0];
    if (verb === "start") throw errors[1];
    if (verb === "show")
      return args.at(-1)?.endsWith("backup-control.socket")
        ? "active"
        : "inactive";
    return "";
  };
  await expect(idleDatabase(run, { control: run })).rejects.toMatchObject({
    name: "AggregateError",
    errors,
  });
});

it("reports lock contention on the first restore without reading or retrying an absent inventory", async () => {
  const { restoreInitialInventory } =
    await import("../deploy/ci/host-runtime.mjs");
  const failure = Object.assign(new Error("restore failed"), { status: 75 });
  const run = vi.fn(() => {
    throw failure;
  });
  expect(() => restoreInitialInventory(run, ["--wait"])).toThrow(
    /mutation\.lock.*75/,
  );
  expect(run).toHaveBeenCalledExactlyOnceWith("/usr/bin/systemd-run", [
    "--wait",
  ]);
  failure.status = 77;
  expect(() => restoreInitialInventory(run, [])).toThrow(failure);
  expect(run).toHaveBeenCalledTimes(2);
});

function maintenanceHost(initial: string[]) {
  const active = new Set(initial);
  const disabled = new Set<string>();
  const gc = "latex-renderer-update-recovery-gc.service";
  let now = 0;
  let heldUntil = 0;
  let queued: string | undefined;
  const run = (_cmd: string, [verb, ...args]: string[]) => {
    if (verb === "list-jobs") {
      expect(args).toContain(gc);
      if (queued) {
        const name = queued;
        queued = undefined;
        active.add(name);
        if (args.includes(name)) return "41 " + name + " start waiting";
      }
      return now < heldUntil && now === 0 ? "42 " + gc + " start waiting" : "";
    }
    if (verb === "list-units") {
      if (args.includes(gc))
        return now < heldUntil ? gc + " loaded activating start" : "";
      return [...active]
        .filter((unit) => args.includes(unit))
        .map((unit) => unit + " loaded active waiting")
        .join("\n");
    }
    if (verb === "daemon-reload") return "";
    if (verb === "show" && args.includes("--property=ActiveState"))
      return active.has(args[0] ?? "") ? "active" : "inactive";
    if (verb === "show")
      return disabled.has(args.at(-1) ?? "") ? "disabled" : "enabled";
    if (verb !== "start" && verb !== "stop")
      throw new Error("Unexpected change to unit enablement");
    for (const unit of args) {
      expect(unit).toMatch(/\.(timer|path)$/);
      if (verb === "stop") active.delete(unit);
      else active.add(unit);
    }
    return "";
  };
  return {
    run,
    active,
    disabled,
    queue: (name: string) => {
      queued = name;
    },
    hold: (ms: number) => {
      heldUntil = now + ms;
    },
    clock: {
      now: () => now,
      wait: (ms: number) => {
        now += ms;
        return Promise.resolve();
      },
    },
  };
}

it("drains a queued lock holder after each deployment and restores only the installed triggers", async () => {
  const { maintenancePause, withRestoration } =
    await import("../deploy/ci/host-maintenance.mjs");
  const legacy = [
    "update-refresh",
    "image-refresh",
    "image-operation-watchdog",
    "image-log-cleanup",
  ].map((name) => "latex-renderer-" + name + ".timer");
  const gc = "latex-renderer-update-recovery-gc.timer";
  const idle = [
    "latex-renderer-engine-idle.timer",
    "latex-renderer-worker-reconcile.timer",
  ];
  const current = [
    ...legacy,
    gc,
    ...idle,
    "latex-renderer-host-runtime-refresh.path",
  ];
  const host = maintenanceHost(legacy);
  const pause = maintenancePause(host.run, host.clock);
  const action = vi.fn(async () => {
    await pause.deployed();
    expect(host.active.size).toBe(0);
    for (const unit of current) host.active.add(unit);
    host.queue("latex-renderer-host-runtime-refresh.timer");
    host.hold(25_000);
    await pause.deployed(true);
    expect(host.clock.now()).toBe(25_000);
    expect(host.active.size).toBe(0);
    pause.resume();
    expect(host.active).toContain(gc);
    expect(host.active).toContain("latex-renderer-update-refresh.timer");
    host.hold(500);
    await pause.pause();
    expect(host.clock.now()).toBe(25_500);
    expect(host.active.size).toBe(0);
    pause.resumeIdle();
    expect(host.active).toEqual(new Set(idle));
    await pause.pause();
    throw new Error("product failure");
  });
  await expect(withRestoration(action, pause.resume)).rejects.toThrow(
    "product failure",
  );
  expect(action).toHaveBeenCalledOnce();
  expect(host.active).toEqual(
    new Set([...current, "latex-renderer-host-runtime-refresh.timer"]),
  );
  await pause.pause();
  const { restorePredecessorUnits } =
    await import("../deploy/ci/predecessor-recovery.mjs");
  const socket = "latex-renderer-backup-control.socket";
  const activeUnits = [...legacy, socket];
  pause.restoreFrom(activeUnits);
  let listening = false;
  restorePredecessorUnits(
    { activeUnits },
    (_cmd: string, [verb, ...args]: string[]) => {
      if (verb === "list-units")
        return [...host.active, ...(listening ? [socket] : [])].join("\n");
      expect(host.active.size).toBe(0);
      expect(args).toEqual([socket]);
      listening = true;
      return "";
    },
    pause,
  );
  expect(host.active).toEqual(new Set(legacy));
  host.disabled.add(legacy[0] ?? "");
  await expect(pause.deployed()).rejects.toThrow(/update-refresh/);
  host.disabled.clear();
  await expect(pause.deployed(true)).rejects.toThrow(/update-recovery-gc/);
  const skipped = maintenancePause((cmd: string, args: string[]) =>
    args[0] === "start" ? "" : host.run(cmd, args),
  );
  await skipped.pause();
  expect(() => skipped.resume()).toThrow(/Failed to restore.*update-refresh/);
});

it("names the remaining lock holder at the deadline and never starts the protected step", async () => {
  const { maintenancePause, withRestoration } =
    await import("../deploy/ci/host-maintenance.mjs");
  const initial = [
    "latex-renderer-cleanup.timer",
    "latex-renderer-cleanup-follow-up.timer",
  ];
  const host = maintenanceHost(initial);
  host.hold(26_000);
  const pause = maintenancePause(host.run, { ...host.clock, limitMs: 25_010 });
  const step = vi.fn();
  await expect(
    withRestoration(async () => {
      await pause.pause();
      step();
    }, pause.resume),
  ).rejects.toThrow(/Timed out.*update-recovery-gc.service.*activating/);
  expect(step).not.toHaveBeenCalled();
  expect(host.clock.now()).toBe(25_010);
  expect(host.active).toEqual(new Set(initial));
});

it.each(["normal", "restart", "install", "probe"])(
  "checks live timers across APT and lock refusal (%s)",
  async (fault) => {
    const { maintenancePause } =
      await import("../deploy/ci/host-maintenance.mjs");
    const { verifyPassiveInstall } =
      await import("../deploy/ci/test-hosts/transition.mjs");
    const root = mkdtempSync(join(tmpdir(), "passive-install-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const refresh = [
      "latex-renderer-image-refresh.timer",
      "latex-renderer-update-refresh.timer",
    ] as const;
    const initial = [
      ...refresh,
      "latex-renderer-worker-reconcile.timer",
      "latex-renderer-engine-idle.timer",
      "latex-renderer-update-recovery-gc.timer",
    ];
    const host = maintenanceHost(initial);
    const pause = maintenancePause(host.run, { ...host.clock, root });
    let invocation = 0;
    const capture = () => ({ invocation, units: [...host.active] });
    const dropIn = (unit: string) => join(root, unit + ".d/90-ci-cutover.conf");
    const tick = (phase: string) => {
      if (fault === "normal") expect(host.active).toEqual(new Set(refresh));
      for (const unit of host.active) {
        if (!existsSync(dropIn(unit))) invocation++;
        else
          expect(readFileSync(dropIn(unit), "utf8")).toContain(
            "OnCalendar=\nOnActiveSec=1d\nPersistent=false",
          );
      }
      if (fault === "restart") invocation++;
      if (fault === phase)
        host.active.delete(refresh[phase === "install" ? 0 : 1]);
    };
    const probe = vi.fn(() => tick("probe"));
    const check = verifyPassiveInstall(
      pause,
      capture,
      () => tick("install"),
      probe,
    );
    if (fault === "normal") await check;
    else await expect(check).rejects.toThrow(/deep-equal/);
    expect(probe).toHaveBeenCalledTimes(
      fault === "normal" || fault === "probe" ? 1 : 0,
    );
    expect(host.active).toEqual(new Set(initial));
    for (const unit of refresh) expect(existsSync(dropIn(unit))).toBe(false);
  },
);

it.each(["start", "verification"])(
  "keeps stopped timers for outer cleanup after failed %s",
  async (failure) => {
    const { maintenancePause, withRestoration } =
      await import("../deploy/ci/host-maintenance.mjs");
    const timers = [
      "latex-renderer-engine-idle.timer",
      "latex-renderer-cleanup.timer",
    ];
    const host = maintenanceHost(timers);
    let starts = 0;
    const pause = maintenancePause((cmd: string, args: string[]) => {
      if (args[0] === "start" && ++starts === 1) {
        if (failure === "start") throw new Error("start failed");
        return "";
      }
      return host.run(cmd, args);
    });
    await expect(
      withRestoration(async () => {
        await pause.pause();
        pause.resumeIdle();
      }, pause.resume),
    ).rejects.toThrow(
      failure === "start" ? "start failed" : "Failed to restore",
    );
    expect(host.active).toEqual(new Set(timers));
    expect(starts).toBe(2);
  },
);

it.skipIf(process.platform !== "linux")(
  "fits provisioning, two Apply operations and both restarts inside the transition job",
  async () => {
    const { parse } = await import("yaml");
    const {
      jobs: { transition },
    } = parse(
      readFileSync(".github/workflows/installed-transition.yml", "utf8"),
    ) as {
      jobs: {
        transition: {
          "timeout-minutes": number;
          steps: { run?: string; "timeout-minutes"?: number }[];
        };
      };
    };
    const step = transition.steps.find(({ run }) =>
      run?.includes("container-restart.sh"),
    );
    const wrapper = step?.run?.match(/--kill-after=(\d+)s (\d+)m/);
    if (!wrapper) throw new Error("Missing transition timeout");
    const result = spawnSync(
      "bash",
      [
        "-euc",
        `
    name=fixture mode=compact label=ubuntu CI_ARCHITECTURE=amd64 RUNNER_TEMP=/tmp
    RELEASE_TAG=v1 SOURCE_COMMIT=fake GITHUB_WORKFLOW_REF=release fixture_dir=.
    wait_for_boot() { echo boot; }
    guest() { if [[ $1 == dpkg ]]; then echo amd64; fi; }
    restart_host() { echo restart; }
    jq() { :; }
    copy_evidence() { :; }
    run_docker() {
      if [[ $* == *--workdir* ]]; then
        echo "$stage \${1%s} $*"
        SECONDS=$((SECONDS + \${1%s}))
      fi
    }
    source deploy/ci/test-hosts/transition-container.sh
  `,
      ],
      { encoding: "utf8", timeout: 5000 },
    );
    expect(result.status, result.stderr).toBe(0);
    const calls = result.stdout.trim().split("\n");
    expect(calls.map((line) => line.split(" ")[0])).toEqual([
      "provision",
      "pause",
      "restart",
      "apply",
      "restart",
      "recovered",
    ]);
    let seconds = 0;
    for (const line of calls) {
      if (line === "restart") continue;
      const [stage, value] = line.split(" ");
      const limit = Number(value);
      seconds += limit;
      if (stage === "provision") {
        // Two 30-minute transfers, two installs, Docker index and rootless setup.
        expect(limit).toBeGreaterThan((2 * 30 + 4 * 10) * 60);
      } else {
        if (stage !== "recovered") expect(limit).toBeGreaterThan(80 * 60);
        expect(line).toContain(`TRANSITION_PHASE_SECONDS=${limit}`);
      }
    }
    // Build, copy, three boots and two restarts before failure collection.
    expect(Number(wrapper[2]) * 60 - seconds).toBeGreaterThanOrEqual(40 * 60);
    expect(Number(wrapper[1])).toBeGreaterThan(2 * 10 + 2 * 15 + 3 * 10);
    const stepMinutes = step?.["timeout-minutes"] ?? 0;
    expect(stepMinutes * 60).toBeGreaterThan(
      Number(wrapper[2]) * 60 + Number(wrapper[1]),
    );
    expect(transition["timeout-minutes"] - stepMinutes).toBeGreaterThanOrEqual(
      20,
    );
    expect(transition["timeout-minutes"]).toBeLessThanOrEqual(360);
  },
);

it("budgets for the separate container and VM reboot checks", async () => {
  const { parse } = await import("yaml");
  const { jobs } = parse(
    readFileSync(".github/workflows/test-host-hardening.yml", "utf8"),
  ) as {
    jobs: Record<string, { "timeout-minutes": number }>;
  };
  // Build, two boots, restart, transient check and cleanup.
  expect(jobs["systemd-container"]?.["timeout-minutes"]).toBeGreaterThan(
    (360 + 2 * 150 + 85 + 60) / 60 + 5,
  );
  // Three image fetch attempts, initial SSH, four boots and three preflight commands.
  expect(jobs["kvm-reboot"]?.["timeout-minutes"]).toBeGreaterThan(
    (3 * 180 + 8 * 150) / 60 + 5,
  );
});
