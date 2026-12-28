import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { expect, it } from "vitest";

it.skipIf(process.platform !== "linux")(
  "isolates executable paths from temporary directory overrides and cleans up failed extraction",
  () => {
    const archive = "/proc/renamed package; $HOME";
    const preload = `
      import child from "node:child_process";
      import { mkdirSync, statSync } from "node:fs";
      import { syncBuiltinESMExports } from "node:module";
      import { dirname } from "node:path";
      child.execFileSync = (file, args, options) => {
        if (file !== "/usr/bin/dpkg-deb" || options?.shell)
          throw new Error("Unexpected command");
        if (args[0] === "--show") return "n624-latex 1.2.3 amd64";
        const parent = dirname(args[2]);
        mkdirSync(args[2]);
        console.log(JSON.stringify({ args, mode: statSync(parent).mode & 0o777 }));
        throw new Error("Simulated extraction failure");
      };
      syncBuiltinESMExports();
    `;
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        "data:text/javascript," + encodeURIComponent(preload),
        resolve("deploy/apt/check-package.mjs"),
        archive,
        "v1.2.3",
      ],
      {
        encoding: "utf8",
        env: { TMPDIR: "/proc", TMP: "/proc", TEMP: "/proc", PATH: "/proc" },
      },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Simulated extraction failure");
    const { args, mode } = JSON.parse(result.stdout) as {
      args: [string, string, string];
      mode: number;
    };
    expect(args).toEqual(["--extract", archive, expect.any(String)]);
    const parent = dirname(args[2]);
    expect(parent).toMatch(/^\/var\/tmp\/n624-latex-deb-check-[a-zA-Z0-9]{6}$/);
    expect(mode).toBe(0o700);
    expect(existsSync(parent)).toBe(false);
  },
);
