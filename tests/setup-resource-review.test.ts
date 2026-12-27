import { afterEach, describe, expect, it, vi } from "vitest";
import { setupResourceFindings } from "../deploy/scripts/setup-resource-review.mjs";
import { displayLocales } from "@latex-renderer/shared/locale";
import { setupTexts } from "../deploy/scripts/setup-messages.mjs";
import { adminCatalog } from "../apps/admin-web/src/admin-messages.js";
import { resourceStatus } from "../apps/admin-web/src/browser/admin/resource-status.js";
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

  it("distinguishes a missing measurement, unknown values and a normal zero", () => {
    expect(resourceStatus(view("en"), null)).toContain(
      "has not reported a measurement",
    );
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
    expect(html).toContain("not current");
    // The age is stated once below. A met condition keeps its check mark.
    const io = html.split("</tr>").find((row) => row.includes(">I/O"));
    expect(io).toContain('data-icon="success"');
    expect(html).toContain(">Unknown<");
    expect(html).toContain("required: ≥ 1 GiB");
    expect(html).toContain("unknown, work waits");
    expect(html).toContain("not readable since");
    expect(html).toContain("limit: &lt; 10%");
    expect(html).toContain(">0%<");
    expect(html).toContain("limit: &lt; 50%");
    expect(html).toContain(">met<");
    expect(html).toContain("not supported by this host");
    expect(html).toContain("this host has no swap");
    expect(resourceStatus(view("ja"), admission)).toContain(
      "最新ではありません",
    );
    const label = "Automatic limit for new Jobs";
    expect(html).not.toContain(label);
    for (const [minutes, active, expected] of [
      [0, false, "off"],
      [30, false, "not active"],
      [30, true, "active, new Jobs are not accepted"],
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
