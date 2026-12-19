import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";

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
