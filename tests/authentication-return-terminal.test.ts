import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import { runServerConfigCommand } from "../deploy/scripts/server-config-cli.mjs";
import { setupTexts } from "../deploy/scripts/setup-messages.mjs";
import { displayLocales } from "../packages/shared/src/locale.js";
import { terminalMessages } from "../packages/server-setup-core/src/terminal-messages.mjs";
import type {
  AuthenticationReturnOidc,
  AuthenticationReturnReview,
} from "../deploy/scripts/authentication-change.mjs";
import {
  runAuthenticationReturnTerminal,
  type AuthenticationReturnMessages,
  type AuthenticationReturnTerminalHost as Host,
} from "../deploy/scripts/authentication-return-terminal.mjs";

const owner = "user_" + "a".repeat(32);
const pairing = "b".repeat(43);
const state = "recovery." + "c".repeat(43);
const browser = {
  state,
  issuer: "https://issuer.example.test",
  remainingMs: () => 1000,
};
const url = browser.issuer + "/authorize?state=" + state;
const reply = { code: "private-response", state, stateCookie: state };
const failure = new Error("Authentication return failed");
type Approve = Parameters<Host["returnSetupAuthentication"]>[0];
type Notify = Parameters<Host["createOidcRecoveryServer"]>[0];

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function fixture(mode: AuthenticationReturnReview["authMode"] = "native") {
  const signals = new EventEmitter();
  const input = Object.assign(new PassThrough(), {
    isTTY: true,
    isRaw: false,
    setRawMode(raw: boolean) {
      this.isRaw = raw;
    },
  });
  const lines: string[] = [];
  const answers = new Map([
    ["choose", "POLICY\r"],
    ["owner", owner + "\r"],
    ["approve", "RETURN POLICY\r"],
  ]);
  const messages = {
    choice: vi.fn(() => "choose"),
    owner: vi.fn(() => "owner"),
    pairing: vi.fn(() => "pair"),
    approve: vi.fn(() => "approve"),
  } satisfies AuthenticationReturnMessages;
  const close = vi.fn();
  const terminal = {
    input,
    close,
    write: (line: string) => {
      const text = line.slice(0, -1);
      lines.push(text);
      const answer = answers.get(text);
      if (answer !== undefined) queueMicrotask(() => input.write(answer));
    },
  };
  let notify!: Notify;
  let approve!: Approve;
  let review!: AuthenticationReturnReview;
  let interaction!: AuthenticationReturnOidc["interact"];
  let exact = false;
  const backend = new AbortController();
  const operations: string[] = [];
  async function run(
    kind: AuthenticationReturnReview["kind"],
    prompt: Approve,
    setup: Parameters<Host["returnSetupAuthentication"]>[1],
  ) {
    operations.push(kind);
    if (mode === "native" || mode === "oidc") {
      if (typeof setup !== "function") throw failure;
      const options = await setup();
      if (options.ownerId !== owner) throw failure;
      interaction = options.interact;
      const received = await interaction(url, backend.signal, browser);
      if (received !== reply) throw failure;
    }
    approve = prompt;
    review = Object.freeze({ kind, authMode: mode });
    exact = (await approve(review)) === review;
    return exact;
  }
  const open = vi.fn(() => terminal);
  const host: Host = {
    euid: () => 0,
    signals,
    openTerminal: open,
    returnSetupAuthentication: (prompt, setup) => run("policy", prompt, setup),
    returnSetupRetainedOidc: (prompt, setup) =>
      run("retained-secret", prompt, setup),
    createOidcRecoveryServer(ready) {
      notify = ready;
      return async (request, signal, target) => {
        if (request !== url || target !== browser || signal.aborted)
          throw failure;
        await ready(pairing, () => {});
        return reply;
      };
    },
  };
  function cleaned() {
    expect(close).toHaveBeenCalledOnce();
    expect(input.isRaw).toBe(false);
    expect(input.listenerCount("keypress")).toBe(0);
    expect(input.listenerCount("error")).toBe(0);
    expect(signals.eventNames()).toEqual([]);
  }
  return {
    host,
    input,
    answers,
    lines,
    messages,
    operations,
    terminal,
    signals,
    backend,
    cleaned,
    open,
    start: () => runAuthenticationReturnTerminal(messages, host),
    exact: () => exact,
    replayApproval: () => approve(review),
    replayInteraction: () => interaction(url, backend.signal, browser),
    replayNotification: () => notify(pairing, () => {}),
  };
}

it.each(displayLocales)(
  "dispatches both private return choices in %s",
  async (locale) => {
    vi.stubEnv("N624_SETUP_LOCALE", locale);
    const t = terminalMessages(locale);
    const setup = setupTexts(locale);
    for (const [choice, mode, label] of [
      ["POLICY", "password", setup.password],
      ["POLICY", "native", setup.passwordAndOidc],
      ["POLICY", "cloudflare-access", "Cloudflare Access"],
      ["RETAINED", "oidc", "OIDC"],
    ] as const) {
      const f = fixture(mode);
      const kind = choice === "POLICY" ? "policy" : "retained-secret";
      const word = "RETURN " + choice;
      const authenticationReturn = vi.fn(
        (release: string, messages: AuthenticationReturnMessages) => {
          if (release !== "installed") throw failure;
          f.answers.set(messages.choice("POLICY", "RETAINED"), choice + "\r");
          f.answers.set(t.returnOwner, owner + "\r");
          f.answers.set(messages.approve(kind, mode, word), word + "\r");
          return runAuthenticationReturnTerminal(messages, f.host);
        },
      );
      const output = vi.fn();
      const terminal = Object.assign(new PassThrough(), { isTTY: true });
      const code = await runServerConfigCommand(
        ["auth", "return", "--format=text"],
        {
          authorized: true,
          invokingUid: 1000,
          machineIdentity: () => "unused",
          state: () => ({
            release: "installed",
            configured: true,
            hasDb: true,
          }),
          installed: () => {
            throw failure;
          },
          authenticationReturn,
        },
        { input: f.input, terminal, output },
      );
      expect(code).toBe(0);
      expect(authenticationReturn).toHaveBeenCalledOnce();
      expect(f.operations).toEqual([kind]);
      expect(f.exact()).toBe(true);
      expect(f.lines[0]).toContain(t.returnSafety);
      expect(f.lines[0]).toContain("POLICY");
      expect(f.lines[0]).toContain("RETAINED");
      expect(f.lines[0]).toContain("Ctrl+C");
      const provider = mode === "native" || mode === "oidc";
      expect(
        f.lines.slice(1, -1).join("|") ===
          (provider ? [t.returnOwner, t.returnPairing, pairing].join("|") : ""),
      ).toBe(true);
      expect(t.returnPairing).toContain("/login/recovery/");
      expect(t.returnPairing).toContain("HTTPS");
      expect(f.lines.at(-1)).toContain(label);
      expect(f.lines.at(-1)?.endsWith(word)).toBe(true);
      expect(terminal.readableLength).toBe(0);
      expect(output).toHaveBeenCalledExactlyOnceWith(
        { format: 1, ok: true, status: "returned" },
        t.returnDone + "\n",
      );
      f.cleaned();
    }
  },
);

it("requires root and an interactive terminal before any prompt or operation", async () => {
  const f = fixture();
  f.host.euid = () => 1000;
  await expect(f.start()).rejects.toEqual(failure);
  expect(f.open).not.toHaveBeenCalled();
  f.host.euid = () => 0;
  f.input.isTTY = false;
  await expect(f.start()).rejects.toEqual(failure);
  expect(f.lines).toEqual([]);
  expect(f.operations).toEqual([]);
  f.cleaned();
});

it("returns a password policy with no owner prompt, socket or provider", async () => {
  const f = fixture("password");
  const socket = vi.spyOn(f.host, "createOidcRecoveryServer");
  await expect(f.start()).resolves.toBe(true);
  expect(f.exact()).toBe(true);
  expect(socket).not.toHaveBeenCalled();
  expect(f.lines).toEqual(["choose", "approve"]);
  expect(f.messages.approve).toHaveBeenCalledExactlyOnceWith(
    "policy",
    "password",
    "RETURN POLICY",
  );
  f.cleaned();
});

it.each(["POLICY", "RETAINED"])(
  "restricts %s to a single private pairing and the exact approval handle",
  async (choice) => {
    const f = fixture(choice === "POLICY" ? "native" : "oidc");
    f.answers.set("choose", choice + "\r");
    f.answers.set("approve", "RETURN " + choice + "\r");
    const output = vi.fn(() => true);
    vi.spyOn(process.stdout, "write").mockImplementation(output);
    vi.spyOn(process.stderr, "write").mockImplementation(output);
    for (const name of ["error", "warn", "log", "info", "debug"] as const)
      vi.spyOn(console, name).mockImplementation(output);
    const result = await f.start();
    const kind = choice === "POLICY" ? "policy" : "retained-secret";
    expect(result && f.exact()).toBe(true);
    expect(f.operations).toEqual([kind]);
    expect(f.messages.pairing).toHaveBeenCalledExactlyOnceWith();
    expect(f.messages.approve).toHaveBeenCalledExactlyOnceWith(
      kind,
      choice === "POLICY" ? "native" : "oidc",
      "RETURN " + choice,
    );
    await expect(f.replayApproval()).rejects.toThrow();
    await expect(f.replayInteraction()).rejects.toThrow();
    expect(f.replayNotification).toThrow();
    expect(
      f.lines.join("|") === "choose|owner|pair|" + pairing + "|approve",
    ).toBe(true);
    expect(output.mock.calls.length).toBe(0);
    f.cleaned();
  },
);

it.each([
  "",
  "yes",
  "POLICY\rRETURN POLICY",
  "x".repeat(129),
  "\u001b",
  "\u0003",
])(
  "rejects missing, unsolicited or interrupted choices before taking the lock (case %#)",
  async (choice) => {
    const f = fixture("password");
    f.answers.set("choose", choice + "\r");
    await expect(f.start()).resolves.toBe(false);
    expect(f.operations).toEqual([]);
    f.cleaned();
  },
);

it("refuses invalid owners, wrong final words and unexpected review kinds", async () => {
  const badOwner = fixture();
  badOwner.answers.set("owner", "private\r");
  await expect(badOwner.start()).resolves.toBe(false);
  expect(badOwner.lines).toEqual(["choose", "owner"]);
  badOwner.cleaned();
  const no = fixture();
  no.answers.set("approve", "RETURN RETAINED\r");
  await expect(no.start()).resolves.toBe(false);
  expect(no.exact()).toBe(false);
  await expect(no.replayApproval()).rejects.toThrow();
  no.cleaned();
  const changed = fixture("password");
  changed.host.returnSetupAuthentication = async (approve) =>
    Boolean(
      await approve(
        Object.freeze({ kind: "retained-secret", authMode: "oidc" }),
      ),
    );
  await expect(changed.start()).rejects.toEqual(failure);
  expect(changed.lines).toEqual(["choose"]);
  changed.cleaned();
});

it("cannot approve after an interrupted or prematurely answered final prompt", async () => {
  for (const answer of ["\u0003", "\u001b", "RETURN POLICY\rRETURN POLICY\r"]) {
    const f = fixture();
    f.answers.set("approve", answer);
    await expect(f.start()).resolves.toBe(false);
    expect(f.exact()).toBe(false);
    await expect(f.replayApproval()).rejects.toThrow();
    f.cleaned();
  }
});

it.each(["SIGINT", "SIGHUP", "EOF", "timeout", "backend"])(
  "aborts pairing on %s and waits for listener cleanup",
  async (reason) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const f = fixture();
    let closed = false;
    f.host.createOidcRecoveryServer = (ready) => async (_url, signal) => {
      await ready(pairing, () => {});
      try {
        return await new Promise<never>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error(url)), {
            once: true,
          });
          if (reason === "timeout") vi.advanceTimersByTime(300_001);
          else if (reason === "EOF") f.input.end();
          else if (reason === "backend") f.backend.abort();
          else f.signals.emit(reason);
        });
      } finally {
        closed = true;
      }
    };
    if (reason === "backend") await expect(f.start()).rejects.toEqual(failure);
    else await expect(f.start()).resolves.toBe(false);
    expect(closed).toBe(true);
    expect(f.lines.includes("approve")).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    f.cleaned();
  },
);

it("masks private terminal and backend failures without retrying or approving", async () => {
  for (const source of ["write", "backend"]) {
    const f = fixture();
    const privateError = new Error(url + pairing + reply.code);
    if (source === "backend")
      f.host.returnSetupAuthentication = () => Promise.reject(privateError);
    else {
      const write = f.terminal.write;
      f.terminal.write = (line) => {
        if (line.includes(pairing)) throw privateError;
        write(line);
      };
    }
    await expect(f.start()).rejects.toEqual(failure);
    expect(
      f.lines.some(
        (line) =>
          line.includes("private") ||
          line.includes(pairing) ||
          line.includes(url),
      ),
    ).toBe(false);
    expect(f.exact()).toBe(false);
    f.cleaned();
  }
});
