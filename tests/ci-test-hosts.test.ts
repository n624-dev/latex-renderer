import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";

it.skipIf(process.platform !== "linux")(
  "requires bounded Docker calls through test host startup, restart and cleanup",
  () => {
    const result = spawnSync(
      "bash",
      [
        "-c",
        `
        docker() { echo "unbounded $1" >&3; exit 1; }
        timeout() {
          echo "$1 $2 $3 $4" >&3
          shift 3
          case "$1 \${3:-}" in
            "start "*) return 124 ;;
            "exec uname") uname -m ;;
            "exec findmnt") echo tmpfs ;;
            "inspect {{.State.Pid}}") echo 123 ;;
            "inspect {{.State.ExitCode}}") echo 0 ;;
          esac
        }
        exec 3>&1
        source "$0"
        `,
        "deploy/ci/test-hosts/container-restart.sh",
        "test",
        `test@sha256:${"a".repeat(64)}`,
      ],
      { encoding: "utf8", timeout: 5000 },
    );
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
