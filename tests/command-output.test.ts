import { ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import { runCapture } from "../deploy/scripts/command-output.mjs";

vi.mock("node:child_process", async (original) => {
  const api = await original<typeof import("node:child_process")>();
  return { ...api, spawn: vi.fn(api.spawn) };
});

it("decodes font names split across stdout chunks", async () => {
  const child = Object.assign(new ChildProcess(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
  vi.mocked(spawn).mockReturnValueOnce(child);
  const output = runCapture("/usr/bin/docker", ["run"]);
  const name = Buffer.from("例の書体");
  child.stdout.write(name.subarray(0, 1));
  child.stdout.end(name.subarray(1));
  child.emit("close", 0);
  await expect(output).resolves.toBe("例の書体");
});

it("rejects PATH-resolved executables and shell execution", async () => {
  await expect(runCapture("printf", ["%s", "literal"])).rejects.toThrow(
    "absolute executable path and no shell",
  );
  await expect(
    runCapture("/usr/bin/printf", ["%s", "literal"], { shell: true }),
  ).rejects.toThrow("absolute executable path and no shell");
});

it.skipIf(process.platform !== "linux")(
  "preserves argument boundaries and output limits",
  async () => {
    const argument = "a literal value with spaces";
    await expect(runCapture("/usr/bin/printf", ["%s", argument])).resolves.toBe(
      argument,
    );
    await expect(
      runCapture("/usr/bin/printf", ["%s", argument], { maxOutputBytes: 1 }),
    ).rejects.toThrow("configured capture limit");
    await expect(
      runCapture("/bin/sleep", ["1"], { timeoutMs: 10 }),
    ).rejects.toMatchObject({ code: "COMMAND_TIMEOUT" });
  },
);

const started: { directory: string; pidFile: string }[] = [];
function pidFile() {
  const directory = mkdtempSync(join(tmpdir(), "command-output-"));
  const entry = { directory, pidFile: join(directory, "pid") };
  started.push(entry);
  return entry.pidFile;
}
function startedPid(path: string) {
  const pid = Number(readFileSync(path, "utf8").trim());
  expect(pid).toBeGreaterThan(1);
  return pid;
}
function running(pid: number) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return (
      stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3) !== "Z"
    );
  } catch {
    return false;
  }
}
// A capture that is still pending after this long is not bounded by its limits.
function settled(capture: Promise<string>, withinMs = 5_000) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    capture,
    new Promise<string>((resolve) => {
      timer = setTimeout(() => resolve("still pending"), withinMs);
    }),
  ]).finally(() => clearTimeout(timer));
}
afterEach(() => {
  for (const { directory, pidFile } of started.splice(0)) {
    try {
      // Only signal a process that is still there.
      const pid = Number(readFileSync(pidFile, "utf8").trim());
      if (pid > 1 && running(pid)) process.kill(pid, "SIGKILL");
    } catch {
      // The process was never started or has already ended.
    }
    rmSync(directory, { recursive: true, force: true });
  }
});

it.skipIf(process.platform !== "linux")(
  "ends a wrapper and the child holding its output pipes when the command times out",
  async () => {
    const path = pidFile();
    // The wrapper starts a child that inherits both pipes, then waits for it.
    const capture = runCapture(
      "/bin/sh",
      ["-c", '/bin/sleep 60 & echo "$!" > "$1"; wait', "sh", path],
      { timeoutMs: 1_000 },
    );
    await expect(settled(capture)).rejects.toMatchObject({
      code: "COMMAND_TIMEOUT",
    });
    const pid = startedPid(path);
    await expect.poll(() => running(pid), { timeout: 5_000 }).toBe(false);
  },
  15_000,
);

it.skipIf(process.platform !== "linux")(
  "ends a wrapper and its child when the output limit is reached",
  async () => {
    const path = pidFile();
    const capture = runCapture(
      "/bin/sh",
      // The child writes nothing until its pid is recorded, so the limit cannot end the wrapper first.
      [
        "-c",
        '{ until [ -s "$1" ]; do /bin/sleep 0.01; done; exec /usr/bin/yes; } & echo "$!" > "$1"; wait',
        "sh",
        path,
      ],
      { maxOutputBytes: 64 * 1024 },
    );
    await expect(settled(capture)).rejects.toThrow("configured capture limit");
    const pid = startedPid(path);
    await expect.poll(() => running(pid), { timeout: 5_000 }).toBe(false);
  },
  15_000,
);

it.skipIf(process.platform !== "linux")(
  "bounds the timeout when a process outside the command's group keeps the pipes open",
  async () => {
    const path = pidFile();
    const capture = runCapture(
      "/bin/sh",
      [
        "-c",
        '/usr/bin/setsid /bin/sleep 60 & echo "$!" > "$1"; wait',
        "sh",
        path,
      ],
      { timeoutMs: 1_000 },
    );
    await expect(settled(capture)).rejects.toMatchObject({
      code: "COMMAND_TIMEOUT",
    });
    // The holder left the group before the timeout, so it is removed afterwards.
    startedPid(path);
  },
  15_000,
);

it.skipIf(process.platform !== "linux")(
  "ends the child of a wrapper that already exited when the command times out",
  async () => {
    const path = pidFile();
    // The wrapper exits at once. Its child keeps both pipes open.
    const capture = runCapture(
      "/bin/sh",
      ["-c", '/bin/sleep 60 & echo "$!" > "$1"; exit 0', "sh", path],
      { timeoutMs: 1_000 },
    );
    await expect(settled(capture)).rejects.toMatchObject({
      code: "COMMAND_TIMEOUT",
    });
    const pid = startedPid(path);
    await expect.poll(() => running(pid), { timeout: 5_000 }).toBe(false);
  },
  15_000,
);

it.skipIf(process.platform !== "linux").each([
  ["is still waiting for its child", "wait"],
  ["has already exited", "/bin/sleep 0.6; exit 0"],
])(
  "ends the child and the capture when the caller aborts while the wrapper %s",
  async (_state, ending) => {
    const path = pidFile();
    const caller = new AbortController();
    const capture = runCapture(
      "/bin/sh",
      ["-c", `/bin/sleep 60 & echo "$!" > "$1"; ${ending}`, "sh", path],
      { signal: caller.signal },
    );
    await expect
      .poll(
        () => existsSync(path) && readFileSync(path, "utf8").endsWith("\n"),
        { timeout: 5_000 },
      )
      .toBe(true);
    const pid = startedPid(path);
    const wrapper = vi.mocked(spawn).mock.results.at(-1);
    if (wrapper?.type !== "return") throw new Error("Missing shell wrapper");
    if (ending === "wait") expect(wrapper.value.exitCode).toBeNull();
    else
      await expect
        .poll(() => wrapper.value.exitCode, { timeout: 5_000 })
        .toBe(0);
    expect(running(pid)).toBe(true);
    caller.abort();
    await expect(settled(capture)).rejects.toMatchObject({
      name: "AbortError",
      code: "ABORT_ERR",
    });
    await expect.poll(() => running(pid), { timeout: 5_000 }).toBe(false);
  },
  15_000,
);

it.skipIf(process.platform !== "linux")(
  "rejects without leaving the command running when the caller had already aborted",
  async () => {
    const capture = runCapture("/bin/sleep", ["60"], {
      signal: AbortSignal.abort(),
    });
    await expect(settled(capture)).rejects.toMatchObject({
      name: "AbortError",
      code: "ABORT_ERR",
    });
  },
  15_000,
);

it.skipIf(process.platform !== "linux")(
  "does not signal the group of an exited wrapper that left no member behind",
  async () => {
    const path = pidFile();
    const kill = vi.spyOn(process, "kill");
    try {
      // The wrapper exits after its only pipe holder has left the group.
      const capture = runCapture(
        "/bin/sh",
        [
          "-c",
          '/usr/bin/setsid /bin/sleep 60 & echo "$!" > "$1"; /bin/sleep 0.5; exit 0',
          "sh",
          path,
        ],
        { timeoutMs: 2_000 },
      );
      await expect(settled(capture)).rejects.toMatchObject({
        code: "COMMAND_TIMEOUT",
      });
      const groupSignals = kill.mock.calls.filter(([pid]) => pid < 0);
      expect(groupSignals.length).toBeGreaterThan(0);
      expect(groupSignals.every(([, signal]) => signal === 0)).toBe(true);
      expect(running(startedPid(path))).toBe(true);
    } finally {
      kill.mockRestore();
    }
  },
  15_000,
);
