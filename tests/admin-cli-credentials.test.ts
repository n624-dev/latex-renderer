import { execFile, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const execFileAsync = promisify(execFile);

it.skipIf(process.platform === "win32")(
  "registers an Admin CLI credential before command parsing starts",
  () => {
    const configRoot = mkdtempSync(join(tmpdir(), "latex-render-admin-cli-"));
    const key = `lra_${"a".repeat(32)}_${"b".repeat(43)}`;
    try {
      chmodSync(configRoot, 0o700);
      const result = spawnSync(
        process.execPath,
        [
          "--import",
          "tsx",
          "apps/admin-cli/src/index.ts",
          "auth",
          "login",
          "--api-key-stdin",
        ],
        {
          cwd: process.cwd(),
          env: {
            ...process.env,
            XDG_CONFIG_HOME: configRoot,
            LATEX_RENDER_ADMIN_API_KEY: "",
          },
          input: `${key}\n`,
          encoding: "utf8",
        },
      );
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).not.toContain(key);
      const credential = join(configRoot, "latex-renderer", "admin-credential");
      expect(readFileSync(credential, "utf8")).toBe(key);
      expect(statSync(credential).mode & 0o077).toBe(0);
    } finally {
      rmSync(configRoot, { recursive: true, force: true });
    }
  },
);

it("omits the CLI confirmation flag from the maintenance API request", async () => {
  let requestBody: unknown;
  const server = createServer((request, response) => {
    void (async () => {
      expect(request.method).toBe("POST");
      expect(request.url).toBe("/admin/api/v1/system/maintenance/enable");
      const chunks: Uint8Array[] = [];
      for await (const chunk of request as AsyncIterable<unknown>) {
        if (!Buffer.isBuffer(chunk)) throw new Error("Invalid request chunk");
        chunks.push(chunk);
      }
      requestBody = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end('{"mode":"read-only"}');
    })().catch(() => {
      response.writeHead(500);
      response.end("Invalid fixture request");
    });
  });
  try {
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const port = (server.address() as AddressInfo).port;
    const origin = `http://127.0.0.1:${port}`;
    await execFileAsync(
      process.execPath,
      [
        "--import",
        "tsx",
        "apps/admin-cli/src/index.ts",
        "maintenance",
        "enable",
        "--mode",
        "read-only",
        "--reason",
        "test update",
        "--yes",
      ],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          LATEX_RENDER_ADMIN_API_KEY: `lra_${"a".repeat(32)}_${"b".repeat(43)}`,
          LATEX_RENDER_BASE_URL: origin,
          LATEX_RENDER_TRUSTED_ADMIN_ORIGINS: origin,
          CF_ACCESS_CLIENT_ID: "loopback-test",
          CF_ACCESS_CLIENT_SECRET: "loopback-test",
        },
        timeout: 15_000,
      },
    );
    expect(requestBody).toEqual({ mode: "read-only", reason: "test update" });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

const windowsIt = it.runIf(process.platform === "win32");

// Runs the CLI against a local Admin API that records the key it receives.
async function withWindowsCredential(
  use: (fixture: {
    path: string;
    run: (
      args: string[],
      input?: string,
      variables?: NodeJS.ProcessEnv,
    ) => Promise<{ code: number; output: string; stderr: string }>;
    receivedKeys: (string | undefined)[];
  }) => Promise<void>,
): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "latex-render-admin-dpapi-"));
  const receivedKeys: (string | undefined)[] = [];
  const server = createServer((request, response) => {
    receivedKeys.push(request.headers.authorization);
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end('{"items":[]}');
  });
  try {
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const env = {
      ...process.env,
      APPDATA: root,
      LC_ALL: "en_US.UTF-8",
      LATEX_RENDER_ADMIN_API_KEY: "",
      LATEX_RENDER_BASE_URL: origin,
      LATEX_RENDER_TRUSTED_ADMIN_ORIGINS: origin,
    };
    await use({
      path: join(root, "latex-renderer", "admin-credential.bin"),
      receivedKeys,
      run: (args, input = "", variables = {}) =>
        new Promise((resolve) => {
          const child = execFile(
            process.execPath,
            ["--import", "tsx", "apps/admin-cli/src/index.ts", ...args],
            {
              cwd: process.cwd(),
              env: { ...env, ...variables },
              timeout: 60_000,
              windowsHide: true,
            },
            (error, stdout, stderr) =>
              resolve({
                code: error ? 1 : 0,
                output: stdout + stderr,
                stderr,
              }),
          );
          child.stdin?.end(input);
        }),
    });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  }
}

windowsIt(
  "saves, uses and removes an Admin CLI key with Windows PowerShell",
  async () => {
    const key = `lra_${"a".repeat(32)}_${"B".repeat(43)}`;
    await withWindowsCredential(async ({ path, run, receivedKeys }) => {
      const list = ["users", "list", "--json"];
      const login = ["auth", "login", "--api-key-stdin", "--json"];
      const missing = await run(list);
      expect(missing.stderr).toContain("CREDENTIAL_MISSING");

      const saved = await run(login, `${key}\r\n`);
      expect(saved.code, saved.stderr).toBe(0);
      expect(saved.output).not.toContain(key);
      expect(readFileSync(path, "latin1")).not.toContain(key);

      const used = await run(list);
      expect(used.code, used.stderr).toBe(0);
      expect(used.output).not.toContain(key);
      expect(receivedKeys).toEqual([`Bearer ${key}`]);

      writeFileSync(path, "damaged");
      const damaged = await run(list);
      expect(damaged.code).toBe(1);
      expect(damaged.stderr).toContain("CREDENTIAL_DECRYPT_FAILED");
      expect(damaged.stderr).toContain("auth login --api-key-stdin");

      const japanese = await run(["users", "list"], "", {
        LC_ALL: "ja_JP.UTF-8",
      });
      expect(japanese.stderr.replaceAll(/\s/g, "")).toContain(
        "保存した管理用キーを読み込めませんでした。",
      );
      const noPowerShell = await run(list, "", {
        NODE_OPTIONS:
          "--import=data:text/javascript,process.env.SystemRoot='C:/missing'",
      });
      expect(noPowerShell.stderr).toContain("CREDENTIAL_RUNTIME_FAILED");
      expect(noPowerShell.stderr).toContain("LATEX_RENDER_ADMIN_API_KEY");

      const replaced = await run(login, key);
      expect(replaced.code, replaced.stderr).toBe(0);
      const removed = await run(["auth", "logout", "--json"]);
      expect(removed.code, removed.stderr).toBe(0);
      expect(existsSync(path)).toBe(false);
      expect((await run(list)).stderr).toContain("CREDENTIAL_MISSING");
      expect(receivedKeys).toHaveLength(1);
    });
  },
  180_000,
);

windowsIt(
  "reads an Admin CLI key saved as raw DPAPI bytes by an earlier version",
  async () => {
    const key = `lra_${"c".repeat(32)}_${"D".repeat(43)}`;
    await withWindowsCredential(async ({ path, run, receivedKeys }) => {
      mkdirSync(dirname(path), { recursive: true });
      const earlier = spawnSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;$b=[Text.Encoding]::UTF8.GetBytes([Console]::In.ReadToEnd().Trim());$e=[Security.Cryptography.ProtectedData]::Protect($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser);[IO.File]::WriteAllBytes($env:LR_PATH,$e)",
        ],
        {
          input: key,
          env: {
            ...Object.fromEntries(
              Object.entries(process.env).filter(
                ([name]) => name.toLowerCase() !== "psmodulepath",
              ),
            ),
            LR_PATH: path,
          },
          timeout: 30_000,
        },
      );
      expect(earlier.status).toBe(0);
      const used = await run(["users", "list", "--json"]);
      expect(used.code, used.stderr).toBe(0);
      expect(used.output).not.toContain(key);
      expect(receivedKeys).toEqual([`Bearer ${key}`]);
    });
  },
  120_000,
);
