import { systemStatusOutput } from "../apps/admin-cli/src/system-status.js";
import { locale } from "../apps/admin-cli/src/terminal.js";
import { textView } from "../packages/server-setup-core/src/text-view.mjs";
import {
  admissionStatus,
  createResourceMonitor,
} from "../deploy/scripts/host-resources.mjs";
import { hostResources } from "./helpers/host-resources.js";
import { runningHealth } from "./helpers/admin-health.js";
import { formatDate } from "../apps/admin-web/src/browser/format.js";
import { japaneseAdminMessage } from "./helpers/admin-message.js";
import { describe, expect, it, vi } from "vitest";
import { RendererDatabase } from "@latex-renderer/database";
import { rendererOutputProfile } from "../deploy/scripts/renderer-output-settings.mjs";
import { AdminSystemService } from "../apps/admin-api/src/services/system.js";
import { createControls } from "../apps/admin-web/src/browser/admin/controls.js";
import { createDashboard } from "../apps/admin-web/src/browser/admin/dashboard.js";
import {
  healthIssues,
  healthStatus,
  serviceStatus,
} from "../apps/admin-web/src/browser/admin/health-status.js";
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

it("distinguishes healthy services from a missing health report", () => {
  expect(healthIssues(japaneseAdminMessage, runningHealth())).toEqual([]);
  for (const missing of [undefined, null]) {
    expect(healthIssues(japaneseAdminMessage, missing)).toEqual([
      japaneseAdminMessage("healthUnreadable"),
    ]);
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
    expect(html).toContain('<th scope="col" role="columnheader">Reason</th>');
    const intake = /New Jobs<\/td>(.*?)<\/tr>/s.exec(html)?.[1] ?? "";
    expect(intake).toContain(
      '<td class="sub named" role="cell" data-label="Reason">Free storage is below the configured minimum.</td>',
    );
    const start = /Starting renders<\/td>(.*?)<\/tr>/s.exec(html)?.[1] ?? "";
    expect(start).toContain(
      '<td class="sub named" role="cell" data-label="Reason">Waiting for server resources because free memory is low.</td>',
    );
    expect(html).not.toContain("Gateway");
    const grouped = healthStatus(view, {
      ...health,
      docker: { state: "ready" },
    });
    expect(grouped).toContain("Running\u00a01");
    expect(grouped).toContain("Standby\u00a01");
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
    const webOnly = healthStatus(view, null, {
      http: [
        serviceStatus(
          createAdminMessage(adminCatalog("en")),
          "latex-renderer-web.service",
          "unavailable",
        ),
      ],
    });
    expect(webOnly).toContain("could not be read");
    expect(webOnly).toContain("<details data-service-list open>");
    expect(webOnly).toContain(">Web</td>");
    expect(webOnly).not.toContain("Metrics output");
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

describe("resource warnings in system status", () => {
  const setup = "start_memory_below_render_limit";
  const measured = Date.parse("2026-01-02T00:00:00Z");
  const assessment = createResourceMonitor({
    now: () => measured,
    read: () => hostResources(2 ** 31),
    limits: () => ({ memory: 10, io: 50 }),
  }).assess({ memoryBytes: 2 ** 30 });
  function sample() {
    const admission = admissionStatus(
      {
        ...assessment,
        blockedSince: null,
        containerMemoryBytes: 2 ** 30,
        findings: [{ code: setup, severity: "warning" }],
      },
      measured + 180000,
    );
    if (!admission) throw Error("Expected measurement");
    return {
      maintenance: "normal",
      worker: "running",
      writeEnabled: true,
      jobs: [{ status: "queued", count: 0 }],
      rendering: {
        state: "idle",
        operational: true,
        queues: { render: { depth: 0 } },
        admission,
      },
      health: {
        api: { state: "running" },
        authentication: { state: "running" },
        worker: { state: "idle" },
        docker: { state: "unverified" },
        metrics: { enabled: false },
        jobIntake: { state: "accepting" },
        renderStart: { state: "idle", reasons: [] as string[] },
      },
    };
  }
  async function pages(status: ReturnType<typeof sample>) {
    vi.stubGlobal("document", { documentElement: { lang: "ja" } });
    try {
      const json = { textContent: "" };
      const out = {
        innerHTML: "",
        querySelector: (selector: string) =>
          selector === "#system-json" ? json : null,
      } as unknown as HTMLElement;
      const input = {
        adminMessage: japaneseAdminMessage,
        me: { role: "admin" as const },
        out,
        err: out,
        ok: out,
        request: (path: string) =>
          Promise.resolve(
            path === "/system/status" ? status : { items: [], total: 0 },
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
      const dashboard = out.innerHTML;
      await createSystem(view).system();
      expect(json.textContent).toContain(setup);
      expect(out.innerHTML).not.toContain(
        japaneseAdminMessage("resourceStartMemoryBelowRenderLimit"),
      );
      const end = out.innerHTML.indexOf("</p>");
      expect(end).toBeGreaterThan(0);
      return {
        dashboard,
        html: out.innerHTML,
        lead: out.innerHTML.slice(0, end),
      };
    } finally {
      vi.unstubAllGlobals();
    }
  }
  it("links to Fonts from both summaries during a restore pause", async () => {
    const status = { ...sample(), fontsourcePaused: true };
    const { lead, dashboard } = await pages(status);
    for (const summary of [lead, dashboard]) {
      expect(summary).toContain(japaneseAdminMessage("needsAttention"));
      expect(summary).toContain(japaneseAdminMessage("fontsourcePaused"));
      expect(summary).toContain('href="/admin/fonts/"');
      expect(summary).not.toContain("fontsource-preview");
      expect(summary).not.toContain(japaneseAdminMessage("dailyHealthy"));
    }
    status.fontsourcePaused = false;
    expect((await pages(status)).dashboard).toContain(
      japaneseAdminMessage("dailyHealthy"),
    );
  });
  it("keeps worker faults and their reason in the single status row", async () => {
    const s = sample();
    const worker = { state: "failed", reason: "health_outdated" };
    const { html, lead } = await pages({
      ...s,
      health: { ...s.health, worker },
    });
    expect(lead).toContain(japaneseAdminMessage("needsAttention"));
    expect(lead).toContain(japaneseAdminMessage("failed"));
    const rows = html
      .split("</tr>")
      .filter((row) => row.includes(`>${japaneseAdminMessage("worker")}</td>`));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain('data-icon="failure"');
    expect(rows[0]).toContain(japaneseAdminMessage("healthOutdated"));
  });
  it("keeps the last timestamp during standby and preserves raw diagnostics", async () => {
    const s = sample();
    const { dashboard, html } = await pages(s);
    expect(html).toContain("data-healthy");
    expect(html).toContain(formatDate(assessment.checkedAt, "ja"));
    expect(html).toContain(japaneseAdminMessage("resourceRemeasure"));
    expect(html).toContain("次の変換が始まるときに資源を測定します。");
    expect(html).not.toContain(japaneseAdminMessage("healthUnverified"));
    expect(html).not.toContain("PSI");
    expect(html).toContain(japaneseAdminMessage("resourceWasMet"));
    expect(html).not.toContain(japaneseAdminMessage("resourceMet"));
    expect(html).not.toContain(japaneseAdminMessage("resourceReady"));
    expect(html).not.toContain(japaneseAdminMessage("currentValue"));
    expect(html).toContain(
      `data-label="${japaneseAdminMessage("resourceLastReading")}"`,
    );
    expect(
      html.indexOf(japaneseAdminMessage("resourceMeasuredAt")),
    ).toBeLessThan(html.indexOf(japaneseAdminMessage("resourceLastResult")));

    expect(html).not.toContain(japaneseAdminMessage("resourceNotCurrent"));
    expect(dashboard).toContain("正常に稼働中");
    const text = textView(systemStatusOutput(s, true));
    expect(text).toContain(adminCatalog(locale).resourceRemeasure);
    expect(text).not.toContain(setup);
    expect(JSON.stringify(systemStatusOutput(s, false) ?? s)).toContain(setup);
    s.rendering.admission.fresh = true;
    const fresh = await pages(s);
    expect(fresh.html).toContain("data-healthy");
    expect(fresh.html).toContain(japaneseAdminMessage("currentValue"));
    expect(fresh.html).toContain(japaneseAdminMessage("resourceMet"));
    expect(fresh.html).not.toContain(
      japaneseAdminMessage("resourceLastReading"),
    );
    expect(fresh.html).not.toContain(japaneseAdminMessage("resourceRemeasure"));
  });
  it.each(["running", "queued", "depth", "unknown", "waiting", "busy"])(
    "keeps stale measurements visible for %s",
    async (kind) => {
      const s = sample();
      if (kind === "running") s.rendering.state = "running";
      else if (kind === "queued") s.jobs = [{ status: "queued", count: 1 }];
      else if (kind === "depth") s.rendering.queues.render.depth = 1;
      else s.health.renderStart.state = kind;
      const { dashboard, html, lead } = await pages(s);
      const reason =
        kind === "queued" || kind === "depth"
          ? "resourceQueuedStale"
          : "resourceStale";
      for (const part of [dashboard, lead])
        expect(part).toContain(japaneseAdminMessage(reason));
      expect(lead).toContain("ワーカーのログを確認してください");
      expect(html).not.toContain(japaneseAdminMessage("healthIdle"));
      if (s.health.renderStart.state === "idle") {
        const row = html
          .split("</tr>")
          .find((part) =>
            part.includes(`>${japaneseAdminMessage("healthRenderStart")}</td>`),
          );
        expect(row).toContain(
          japaneseAdminMessage(
            kind === "running" ? "resourceRemeasure" : "healthWaiting",
          ),
        );
      }
      if (kind === "queued" || kind === "depth") {
        expect(html).not.toContain(japaneseAdminMessage("healthUnverified"));
        expect(lead).toContain(
          "変換が待っていますが、始まっていません。ワーカーのログを確認してください。",
        );
      }
      expect(html).toContain(japaneseAdminMessage("resourceRemeasure"));
      expect(lead).not.toContain(japaneseAdminMessage("resourceRemeasure"));
      expect(textView(systemStatusOutput(s, true))).toContain(
        adminCatalog(locale)[reason],
      );
    },
  );
  it("shows a waiting render once when health also reports an outdated measurement", async () => {
    const s = sample();
    s.health.renderStart = {
      state: "unknown",
      reasons: ["measurement_outdated"],
    };
    const { lead, dashboard, html } = await pages(s);
    expect(html).toContain(japaneseAdminMessage("healthWaiting"));
    expect(
      html.split(japaneseAdminMessage("resourceQueuedStale")),
    ).toHaveLength(2);
    for (const text of [lead, dashboard]) {
      expect(
        text.split(japaneseAdminMessage("resourceQueuedStale")),
      ).toHaveLength(2);
      expect(text).not.toContain(japaneseAdminMessage("resourceStale"));
    }
  });
  it("keeps missing readings informational without claiming a successful check", async () => {
    const s = sample();
    s.health.renderStart.state = "ready";
    const a = s.rendering.admission;
    a.fresh = true;
    a.ioPsi = {
      ...a.ioPsi,
      status: "failed",
      percent: null,
      result: "unverified",
    };
    const { html, dashboard, lead } = await pages(s);
    for (const text of [lead, dashboard]) {
      expect(text).toContain(japaneseAdminMessage("resourcePartial"));
      expect(text).not.toContain(japaneseAdminMessage("needsAttention"));
    }
    expect(html).not.toContain("data-healthy");
    expect(html).not.toContain(japaneseAdminMessage("resourceReady"));
    expect(html).toContain(japaneseAdminMessage("resourceNoReading"));
  });
  it("keeps the measured capacity when the response omits the numeric requirement", async () => {
    const s = sample();
    const a = s.rendering.admission;
    a.fresh = true;
    a.memory = { ...a.memory };
    Object.assign(a.memory, { requiredBytes: null });
    const { html, lead, dashboard } = await pages(s);
    for (const part of [lead, dashboard])
      expect(part).toContain(japaneseAdminMessage("resourcePartial"));
    const row = html
      .split("</tr>")
      .find((part) =>
        part.includes(japaneseAdminMessage("resourceAvailableMemory")),
      );
    expect(row).toContain("2 GiB");
    expect(row).toContain(japaneseAdminMessage("resourcePartial"));
    expect(row).not.toContain(japaneseAdminMessage("resourceMet"));
    expect(html).not.toContain(japaneseAdminMessage("resourceReady"));
  });
  it("keeps resource waits and blocking findings alongside setup advice", async () => {
    const s = sample();
    const a = s.rendering.admission;
    a.fresh = true;
    a.reasons = ["memory_low"];
    s.health.renderStart = {
      state: "blocked",
      reasons: ["memory_low", "configuration"],
    };
    a.findings.push({
      code: "start_memory_exceeds_host",
      severity: "blocking",
    });
    const { dashboard, lead } = await pages(s);
    for (const part of [dashboard, lead]) {
      expect(part).toContain(japaneseAdminMessage("resourceWaitMemoryLow"));
      expect(part).toContain(
        japaneseAdminMessage("resourceStartMemoryExceedsHost"),
      );
    }
    const text = textView(systemStatusOutput(s, true));
    expect(text).toContain("start_memory_exceeds_host");
    expect(text).not.toContain(setup);
  });
  it("does not hide unrelated service faults in standby", async () => {
    const s = sample();
    s.health.docker.state = "failed";
    const { lead } = await pages(s);
    expect(lead).toContain(
      japaneseAdminMessage("systemIssueState", {
        name: "Docker",
        state: japaneseAdminMessage("failed"),
      }),
    );
  });
});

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
    ["normal", "paused", true, "要確認", "通常運転", "一時停止中", undefined],
    [
      "normal",
      "draining",
      true,
      "要確認",
      "通常運転",
      "ジョブの取得を停止中",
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
