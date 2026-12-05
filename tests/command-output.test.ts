import { expect, it } from "vitest";
import { runCapture } from "../deploy/scripts/command-output.mjs";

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
