import { spawn } from "node:child_process";
import { resolveGitHubCli } from "./github-cli.mjs";

export async function runGitHubCli(args, options) {
  const guarded = globalThis[Symbol.for("latex-renderer.runRecovery")];
  const gh = await (guarded
    ? guarded.openGitHubCli(options.env)
    : resolveGitHubCli(options.env));
  try {
    return await capture(gh.path, args, options, gh.fd);
  } finally {
    await gh.close();
  }
}

/**
 * @param {string} command
 * @param {string[]} args
 * @param {Pick<import("node:child_process").SpawnOptions, "cwd" | "env" | "uid" | "gid" | "signal" | "shell"> & {
 *   maxOutputBytes?: number, timeoutMs?: number, onStdout?: (chunk: Buffer) => void,
 * }} [options]
 * @returns {Promise<string>}
 */
export async function runCapture(command, args, options = {}) {
  if (
    !/^\/(?:usr\/)?(?:local\/)?s?bin\/[A-Za-z0-9._-]+$/.test(command) ||
    options.shell
  )
    throw new Error(
      "Command capture requires an absolute executable path and no shell",
    );
  return capture(command, args, options);
}

function capture(command, args, options, executableFd) {
  const {
    maxOutputBytes = 32 * 1024 * 1024,
    timeoutMs,
    onStdout,
    cwd,
    env,
    uid,
    gid,
    signal,
  } = options;
  let onAbort;
  return new Promise((resolve, reject) => {
    const child = spawn(
      executableFd === undefined ? command : "/proc/self/fd/3",
      args,
      {
        cwd,
        env,
        uid,
        gid,
        signal,
        shell: false,
        // The command leads its own process group, so a wrapper and the
        // processes it starts can be ended together.
        detached: true,
        stdio: [
          "ignore",
          "pipe",
          "pipe",
          ...(executableFd === undefined ? [] : [executableFd]),
        ],
      },
    );
    const stdout = [];
    const stderr = [];
    let capturedBytes = 0;
    let captureError = null;
    let groupOutlivedCommand = false;
    child.on("exit", () => {
      // The command was reaped just now, so its ID still names its own group.
      if (!child.pid) return;
      try {
        process.kill(-child.pid, 0);
        groupOutlivedCommand = true;
      } catch (error) {
        groupOutlivedCommand = error?.code !== "ESRCH";
      }
    });
    const terminate = () => {
      // The group ID stays reserved while the command is unreaped or a member
      // remains. After the command exits, signal the group only if it still
      // had members then and some process still holds a captured pipe, so a
      // wrapper that already exited does not leave its children behind.
      // Remaining window: if those members all end while a process outside
      // the group keeps a pipe open, the ID can be reassigned before this runs.
      const unreaped = child.exitCode === null && child.signalCode === null;
      const pipesOpen = [child.stdout, child.stderr].some(
        (stream) => !stream.destroyed && !stream.readableEnded,
      );
      if (child.pid && (unreaped || (groupOutlivedCommand && pipesOpen))) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch (error) {
          // No member is left when the group is already gone.
          if (error?.code !== "ESRCH") child.kill("SIGKILL");
        }
      }
      // A process outside the group can still hold the captured pipes open.
      // Stop reading so that completion waits only for the command itself.
      child.stdout.destroy();
      child.stderr.destroy();
    };
    onAbort = () => {
      // While the command runs, the runtime reports the abort itself. After
      // it has exited, only this ends a capture waiting on inherited pipes.
      captureError ??= Object.assign(
        new Error("The operation was aborted", { cause: signal.reason }),
        { name: "AbortError", code: "ABORT_ERR" },
      );
      terminate();
    };
    if (signal?.aborted) onAbort();
    else signal?.addEventListener("abort", onAbort, { once: true });
    const timer =
      timeoutMs &&
      globalThis.setTimeout(() => {
        captureError ??= Object.assign(
          new Error(`${command} timed out after ${timeoutMs} ms`),
          {
            code: "COMMAND_TIMEOUT",
          },
        );
        terminate();
      }, timeoutMs);
    const capture = (target, chunk) => {
      if (captureError) return;
      capturedBytes += chunk.length;
      if (capturedBytes > maxOutputBytes) {
        captureError = new Error(
          `${command} output exceeds the configured capture limit`,
        );
        terminate();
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
          terminate();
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
      else
        reject(
          new Error(
            `${command} exited ${code}: ${Buffer.concat(stderr).toString("utf8").trim()}`,
          ),
        );
    });
  }).finally(() => {
    signal?.removeEventListener("abort", onAbort);
  });
}
