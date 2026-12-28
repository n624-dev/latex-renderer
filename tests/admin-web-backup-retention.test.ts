import { expect, it, vi } from "vitest";
import {
  adminCatalog,
  createAdminMessage,
  validateAdminCatalogs,
} from "../apps/admin-web/src/admin-messages.js";
import {
  archiveTime,
  createBackups,
} from "../apps/admin-web/src/browser/admin/backups.js";
import { createControls } from "../apps/admin-web/src/browser/admin/controls.js";

vi.mock(
  "../apps/admin-web/src/browser/admin/management-refresh.js",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../apps/admin-web/src/browser/admin/management-refresh.js")
    >()),
    managementRefresh: () => ({ watch: vi.fn() }),
  }),
);

const retentionStatus = {
  schedule: "custom",
  freeBytes: 0,
  latestBackup: null,
  policy: null,
  candidates: null,
  plan: { delete: [], protected: [], warnings: [] },
  proposedPlan: null,
  lastRun: null,
};

it.each([false, true])(
  "keeps backup actions usable without suggested limits (retention unavailable=%s)",
  async (unavailable) => {
    const root = {
      innerHTML: "",
      isConnected: true,
      querySelector: () => ({}),
      onclick: null,
    };
    const out = {
      insertAdjacentHTML: vi.fn(),
      querySelector: vi.fn(() => root),
    } as unknown as HTMLElement;
    const request = vi.fn((path: string) => {
      if (path === "/backups/status")
        return Promise.resolve({
          backup: { active: "inactive", result: "success" },
          verification: { active: "inactive", result: "success" },
          latestVerification: null,
        });
      return unavailable
        ? Promise.reject(new Error("Backup control unavailable"))
        : Promise.resolve(retentionStatus);
    });
    const input = {
      adminMessage: createAdminMessage(adminCatalog("en")),
      out,
      err: out,
      ok: out,
      me: { role: "owner" as const },
      request,
    };

    await createBackups({
      ...input,
      ...createControls({ ...input, refreshPage: () => Promise.resolve() }),
    }).backups();

    expect(request.mock.calls).toEqual([
      ["/backups/status"],
      ["/backups/retention"],
    ]);
    expect(root.onclick).toBeTypeOf("function");
    expect(root.innerHTML).toContain('data-backup="create"');
    expect(root.innerHTML).toContain('data-backup="verify"');
    expect(root.innerHTML).toContain("Create backup");
    expect(root.innerHTML).toContain("Verify latest backup");
    expect(root.innerHTML).not.toContain(adminCatalog("en").nextBackup);
    expect(root.innerHTML).not.toMatch(/Idle|Waiting|data-icon="waiting"/);
    expect(root.innerHTML).not.toContain("retention-form");
    expect(root.innerHTML).toContain(
      unavailable
        ? "Could not load backup retention status."
        : "Create the first backup to get suggested limits.",
    );
    if (!unavailable) {
      expect(root.innerHTML).toContain("Custom");
      expect(root.innerHTML).toContain("0 B");
      expect(root.innerHTML).toContain(adminCatalog("en").backupEmpty);
      expect(root.innerHTML).not.toContain(adminCatalog("en").backupSpaceRisk);
    }
  },
);

it("provides the backup retention messages and placeholders in every admin locale", () => {
  expect(validateAdminCatalogs()).toEqual([]);
});

it("does not request backup data for an administrator without owner access", async () => {
  const out = { textContent: "" } as HTMLElement;
  const input = {
    adminMessage: createAdminMessage(adminCatalog("en")),
    out,
    err: out,
    ok: out,
    me: { role: "admin" as const },
    request: vi.fn(() => Promise.resolve({})),
  };
  await createBackups({
    ...input,
    ...createControls({ ...input, refreshPage: () => Promise.resolve() }),
  }).backups();
  expect(input.request).not.toHaveBeenCalled();
  expect(out.textContent).toBe(adminCatalog("en").ownerBackups);
});

it("uses only valid archive timestamps for local display", () => {
  expect(archiveTime("latex-renderer-2026-01-02T03-04-05.678Z.tar.age")).toBe(
    "2026-01-02T03:04:05.678Z",
  );
  expect(
    archiveTime("latex-renderer-2026-02-30T03-04-05.678Z.tar.age"),
  ).toBeUndefined();
  expect(archiveTime("other.tar.age")).toBeUndefined();
});
