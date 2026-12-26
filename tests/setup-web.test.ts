import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import { Script } from "node:vm";
import {
  clientConnections,
  saveCredential,
  credentialPath,
  type SetupStatus,
} from "@latex-renderer/setup-core";
import {
  createSetupWebServer,
  createSetupWebActions,
  type SetupWebActions,
  type SetupWebServer,
} from "../packages/setup-web/src/index.js";
import { afterEach, describe, expect, it, vi } from "vitest";

describe("Local Setup Web UI", () => {
  let web: SetupWebServer | undefined;

  afterEach(async () => {
    await web?.close();
    web = undefined;
  });

  it("serves an external-script UI with strict browser security headers", async () => {
    web = await createSetupWebServer({ actions: actions() });
    const response = await fetch(web.origin);
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("content-security-policy")).toContain(
      "script-src 'self'",
    );
    expect(response.headers.get("content-security-policy")).toContain(
      "frame-ancestors 'none'",
    );
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
    expect(html).toContain('src="/assets/setup.js"');
    expect(html).toContain('id="remove-key"');
    expect(html).toContain('id="remove-legacy"');
    expect(html).not.toMatch(/<script(?![^>]+src=)/);
    expect(html).not.toContain(new URL(web.bootstrapUrl).hash.slice(1));
    const asset = await fetch(`${web.origin}/assets/setup.js`);
    expect(asset.status).toBe(200);
    expect(asset.headers.get("content-type")).toBe(
      "text/javascript; charset=utf-8",
    );
    expect(asset.headers.get("cache-control")).toContain("no-store");
    expect(asset.headers.get("content-security-policy")).toBe(
      response.headers.get("content-security-policy"),
    );
    const script = await asset.text();
    expect(() => new Script(script)).not.toThrow();
  });

  it("requires one-time bootstrap, exact Origin, session auth, and CSRF", async () => {
    const mocked = actions();
    web = await createSetupWebServer({ actions: mocked });
    const bootstrapToken = new URL(web.bootstrapUrl).hash.slice(1);

    const crossOrigin = await jsonRequest(
      web,
      "/api/session",
      { bootstrapToken },
      { origin: "https://attacker.example" },
    );
    expect(crossOrigin.response.status).toBe(403);
    expect(
      crossOrigin.response.headers.get("access-control-allow-origin"),
    ).toBeNull();

    const bootstrap = await jsonRequest(web, "/api/session", {
      bootstrapToken,
    });
    expect(bootstrap.response.status).toBe(200);
    const credentials = bootstrap.body.result as {
      sessionToken: string;
      csrfToken: string;
    };
    expect(credentials.sessionToken).toHaveLength(43);
    expect(credentials.csrfToken).toHaveLength(43);

    const reused = await jsonRequest(web, "/api/session", { bootstrapToken });
    expect(reused.response.status).toBe(401);

    const unauthenticated = await jsonRequest(web, "/api/status", {});
    expect(unauthenticated.response.status).toBe(401);

    const badCsrf = await jsonRequest(
      web,
      "/api/status",
      {},
      { sessionToken: credentials.sessionToken, csrfToken: "wrong" },
    );
    expect(badCsrf.response.status).toBe(403);

    const status = await jsonRequest(web, "/api/status", {}, credentials);
    expect(status.response.status).toBe(200);
    expect(status.body).toEqual({
      success: true,
      result: { status: "healthy" },
    });
  });

  it("rejects DNS rebinding and redacts secrets from action results", async () => {
    web = await createSetupWebServer({ actions: actions() });
    expect(await requestWithHost(web.origin, "attacker.example")).toBe(421);
    const credentials = await bootstrap(web);

    const auth = await jsonRequest(
      web,
      "/api/auth",
      { apiKey: `lrk_${"a".repeat(32)}_${"A".repeat(43)}` },
      credentials,
    );
    expect(auth.response.status).toBe(200);
    expect(auth.body.result).toEqual({
      apiKey: "[redacted]",
      credential: "[redacted]",
      message: "stored [redacted]",
    });
    expect(JSON.stringify(auth.body)).not.toContain("lrk_");

    const invalid = await jsonRequest(
      web,
      "/api/update",
      { skillTarget: "invalid", mcpTarget: "none" },
      credentials,
    );
    expect(invalid.response.status).toBe(400);
  });

  it.skipIf(process.platform === "win32")(
    "keeps the legacy path visible until explicit deletion",
    async () => {
      const home = await mkdtemp(join(tmpdir(), "setup-logout-"));
      try {
        vi.stubEnv("HOME", home);
        vi.stubEnv("XDG_CONFIG_HOME", home);
        vi.stubEnv("LATEX_RENDER_PROFILE", undefined);
        const key = `lrk_${"a".repeat(32)}_${"A".repeat(43)}`;
        await saveCredential(key);
        const store = clientConnections();
        await store.migrate("work", "https://work.example");
        web = await createSetupWebServer({ actions: createSetupWebActions() });
        const credentials = await bootstrap(web);
        for (const profileRemoved of [true, false]) {
          const response = await jsonRequest(
            web,
            "/api/auth/logout",
            {},
            credentials,
          );
          expect(response.body.result).toMatchObject({
            profileRemoved,
            legacyRemoved: false,
            legacyFilePath: credentialPath(),
          });
          expect(JSON.stringify(response.body)).not.toContain(key);
        }
        await store.migrate("work", "https://work.example");
        const response = await jsonRequest(
          web,
          "/api/auth/logout",
          { target: "legacy" },
          credentials,
        );
        expect(response.body.result).toMatchObject({
          profileRemoved: false,
          legacyRemoved: true,
          legacyFilePath: null,
        });
        expect(await store.defaultName()).toBe("work");
        expect(await store.legacyCredentialPath()).toBeNull();
      } finally {
        vi.unstubAllEnvs();
        await rm(home, { recursive: true, force: true });
      }
    },
  );

  it("closes on an authenticated request", async () => {
    web = await createSetupWebServer({ actions: actions() });
    const credentials = await bootstrap(web);
    const response = await jsonRequest(web, "/api/close", {}, credentials);
    expect(response.response.status).toBe(200);
    await expect(web.closed).resolves.toEqual({ reason: "requested" });
    web = undefined;
  });

  it
    .skipIf(process.platform === "win32")
    .each(["standalone", "homebrew"] as const)(
    "reports the CLI-selected connection in %s Setup diagnostics",
    async (mode) => {
      const home = await mkdtemp(join(tmpdir(), "setup-web-profile-"));
      try {
        const installDirectory = join(home, "install");
        const binDirectory = join(home, "bin");
        const origin = "https://work.example";
        const savedKey = `lrk_${"a".repeat(32)}_${"A".repeat(43)}`;
        const environmentKey = "environment-test-key";
        const env = {
          ...process.env,
          HOME: home,
          XDG_CONFIG_HOME: home,
          // Keep the CLI's system browser opener out of the test.
          PATH: binDirectory,
          N624_LATEX_COMMAND: "1",
          N624_LATEX_PACKAGE: mode === "homebrew" ? mode : undefined,
          LATEX_RENDER_INSTALL_DIRECTORY: installDirectory,
          LATEX_RENDER_BIN_DIRECTORY: binDirectory,
          LATEX_RENDER_PROFILE: "standard",
          LATEX_RENDER_BASE_URL: "https://override.example",
          LATEX_RENDER_API_KEY: environmentKey,
        };
        const connections = clientConnections({ home, env });
        await connections.save(
          "standard",
          "https://standard.example",
          savedKey,
        );
        await connections.save("work", origin, savedKey);
        if (mode === "homebrew") {
          const appDirectory = join(installDirectory, "app");
          await mkdir(appDirectory, { recursive: true });
          await Promise.all(
            [
              "latex-render.cjs",
              "latex-renderer-mcp.cjs",
              "latex-render-admin.mjs",
            ].map((file) => writeFile(join(appDirectory, file), "")),
          );
        }

        const child = spawn(
          process.execPath,
          [
            "--import",
            "tsx",
            "apps/cli/src/index.ts",
            "--profile",
            "work",
            "setup",
            "--gui",
          ],
          {
            cwd: new URL("..", import.meta.url),
            env,
            stdio: ["ignore", "pipe", "pipe"],
            timeout: 15_000,
          },
        );
        const exited = new Promise<number | null>((resolve, reject) => {
          child.once("error", reject);
          child.once("close", resolve);
        });
        let stderr = "";
        child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
          stderr += chunk;
        });

        try {
          const bootstrapUrl = await readBootstrapUrl(child.stdout);
          if (bootstrapUrl === undefined)
            throw new Error(`Setup CLI did not start: ${stderr}`);
          const server = { bootstrapUrl, origin: new URL(bootstrapUrl).origin };
          const session = await bootstrap(server);
          for (const check of [
            {
              status: "pass",
              message: `Renderer connection: work · ${origin}`,
            },
            { status: "fail", message: "No renderer connection named work" },
          ]) {
            for (const endpoint of ["/api/status", "/api/doctor"]) {
              const { response, body } = await jsonRequest(
                server,
                endpoint,
                {},
                session,
              );
              expect(response.status).toBe(200);
              expect(body).toMatchObject({
                success: true,
                result: {
                  status:
                    mode === "standalone"
                      ? "not_installed"
                      : check.status === "pass"
                        ? "healthy"
                        : "degraded",
                },
              });
              expect((body.result as SetupStatus).checks).toContainEqual({
                id: "credential",
                ...check,
              });
              expect(JSON.stringify(body)).not.toContain(savedKey);
              expect(JSON.stringify(body)).not.toContain(environmentKey);
            }
            if (check.status === "pass") await connections.remove("work");
          }
          const closed = await jsonRequest(server, "/api/close", {}, session);
          expect(closed.response.status).toBe(200);
          expect(await exited, stderr).toBe(0);
        } finally {
          if (child.exitCode === null) child.kill();
          await exited;
        }
      } finally {
        await rm(home, { recursive: true, force: true });
      }
    },
  );
});

async function readBootstrapUrl(output: Readable): Promise<string | undefined> {
  const prefix = "Open this one-time local URL: ";
  for await (const line of createInterface({ input: output })) {
    if (line.startsWith(prefix)) return line.slice(prefix.length);
  }
}

function actions(): SetupWebActions {
  return {
    status: () => Promise.resolve({ status: "healthy" }),
    doctor: () => Promise.resolve({ status: "healthy", checks: [] }),
    saveApiKey: (apiKey: string) =>
      Promise.resolve({
        apiKey,
        credential: true,
        message: `stored ${apiKey}`,
      }),
    removeApiKey: () => Promise.resolve({ removed: true }),
    update: (input) => Promise.resolve({ action: "current", input }),
    repair: (input) => Promise.resolve({ repaired: [], input }),
    sampleRender: () => Promise.resolve({ job: { status: "succeeded" } }),
  };
}

async function bootstrap(
  web: Pick<SetupWebServer, "origin" | "bootstrapUrl">,
): Promise<{
  sessionToken: string;
  csrfToken: string;
}> {
  const response = await jsonRequest(web, "/api/session", {
    bootstrapToken: new URL(web.bootstrapUrl).hash.slice(1),
  });
  return response.body.result as { sessionToken: string; csrfToken: string };
}

async function jsonRequest(
  web: Pick<SetupWebServer, "origin">,
  path: string,
  body: Readonly<Record<string, unknown>>,
  credentials: {
    sessionToken?: string;
    csrfToken?: string;
    origin?: string;
  } = {},
): Promise<{
  response: Response;
  body: { success?: boolean; result?: unknown; error?: unknown };
}> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Origin: credentials.origin ?? web.origin,
    "Sec-Fetch-Site": "same-origin",
  };
  if (credentials.sessionToken !== undefined)
    headers.Authorization = `Bearer ${credentials.sessionToken}`;
  if (credentials.csrfToken !== undefined)
    headers["X-CSRF-Token"] = credentials.csrfToken;
  const response = await fetch(new URL(path, web.origin), {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  return {
    response,
    body: (await response.json()) as {
      success?: boolean;
      result?: unknown;
      error?: unknown;
    },
  };
}

function requestWithHost(origin: string, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const operation = request(
      origin,
      { headers: { Host: host } },
      (response) => {
        response.resume();
        response.once("end", () => resolve(response.statusCode ?? 0));
      },
    );
    operation.once("error", reject);
    operation.end();
  });
}
