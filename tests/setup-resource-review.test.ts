import { afterEach, describe, expect, it, vi } from "vitest";
import { setupResourceFindings } from "../deploy/scripts/setup-resource-review.mjs";
import { displayLocales } from "@latex-renderer/shared/locale";
import { setupTexts } from "../deploy/scripts/setup-messages.mjs";
import {
  createAdminMessage,
  adminCatalog,
} from "../apps/admin-web/src/admin-messages.js";
import {
  resourceIssues,
  resourceStatus,
} from "../apps/admin-web/src/browser/admin/resource-status.js";
import type { AdminMessage } from "../apps/admin-web/src/admin-messages.js";
import {
  admissionStatus,
  createResourceMonitor,
  type ResourceFinding,
} from "../deploy/scripts/host-resources.mjs";
import {
  importServerSetupReview,
  patchServerSetupReview,
} from "../packages/server-setup-core/src/index.mjs";
import { resourceFindingText } from "../packages/server-setup-core/src/resource-finding-view.mjs";
import { hostResources } from "./helpers/host-resources.js";

const GIB = 1024 ** 3;
const environment = [
  "DEPLOYMENT_MODE=standalone",
  "AUTH_MODE=password",
  "PUBLIC_ORIGIN=https://localhost:8443",
  "RENDERER_PUBLIC_URL=https://localhost:8443",
  "INGRESS_ACCESS_SCOPE=local",
  "INGRESS_TLS_PROVIDER=custom",
  "INGRESS_LISTEN_ADDRESS=127.0.0.1",
  "DATABASE_PATH=/var/lib/latex-renderer/renderer.sqlite3",
  "STORAGE_ROOT=/missing-storage/renderer/storage",
  `RENDERER_IMAGE=sha256:${"a".repeat(64)}`,
  "",
].join("\n");
const codes: ResourceFinding["code"][] = [
  "start_memory_exceeds_host",
  "start_memory_exceeds_cgroup",
  "render_memory_exceeds_host",
  "start_memory_below_render_limit",
  "swap_missing",
  "free_storage_exceeds_capacity",
  "memory_psi_relaxed",
  "io_psi_relaxed",
];

afterEach(() => vi.unstubAllGlobals());

describe("settings review against this host", () => {
  const host = (totalBytes: number, storageBytes: number) => {
    const reading = hostResources(totalBytes);
    reading.memory.totalBytes = totalBytes;
    return vi.fn(() => ({
      ...reading,
      storage: [
        {
          roles: ["data" as const],
          status: "ok" as const,
          totalBytes: storageBytes,
          availableBytes: 0,
          availableInodes: null,
          writable: null,
        },
      ],
    }));
  };

  it("reviews effective values and looks up the nearest existing directory", () => {
    const review = importServerSetupReview(environment);
    const large = host(16 * GIB, 100 * GIB);
    expect(setupResourceFindings(review, {}, large)).toEqual([]);
    expect(large).toHaveBeenCalledWith({
      storage: [{ role: "data", path: "/" }],
    });
    expect(
      setupResourceFindings(review, {}, host(GIB, GIB)).map(
        ({ code, severity }) => [code, severity],
      ),
    ).toEqual([
      ["start_memory_exceeds_host", "blocking"],
      ["free_storage_exceeds_capacity", "blocking"],
    ]);
    const off = patchServerSetupReview(
      review,
      { "operator.ioPsiLimitPercent": "off" },
      "existing",
    );
    expect(
      setupResourceFindings(off, {}, large).map(({ code }) => code),
    ).toEqual(["io_psi_relaxed"]);
    // A stored administrator override is the effective value.
    expect(
      setupResourceFindings(off, { RENDERER_IO_PSI_LIMIT_PERCENT: 50 }, large),
    ).toEqual([]);
  });

  it("has text for every finding in every language", () => {
    for (const locale of displayLocales)
      for (const catalog of [setupTexts(locale), adminCatalog(locale)])
        for (const code of codes) {
          const text = resourceFindingText(
            { code, requiredBytes: 2 * GIB, totalBytes: GIB },
            (key) => (catalog as Record<string, string>)[key] ?? "missing",
          );
          expect(text, `${locale} ${code}`).not.toMatch(/undefined|missing/);
        }
  });
});

describe("administrator diagnostics", () => {
  const view = (locale: "en" | "ja") => {
    vi.stubGlobal("document", { documentElement: { lang: locale } });
    const catalog = adminCatalog(locale);
    return {
      esc: (value: unknown) => String(value).replaceAll("<", "&lt;"),
      adminMessage: (
        key: AdminMessage,
        values: Readonly<Record<string, string | number>> = {},
      ) =>
        catalog[key].replace(/\{(\w+)\}/g, (_, name: string) =>
          String(values[name]),
        ),
    } as unknown as Parameters<typeof resourceStatus>[0];
  };

  it.each(codes)("checks the summary and resource table for %s", (code) => {
    const assessment = createResourceMonitor({
      read: () => hostResources(2 * GIB),
      limits: () => ({ memory: 10, io: 50 }),
    }).assess({ memoryBytes: GIB });
    const admission = admissionStatus({
      ...assessment,
      blockedSince: null,
      findings: [
        {
          code,
          severity:
            code === "start_memory_exceeds_host" ||
            code === "free_storage_exceeds_capacity"
              ? "blocking"
              : "warning",
        },
      ],
    });
    if (!admission) throw Error("Expected measurement");
    const visible = code !== "start_memory_below_render_limit";
    for (const locale of displayLocales) {
      const catalog = adminCatalog(locale);
      const adminMessage = createAdminMessage(catalog);
      const issues = resourceIssues(adminMessage, {
        worker: "running",
        maintenance: "normal",
        writeEnabled: true,
        rendering: { admission },
      });
      expect(issues).toHaveLength(visible ? 1 : 0);
      if (code === "memory_psi_relaxed" || code === "io_psi_relaxed")
        expect(issues[0]).toBe(
          adminMessage("resourcePressureRisk", {
            name:
              code === "memory_psi_relaxed"
                ? catalog.resourceMemoryPsi
                : catalog.resourceIoPsi,
          }),
        );
      else if (visible)
        expect(issues[0]).toBe(resourceFindingText({ code }, adminMessage));
    }
    const html = resourceStatus(view("en"), admission);
    expect(html.includes('class="notice warning"')).toBe(visible);
    expect(html).not.toContain("PSI");
  });

  it.each(displayLocales)(
    "labels past readings and results in %s",
    (locale) => {
      vi.stubGlobal("document", { documentElement: { lang: locale } });
      const messages = adminCatalog(locale);
      const assessment = createResourceMonitor({
        read: () => hostResources(0),
        limits: () => ({ memory: 10, io: 50 }),
      }).assess({ memoryBytes: GIB });
      const admission = admissionStatus(
        { ...assessment, findings: [] },
        Date.parse(assessment.checkedAt) + 180000,
      );
      const html = resourceStatus(
        { adminMessage: createAdminMessage(messages), esc: String },
        admission,
      );
      expect(html).not.toMatch(/PSI|≥|&lt;/);
      expect(html).toContain(messages.resourceRemeasure);
      expect(html).not.toContain(messages.resourceNotCurrent);
      expect(html).toContain(messages.resourceMemoryPsi);
      expect(html).toContain(messages.resourceIoPsi);
      expect(html).toContain(
        messages.resourceRequired.replace("{value}", "1 GiB"),
      );
      expect(html).toContain(messages.resourceBelow.replace("{value}", "10%"));
      expect(html).toContain(`>${messages.resourceLastReading}</th>`);
      expect(html).toContain(`data-label="${messages.resourceLastReading}"`);
      expect(html).toContain(`data-label="${messages.resourceCondition}"`);
      expect(html).toContain(`>${messages.resourceLastResult}</th>`);
      expect(html).toContain(`>${messages.resourceWasBlocked}</span>`);
      expect(html).toContain(`>${messages.resourceWasMet}</span>`);
      expect(html).not.toContain(`data-label="${messages.currentValue}"`);
    },
  );

  it("omits unsupported checks but keeps failures and actual container limits", () => {
    const assessment = createResourceMonitor({
      read: () =>
        hostResources(2 * GIB, { memoryPsi: { status: "unsupported" } }),
      limits: () => ({ memory: 10, io: 50 }),
    }).assess({ memoryBytes: GIB });
    const admission = admissionStatus({
      ...assessment,
      blockedSince: null,
      findings: [],
    });
    if (!admission) throw Error("Expected measurement");
    const render = () => resourceStatus(view("ja"), admission);
    const normal = render();
    expect(normal).not.toContain("メモリの混み具合");
    expect(normal).toContain("ディスクの混み具合");
    expect(normal).toContain("1 GiB以上");
    expect(normal).toContain("50%未満");
    expect(normal).toContain(">0%<");
    expect(normal).not.toMatch(/未確認|PSI|非対応/);
    admission.cgroup.status = "unidentified";
    expect(render()).not.toContain("コンテナのメモリ上限");
    admission.cgroup.status = "failed";
    const failed = render();
    expect(failed).toContain("コンテナのメモリ上限");
    expect(failed).toContain('colspan="3"');
    expect(failed).toContain("測定値なし");
    expect(failed).not.toContain(adminCatalog("ja").resourceReady);
    Object.assign(admission.cgroup, {
      status: "ok",
      result: "blocked",
      limitBytes: 2 * GIB,
      availableBytes: 0,
    });
    const limited = render()
      .split("</tr>")
      .find((row) => row.includes("コンテナのメモリ上限"));
    expect(limited).toContain("2 GiB");
    expect(limited).toContain("1 GiB以上");
    expect(limited).toContain(adminCatalog("ja").resourceBlocked);
  });

  it("distinguishes a missing measurement, unknown values and a normal zero", () => {
    expect(resourceStatus(view("en"), null)).toContain("Not measured yet");
    let time = Date.parse("2026-01-02T00:00:00Z");
    const monitor = createResourceMonitor({
      now: () => time,
      read: () =>
        hostResources(null, { memoryPsi: { status: "failed" }, io: 0 }),
      limits: () => ({ memory: 10, io: 50 }),
    });
    const assessment = monitor.assess({ memoryBytes: GIB });
    time += 125_000;
    const admission = admissionStatus(
      {
        ...assessment,
        blockedSince: assessment.checkedAt,
        containerMemoryBytes: GIB,
        findings: [{ code: "swap_missing", severity: "warning" }],
      },
      time,
    );
    const html = resourceStatus(view("en"), admission);
    expect(html).toContain("resource information is unavailable");
    expect(html).toContain(adminCatalog("en").resourceRemeasure);
    // The age is stated once above the table. A met condition keeps its check mark.
    const io = html
      .split("</tr>")
      .find((row) => row.includes(">Disk pressure"));
    expect(io).toContain('data-icon="success"');
    expect(html).toContain(">Unknown<");
    expect(html).toContain("At least 1 GiB");
    expect(html).toContain("Unknown, work waits");
    expect(html).toContain("Not readable since");
    expect(html).toContain("Below 10%");
    expect(html).toContain(">0%<");
    expect(html).toContain("Below 50%");
    expect(html).toContain(">Met<");
    expect(html).not.toContain("not supported by this host");
    expect(html).not.toContain("Container memory limit");
    expect(html).not.toContain("—");
    expect(html).toContain("this host has no swap");
    expect(resourceStatus(view("ja"), admission)).toContain(
      "次の変換開始時に測り直します。",
    );
    const label = "Automatic limit for new Jobs";
    expect(html).not.toContain(label);
    for (const [minutes, active, expected] of [
      [0, false, "Off"],
      [30, false, "Not active"],
      [30, true, "Active, new jobs are not accepted"],
    ] as const) {
      const result = resourceStatus(view("en"), admission, {
        minutes,
        active,
        shortageSince: null,
      });
      expect(result).toContain(`<dt>${label}</dt><dd>${expected}</dd>`);
      expect(result.includes("<dt>Wait limit</dt><dd>30 min</dd>")).toBe(
        minutes === 30,
      );
    }
  });
});
