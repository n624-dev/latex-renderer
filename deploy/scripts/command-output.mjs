import { spawn } from "node:child_process";

/**
 * @param {string} command
 * @param {string[]} args
 * @param {Pick<import("node:child_process").SpawnOptions, "cwd" | "env" | "uid" | "gid" | "signal" | "shell"> & {
 *   maxOutputBytes?: number, timeoutMs?: number, onStdout?: (chunk: Buffer) => void,
 * }} [options]
 * @returns {Promise<string>}
 */
export async function runCapture(command, args, options = {}) {
  if (!/^\/(?:usr\/)?(?:local\/)?s?bin\/[A-Za-z0-9._-]+$/.test(command) || options.shell)
    throw new Error("Command capture requires an absolute executable path and no shell");
  const { maxOutputBytes = 32 * 1024 * 1024, timeoutMs, onStdout, cwd, env, uid, gid, signal } = options;
  // Recovery advisory verification must execute the exact checked package.
  const guarded = globalThis[Symbol.for("latex-renderer.runRecovery")];
  const gh = command === "/usr/local/bin/gh" && guarded
    ? await guarded.openGitHubCli()
    : undefined;
  return new Promise((resolve, reject) => {
    const child = spawn(gh ? "/proc/self/fd/3" : command, args, {
      cwd, env, uid, gid, signal,
      shell: false,
      stdio: ["ignore", "pipe", "pipe", ...(gh ? [gh.fd] : [])],
    });
    const stdout = [];
    const stderr = [];
    let capturedBytes = 0;
    let captureError = null;
    const timer = timeoutMs && globalThis.setTimeout(() => {
      captureError ??= Object.assign(new Error(`${command} timed out after ${timeoutMs} ms`), {
        code: "COMMAND_TIMEOUT",
      });
      child.kill("SIGKILL");
    }, timeoutMs);
    const capture = (target, chunk) => {
      if (captureError) return;
      capturedBytes += chunk.length;
      if (capturedBytes > maxOutputBytes) {
        captureError = new Error(
          `${command} output exceeds the configured capture limit`,
        );
        child.kill("SIGKILL");
        return;
      }
      target.push(chunk);
    };
    child.stdout.on("data", (chunk) => {
      if (!onStdout) {
        capture(stdout, chunk);
      } else if (!captureError) {
        try {
          onStdout(chunk);
        } catch (error) {
          captureError = error;
          child.kill("SIGKILL");
        }
      }
    });
    child.stderr.on("data", (chunk) => {
      capture(stderr, chunk);
    });
    child.on("error", (error) => {
      globalThis.clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      globalThis.clearTimeout(timer);
      if (captureError) return reject(captureError);
      if (code === 0) resolve(Buffer.concat(stdout).toString("utf8"));
      else reject(new Error(`${command} exited ${code}: ${Buffer.concat(stderr).toString("utf8").trim()}`));
    });
  }).finally(() => gh?.close());
}
