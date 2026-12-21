import { serverDirectory } from "../deploy/scripts/release-build-policy.mjs";
import { constants } from "node:fs";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import {
  collectBuildWorkspaces,
  writeBuildCredentials,
} from "../deploy/scripts/release-build-host.mjs";

it("collects stopped build workspaces and retains active or queued work", async () => {
  const root = await mkdtemp(join(tmpdir(), "release-build-state-"));
  const stale = `lr-build-${"a".repeat(22)}`;
  const running = `lr-build-${"b".repeat(22)}`;
  const queued = `lr-build-${"c".repeat(22)}`;
  const unrelated = "other-service";
  try {
    await mkdir(join(root, "private"), { mode: 0o700 });
    for (const unit of [stale, running, queued, unrelated]) {
      await mkdir(join(root, "private", unit), { recursive: true });
      await symlink(join("private", unit), join(root, unit));
    }
    await collectBuildWorkspaces({
      stateRoot: root,
      uid: process.getuid?.() ?? 0,
      run: (command, ...args) => {
        const unit = args.at(-1);
        if (command === "list-jobs" && unit === `${queued}.service`)
          return Promise.resolve(`10 ${unit} start waiting\n`);
        if (command === "list-units" && unit === `${running}.service`)
          return Promise.resolve(
            `${unit} loaded active running Release build\n`,
          );
        return Promise.resolve("");
      },
    });
    for (const path of [join(root, "private", stale), join(root, stale)])
      await expect(access(path)).rejects.toMatchObject({ code: "ENOENT" });
    for (const unit of [running, queued, unrelated])
      await expect(access(join(root, unit))).resolves.toBeUndefined();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("supplies validated proxy and trust settings to the isolated package commands", async () => {
  const root = await mkdtemp(join(tmpdir(), "release-build-credentials-"));
  try {
    const proxy = {
      HTTPS_PROXY: "https://proxy.test:8443",
      HTTP_PROXY: "http://proxy.test:8080",
      NO_PROXY: "localhost,.example.test",
      https_proxy: "http://proxy.test:8080",
      http_proxy: "http://proxy.test:8080",
      no_proxy: "127.0.0.1",
    };
    const ca = "/etc/example/registry-ca.pem";
    const caBytes = Buffer.from("registry fixture CA");
    const credentialArgs = await writeBuildCredentials(root, true, {
      readSettings: (names, managed) => {
        expect(new Set(names)).toEqual(
          new Set([...Object.keys(proxy), "NODE_EXTRA_CA_CERTS"]),
        );
        expect(managed).toBe(true);
        return Promise.resolve({
          ...proxy,
          NODE_EXTRA_CA_CERTS: ca,
          NODE_OPTIONS: "unexpected",
          ALL_PROXY: "unexpected",
        });
      },
      readCertificate: (path) => {
        expect(path).toBe(ca);
        return Promise.resolve(caBytes);
      },
    });
    const caPath = join(root, "build-extra-ca.pem");
    expect(credentialArgs).toEqual([
      `--property=LoadCredential=build-proxy.json:${join(root, "build-proxy.json")}`,
      `--property=LoadCredential=build-extra-ca.pem:${caPath}`,
    ]);
    expect(await readFile(caPath)).toEqual(caBytes);
    const worker = await readFile(
      "deploy/scripts/release-build-worker.mjs",
      "utf8",
    );
    const install = vi.fn();
    await runInNewContext(
      `(async () => { ${worker.replace(/^import .*;\n/gm, "")} })()`,
      {
        serverDirectory,
        process: {
          argv: ["node", "worker", "/archive", "1.7.4", "digest"],
          getuid: () => 1000,
          execPath: "/host/bin/node",
          env: {
            STATE_DIRECTORY: join(root, "state"),
            LATEX_RENDERER_COREPACK: "/host/corepack/dist/entrypoint.cjs",
            CREDENTIALS_DIRECTORY: root,
            NODE_OPTIONS: "unexpected",
            ALL_PROXY: "unexpected",
          },
        },
        buildFileDigest: () => Promise.resolve("digest"),
        mkdir: () => Promise.resolve(),
        readFile: (path: string, encoding: BufferEncoding) =>
          path.endsWith("package.json")
            ? '{"packageManager":"pnpm@11.24.0"}'
            : readFile(path, encoding),
        dirname,
        join,
        access,
        constants,
        updateBuildEnvironment: (env: object) => env,
        execFileSync: (
          _command: string,
          args: string[],
          options: { env?: object },
        ) => {
          if (args.includes("install")) {
            expect(_command).toBe("/host/bin/node");
            expect(args[0]).toBe("/host/corepack/dist/entrypoint.cjs");
            expect(options.env).toMatchObject({
              ...proxy,
              NODE_EXTRA_CA_CERTS: caPath,
            });
            expect(options.env).not.toHaveProperty("NODE_OPTIONS");
            expect(options.env).not.toHaveProperty("ALL_PROXY");
            install();
          }
          if (args.includes("--version")) return "11.24.0\n";
        },
      },
    );
    expect(install).toHaveBeenCalledOnce();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("rejects an invalid proxy and a CA path that is not a regular file", async () => {
  const root = await mkdtemp(join(tmpdir(), "release-build-invalid-settings-"));
  try {
    await expect(
      writeBuildCredentials(root, false, {
        readSettings: () =>
          Promise.resolve({ HTTPS_PROXY: "file:///unexpected" }),
      }),
    ).rejects.toThrow("Invalid release build setting: HTTPS_PROXY");
    await expect(
      writeBuildCredentials(root, false, {
        readSettings: () => Promise.resolve({ NODE_EXTRA_CA_CERTS: root }),
      }),
    ).rejects.toThrow("Invalid release build setting: NODE_EXTRA_CA_CERTS");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
