import { ChildProcess, spawn } from "node:child_process";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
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
  await expect(runCapture("printf", ["%s", "literal"]))
    .rejects.toThrow("absolute executable path and no shell");
  await expect(runCapture("/usr/bin/printf", ["%s", "literal"], { shell: true }))
    .rejects.toThrow("absolute executable path and no shell");
});

it.skipIf(process.platform !== "linux")("preserves argument boundaries and output limits", async () => {
  const argument = "a literal value with spaces";
  await expect(runCapture("/usr/bin/printf", ["%s", argument])).resolves.toBe(argument);
  await expect(runCapture("/usr/bin/printf", ["%s", argument], { maxOutputBytes: 1 }))
    .rejects.toThrow("configured capture limit");
  await expect(runCapture("/bin/sleep", ["1"], { timeoutMs: 10 }))
    .rejects.toMatchObject({ code: "COMMAND_TIMEOUT" });
});
