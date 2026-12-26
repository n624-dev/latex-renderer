import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import {
  chmod,
  chown,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  rendererOutputCleanupCommand,
  rendererOutputTerminator,
} from "../apps/renderer-worker/src/renderer-output.js";

const setfacl = "/usr/bin/setfacl";
const renderer = 65534;

function defined<T>(value: T | undefined): T {
  if (value === undefined)
    throw new Error("Missing renderer output cleanup argument");
  return value;
}

it("checks cleanup access with access(2) so ACL-only workspaces are usable", () => {
  // Disk workspaces are owned by the Worker account; the mapped renderer UID
  // reaches them only through ACL entries, which mode-bit file tests ignore.
  const script = readFileSync("deploy/scripts/renderer-output.pl", "utf8");
  const cleanup = script.slice(
    script.indexOf("sub cleanup_entries {"),
    script.indexOf("sub clear_directory {"),
  );
  expect(cleanup).toContain("use filetest 'access';");
  expect(cleanup.indexOf("use filetest 'access';")).toBeLessThan(
    cleanup.indexOf("-w '.'"),
  );
});

it.runIf(
  process.platform === "linux" &&
    process.getuid?.() === 0 &&
    existsSync(setfacl),
)(
  "clears a disk workspace that another account owns and only an ACL opens to the renderer",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "renderer-output-acl-"));
    try {
      await chmod(root, 0o711);
      // Same shape as the Worker-created probe: owner and group are not the
      // renderer, mode 0770, and the renderer UID is granted rwx by ACL only.
      const workspace = join(root, "latex-render-output-probe-g0");
      await mkdir(workspace, { mode: 0o770 });
      await chmod(workspace, 0o770);
      execFileSync(setfacl, ["-m", `u:${renderer}:rwx,m::rwx`, workspace]);
      execFileSync(setfacl, [
        "-d",
        "-m",
        `u:${renderer}:rwx,m::rwx`,
        workspace,
      ]);
      await mkdir(join(workspace, "left"), { mode: 0o500 });
      await writeFile(join(workspace, "left.aux"), "stale");
      await chown(join(workspace, "left"), renderer, renderer);
      await chown(join(workspace, "left.aux"), renderer, renderer);

      const [flag, script, , mode] = rendererOutputCleanupCommand();
      const marker = execFileSync(
        "/usr/bin/perl",
        [defined(flag), defined(script), workspace, defined(mode)],
        { uid: renderer, gid: renderer, encoding: "utf8" },
      );
      expect(marker).toBe(rendererOutputTerminator);
      expect(await readdir(workspace)).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
