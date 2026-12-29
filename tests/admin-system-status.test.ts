import { japaneseAdminMessage } from "./helpers/admin-message.js";
import { describe, expect, it, vi } from "vitest";
import { RendererDatabase } from "@latex-renderer/database";
import { rendererOutputProfile } from "../deploy/scripts/renderer-output-settings.mjs";
import { AdminSystemService } from "../apps/admin-api/src/services/system.js";
import { createControls } from "../apps/admin-web/src/browser/admin/controls.js";
import { createDashboard } from "../apps/admin-web/src/browser/admin/dashboard.js";
import { healthStatus } from "../apps/admin-web/src/browser/admin/health-status.js";
import { createSystem } from "../apps/admin-web/src/browser/admin/system.js";
import {
  adminCatalog,
  createAdminMessage,
} from "../apps/admin-web/src/admin-messages.js";

vi.mock(
  "../apps/admin-web/src/browser/admin/management-refresh.js",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../apps/admin-web/src/browser/admin/management-refresh.js")
    >()),
    managementRefresh: () => ({ watch: vi.fn() }),
  }),
);

it("includes the tmpfs caution in the Admin output status", async () => {
  const database = new RendererDatabase(":memory:");
  vi.stubEnv("RENDERER_OUTPUT_MODE", "tmpfs");
  try {
    database.migrate();
    const service = new AdminSystemService({
      database,
      writeEnabled: true,
    } as never);
    const { output } = (await service.status()).rendering;
    expect(output).toMatchObject({
      backend: "tmpfs",
      effectiveMode: "tmpfs",
      enforced: false,
      lastVerification: { result: "pending" },
    });
    expect(output.warning).toContain("Tmpfs is not recommended");
  } finally {
    vi.unstubAllEnvs();
    database.close();
  }
});

it("only shows full protection for a fresh verification from a running Worker", async () => {
  const database = new RendererDatabase(":memory:");
  vi.stubEnv("RENDERER_OUTPUT_MODE", "tmpfs");
  try {
    database.migrate();
    const service = new AdminSystemService({
      database,
      writeEnabled: true,
    } as never);
    for (const [age, stopping, protection] of [
      [0, false, "full"],
      [0, true, "monitoring-only"],
      [31_000, false, "monitoring-only"],
    ] as const) {
      const at = new Date(Date.now() - age).toISOString();
      database.settings.upsert(
        "worker_heartbeat",
        {
          workerId: "test",
          at,
          stopping,
          output: {
            backend: "tmpfs",
            profile: rendererOutputProfile(process.env),
            byteLimitEffective: true,
            fileCountLimitEffective: true,
            lastVerification: { source: "worker", result: "verified", at },
          },
        },
        "test",
        at,
      );
      expect((await service.status()).rendering.output.protection).toBe(
        protection,
      );
    }
  } finally {
    vi.unstubAllEnvs();
    database.close();
  }
});

it("passes the separate states through and shows a fault apart from a normal standby", async () => {
  const database = new RendererDatabase(":memory:");
  vi.stubGlobal("document", { documentElement: { lang: "en" } });
  try {
    database.migrate();
    const health = {
      checkedAt: "2026-11-27T00:00:00.000Z",
      api: { state: "idle" },
      authentication: { state: "failed" },
      worker: { state: "running" },
      docker: { state: "unverified" },
      jobIntake: { state: "blocked", reasons: ["storage_low"] },
      renderStart: { state: "waiting", reasons: ["memory_low"] },
      metrics: { enabled: false, access: "host-administrator" },
    };
    const service = (healthComponents?: () => Promise<typeof health | null>) =>
      new AdminSystemService({
        database,
        writeEnabled: true,
        healthComponents,
      } as never);
    expect(
      (await service(() => Promise.resolve(health)).status()).health,
    ).toEqual(health);
    expect((await service().status()).health).toBeNull();

    const view = {
      adminMessage: createAdminMessage(adminCatalog("en")),
      esc: (value: unknown) => String(value).replaceAll("<", "&lt;"),
    } as never;
    const html = healthStatus(view, health);
    for (const [name, value] of [
      ["Renderer API", "Standby (starts on request)"],
      ["Admin API", "Failed"],
      ["Docker", "Not checked"],
      ["New Jobs", "Not accepted"],
      ["Metrics output", "Disabled"],
    ])
      expect(html.split(/<[^>]*>/).join("")).toContain(`${name}${value}`);
    // An idle Worker stops Docker too. Only a real failure is a warning.
    const docker = (worker: string, state: string) =>
      /Docker<\/td>(.*?)<\/tr>/s.exec(
        healthStatus(view, {
          ...health,
          worker: { state: worker },
          docker: { state },
        }),
      )?.[1] ?? "";
    expect(docker("idle", "unverified")).toContain("Standby");
    expect(docker("idle", "unverified")).toContain('data-icon="info"');
    expect(docker("running", "unverified")).toContain('data-icon="warning"');
    expect(docker("idle", "failed")).toContain("Failed");
    expect(html).toContain(
      '<p class="muted small">Free storage is below the configured minimum.</p>',
    );
    expect(html).not.toContain("Gateway");
    const enabled = healthStatus(view, {
      ...health,
      gateway: { state: "running" },
      metrics: { ...health.metrics, enabled: true },
      // A newer responder can send a state that this page does not know.
      worker: { state: "<new>", reason: "<new>" },
    });
    expect(enabled).toContain(">Gateway</td>");
    expect(enabled).toContain("only for administrators of this host");
    expect(enabled).not.toContain("new>");
    expect(healthStatus(view, null)).toContain("could not be read");
  } finally {
    vi.unstubAllGlobals();
    database.close();
  }
});

it("reports unavailable output from a fresh database heartbeat", async () => {
  const database = new RendererDatabase(":memory:");
  try {
    database.migrate();
    const at = new Date().toISOString();
    database.settings.upsert(
      "worker_heartbeat",
      {
        workerId: "test",
        at,
        output: { backend: "unavailable" },
      },
      "test",
      at,
    );
    const service = new AdminSystemService({
      database,
      writeEnabled: true,
    } as never);
    expect(await service.renderingHealth()).toMatchObject({
      operational: false,
      state: "unavailable",
      reason: "output_unavailable",
      fresh: true,
    });
  } finally {
    database.close();
  }
});

it("reports a future database heartbeat as unavailable without a host status reader", async () => {
  const database = new RendererDatabase(":memory:");
  try {
    database.migrate();
    const at = new Date(Date.now() + 60_000).toISOString();
    database.settings.upsert(
      "worker_heartbeat",
      { workerId: "test", at },
      "test",
      at,
    );
    const service = new AdminSystemService({
      database,
      writeEnabled: true,
    } as never);
    expect((await service.status()).rendering).toMatchObject({
      operational: false,
      state: "unavailable",
      fresh: false,
      lastHeartbeatAt: at,
    });
  } finally {
    database.close();
  }
});

it.each([
  { offset: 1_000, fresh: true, state: "running" },
  { offset: 1_001, fresh: false, state: "unavailable" },
  { offset: 60_000, fresh: false, state: "unavailable" },
])(
  "reports a database heartbeat $offset ms ahead as $state without a host status reader",
  async ({ offset, fresh, state }) => {
    const database = new RendererDatabase(":memory:");
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
    try {
      database.migrate();
      const at = new Date(Date.now() + offset).toISOString();
      database.settings.upsert(
        "worker_heartbeat",
        { workerId: "test", at },
        "test",
        at,
      );
      const service = new AdminSystemService({
        database,
        writeEnabled: true,
      } as never);
      expect((await service.status()).rendering).toMatchObject({
        operational: fresh,
        state,
        fresh,
        lastHeartbeatAt: at,
      });
    } finally {
      clock.mockRestore();
      database.close();
    }
  },
);

describe("admin system status and dashboard contract", () => {
  it.each([
    [undefined, undefined, true, "要確認", "緊急停止", "稼働中", undefined],
    ["normal", undefined, true, "正常", "通常運転", "稼働中", undefined],
    ["normal", "running", true, "正常", "通常運転", "稼働中", undefined],
    [
      "read-only",
      "running",
      true,
      "要確認",
      "読み取り専用",
      "稼働中",
      undefined,
    ],
    ["lockdown", "running", true, "要確認", "緊急停止", "稼働中", undefined],
    ["normal", "paused", true, "要確認", "通常運転", "停止中", undefined],
    [
      "normal",
      "draining",
      true,
      "要確認",
      "通常運転",
      "処理の終了待ち",
      undefined,
    ],
    ["normal", "running", false, "要確認", "通常運転", "稼働中", undefined],
    [
      "normal",
      "running",
      true,
      "正常",
      "通常運転",
      "待機中（アクセス時に起動）",
      "idle",
    ],
    [
      "normal",
      "running",
      true,
      "要確認",
      "通常運転",
      "利用不可",
      "unavailable",
    ],
  ] as const)(
    "renders maintenance=%s worker=%s writes=%s correctly",
    async (
      maintenance,
      worker,
      writeEnabled,
      expected,
      maintenanceLabel,
      workerLabel,
      workerState,
    ) => {
      const database = new RendererDatabase(":memory:");
      database.migrate();
      try {
        database.raw
          .prepare(
            "DELETE FROM system_settings WHERE key IN ('maintenance_mode','worker_mode')",
          )
          .run();
        if (maintenance !== undefined)
          database.settings.upsert(
            "maintenance_mode",
            maintenance,
            "test",
            new Date().toISOString(),
          );
        if (worker !== undefined)
          database.settings.upsert(
            "worker_mode",
            worker,
            "test",
            new Date().toISOString(),
          );
        database.settings.upsert(
          "worker_heartbeat",
          { workerId: "test", at: new Date().toISOString() },
          "test",
          new Date().toISOString(),
        );
        const service = new AdminSystemService({
          database,
          writeEnabled,
          workerStatus:
            workerState === undefined
              ? undefined
              : () => ({
                  state: workerState,
                  operational: workerState === "idle",
                }),
        } as never);
        const status = JSON.parse(
          JSON.stringify(await service.status()),
        ) as Awaited<ReturnType<AdminSystemService["status"]>>;
        expect(status.maintenance).toBe(maintenance ?? "lockdown");
        expect(status.worker).toBe(worker ?? "running");
        expect(status.worker).toBe(status.rendering.mode);
        expect(JSON.stringify(status)).not.toMatch(/value_json|updated_by/);
        // Exercise the actual shipped dashboard function with the serialized API payload.
        const out = { innerHTML: "" };
        await createDashboard({
          adminMessage: japaneseAdminMessage,
          locale: "ja",
          out,
          request: (path: string) =>
            Promise.resolve(
              path === "/system/status" ? status : { items: [], total: 0 },
            ),
          esc: (value: unknown) => String(value),
          section: () => "",
          table: () => "",
          bindAction: () => {},
          details: () => {},
          fmt: (value) => value,
          jobLabel: (value) => value,
        }).dashboard();
        if (expected === "正常")
          expect(out.innerHTML).toContain(">正常に稼働中</span>");
        else {
          expect(out.innerHTML).toContain(`>${expected}</strong>`);
          expect(out.innerHTML.includes(`<dd>${maintenanceLabel}</dd>`)).toBe(
            maintenance !== "normal",
          );
          expect(out.innerHTML.includes(`<dd>${workerLabel}</dd>`)).toBe(
            status.worker !== "running" || workerState === "unavailable",
          );
          if (!writeEnabled)
            expect(out.innerHTML).toContain(
              `<dt>${japaneseAdminMessage("writes")}</dt><dd>${japaneseAdminMessage("disabled")}</dd>`,
            );
        }
        expect(out.innerHTML).not.toContain("[object Object]");
        // Reading status must not populate missing settings or change configured modes.
        expect(database.settings.value("worker_mode", null)).toBe(
          worker ?? null,
        );
        expect(database.settings.value("maintenance_mode", null)).toBe(
          maintenance ?? null,
        );
      } finally {
        database.close();
      }
    },
  );
});

it.each([
  ["activation_wait", "起動待ち"],
  ["service_failed", "サービス障害"],
  [undefined, "利用不可"],
  ["unknown", "利用不可"],
] as const)(
  "shows Worker reason %s on both admin views",
  async (reason, label) => {
    const pending = reason === "unknown";
    const status = {
      httpsManagement: pending
        ? {
            policy: "unavailable",
            eligibility: "unavailable",
            recovery: "reload-pending",
          }
        : { policy: "managed", eligibility: "host-unproven", recovery: "none" },
      maintenance: "normal",
      worker: "running",
      writeEnabled: true,
      rendering: { operational: false, state: "unavailable", reason },
      reverseProxyWarning:
        reason === "activation_wait"
          ? { code: "REVERSE_PROXY_OUTDATED" }
          : reason === "unknown"
            ? { code: "REVERSE_PROXY_UNKNOWN" }
            : null,
    };
    const systemJson = { textContent: "" };
    const out = {
      innerHTML: "",
      querySelector: (selector: string) =>
        selector === "#system-json" ? systemJson : null,
    } as unknown as HTMLElement;
    const input = {
      adminMessage: japaneseAdminMessage,
      me: { role: "admin" as const },
      out,
      err: out,
      ok: out,
      request: (path: string) =>
        Promise.resolve(
          path === "/system/status"
            ? status
            : { items: [], total: 0, verificationKids: [] },
        ),
    };
    const view = {
      ...input,
      ...createControls({ ...input, refreshPage: () => Promise.resolve() }),
      locale: "ja",
      bindAction: () => {},
      jobLabel: String,
    };
    await createDashboard(view).dashboard();
    expect(out.innerHTML).toContain(`<dd>${label}</dd>`);
    expect(out.innerHTML).toContain(">要確認</strong>");
    expect(
      out.innerHTML.includes("リバースプロキシの設定が古くなっています"),
    ).toBe(reason === "activation_wait");
    expect(
      out.innerHTML.includes(
        "リバースプロキシのルーティングを確認できませんでした",
      ),
    ).toBe(reason === "unknown");

    out.innerHTML = "";
    await createSystem(view).system();
    expect(out.innerHTML).toContain(`>${label}</span>`);
    expect(out.innerHTML).toContain(
      japaneseAdminMessage(pending ? "httpsReloadPending" : "httpsManaged"),
    );
    expect(out.innerHTML.includes(japaneseAdminMessage("httpsHost"))).toBe(
      !pending,
    );
    expect(out.innerHTML).toContain(japaneseAdminMessage("httpsConflict"));
    expect(out.innerHTML).not.toContain(
      japaneseAdminMessage("httpsUnavailable"),
    );
    expect(out.innerHTML.includes("server setup --web --ingress")).toBe(
      reason === "activation_wait",
    );
    expect(
      out.innerHTML.includes(
        "リバースプロキシのルーティングを確認できませんでした",
      ),
    ).toBe(reason === "unknown");
  },
);
