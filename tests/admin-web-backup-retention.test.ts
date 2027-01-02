import { expect, it, vi } from "vitest";
import {
  adminCatalog,
  createAdminMessage,
  validateAdminCatalogs,
} from "../apps/admin-web/src/admin-messages.js";
import { createBackups } from "../apps/admin-web/src/browser/admin/backups.js";
import { archiveTime } from "../apps/admin-web/src/browser/format.js";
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

it.each([
  [0, 0],
  [1, 1],
  [12, 1],
])("labels %i shorter deadlines and %i immediate expirations", (count, now) => {
  const t = createAdminMessage(adminCatalog("en"));
  expect(t("cleanupImpact", { count, now, size: "1 KiB" })).toBe(
    `Deadlines to shorten: ${count}. Items expiring immediately: ${now}. Estimated space freed at cleanup: 1 KiB.`,
  );
});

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

async function renderBackups(request: (path: string) => Promise<unknown>) {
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
    fmt: (value) => value ?? "",
  }).backups();
  return root;
}

it.each([
  ["backup", "backupCreateFailed"],
  ["verification", "backupCheckFailed"],
] as const)(
  "shows a failed %s separately from the prior successful check",
  async (operation, message) => {
    const previous = {
      archive: "latex-renderer-2025-01-01T00-00-00.000Z.tar.age",
      verifiedAt: "2025-01-01T00:05:00.000Z",
    };
    const idle = { active: "inactive", result: "success" };
    const root = await renderBackups((path) =>
      Promise.resolve(
        path === "/backups/status"
          ? {
              backup: idle,
              verification: idle,
              [operation]: { active: "failed", result: "exit-code" },
              latestVerification: previous,
            }
          : {
              ...retentionStatus,
              latestBackup: {
                archive: "latex-renderer-2025-01-02T00-00-00.000Z.tar.age",
                modifiedAt: "2025-01-02T00:00:00.000Z",
              },
            },
      ),
    );
    const labels = adminCatalog("en");
    expect(root.innerHTML).toContain(labels[message]);
    expect(root.innerHTML).toContain('data-icon="failure"');
    expect(root.innerHTML).not.toContain('data-icon="success"');
    expect(root.innerHTML).toContain(previous.verifiedAt);
    expect(root.innerHTML).not.toContain("A different backup");
    expect(root.innerHTML.includes(labels.backupNotVerified)).toBe(
      operation === "backup",
    );
    expect(root.innerHTML).not.toContain("exit-code");
    expect(root.innerHTML).not.toContain(labels.latestVerified);
  },
);

it.each([
  ["waiting", undefined, "failed", "backupVerificationWaiting", "waiting"],
  ["after_backup", undefined, "active", "backupChecking", "processing"],
  ["unknown", undefined, "failed", "backupVerificationUnknown", "info"],
  ["no_key", undefined, "failed", "backupNoKey", "info"],
  ["after_backup", "failed", "failed", "backupCheckFailed", "failure"],
  ["after_backup", "succeeded", "failed", "latestVerified", "success"],
  ["disabled", undefined, "inactive", "backupNotVerified", "info"],
] as const)(
  "uses the shared outcome for %s, %s, %s even with an earlier receipt",
  async (automaticVerification, verificationOutcome, active, key, icon) => {
    const archive = "latex-renderer-2026-01-01T00-00-00.000Z.tar.age";
    const root = await renderBackups((path) =>
      Promise.resolve(
        path === "/backups/status"
          ? {
              backup: { active: "inactive", result: "success" },
              verification: { active, result: "exit-code" },
              automaticVerification,
              verificationOutcome,
              latestVerification: {
                archive,
                verifiedAt: "2026-01-01T01:00:00.000Z",
              },
            }
          : {
              ...retentionStatus,
              latestBackup: { archive, modifiedAt: "2026-01-01T00:01:00.000Z" },
            },
      ),
    );
    expect(root.innerHTML).toContain(adminCatalog("en")[key]);
    expect(root.innerHTML).toContain(`data-icon="${icon}"`);
    expect(root.innerHTML).not.toContain(archive);
    if (icon !== "failure")
      expect(root.innerHTML).not.toMatch(
        /data-icon="(?:failure|partial|warning)"/,
      );
  },
);

it("does not apply a successful outcome for a previous archive to a newer inventory", async () => {
  const idle = { active: "inactive", result: "success" };
  const root = await renderBackups((path) =>
    Promise.resolve(
      path === "/backups/status"
        ? {
            backup: idle,
            verification: idle,
            automaticVerification: "after_backup",
            verificationOutcome: "succeeded",
            latestVerification: {
              archive: "latex-renderer-2026-01-01T00-00-00.000Z.tar.age",
              verifiedAt: "2026-01-01T01:00:00.000Z",
            },
          }
        : {
            ...retentionStatus,
            latestBackup: {
              archive: "latex-renderer-2026-01-02T00-00-00.000Z.tar.age",
              modifiedAt: "2026-01-02T00:00:00.000Z",
            },
          },
    ),
  );
  expect(root.innerHTML).toContain(
    adminCatalog("en").backupVerificationUnknown,
  );
  expect(root.innerHTML).not.toContain(adminCatalog("en").latestVerified);
});

it.each([false, true])(
  "keeps backup actions usable without suggested limits (retention unavailable=%s)",
  async (unavailable) => {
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
    const root = await renderBackups(request);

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

it.each([
  ["insufficient_space", "backupFailureSpace"],
  ["timeout", "backupFailureTimeout"],
  ["mismatch", "backupFailureMismatch"],
  ["key", "backupFailureKey"],
  ["conflict", "backupFailureConflict"],
  ["data_growth", "backupFailureDataGrowth"],
  ["other", "backupFailureOther"],
] as const)(
  "shows the confirmed %s failure while waiting without guessing a time",
  async (backupFailure, key) => {
    const root = await renderBackups((path) =>
      Promise.resolve(
        path === "/backups/status"
          ? {
              backup: { active: "failed", result: "exit-code" },
              verification: { active: "inactive", result: "success" },
              latestVerification: null,
              nextRuns: { backup: "waiting" },
              backupFailure,
            }
          : retentionStatus,
      ),
    );
    const labels = adminCatalog("en");
    expect(root.innerHTML).toContain(labels[key]);
    expect(root.innerHTML).toContain(labels.workWaiting);
    expect(root.innerHTML).not.toContain(labels.nextAutomaticBackup);
    expect(root.innerHTML).not.toContain("exit-code");
  },
);

it("ignores malformed details independently and keeps older responses usable", async () => {
  const idle = { active: "inactive", result: "success" };
  for (const [backupFailure, nextBackupAt] of [
    ["constructor", "2030-02-30T00:00:00.000Z"],
    [["key"], "2030-01-01T00:00:00Z"],
    ["<private>", {}],
    [undefined, undefined],
  ]) {
    const root = await renderBackups((path) =>
      Promise.resolve(
        path === "/backups/status"
          ? {
              backup: { active: "failed", result: "timeout" },
              verification: idle,
              latestVerification: null,
              backupFailure,
              nextBackupAt,
            }
          : retentionStatus,
      ),
    );
    expect(root.innerHTML).toContain(adminCatalog("en").backupCreateTimeout);
    expect(root.innerHTML).not.toContain(
      adminCatalog("en").nextAutomaticBackup,
    );
    expect(root.innerHTML).not.toMatch(/private|constructor|2030-02-30/);
  }
});
