import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import { randomInt } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { vi } from "vitest";
import { fixtureCommandTimeout } from "./fixture-timeout.js";

// These services validate a nonzero port. Keep adjacent ports available for
// HTTP and HTTPS, below the ephemeral range used by CI.
export async function startFixtureServer(
  launch: (port: number) => ChildProcess,
  ready: string | { pidFile: string },
  firstPort?: number,
) {
  const deadline = performance.now() + fixtureCommandTimeout;
  for (;;) {
    const port = firstPort ?? randomInt(16_000, 30_000);
    firstPort = undefined;
    const child = launch(port);
    let stdout = "",
      stderr = "",
      closed = false;
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    const output = () => stdout + stderr;
    const isClosed = () => closed;
    child.once("close", () => {
      closed = true;
    });
    child.once("error", (error) => {
      stderr += error.message;
    });
    try {
      await vi.waitUntil(
        () => {
          if (isClosed()) return true;
          if (typeof ready === "string") return stdout.includes(ready);
          try {
            return Number(readFileSync(ready.pidFile, "utf8")) === child.pid;
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
            return false;
          }
        },
        { timeout: Math.max(1, deadline - performance.now()), interval: 20 },
      );
    } catch (cause) {
      if (!isClosed() && child.pid) {
        const exit = once(child, "close");
        child.kill("SIGKILL");
        await exit;
      }
      throw new Error(
        `Fixture not ready on ${port}, pid=${child.pid}: ${output()}`,
        { cause },
      );
    }
    if (!isClosed()) return { port, child, output };
    const collision =
      typeof ready === "string"
        ? stderr.includes(
            `listen EADDRINUSE: address already in use 127.0.0.1:${port}`,
          )
        : stderr.includes("still could not bind()") &&
          /bind\(\) to 127\.0\.0\.1:\d+ failed \(\d+: Address already in use\)/.test(
            stderr,
          );
    if (!collision || child.exitCode !== 1 || performance.now() >= deadline)
      throw new Error(
        `Fixture exited on ${port}, status=${child.exitCode}, signal=${child.signalCode}: ${output()}`,
      );
  }
}

export function startNginx(
  root: string,
  configure: (port: number) => void,
  firstPort?: number,
) {
  const args = ["-e", "stderr", "-p", root, "-c", join(root, "nginx.conf")];
  return startFixtureServer(
    (port) => {
      configure(port);
      execFileSync("nginx", ["-t", ...args], {
        cwd: root,
        timeout: 10_000,
        stdio: "pipe",
      });
      return spawn("nginx", args, { cwd: root });
    },
    { pidFile: join(root, "pid") },
    firstPort,
  );
}
