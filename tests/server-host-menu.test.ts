import { importServerSetupReview } from "../packages/server-setup-core/src/index.mjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  runHostChoice,
  offerAgent,
  hostChoices,
} from "../deploy/scripts/server-host-cui.mjs";
import { runServerSetupCui } from "../deploy/scripts/server-setup-cui.mjs";
import { inspectFreshHost } from "../deploy/scripts/server-setup-preflight.mjs";
import {
  setupAgent,
  setupUpdateRecovery,
} from "../deploy/scripts/server-setup.mjs";
import { setupLocalRecovery } from "../deploy/scripts/server-setup-operations.mjs";
import { terminalSetupText } from "../deploy/scripts/setup-messages.mjs";
import { setupTickets } from "../deploy/scripts/ticket-key-command.mjs";
import * as mutationLock from "../deploy/scripts/mutation-lock.mjs";

const secret = "hidden-test-credential";
const token = "lra_" + "a".repeat(32) + "_" + "B".repeat(43);
const origin = "https://gateway.example";
const point = "rp-1765455123000-123456abcdef";

function terminal(answers: string[], columns = 24) {
  const lines: string[] = [];
  const read = () => {
    const value = answers.shift();
    return value === undefined
      ? Promise.reject(new DOMException("End", "AbortError"))
      : Promise.resolve(value);
  };
  return {
    columns,
    lines,
    print: (text: string) => {
      lines.push(text);
    },
    ask: vi.fn((prompt: string) => {
      lines.push(prompt);
      return read();
    }),
    askSecret: vi.fn((prompt: string) => {
      lines.push(prompt);
      return read();
    }),
  };
}
function fixture() {
  const run = vi.fn<(action: string, input?: unknown) => Promise<unknown>>(
    (action) => {
      const responses: Record<string, unknown> = {
        issueKey: token,
        listUsers: [
          {
            id: "user_1",
            display_name: "Ada",
            role: "owner",
            password: secret,
          },
        ],
        diagnose: {
          issues: [{ keyId: "key_web", secret }],
          legacyKeys: [{ keyId: "key_old", secret }],
        },
        status: {
          LoadState: "loaded",
          ActiveState: "active",
          UnitFileState: "enabled",
          secret,
        },
        diagnostics: {
          services: [{ service: "web.service", state: "idle" }],
          credentials: [{ id: "tls", ready: false, path: secret }],
          ownerReady: true,
        },
        recovery: {
          pending: true,
          bytes: 800,
          points: [
            {
              id: point,
              createdAt: 1765455123000,
              archive: { bytes: 800, secret },
            },
          ],
        },
      };
      return Promise.resolve(responses[action]);
    },
  );
  const api = {
    local: run,
    agent: run,
    diagnostics: () => run("diagnostics"),
    recovery: () => run("recovery"),
  };
  return { api, run };
}
function uid(value: number) {
  if (!process.geteuid) throw new Error("Linux required");
  vi.spyOn(process, "geteuid").mockReturnValue(value);
}
beforeEach(() => {
  vi.stubEnv("N624_SETUP_LOCALE", "en");
  if (process.geteuid) uid(0);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const entries: [number, string, string[], string?][] = [
  [0, "diagnostics", [], "Owner Ready"],
  [1, "recovery", [], "Recovery pending"],
  [2, "register", ["1", origin, "APPLY"]],
  [2, "rotate", ["2", origin, "APPLY"]],
  [2, "status", ["3"], "ActiveState active"],
  [2, "stop", ["4", "APPLY"]],
  [2, "retire", ["5", "APPLY"]],
  [3, "bootstrap", ["1", "1", "Owner", "", "owner", secret, secret, "APPLY"]],
  [
    3,
    "provisionOwner",
    ["2", "2", "user_id", "https://id.example", "subject-01", "APPLY"],
    "subject-01",
  ],
  [3, "listUsers", ["3"], "Ada"],
  [3, "enableUser", ["4", "user_id", "APPLY"]],
  [3, "issueKey", ["5", "sa_1", "APPLY"], token],
  [3, "revokeAll", ["6", "APPLY"]],
  [3, "diagnose", ["7"], "key_old"],
  [3, "repair", ["8", "key_web", "APPLY"]],
  [3, "retire", ["9", "key_old", "key_new", "APPLY"]],
  [
    3,
    "revokeTicket",
    ["10", "v1", "2099-01-01T00:00:00.000Z", "Lost", "APPLY"],
  ],
];
describe.skipIf(!process.geteuid)("host terminal", () => {
  it.each(entries)(
    "menu %i runs %s once, redacts failures, cancels and requires root",
    async (index, action, answers, shown) => {
      const { api, run } = fixture();
      const io = terminal([...answers]);
      await runHostChoice(io, api, index);
      expect(run).toHaveBeenCalledTimes(1);
      expect(run.mock.calls[0]?.[0]).toBe(action);
      const output = io.lines.join("\n");
      expect(output).not.toContain(secret);
      if (shown) expect(output).toContain(shown);
      if (action === "diagnostics") {
        expect(output).toContain("web.service idle");
        expect(output).toContain("tls Not ready");
      }
      if (action === "recovery") {
        expect(output).toContain("Recovery pending");
        expect(io.lines).toContain(point);
      }
      if (action === "issueKey") expect(output.split(token)).toHaveLength(2);
      else expect(output).not.toContain(token);
      if (action === "bootstrap") expect(io.askSecret).toHaveBeenCalledTimes(2);
      if (action === "provisionOwner")
        expect(io.askSecret).toHaveBeenCalledTimes(2);
      if (index === 3 && action === "retire") {
        expect(io.lines).toContain(
          "Revoke an old key after testing its replacement",
        );
        expect(output).not.toContain("Permanently revoke key and stop");
      }
      if (action === "revokeAll")
        expect(output).toContain("including render keys");
      if (action === "register" || action === "rotate")
        expect(run).toHaveBeenCalledWith(action, origin);
      if (answers.includes("APPLY")) expect(output).toContain("Type APPLY");
      run.mockClear();
      if (answers.length) {
        const before = answers.slice(0, -1);
        for (const answer of ["", "no"])
          await runHostChoice(terminal([...before, answer]), api, index);
        await expect(
          runHostChoice(terminal([...before]), api, index),
        ).rejects.toMatchObject({ name: "AbortError" });
        expect(run).not.toHaveBeenCalled();
      }
      const failed = terminal([...answers]);
      run.mockRejectedValueOnce(new Error(secret));
      await runHostChoice(failed, api, index);
      expect(failed.lines.join("\n")).toContain("Could not confirm");
      expect(failed.lines.join("\n")).not.toContain(secret);
      uid(1000);
      run.mockClear();
      const denied = terminal([...answers]);
      await runHostChoice(denied, api, index);
      expect(run).not.toHaveBeenCalled();
      expect(denied.ask).not.toHaveBeenCalled();
    },
  );
  it("reviews exact identity fields and ticket reasons safely before confirmation", async () => {
    const { api, run } = fixture();
    const email = "admin+one@example.org";
    const subject = "user\\42\u202e321";
    const issuer = "https://id.example";
    const reason = "Lost\u001b[2J\nkey";
    const expiry = "2099-01-01T00:00:00.000Z";
    const cases: [string[], string[], string, unknown][] = [
      [
        ["1", "2", "Owner", email, issuer, subject],
        [email, '"user\\\\42\\u{202e}321"'],
        "bootstrap",
        { authMode: "oidc", displayName: "Owner", email, issuer, subject },
      ],
      [
        ["1", "1", "Owner", email, "admin", secret, secret],
        [email],
        "bootstrap",
        {
          authMode: "password",
          displayName: "Owner",
          email,
          loginName: "admin",
          password: secret,
        },
      ],
      [
        ["2", "3", "user_id", issuer, subject],
        ['"user\\\\42\\u{202e}321"'],
        "provisionOwner",
        { authMode: "cloudflare-access", ownerId: "user_id", issuer, subject },
      ],
      [
        ["10", "v1", expiry, reason],
        ['"Lost\\u001b[2J\\nkey"'],
        "revokeTicket",
        ["v1", expiry, reason],
      ],
    ];
    for (const [answers, review, action, input] of cases) {
      for (const choice of ["cancel", "APPLY"]) {
        run.mockClear();
        const io = terminal([...answers, choice], 16);
        await runHostChoice(io, api, 3);
        const prompt = io.lines.findIndex((line) =>
          line.includes("Type APPLY"),
        );
        expect(prompt).toBeGreaterThan(0);
        const before = io.lines.slice(0, prompt).join("\n");
        for (const field of review)
          expect(before.replaceAll("\n    ", "")).toContain(field);
        for (const hidden of [secret, subject, reason])
          expect(io.lines.join("\n")).not.toContain(hidden);
        if (choice === "APPLY")
          expect(run).toHaveBeenCalledExactlyOnceWith(action, input);
        else expect(run).not.toHaveBeenCalled();
      }
    }
  });
  it.each([
    ["LOCAL_SCHEMA_MISMATCH", "Database version mismatch"],
    ["LOCAL_UPDATE_PENDING", "Recovery pending"],
  ])("gives a safe next step for %s", async (code, message) => {
    const { api, run } = fixture();
    run.mockRejectedValueOnce(Object.assign(new Error(secret), { code }));
    const io = terminal(["6", "APPLY"]);
    await runHostChoice(io, api, 3);
    const output = io.lines.join("\n");
    expect(output).toContain(message);
    expect(output).toContain("sudo n624-latex server recovery status");
    expect(output).not.toContain(secret);
  });
  it("explains how to enter a ticket key expiry", async () => {
    const { api, run } = fixture();
    run.mockRejectedValueOnce(
      Object.assign(new Error(secret), { code: "INVALID_EXPIRY" }),
    );
    const io = terminal(["10", "v1", "2030-01-01T09:00:00", "Lost", "APPLY"]);
    await runHostChoice(io, api, 3);
    const output = io.lines.join("\n");
    expect(output).toContain("Enter a future expiry with its time zone");
    expect(output).not.toContain(secret);
  });
  it("cancels before selecting a read-only operation and stops on EOF", async () => {
    const { api, run } = fixture();
    const host = {
      current: () => {
        throw new Error(secret);
      },
      preview: vi.fn(),
      apply: vi.fn(),
    };
    expect(await runServerSetupCui(host, terminal([""]), api)).toEqual({
      applied: false,
    });
    await expect(
      runServerSetupCui(host, terminal([]), api),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(run).not.toHaveBeenCalled();
  });
  it("offers registration only on explicit acceptance and rejects credentials in the origin", async () => {
    const { api, run } = fixture();
    for (const values of [
      ["1"],
      [""],
      ["2", origin, ""],
      ["2", "https://" + secret + "@gateway.example", "APPLY"],
    ]) {
      const io = terminal(values);
      await offerAgent(io, api);
      expect(io.lines.join("\n")).toContain("Skip for now");
      expect(io.lines.join("\n")).not.toContain(secret);
    }
    await expect(offerAgent(terminal([]), api)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(run).not.toHaveBeenCalled();
    await offerAgent(terminal(["2", origin, "APPLY"]), api);
    expect(run).toHaveBeenCalledExactlyOnceWith("register", origin);
    run.mockRejectedValueOnce(new Error(secret));
    const failed = terminal(["2", origin, "APPLY"]);
    await offerAgent(failed, api);
    expect(failed.lines.join("\n")).not.toContain(secret);
    expect(failed.lines.join("\n")).toContain("Could not confirm");
    uid(1000);
    run.mockClear();
    await offerAgent(terminal(["2", origin, "APPLY"]), api);
    expect(run).not.toHaveBeenCalled();
  });
  it("numbers the host operations and restore consecutively after inventory", async () => {
    const { api, run } = fixture();
    const io = terminal([]);
    const host = {
      current: () =>
        importServerSetupReview(
          [
            "DEPLOYMENT_MODE=standalone",
            "AUTH_MODE=password",
            "PUBLIC_ORIGIN=https://renderer.example.test",
            "RENDERER_PUBLIC_URL=https://renderer.example.test",
            "DATABASE_PATH=/var/lib/latex-renderer/renderer.sqlite3",
            "STORAGE_ROOT=/var/lib/latex-renderer/storage",
            "RENDERER_IMAGE=sha256:" + "a".repeat(64),
            "",
          ].join("\n"),
        ),
      preview: vi.fn(),
      apply: vi.fn(),
    };
    const keys = hostChoices();
    let i = 0;
    const restore = terminalSetupText("restoreMenu");
    const choices = [
      keys[0],
      keys[1],
      keys[2],
      "3",
      keys[3],
      "3",
      terminalSetupText("fontStatus"),
      restore,
      "",
    ];
    io.ask.mockImplementation(() => {
      const label = choices[i++];
      if (!label || label === "3") return Promise.resolve(label ?? "");
      const choice = io.lines.find((line) => line.endsWith(". " + label));
      if (!choice) throw new Error("Missing " + label);
      return Promise.resolve(choice.split(".")[0] ?? "");
    });
    const finish = vi.fn(() => Promise.resolve());
    expect(await runServerSetupCui(host, io, api, finish)).toEqual({
      applied: false,
    });
    expect(finish).not.toHaveBeenCalled();
    expect(io.lines).toContain(terminalSetupText("fontAccount"));
    const inventory = terminalSetupText("environmentInventory");
    const start = io.lines.findIndex((line) => line.endsWith(". " + inventory));
    expect(start).toBeGreaterThanOrEqual(0);
    const number = Number(io.lines[start]?.split(".")[0]);
    expect(io.lines.slice(start, start + keys.length + 2)).toEqual(
      [inventory, ...keys, restore].map(
        (label, index) => `${number + index}. ${label}`,
      ),
    );
    expect(io.ask).toHaveBeenLastCalledWith(
      terminalSetupText("restorePrompt") + " ",
    );
    expect(run.mock.calls.map(([action]) => action)).toEqual([
      "diagnostics",
      "recovery",
      "status",
      "listUsers",
    ]);
    expect(host.preview).not.toHaveBeenCalled();
    expect(host.apply).not.toHaveBeenCalled();
  });
  it("keeps local recovery available on a failed review and exits without applying", async () => {
    const { api, run } = fixture();
    const io = terminal(["4", "3", "7", ""]);
    const host = {
      current: () => {
        throw new Error(secret);
      },
      preview: vi.fn(),
      apply: vi.fn(),
    };
    expect(await runServerSetupCui(host, io, api)).toEqual({ applied: false });
    expect(run).toHaveBeenCalledExactlyOnceWith("listUsers", undefined);
    expect(io.lines).toContain("7. " + terminalSetupText("restoreMenu"));
    expect(io.ask).toHaveBeenLastCalledWith(
      terminalSetupText("restorePrompt") + " ",
    );
    expect(io.lines.join("\n")).not.toContain(secret);
    expect(host.apply).not.toHaveBeenCalled();
    for (const choice of hostChoices())
      expect(io.lines.join("\n")).toContain(choice);
  });
  it("refuses ticket changes while updates, TeX operations or restore hold the lock", async () => {
    const lock = vi
      .spyOn(mutationLock, "withHostMutationLock")
      .mockRejectedValue(
        Object.assign(new Error(secret), { code: "MUTATION_LOCK_BUSY" }),
      );
    await expect(
      setupTickets({ action: "rotate", reason: "routine" }),
    ).resolves.toEqual({ error: "restoreBusy" });
    expect(lock).toHaveBeenCalledOnce();
  });
  it("checks the restore lock before local account recovery", async () => {
    const busy = Object.assign(new Error("Restore pending"), {
      code: "MUTATION_LOCK_BUSY",
    });
    const lock = vi
      .spyOn(mutationLock, "withHostMutationLock")
      .mockRejectedValueOnce(busy);
    await expect(setupLocalRecovery("enableUser", ["user_1"])).rejects.toBe(
      busy,
    );
    expect(lock).toHaveBeenCalledOnce();
  });
  it("denies unprivileged adapters before loading any installed resource", async () => {
    uid(1000);
    await expect(setupAgent("rotate", origin)).rejects.toThrow("Root");
    await expect(setupUpdateRecovery()).rejects.toThrow("Root");
    await expect(setupLocalRecovery("listUsers")).rejects.toThrow("Root");
  });
  it("reports actual free space and missing tools using the same checks as plan", async () => {
    const io = terminal([]);
    const deps = {
      arch: "x64",
      read: () => Promise.resolve("ID=debian\nVERSION_ID=13\nSECRET=" + secret),
      space: () => Promise.resolve({ bsize: 1024n ** 3n, bavail: 6n }),
      optional: (path: string) => Promise.resolve(!path.endsWith("nginx")),
      controlled: vi.fn(() => Promise.resolve(true)),
    };
    const report = {};
    expect(
      await inspectFreshHost({ ...deps, report, print: io.print }),
    ).toEqual(["Nginx"]);
    const output = io.lines.join("\n");
    expect(report).toEqual({
      os: "debian 13 (x64)",
      systemd: true,
      "/opt": 6 * 1024 ** 3,
      "/var/lib": 6 * 1024 ** 3,
      Docker: true,
      Nginx: false,
    });
    expect(output).toContain("/opt 6 GiB / 5 GiB");
    expect(output).toContain("/var/lib 6 GiB / 5 GiB");
    expect(output).toContain("Nginx ×");
    expect(output).not.toContain(secret);
    expect(await inspectFreshHost(deps)).toEqual(["Nginx"]);
    await expect(
      inspectFreshHost({
        ...deps,
        print: io.print,
        space: () => Promise.resolve({ bsize: 1n, bavail: 1n }),
      }),
    ).rejects.toThrow("5 GiB");
    const partial = {};
    await expect(
      inspectFreshHost({
        ...deps,
        report: partial,
        space: () => Promise.resolve({ bsize: 1n, bavail: 4n }),
      }),
    ).rejects.toThrow("5 GiB");
    expect(partial).toEqual({
      os: "debian 13 (x64)",
      systemd: true,
      "/opt": 4,
    });
    uid(1000);
    await expect(inspectFreshHost(deps)).rejects.toThrow("Root");
  });
});
