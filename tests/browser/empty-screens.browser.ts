import { expect, it } from "vitest";
import { adminCatalog } from "../../apps/admin-web/src/admin-messages.js";
import { appCatalog } from "../../apps/admin-web/src/app-messages.js";
import {
  answers,
  projectId,
  sourceId,
} from "../fixtures/accessibility-answers.js";
import { useScreenFixture } from "../helpers/browser-screens.js";

const openPage = useScreenFixture();

const admin = adminCatalog("en");
const app = appCatalog("en");
const empty = { items: [], nextCursor: null, total: 0, hasMore: false };
const jobs = { "/app/api/v1/jobs": empty };
const storage = "/app/api/v1/storage-usage";
const source = "/admin/api/v1/sources/" + sourceId;
const retention = "/admin/api/v1/backups/retention";
const updates = "/admin/api/v1/updates/state";
const tex = "/admin/api/v1/tex-environment/state";

it.each([
  ...(
    [
      ["/admin/", "jobs", admin.noData],
      ["/admin/jobs/", "jobs", admin.noData],
      ["/admin/users/", "users", admin.noData],
      ["/admin/service-accounts/", "service-accounts", admin.dailyNoAccounts],
      ["/admin/api-keys/", "api-keys", admin.noData],
      ["/admin/sources/", "sources", admin.dailyNoSources],
    ] as const
  ).map(([path, endpoint, label]) => ({
    path,
    selector: "#content [data-empty]",
    label,
    api: { ["/admin/api/v1/" + endpoint]: empty },
  })),
  {
    path: "/admin/sources/?source=" + sourceId,
    selector: "#content [data-empty]",
    label: admin.dailyUnused,
    api: {
      [source]: { ...(answers[source] as object), jobs: [], deletable: true },
    },
  },
  {
    path: "/admin/audit-logs/",
    selector: "#audit-table",
    label: admin.auditEmpty,
    api: {
      "/admin/api/v1/audit-logs": {
        ...empty,
        page: 1,
        pageSize: 50,
        totalPages: 0,
      },
    },
  },
  {
    path: "/app/",
    selector: "#app-recent-jobs",
    label: app.noConversionHistory,
    api: jobs,
  },
  {
    path: "/app/history/",
    selector: "#app-history",
    label: app.noConversionHistory,
    api: jobs,
  },
  {
    path: "/app/sources/" + sourceId + "/",
    selector: "#app-source-detail [role=status]",
    label: app.sourceDownloadExpired,
    api: {
      ["/app/api/v1/sources/" + sourceId]: {
        availability: "expired",
        paths: [],
        expiresAt: null,
      },
    },
  },
  {
    path: "/app/storage/",
    selector: "#storage-empty",
    label: app.noConversionHistory,
    api: jobs,
  },
  {
    path: "/app/storage/?inputs=true",
    selector: "#no-inputs",
    label: app.noMatchingItems,
    api: {
      [storage]: {
        ...(answers[storage] as object),
        inputs: empty,
        unassigned: { count: 0, bytes: 0 },
      },
    },
  },
  {
    path: "/app/projects/" + projectId + "/storage/",
    selector: "#storage-empty",
    label: app.noRevisionsYet,
    api: {
      ["/app/api/v1/projects/" + projectId]: {
        displayName: "Report",
        reservationCount: 0,
        revisions: [],
        cleanupEntries: [],
        revisionsNextCursor: null,
      },
    },
  },
])("shows the empty state on $path", async ({ path, selector, label, api }) => {
  const { page, errors, origin } = await openPage(api);
  try {
    await page.goto(origin + path);
    await page.locator(selector, { hasText: label }).waitFor();
    expect(
      await page
        .locator(
          "[data-daily]:visible, #storage-rows tr, #inputs tr, #app-error:not(:empty), #error:not(:empty), .sum button:enabled",
        )
        .count(),
    ).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

it.each([
  {
    path: "/admin/backups/",
    control: '[data-backup="verify"]',
    api: {
      "/admin/api/v1/backups/status": {
        backup: { active: "inactive", result: "success" },
        verification: { active: "inactive", result: "success" },
        latestVerification: null,
      },
      [retention]: {
        ...(answers[retention] as object),
        archives: [],
        latestBackup: null,
        latestVerification: null,
        candidates: null,
        lastRun: null,
        plan: {
          configured: true,
          keep: [],
          delete: [],
          protected: [],
          keptBytes: 0,
          deletedBytes: 0,
          warnings: [],
        },
      },
    },
  },
  {
    path: "/admin/updates/",
    control: "#update-rollback",
    api: {
      [updates]: {
        ...(answers[updates] as object),
        previousReleaseId: null,
        previousRollbackCompatible: false,
        available: null,
        lastOperationId: null,
      },
    },
  },
  {
    path: "/admin/tex-environment/",
    control: "#tex-rollback",
    api: {
      [tex]: {
        ...(answers[tex] as object),
        previous: null,
        lastApplyError: null,
        lastOperationId: null,
      },
    },
  },
])(
  "disables $control without a recovery target",
  async ({ path, control, api }) => {
    const { page, errors, origin } = await openPage(api);
    try {
      await page.goto(origin + path);
      await page.locator(control + ":disabled").waitFor({ state: "attached" });
      if (path === "/admin/backups/") {
        await page.getByText(admin.backupEmpty, { exact: true }).waitFor();
        expect(await page.locator("#backups-content").innerText()).not.toMatch(
          /Idle|Waiting|\.tar\.age/,
        );
        expect(await page.locator("[data-backup=create]").isEnabled()).toBe(
          true,
        );
      }
      if (path === "/admin/updates/")
        await page
          .getByText(admin.noPreviousWorkingVersion, { exact: true })
          .waitFor();
      expect(
        await page
          .locator(
            "#tex-operation article, #update-operation article, #error:not(:empty)",
          )
          .count(),
      ).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  },
);
