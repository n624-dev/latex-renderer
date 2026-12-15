import { afterEach, describe, expect, it, vi } from "vitest";
import { RendererDatabase } from "@latex-renderer/database";
import {
  adminCatalog,
  createAdminMessage,
} from "../apps/admin-web/src/admin-messages.js";
import { AdminSystemService } from "../apps/admin-api/src/services/system.js";
import { createControls } from "../apps/admin-web/src/browser/admin/controls.js";
import { createSystem } from "../apps/admin-web/src/browser/admin/system.js";

afterEach(() => vi.unstubAllGlobals());

const mib = 1024 ** 2;

async function renderSettings(database: RendererDatabase) {
  vi.stubGlobal("document", { documentElement: { lang: "en" } });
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
  const actions = new Map<string, (button: HTMLElement) => unknown>();
  const dialogs: { fields?: string }[] = [];
  const input = {
    adminMessage: createAdminMessage(adminCatalog("en")),
    me: { role: "admin" as const },
    out,
    err: out,
    ok: out,
    request: (path: string) =>
      Promise.resolve(
        path === "/system/status"
          ? { maintenance: "normal", worker: "running", writeEnabled: true }
          : path === "/system/config"
            ? { effective }
            : { activeKid: "v1", verificationKids: [] },
      ),
  };
  const view = {
    ...input,
    ...createControls({ ...input, refreshPage: () => Promise.resolve() }),
    locale: "en",
    bindAction: (selector: string, fn: (button: HTMLElement) => unknown) => {
      actions.set(selector, fn);
    },
    formDialog: (options: { fields?: string }) => {
      dialogs.push(options);
      return {} as HTMLDialogElement;
    },
    jobLabel: String,
  };
  await createSystem(view as never).system();
  const edit = (key: string) => {
    actions.get("[data-config]")?.({ dataset: { config: key } } as never);
    return dialogs.at(-1)?.fields ?? "";
  };
  return { effective, html: out.innerHTML, edit };
}

describe("admin system setting units", () => {
  it("shows every byte-valued runtime setting in MiB with its defaults", async () => {
    const database = new RendererDatabase(":memory:");
    try {
      database.migrate();
      const { effective, html, edit } = await renderSettings(database);
      const bytes = effective.filter((entry) => entry.unit === "bytes");
      expect(bytes.map((entry) => entry.key)).toEqual(
        expect.arrayContaining([
          "max_user_storage_bytes",
          "draft_preview_max_retained_bytes_per_project",
        ]),
      );
      for (const entry of bytes) {
        expect(html).toContain(`${entry.value / mib} MiB`);
        expect(html).not.toContain(`${entry.value} B<`);
        const fields = edit(entry.key);
        expect(fields).toContain("(MiB)");
        expect(fields).toContain(`value="${entry.value / mib}"`);
        expect(fields).toContain(`max="${Math.floor(entry.maximum / mib)}"`);
      }
      expect(html).toContain("32 MiB");
      expect(html).not.toContain("33554432");
      // An open-ended maximum is shown as a lower bound only.
      const preview = edit("draft_preview_max_retained_bytes_per_project");
      expect(preview).toContain("≥ 0 MiB");
      expect(preview).not.toContain(`${Math.floor(Number.MAX_SAFE_INTEGER / mib)} MiB`);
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

  it("lists the per-service-account pending job limit with its default", async () => {
    const database = new RendererDatabase(":memory:");
    try {
      database.migrate();
      const { effective, html } = await renderSettings(database);
      expect(
        effective.find((entry) => entry.key === "max_service_account_active_jobs"),
      ).toMatchObject({ value: 5, fallback: 5, source: "default", minimum: 1, maximum: 1000 });
      expect(html).toContain("Concurrent conversion limit per service account");
    } finally {
      database.close();
    }
  });
});
