import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
  parseServerConfigArgs,
  runServerConfigCommand,
} from "../deploy/scripts/server-config-cli.mjs";
import { readSetupDiagnostics } from "../deploy/scripts/server-setup-diagnostics.mjs";
import {
  importServerSetupReview,
  initialServerSetupDefaults,
  patchServerSetupReview,
} from "../packages/server-setup-core/src/index.mjs";

const { execFileSync } = vi.hoisted(() => ({ execFileSync: vi.fn() }));
vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  execFileSync,
}));

const current = patchServerSetupReview(
  initialServerSetupDefaults(),
  { publicOrigin: "https://renderer.example.test" },
  "initial",
);
const commands = [
  ...[
    "schema",
    "list",
    "get",
    "preview",
    "apply",
    "status",
    "recover",
    "backup-retention",
  ].map((name) => ["config", name]),
  ["auth", "prepare-owner"],
];

function host(api: Record<string, unknown> = {}) {
  return {
    authorized: true,
    invokingUid: 0,
    machineIdentity: () => "machine",
    state: () => ({
      release: "release",
      configured: true,
      hasDb: true,
      installationPending: false,
      preparation: null,
    }),
    installed: () => ({
      requireSetupIdle: vi.fn(),
      readSetupHost: () => ({
        current,
        overrides: {},
        configuredEnvironment: [],
        inventory: [],
      }),
      setupApprovalKey: () => Buffer.alloc(32),
      setupOperationStatus: () => ({
        installation: null,
        authentication: null,
      }),
      ...api,
    }),
  };
}

async function run(args: string[], context = host()) {
  const output =
    vi.fn<(result: Record<string, unknown>, text?: string) => void>();
  const code = await runServerConfigCommand(args, context, {
    input: Readable.from([]),
    output,
  });
  expect(output).toHaveBeenCalledOnce();
  const [result = {}, text] = output.mock.calls[0] ?? [];
  return { code, result, text };
}

describe("server config help and output", () => {
  it.each(commands)(
    "describes every option of server %s %s",
    async (...command) => {
      const { code, result } = await run([...command, "--help"]);
      expect(code).toBe(0);
      expect(result.usage).toEqual(expect.any(Array));
      const [help] = result.commands as {
        command: string;
        description: string;
        options: { option: string; description: string }[];
        required: string[];
        example: string;
      }[];
      if (!help) throw new Error("Expected help");
      expect(help.command).toBe(["server", ...command].join(" "));
      expect(help.description).toBeTruthy();
      expect(help.example.startsWith(help.command)).toBe(true);
      // Each documented flag is accepted by the parser with a value or alone.
      const flags = help.options.flatMap(({ option }) =>
        option.split(/, | \| (?=--)/),
      );
      const samples: Record<string, string> = {
        "--approval": "v1." + "a".repeat(64),
        "--format": "text",
        "--scope": "existing",
      };
      for (const flag of flags) {
        const [name = "", placeholder] = flag.split(" ");
        expect(() =>
          parseServerConfigArgs([
            ...command,
            ...(command[1] === "get" ? ["NAME"] : []),
            ...(command[1] === "apply" && name !== "--approval"
              ? ["--approval", samples["--approval"] ?? ""]
              : []),
            name,
            ...(placeholder ? [samples[name] ?? "value"] : []),
          ]),
        ).not.toThrow();
      }
      const text = (await run([...command, "--help", "--format", "text"])).text;
      expect(text).toContain(`Usage: sudo n624-latex ${help.command}`);
      for (const { option } of help.options) expect(text).toContain(option);
    },
  );

  it("lists every command in the general help", async () => {
    const { result, text } = await run(["config", "--help", "--format=text"]);
    expect(
      (result.commands as { command: string }[]).map(({ command }) => command),
    ).toEqual(commands.map((command) => ["server", ...command].join(" ")));
    expect(text).toContain("server config preview\n");
  });

  it("keeps one JSON object by default and prints tables on request", async () => {
    expect((await run(["config", "list"])).text).toBeUndefined();
    const { code, result, text } = await run([
      "config",
      "list",
      "--format",
      "text",
    ]);
    expect(code).toBe(0);
    expect(result).toMatchObject({ format: 1, ok: true, scope: "existing" });
    expect(text).toMatch(
      /^ {2}name +effective +host +override +default +unit$/m,
    );
    expect(text).toMatch(/^ {2}runtime\.maxQueueLength /m);
    expect((await run(["config", "schema", "--format=text"])).text).toMatch(
      /^ {2}deploymentMode +standalone\|cloudflare /m,
    );
    const failed = await run(["config", "get", "missing", "--format", "text"]);
    expect(failed.code).toBe(2);
    expect(failed.text).toContain("code: INVALID_INPUT");
  });

  it.each([
    ["list", "--format", "yaml"],
    ["list", "--format", "text", "--format", "text"],
    ["preview", "--reason", "Preview has no reason"],
    ["apply", "--reason", "Missing approval"],
    ["apply", "--approval", "v1." + "a".repeat(64), "--reason", " "],
    ["apply", "--approval", "v1." + "a".repeat(64), "--reason", "two\nlines"],
    [
      "apply",
      "--approval",
      "v1." + "a".repeat(64),
      "--reason",
      "x".repeat(501),
    ],
  ])("rejects config %s %s %s", (...args) => {
    expect(() => parseServerConfigArgs(["config", ...args])).toThrow();
  });

  it("passes the reason to the host and returns the audit result", async () => {
    const reviewed = {
      current,
      overrides: {},
      binding: {},
      unchanged: false,
      units: [],
    };
    const apply = vi.fn(async (...args: unknown[]) => {
      await (args[3] as (review: unknown) => Promise<void>)(reviewed);
      return { unchanged: false, audit: "recorded" };
    });
    const context = host({
      inspectSetupOperation: () => reviewed,
      applySetupOperation: apply,
    });
    const change = ["--set", "runtime.maxQueueLength=71"];
    const preview = await run(["config", "preview", ...change], context);
    const approved = [
      ...["config", "apply", ...change],
      ...["--approval", String(preview.result.approval)],
      ...["--reason", "More users"],
    ];
    expect((await run(approved, context)).result).toMatchObject({
      status: "applied",
      audit: "recorded",
    });
    expect(apply.mock.calls[0]?.at(-1)).toEqual({ reason: "More users" });
    apply.mockImplementationOnce(
      () => Promise.resolve({ unchanged: false }) as never,
    );
    expect((await run(approved, context)).result).toMatchObject({
      status: "applied",
      audit: "unavailable",
    });
  });
});

describe("server config status diagnostics", () => {
  const show = (failed: string[] = []) =>
    vi.fn((...args: string[]) => {
      const unit = args.at(-1) ?? "";
      const active = unit.endsWith(".socket") || unit.includes("ingress");
      return [
        "LoadState=loaded",
        `ActiveState=${failed.includes(unit) ? "failed" : active ? "active" : "inactive"}`,
        `SubState=${unit.endsWith(".socket") ? "listening" : "dead"}`,
        "Result=success",
        "UnitFileState=enabled",
      ].join("\n");
    });
  const sources = {
    readHost: () =>
      Promise.resolve({
        current,
        overrides: { MAX_QUEUE_LENGTH: 90 },
        configuredEnvironment: ["MAX_QUEUE_LENGTH"],
      }),
    ownerReady: () => true,
    stat: (path: string) =>
      path.endsWith("auth-password-pepper")
        ? Promise.resolve({ isFile: () => true, size: 32 })
        : Promise.reject(Object.assign(new Error(path), { code: "ENOENT" })),
  };

  it("reports idle, failed and shadowed state with read-only queries", async () => {
    const run = show(["latex-renderer-api.service"]);
    const result = await readSetupDiagnostics({ ...sources, run });
    expect(result?.services).toEqual(
      expect.arrayContaining([
        { service: "latex-renderer-api.service", state: "unavailable" },
        { service: "latex-renderer-web.service", state: "idle" },
        { service: "latex-renderer-status.socket", state: "running" },
        { service: "latex-renderer-update-manager.service", state: "idle" },
      ]),
    );
    expect(run.mock.calls.every(([action]) => action === "show")).toBe(true);
    expect(result).toMatchObject({
      ownerReady: true,
      credentials: expect.arrayContaining([
        { id: "password-pepper", ready: true },
      ]) as unknown,
      warnings: expect.arrayContaining([
        { code: "HOST_VALUE_SHADOWED", setting: "runtime.maxQueueLength" },
      ]) as unknown,
      cloudflareExternalSteps: [],
    });
    expect(JSON.stringify(result)).not.toContain("/etc/latex-renderer");
  });

  it.each(["standalone", "cloudflare"])(
    "reports the services of a %s host from before managed ingress",
    async (mode) => {
      const legacy = importServerSetupReview(
        [
          `DEPLOYMENT_MODE=${mode}`,
          `AUTH_MODE=${mode === "standalone" ? "password" : "cloudflare-access"}`,
          "PUBLIC_ORIGIN=https://renderer.example.test",
          "RENDERER_PUBLIC_URL=https://renderer.example.test",
          "DATABASE_PATH=/fixture/db",
          "STORAGE_ROOT=/fixture/storage",
          `RENDERER_IMAGE=sha256:${"a".repeat(64)}`,
          ...(mode === "cloudflare"
            ? [
                "CLOUDFLARE_ACCESS_ISSUER=https://team.cloudflareaccess.com",
                `CLOUDFLARE_ADMIN_AUDIENCE=${"b".repeat(64)}`,
                `CLOUDFLARE_REMOTE_MCP_AUDIENCE=${"c".repeat(64)}`,
              ]
            : []),
        ].join("\n"),
      );
      expect(legacy.deployment.ingress).toBeNull();
      const result = await readSetupDiagnostics({
        readHost: () =>
          Promise.resolve({
            current: legacy,
            overrides: {},
            configuredEnvironment: [],
          }),
        ownerReady: () => true,
        run: show(),
      });
      expect(result?.cloudflareExternalSteps).toEqual(
        mode === "standalone"
          ? []
          : [
              "configure-public-dns-and-https",
              "configure-and-run-tunnel-connector",
              "configure-access-applications-and-audiences",
            ],
      );
      const services = result?.services.map(({ service }) => service);
      expect(services).toContain("latex-renderer-api.service");
      expect(services).not.toContain("latex-renderer-ingress.service");
      expect(
        services?.includes("latex-renderer-standalone-gateway.service"),
      ).toBe(mode === "standalone");
    },
  );

  it.each([
    [[], "idle"],
    [["latex-renderer-lan-renew.service"], "unavailable"],
  ])(
    "reports the LAN renewal with failed units %j as %s",
    async (failed, state) => {
      const { ingress } = current.deployment;
      if (ingress?.mode !== "standalone")
        throw new Error("Expected a standalone ingress");
      const lan = {
        ...current,
        deployment: {
          ...current.deployment,
          ingress: { ...ingress, tlsProvider: "automatic" as const },
        },
      };
      const result = await readSetupDiagnostics({
        ...sources,
        readHost: () =>
          Promise.resolve({
            current: lan,
            overrides: {},
            configuredEnvironment: [],
          }),
        run: show(failed),
      });
      expect(result?.services).toContainEqual({
        service: "latex-renderer-lan-renew.service",
        state,
      });
    },
  );

  it("asks systemd for every unit when no runner is given", async () => {
    const run = show();
    execFileSync.mockImplementation((_file: string, args: string[]) =>
      run(...args),
    );
    const result = await readSetupDiagnostics(sources);
    expect(result?.services).toContainEqual({
      service: "latex-renderer-status.socket",
      state: "running",
    });
    expect(result?.services.map(({ state }) => state)).not.toContain("unknown");
  });

  it("marks what it cannot read instead of failing the status", async () => {
    const fail = () => {
      throw new Error("private detail");
    };
    const result = await readSetupDiagnostics({
      ...sources,
      run: fail,
      ownerReady: fail,
    });
    expect(result?.ownerReady).toBeNull();
    expect(new Set(result?.services.map(({ state }) => state))).toEqual(
      new Set(["unknown"]),
    );
    await expect(
      readSetupDiagnostics({
        ...sources,
        readHost: () => Promise.reject(new Error()),
      }),
    ).resolves.toBeNull();
  });

  it("adds the diagnostics to config status", async () => {
    const diagnostics = { ownerReady: false, services: [] };
    const { code, result } = await run(
      ["config", "status"],
      host({ setupDiagnostics: () => diagnostics }),
    );
    expect(code).toBe(0);
    expect(result).toMatchObject({ status: "inspected", diagnostics });
    expect((await run(["config", "status"])).result).not.toHaveProperty(
      "diagnostics",
    );
  });
});
