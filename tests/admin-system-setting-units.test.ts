import { afterEach, describe, expect, it, vi } from "vitest";
import { RendererDatabase } from "@latex-renderer/database";
import {
  adminCatalog,
  createAdminMessage,
} from "../apps/admin-web/src/admin-messages.js";
import { AdminSystemService } from "../apps/admin-api/src/services/system.js";
import { createControls } from "../apps/admin-web/src/browser/admin/controls.js";
import { createSystem } from "../apps/admin-web/src/browser/admin/system.js";

import { formatDate } from "../apps/admin-web/src/browser/format.js";
vi.mock(
  "../apps/admin-web/src/browser/admin/management-refresh.js",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../apps/admin-web/src/browser/admin/management-refresh.js")
    >()),
    managementRefresh: () => ({ watch: vi.fn() }),
  }),
);
afterEach(() => vi.unstubAllGlobals());

const mib = 1024 ** 2;

async function renderSettings(database: RendererDatabase, status: object = {}) {
  vi.stubGlobal("document", {
    documentElement: { lang: "en" },
    querySelector(selector: string) {
      switch (selector) {
        case 'meta[name="server-name"]':
        case 'meta[name="standard-name"]':
          return { content: "LaTeX Renderer" };
        case 'link[rel="icon"]':
          return { href: "https://example.test/favicon.svg" };
        default:
          return null;
      }
    },
  });
  const effective = new AdminSystemService({
    database,
    maxQueueLength: 60,
    maxUserStorageBytes: 512 * mib,
  } as never).config().effective;
  const systemJson = { textContent: "" };
  const out = {
    innerHTML: "",
    querySelector: (selector: string) =>
      selector === "#system-json" ? systemJson : null,
  } as unknown as HTMLElement;
  class SettingButton {
    constructor(readonly dataset: { config: string }) {}
    closest(selector: string) {
      return selector === "[data-config]" ? this : null;
    }
  }
  vi.stubGlobal("Element", SettingButton);
  const dialogs: { fields?: string }[] = [];
  const input = {
    adminMessage: createAdminMessage(adminCatalog("en")),
    me: { role: "admin" as const, userId: "user_owner" },
    out,
    err: out,
    ok: out,
    request: (path: string) =>
      Promise.resolve(
        path === "/system/status"
          ? {
              maintenance: "normal",
              worker: "running",
              writeEnabled: true,
              ...status,
            }
          : path === "/system/config"
            ? { effective }
            : { activeKid: "v1", verificationKids: [] },
      ),
  };
  const view = {
    ...input,
    ...createControls({ ...input, refreshPage: () => Promise.resolve() }),
    locale: "en",

    formDialog: (options: { fields?: string }) => {
      dialogs.push(options);
      return { querySelector: () => null } as unknown as HTMLDialogElement;
    },
    jobLabel: String,
  };
  const pages = createSystem(view as never);
  await (Object.keys(status).length ? pages.system() : pages.settings());
  const edit = (key: string) => {
    out.onclick?.({ target: new SettingButton({ config: key }) } as never);
    return dialogs.at(-1)?.fields ?? "";
  };
  return { effective, html: out.innerHTML, edit };
}

it("shows why scheduled management work waits and when the wait ends", async () => {
  const database = new RendererDatabase(":memory:");
  try {
    database.migrate();
    const since = "2026-12-24T02:15:00.000Z",
      until = "2026-12-24T02:45:00.000Z";
    const { html } = await renderSettings(database, {
      managementWork: [
        {
          work: "backup",
          since,
          until,
          checkedAt: since,
          reasons: ["io_pressure", "management_work_active"],
        },
      ],
    });
    expect(html).toContain("Scheduled management work that is waiting");
    expect(html).toContain("Scheduled backup");
    expect(html).toContain(
      "disk I/O pressure is high. Another management task is running.",
    );
    for (const time of [since, until])
      expect(html).toContain(formatDate(time, "en"));
    expect(
      (await renderSettings(database, { managementWork: [] })).html,
    ).not.toContain("management work");
  } finally {
    database.close();
  }
});

describe("admin system setting units", () => {
  it("keeps retention values, defaults and input bounds in their configured units", async () => {
    const database = new RendererDatabase(":memory:");
    try {
      database.migrate();
      const { effective, html, edit } = await renderSettings(database);
      const durations = effective.filter(
        (entry) =>
          entry.key.includes("_retention_") &&
          ["hours", "days", "minutes"].includes(entry.unit),
      );
      expect(durations).toHaveLength(10);
      for (const {
        key,
        unit,
        value,
        fallback,
        minimum,
        maximum,
      } of durations) {
        const fields = edit(key);
        const row = html
          .split("<tr")
          .find((part) => part.includes(`data-config="${key}"`));
        expect(fields).toContain(`(${unit === "minutes" ? "min" : unit})`);
        expect(fields).toContain(
          `min="${minimum}" max="${maximum}" value="${value}"`,
        );
        for (const n of [value, fallback]) {
          const suffix =
            unit === "minutes" ? "min" : n === 1 ? unit.slice(0, -1) : unit;
          expect(row).toContain(`>${n} ${suffix}<`);
          expect(fields).toContain(`<dd>${n} ${suffix}</dd>`);
        }
      }
    } finally {
      database.close();
    }
  });

  it("shows every byte-valued runtime setting in MiB with its defaults", async () => {
    const database = new RendererDatabase(":memory:");
    try {
      database.migrate();
      const { effective, html, edit } = await renderSettings(database);
      expect(html).toContain("<h2>Server name and icon</h2>");
      expect(html).toContain('data-brand="edit"');
      expect(effective).toHaveLength(26);
      expect(html.match(/data-config=/g)).toHaveLength(effective.length);
      for (const entry of effective.filter((e) =>
        e.key.startsWith("preview_max_"),
      )) {
        const fields = edit(entry.key);
        expect(fields).toContain(`max="${entry.maximum}"`);
        expect(fields).toContain(`min="${entry.minimum}"`);
        const row = html
          .split("<tr")
          .find((part) => part.includes(`data-config="${entry.key}"`));
        expect(row?.match(/<span class="nowrap">[^<]+<\/span>/g)).toEqual(
          [entry.value, entry.fallback].map(
            (n) => `<span class="nowrap">${n} ${entry.unit}</span>`,
          ),
        );
      }
      expect(html).toContain("<h2>Input history and audit log retention</h2>");
      expect(html).not.toContain("<h2>Next cleanup</h2>");
      for (const key of [
        "source_history_retention_days",
        "audit_log_retention_days",
      ]) {
        const fields = edit(key);
        expect(fields).toContain('min="1"');
        expect(fields).toContain('max="36500"');
        expect(fields).toContain('name="reason"');
      }
      const pinning = edit("allow_project_artifact_pinning");
      expect(pinning).toContain('<select name="value"');
      expect(pinning).toContain('value="allow" selected>Yes');
      expect(pinning).toContain('value="deny">No');
      const mode = edit("project_output_mode");
      expect(mode).toContain('value="final" selected>Final version only');
      expect(mode).toContain(
        'value="latest" disabled>Latest successful conversion',
      );
      expect(mode).toContain('value="all" disabled>All successful conversions');
      expect(mode).not.toContain('type="number"');
      expect(html).not.toContain("1 timed");
      const bytes = effective.filter((entry) => entry.unit === "bytes");
      expect(bytes.map((entry) => entry.key)).toEqual(
        expect.arrayContaining([
          "max_user_storage_bytes",
          "draft_preview_max_retained_bytes_per_project",
        ]),
      );
      for (const entry of bytes) {
        expect(html).toContain(`${Number(entry.value) / mib} MiB`);
        expect(html).not.toContain(`${entry.value} B<`);
        const fields = edit(entry.key);
        expect(fields).toContain("(MiB)");
        expect(fields).toContain(`value="${Number(entry.value) / mib}"`);
        expect(fields).toContain(`max="${Math.floor(entry.maximum / mib)}"`);
      }
      expect(html).toContain("32 MiB");
      expect(html).not.toContain("33554432");
      // An open-ended maximum is shown as a lower bound only.
      const preview = edit("draft_preview_max_retained_bytes_per_project");
      expect(preview).toContain("≥ 0 MiB");
      expect(preview).not.toContain(
        `${Math.floor(Number.MAX_SAFE_INTEGER / mib)} MiB`,
      );
    } finally {
      database.close();
    }
  });

  it("falls back to bytes when the value is not a whole MiB", async () => {
    const database = new RendererDatabase(":memory:");
    try {
      database.migrate();
      database.settings.upsert(
        "draft_preview_max_retained_bytes_per_project",
        mib + 1,
        "test",
        new Date().toISOString(),
      );
      const { html } = await renderSettings(database);
      expect(html).toContain(`${mib + 1} B`);
    } finally {
      database.close();
    }
  });

  it("edits a pressure limit as a percentage or off and explains the risk", async () => {
    const database = new RendererDatabase(":memory:");
    try {
      database.migrate();
      database.settings.upsert(
        "renderer_memory_psi_limit_percent",
        "off",
        "test",
        new Date().toISOString(),
      );
      const { html, edit } = await renderSettings(database);
      expect(html).toContain("Memory pressure limit (PSI)");
      expect(html).toContain("50 %");
      const memory = edit("renderer_memory_psi_limit_percent");
      expect(memory).toContain('value="off"');
      expect(memory).toContain(
        "work can start while the host is short of memory",
      );
      const pattern = new RegExp(
        `^(?:${/pattern="([^"]+)"/.exec(memory)?.[1]})$`,
      );
      for (const value of ["off", "10", "12.5", "0.01"])
        expect(value).toMatch(pattern);
      for (const value of ["", "OFF", "1.234", "-1", "1e2"])
        expect(value).not.toMatch(pattern);
      expect(edit("renderer_io_psi_limit_percent")).toContain('value="50"');
    } finally {
      database.close();
    }
  });

  it("shows the automatic limit for new Jobs as off until a time is set", async () => {
    const database = new RendererDatabase(":memory:");
    try {
      database.migrate();
      const key = "resource_shortage_limit_minutes";
      const row = async () => {
        const { html, edit } = await renderSettings(database);
        const text =
          html
            .split("<tr")
            .find((part) => part.includes("Automatic limit for new Jobs")) ??
          "";
        return { text, fields: edit(key) };
      };
      const off = await row();
      expect(off.text).toContain(">Off<");
      expect(off.fields).toContain('min="0"');
      expect(off.fields).toContain('value="0"');
      expect(off.fields).toContain("Enter 5 to 1440, or 0 to turn this off.");
      database.settings.upsert(key, 45, "test", new Date().toISOString());
      const on = await row();
      expect(on.text).toContain("45 min");
      expect(on.fields).toContain('value="45"');
    } finally {
      database.close();
    }
  });

  it("lists the per-service-account pending job limit with its default", async () => {
    const database = new RendererDatabase(":memory:");
    try {
      database.migrate();
      const { effective, html } = await renderSettings(database);
      expect(
        effective.find(
          (entry) => entry.key === "max_service_account_active_jobs",
        ),
      ).toMatchObject({
        value: 5,
        fallback: 5,
        source: "default",
        minimum: 1,
        maximum: 1000,
      });
      expect(html).toContain("Concurrent conversion limit per service account");
    } finally {
      database.close();
    }
  });
});
