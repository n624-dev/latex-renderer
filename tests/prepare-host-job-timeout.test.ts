import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";

const script = readFileSync("deploy/scripts/prepare-host.sh", "utf8");
const block =
  /^if ! grep -q '\^RENDERER_JOB_TIMEOUT_SECONDS=[\s\S]*?\nfi\n/m.exec(
    script,
  )?.[0];
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

// Run the real block against a temporary renderer.env.
function prepare(contents: string) {
  if (!block) throw new Error("Job timeout block was not found");
  const root = mkdtempSync(join(tmpdir(), "job-timeout-"));
  roots.push(root);
  const file = join(root, "renderer.env");
  writeFileSync(file, contents);
  execFileSync("/bin/sh", [
    "-euc",
    block.replaceAll("/etc/latex-renderer/renderer.env", file),
  ]);
  return readFileSync(file, "utf8");
}

it("adds the default when no job timeout is configured", () => {
  expect(prepare("PORT=3100\n")).toBe(
    "PORT=3100\nRENDERER_JOB_TIMEOUT_SECONDS=420\n",
  );
});

it.each([180, 240, 300, 600])(
  "keeps a configured job timeout of %i seconds",
  (seconds) => {
    const contents = `RENDERER_JOB_TIMEOUT_SECONDS=${String(seconds)}\n`;
    expect(prepare(contents)).toBe(contents);
  },
);
