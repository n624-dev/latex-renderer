import { setupTerms } from "../deploy/scripts/server-setup-dashboard.mjs";
import { request } from "node:http";
import { readFile } from "node:fs/promises";
import { Script } from "node:vm";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createServerSetupSession,
  importServerSetupReview,
  initialServerSetupDefaults,
  patchServerSetupReview,
  type ServerSetupSessionHost,
  type ServerSetupReview,
} from "../packages/server-setup-core/src/index.mjs";
import { runServerSetupCui } from "../deploy/scripts/server-setup-cui.mjs";
import { createExistingSetupWizardHost } from "../deploy/scripts/server-setup-operations.mjs";
import { startServerSetupWeb } from "../deploy/scripts/server-setup-web.mjs";
import { authenticationEnvironmentHash } from "../deploy/scripts/authentication-change.mjs";
import {
  setupTexts,
  terminalSetupText,
} from "../deploy/scripts/setup-messages.mjs";
import { displayLocales } from "@latex-renderer/shared/locale";

const env = [
  "DEPLOYMENT_MODE=standalone",
  "AUTH_MODE=password",
  "PUBLIC_ORIGIN=https://renderer.example.test",
  "RENDERER_PUBLIC_URL=https://renderer.example.test",
  "DATABASE_PATH=/var/lib/latex-renderer/renderer.sqlite3",
  "STORAGE_ROOT=/var/lib/latex-renderer/storage",
  `RENDERER_IMAGE=sha256:${"a".repeat(64)}`,
  "PRIVATE_SECRET=do-not-send-this-to-browser",
  "",
].join("\n");
const model = () => {
  const review = importServerSetupReview(env);
  return {
    ...review,
    runtime: { ...review.runtime, limits: { ...review.runtime.limits } },
  };
};
function fixture() {
  const current = vi.fn(() => model());
  const preview = vi.fn((review: ServerSetupReview) => ({
    review,
    internal: "private-adapter-data",
  }));
  const apply = vi.fn<ServerSetupSessionHost["apply"]>(() => {});
  const host: ServerSetupSessionHost = { current, preview, apply };
  return { current, preview, apply, host };
}
const webServers: Awaited<ReturnType<typeof startServerSetupWeb>>[] = [];
afterEach(async () => {
  for (const server of webServers.splice(0)) {
    server.close();
    await server.closed;
  }
});
function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("common server setup session", () => {
  it.each([
    {},
    {
      listenAddress: "0.0.0.0",
      acknowledgePlaintextLan: true,
      allowedNetworks: ["10.0.0.0/8"],
    },
    { listenAddress: "192.168.1.10", allowedNetworks: ["192.168.1.0/24"] },
    {
      listenAddress: "192.168.1.10",
      acknowledgePlaintextLan: true,
      allowedNetworks: ["0.0.0.0/0"],
    },
    {
      listenAddress: "172.16.1.10",
      acknowledgePlaintextLan: true,
      allowedNetworks: ["172.0.0.0/8"],
    },
  ])(
    "rejects implicit/public/unassigned LAN bootstrap %j before opening a listener",
    async (options) => {
      const selected = Object.keys(options).length
        ? options
        : {
            listenAddress: "192.168.1.10",
            allowedNetworks: ["192.168.1.0/24"],
            acknowledgePlaintextLan: true,
          };
      await expect(
        startServerSetupWeb(fixture().host, { ...selected, interfaces: {} }),
      ).rejects.toThrow("EXPLICIT_TRUSTED_LAN_REQUIRED");
    },
  );
  it("only returns checked non-secret state and never writes on status/preview", async () => {
    const f = fixture(),
      session = createServerSetupSession(f.host);
    expect(await session.status()).toEqual({
      phase: "editing",
      scope: "existing-prepared-host",
      review: model(),
    });
    expect(await session.status()).toMatchObject({ phase: "editing" });
    expect(f.current).toHaveBeenCalledTimes(1);
    const result = await session.preview(model());
    expect(result.confirmation).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(JSON.stringify(result)).not.toMatch(
      /PRIVATE_SECRET|private-adapter-data|do-not-send/,
    );
    expect(result.readiness.readyForApply).toBe(false);
    expect(f.apply).not.toHaveBeenCalled();
  });
  it("accepts an existing retention value during a preview and rejects new out-of-bound values", async () => {
    const f = fixture();
    const installed = importServerSetupReview(
      env + "JOB_HISTORY_RETENTION_DAYS=36501\n",
    );
    f.current.mockReturnValue(installed);
    const session = createServerSetupSession(f.host);
    await expect(session.preview(installed)).resolves.toMatchObject({
      readiness: { review: installed },
    });
    await expect(
      session.preview({
        ...installed,
        operator: { jobHistoryRetentionDays: 36_502 },
      }),
    ).rejects.toThrow("INVALID_REVIEW");
    expect(f.preview).toHaveBeenCalledOnce();
  });
  it("binds one-use approval to the exact reviewed candidate and never reuses approval", async () => {
    const f = fixture(),
      session = createServerSetupSession(f.host);
    const first = await session.preview(model());
    const changed = model();
    changed.runtime.limits.maxQueueLength = 42;
    const second = await session.preview(changed);
    await expect(session.apply(first.confirmation)).rejects.toThrow(
      "REVIEW_CONFIRMATION_REQUIRED",
    );
    await session.apply(second.confirmation);
    expect(f.apply).toHaveBeenCalledExactlyOnceWith({
      review: changed,
      internal: "private-adapter-data",
    });
    await expect(session.apply(second.confirmation)).rejects.toThrow(
      "SESSION_COMPLETE",
    );
    await expect(session.preview(model())).rejects.toThrow("SESSION_COMPLETE");
  });
  it.each([null, "", "é".repeat(43), {}, "a".repeat(43)])(
    "rejects malformed approval %j without invoking the adapter",
    async (value) => {
      const f = fixture(),
        session = createServerSetupSession(f.host);
      await session.preview(model());
      await expect(session.apply(value)).rejects.toThrow(
        "REVIEW_CONFIRMATION_REQUIRED",
      );
      expect(f.apply).not.toHaveBeenCalled();
    },
  );
  it("invalidates an earlier review if the replacement is invalid", async () => {
    const f = fixture(),
      session = createServerSetupSession(f.host);
    const first = await session.preview(model());
    await expect(
      session.preview({ ...model(), secret: "private" }),
    ).rejects.toThrow("INVALID_REVIEW");
    await expect(session.apply(first.confirmation)).rejects.toThrow(
      "REVIEW_CONFIRMATION_REQUIRED",
    );
    expect(f.preview).toHaveBeenCalledTimes(1);
  });
  it("rejects an out-of-range full review and permits preserving an installed legacy value", async () => {
    const f = fixture();
    const session = createServerSetupSession(f.host);
    const submitted = {
      ...model(),
      operator: { jobHistoryRetentionDays: 36501 },
    };
    await expect(session.preview(submitted)).rejects.toThrow("INVALID_REVIEW");
    expect(f.preview).not.toHaveBeenCalled();

    f.current.mockReturnValue(
      importServerSetupReview(env + "JOB_HISTORY_RETENTION_DAYS=36501\n"),
    );
    await expect(session.preview(submitted)).resolves.toMatchObject({
      review: submitted,
    });
    await expect(
      session.preview({
        ...submitted,
        operator: { jobHistoryRetentionDays: 36502 },
      }),
    ).rejects.toThrow("INVALID_REVIEW");
  });

  it("asks for the OIDC display name to be changed when an installed label that setup no longer writes blocks a review", async () => {
    const f = fixture();
    const installed = importServerSetupReview(
      env.replace(
        "AUTH_MODE=password",
        [
          "AUTH_BACKEND=native",
          "AUTH_PASSWORD_ENABLED=true",
          "AUTH_OIDC_ENABLED=true",
          "OIDC_ISSUER=https://identity.example.test/tenant",
          "OIDC_CLIENT_ID=fixture-client",
          "OIDC_DISPLAY_NAME=School #1",
        ].join("\n"),
      ),
    );
    f.current.mockReturnValue(installed);
    const session = createServerSetupSession(f.host);
    const code = "OIDC_DISPLAY_NAME_CHANGE_REQUIRED";
    // A change to another setting and a review of the installed settings as
    // they are both keep the label.
    await expect(
      session.preview(
        { "operator.artifactRetentionHours": 48 },
        { patch: true },
      ),
    ).rejects.toMatchObject({ code, message: code });
    await expect(session.preview(installed)).rejects.toMatchObject({ code });
    expect(f.preview).not.toHaveBeenCalled();
    // Any other refused value keeps the general message.
    await expect(
      session.preview(
        { "operator.artifactRetentionHours": "48" },
        { patch: true },
      ),
    ).rejects.toMatchObject({ code: "INVALID_REVIEW" });

    // One review may change the label together with the other setting.
    const reviewed = await session.preview(
      {
        "authentication.oidc.displayName": "School 1",
        "operator.artifactRetentionHours": 48,
      },
      { patch: true },
    );
    expect(reviewed.confirmation).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(reviewed.review.operator).toMatchObject({
      artifactRetentionHours: 48,
    });

    // Every setup language names the setting and what the label may not hold.
    const explanations = displayLocales.map(
      (locale) => setupTexts(locale)[code] as string,
    );
    expect(new Set(explanations).size).toBe(displayLocales.length);
    for (const [index, explanation] of explanations.entries()) {
      expect(explanation, displayLocales[index]).toContain("OIDC");
      expect(explanation, displayLocales[index]).toContain("#");
      expect(explanation).not.toBe(
        setupTexts(displayLocales[index] ?? "en").INVALID_REVIEW,
      );
    }
  });

  it("does not invoke object getters or leak host errors", async () => {
    const f = fixture(),
      session = createServerSetupSession(f.host);
    const getter = vi.fn();
    await expect(
      session.preview(
        Object.defineProperty(model(), "runtime", { get: getter }),
      ),
    ).rejects.toThrow("INVALID_REVIEW");
    expect(getter).not.toHaveBeenCalled();
    f.preview.mockImplementation(() => {
      throw new Error("secret-url-and-password");
    });
    await expect(session.preview(model())).rejects.toThrow(
      /^HOST_REVIEW_FAILED$/,
    );
    f.current.mockImplementation(() => {
      throw new Error("private-environment");
    });
    await expect(session.status()).rejects.toThrow(/^HOST_UNAVAILABLE$/);
  });
  it("serializes mutations and does not cancel a running host transaction", async () => {
    const f = fixture(),
      gate = deferred();
    const apply = vi.fn(() => gate.promise);
    const session = createServerSetupSession({ ...f.host, apply });
    const review = await session.preview(model());
    const running = session.apply(review.confirmation);
    await expect(session.status()).rejects.toThrow("SESSION_BUSY");
    await expect(session.preview(model())).rejects.toThrow("SESSION_BUSY");
    expect(() => session.close()).toThrow("SESSION_BUSY");
    gate.resolve();
    await running;
    expect(apply).toHaveBeenCalledTimes(1);
  });
  it("fails closed after a partial apply and requires a new review, not an automatic retry", async () => {
    const f = fixture();
    f.apply.mockImplementation(() => {
      throw new Error("secret ENOSPC");
    });
    const session = createServerSetupSession(f.host),
      review = await session.preview(model());
    await expect(session.apply(review.confirmation)).rejects.toThrow(
      /^APPLY_FAILED_RECOVERY_MAY_BE_REQUIRED$/,
    );
    await expect(session.apply(review.confirmation)).rejects.toThrow(
      "REVIEW_CONFIRMATION_REQUIRED",
    );
    expect(f.apply).toHaveBeenCalledTimes(1);
  });
  it("passes on only host diagnostics that are marked as safe to display", async () => {
    const f = fixture();
    const diagnostic = "Runtime inventory restoration failed: no space left";
    const failure = new Error("INSTALLATION_FAILED_RECOVERY_REQUIRED", {
      cause: Object.assign(new Error("private path"), {
        setupDiagnostic: diagnostic,
      }),
    });
    f.apply.mockImplementation(() => {
      throw failure;
    });
    const recover = vi.fn(() => Promise.reject(failure));
    const session = createServerSetupSession({ ...f.host, recover });
    const review = await session.preview(model());
    await expect(session.apply(review.confirmation)).rejects.toMatchObject({
      message: "APPLY_FAILED_RECOVERY_MAY_BE_REQUIRED",
      detail: diagnostic,
    });
    await expect(session.recover()).rejects.toMatchObject({
      message: "RECOVERY_FAILED_PRIVATE_STATE_RETAINED",
      detail: diagnostic,
    });
    recover.mockRejectedValue(new Error("secret ENOSPC"));
    await expect(session.recover()).rejects.not.toHaveProperty("detail");
  });
  it("expires using a monotonic clock and never extends expiry on reads/reviews", async () => {
    let clock = 0;
    const f = fixture(),
      session = createServerSetupSession(f.host, {
        clock: () => clock,
        lifetimeMs: 1000,
      });
    const review = await session.preview(model());
    clock = 999;
    await session.status();
    clock = 1000;
    await expect(session.apply(review.confirmation)).rejects.toThrow(
      "SESSION_CLOSED",
    );
    expect(f.apply).not.toHaveBeenCalled();
  });
  it.each([0, -1, 0.5, 7_200_001, NaN])(
    "validates session lifetime %s",
    (lifetimeMs) => {
      expect(() =>
        createServerSetupSession(fixture().host, { lifetimeMs }),
      ).toThrow("INVALID_LIFETIME");
    },
  );
  it("bounds preview operations per session", async () => {
    const f = fixture(),
      session = createServerSetupSession(f.host);
    for (let i = 0; i < 128; i++) await session.preview(model());
    await expect(session.preview(model())).rejects.toThrow("REVIEW_LIMIT");
    expect(f.preview).toHaveBeenCalledTimes(128);
  });
});

it("applies only the ingress credentials captured at review", async () => {
  const { host, apply } = fixture();
  const session = createServerSetupSession({
    ...host,
    scope: "ingress-prepared-host",
  });
  const candidate = patchServerSetupReview(
    model(),
    {
      "ingress.accessScope": "lan",
      "ingress.tlsProvider": "automatic",
      "ingress.listenAddress": "192.168.5.4",
      "ingress.allowedNetworks": ["192.168.5.0/24"],
      "ingress.lanHttps.termsAccepted": true,
    },
    "ingress",
  );
  const credentials = { lanInvitation: "reviewed-invitation-".padEnd(43, "Z") };
  const reviewed = await session.preview(candidate, {
    ingressCredentials: credentials,
  });
  expect(JSON.stringify(reviewed)).not.toContain(credentials.lanInvitation);
  await expect(
    session.apply(reviewed.confirmation, { lanInvitation: "b".repeat(43) }),
  ).rejects.toMatchObject({ code: "INVALID_INITIAL_CREDENTIALS" });
  expect(apply).not.toHaveBeenCalled();
  await session.apply(reviewed.confirmation);
  expect(apply.mock.calls[0]?.[1]).toEqual(credentials);
  session.close();
});

describe("existing wizard operation boundaries", () => {
  const target = patchServerSetupReview(
    model(),
    {
      "authentication.oidcEnabled": true,
      "authentication.oidc.issuer": "https://id.example.test/tenant",
      "authentication.oidc.clientId": "renderer",
    },
    "existing",
  );
  const secret = "fixture-client-secret";
  const bindingFor = (client: string, value: string) =>
    authenticationEnvironmentHash(
      JSON.stringify(["https://id.example.test/tenant", client, value]),
    );
  const provider = bindingFor("renderer", secret);
  const ownerId = "user_" + "a".repeat(32);

  it.each([
    { state: "active legacy", current: target, binding: null, ready: true },
    { state: "disabled legacy", current: model(), binding: null, ready: false },
    {
      state: "disabled, different client",
      current: model(),
      binding: bindingFor("other-client", secret),
      ready: false,
    },
    {
      state: "disabled, secret replaced since staging",
      current: model(),
      binding: bindingFor("renderer", "previous-secret"),
      ready: false,
    },
    {
      state: "disabled, staged for target",
      current: model(),
      binding: provider,
      ready: true,
    },
  ])(
    "checks the target OIDC secret binding ($state)",
    async ({ current, binding, ready }) => {
      const host = createExistingSetupWizardHost("release", () => current, {
        requireIdle: () => {},
        inspect: () =>
          Promise.resolve({
            current,
            binding: {
              envelope: "review",
              oidcSecret: secret,
              oidcSecretBinding: binding,
              ownerReady: true,
            },
            ownerReady: true,
            overrides: {},
            unchanged: false,
            units: [],
          }),
      });
      const session = createServerSetupSession(host);
      const checked = await session.preview(target);
      expect(Boolean(checked.confirmation)).toBe(ready);
      expect(JSON.stringify(checked)).not.toContain(secret);
      session.close();
    },
  );

  it.each(["before", "cutover", "committed", "indeterminate", "ok"])(
    "checks reviewed overrides and Owner preparation outcomes (%s)",
    async (when) => {
      const current = model();
      const reviewed = {
        current,
        binding: {
          envelope: "review",
          oidcSecret: null,
          oidcSecretBinding: null,
          ownerReady: true,
        },
        ownerReady: true,
        overrides: { MAX_QUEUE_LENGTH: 3 },
        unchanged: false,
        units: [],
      };
      const preparation = {
        binding: {
          envelope: "review",
          secretBefore: null,
          secretBindingBefore: null,
        },
        overrides: reviewed.overrides,
        units: [],
        secretChanged: true,
        unchanged: false,
      };
      const writes: string[] = [];
      const host = createExistingSetupWizardHost("release", () => current, {
        requireIdle: () => {},
        inspect: () => Promise.resolve(reviewed),
        prepare: (_candidate, _request, confirm) => {
          if (confirm) {
            confirm(
              when === "before"
                ? { ...preparation, overrides: { MAX_QUEUE_LENGTH: 4 } }
                : preparation,
            );
            writes.push("Owner preparation");
            if (when === "committed" || when === "indeterminate")
              throw Object.assign(new Error("Provisioner interrupted"), {
                code:
                  when === "committed"
                    ? "OWNER_PREPARATION_COMMITTED"
                    : "OWNER_PREPARATION_INDETERMINATE",
              });
          }
          return Promise.resolve(preparation);
        },
        apply: (_scope, _candidate, _credentials, confirm) => {
          confirm({
            ...reviewed,
            binding: {
              ...reviewed.binding,
              oidcSecret: secret,
              oidcSecretBinding: provider,
            },
            overrides:
              when === "cutover" ? { MAX_QUEUE_LENGTH: 4 } : reviewed.overrides,
          });
          writes.push("cutover");
          return Promise.resolve({ unchanged: false });
        },
      });
      const session = createServerSetupSession(host);
      const checked = await session.preview(target, {
        preparation: {
          method: "oidc",
          ownerId,
          secretOnly: true,
          oidcClientSecret: secret,
        },
      });
      expect(checked.confirmation).not.toBeNull();
      const operation = session.apply(checked.confirmation);
      if (when === "ok")
        await expect(operation).resolves.toEqual({ phase: "complete" });
      else
        await expect(operation).rejects.toMatchObject({
          code:
            when === "before"
              ? "SETTINGS_CHANGED"
              : when === "indeterminate"
                ? "OWNER_PREPARATION_INDETERMINATE"
                : "OWNER_PREPARATION_COMMITTED",
        });
      expect(writes).toEqual(
        when === "before"
          ? []
          : when === "ok"
            ? ["Owner preparation", "cutover"]
            : ["Owner preparation"],
      );
      session.close();
    },
  );
});

describe("CUI adapter", () => {
  it("prints font defaults, requirements and lookup instructions and returns to the unchanged menu", async () => {
    const f = fixture();
    const lines: string[] = [];
    const menus: string[][] = [];
    const result = await runServerSetupCui(f.host, {
      print: (line) => lines.push(line),
      ask: (prompt) => {
        expect(prompt.trim()).toBe(terminalSetupText("selectCategory"));
        menus.push(lines.splice(0));
        if (menus.length > 1) return Promise.resolve("");
        const item = menus[0]?.find((line) =>
          line.endsWith(". " + terminalSetupText("fontStatus")),
        );
        if (!item) throw new Error("Missing font status");
        return Promise.resolve(item.split(".")[0] ?? "");
      },
    });
    expect(result).toEqual({ applied: false });
    expect(menus).toHaveLength(2);
    expect(menus[1]).toEqual([
      terminalSetupText("fontPolicy"),
      terminalSetupText("fontAdmin"),
      terminalSetupText("fontAuthorization"),
      terminalSetupText("fontSafety"),
      terminalSetupText("fontRetirementCheck"),
      terminalSetupText("fontArchiveCheck"),
      terminalSetupText("fontDelivery"),
      terminalSetupText("fontAccount"),
      terminalSetupText("fontCli"),
      "n624-latex admin system font-updates --format text",
      ...(menus[0] ?? []).filter((line) => /^\d+\. /.test(line)),
    ]);
    expect(f.preview).not.toHaveBeenCalled();
    expect(f.apply).not.toHaveBeenCalled();
  });

  function runtimeSetting(printed: string[], key: string) {
    const setting = printed.findLast((line) =>
      line.includes(terminalSetupText(key) + " ["),
    );
    if (!setting) throw new Error(`Missing setting ${key}`);
    return setting.split(".")[0] ?? "";
  }

  it("chooses and reviews long-term storage and Project mode by name", async () => {
    const f = fixture();
    const printed: string[] = [];
    const answers = [
      () => "2",
      () => runtimeSetting(printed, "pinningSetting"),
      () => "deny",
      () => runtimeSetting(printed, "projectOutputMode"),
      () => "latest",
      () => "",
      () => "4",
      () => "APPLY",
    ];
    await runServerSetupCui(f.host, {
      ask: () => Promise.resolve(answers.shift()?.() ?? ""),
      print: (line) => printed.push(line),
    });
    expect(f.preview.mock.calls[0]?.[0].operator).toMatchObject({
      allowProjectArtifactPinning: 0,
      projectOutputMode: 4,
    });
    // Each edit explains the rule, then the combined review explains it once.
    expect(
      printed.filter(
        (line) => line === terminalSetupText("projectPinningHelp"),
      ),
    ).toHaveLength(3);
    expect(printed.join("\n")).toContain(
      terminalSetupText("storageYes") + " → " + terminalSetupText("storageNo"),
    );
    expect(printed.join("\n")).toContain(
      terminalSetupText("finalOnly") +
        " → " +
        terminalSetupText("latestSuccess"),
    );
  });

  it("shows the edited quota in bytes and GiB and previews the exact byte count", async () => {
    const f = fixture();
    const printed: string[] = [];
    const answers = [
      () => "2",
      () => runtimeSetting(printed, "userQuota"),
      (prompt: string) => {
        expect(prompt).toContain("1073741824 B (1 GiB)");
        return "1610612737";
      },
      () => "",
      () => "4",
      () => "",
    ];
    await runServerSetupCui(f.host, {
      ask: (prompt) => Promise.resolve(answers.shift()?.(prompt) ?? ""),
      print: (line) => printed.push(line),
    });
    expect(printed).toContain(terminalSetupText("quotaHelp"));
    expect(
      printed.some((line) =>
        line.includes(
          `${terminalSetupText("userQuota")} [1610612737 B (1.5 GiB)]`,
        ),
      ),
    ).toBe(true);
    expect(printed).toContain(
      `${terminalSetupText("userQuota")}  1 GiB → 1.5 GiB`,
    );
    expect(
      f.preview.mock.calls[0]?.[0].runtime.limits.maxUserStorageBytes,
    ).toBe(1610612737);
    expect(f.apply).not.toHaveBeenCalled();
  });

  it("resets a Source retention override with the default choice", async () => {
    const f = fixture();
    f.current.mockReturnValue(
      importServerSetupReview(
        env + "ARTIFACT_RETENTION_HOURS=72\nSOURCE_RETENTION_HOURS=336\n",
      ),
    );
    const printed: string[] = [];
    let step = 0;
    const ask = vi.fn((prompt: string) => {
      const answers = [
        () => "2",
        () => runtimeSetting(printed, "web_SOURCE_RETENTION_HOURS"),
        () => {
          expect(prompt).toContain("336");
          expect(prompt).toContain("/ default");
          return "default";
        },
        () => "",
        () => "4",
        () => "APPLY",
      ];
      return Promise.resolve(answers[step++]?.() ?? "");
    });
    await runServerSetupCui(f.host, {
      ask,
      print: (line) => printed.push(line),
    });
    expect(
      f.preview.mock.calls[0]?.[0].operator?.sourceRetentionHours,
    ).toBeNull();
    expect(
      printed.some((line) =>
        line.startsWith(terminalSetupText("web_SOURCE_RETENTION_HOURS")),
      ),
    ).toBe(true);
    expect(
      printed.some((line) => line.startsWith(terminalSetupText("trustProxy"))),
    ).toBe(false);
    expect(f.apply).toHaveBeenCalledOnce();
  });

  it("accepts memory limits, backup reserves, output mode and Source cache limits together", async () => {
    const f = fixture();
    const answers = [
      "2",
      "17",
      "500",
      "18",
      "2048",
      "19",
      "0",
      "21",
      "3",
      "22",
      "4096",
      "24",
      "8",
      "25",
      "12.5",
      "26",
      "off",
      "27",
      "30",
      "28",
      "134217728",
      "",
      "4",
      "APPLY",
    ];
    const ask = vi.fn(() => Promise.resolve(answers.shift() ?? ""));
    await runServerSetupCui(f.host, { ask, print: () => {} });
    expect(f.preview.mock.calls[0]?.[0].backupSchedule).toBe("weekly");
    expect(f.preview.mock.calls[0]?.[0].backupPreflight).toEqual({
      temporaryReserveBytes: 4096,
    });
    expect(f.preview.mock.calls[0]?.[0].runtime.outputMode).toBe("monitoring");
    expect(f.preview.mock.calls[0]?.[0].runtime.limits).toMatchObject({
      minimumAvailableMemoryBytes: 500 * 1024 ** 2,
      maximumMemoryBytes: 2 * 1024 ** 3,
      maximumSwapBytes: 0,
    });
    expect(f.preview.mock.calls[0]?.[0].operator?.sourceTreeMaxBytes).toBe(
      134217728,
    );
    expect(f.preview.mock.calls[0]?.[0].operator).toMatchObject({
      memoryPsiLimitPercent: 12.5,
      ioPsiLimitPercent: "off",
      resourceShortageLimitMinutes: 30,
    });
    expect(f.apply).toHaveBeenCalledOnce();
    expect(ask).toHaveBeenCalledTimes(24);
  });
  it.each(["APPLY", "cancel"])(
    "reviews only the selected limit and its impact before %s",
    async (answer) => {
      const f = fixture();
      const lines: string[] = [];
      const answers = ["2", "13", "42", "", "4", answer];
      f.preview.mockImplementation((review) => ({
        review,
        internal: "private-adapter-data",
        wizard: { units: ["latex-renderer-worker.service"] },
      }));
      const finish = vi.fn(() => Promise.resolve());
      const result = await runServerSetupCui(
        {
          ...f.host,
          settings: () => ({ overrides: { MAX_QUEUE_LENGTH: 55 } }),
        },
        {
          ask: () => Promise.resolve(answers.shift() ?? ""),
          print: (line) => lines.push(line),
        },
        undefined,
        finish,
      );
      expect(finish).toHaveBeenCalledTimes(answer === "APPLY" ? 1 : 0);
      const candidate = f.preview.mock.calls[0]?.[0];
      expect(candidate?.runtime.limits).toEqual({
        ...model().runtime.limits,
        maxQueueLength: 42,
      });
      expect(result.applied).toBe(answer === "APPLY");
      expect(f.apply).toHaveBeenCalledTimes(answer === "APPLY" ? 1 : 0);
      expect(lines.join("\n")).toContain("100 → 42");
      expect(lines.join("\n")).toContain("latex-renderer-worker.service");
      expect(lines.join("\n")).toContain(
        "admin system config reset max_queue_length",
      );
      expect(lines.join("\n")).not.toContain("private-adapter-data");
    },
  );
  it.each(["APPLY", "cancel"])(
    "prepares an existing Password Owner before switching from Access when confirmed (%s)",
    async (answer) => {
      const current = importServerSetupReview(
        env
          .replace("DEPLOYMENT_MODE=standalone", "DEPLOYMENT_MODE=cloudflare")
          .replace(
            "AUTH_MODE=password",
            [
              "AUTH_MODE=cloudflare-access",
              "CLOUDFLARE_ACCESS_ISSUER=https://fixture.cloudflareaccess.com",
              `CLOUDFLARE_ADMIN_AUDIENCE=${"a".repeat(64)}`,
              `CLOUDFLARE_REMOTE_MCP_AUDIENCE=${"b".repeat(64)}`,
            ].join("\n"),
          ),
      );
      const changes: string[] = [];
      const ownerId = "user_" + "a".repeat(32);
      const secret = "fixture-private-owner-passphrase";
      const binding = {
        envelope: "bound-settings",
        oidcSecret: null,
        ownerReady: false,
      };
      const preview = {
        current,
        binding,
        overrides: {},
        ownerReady: false,
        unchanged: false,
        units: ["latex-renderer-admin-api.service"],
      };
      const prepare = vi.fn<
        NonNullable<
          NonNullable<
            Parameters<typeof createExistingSetupWizardHost>[2]
          >["prepare"]
        >
      >((_candidate, request, confirm) => {
        expect(request).toMatchObject({
          ownerId,
          method: "password",
          password: secret,
        });
        const review = {
          binding: { envelope: binding.envelope, secretBefore: null },
          overrides: {},
          units: [],
          secretChanged: false,
          unchanged: false,
        };
        if (confirm) {
          confirm(review);
          changes.push("prepare-owner");
        }
        return Promise.resolve(review);
      });
      const host = createExistingSetupWizardHost(
        "verified-release",
        () => current,
        {
          settings: () => ({}),
          requireIdle: () => {},
          inspect: (_scope, candidate) => {
            expect(candidate.deployment.authentication.authentication).toEqual({
              backend: "native",
              passwordEnabled: true,
              oidcEnabled: false,
            });
            return Promise.resolve(preview);
          },
          prepare,
          apply: (_scope, _candidate, credentials, confirm) => {
            expect(credentials).toBeUndefined();
            expect(changes).toEqual(["prepare-owner"]);
            confirm({ ...preview, ownerReady: true });
            changes.push("apply");
            return Promise.resolve({ unchanged: false });
          },
        },
      );
      const answers = ["1", "1", "1", "", "4", ownerId, "owner", answer];
      const lines: string[] = [];
      const askSecret = vi.fn(() => Promise.resolve(secret));
      expect(
        await runServerSetupCui(host, {
          ask: () => Promise.resolve(answers.shift() ?? ""),
          askSecret,
          print: (line) => lines.push(line),
        }),
      ).toEqual({ applied: answer === "APPLY" });
      expect(prepare).toHaveBeenCalledTimes(answer === "APPLY" ? 2 : 1);
      expect(askSecret).toHaveBeenCalledTimes(2);
      expect(changes).toEqual(
        answer === "APPLY" ? ["prepare-owner", "apply"] : [],
      );
      expect(lines.join("\n")).not.toContain(secret);
      expect(lines.join("\n")).toContain(
        "Sessions for these sign-in methods will be invalidated  Access",
      );
    },
  );
  it.each([true, false])(
    "finishes existing setup only after committed recovery (%s)",
    async (committed) => {
      const f = fixture();
      const answers = ["5", "RECOVER", ""];
      const recover = vi.fn(() => ({ committed }));
      const finish = vi.fn(() => Promise.resolve());
      const result = await runServerSetupCui(
        { ...f.host, recover },
        {
          ask: () => Promise.resolve(answers.shift() ?? ""),
          print: () => {},
        },
        undefined,
        finish,
      );
      expect(recover).toHaveBeenCalledOnce();
      expect(result.applied).toBe(committed);
      expect(finish).toHaveBeenCalledTimes(committed ? 1 : 0);
    },
  );
  it.each([true, false])(
    "warns in the terminal when an audit entry is missing (apply succeeded %s)",
    async (success) => {
      const f = fixture();
      const lines: string[] = [];
      const answers = ["2", "13", "42", "", "4", "APPLY", "RECOVER"];
      f.preview.mockImplementation((review) => ({
        review,
        internal: "private-adapter-data",
        wizard: { units: [] },
      }));
      f.apply.mockImplementation(() => {
        if (success) return { audit: "failed" };
        throw new Error("private-host-error", {
          cause: Object.assign(new Error("private-host-error"), {
            audit: "failed",
          }),
        });
      });
      const result = await runServerSetupCui(
        {
          ...f.host,
          recover: () => ({ committed: true, audit: "failed" }),
        },
        {
          ask: () => Promise.resolve(answers.shift() ?? ""),
          print: (line) => lines.push(line),
        },
      );
      expect(result).toEqual({ applied: true });
      expect(
        lines.filter((line) => line === terminalSetupText("auditWriteFailed")),
      ).toHaveLength(success ? 1 : 2);
      expect(lines.join("\n")).not.toContain("private-host-error");
      expect(f.apply).toHaveBeenCalledOnce();
    },
  );

  it("shows the host diagnostic when apply and recovery fail", async () => {
    const f = fixture();
    const lines: string[] = [];
    const answers = ["2", "13", "42", "", "4", "APPLY", "RECOVER"];
    const failed = (setupDiagnostic: string) => () => {
      throw Object.assign(new Error("private-host-error"), { setupDiagnostic });
    };
    f.preview.mockImplementation((review) => ({
      review,
      internal: "private-adapter-data",
      wizard: { units: [] },
    }));
    f.apply.mockImplementation(failed("restoration failed first"));
    await expect(
      runServerSetupCui(
        { ...f.host, recover: failed("restoration failed again") },
        {
          ask: () => Promise.resolve(answers.shift() ?? ""),
          print: (line) => lines.push(line),
        },
      ),
    ).rejects.toThrow("RECOVERY_FAILED_PRIVATE_STATE_RETAINED");
    expect(lines.slice(-2)).toEqual([
      "restoration failed first",
      "restoration failed again",
    ]);
    expect(lines.join("\n")).not.toContain("private-host-error");
  });
  it("does not apply if prompting is interrupted", async () => {
    const f = fixture();
    await expect(
      runServerSetupCui(f.host, {
        ask: () => Promise.reject(new Error("terminal closed")),
        print: () => {},
      }),
    ).rejects.toThrow("terminal closed");
    expect(f.apply).not.toHaveBeenCalled();
  });
});

async function webFixture(options = {}, host?: ServerSetupSessionHost) {
  const f = fixture(),
    web = await startServerSetupWeb(host ?? f.host, options);
  webServers.push(web);
  const post = (
    path: string,
    body: unknown,
    headers: Record<string, string> = {},
  ) =>
    fetch(`${web.origin}${path}`, {
      method: "POST",
      headers: {
        Origin: web.origin,
        "Content-Type": "application/json",
        ...headers,
      },
      body: JSON.stringify(body),
    });
  const response = await post("/api/session", {
    bootstrap: new URL(web.bootstrapUrl).hash.slice(1),
  });
  const credentials = (await response.json()) as {
    token: string;
    csrf: string;
  };
  const headers = {
    Authorization: `Bearer ${credentials.token}`,
    "X-CSRF-Token": credentials.csrf,
  };
  return { ...f, web, post, headers };
}

describe("short-lived loopback Web adapter", () => {
  it.each(["apply", "recover"])(
    "reads the committed environment during backup steps after initial %s",
    async (action) => {
      const saved = env
        .replace(
          "DEPLOYMENT_MODE=standalone",
          "DEPLOYMENT_MODE=cloudflare\nINGRESS_ACCESS_SCOPE=internet\nINGRESS_TLS_PROVIDER=cloudflare",
        )
        .replaceAll("renderer.example.test", "saved.example.test");
      const review = importServerSetupReview(saved);
      const read = vi.fn(() => (action === "apply" ? "PARTIAL=file" : env));
      const inventory = vi.fn(() => []);
      let pending = false;
      const commit = () => {
        pending = false;
        read.mockReturnValue(saved);
        return action === "apply"
          ? { installed: true }
          : { recovered: true, committed: true };
      };
      // Run the long-lived adapter with isolated host operations, as in the
      // installation transaction fixtures. No system files or services are used.
      const source = await readFile(
        new URL(
          "../deploy/scripts/server-setup-initial-host.mjs",
          import.meta.url,
        ),
        "utf8",
      );
      const factory = source.slice(
        source.indexOf("async function createInitialServerSetupHost("),
      );
      const { lockedInstallationHost, installationConfirmation } =
        await import("../deploy/scripts/server-setup-initial-host.mjs");
      const host = await (new Script(`(${factory})()`).runInNewContext({
        process: { geteuid: () => 0, env: {} },
        command: () => "group:x:42:",
        account: () => 42,
        controlledServerSetupRelease: vi.fn(),
        systemctl: vi.fn(),
        prepareServerSetupDirectory: vi.fn(),
        journalRoot: "/fixture",
        secretRoot: "/fixture",
        databasePath: "/fixture/renderer.sqlite3",
        lockedInstallationHost,
        installationConfirmation,
        ServerSetupSecrets: vi.fn(),
        installationStore: () => ({
          journal: () =>
            pending ? { kind: "initial", after: { environment: saved } } : null,
          slot: (name: string) => name,
          read,
        }),
        installationSettingsUnchanged: vi.fn(),
        acquireMutationLock: () => ({ release: vi.fn() }),
        inspectInstallation: () => ({ envelope: {} }),
        installationSetupUnits: () => [],
        applyInstallation: commit,
        recoverInstallation: commit,
        initialServerSetupDefaults,
        importServerSetupReview,
        readSettingsInventory: inventory,
        readSetupRuntimeOverrides: () => ({}),
      }) as Promise<ServerSetupSessionHost>);
      const setupOverview = vi.fn(() => ({}));
      const f = await webFixture(
        { backupRetention: vi.fn(), dashboard: { setupOverview } },
        host,
      );
      const post = (path: string, body = {}) => f.post(path, body, f.headers);
      expect(await (await post("/api/status")).json()).toMatchObject({
        review: initialServerSetupDefaults(),
      });
      expect(read).not.toHaveBeenCalled();
      expect(inventory).toHaveBeenCalledWith(null, 42, { initial: true });
      if (action === "apply") {
        const { confirmation } = (await (
          await post("/api/preview", { review })
        ).json()) as { confirmation: string };
        const owner = {
          displayName: "Owner",
          loginName: "owner",
          password: "fixture-owner-passphrase",
        };
        expect(
          (await post("/api/apply", { confirmation, credentials: { owner } }))
            .ok,
        ).toBe(true);
      } else {
        pending = true;
        expect(await host.current()).toEqual(review);
        expect(read).not.toHaveBeenCalled();
        expect(
          (await post("/api/recover", { confirmation: "RECOVER" })).ok,
        ).toBe(true);
      }
      expect(await (await post("/api/overview")).json()).toMatchObject({
        review,
      });
      expect(setupOverview).toHaveBeenCalledWith(review);
      expect(await (await post("/api/status")).json()).toMatchObject({
        phase: "complete",
        review,
      });
      expect(read).toHaveBeenCalledWith("environment");
      expect(inventory).toHaveBeenLastCalledWith(saved, 42, { initial: false });
      expect(
        await (await post("/api/preview", { review })).json(),
      ).toMatchObject({ code: "SESSION_COMPLETE" });
      expect(
        await (await post("/api/section", { section: "home" })).json(),
      ).toMatchObject({ review });
    },
  );
  it("returns only the marked host diagnostic after a failed apply", async () => {
    const f = await webFixture();
    f.apply.mockImplementation(() => {
      throw Object.assign(new Error("private-host-error"), {
        setupDiagnostic: "restoration failed",
      });
    });
    const reviewed = (await (
      await f.post("/api/preview", { review: model() }, f.headers)
    ).json()) as { confirmation: string };
    const response = await f.post(
      "/api/apply",
      { confirmation: reviewed.confirmation },
      f.headers,
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      code: "APPLY_FAILED_RECOVERY_MAY_BE_REQUIRED",
      detail: "restoration failed",
    });
  });
  it("checks setup credentials before conditional status and only continues on activity", async () => {
    const f = await webFixture({ idleMs: 1000, lifetimeMs: 5000 });
    const headers = {
      ...f.headers,
      Origin: f.web.origin,
      "X-Background-Refresh": "1",
    };
    const url = f.web.origin + "/api/status";
    const first = await fetch(url, { headers });
    expect(first.status).toBe(200);
    const tag = first.headers.get("ETag") ?? "";
    expect(Number(first.headers.get("X-Setup-Idle-Ms"))).toBeGreaterThan(0);
    expect(Number(first.headers.get("X-Setup-Lifetime-Ms"))).toBeGreaterThan(
      1000,
    );
    expect(tag).toBeTruthy();
    const conditional = { ...headers, "If-None-Match": tag };
    expect(
      (await fetch(url, { headers: { ...conditional, "X-CSRF-Token": "bad" } }))
        .status,
    ).toBe(403);
    expect((await f.post("/api/continue", {}, {})).status).toBe(403);
    await delay(600);
    expect((await f.post("/api/continue", {}, f.headers)).status).toBe(200);
    await delay(600);
    expect((await fetch(url, { headers: conditional })).status).toBe(304);
    await delay(600);
    await expect(fetch(url, { headers })).rejects.toThrow();
  });
  it("automatically closes an idle listener", async () => {
    const f = fixture(),
      web = await startServerSetupWeb(f.host, {
        lifetimeMs: 2000,
        idleMs: 1000,
      });
    webServers.push(web);
    await web.closed;
    expect(f.apply).not.toHaveBeenCalled();
    await expect(fetch(web.origin)).rejects.toThrow();
  });
  it("does not let idle expiry cancel a running bounded host transaction", async () => {
    const f = fixture(),
      gate = deferred(),
      apply = vi.fn(() => gate.promise);
    const web = await startServerSetupWeb(
      { ...f.host, apply },
      { lifetimeMs: 5000, idleMs: 1000 },
    );
    webServers.push(web);
    const post = (
      path: string,
      body: unknown,
      headers: Record<string, string> = {},
    ) =>
      fetch(`${web.origin}${path}`, {
        method: "POST",
        headers: {
          Origin: web.origin,
          "Content-Type": "application/json",
          ...headers,
        },
        body: JSON.stringify(body),
      });
    const credentials = (await (
      await post("/api/session", {
        bootstrap: new URL(web.bootstrapUrl).hash.slice(1),
      })
    ).json()) as { token: string; csrf: string };
    const headers = {
      Authorization: `Bearer ${credentials.token}`,
      "X-CSRF-Token": credentials.csrf,
    };
    const reviewed = (await (
      await post("/api/preview", { review: model() }, headers)
    ).json()) as { confirmation: string };
    const pending = post(
      "/api/apply",
      { confirmation: reviewed.confirmation },
      headers,
    );
    try {
      await vi.waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
      await delay(1200);
      expect((await post("/api/status", {}, headers)).status).toBe(409);
      expect(
        (
          await post(
            "/api/apply",
            { confirmation: reviewed.confirmation },
            headers,
          )
        ).status,
      ).toBe(409);
    } finally {
      gate.resolve();
    }
    expect((await pending).status).toBe(200);
    web.close();
    await web.closed;
  });
  it("serves a CSP-protected secret-free UI and exchanges the bootstrap only once", async () => {
    const f = await webFixture();
    const response = await fetch(f.web.origin);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("content-security-policy")).toContain(
      "frame-ancestors 'none'",
    );
    const html = await response.text();
    expect(html).not.toContain(new URL(f.web.bootstrapUrl).hash.slice(1));
    expect(html).not.toContain("do-not-send-this-to-browser");
    expect(
      (
        await f.post("/api/session", {
          bootstrap: new URL(f.web.bootstrapUrl).hash.slice(1),
        })
      ).status,
    ).toBe(403);
    expect((await f.post("/api/status", {}, f.headers)).status).toBe(200);
  });
  it("serves the built controller as a same-origin script with the setup CSP", async () => {
    const { web } = await webFixture();
    const page = await fetch(web.origin);
    expect(await page.text()).toContain(
      '<script src="/script.js" defer></script>',
    );
    const script = await fetch(`${web.origin}/script.js`);
    expect(script.status).toBe(200);
    expect(script.headers.get("content-type")).toMatch(/javascript/);
    expect(script.headers.get("cache-control")).toBe("no-store");
    expect(script.headers.get("content-security-policy")).toBe(
      page.headers.get("content-security-policy"),
    );
    expect(script.headers.get("content-security-policy")).toContain(
      "script-src 'self'",
    );
    expect(await script.text()).toBe(
      await readFile(
        new URL(
          "../packages/setup-web/dist/browser-assets/server-setup.js",
          import.meta.url,
        ),
        "utf8",
      ),
    );
  });
  it.each([
    { Origin: "https://attacker.example.test" },
    { Origin: "null" },
    { Origin: "" },
    { "X-CSRF-Token": "wrong" },
    { Authorization: "wrong" },
  ])("rejects forged origin/host/session/CSRF %j", async (extra) => {
    const f = await webFixture();
    expect(
      (
        await f.post(
          "/api/preview",
          { review: model() },
          { ...f.headers, ...extra },
        )
      ).status,
    ).toBe(403);
    expect(f.preview).not.toHaveBeenCalled();
  });
  it("rejects a forged Host on the actual HTTP wire, regardless of forwarding headers", async () => {
    const f = await webFixture();
    // Node fetch rewrites Host. Use raw HTTP to test the listener, not fetch's
    // filtering of forbidden request headers.
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const req = request(
        `${f.web.origin}/api/preview`,
        {
          method: "POST",
          headers: {
            ...f.headers,
            Host: "attacker.example.test",
            Origin: f.web.origin,
            "Content-Type": "application/json",
            "X-Forwarded-Host": new URL(f.web.origin).host,
          },
        },
        (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode));
        },
      );
      req.on("error", reject);
      req.end(JSON.stringify({ review: model() }));
    });
    expect(status).toBe(403);
    expect(f.preview).not.toHaveBeenCalled();
  });
  it("requires exact action fields and bounded JSON, and never exposes adapter errors", async () => {
    const f = await webFixture();
    expect(
      (
        await f.post(
          "/api/preview",
          { review: model(), command: "shell" },
          f.headers,
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await f.post(
          "/api/preview",
          { review: "x".repeat(129 * 1024) },
          f.headers,
        )
      ).status,
    ).toBe(413);
    f.preview.mockImplementation(() => {
      throw new Error("secret value");
    });
    const response = await f.post(
      "/api/preview",
      { review: model() },
      f.headers,
    );
    expect(await response.json()).toEqual({ code: "HOST_REVIEW_FAILED" });
  });
  it("rejects unrecognized routes, queries and GET mutations", async () => {
    const f = await webFixture();
    expect((await f.post("/api/shell", {}, f.headers)).status).toBe(404);
    expect(
      (await f.post("/api/status?bootstrap=secret", {}, f.headers)).status,
    ).toBe(403);
    expect((await fetch(`${f.web.origin}/api/apply`)).status).toBe(404);
    expect(f.apply).not.toHaveBeenCalled();
  });
  it("applies only after an exact review and returns to settings within the same session", async () => {
    const f = await webFixture();
    const checked = (await (
      await f.post("/api/preview", { review: model() }, f.headers)
    ).json()) as { confirmation: string };
    const response = await f.post(
      "/api/apply",
      { confirmation: checked.confirmation },
      f.headers,
    );
    expect(await response.json()).toEqual({ phase: "complete" });
    expect(
      (await f.post("/api/section", { section: "home" }, f.headers)).status,
    ).toBe(200);
    await f.post("/api/close", {}, f.headers);
    await f.web.closed;
    expect(f.apply).toHaveBeenCalledTimes(1);
    await expect(fetch(f.web.origin)).rejects.toThrow();
  });
  it("disposes the listener on explicit close without applying", async () => {
    const f = await webFixture();
    expect((await f.post("/api/close", {}, f.headers)).status).toBe(200);
    await f.web.closed;
    expect(f.apply).not.toHaveBeenCalled();
  });
});

describe("standalone HTTPS update policy", () => {
  const path = "/api/ingress-policy";
  const approval = "v1." + "a".repeat(64);
  const read = { operation: "status" };
  const adopt = { operation: "preview", action: "adopt" };
  const eligible = {
    ingressPolicy: "confirmation-required",
    templateVersion: "1.10.1",
  } as const;
  const preview = { ...eligible, action: "adopt", approval };

  it("requires the foreground existing-host session and refuses caller-supplied evidence", async () => {
    const ingressPolicy = vi.fn();
    for (const host of [
      { ...fixture().host, scope: "initial-prepared-host" as const },
      { ...fixture().host, scope: "ingress-prepared-host" as const },
      {
        ...fixture().host,
        current: () =>
          importServerSetupReview(
            env.replace(
              "DEPLOYMENT_MODE=standalone",
              "DEPLOYMENT_MODE=cloudflare\nINGRESS_ACCESS_SCOPE=internet\nINGRESS_TLS_PROVIDER=cloudflare",
            ),
          ),
      },
    ]) {
      const f = await webFixture({ ingressPolicy }, host);
      expect((await f.post(path, read, f.headers)).status).toBe(403);
    }
    const f = await webFixture({ ingressPolicy });
    for (const headers of [
      { ...f.headers, Origin: "https://other.example" },
      { ...f.headers, Authorization: "" },
      { ...f.headers, "X-CSRF-Token": "" },
      { ...f.headers, "X-Background-Refresh": "1" },
    ])
      expect((await f.post(path, read, headers)).status).toBe(403);
    for (const body of [
      adopt,
      { ...read, status: "managed" },
      { ...read, path: "/tmp/other" },
      { operation: "apply", action: "adopt", approval },
    ])
      expect((await f.post(path, body, f.headers)).ok).toBe(false);
    expect(ingressPolicy).not.toHaveBeenCalled();
  });

  it("offers no transition when a standalone host lacks management proof", async () => {
    const ingressPolicy = vi
      .fn()
      .mockResolvedValue({ ingressPolicy: "unmanaged" });
    const f = await webFixture({ ingressPolicy });
    const send = (body: unknown) => f.post(path, body, f.headers);
    expect(await (await send(read)).json()).toEqual({
      status: "unmanaged",
      actions: [],
    });
    for (const action of ["adopt", "disable", "enable"])
      expect((await send({ ...adopt, action })).ok).toBe(false);
    expect(ingressPolicy).toHaveBeenCalledOnce();
    ingressPolicy.mockResolvedValueOnce({ ingressPolicy: "managed" });
    expect((await send(read)).ok).toBe(false);
    expect((await send({ ...adopt, action: "disable" })).ok).toBe(false);
    expect(ingressPolicy).toHaveBeenCalledTimes(2);
  });

  it("keeps the exact approval private, cancels and replaces reviews, and consumes each confirmation once", async () => {
    const ingressPolicy = vi.fn((operation: string) =>
      Promise.resolve(
        operation === "apply"
          ? { audit: "failed", ingressPolicy: "managed", proof: "private" }
          : { ...preview, proof: "private" },
      ),
    );
    const f = await webFixture({ ingressPolicy });
    const send = (body: unknown) => f.post(path, body, f.headers);
    const view = {
      status: "confirmation-required",
      templateVersion: "1.10.1",
      actions: ["adopt", "disable"],
    };
    expect(await (await send(read)).json()).toEqual(view);
    for (const body of [
      { ...adopt, action: "enable" },
      { ...adopt, approval },
      { ...adopt, action: "reload" },
    ])
      expect((await send(body)).ok).toBe(false);
    expect(ingressPolicy).toHaveBeenCalledTimes(1);
    async function review() {
      const plan = (await (await send(adopt)).json()) as {
        confirmation: string;
      };
      expect(plan.confirmation).toMatch(/^[\w-]{43}$/);
      expect(plan).toEqual({
        ...view,
        confirmation: plan.confirmation,
      });
      return {
        operation: "apply",
        action: "adopt",
        confirmation: plan.confirmation,
      };
    }
    const cancelled = await review();
    await send({ operation: "cancel" });
    expect((await send(cancelled)).ok).toBe(false);
    const old = await review();
    const next = await review();
    expect(next.confirmation).not.toBe(old.confirmation);
    expect((await send(old)).ok).toBe(false);
    expect((await send({ ...(await review()), action: "disable" })).ok).toBe(
      false,
    );
    const other = await webFixture({ ingressPolicy });
    const current = await review();
    expect((await other.post(path, current, other.headers)).ok).toBe(false);
    expect(ingressPolicy.mock.calls.flat()).not.toContain("apply");
    expect(await (await send(current)).json()).toEqual({ audit: "failed" });
    expect(ingressPolicy).toHaveBeenLastCalledWith("apply", "adopt", approval);
    expect((await send(current)).ok).toBe(false);
    expect(f.apply).not.toHaveBeenCalled();
    expect(f.preview).not.toHaveBeenCalled();
  });

  it("rejects changed previews, stale host approvals and reviews left behind by navigation", async () => {
    const ingressPolicy = vi
      .fn()
      .mockResolvedValueOnce(eligible)
      .mockResolvedValueOnce({ ...preview, templateVersion: "1.7.2" })
      .mockResolvedValueOnce(preview)
      .mockRejectedValueOnce(
        Object.assign(new Error("private"), { setupCode: "STALE_APPROVAL" }),
      )
      .mockResolvedValueOnce(eligible)
      .mockResolvedValueOnce(preview);
    const f = await webFixture({ ingressPolicy });
    const send = (body: unknown) => f.post(path, body, f.headers);
    await send(read);
    expect(await (await send(adopt)).json()).toEqual({
      code: "SETTINGS_CHANGED",
    });
    const review = async () => ({
      operation: "apply",
      action: "adopt",
      confirmation: (
        (await (await send(adopt)).json()) as { confirmation: string }
      ).confirmation,
    });
    const stale = await review();
    expect(await (await send(stale)).json()).toEqual({
      code: "SETTINGS_CHANGED",
    });
    expect((await send(stale)).ok).toBe(false);
    await send(read);
    const abandoned = await review();
    await f.post("/api/section", { section: "home" }, f.headers);
    expect((await send(abandoned)).ok).toBe(false);
    expect(
      ingressPolicy.mock.calls.filter(([operation]) => operation === "apply"),
    ).toEqual([["apply", "adopt", approval]]);
  });

  it.each(["", "apply", "APPLY"])(
    "requires explicit terminal approval (%j) without applying ordinary settings",
    async (answer) => {
      const f = fixture();
      const lines: string[] = [];
      const ingressPolicy = vi
        .fn()
        .mockResolvedValueOnce(eligible)
        .mockResolvedValueOnce(preview)
        .mockResolvedValueOnce({ audit: "failed" });
      const answers = ["httpsUpdates", "httpsPolicy-adopt", answer, ""];
      const finish = vi.fn();
      await runServerSetupCui(
        f.host,
        {
          print: (line) => lines.push(line),
          ask: () => {
            const key = answers.shift() ?? "";
            if (!key.startsWith("https")) return Promise.resolve(key);
            const item = lines.find((line) =>
              line.endsWith(". " + terminalSetupText(key)),
            );
            if (!item) throw new Error("Missing menu entry " + key);
            return Promise.resolve(item.split(".")[0] ?? "");
          },
        },
        {
          ingressPolicy,
          notifications: vi.fn(),
          diagnostics: vi.fn(),
          recovery: vi.fn(),
          local: vi.fn(),
          agent: vi.fn(),
        },
        finish,
      );
      expect(lines.join("\n")).toContain(eligible.templateVersion);
      expect(lines.join("\n")).not.toContain(approval);
      expect(lines).toContain(terminalSetupText("httpsPolicyEffect"));
      expect(ingressPolicy.mock.calls).toEqual([
        ["status"],
        ["preview", "adopt"],
        ...(answer === "APPLY" ? [["apply", "adopt", approval]] : []),
      ]);
      expect(lines.includes(terminalSetupText("auditWriteFailed"))).toBe(
        answer === "APPLY",
      );
      expect(f.apply).not.toHaveBeenCalled();
      expect(finish).not.toHaveBeenCalled();
    },
  );
});

it("limits relay checks to the installed host and consumes each foreground approval once", async () => {
  const setupRelay = vi.fn(({ approval }: Record<string, string>) =>
    Promise.resolve(approval ? { enabled: true } : { approval: "plan" }),
  );
  const f = await webFixture({ dashboard: { setupRelay } });
  const path = "/api/relay-https",
    input = { action: "enable", approval: "" },
    approved = { ...input, approval: "plan" };
  for (const headers of [
    { ...f.headers, "X-CSRF-Token": "" },
    { ...f.headers, "X-Background-Refresh": "1" },
  ])
    expect((await f.post(path, input, headers)).status).toBe(403);
  for (const body of [
    approved,
    { ...input, origin: "https://other.example" },
    { ...input, action: "rotate" },
  ])
    expect((await f.post(path, body, f.headers)).ok).toBe(false);
  expect(setupRelay).not.toHaveBeenCalled();
  expect((await f.post(path, input, f.headers)).ok).toBe(true);
  expect(
    (await f.post(path, { ...approved, action: "disable" }, f.headers)).ok,
  ).toBe(false);
  expect((await f.post(path, approved, f.headers)).ok).toBe(true);
  expect((await f.post(path, approved, f.headers)).ok).toBe(false);
  expect(setupRelay).toHaveBeenCalledTimes(2);
});

it("restricts notification changes to the foreground setup session and redacts responses", async () => {
  const secret = "private-webhook-secret";
  const setupNotifications = vi.fn(() =>
    Promise.resolve({
      kinds: ["storage_low"],
      fields: {},
      webhook: ["storage_low"],
      smtp: [],
      destination: secret,
      saved: { webhook: "abcd1234-0123", smtp: secret, extra: secret },
      versions: { webhook: "a".repeat(64), smtp: secret, extra: secret },
    }),
  );
  const f = await webFixture({ dashboard: { setupNotifications } });
  const path = "/api/notifications";
  const input = {
    action: "set",
    channel: "webhook",
    kinds: ["storage_low"],
    destination: { key: secret },
    expectedId: null,
    expectedVersion: "b".repeat(64),
  };
  for (const headers of [
    { ...f.headers, "X-CSRF-Token": "" },
    { ...f.headers, "X-Background-Refresh": "1" },
  ])
    expect((await f.post(path, input, headers)).status).toBe(403);
  for (const action of ["set", "test", "disable"]) {
    const request = { ...input, action, expectedId: "abcd1234-0123" };
    for (const missing of [
      { expectedId: undefined, expectedVersion: undefined },
      { expectedId: undefined },
      { expectedVersion: undefined },
      { expectedId: secret },
      ...(action === "set" ? [] : [{ expectedId: null }]),
      { expectedVersion: null },
      { expectedVersion: secret },
      { expectedVersion: [input.expectedVersion] },
    ]) {
      const rejected = await f.post(
        path,
        { ...request, ...missing },
        f.headers,
      );
      expect(rejected.status).toBe(400);
      expect(await rejected.json()).toEqual({ code: "INVALID_REQUEST" });
    }
  }
  expect(setupNotifications).not.toHaveBeenCalled();
  const status = await f.post(path, { action: "status" }, f.headers);
  expect(await status.json()).toHaveProperty("versions", {
    webhook: "a".repeat(64),
    smtp: null,
  });
  const saved = await f.post(path, input, f.headers);
  expect(saved.ok).toBe(true);
  const response = await saved.text();
  expect(response).not.toContain(secret);
  expect(JSON.parse(response)).toHaveProperty("saved", {
    webhook: "abcd1234-0123",
    smtp: null,
  });
  setupNotifications.mockRejectedValueOnce(new Error(secret));
  const failed = await f.post(path, input, f.headers);
  expect(failed.status).toBe(400);
  expect(await failed.text()).not.toContain(secret);
});
it("binds ticket approval to the foreground setup session", async () => {
  const setupTickets = vi.fn(() => Promise.resolve({ approval: "plan" }));
  const f = await webFixture({ dashboard: { setupTickets } });
  const path = "/api/ticket-keys",
    input = { action: "rotate", reason: "test", kid: "", approval: "" };
  for (const headers of [
    { ...f.headers, "X-CSRF-Token": "" },
    { ...f.headers, "X-Background-Refresh": "1" },
  ])
    expect((await f.post(path, input, headers)).status).toBe(403);
  expect(
    (await f.post(path, { ...input, approval: "plan" }, f.headers)).ok,
  ).toBe(false);
  expect(setupTickets).not.toHaveBeenCalled();
  expect((await f.post(path, input, f.headers)).ok).toBe(true);
  expect(
    (await f.post(path, { ...input, approval: "plan" }, f.headers)).ok,
  ).toBe(true);
});
it("keeps owner identities out of refreshes and confines them to sign-in settings", async () => {
  const users = [{ id: "user_123", name: "Operator", login: "local-owner" }];
  const setupOwners = vi.fn(() => users);
  const setupAction = vi.fn();
  const f = await webFixture({
    dashboard: {
      setupOwners,
      setupAction,
      setupOverview: () => ({ pending: false }),
    },
  });
  const headers = {
    Origin: f.web.origin,
    ...f.headers,
    "X-Background-Refresh": "1",
  };
  const url = f.web.origin + "/api/overview";
  const response = await fetch(url, { headers });
  expect(response.status).toBe(200);
  expect(await response.text()).not.toContain("local-owner");
  const tag = response.headers.get("ETag");
  if (!tag) throw new Error("Missing ETag");
  expect(
    (await fetch(url, { headers: { ...headers, "If-None-Match": tag } }))
      .status,
  ).toBe(304);
  expect(
    (
      await fetch(url, {
        headers: { ...headers, "If-None-Match": tag, "X-CSRF-Token": "" },
      })
    ).status,
  ).toBe(403);
  expect((await f.post("/api/owners", {}, f.headers)).status).toBe(403);
  expect(setupOwners).not.toHaveBeenCalled();
  expect(
    (await f.post("/api/section", { section: "authentication" }, f.headers)).ok,
  ).toBe(true);
  expect(await (await f.post("/api/owners", {}, f.headers)).json()).toEqual(
    users,
  );
  const operation = { action: "stop", value: "https://relay.example.test" };
  expect((await f.post("/api/action", operation, headers)).status).toBe(403);
  expect(
    (
      await f.post("/api/action", operation, {
        ...f.headers,
        "X-CSRF-Token": "",
      })
    ).status,
  ).toBe(403);
  expect(setupAction).not.toHaveBeenCalled();
  expect((await f.post("/api/action", operation, f.headers)).ok).toBe(true);
  expect(setupAction).toHaveBeenCalledWith(operation.action, operation.value);
});

it("invalidates the old review when switching groups and rejects mixed patches", async () => {
  const f = await webFixture();
  const preview = await f.post("/api/preview", { review: model() }, f.headers);
  const { confirmation } = (await preview.json()) as { confirmation: string };
  expect(confirmation).toBeTruthy();
  expect(
    (await f.post("/api/section", { section: "idle" }, f.headers)).ok,
  ).toBe(true);
  expect((await f.post("/api/apply", { confirmation }, f.headers)).ok).toBe(
    false,
  );
  expect(
    (
      await f.post(
        "/api/preview",
        { patch: { "runtime.maxQueueLength": 42 } },
        f.headers,
      )
    ).ok,
  ).toBe(false);
  expect(f.apply).not.toHaveBeenCalled();
});

it.each([
  [
    "Requested HTTPS listener is already occupied",
    "PORT_BUSY",
    "ingress.lanHttps.provider.port",
  ],
  [
    "Selected ingress interface address is not assigned on this host",
    "ADDRESS_UNAVAILABLE",
    "ingress.listenAddress",
  ],
])("projects only the affected field for %s", async (message, code, field) => {
  const f = await webFixture();
  f.preview.mockImplementation(() => {
    throw new Error("private context", { cause: new Error(message) });
  });
  const result = await f.post("/api/preview", { review: model() }, f.headers);
  expect(result.status).toBe(400);
  expect(await result.json()).toEqual({ code, field });
});

it("distinguishes reuse of the one-time link from other invalid starts", async () => {
  const f = await webFixture();
  const response = await f.post("/api/session", {
    bootstrap: new URL(f.web.bootstrapUrl).hash.slice(1),
  });
  expect(await response.json()).toEqual({ code: "URL_USED" });
  expect((await f.post("/api/status", {}, f.headers)).ok).toBe(true);
});

it("reads the selected issuer's HTTPS terms without enrollment or credentials", async () => {
  const serverOrigin = "https://authority.example.test",
    lanDomain = "lan.example.test";
  const provider = {
    format: 1,
    provider: "akebi-local-acme",
    serverOrigin,
    lanDomain,
    address: "192.168.1.50",
    port: 443,
    keylessFallback: false,
  };
  const directoryUrl = "https://ca.example.test/directory";
  const read = (termsOfService: string) =>
    setupTerms(provider, "ca", (url, options) => {
      expect(options).toEqual({ method: "GET" });
      if (url.href === serverOrigin + "/.well-known/latex-renderer-lan-https")
        return Promise.resolve({
          status: 200,
          body: {
            format: 1,
            serverOrigin,
            lanDomain,
            registration: "open",
            proofAlgorithm: "Ed25519",
            issuers: [
              {
                id: "ca",
                directoryUrl,
                newAccountUrl: "https://ca.example.test/new-account",
              },
            ],
          },
        });
      expect(url.href).toBe(directoryUrl);
      return Promise.resolve({
        status: 200,
        body: { meta: { termsOfService } },
      });
    });
  await expect(read("https://legal.example.test/terms")).resolves.toBe(
    "https://legal.example.test/terms",
  );
  await expect(read("http://legal.example.test/terms")).rejects.toThrow();
  await expect(
    read("https://user:password@legal.example.test/terms"),
  ).rejects.toThrow();
});

it("binds hostname state to authorized overview reads and refuses hostname recovery in Web", async () => {
  const setupHostname = vi.fn(() =>
    Promise.resolve({
      status: "unproven",
      record: false,
    }),
  );
  const recover = vi.fn();
  const f = await webFixture(
    {
      dashboard: {
        setupOverview: () => Promise.resolve({ recovery: false }),
        setupHostname,
        requireWebRecovery: () =>
          Promise.reject(new Error("private journal canary")),
      },
    },
    { ...fixture().host, recover },
  );
  const url = f.web.origin + "/api/overview";
  const headers = {
    Origin: f.web.origin,
    ...f.headers,
    "X-Background-Refresh": "1",
  };
  expect(
    (await fetch(url, { headers: { ...headers, "X-CSRF-Token": "" } })).status,
  ).toBe(403);
  expect(setupHostname).not.toHaveBeenCalled();
  const first = await fetch(url, { headers });
  expect(await first.json()).toMatchObject({
    hostname: { status: "unproven", record: false },
  });
  const tag = first.headers.get("ETag");
  if (!tag) throw new Error("Missing ETag");
  setupHostname.mockResolvedValue({ status: "unproven", record: true });
  const next = await fetch(url, {
    headers: { ...headers, "If-None-Match": tag },
  });
  expect(next.status).toBe(200);
  expect(await next.json()).toMatchObject({
    hostname: { status: "unproven", record: true },
  });
  const refused = await f.post(
    "/api/recover",
    { confirmation: "RECOVER" },
    f.headers,
  );
  expect(refused.ok).toBe(false);
  expect(await refused.text()).not.toContain("canary");
  expect(recover).not.toHaveBeenCalled();
});

it("binds Web recovery on both the prepared host and the replacement network session", async () => {
  const recover = vi.fn();
  const prepared = vi.fn(() => Promise.resolve({ committed: false }));
  const network = vi.fn(() => Promise.resolve({ committed: false }));
  const base = { ...fixture().host, recover };
  const f = await webFixture(
    {
      openHost: () => ({
        ...base,
        scope: "ingress-prepared-host",
        recoverWeb: network,
      }),
    },
    { ...base, recoverWeb: prepared },
  );
  const request = () =>
    f.post("/api/recover", { confirmation: "RECOVER" }, f.headers);
  expect(
    (
      await f.post(
        "/api/recover",
        { confirmation: "RECOVER", source: "terminal" },
        f.headers,
      )
    ).ok,
  ).toBe(false);
  expect((await request()).ok).toBe(true);
  expect(
    (await f.post("/api/section", { section: "network" }, f.headers)).ok,
  ).toBe(true);
  expect((await request()).ok).toBe(true);
  expect(prepared).toHaveBeenCalledExactlyOnceWith();
  expect(network).toHaveBeenCalledExactlyOnceWith();
  expect(recover).not.toHaveBeenCalled();
});

it("does not substitute terminal recovery when an installed Web adapter lacks the restricted method", async () => {
  const recover = vi.fn();
  const f = await webFixture(
    { dashboard: { requireWebRecovery: () => Promise.resolve() } },
    { ...fixture().host, recover },
  );
  const result = await f.post(
    "/api/recover",
    { confirmation: "RECOVER" },
    f.headers,
  );
  expect(result.ok).toBe(false);
  expect(recover).not.toHaveBeenCalled();
});
