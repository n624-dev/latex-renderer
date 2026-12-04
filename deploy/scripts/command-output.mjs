import { spawn } from "node:child_process";

export function runCapture(command, args, options = {}) {
  const { maxOutputBytes = 32 * 1024 * 1024, timeoutMs, killProcessGroup, ...spawnOptions } = options;
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      ...spawnOptions,
      ...(killProcessGroup ? { detached: true } : {}),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let capturedBytes = 0;
    let captureError = null;
    const cancel = () => {
      if (killProcessGroup && child.pid) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch (error) {
          if (error.code !== "ESRCH") throw error;
        }
      } else child.kill("SIGKILL");
    };
    const timer = timeoutMs && globalThis.setTimeout(() => {
      captureError ??= Object.assign(new Error(`${command} timed out after ${timeoutMs} ms`), {
        code: "COMMAND_TIMEOUT",
      });
      cancel();
    }, timeoutMs);
    const capture = (target, chunk) => {
      if (captureError) return target;
      capturedBytes += chunk.length;
      if (capturedBytes > maxOutputBytes) {
        captureError = new Error(
          `${command} output exceeds the configured capture limit`,
        );
        cancel();
        return target;
      }
      return target + String(chunk);
    };
    child.stdout.on("data", (chunk) => {
      stdout = capture(stdout, chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr = capture(stderr, chunk);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      globalThis.clearTimeout(timer);
      if (captureError) return reject(captureError);
      if (code === 0) resolve(stdout);
      else reject(new Error(`${command} exited ${code}: ${stderr.trim()}`));
    });
  });
}
