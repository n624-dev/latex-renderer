import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { expect, it } from "vitest";
import { dpkgDeb, serverArchive } from "./fixtures/apt-server.js";

it.runIf(process.platform === "linux" && existsSync(dpkgDeb))(
  "rejects unsafe archive entries and substituted ingress dependencies",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "apt-checked-"));
    try {
      const { contents, server, check } = await serverArchive(root);
      for (const [path, from, to] of [
        ["deploy/scripts/ingress-preload.mjs", "root/root", "user/user"],
        ["deploy/scripts/ingress-status-entry.mjs", "root/root", "user/user"],
        ["deploy/scripts/ingress-status-host.mjs", "-rw-r--r--", "-rw-rw-r--"],
        [
          "packages/server-setup-core/src/ingress-generation.mjs",
          "root/root",
          "user/user",
        ],
        ["deploy/scripts/ingress-runtime-host.mjs", "-rw-r--r--", "-rwxr-xr-x"],
        ["deploy/lan-https/", "drwxr-xr-x", "drwxrwxr-x"],
        [
          "packages/server-setup-core/src/ingress-management.mjs",
          "-rw-r--r--",
          "-rw-rw-r--",
        ],
      ] as const) {
        const altered = contents.map((line) =>
          line.endsWith("/" + path) ? line.replace(from, to) : line,
        );
        await expect(check(altered)).rejects.toThrow(path);
      }
      for (const path of [
        "deploy/scripts/ingress-reload-entry.mjs",
        "deploy/scripts/ingress-reload-production.mjs",
        "deploy/lan-https/binaries.json",
      ]) {
        const extra = join(server, path);
        await writeFile(extra, "");
        await expect(check()).rejects.toThrow(/Unexpected packaged/);
        await rm(extra);
      }
      const probe = join(server, "packages/shared/src/standalone-probe.mjs");
      const original = join(root, "original.mjs");
      await rename(probe, original);
      await expect(check()).rejects.toThrow(/ENOENT/);
      await symlink(original, probe);
      await expect(check()).rejects.toThrow("standalone-probe.mjs");
      await rm(probe);
      await writeFile(probe, "export {};");
      await expect(check()).rejects.toThrow("standalone-probe.mjs");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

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
