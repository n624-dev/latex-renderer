import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runServerConfigCommand } from "../deploy/scripts/server-config-cli.mjs";
import {
  hostnameAddresses,
  hostnameMethodsProven,
  hostnameOrigin,
} from "../deploy/scripts/public-address-return-host.mjs";
import {
  runHostnameTerminal,
  type HostnameTerminalHost,
} from "../deploy/scripts/public-address-return-terminal.mjs";
import { terminalMessages } from "../packages/server-setup-core/src/terminal-messages.mjs";
import { displayLocales } from "../packages/shared/src/locale.js";
import { generateManagedIngressFiles } from "../packages/server-setup-core/src/ingress-management.mjs";
import { custom } from "./fixtures/online-ingress.js";

const old = "https://old.example.test:8443";
const target = "https://new.example.test:8443";
const generation = "b".repeat(48);
const reviewSha256 = "c".repeat(64);
const confirmationSha256 = "d".repeat(64);
const now = Date.UTC(2026, 2, 1);

beforeEach(() => {
  vi.useFakeTimers({ now, toFake: ["Date"] });
  vi.stubEnv("N624_SETUP_LOCALE", "en");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

function fixture(operation = "change", fault = "", replay = "") {
  const signals = new EventEmitter();
  const lines: string[] = [];
  const results: Record<string, unknown>[] = [];
  const input = Object.assign(new PassThrough(), {
    isTTY: true,
    isRaw: false,
    setRawMode(value: boolean) {
      this.isRaw = value;
    },
  });
  const close = vi.fn();
  const answers: string[] = [];
  const committed = vi.fn();
  const run = vi.fn<HostnameTerminalHost["runInstalledHostname"]>(
    async (command, terminal) => {
      if (fault === "unproven")
        throw Object.assign(new Error("private provider credential"), {
          code: "HOSTNAME_METHODS_UNPROVEN",
        });
      if (fault === "private") throw new Error("private provider credential");
      if (command.operation === "recover" && fault === "rollback")
        return { recovered: true, rolledBack: true };
      const recovering = command.operation === "recover";
      const accessScope = "local";
      const expiresAt = now + 300000;
      const methods: ("password" | "oidc")[] = ["password", "oidc"];
      const pair = {
        generation,
        currentOrigin: old,
        destinationOrigin: target,
        accessScope,
      };
      if (command.operation !== "recover") {
        const plan = Object.freeze({
          ...pair,
          operation: command.operation,
          previousOrigin: command.operation === "consume" ? target : null,
          credentialChanges: [],
          generatedConfigChanges: ["nginx"],
          units: ["latex-renderer-ingress.service"],
          recordSha256: null,
          reviewSha256,
        });
        if ((await terminal.approve(plan)) !== reviewSha256) throw new Error();
        if (fault === "paste") terminal.check();
      }
      terminal.ready({
        origin: target,
        generation,
        accessScope,
        expiresAt,
        methods,
        committed: recovering,
      });
      if (recovering) return { recovered: true, committed: true };
      const review = Object.freeze({
        ...pair,
        methods,
        expiresAt,
        confirmationSha256,
        adminRead: target + "/admin/api/v1/me",
        ...(fault === "generation" ? { generation: "a".repeat(48) } : {}),
        ...(fault === "target" ? { destinationOrigin: old } : {}),
        ...(fault === "methods" ? { methods: ["password"] as const } : {}),
        ...(fault === "extended" ? { expiresAt: expiresAt + 1 } : {}),
      });
      const backend = new AbortController();
      if (fault === "expired") backend.abort();
      const confirm = terminal.confirm;
      if ((await confirm(review, backend.signal)) !== confirmationSha256)
        throw new Error();
      if (fault === "late") vi.setSystemTime(expiresAt);
      if (fault === "disconnect") signals.emit("SIGHUP");
      if (fault === "repeat") await confirm(review, backend.signal);
      terminal.checkCommit();
      if (fault === "reuse") terminal.checkCommit();
      committed();
      return { installed: true };
    },
  );
  const host: HostnameTerminalHost = {
    euid: () => (fault === "uid" ? 1000 : 0),
    signals,
    runInstalledHostname: run,
    openTerminal: () => ({
      input,
      close,
      write(line) {
        lines.push(line);
        let answer: string | undefined;
        if (line.includes(terminalMessages("en").hostnameInput))
          answer =
            fault === "invalid" ? "https://user:secret@bad.test" : target;
        if (line.includes("RECOVER")) answer = "RECOVER";
        const word = /(CHANGE|RETURN|COMMIT) https:\/\/[^ ]+ [a-f0-9]{12}/.exec(
          line,
        )?.[0];
        if (word) {
          answers.push(word);
          answer = word;
          if (word.startsWith("COMMIT")) {
            if (fault === "escape") answer = "\x1b";
            if (fault === "decline") answer = "";
            if (fault === "replay") answer = replay;
          } else if (fault === "paste") answer += "\rCOMMIT";
          else if (fault === "reject") answer = "yes";
        }
        if (answer !== undefined)
          queueMicrotask(() => input.write(answer + "\r"));
      },
    }),
  };
  const hostname = vi.fn((_release: string, action: string) =>
    runHostnameTerminal(action, host),
  );
  const state = vi.fn(() => ({
    release: "/trusted",
    configured: true,
    hasDb: true,
    installationPending: operation === "recover" || fault === "pending",
    preparation: null,
  }));
  const dispatch = (extra: string[] = []) =>
    runServerConfigCommand(
      ["config", "hostname", operation, ...extra],
      {
        state,
        authorized: fault !== "permission",
        invokingUid: 0,
        hostname,
        installed: () => {
          throw new Error("Unexpected dispatch");
        },
        machineIdentity: () => "",
      },
      {
        input: Object.assign(new PassThrough(), { isTTY: fault !== "pipe" }),
        terminal: Object.assign(new PassThrough(), { isTTY: true }),
        output(result) {
          results.push(result);
        },
      },
    );
  return {
    dispatch,
    hostname,
    run,
    committed,
    close,
    input,
    lines,
    results,
    answers,
    state,
  };
}

it("keeps every live method combination closed pending hosted evidence", () => {
  for (const [passwordEnabled, oidcEnabled] of [
    [true, false],
    [false, true],
    [true, true],
  ] as const)
    expect(
      hostnameMethodsProven({
        backend: "native",
        passwordEnabled,
        oidcEnabled,
      }),
    ).toBe(false);
  expect(hostnameMethodsProven({ backend: "cloudflare-access" })).toBe(false);
});

it.each(["change", "return"])(
  "reports unavailable %s before either approval",
  async (operation) => {
    const f = fixture(operation, "unproven");
    expect(await f.dispatch()).toBe(3);
    expect(f.answers).toEqual([]);
    expect(f.committed).not.toHaveBeenCalled();
    expect(f.results[0]?.error).toEqual({
      code: "HOSTNAME_METHODS_UNPROVEN",
      message: terminalMessages("en").hostnameUnproven,
    });
  },
);

it.each(["change", "return"])(
  "dispatches %s with two private, distinct decisions",
  async (operation) => {
    const f = fixture(operation);
    expect(await f.dispatch()).toBe(0);
    expect(f.hostname).toHaveBeenCalledExactlyOnceWith("/trusted", operation);
    expect(f.run.mock.calls[0]?.[0]).toEqual(
      operation === "change"
        ? { operation: "publish", publicOrigin: target }
        : { operation: "consume" },
    );
    expect(f.answers).toHaveLength(2);
    expect(f.committed).toHaveBeenCalledOnce();
    expect(f.close).toHaveBeenCalledOnce();
    expect(f.input.isRaw).toBe(false);
    const shown = f.lines.join("");
    for (const text of [
      old,
      target,
      generation,
      target + "/login/",
      target + "/auth/oidc/start",
      "GET " + target + "/admin/api/v1/me",
    ])
      expect(shown).toContain(text);
    expect(shown).not.toContain(reviewSha256);
    expect(shown).not.toContain(confirmationSha256);
    expect(f.results).toEqual([
      {
        format: 1,
        ok: true,
        status: operation === "change" ? "changed" : "returned",
      },
    ]);
  },
);

it.each(["rollback", "committed"])(
  "recovers %s without another commit decision",
  async (fault) => {
    const f = fixture("recover", fault);
    expect(await f.dispatch()).toBe(0);
    expect(f.results[0]?.status).toBe(
      fault === "rollback" ? "restored" : "completed",
    );
    expect(f.answers).toEqual([]);
    expect(f.lines.join("").includes("/admin/api/v1/me")).toBe(
      fault === "committed",
    );
    expect(f.committed).not.toHaveBeenCalled();
  },
);

it.each([
  "permission",
  "pipe",
  "uid",
  "pending",
  "private",
  "invalid",
  "reject",
  "paste",
  "decline",
  "escape",
  "expired",
  "late",
  "disconnect",
  "generation",
  "methods",
  "target",
  "extended",
  "repeat",
  "reuse",
])("refuses %s and keeps diagnostics private", async (fault) => {
  const f = fixture("change", fault);
  expect(await f.dispatch()).not.toBe(0);
  expect(f.committed).not.toHaveBeenCalled();
  expect(JSON.stringify(f.results)).not.toMatch(
    /secret|provider credential|example\.test|COMMIT|[a-f0-9]{48}/,
  );
  if (["permission", "pipe", "pending"].includes(fault))
    expect(f.hostname).not.toHaveBeenCalled();
});

it("reports retained recovery without forwarding the private failure", async () => {
  const f = fixture("recover", "private");
  expect(await f.dispatch()).not.toBe(0);
  expect(f.results[0]?.error).toMatchObject({
    code: "RECOVERY_REQUIRED",
    message:
      "Setup was interrupted. Check server config status before running server config hostname recover.",
  });
  expect(JSON.stringify(f.results)).not.toContain(
    "private provider credential",
  );
});

it("cannot replay a previous terminal answer for the same destination", async () => {
  const prior = fixture();
  expect(await prior.dispatch()).toBe(0);
  const f = fixture("change", "replay", prior.answers[1]);
  expect(await f.dispatch()).not.toBe(0);
  expect(f.committed).not.toHaveBeenCalled();
});

it.each(["--yes", "--help", "--format=text", "--approval", "--", target])(
  "refuses extra input %s before inspecting state",
  async (arg) => {
    const f = fixture();
    expect(await f.dispatch([arg])).not.toBe(0);
    expect(f.state).not.toHaveBeenCalled();
  },
);

it.each([
  "https://new.example:0",
  "https://127.0.0.1",
  "https://[::1]",
  "http://new.example",
  "https://new.example/",
  "https://New.example",
  "https://new.example?q=1",
])("rejects noncanonical hostname %s", (value) => {
  expect(() => hostnameOrigin(value)).toThrow();
});
it("requires direct local resolution for every answer on both names", async () => {
  const oldIngress = { ...custom, publicOrigin: old };
  const interfaces = () => ({ lo: [{ address: "127.0.0.1", internal: true }] });
  const answer = { address: "127.0.0.1" };
  for (const name of ["old.example.test", "new.example.test"]) {
    const resolve = (host: string) =>
      Promise.resolve(
        host === name ? [answer, { address: "192.0.2.1" }] : [answer],
      );
    await expect(
      hostnameAddresses(oldIngress, target, resolve, interfaces),
    ).rejects.toThrow();
  }
  const resolve = () => Promise.resolve([answer]);
  await expect(
    hostnameAddresses(oldIngress, target, resolve, interfaces),
  ).resolves.toContain(answer.address);
  await expect(
    hostnameAddresses(
      oldIngress,
      "https://new.example.test",
      resolve,
      interfaces,
    ),
  ).rejects.toThrow();
  await expect(
    hostnameAddresses(
      { ...oldIngress, tlsProvider: "automatic" },
      target,
      resolve,
      interfaces,
    ),
  ).rejects.toThrow();
});

it.each(displayLocales)(
  "explains owner sign-in and confirmation in %s",
  (locale) => {
    const t = terminalMessages(locale);
    expect(t.hostnameUnproven.trim()).not.toBe("");
    if (locale !== "en")
      expect(t.hostnameUnproven).not.toBe(
        terminalMessages("en").hostnameUnproven,
      );
    expect(t.hostnameOwner).toContain("{origin}");
    expect(t.hostnameOwner).toContain("{time}");
    expect(t.hostnameType).toContain("{word}");
  },
);

it("keeps the destination authority and the original owner paths through the managed proxy", () => {
  const { nginx } = generateManagedIngressFiles({
    ...custom,
    publicOrigin: target,
  });
  for (const header of [
    "Host new.example.test:8443",
    "X-Forwarded-Host new.example.test:8443",
    "X-Forwarded-Proto https",
  ])
    expect(nginx).toContain("proxy_set_header " + header + ";");
  for (const location of [
    "= /auth/password/login",
    "= /auth/oidc/start",
    "= /auth/oidc/callback",
    "~ ^/auth(/|$)",
    "~ ^/admin/api(/|$)",
    "~ ^/admin/v1(/|$)",
  ]) {
    const block = nginx.split("location " + location + " {")[1]?.split("}")[0];
    expect(block).toContain("proxy_pass http://127.0.0.1:3102;");
  }
  expect(nginx).toContain("location / { proxy_pass http://127.0.0.1:3101; }");
});
