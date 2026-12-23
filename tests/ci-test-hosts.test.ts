import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";

function runContainerRestart(startResult: "timeout" | "success", exitCode = 130) {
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
      env: { ...process.env, START_RESULT: startResult, EXIT_CODE: String(exitCode) },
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
    expect(result.stderr).toContain("systemd did not stop the container cleanly.");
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
  const { verifyNewBackup } = await import("../deploy/ci/test-hosts/transition.mjs");
  const prior = { name: "before.tar.age" };
  const backup = { name: "after.tar.age" };
  const receipt = { archive: backup.name, verifiedAt: new Date(1000).toISOString() };
  expect(() => verifyNewBackup([prior], [prior, backup], 1000, receipt)).not.toThrow();
  expect(() => verifyNewBackup([prior], [prior], 1000, { ...receipt, archive: prior.name })).toThrow();
  expect(() => verifyNewBackup([prior], [prior, backup], 1000, { ...receipt, archive: prior.name })).toThrow();
  expect(() => verifyNewBackup([prior], [backup], 1001, receipt)).toThrow();
});

it("accepts a verified advisory checkpoint or a newly recorded absence", async () => {
  const { verifyAdvisoryRefresh } = await import("../deploy/ci/test-hosts/transition.mjs");
  const at = (time: number) => new Date(time).toISOString();
  const digest = "sha256:" + "1".repeat(64);
  const securityCatalog = { commit: "0".repeat(40), digest };
  const published = { securityCatalog, securityCheck: { checkedAt: at(1500), checkpointDigest: digest } };
  // An unpublished catalog leaves the previous check time unchanged.
  const absent = { advisoryPublicationAbsentAt: 1500, securityCheck: { checkedAt: at(500) } };
  for (const state of [published, absent])
    expect(() => verifyAdvisoryRefresh(state, 1000, 2000)).not.toThrow();
  for (const state of [
    { ...absent, advisoryPublicationAbsentAt: 999 },
    { securityCheck: { checkedAt: at(1500) } },
    { securityCatalog: { commit: "0".repeat(40) }, securityCheck: { checkedAt: at(1500) } },
    { securityCatalog, securityCheck: { checkpointDigest: digest } },
    { securityCatalog, securityCheck: { checkedAt: at(999), checkpointDigest: digest } },
  ]) expect(() => verifyAdvisoryRefresh(state, 1000, 2000)).toThrow();
});

it("repeats only a busy host command for a bounded time", async () => {
  const { retryBusy } = await import("../deploy/ci/test-hosts/transition.mjs");
  const wait = vi.fn(() => Promise.resolve());
  const fail = (status: number) => Object.assign(new Error("exit"), { status });
  const action = vi.fn().mockImplementationOnce(() => { throw fail(75); }).mockReturnValue("ready");
  expect(await retryBusy(action, { wait })).toBe("ready");
  expect(wait).toHaveBeenCalledTimes(1);
  await expect(retryBusy(() => { throw fail(75); }, { attempts: 3, wait })).rejects.toMatchObject({ status: 75 });
  expect(wait).toHaveBeenCalledTimes(3);
  await expect(retryBusy(() => { throw fail(1); }, { wait })).rejects.toMatchObject({ status: 1 });
  expect(wait).toHaveBeenCalledTimes(3);
});

it("retries preflight only on the specific host job refusal and stops at the deadline", async () => {
  const { retryHostJob } = await import("../deploy/ci/test-hosts/transition.mjs");
  const busy = Object.assign(new Error("busy"), {
    status: 75,
    stderr: "Update preflight unavailable. Wait for the current host job to finish. Retry sudo /usr/bin/n624-latex server update-preflight.\n",
  });
  let time = 0;
  const options = { now: () => time, wait: (ms: number) => { time += ms; return Promise.resolve(); } };
  const action = vi.fn().mockImplementationOnce(() => { throw busy; }).mockReturnValue("killed");
  expect(await retryHostJob(action, options)).toBe("killed");
  expect(time).toBe(5000);
  for (const failure of [{ status: 1, stderr: busy.stderr }, { status: 75, stderr: "Host operation in progress." },
    { status: 75, stderr: busy.stderr + "other failure" }]) {
    const error = Object.assign(new Error("preflight"), failure);
    await expect(retryHostJob(() => { throw error; }, options)).rejects.toBe(error);
    expect(time).toBe(5000);
  }
  await expect(retryHostJob(() => { throw busy; }, options)).rejects.toBe(busy);
  expect(time).toBe(125_000);
});

it("accepts only a vanished renderer unit when stopping transient jobs", async () => {
  const { stopRendererUnits } = await import("../deploy/ci/predecessor-recovery.mjs");
  const unit = "latex-renderer-update-manager-restart-123.timer";
  const missing = { status: 5, stderr: `Failed to stop ${unit}: Unit ${unit} not loaded.\n` };
  const stop = (error: unknown) => stopRendererUnits(() => { throw error; }, "latex-renderer-*.timer");
  expect(() => stop(missing)).not.toThrow();
  for (const error of [{ ...missing, stderr: "" }, { ...missing, stderr: missing.stderr + "Failed to stop another unit" },
    { ...missing, signal: "SIGTERM" }, { ...missing, stderr: "Access denied" }])
    expect(() => stop(error)).toThrow();
});

it.each(["success", "stop", "timeout", "checkpoint"])(
  "drains database jobs and restores active triggers during idle backup (%s)",
  async (scenario) => {
    const { idleDatabase } = await import("../deploy/ci/test-hosts/transition.mjs");
    const reconcile = "latex-renderer-worker-reconcile.service";
    const worker = "latex-renderer-worker.service";
    const triggers = ["worker-reconcile.timer", "cleanup.timer", "worker.socket", "api.socket", "backup-control.socket"]
      .map((name) => "latex-renderer-" + name);
    const active = new Set(triggers);
    let queued = true, checkpoint = false;
    const run = (command: string, [verb, ...args]: string[], options: { timeout: number }) => {
      expect(options.timeout).toBeGreaterThan(0);
      if (command === "/usr/sbin/runuser") {
        expect(active.size).toBe(0);
        if (scenario === "checkpoint") throw new Error("checkpoint failed");
        checkpoint = true;
      } else if (verb === "show") return active.has(args.at(-1) ?? "") ? "active" : "inactive";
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
        if (active.has(reconcile)) return reconcile + " loaded activating start";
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
    const idle = idleDatabase(run, { wait, limitMs: scenario === "timeout" ? 0 : 60_000 });
    if (scenario === "success") {
      const resume = await idle;
      expect(checkpoint).toBe(true);
      expect(active.size).toBe(0);
      resume();
    } else {
      await expect(idle).rejects.toThrow(scenario === "timeout" ? /Timed out.*worker-reconcile/ : scenario + " failed");
    }
    expect(active).toEqual(new Set(triggers));
  },
);

it("compares installed definitions and live renderer instances across package installation", async () => {
  const { rendererUnits } = await import("../deploy/ci/test-hosts/transition.mjs");
  const inventory = (id: string) => rendererUnits((_cmd: string, verb: string, ...args: string[]) => {
    if (verb === "list-unit-files")
      return ["update-manager.service", "image-manager.service", "backup.timer", "update-refresh.timer",
        "status@.service"].map((unit) => "latex-renderer-" + unit + " enabled").join("\n");
    if (verb === "list-units") return "latex-renderer-status@1.service loaded active running\n" +
      "latex-renderer-output-quota@5-10-994.service loaded inactive dead";
    expect(args).toEqual(expect.arrayContaining(["latex-renderer-status@1.service",
      "latex-renderer-backup.timer", "latex-renderer-image-manager.service"]));
    expect(args).not.toContain("latex-renderer-status@.service");
    expect(args.join(" ")).not.toContain("output-quota@");
    expect(args.join(" ")).toContain("InvocationID");
    return "Id=latex-renderer-image-manager.service\nActiveState=active\nInvocationID=" + id;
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
