import { displayLocales } from "../packages/shared/src/locale.js";
import { terminalMessages } from "../packages/server-setup-core/src/terminal-messages.mjs";
import { PassThrough, Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
  parseServerConfigArgs,
  runServerConfigCommand,
} from "../deploy/scripts/server-config-cli.mjs";
import { readSetupDiagnostics } from "../deploy/scripts/server-setup-diagnostics.mjs";
import { setupTexts } from "../deploy/scripts/setup-messages.mjs";
import type { OidcConfirmationPrompts } from "../deploy/scripts/authentication-change.mjs";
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
    "ingress-policy",
    "backup-retention",
  ].map((name) => ["config", name]),
  ["auth", "prepare-owner"],
  ["auth", "oidc"],
  ["auth", "return"],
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

async function run(
  args: string[],
  context: Parameters<typeof runServerConfigCommand>[1] = host(),
) {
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

describe("server auth return", () => {
  const command = ["auth", "return"];
  const sensitive = "private-provider-query";
  const failure = Object.assign(new Error(sensitive), {
    setupCode: sensitive,
    publicMessage: sensitive,
    status: 75,
  });
  function fixture() {
    const input = Object.assign(new PassThrough(), {
      isTTY: true,
      isRaw: false,
    });
    const terminal = Object.assign(new PassThrough(), { isTTY: true });
    const state = vi.fn<() => unknown>(host().state);
    const authenticationReturn = vi
      .fn<() => Promise<boolean>>()
      .mockResolvedValue(true);
    const context = { ...host(), authenticationReturn, state };
    async function invoke(args = command) {
      const output =
        vi.fn<(result: Record<string, unknown>, text?: string) => void>();
      const code = await runServerConfigCommand(args, context, {
        input,
        terminal,
        output,
      });
      expect(terminal.readableLength).toBe(0);
      expect(output).toHaveBeenCalledOnce();
      expect(JSON.stringify(output.mock.calls)).not.toContain(sensitive);
      const [result = {}, text] = output.mock.calls[0] ?? [];
      return { code, result, text };
    }
    return { input, terminal, state, context, authenticationReturn, invoke };
  }

  it("rejects extra inputs, bypasses and noninteractive use before host access", async () => {
    const f = fixture();
    for (const args of [
      ["config", "return"],
      ["auth", "oidc", "return"],
      ...[
        ["POLICY"],
        ["RETAINED"],
        ["RETURN POLICY"],
        ["--"],
        ["--owner-id", "user_" + "a".repeat(32)],
        ["--pairing", sensitive],
        ["--approval", "v1." + "a".repeat(64)],
        ["--yes"],
        ["--secrets-stdin"],
        ["--file", sensitive],
        ["--non-interactive"],
        ["--format=json", "--format=text"],
        ["--help", "--owner-id", sensitive],
        ["--format=text", sensitive],
      ].map((extra) => [...command, ...extra]),
    ]) {
      expect((await f.invoke(args)).code).toBe(2);
    }
    f.context.authorized = false;
    expect((await f.invoke()).code).toBe(3);
    f.context.authorized = true;
    f.input.isRaw = true;
    expect((await f.invoke()).code).toBe(2);
    f.input.isRaw = false;
    f.input.isTTY = false;
    expect((await f.invoke()).code).toBe(2);
    f.input.isTTY = true;
    f.terminal.isTTY = false;
    expect((await f.invoke()).code).toBe(2);
    expect(f.state).not.toHaveBeenCalled();
    expect(f.authenticationReturn).not.toHaveBeenCalled();
  });

  it("requires an idle installed host and masks state and terminal errors", async () => {
    const f = fixture();
    for (const missing of [
      { release: undefined },
      { configured: false },
      { hasDb: false },
    ]) {
      f.state.mockReturnValueOnce({ ...host().state(), ...missing });
      expect((await f.invoke()).code).toBe(2);
    }
    for (const pending of [
      { installationPending: true },
      { preparation: {} },
    ]) {
      f.state.mockReturnValueOnce({ ...host().state(), ...pending });
      expect((await f.invoke()).code).toBe(5);
    }
    f.state.mockRejectedValueOnce(failure);
    expect((await f.invoke()).code).toBe(4);
    expect(f.authenticationReturn).not.toHaveBeenCalled();
    f.authenticationReturn.mockRejectedValueOnce(failure);
    const failed = await f.invoke([...command, "--format=text"]);
    expect(failed.code).toBe(4);
    expect(failed.text).toContain("server config status");
    expect(failed.result).toMatchObject({
      ok: false,
      error: { code: "OPERATION_FAILED" },
    });
    f.authenticationReturn.mockResolvedValueOnce(false);
    expect(await f.invoke()).toMatchObject({
      code: 2,
      result: { ok: false, error: { code: "RETURN_CANCELLED" } },
    });
    expect(f.authenticationReturn).toHaveBeenCalledTimes(2);
  });

  it.each(displayLocales)(
    "explains the private review and cancellation in %s",
    async (locale) => {
      try {
        vi.stubEnv("N624_SETUP_LOCALE", locale);
        const t = terminalMessages(locale);
        const f = fixture();
        const help = await f.invoke([...command, "--help", "--format=text"]);
        expect(f.state).not.toHaveBeenCalled();
        expect(help.text?.replace(/\s/g, "")).toContain(
          t.returnSafety.replace(/\s/g, ""),
        );
        expect(help.text?.replace(/\s/g, "")).toContain("/login/recovery/");
        expect(help.text).toContain("POLICY");
        expect(help.text).toContain("RETAINED");
        f.authenticationReturn.mockResolvedValueOnce(false);
        expect((await f.invoke([...command, "--format=text"])).text).toContain(
          t.returnCancelled,
        );
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );
});

describe("server auth oidc", () => {
  const command = ["auth", "oidc"];
  const owner = "user_" + "a".repeat(32);
  const confirm = [...command, "confirm", "--owner-id", owner];
  const discard = [...command, "discard"];
  const since = "2026-12-28T10:00:00.000Z";
  const status = { currentConfirmed: false, present: true, since };
  const privateValue = "never-print-this-session";

  function terminalFixture() {
    const input = Object.assign(new PassThrough(), { isTTY: true });
    const terminal = Object.assign(new PassThrough(), { isTTY: true });
    let prompts = "";
    terminal.on("data", (chunk: Buffer) => {
      prompts += chunk.toString();
    });
    async function execute(args: string[], api: Record<string, unknown>) {
      const output = vi.fn();
      const installed = vi.fn<(release: string) => typeof api>(() => api);
      const code = await runServerConfigCommand(
        args,
        { ...host(), installed },
        { input, terminal, output },
      );
      expect(installed).toHaveBeenCalledWith("release");
      expect(output).toHaveBeenCalledOnce();
      expect(input.listenerCount("keypress")).toBe(0);
      expect(JSON.stringify(output.mock.calls)).not.toContain(privateValue);
      expect(prompts).not.toContain(privateValue);
      return { code, output, prompts };
    }
    return { input, execute };
  }

  it.each(displayLocales)(
    "localizes OIDC help and status without changing JSON in %s",
    async (locale) => {
      try {
        vi.stubEnv("N624_SETUP_LOCALE", locale);
        const t = terminalMessages(locale);
        const help = await run([...command, "--help", "--format=text"]);
        expect(help.text?.replace(/\s+/g, "")).toContain(
          t.oidcHelp.replace(/\s+/g, ""),
        );
        expect(help.text?.replace(/\s+/g, "")).toContain(
          t.oidcLeak.replace(/\s+/g, ""),
        );
        const api = host({
          setupOidcRetentionStatus: () => ({
            ...status,
            secret: privateValue,
            generationId: "excluded",
          }),
        });
        const args = [...command, "status"];
        const json = await run(args, api);
        expect(json.result).toStrictEqual({ format: 1, ok: true, ...status });
        const text = await run([...args, "--format=text"], api);
        expect(text.result).toEqual(json.result);
        expect(text.text).toContain(t.oidcUnconfirmed);
        expect(text.text).toContain(t.oidcRetained.replace("{since}", since));
        expect(text.text).not.toContain(privateValue);
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it("rejects non-root, non-terminal mutations and unsupported input before reading secrets", async () => {
    const state = vi.fn();
    expect(
      (
        await run([...command, "status"], {
          ...host(),
          state,
          authorized: false,
        })
      ).code,
    ).toBe(3);
    for (const args of [
      command,
      [...command, "confirm"],
      [...command, "confirm", "--owner-id", "owner@example.test"],
      [...confirm, "--owner-id", owner],
      [...discard, "--owner-id", owner],
      [...discard, "--yes"],
      [...confirm, "--approval", "v1." + "a".repeat(64)],
      [...confirm, "--secrets-stdin"],
      [...confirm, "--oidc-client-secret-file", privateValue],
      [...confirm, "--session", privateValue],
      [...command, "status", privateValue],
      [...discard, "--"],
      [...discard, "--format=json", "--format=text"],
    ]) {
      const result = await run(args, { ...host(), state });
      expect(result.code).toBe(2);
      expect(JSON.stringify(result)).not.toContain(privateValue);
    }
    expect(state).not.toHaveBeenCalled();
    const mutation = vi.fn();
    for (const args of [confirm, discard]) {
      const result = await run(
        args,
        host({
          confirmSetupOidcGeneration: mutation,
          reviewSetupOidcDiscard: mutation,
        }),
      );
      expect(result.result.error).toMatchObject({
        code: "OIDC_TERMINAL_REQUIRED",
      });
    }
    expect(mutation).not.toHaveBeenCalled();
  });

  it("requires a guarded installed host and filters malformed results and errors", async () => {
    const installed = vi.fn();
    const args = [...command, "status"];
    const missing = await run(args, {
      ...host(),
      state: () => ({ configured: true, hasDb: true }),
      installed,
    });
    expect(missing.code).not.toBe(0);
    expect(installed).not.toHaveBeenCalled();
    for (const setupOidcRetentionStatus of [
      () => ({ ...status, since: privateValue }),
      () => ({ ...status, present: false }),
      () => ({ ...status, currentConfirmed: privateValue }),
      () => {
        throw Object.assign(new Error(privateValue), {
          setupCode: privateValue,
          publicMessage: privateValue,
        });
      },
    ]) {
      const result = await run(args, host({ setupOidcRetentionStatus }));
      expect(result.code).toBe(4);
      expect(JSON.stringify(result)).not.toContain(privateValue);
    }
  });

  it("returns the in-process review only after login and deliberate confirmation", async () => {
    const { input, execute } = terminalFixture();
    const review = Symbol();
    const received = vi.fn();
    const result = await execute(confirm, {
      async confirmSetupOidcGeneration(
        id: string,
        prompts: OidcConfirmationPrompts,
      ) {
        const login = prompts.waitForSignIn();
        input.write("\r");
        await login;
        const response = prompts.approve(review);
        input.write("CONFIRM\r");
        received(id, await response);
        return true;
      },
    });
    expect(received).toHaveBeenCalledWith(owner, review);
    expect(result.prompts).toContain("CONFIRM");
    expect(result.output).toHaveBeenCalledWith({
      format: 1,
      ok: true,
      status: "confirmed",
    });
    const retry = await execute(confirm, {
      confirmSetupOidcGeneration: () => true,
    });
    expect(retry.prompts).toBe(result.prompts);
    expect(retry.code).toBe(0);
  });

  it.each(["cancel", "interrupt", "timeout", "wrong final word"])(
    "closes the pending terminal reader on %s",
    async (reason) => {
      const { input, execute } = terminalFixture();
      const closed = vi.fn();
      const result = await execute(confirm, {
        async confirmSetupOidcGeneration(
          _id: string,
          prompts: OidcConfirmationPrompts,
        ) {
          let pending: Promise<unknown> = prompts.waitForSignIn();
          if (reason === "wrong final word") {
            input.write("\r");
            await pending;
            pending = prompts.approve(Symbol());
          }
          void pending.catch(closed);
          if (reason === "timeout")
            throw Object.assign(new Error(privateValue), {
              code: "OIDC_CANCELLED",
            });
          input.write(reason === "interrupt" ? "\u0003" : "cancel\r");
          await pending;
          return true;
        },
      });
      expect(result.code).toBe(2);
      expect(result.output.mock.calls[0]).toMatchObject([
        { error: { code: "OIDC_CANCELLED" } },
      ]);
      expect(closed).toHaveBeenCalledOnce();
      expect(input.isPaused()).toBe(true);
    },
  );

  it("requires DISCARD for the reviewed copy and never calls legacy discard", async () => {
    const legacy = vi.fn();
    const { execute } = terminalFixture();
    expect(
      (await execute(discard, { discardSetupOidcRetention: legacy })).code,
    ).toBe(4);
    expect(legacy).not.toHaveBeenCalled();
    for (const answer of ["", "CONFIRM", privateValue, "DISCARD"]) {
      const tty = terminalFixture();
      const result = await tty.execute(discard, {
        async reviewSetupOidcDiscard(
          approve: (since: string) => Promise<boolean>,
        ) {
          const response = approve(since);
          tty.input.write(answer + "\r");
          return (await response) ? "discarded" : "cancelled";
        },
      });
      expect(result.prompts).toContain(since);
      expect(result.prompts).toContain("DISCARD");
      expect(result.code).toBe(answer === "DISCARD" ? 0 : 2);
    }
  });
});

describe("server config help and output", () => {
  it.each([
    ["config", "apply"],
    ["auth", "prepare-owner"],
  ])(
    "uses the launcher locale only for text help on %s %s",
    async (verb, action) => {
      const args = [verb, action, "--help"];
      try {
        vi.stubEnv("N624_SETUP_LOCALE", "en");
        const original = await run(args);
        expect(original.code).toBe(0);
        expect(original.text).toBeUndefined();
        vi.stubEnv("N624_SETUP_LOCALE", "ja_JP.UTF-8");
        expect(await run([...args, "--format=json"])).toEqual(original);
        const { text, result } = await run([...args, "--format=text"]);
        expect(result).toEqual(original.result);
        expect(text).toContain(terminalMessages("ja").usage + ":");
        expect(text).toContain(`server ${verb} ${action}`);
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it.each(displayLocales)("localizes text only for %s", async (locale) => {
    const args = ["config", "apply", "--help"];
    const bad = ["config", "apply", "--approval", "x", "--reason", ""];
    try {
      vi.stubEnv("N624_SETUP_LOCALE", "en");
      const original = await run(args);
      const error = await run(bad);
      vi.stubEnv("N624_SETUP_LOCALE", locale);
      const t = terminalMessages(locale);
      const { result, text } = await run([...args, "--format=text"]);
      expect(result).toEqual(original.result);
      expect(text).toContain(t.usage + ":");
      expect(text).toContain(t.example + ":");
      expect(text).toContain("--approval ID");
      expect(text).toContain(t.approvalHelp);
      if (locale !== "en") expect(text).toContain(t.samePreview);
      const failure = await run([...bad, "--format=text"]);
      expect(failure.result).toEqual(error.result);
      expect(failure.text).toContain("INVALID_INPUT");
      if (locale !== "en")
        expect(failure.text).not.toContain("Check the command");
      const permission = await run(["config", "list", "--format=text"], {
        ...host(),
        authorized: false,
      });
      expect(permission.code).toBe(3);
      expect(permission.text).toContain("PERMISSION_DENIED");
      expect(permission.text).toContain("sudo");
      const status = await run(["config", "status", "--format=text"]);
      expect(status.result.output).toHaveProperty("warning");
      expect(JSON.stringify(status.result.output)).toContain("Automatic mode");
      expect(status.text).toContain("http-services.mjs stop");
      for (const rendered of [text, failure.text, permission.text, status.text])
        expect(rendered).not.toMatch(
          /undefined|\{\w+\}|\u00b7|[\u2190-\u21ff]/u,
        );
      if (locale !== "en") expect(status.text).not.toContain("Automatic mode");
    } finally {
      vi.unstubAllEnvs();
    }
  });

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
        "--owner-id": "user_" + "1".repeat(32),
        "--approval": "v1." + "a".repeat(64),
        "--format": "text",
        "--scope": "existing",
      };
      for (const flag of flags) {
        const [name = "", placeholder] = flag.split(" ");
        expect(() =>
          parseServerConfigArgs([
            ...command,
            ...(command[1] === "oidc"
              ? [name === "--owner-id" ? "confirm" : "status"]
              : []),
            ...(command[1] === "ingress-policy"
              ? name === "--approval"
                ? ["apply", "adopt"]
                : ["status"]
              : []),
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

  it.each([
    ["timed", 1],
    ["final", 2],
    ["individual", 3],
    ["latest", 4],
    ["all", 5],
  ] as const)(
    "prints the stored Project mode as %s in text",
    async (word, code) => {
      const context = host({
        readSetupHost: () => ({
          current,
          overrides: { PROJECT_OUTPUT_MODE: code },
          inventory: [],
        }),
      });
      const result = await run(
        ["config", "get", "operator.projectOutputMode", "--format=text"],
        context,
      );
      expect(result.result.setting).toMatchObject({
        override: code,
        effective: code,
      });
      expect(result.text).toContain("effective: " + word);
      expect(result.text).toContain("override: " + word);
    },
  );

  it.each(displayLocales.filter((locale) => locale !== "en"))(
    "uses %s for both get rows and keeps zero in JSON",
    async (locale) => {
      const context = host({
        readSetupHost: () => ({
          current,
          overrides: { ALLOW_PROJECT_ARTIFACT_PINNING: 0 },
          inventory: [],
        }),
      });
      const args = ["config", "get", "ALLOW_PROJECT_ARTIFACT_PINNING"];
      try {
        vi.stubEnv("N624_SETUP_LOCALE", "en");
        const json = await run(args, context);
        vi.stubEnv("N624_SETUP_LOCALE", locale);
        expect(await run([...args, "--format=json"], context)).toEqual(json);
        const { code, result, text } = await run(
          [...args, "--format=text"],
          context,
        );
        expect(code).toBe(0);
        expect(result).toEqual(json.result);
        expect(result).toMatchObject({
          setting: { host: 1, override: 0, effective: 0 },
          inventory: { default: 1, effective: 0 },
        });
        const { storageNo, storageYes } = setupTexts(locale);
        if (!storageNo || !storageYes)
          throw new Error(`Missing storage permission labels for ${locale}`);
        expect(text?.match(/^ {2}effective: .*$/gm)).toEqual([
          "  effective: " + storageNo,
          "  effective: " + storageNo,
        ]);
        expect(text).toContain("host: " + storageYes);
        expect(text).toContain("override: " + storageNo);
        expect(text).toContain(
          "reason: Long-term storage of Project results. Use allow or deny.",
        );
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it.each([
    [1, "期限付き"],
    [2, "最終版のみ"],
    [3, "選んだ変換"],
    [4, "成功した最新の変換"],
    [5, "成功した変換すべて"],
  ] as const)(
    "shows mode %i in Japanese settings and inventory",
    async (mode, label) => {
      const context = host({
        readSetupHost: () => ({
          current,
          overrides: {
            PROJECT_OUTPUT_MODE: mode,
            ALLOW_PROJECT_ARTIFACT_PINNING: 0,
          },
          inventory: [
            {
              environment: "OTHER",
              file: "renderer.env",
              effective: 1,
              reason: "allow",
            },
            {
              environment: "SECRET",
              file: "renderer.env",
              effective: "hidden-value",
              secret: true,
            },
          ],
        }),
      });
      try {
        vi.stubEnv("N624_SETUP_LOCALE", "ja_JP.UTF-8");
        const { code, result, text } = await run(
          ["config", "list", "--format=text"],
          context,
        );
        expect(code).toBe(0);
        expect(result).toEqual((await run(["config", "list"], context)).result);
        const rows = text?.replace(/ +/g, " ");
        expect(rows).toContain(
          ` operator.projectOutputMode ${label} 最終版のみ ${label} 最終版のみ`,
        );
        expect(rows).toContain(
          ` PROJECT_OUTPUT_MODE renderer.env ${label} SQLite`,
        );
        expect(rows).toContain(
          " operator.allowProjectArtifactPinning いいえ はい いいえ はい",
        );
        expect(rows).toContain(
          " ALLOW_PROJECT_ARTIFACT_PINNING renderer.env いいえ SQLite",
        );
        expect(rows).toContain(" OTHER renderer.env 1 - allow");
        expect(rows).toContain(" SECRET renderer.env (秘密情報)");
        expect(text).not.toContain("hidden-value");
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it("accepts named retention settings and keeps text and wire values separate", async () => {
    const context = host({
      inspectSetupOperation: () => ({
        current,
        overrides: {},
        binding: {},
        unchanged: false,
        units: [],
      }),
    });
    const previewArgs = [
      "config",
      "preview",
      "--set",
      "operator.projectOutputMode=latest",
      "--set",
      "operator.allowProjectArtifactPinning=deny",
      "--format=text",
    ];
    const preview = await run(previewArgs, context);
    expect(preview.text).not.toContain("Apply the reviewed settings?");
    expect(preview.result.diff).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "operator.projectOutputMode",
          before: 2,
          after: 4,
        }),
        expect.objectContaining({
          name: "operator.allowProjectArtifactPinning",
          before: 1,
          after: 0,
        }),
      ]),
    );
    expect(preview.text).toMatch(/operator\.projectOutputMode +final +latest/);
    expect(preview.text).toMatch(
      /operator\.allowProjectArtifactPinning +allow +deny/,
    );
    const get = await run([
      "config",
      "get",
      "PROJECT_OUTPUT_MODE",
      "--format=text",
    ]);
    expect(get.text).toContain("effective: final");
    expect(get.text).not.toContain("minimum:");
    expect((await run(["config", "schema", "--format=text"])).text).toContain(
      "timed|final|individual|latest|all",
    );
    expect((await run(["config", "list", "--format=text"])).text).toMatch(
      /operator\.allowProjectArtifactPinning +allow/,
    );
    const numeric = await run(
      [
        "config",
        "preview",
        "--set",
        "operator.projectOutputMode=4",
        "--set",
        "operator.allowProjectArtifactPinning=0",
      ],
      context,
    );
    expect(numeric.result.diff).toEqual(preview.result.diff);
    try {
      vi.stubEnv("N624_SETUP_LOCALE", "ja");
      const localized = await run(previewArgs, context);
      expect(localized.result).toEqual(preview.result);
      expect(localized.text).toMatch(
        /operator\.projectOutputMode +最終版のみ +成功した最新の変換/,
      );
      expect(localized.text).toMatch(
        /operator\.allowProjectArtifactPinning +はい +いいえ/,
      );
      const schema = await run(["config", "schema", "--format=text"]);
      expect(schema.text).toContain("timed|final|individual|latest|all");
      expect(schema.text).toContain("deny|allow");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each([
    "y",
    "Y",
    "yes",
    "y ",
    "",
    "\u0003",
    "\u001b",
    "stale",
    "json",
    "pipe",
    "redirect",
  ])("reviews config apply on a terminal only, answer %j", async (answer) => {
    const applied = vi.fn();
    const reviewed = {
      current,
      overrides: {},
      binding: { revision: 1 },
      unchanged: false,
      units: [],
    };
    const inspect = vi.fn(() => reviewed);
    const context = host({
      inspectSetupOperation: inspect,
      applySetupOperation: async (...args: unknown[]) => {
        await (args[3] as (value: unknown) => Promise<void>)({
          ...reviewed,
          binding: { revision: answer === "stale" ? 2 : 1 },
        });
        applied(args.at(-1));
        return { unchanged: false };
      },
    });
    const input = Object.assign(new PassThrough(), {
      isTTY: answer !== "pipe",
    });
    const stdout = Object.assign(new PassThrough(), {
      isTTY: answer !== "redirect",
      columns: 26,
    });
    const output = vi.fn();
    let prompts = "";
    stdout.on("data", (chunk: Buffer) => {
      prompts += chunk.toString();
    });
    const unattended = ["pipe", "redirect", "json"].includes(answer);
    const result = runServerConfigCommand(
      [
        "config",
        "apply",
        "--set",
        "runtime.maxQueueLength=71",
        "--reason",
        "review",
        ...(answer === "json" ? ["--format=json"] : []),
      ],
      context,
      { input, stdout, output },
    );
    if (!unattended) {
      await vi.waitFor(() => expect(prompts).toContain("[y/N]"));
      const review = String(output.mock.calls[0]?.[1]);
      expect(review).not.toMatch(/[ \t]+$/m);
      expect(review).toMatch(/ {2}Apply the reviewed\nsettings\?\n$/);
      expect(review.match(/Apply the reviewed/g)).toHaveLength(1);
      expect(prompts.match(/\[y\/N\]/g)).toHaveLength(1);
      expect(output.mock.calls[0]?.[0]).toMatchObject({
        status: "previewed",
        diff: expect.any(Array) as unknown,
      });
      expect(JSON.stringify(output.mock.calls)).not.toMatch(
        /"approval"|v1\.[0-9a-f]{64}/,
      );
      expect(applied).not.toHaveBeenCalled();
      input.write(
        answer === "stale"
          ? "y\r"
          : answer === "\u001b" || answer === "\u0003"
            ? answer
            : answer + "\r",
      );
    }
    expect(await result).toBe(answer === "y" ? 0 : 2);
    expect(applied).toHaveBeenCalledTimes(answer === "y" ? 1 : 0);
    if (answer === "y")
      expect(applied).toHaveBeenCalledWith({ reason: "review" });
    if (answer === "stale")
      expect(output.mock.calls.at(-1)?.[0]).toMatchObject({
        error: { code: "STALE_APPROVAL" },
      });
    if (unattended) expect(inspect).not.toHaveBeenCalled();
    expect(input.listenerCount("keypress")).toBe(0);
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

describe("installed ingress policy command", () => {
  const command = ["config", "ingress-policy"];
  const approval = "v1." + "b".repeat(64);

  it.each(displayLocales)(
    "explains the policy and confirmation in %s",
    async (locale) => {
      try {
        vi.stubEnv("N624_SETUP_LOCALE", locale);
        const t = terminalMessages(locale);
        const ingress = () => ({
          preview: () => ({
            status: "confirmation-required",
            templateVersion: "1.10.1",
            approval,
          }),
          status: () => ({ status: "unmanaged" }),
          apply: () => ({ status: "disabled", audit: "failed" }),
        });
        const call = (...args: string[]) =>
          run([...command, ...args, "--format=text"], { ...host(), ingress });
        expect((await call("--help")).text).toContain(t.ingressPolicy);
        expect((await call("status")).text).toContain(t.ingressUnmanaged);
        const preview = await call("preview", "adopt");
        expect(preview.text).toContain(t.ingressConfirm);
        expect(preview.text).toContain("apply adopt --approval " + approval);
        const applied = await call("apply", "disable", "--approval", approval);
        expect(applied.text).toContain(t.ingressDisabled);
        expect(applied.text).not.toContain(approval);
        expect(applied.result.audit).toBe("failed");
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it("rejects malformed and unauthorized requests before release dispatch", async () => {
    const ingress = vi.fn();
    const context = { ...host(), ingress };
    for (const args of [
      [],
      ["status", "enable"],
      ["status", "--approval", approval],
      ["preview"],
      ["preview", "adopt", "--approval="],
      ["apply", "enable"],
      ["apply", "disable", "--approval", "bad"],
      ["preview", "enable", "--reason", "test"],
      ["apply", "adopt", "--approval", approval, "--approval", approval],
      ["preview", "unknown"],
      ["preview", "adopt", "--scope", "ingress"],
      ["status", "--format=text", "--format=json"],
    ])
      expect((await run([...command, ...args], context)).code).toBe(2);
    const status = [...command, "status"];
    expect((await run(status, { ...context, authorized: false })).code).toBe(3);
    expect(
      (await run(status, { ...context, state: () => ({ release: null }) }))
        .code,
    ).toBe(2);
    expect(
      (
        await run(status, {
          ...context,
          state: () => ({ ...context.state(), installationPending: true }),
        })
      ).code,
    ).toBe(5);
    expect(ingress).not.toHaveBeenCalled();
  });

  it.each(["adopt", "disable", "enable"])(
    "dispatches %s only to the installed policy and filters results",
    async (action) => {
      const preview = vi.fn(() => ({
        status:
          action === "adopt"
            ? "confirmation-required"
            : action === "disable"
              ? "managed"
              : "disabled",
        approval,
        proof: "private",
      }));
      const apply = vi.fn(() => ({
        status: action === "disable" ? "disabled" : "managed",
        audit: "recorded",
        approval,
        contents: "private",
      }));
      const ingress = vi.fn(() => ({ preview, apply }));
      const context = { ...host(), ingress, installed: vi.fn() };
      const reviewed = await run([...command, "preview", action], context);
      expect(ingress).toHaveBeenCalledWith("release");
      expect(preview).toHaveBeenCalledOnce();
      expect(reviewed.result.approval).toBe(approval);
      expect(JSON.stringify(reviewed.result)).not.toContain("private");
      const args = [...command, "apply", action, "--approval", approval];
      const applied = await run(args, context);
      expect(apply).toHaveBeenCalledWith(action, approval);
      expect(applied.result).toMatchObject({
        ok: true,
        action,
        audit: "recorded",
      });
      expect(JSON.stringify(applied.result)).not.toContain("private");
      expect(applied.result).not.toHaveProperty("approval");
      apply.mockImplementationOnce(() => {
        throw Object.assign(new Error("private"), {
          setupCode: "STALE_APPROVAL",
          publicMessage: "private",
        });
      });
      const stale = await run(args, context);
      expect(stale.result).toMatchObject({
        ok: false,
        error: { code: "STALE_APPROVAL" },
      });
      expect(JSON.stringify(stale.result)).not.toContain("private");
      expect(context.installed).not.toHaveBeenCalled();
    },
  );
});

it.each(["y", "Y", "json", "stale"])(
  "binds terminal backup limits to the reviewed preview, %s",
  async (answer) => {
    const previewToken = "b".repeat(64);
    const save = vi.fn();
    const setupBackupRetention = vi.fn((request: { confirmation?: string }) => {
      if (!request.confirmation)
        return {
          status: "review",
          previewToken,
          proposedPlan: { delete: ["old.tar.age"] },
        };
      if (answer === "stale")
        throw new Error("RETENTION_CONFIRMATION_REQUIRED");
      save(request);
      return { status: "confirmed" };
    });
    const input = Object.assign(new PassThrough(), { isTTY: true });
    const stdout = Object.assign(new PassThrough(), { isTTY: true });
    let prompt = "";
    stdout.on("data", (chunk: Buffer) => {
      prompt += chunk.toString();
    });
    const output = vi.fn();
    const result = runServerConfigCommand(
      [
        "config",
        "backup-retention",
        "--max-age-days",
        "7",
        "--max-generations",
        "2",
        "--max-total-bytes",
        "0",
        ...(answer === "json" ? ["--format=json"] : []),
      ],
      host({ setupBackupRetention }),
      { input, stdout, output },
    );
    if (answer !== "json") {
      await vi.waitFor(() => expect(prompt).toContain("[y/N]"));
      expect(output.mock.calls[0]?.[1]).toContain("old.tar.age");
      expect(
        String(output.mock.calls[0]?.[1]).match(
          /Confirm retention and allow cleanup\?/g,
        ),
      ).toHaveLength(1);
      expect(prompt.match(/\[y\/N\]/g)).toHaveLength(1);
      expect(JSON.stringify(output.mock.calls)).not.toContain(previewToken);
      expect(save).not.toHaveBeenCalled();
      input.write((answer === "stale" ? "y" : answer) + "\r");
    }
    const code = await result;
    expect(code === 0).toBe(answer === "y" || answer === "json");
    expect(save).toHaveBeenCalledTimes(answer === "y" ? 1 : 0);
    expect(setupBackupRetention).toHaveBeenCalledTimes(
      answer === "stale" || answer === "y" ? 2 : 1,
    );
    if (answer === "y")
      expect(save).toHaveBeenCalledWith({
        policy: { maxAgeDays: 7, maxGenerations: 2, maxTotalBytes: 0 },
        confirmation: previewToken,
      });
  },
);
