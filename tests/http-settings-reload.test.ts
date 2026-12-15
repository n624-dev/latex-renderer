import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  HTTP_SERVICE_UNITS,
  httpSocketUnit,
  reconcileHttpServices,
  resumeFailureReason,
  RESUME_DIAGNOSTIC_BUDGET_MS,
} from "../deploy/scripts/http-services.mjs";

function fixture(traffic = false) {
  const root = mkdtempSync(join(tmpdir(), "http-reload-"));
  const source = join(root, "source"),
    unitRoot = join(root, "units");
  mkdirSync(join(source, "deploy/scripts"), { recursive: true });
  mkdirSync(join(source, "deploy/systemd"));
  mkdirSync(unitRoot);
  writeFileSync(
    join(source, "deploy/scripts/http-idle-server.mjs"),
    "// activation marker",
  );
  const gateway = "latex-renderer-standalone-gateway.service";
  for (const name of [...HTTP_SERVICE_UNITS, gateway]) {
    const text = `[Unit]\nRequires=latex-renderer-internal-api.service\n[Service]\nType=notify\n`;
    writeFileSync(join(source, "deploy/systemd", name), text);
    writeFileSync(
      join(unitRoot, name),
      name === gateway
        ? text.replace("internal-api.service", "internal-api.socket")
        : text,
    );
  }
  const states = new Map<
    string,
    { active: boolean; enabled: boolean; socket: boolean }
  >();
  for (const service of HTTP_SERVICE_UNITS) {
    states.set(service, { active: false, enabled: false, socket: false });
    const selected = !service.includes("admin-web");
    states.set(httpSocketUnit(service) as string, {
      active: selected,
      enabled: selected,
      socket: true,
    });
  }
  states.set(gateway, { active: true, enabled: true, socket: false });
  let locked = false,
    released = 0,
    failNextStart = false,
    interruptPreparation = false,
    gatewayRequiresSocket = true;
  const calls: string[][] = [];
  const journalCalls: [string[], number][] = [];
  const failOn = new Map<string, { operation: string; remaining: number }>();
  const run = (...args: string[]) => {
    expect(locked).toBe(true);
    calls.push(args);
    const name = args.at(-1) ?? "",
      state = states.get(name);
    if (args[0] === "show")
      return state
        ? `LoadState=loaded\nActiveState=${state.active ? "active" : "inactive"}\nSubState=${state.active && state.socket ? "listening" : "dead"}\nUnitFileState=${state.enabled ? "enabled" : "disabled"}\nResult=success\n`
        : "LoadState=not-found\nActiveState=inactive\n";
    if (args[0] === "is-enabled") {
      if (!state?.enabled)
        throw Object.assign(new Error("disabled"), { status: 1 });
      return "enabled\n";
    }
    if (args[0] === "daemon-reload") {
      if (interruptPreparation) {
        interruptPreparation = false;
        throw new Error("interrupted preparation");
      }
      gatewayRequiresSocket = readFileSync(
        join(unitRoot, gateway),
        "utf8",
      ).includes("internal-api.socket");
      return "";
    }
    if (!state) throw new Error("Unmanaged service operation");
    const planned = failOn.get(name);
    if (planned && planned.operation === args[0] && --planned.remaining === 0) {
      failOn.delete(name);
      throw Object.assign(new Error(`Command failed: systemctl ${args.join(" ")}`), {
        stderr: `Job for ${name} failed.\n`,
      });
    }
    if (args[0] === "stop") {
      state.active = false;
      if (
        traffic &&
        name === "latex-renderer-internal-api.socket" &&
        states.get(httpSocketUnit(gateway) as string)?.active
      )
        throw new Error("Gateway request reactivated the old dependencies");
      if (
        name ===
        `latex-renderer-internal-api.${gatewayRequiresSocket ? "socket" : "service"}`
      ) {
        const dependent = states.get(gateway);
        if (dependent) dependent.active = false;
      }
    }
    if (args[0] === "start") {
      if (failNextStart && name === "latex-renderer-api.service") {
        failNextStart = false;
        throw new Error("fixture start failure");
      }
      if (name === gateway) {
        const listener = states.get("latex-renderer-internal-api.socket"),
          service = states.get("latex-renderer-internal-api.service");
        if (gatewayRequiresSocket && !listener?.active && service?.active)
          throw new Error("Listener port still held by ordinary service");
        const dependency = gatewayRequiresSocket ? listener : service;
        if (dependency) dependency.active = true;
      }
      state.active = true;
    }
    if (args[0] === "enable") state.enabled = true;
    if (args[0] === "disable") state.enabled = false;
    return "";
  };
  const acquire = () => {
    expect(locked).toBe(false);
    locked = true;
    return Promise.resolve({
      release: () => {
        locked = false;
        released++;
        return Promise.resolve();
      },
    });
  };
  return {
    root,
    source,
    unitRoot,
    settingsRoot: root,
    states,
    calls,
    run,
    acquire,
    journalCalls,
    journal: (args: string[], timeout: number) => {
      journalCalls.push([args, timeout]);
      return `Socket service ${args.at(-1)?.slice("UNIT=".length) ?? ""} already active, refusing.\n`;
    },
    // Fail the nth call of this operation on this unit.
    failOn: (operation: string, unit: string, nth = 1) => {
      failOn.set(unit, { operation, remaining: nth });
    },
    released: () => released,
    fail: () => {
      failNextStart = true;
    },
    interrupt: () => {
      interruptPreparation = true;
    },
  };
}

it.each(["installation-transaction", "authentication-transaction"])(
  "refuses to reconcile while the %s journal is pending under the lock",
  async (journal) => {
    const f = fixture();
    try {
      const journalRoot = join(f.settingsRoot, journal);
      await expect(
        reconcileHttpServices({
          ...f,
          acquire: async () => {
            const lock = await f.acquire();
            // A journal that appears while acquiring the lock must still block.
            mkdirSync(journalRoot);
            writeFileSync(join(journalRoot, "journal.json"), "{}");
            return lock;
          },
          values: { HTTP_IDLE_ENABLED: "false" },
        }),
      ).rejects.toMatchObject({ code: "RECOVERY_REQUIRED" });
      expect(f.calls).toEqual([]);
      expect(f.released()).toBe(1);
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  },
);

it.skipIf(process.platform === "win32")(
  "closes the public gateway before backend listeners even with requests during cutover",
  async () => {
    const f = fixture(true);
    try {
      for (const enabled of [false, true]) {
        const start = f.calls.length;
        await reconcileHttpServices({
          ...f,
          values: { HTTP_IDLE_ENABLED: String(enabled) },
        });
        const calls = f.calls.slice(start);
        const stops = calls.filter(([action]) => action === "stop");
        expect(stops.slice(0, 2)).toEqual([
          ["stop", "latex-renderer-standalone-gateway.socket"],
          ["stop", "latex-renderer-standalone-gateway.service"],
        ]);
        expect(
          f.states.get("latex-renderer-standalone-gateway.service")?.active ||
            f.states.get("latex-renderer-standalone-gateway.socket")?.active,
        ).toBe(true);
      }
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  },
);

it.skipIf(process.platform === "win32")(
  "applies environment-only disable/enable, boot links and gateway dependencies under the mutation lock",
  async () => {
    const f = fixture();
    try {
      for (const enabled of [false, true, true]) {
        expect(
          await reconcileHttpServices({
            ...f,
            values: { HTTP_IDLE_ENABLED: String(enabled) },
          }),
        ).toEqual({ enabled });
        for (const [name, state] of f.states) {
          if (name.includes("admin-web") || name.includes("standalone"))
            continue;
          expect(state.enabled).toBe(state.socket === enabled);
          expect(state.active).toBe(state.socket === enabled);
        }
        expect(
          f.states.get("latex-renderer-standalone-gateway.service")?.active ||
            f.states.get("latex-renderer-standalone-gateway.socket")?.active,
        ).toBe(true);
        expect(
          readFileSync(
            join(f.unitRoot, "latex-renderer-standalone-gateway.service"),
            "utf8",
          ),
        ).toContain(`internal-api.${enabled ? "socket" : "service"}`);
      }
      expect(f.released()).toBe(3);
      expect(
        f.calls
          .filter(([action]) => action !== "show")
          .flat()
          .some((value) => /worker|image-manager|update-manager/.test(value)),
      ).toBe(false);
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  },
);

it.skipIf(process.platform === "win32")(
  "keeps a boot path through interrupted mode changes and resumes on retry",
  async () => {
    const f = fixture();
    try {
      for (const enabled of [false, true]) {
        f.interrupt();
        await expect(
          reconcileHttpServices({
            ...f,
            values: { HTTP_IDLE_ENABLED: String(enabled) },
          }),
        ).rejects.toThrow("interrupted preparation");
        expect(
          f.states.get("latex-renderer-standalone-gateway.service")?.active ||
            f.states.get("latex-renderer-standalone-gateway.socket")?.active,
        ).toBe(true);
        for (const service of HTTP_SERVICE_UNITS.filter(
          (name) => !name.includes("admin-web"),
        ))
          expect(
            f.states.get(service)?.enabled ||
              f.states.get(httpSocketUnit(service) as string)?.enabled,
          ).toBe(true);
        await expect(
          reconcileHttpServices({
            ...f,
            values: { HTTP_IDLE_ENABLED: String(enabled) },
          }),
        ).resolves.toEqual({ enabled });
      }
      expect(f.released()).toBe(4);
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  },
);

it.skipIf(process.platform === "win32").each([false, true])(
  "resumes a stopped configured Gateway after interruption (activation=%s)",
  async (enabled) => {
    const f = fixture();
    try {
      const values = { HTTP_IDLE_ENABLED: String(enabled) };
      await reconcileHttpServices({ ...f, values });
      const service = f.states.get("latex-renderer-standalone-gateway.service");
      const listener = f.states.get("latex-renderer-standalone-gateway.socket");
      if (!service || !listener) throw new Error("Missing Gateway fixture");
      service.active = false;
      listener.active = false;
      f.interrupt();
      await expect(
        reconcileHttpServices({
          ...f,
          values: { HTTP_IDLE_ENABLED: String(!enabled) },
        }),
      ).rejects.toThrow("interrupted preparation");
      expect(service.enabled || listener.enabled).toBe(true);
      expect([service.active, listener.active]).toContain(true);
      await reconcileHttpServices({
        ...f,
        values: { HTTP_IDLE_ENABLED: String(!enabled) },
      });
      expect([service.active, listener.active]).toContain(true);
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  },
);

it.skipIf(process.platform === "win32")(
  "keeps an unconfigured Gateway disabled",
  async () => {
    const f = fixture();
    try {
      for (const suffix of ["service", "socket"]) {
        const state = f.states.get(
          `latex-renderer-standalone-gateway.${suffix}`,
        );
        if (!state) throw new Error("Missing Gateway fixture");
        state.active = false;
        state.enabled = false;
      }
      await reconcileHttpServices({
        ...f,
        values: { HTTP_IDLE_ENABLED: "true" },
      });
      for (const suffix of ["service", "socket"])
        expect(
          f.states.get(`latex-renderer-standalone-gateway.${suffix}`),
        ).toMatchObject({
          active: false,
          enabled: false,
        });
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  },
);

it.skipIf(process.platform === "win32")(
  "validates before stopping and makes a failed resume retryable without touching user data",
  async () => {
    const f = fixture();
    try {
      await expect(
        reconcileHttpServices({
          ...f,
          values: { HTTP_IDLE_TIMEOUT_SECONDS: "0" },
        }),
      ).rejects.toThrow();
      expect(f.calls).toEqual([]);
      expect(f.released()).toBe(1);
      f.fail();
      await expect(
        reconcileHttpServices({ ...f, values: { HTTP_IDLE_ENABLED: "false" } }),
      ).rejects.toThrow(/resume/);
      expect(f.released()).toBe(2);
      await expect(
        reconcileHttpServices({ ...f, values: { HTTP_IDLE_ENABLED: "false" } }),
      ).resolves.toEqual({ enabled: false });
      const count = f.calls.length;
      await expect(
        reconcileHttpServices({
          ...f,
          acquire: () => Promise.reject(new Error("MUTATION_LOCK_BUSY")),
        }),
      ).rejects.toThrow("MUTATION_LOCK_BUSY");
      expect(f.calls.length).toBe(count);
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  },
);

it.skipIf(process.platform === "win32")(
  "names each consumer that could not be resumed with a short reason and logs it",
  async () => {
    const f = fixture();
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      f.fail();
      const failure = await reconcileHttpServices({
        ...f,
        values: { HTTP_IDLE_ENABLED: "false" },
      }).then(
        () => undefined,
        (error: unknown) => error as Error & { code?: string; failures?: unknown[] },
      );
      expect(failure?.code).toBe("HTTP_RESUME_FAILED");
      expect(failure?.message).toContain(
        "HTTP settings reconciliation could not resume every consumer: latex-renderer-api.service (start: fixture start failure; latex-renderer-api.service=",
      );
      expect(failure?.message).toContain(
        "systemd: Socket service latex-renderer-api.service already active, refusing.)",
      );
      // The service manager's own message is read once, bounded, for this run only.
      expect(f.journalCalls).toEqual([
        [
          [
            "--no-pager",
            "--quiet",
            "--output=cat",
            "--lines=1",
            expect.stringMatching(/^--since=@\d+$/),
            "_PID=1",
            "UNIT=latex-renderer-api.service",
          ],
          5000,
        ],
      ]);
      // Only the failed consumer is named; the others resumed.
      expect(failure?.failures).toEqual([
        expect.objectContaining({
          service: "latex-renderer-api.service",
          step: "start",
          activation: "service",
          reason: "fixture start failure",
        }),
      ]);
      const events = log.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>);
      expect(events).toEqual([
        expect.objectContaining({
          event: "http_service.reconcile_resume_failed",
          service: "latex-renderer-api.service",
          step: "start",
          reason: "fixture start failure",
        }),
      ]);
    } finally {
      log.mockRestore();
      rmSync(f.root, { recursive: true, force: true });
    }
  },
);

it("keeps a resume failure reason to one short line without long opaque values", () => {
  const failed = Object.assign(new Error("Command failed: /usr/bin/systemctl start x"), {
    stderr: Buffer.from(
      `Job for latex-renderer-api.socket failed.\nSee "systemctl status latex-renderer-api.socket" for details.\n token=${"a1B2".repeat(16)}\u0007`,
    ),
  });
  const reason = resumeFailureReason(failed);
  expect(reason).toBe(
    'Job for latex-renderer-api.socket failed. See "systemctl status latex-renderer-api.socket" for details. [withheld]',
  );
  expect(resumeFailureReason(Object.assign(new Error("spawnSync /usr/bin/systemctl ETIMEDOUT"), { code: "ETIMEDOUT", stderr: "" })))
    .toBe("ETIMEDOUT: spawnSync /usr/bin/systemctl ETIMEDOUT");
  expect(resumeFailureReason("not an error")).toBe("unknown failure");
  const long = resumeFailureReason(new Error("word ".repeat(200)));
  expect(long.length).toBe(240);
  expect(long.endsWith("…")).toBe(true);
  expect(long).not.toMatch(/\n/);
});

async function resumeFailure(
  f: ReturnType<typeof fixture>,
  options: Partial<Parameters<typeof reconcileHttpServices>[0]> = {},
) {
  return reconcileHttpServices({ ...f, ...options }).then(
    () => {
      throw new Error("reconciliation unexpectedly succeeded");
    },
    (error: unknown) =>
      error as Error & {
        code?: string;
        failures?: { service: string; step: string; activation: string; units: string; systemd: string }[];
      },
  );
}

it.skipIf(process.platform === "win32").each([
  [
    "a socket-activated backend at its start step",
    "true",
    ["start", "latex-renderer-api.socket", 1],
    { service: "latex-renderer-api.service", step: "start", activation: "socket" },
    "UNIT=latex-renderer-api.socket",
  ],
  [
    "a classic backend at its enable step",
    "false",
    // The boot link and the preparation enable it first; the third resumes it.
    ["enable", "latex-renderer-api.service", 3],
    { service: "latex-renderer-api.service", step: "enable", activation: "service" },
    "UNIT=latex-renderer-api.service",
  ],
  [
    "the standalone gateway",
    "false",
    ["start", "latex-renderer-standalone-gateway.service", 1],
    { service: "latex-renderer-standalone-gateway.service", step: "start", activation: "service" },
    "UNIT=latex-renderer-standalone-gateway.service",
  ],
] as const)("reports %s that could not be resumed", async (_name, idle, [operation, unit, nth], expected, journalUnit) => {
  const f = fixture();
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    f.failOn(operation, unit, nth);
    const failure = await resumeFailure(f, { values: { HTTP_IDLE_ENABLED: idle } });
    expect(failure.code).toBe("HTTP_RESUME_FAILED");
    expect(failure.failures).toEqual([
      expect.objectContaining({ ...expected, reason: `Job for ${unit} failed.` }),
    ]);
    expect(failure.message).toContain(`${expected.service} (${expected.step}: Job for ${unit} failed.;`);
    expect(f.journalCalls.map(([args]) => args.at(-1))).toEqual([journalUnit]);
    expect(log).toHaveBeenCalledOnce();
  } finally {
    log.mockRestore();
    rmSync(f.root, { recursive: true, force: true });
  }
});

it.skipIf(process.platform === "win32")(
  "stops collecting failure diagnostics once their shared time budget is spent",
  async () => {
    const f = fixture();
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      let clock = 1_000_000;
      f.failOn("start", "latex-renderer-api.service");
      f.failOn("start", "latex-renderer-standalone-gateway.service");
      const failure = await resumeFailure(f, {
        values: { HTTP_IDLE_ENABLED: "false" },
        now: () => clock,
        journal: (args: string[], timeout: number) => {
          f.journalCalls.push([args, timeout]);
          // The first read uses up the whole budget.
          clock += RESUME_DIAGNOSTIC_BUDGET_MS;
          return "first message";
        },
      });
      expect(failure.failures?.map(({ service, units, systemd }) => [service, units, systemd])).toEqual([
        [
          "latex-renderer-api.service",
          expect.stringMatching(/^latex-renderer-api\.service=\S+ latex-renderer-api\.socket=\S+$/),
          "first message",
        ],
        [
          "latex-renderer-standalone-gateway.service",
          "latex-renderer-standalone-gateway.service=not collected latex-renderer-standalone-gateway.socket=not collected",
          "not collected",
        ],
      ]);
      expect(f.journalCalls).toHaveLength(1);
    } finally {
      log.mockRestore();
      rmSync(f.root, { recursive: true, force: true });
    }
  },
);
