import { familyFixture } from "../fixtures/fonts.js";
import { createHash } from "node:crypto";
import type { PreviewRecovery } from "../../packages/contracts/src/index.js";
import { adminLabels } from "../../apps/admin-web/src/admin-messages.js";
import { localizedAdminScript } from "../../apps/admin-web/src/assets/admin-script.js";
import type { Browser, Page } from "playwright";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import {
  checkActionMenu,
  checkInlineNotice,
  checkResetErrorLayout,
  checkSingleLine,
  checkScreenSpacing,
  checkValueColumn,
  checkStatusAlignment,
  checkTextReflow,
  cssPixels,
} from "../helpers/browser-layout.js";
import { previewPng } from "../fixtures/preview-png.js";
import {
  fontUpdateFixture,
  initialFontPolicy,
} from "../helpers/font-update-view.js";
import {
  launchTestBrowser,
  newTestPage,
  routeConnectionCheck,
} from "../helpers/browser-engine.js";
import { routeWebFonts } from "../helpers/browser-web-fonts.js";
import { holdLongTimers } from "../helpers/held-timers.js";
import {
  adminPage,
  adminDocsPage,
} from "../../apps/admin-web/src/templates-admin.js";
import { styles } from "../../apps/admin-web/src/assets/styles.js";
import { readBrowserAsset } from "../../apps/admin-web/src/browser-assets.js";
import { adminBrowserPages } from "../../apps/admin-web/src/browser-pages.js";
import type { BackupRetentionRun } from "../../deploy/scripts/backup-retention.mjs";
import { auditLabels } from "../../packages/shared/src/audit-messages.js";
import {
  displayLocales,
  type DisplayLocale,
} from "../../packages/shared/src/locale.js";
import { resolveRuntimeSetting } from "../../packages/server-setup-core/src/runtime-settings.mjs";
import { rendererOutputStatus } from "../../deploy/scripts/renderer-output-settings.mjs";

const messages = adminLabels("ja");
const defaultLocale: DisplayLocale = "ja";
const origin = "https://renderer.invalid";
const userId = `user_${"a".repeat(32)}`;
const accountId = `sa_${"a".repeat(32)}`;
const requestedId = `sa_${"b".repeat(32)}`;
const disabledAccountId = `sa_${"d".repeat(32)}`;
const missingAccountId = `sa_${"e".repeat(32)}`;
const accountNotFound = {
  error: {
    code: "SERVICE_ACCOUNT_NOT_FOUND",
    message: "Service account does not exist",
  },
};
const fixtureCredential = "issued-credential-fixture-not-a-key";
const rotatedCredential = "rotated-credential-fixture-not-a-key";
const fixtureIssuancePath = `/admin/api/v1/service-accounts/${requestedId}/api-keys`;
const jobId = `job_${"c".repeat(32)}`;
const retryId = `job_${"f".repeat(32)}`;
const sourceId = `source_${"d".repeat(32)}`;
const texApi = "/admin/api/v1/tex-environment";
const texApplyPath = texApi + "/apply";
const texOperationsPath = texApi + "/operations/";
const retentionPath = "/admin/api/v1/backups/retention";
const previewToken = "a".repeat(64);
const latestBackup = "latex-renderer-2026-11-28T02-15-00.000Z.tar.age";
const verifiedBackup = "latex-renderer-2026-11-27T02-15-00.000Z.tar.age";
const olderBackup = "latex-renderer-2026-11-26T02-15-00.000Z.tar.age";
const previouslyDeletedBackup =
  "latex-renderer-2026-11-25T02-15-00.000Z.tar.age";
const user = {
  id: userId,
  display_name: "検証ユーザー",
  email: null,
  role: "owner",
  status: "active",
  identities: [],
  credential: { login_name: "owner" },
};
const account = {
  id: accountId,
  name: "最初の連携",
  owner_user_id: userId,
  client_type: "generic",
  status: "active",
};
const job = {
  id: jobId,
  status: "queued",
  artifacts: [],
  previews: [],
  retries: [],
  artifacts_available: true,
  source_id: sourceId,
  entrypoint: "main.tex",
  engine: "xelatex",
  source_size: 100,
  created_at: "2026-10-19T00:00:00Z",
  retention_expires_at: "2026-10-20T00:00:00Z",
};
type JobArtifactFixture = {
  open_url: string;
  download_url?: string;
  relative_path: string;
  type: string;
  size: number | string;
  sha256: string;
};
type JobFixture = Omit<typeof job, "artifacts" | "previews"> & {
  artifacts: JobArtifactFixture[];
  user_id?: string;
  duration_ms?: number;
  contentAccess?: boolean;
  error_code?: string | null;
  error_message?: string;
  stages?: {
    pdf: { status: string };
    svg: { status: string; attempt: number };
  };
  preview_page_count?: number;
  preview_page_sizes?: ({ width: number; height: number } | null)[];
  preview_recovery?: PreviewRecovery & { retryUrl: string | null };
  previews: JobArtifactFixture[];
};
type BackupPruneResponse =
  BackupRetentionRun | { status: "failed"; warnings: string[] };
let browser: Browser | undefined;
const pages: Page[] = [];
beforeAll(async () => {
  browser = await launchTestBrowser();
});
afterEach(async () => {
  await Promise.all(pages.splice(0).map((page) => page.close()));
});
afterAll(async () => {
  await browser?.close();
});

function holdResponse() {
  let release = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { pending, release };
}

const defaultKeyGrant: {
  kind?: "render" | "admin";
  scopes_json?: string | undefined;
} = {};

async function fixture(
  kind: string,
  {
    query = "",
    storageQuota = 524288001,
    zeroUsage = false,
    retentionCursor = "",
    retentionConflict = "",
    pagedOwners = false,
    adminKey = false,
    keyGrant = defaultKeyGrant,
    contentAccess = false,
    sourceSize = 100,
    pagedAccounts = false,
    denyStorage = false,
    initialError = "",
    locale = defaultLocale,
    extraUsers = [] as Array<Record<string, unknown>>,
    farOwner = false,
    pagedKeys = false,
    verificationKids = [] as string[],
    revokedTicketKids = [] as string[],
  } = {},
) {
  if (!browser) throw new Error("Browser not started");
  const page = await newTestPage(browser, {
    timezoneId: "UTC",
    viewport: { width: 390, height: 844 },
  });
  pages.push(page);
  if (denyStorage) {
    await page.addInitScript(() => {
      for (const name of ["localStorage", "sessionStorage"]) {
        Object.defineProperty(window, name, {
          get() {
            throw new DOMException("Fixture denies storage", "SecurityError");
          },
        });
      }
    });
  }
  const errors: string[] = [],
    mutations: Array<{
      path: string;
      csrf: string | undefined;
      body: string | null;
    }> = [];
  const ownerState = { disabled: false };
  const accountState = { disabled: false, requests: [] as string[] };
  const laterAccount = { ...account, id: requestedId, name: "別ページの連携" };
  const disabledAccount = {
    ...account,
    id: disabledAccountId,
    name: "無効な連携",
    status: "disabled",
  };
  const firstAccountPage = Array.from({ length: 50 }, (_, index) => ({
    ...account,
    id: `sa_${String(index).padStart(32, "0")}`,
    name: `連携 ${index + 1}`,
  }));
  const identity = { userId, displayName: user.display_name, role: "owner" };
  const keyResponse: { wait?: Promise<void>; lose?: boolean } = {};
  const fixtureKey = {
    ...keyGrant,
    ...(adminKey ? { kind: "admin", canReviewContentAccess: true } : {}),
    id: "key-fixture",
    name: "検証キー",
    prefix: "lrk_example",
    service_account_id: accountId,
    last_used_at: null as string | null,
    revoked_at: null as string | null,
  };
  const keyRows = [fixtureKey];
  const keyRequests: string[] = [];
  // A second page for one service account: another active key and a revoked key.
  const laterKeys = [
    {
      ...fixtureKey,
      id: "key-second",
      name: "二つ目のキー",
      prefix: "lrk_second",
    },
    {
      ...fixtureKey,
      id: "key-revoked",
      name: "失効したキー",
      prefix: "lrk_revoked",
      revoked_at: "2026-11-01T00:00:00Z",
    },
  ];
  const jobState: { current: JobFixture } = { current: job };
  const retention = {
    failPrune: false,
    previews: [] as Record<string, string>[],
  };
  const initialPlan = {
    configured: false,
    keep: [latestBackup, verifiedBackup, olderBackup],
    delete: [],
    protected: [latestBackup, verifiedBackup],
    keptBytes: 6000,
    deletedBytes: 0,
    warnings: [],
  };
  const proposedPlan = {
    ...initialPlan,
    configured: true,
    keep: initialPlan.protected,
    delete: [olderBackup],
    keptBytes: 4000,
    deletedBytes: 2000,
    warnings: [
      "PROTECTED_OVER_GENERATIONS",
      "PROTECTED_OVER_BYTES",
      "PROTECTED_OVER_AGE",
    ],
  };
  const retentionStatus: {
    policy: unknown;
    plan: typeof initialPlan | typeof proposedPlan;
    lastRun: Omit<BackupRetentionRun, "at"> & { at?: string };
  } = {
    policy: { maxAgeDays: 30, maxGenerations: 30, maxTotalBytes: 60000 },
    plan: initialPlan,
    lastRun: {
      at: "2026-11-27T02:22:00.000Z",
      status: "succeeded",
      deleted: [previouslyDeletedBackup],
      warnings: [],
    },
  };
  const queueSetting = {
    key: "max_queue_length",
    value: 12,
    source: "database",
    fallback: 32,
    minimum: 2,
    maximum: 345,
    unit: "jobs",
    environment: "MAX_QUEUE_LENGTH",
  };
  const storageSetting = resolveRuntimeSetting(
    "max_user_storage_bytes",
    {
      maxQueueLength: 32,
      maxUserStorageBytes: storageQuota,
    },
    undefined,
  );
  const projectSettings = (
    ["project_output_mode", "allow_project_artifact_pinning"] as const
  ).map((key) =>
    resolveRuntimeSetting(
      key,
      { maxQueueLength: 32, maxUserStorageBytes: storageQuota },
      { value_json: key === "project_output_mode" ? "2" : "1" },
    ),
  );
  const sourceSetting = {
    key: "source_retention_hours",
    value: 168,
    source: "default",
    fallback: 168,
    minimum: 1,
    maximum: 876000,
    unit: "hours",
    appliesToNewJobs: true,
  };
  const logSetting = {
    ...sourceSetting,
    key: "log_retention_hours",
    value: 24,
    fallback: 24,
  };
  page.on("pageerror", (error) => errors.push(error.message));
  // WebKit routes blob URLs through wildcards. Let the browser resolve them locally.
  await page.route(/^https?:\/\//, async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    if (url.pathname === "/app/api/v1/fonts/families")
      return route.fulfill({ json: familyFixture("shared") });
    if (url.origin !== origin) {
      errors.push(`Unexpected origin ${url.origin}`);
      await route.abort();
      return;
    }
    if (request.method() === "POST" || request.method() === "PATCH") {
      mutations.push({
        path: url.pathname,
        csrf: request.headers()["x-csrf-token"],
        body: request.postData(),
      });
      if (url.pathname === "/admin/api/v1/system/retention") {
        const input = request.postDataJSON() as {
          kind: string;
          planHash?: string;
        };
        if (input.planHash && retentionConflict)
          return route.fulfill({
            status: 409,
            json: { error: { code: retentionConflict, message: "Conflict" } },
          });
        return route.fulfill({
          json: {
            planHash: "a".repeat(64),
            expiresAt: "2028-12-21T09:15:00Z",
            changed: 1,
            expiresNow: 1,
            estimatedReleaseBytes: 1024,
            applied: !!input.planHash,
            nextCursor: retentionCursor || null,
            entries: [
              {
                id: input.kind === "sources" ? sourceId : jobId,
                userId,
                bytes: 1024,
                reasons: [],
                currentExpiresAt: "2030-01-01T00:00:00Z",
                currentRetention: {
                  deadline: "2030-01-01T00:00:00Z",
                  origin: "host",
                  state: "timed",
                  reasons: ["host"],
                },
                proposedExpiresAt: "2026-01-01T00:00:00Z",
                proposedRetention: {
                  deadline: "2026-01-01T00:00:00Z",
                  origin: "user",
                  state: "timed",
                  reasons: ["user"],
                },
              },
            ],
          },
        });
      }
      if (url.pathname === retentionPath) {
        const limits = request.postDataJSON() as Record<string, unknown>;
        retentionStatus.policy = {
          maxAgeDays: limits.maxAgeDays,
          maxGenerations: limits.maxGenerations,
          maxTotalBytes: limits.maxTotalBytes,
          confirmedAt: "2026-11-28T09:00:00.000Z",
          confirmedBy: userId,
        };
        retentionStatus.plan = proposedPlan;
        const prune: BackupPruneResponse = retention.failPrune
          ? { status: "failed", warnings: ["BACKUP_CONTROL_UNAVAILABLE"] }
          : {
              at: "2026-11-28T09:00:00.000Z",
              status: "succeeded",
              deleted: [olderBackup],
              warnings: proposedPlan.warnings,
            };
        if ("deleted" in prune) {
          retentionStatus.lastRun = prune;
          retentionStatus.plan = {
            ...proposedPlan,
            delete: [],
            deletedBytes: 0,
          };
        }
        await route.fulfill({
          json: { policy: retentionStatus.policy, prune },
        });
        return;
      }
      if (url.pathname === "/admin/api/v1/system/config/reset") {
        const { key } = request.postDataJSON() as { key: string };
        const setting =
          projectSettings.find((entry) => entry.key === key) ??
          (key === sourceSetting.key ? sourceSetting : queueSetting);
        setting.source = key === sourceSetting.key ? "default" : "host";
        setting.value = setting.fallback;
        await route.fulfill({ json: setting });
        return;
      }
      if (
        request.method() === "PATCH" &&
        url.pathname === "/admin/api/v1/system/config"
      ) {
        const { key, value } = request.postDataJSON() as {
          key: string;
          value: number;
        };
        const setting =
          projectSettings.find((entry) => entry.key === key) ??
          (key === sourceSetting.key ? sourceSetting : storageSetting);
        setting.value = value;
        setting.source = "database";
        await route.fulfill({ json: { key, value } });
        return;
      }
      if (
        url.pathname === "/admin/api/v1/api-keys/key-fixture/rotate" ||
        url.pathname === fixtureIssuancePath
      ) {
        await keyResponse.wait;
        if (url.pathname === fixtureIssuancePath && accountState.disabled) {
          await route.fulfill({
            status: 404,
            json: {
              error: {
                ...accountNotFound.error,
                message: "Active service account does not exist",
              },
            },
          });
          return;
        }
        if (keyResponse.lose) {
          const rotated = url.pathname.endsWith("/rotate");
          if (rotated) fixtureKey.revoked_at = "2026-11-29T00:00:00Z";
          keyRows.unshift({
            ...fixtureKey,
            id: "key-committed",
            name: rotated ? fixtureKey.name : "Lost receipt fixture",
            prefix: "lrk_committed_fixture",
            service_account_id: rotated ? accountId : requestedId,
            revoked_at: null,
          });
          await route.abort();
          return;
        }
        await route.fulfill({
          json: {
            apiKey: url.pathname.endsWith("/rotate")
              ? rotatedCredential
              : fixtureCredential,
          },
        });
        return;
      }
      await route.fulfill({
        json:
          url.pathname === `/admin/api/v1/jobs/${jobId}/retry`
            ? { id: retryId, retryOfJobId: jobId }
            : {},
      });
      return;
    }
    if (url.pathname === "/admin/assets/styles.css") {
      await route.fulfill({ contentType: "text/css", body: styles });
      return;
    }
    if (url.pathname === retentionPath) {
      if (url.search)
        retention.previews.push(Object.fromEntries(url.searchParams));
      await route.fulfill({
        json: {
          ...retentionStatus,
          archives: [
            ...retentionStatus.plan.keep,
            ...retentionStatus.plan.delete,
          ].map((name) => ({
            name,
            bytes: 2000,
          })),
          freeBytes: 1000000,
          latestBackup: {
            archive: latestBackup,
            modifiedAt: "2026-11-28T02:17:00.000Z",
          },
          latestVerification: {
            archive: verifiedBackup,
            verifiedAt: "2026-11-27T03:00:00.000Z",
          },
          schedule: "every-12-hours",
          candidates: {
            maxAgeDays: 30,
            maxGenerations: 30,
            maxTotalBytes: 60000,
          },
          proposedPlan: url.search ? proposedPlan : null,
          previewToken: url.search ? previewToken : null,
          confirmationRequired:
            retentionStatus.lastRun.at !== "2026-11-28T09:00:00.000Z",
        },
      });
      return;
    }
    if (url.pathname === "/admin/assets/site.js") {
      await route.fulfill({
        contentType: "text/javascript",
        body: readBrowserAsset("site"),
      });
      return;
    }
    if (url.pathname === "/admin/assets/admin.js") {
      await route.fulfill({
        contentType: "text/javascript",
        body: localizedAdminScript(
          locale,
          adminBrowserPages.find(
            (page) => page === url.searchParams.get("page"),
          ),
        ),
      });
      return;
    }
    if (url.pathname === "/auth/session") {
      await route.fulfill({ json: { csrfToken: "fixture-csrf" } });
      return;
    }
    if (url.pathname === "/auth/config") {
      await route.fulfill({ json: { mode: "password" } });
      return;
    }
    if (url.pathname === "/login/") {
      await route.fulfill({ contentType: "text/html", body: "ログアウト済み" });
      return;
    }
    if (!url.pathname.startsWith("/admin/api/v1")) {
      await route.fulfill({
        contentType: "text/html",
        body:
          url.pathname === "/admin/docs/"
            ? adminDocsPage()
            : adminPage(kind, locale),
      });
      return;
    }
    const path = url.pathname.slice("/admin/api/v1".length);
    if (path === "/system/config/preview") {
      const isLog = url.searchParams.get("key") === logSetting.key;
      const setting = isLog ? logSetting : sourceSetting;
      await route.fulfill({
        json: {
          currentValue: setting.value,
          proposedValue: Number(
            url.searchParams.get("value") ?? setting.fallback,
          ),
          existingItemsChanged: 0,
          ...(isLog
            ? {
                effectiveHours: {
                  oneOff: { current: 12, proposed: 12 },
                  project: { current: 24, proposed: 36 },
                },
              }
            : { sharedSourceDeadlineMayExtend: true }),
        },
      });
      return;
    }
    if (
      pagedAccounts &&
      (path === "/service-accounts" || path.startsWith("/service-accounts/"))
    ) {
      accountState.requests.push(path + url.search);
      const last = {
        ...laterAccount,
        status: accountState.disabled ? "disabled" : "active",
      };
      const accounts = [...firstAccountPage, last, disabledAccount];
      if (path !== "/service-accounts") {
        const selected = accounts.find(
          (item) => path === `/service-accounts/${item.id}`,
        );
        await route.fulfill(
          selected
            ? { json: selected }
            : { status: 404, json: accountNotFound },
        );
        return;
      }
      const search = url.searchParams.get("query") ?? "";
      const cursor = url.searchParams.get("cursor");
      if (cursor !== null && cursor !== "next-account") {
        errors.push(`Unexpected service-account cursor ${cursor}`);
        await route.fulfill({ status: 400, json: {} });
        return;
      }
      const matching = accounts.filter((item) => item.name.includes(search));
      const offset = cursor === null ? 0 : 50;
      await route.fulfill({
        json: {
          items: matching.slice(offset, offset + 50),
          nextCursor: matching.length > offset + 50 ? "next-account" : null,
        },
      });
      return;
    }
    if (pagedOwners && path === "/users") {
      const items = url.searchParams.has("query")
        ? []
        : url.searchParams.has("cursor")
          ? [{ ...user, id: "user_last", display_name: "最後の所有者" }]
          : Array.from({ length: 50 }, (_, n) => ({
              ...user,
              id: `user_${n}`,
              display_name: `所有者 ${n}`,
            }));
      await route.fulfill({
        json: {
          items,
          nextCursor:
            url.searchParams.has("cursor") || url.searchParams.has("query")
              ? null
              : "next-owner",
        },
      });
      return;
    }
    if (pagedOwners && path === "/users/user_last") {
      await route.fulfill({
        json: {
          ...user,
          id: "user_last",
          status: ownerState.disabled ? "disabled" : "active",
        },
      });
      return;
    }
    if (path === "/api-keys" && pagedKeys && kind === "keys") {
      keyRequests.push(url.search);
      const later = url.searchParams.get("cursor") === "next-key";
      await route.fulfill({
        json: {
          items: later
            ? laterKeys
            : [
                {
                  ...fixtureKey,
                  service_account_id: "sa_regular",
                  canReviewContentAccess: false,
                },
              ],
          nextCursor: later ? null : "next-key",
        },
      });
      return;
    }
    if (path === "/api-keys" && url.searchParams.has("serviceAccountId")) {
      keyRequests.push(url.search);
      const owned = keyRows.filter(
        (key) =>
          key.service_account_id === url.searchParams.get("serviceAccountId"),
      );
      const later = pagedKeys && url.searchParams.get("cursor") === "next-key";
      await route.fulfill({
        json: {
          items: later ? laterKeys : owned,
          nextCursor: pagedKeys && !later ? "next-key" : null,
        },
      });
      return;
    }
    const values: Record<string, unknown> = {
      "/notifications": { items: [] },
      "/me": identity,
      "/users": { items: [user, ...extraUsers], nextCursor: null },
      [`/users/${userId}`]: {
        ...user,
        retention: [
          {
            key: "source_retention_hours",
            value: 168,
            hostValue: 168,
            override: null,
            minimum: 1,
            maximum: 168,
            unit: "hours",
            source: "default",
          },
          {
            key: "allow_project_artifact_pinning",
            value: 0,
            hostValue: 1,
            override: 0,
            minimum: 0,
            maximum: 1,
            unit: "flag",
            source: "user",
          },
        ],
        limits: [
          {
            ...storageSetting,
            source: "host",
            override: null,
            used: zeroUsage ? 0 : 1024,
            hostValue: storageSetting.fallback,
          },
          {
            key: "max_user_active_jobs",
            value: 3,
            hostValue: 20,
            override: 3,
            minimum: 1,
            maximum: 1000,
            source: "user",
            used: zeroUsage ? 0 : 4,
          },
        ],
      },
      "/users/user_other": {
        ...user,
        id: "user_other",
        role: "user",
        display_name: "Other user",
      },
      "/users/user_far": {
        ...user,
        id: "user_far",
        display_name: "次のページの所有者",
      },
      "/service-accounts": {
        items: [farOwner ? { ...account, owner_user_id: "user_far" } : account],
        nextCursor: "more",
      },
      [`/service-accounts/${requestedId}`]: laterAccount,
      "/api-keys": { items: keyRows, nextCursor: null },
      "/jobs": { items: [job], nextCursor: null },
      [`/jobs/${jobId}`]: jobState.current,
      [`/jobs/${retryId}`]: { ...job, id: retryId, retry_of_job_id: jobId },
      "/jobs/render-targets": { items: [] },
      "/tex-environment/state": {},
      "/tex-environment/images": {},
      "/tex-environment/languages": { items: [] },
      "/sources": {
        items: [
          {
            id: sourceId,
            status: "ready",
            size: 100,
            entrypoints: ["main.tex"],
            jobCount: 1,
          },
        ],
        nextCursor: null,
      },
      [`/sources/${sourceId}`]: {
        contentAccess,
        id: sourceId,
        status: "ready",
        size: sourceSize,
        sha256: "e".repeat(64),
        paths: ["main.tex"],
        entrypoints: ["main.tex"],
        jobs: [],
        deletable: false,
      },
      "/system/status": {
        revokedTicketKids,
        maintenance: "normal",
        worker: "running",
        writeEnabled: true,
        rendering: {
          state: "running",
          output: rendererOutputStatus({
            backend: "monitored",
            filesystem: "overlay",
            lastVerification: {
              result: "failed",
              source: "worker",
              at: "2026-11-28T00:00:00.000Z",
            },
            fallbackReason: "Output mount unavailable",
          }),
        },
        httpServices: {
          managed: true,
          services: [
            {
              service: "latex-renderer-web.service",
              state: "running",
              operational: true,
            },
            {
              service: "latex-renderer-api.service",
              state: "idle",
              operational: true,
            },
            {
              service: "latex-renderer-internal-api.service",
              state: "starting",
              operational: false,
            },
            {
              service: "latex-renderer-admin-api.service",
              state: "running",
              operational: true,
            },
            {
              service: "latex-renderer-remote-mcp.service",
              state: "unavailable",
              operational: false,
            },
          ],
        },
      },
      "/system/config": {
        items: [],
        effective: [
          queueSetting,
          storageSetting,
          sourceSetting,
          logSetting,
          ...projectSettings,
          resolveRuntimeSetting(
            "preview_max_pixels",
            { maxQueueLength: 32, maxUserStorageBytes: storageQuota },
            { value_json: "16000000" },
          ),
          {
            key: "max_user_active_jobs",
            value: 20,
            source: "default",
            fallback: 20,
            minimum: 1,
            maximum: 1000,
            unit: "jobs",
            environment: null,
          },
        ],
      },
      "/system/ticket-keys": { activeKid: "fixture", verificationKids },
      "/system/font-fetch-policy": initialFontPolicy,
      "/system/font-updates": {
        ...fontUpdateFixture(),
        fontsourcePaused: false,
      },
      "/backups/status": {
        nextRuns: {
          backup: "2030-01-01T02:27:43.000Z",
          verification: null,
          cleanup: "waiting",
        },
        backup: { active: "inactive", result: "success" },
        verification: { active: "failed", result: "timeout" },
        latestVerification: {
          archive: verifiedBackup,
          verifiedAt: "2026-11-27T03:00:00.000Z",
        },
      },
      "/audit-logs": {
        items: [],
        total: 0,
        page: 1,
        pageSize: 50,
        totalPages: 0,
      },
    };
    if (!(path in values)) {
      errors.push(`Unexpected API ${path}`);
      await route.abort();
      return;
    }
    await route.fulfill({ json: values[path] });
  });
  const path =
    kind === "accounts"
      ? "service-accounts"
      : kind === "keys"
        ? "api-keys"
        : kind === "audit"
          ? "audit-logs"
          : kind === "tex"
            ? "tex-environment"
            : kind;
  await routeConnectionCheck(page, origin);
  await routeWebFonts(page, origin);
  await page.goto(`${origin}/admin/${path}/${query}`);
  if (kind !== "docs") {
    await page.waitForFunction(
      () =>
        Boolean(
          document.querySelector("#updated")?.textContent ||
          document.querySelector("#error")?.textContent,
        ),
      undefined,
      { timeout: 5_000 },
    );
    await page.waitForFunction(
      () =>
        !document.querySelector("#backups-content") ||
        document.querySelector("#retention-result"),
    );
    if (kind === "settings")
      await page.locator("[data-config]").first().waitFor();
    expect(await page.locator("#error").textContent()).toBe(initialError);
    expect(errors).toEqual([]);
  }
  return {
    page,
    errors,
    mutations,
    ownerState,
    accountState,
    jobState,
    identity,
    keyResponse,
    keyRequests,
    laterKeys,
    retention,
    retentionStatus,
  };
}

it.each([false, true])(
  "previews and confirms backup retention, with immediate pruning failure=%s",
  async (failPrune) => {
    const { page, errors, mutations, retention } = await fixture("backups");
    retention.failPrune = failPrune;
    const summary = page.locator("#retention-summary");
    expect(await summary.textContent()).toContain("12時間ごと");
    expect(await summary.textContent()).toContain("977 KiB");
    const backups = page.locator("#backups-content");
    expect(await backups.innerText()).not.toMatch(/待機中|\.tar\.age| · /);
    expect(await backups.innerText()).not.toContain(
      messages("backupNotVerified"),
    );
    expect(await backups.innerText()).toContain(
      messages("backupVerifyTimeout"),
    );
    expect(await backups.innerText()).not.toContain(
      messages("backupCheckFailed"),
    );
    expect(await backups.innerText()).toContain(messages("nextBackup"));
    expect(await backups.innerText()).toContain("2030");
    expect(await backups.innerText()).not.toContain("2030-01-01T");
    expect(await backups.innerText()).toContain(messages("notScheduled"));
    expect(await backups.innerText()).toContain(messages("workWaiting"));
    expect(await backups.innerText()).not.toContain("状態を確認した日時");
    expect(await summary.innerText()).toContain("今の設定");
    expect(await summary.textContent()).not.toContain(".tar.age");
    expect(await summary.locator("dd").first().innerText()).toContain("2 KiB");
    expect(await summary.innerText()).not.toContain("別のバックアップ");
    expect(
      await summary
        .locator("dd")
        .nth(1)
        .locator("time")
        .getAttribute("datetime"),
    ).toBe("2026-11-27T03:00:00.000Z");
    expect(await summary.innerText()).toContain("バックアップを残す期間と量");
    expect(await summary.innerText()).toContain("前回の整理");
    expect(await page.locator("main .tz").allInnerTexts()).toEqual([
      "日時はUTC",
    ]);
    expect(await summary.innerText()).toContain("2026/11/27 03:00");
    expect(await summary.innerText()).not.toMatch(/UTC|\d{2}:\d{2}:\d{2}/);
    expect(await summary.innerText()).toContain(
      "1件のバックアップを削除しました。",
    );
    expect(await summary.innerText()).toContain(
      messages("retentionNoDeletions"),
    );
    expect(await summary.locator("thead th").count()).toBe(2);
    const review = summary
      .locator("section:has(.backup-limits)")
      .getByText(messages("retentionReview"), { exact: true });
    expect(await review.isVisible()).toBe(true);
    const rows = backups.locator("#stored-backups tbody tr");
    expect(
      await backups.locator("#stored-backups th").allTextContents(),
    ).toEqual([messages("created"), messages("size"), messages("status")]);
    expect(await rows.first().locator("td").last().textContent()).toBe(
      messages("unknown"),
    );
    expect(await rows.locator("details, button, code").count()).toBe(0);
    expect(await rows.nth(1).innerText()).toContain(
      messages("backupKeepVerified"),
    );
    expect(await rows.last().locator("td").nth(2).textContent()).toBe(
      messages("backupUnverified"),
    );
    await page.locator("#retention-edit").click();
    const form = page.locator("#retention-form");
    const age = form.locator('[name="maxAgeDays"]');
    const generations = form.locator('[name="maxGenerations"]');
    const bytes = form.locator('[name="maxTotalBytes"]');
    const previewButton = form.locator('button[type="submit"]');
    const preview = page.locator("#retention-preview");
    const confirmButton = page.locator("#retention-confirm");
    expect(await age.inputValue()).toBe("30");
    expect(await generations.inputValue()).toBe("30");
    expect(await bytes.inputValue()).toBe("60000");
    expect(await confirmButton.count()).toBe(0);

    await age.fill("1");
    await generations.fill("1");
    await bytes.fill("0");
    await previewButton.click();
    await preview.waitFor();
    expect(await preview.textContent()).not.toContain(olderBackup);
    expect(await preview.innerText()).not.toContain(".tar.age");
    expect(await preview.locator("details[open]").count()).toBe(0);
    const deletion = preview.locator("ul").first();
    expect(await deletion.locator("time").getAttribute("datetime")).toBe(
      "2026-11-26T02:15:00.000Z",
    );
    expect(await deletion.innerText()).toContain("2 KiB");
    expect(
      await preview
        .locator("time")
        .evaluateAll((nodes) =>
          nodes.map((node) => node.getAttribute("datetime")),
        ),
    ).toEqual([
      "2026-11-26T02:15:00.000Z",
      "2026-11-28T02:15:00.000Z",
      "2026-11-27T02:15:00.000Z",
    ]);
    expect(await preview.locator("details code").count()).toBe(0);
    expect(await preview.locator(".warning li").allTextContents()).toEqual([
      messages("retentionProtectedOverGenerations"),
      messages("retentionProtectedOverBytes"),
      messages("retentionProtectedOverAge"),
    ]);
    const dialog = page.locator("dialog[open]");
    expect(await dialog.textContent()).toContain("すぐに削除されます");
    expect(await confirmButton.getAttribute("class")).toContain("danger");
    await dialog.locator("[data-dialog-cancel]").click();
    await page.locator("dialog.admin-dialog").waitFor({ state: "detached" });
    expect(mutations).toEqual([]);
    await page.locator("#retention-edit").click();
    await age.fill("2");
    await generations.fill("1");
    await bytes.fill("0");
    await previewButton.click();
    await expect.poll(() => confirmButton.isEnabled()).toBe(true);
    expect(retention.previews).toEqual([
      { maxAgeDays: "1", maxGenerations: "1", maxTotalBytes: "0" },
      { maxAgeDays: "2", maxGenerations: "1", maxTotalBytes: "0" },
    ]);

    const reason = dialog.locator('[name="reason"]');
    const submit = dialog.locator('button[type="submit"]');
    await reason.fill("   ");
    await submit.click();
    await expect
      .poll(() => dialog.locator(".dialog-error").textContent())
      .toContain("理由を入力");
    expect(mutations).toEqual([]);
    await reason.fill("  容量制限のため  ");
    await submit.click();
    const result = page.locator("#retention-result");
    await expect
      .poll(() => result.textContent())
      .toContain(
        messages(
          failPrune
            ? "retentionSavedPruneFailed"
            : "retentionSavedPruneSucceeded",
        ),
      );
    expect(mutations).toEqual([
      {
        path: retentionPath,
        csrf: "fixture-csrf",
        body: JSON.stringify({
          maxAgeDays: 2,
          maxGenerations: 1,
          maxTotalBytes: 0,
          reason: "容量制限のため",
          previewToken,
        }),
      },
    ]);
    if (failPrune) {
      expect(await result.textContent()).toContain(
        "BACKUP_CONTROL_UNAVAILABLE",
      );
      const visible = await result.innerText();
      expect(visible).toContain(messages("retentionSavedPruneFailed"));
      expect(visible).toContain(messages("backupControlUnavailable"));
      expect(visible).not.toContain("BACKUP_CONTROL_UNAVAILABLE");
      const details = result.locator(".warning li details");
      expect(await details.locator("summary").innerText()).toBe(
        messages("technicalInformation"),
      );
      expect(await details.getAttribute("open")).toBeNull();
      expect(await details.locator("code").textContent()).toBe(
        "BACKUP_CONTROL_UNAVAILABLE",
      );
      const state = await page.locator("#backup-state").innerText();
      expect(state).not.toContain(messages("backupNotVerified"));
      expect(state).toContain(messages("backupVerifyTimeout"));
    } else {
      expect(await result.textContent()).not.toContain(
        messages("backupControlUnavailable"),
      );
      expect(await result.textContent()).toContain(
        "1件のバックアップを削除しました。",
      );
    }
    expect(await result.textContent()).not.toContain(".tar.age");
    const limits = summary.locator("section:has(.backup-limits)");
    const reasons = [
      messages("retentionProtectedOverGenerations"),
      messages("retentionProtectedOverBytes"),
      messages("retentionProtectedOverAge"),
    ];
    await expect
      .poll(() =>
        limits
          .locator("div:has(> .backup-limits) + div .warning li")
          .allTextContents(),
      )
      .toEqual(reasons);
    const resultBottom = await result.evaluate(
      (el) => el.getBoundingClientRect().bottom,
    );
    const statusTop = await page
      .locator("#backup-state")
      .evaluate((el) => el.getBoundingClientRect().top);
    expect(statusTop).toBeGreaterThan(resultBottom);
    expect(await summary.locator(".warning ul").count()).toBe(1);
    expect(await summary.locator(".warning").count()).toBe(failPrune ? 2 : 1);
    expect(await summary.locator(".warning li").allTextContents()).toEqual(
      reasons,
    );
    expect(await result.locator(".warning li").count()).toBe(failPrune ? 1 : 0);
    const record = failPrune ? limits : result;
    const run = record.locator("p.small span");
    expect(await run.locator("time").getAttribute("datetime")).toBe(
      failPrune ? "2026-11-27T02:22:00.000Z" : "2026-11-28T09:00:00.000Z",
    );
    expect(await run.innerText()).toBe(
      `前回の整理：${failPrune ? "2026/11/27 02:22" : "2026/11/28 09:00"}に完了。\n1件のバックアップを削除しました。`,
    );
    expect(
      (await backups.innerText()).match(/1件のバックアップを削除しました。/g),
    ).toHaveLength(1);
    expect((await backups.innerText()).match(/前回の整理：/g)).toHaveLength(1);
    expect(
      await backups
        .getByText(messages("deletedBackups"), { exact: true })
        .count(),
    ).toBe(1);
    const deleted = record
      .locator("details")
      .filter({ hasText: messages("deletedBackups") });
    expect(await deleted.getAttribute("open")).toBeNull();
    expect(await deleted.locator("li time").getAttribute("datetime")).toBe(
      failPrune ? "2026-11-25T02:15:00.000Z" : "2026-11-26T02:15:00.000Z",
    );
    expect(await review.isVisible()).toBe(failPrune);
    if (failPrune) {
      for (const alerts of [
        result.locator(".notice"),
        summary.locator(".warning"),
      ]) {
        const bottom = await alerts
          .first()
          .evaluate((el) => el.getBoundingClientRect().bottom);
        const top = await alerts
          .last()
          .evaluate((el) => el.getBoundingClientRect().top);
        expect(top).toBeGreaterThan(bottom);
      }
    }
    expect(await summary.count()).toBe(1);
    expect(
      await summary.locator("[data-retention-policy]").allTextContents(),
    ).toEqual(["2", "1", "0 B"]);
    expect(await summary.locator("thead th").count()).toBe(3);
    expect(await rows.count()).toBe(failPrune ? 3 : 2);
    if (failPrune) {
      expect(await summary.innerText()).toContain("1件（合計2 KiB）");
      expect(
        await summary.locator("ul.attributes li time").getAttribute("datetime"),
      ).toBe("2026-11-26T02:15:00.000Z");
    } else {
      expect(await summary.innerText()).toContain(
        messages("retentionNoDeletions"),
      );
    }
    expect(await confirmButton.count()).toBe(0);
    if (!failPrune) {
      await page.reload();
      await page.locator("#retention-edit").click();
      expect(await age.inputValue()).toBe("2");
      expect(await generations.inputValue()).toBe("1");
      expect(await bytes.inputValue()).toBe("0");
    }
    expect(errors).toEqual([]);
  },
);

async function saveBackupLimits(page: Page, failed = false) {
  await page.locator("#retention-edit").click();
  const form = page.locator("#retention-form");
  await form.locator('[name="maxAgeDays"]').fill("2");
  await form.locator('[name="maxGenerations"]').fill("1");
  await form.locator('[name="maxTotalBytes"]').fill("0");
  await form.locator('button[type="submit"]').click();
  await page.locator('dialog[open] [name="reason"]').fill("容量制限のため");
  await page.locator("#retention-confirm").click();
  await page
    .locator("#retention-result")
    .getByText(
      messages(
        failed ? "retentionSavedPruneFailed" : "retentionSavedPruneSucceeded",
      ),
    )
    .waitFor();
}

async function returnToBackups(page: Page) {
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
}

it("keeps the saved cleanup through a delayed, failed and then deferred retention read", async () => {
  const { page, retentionStatus, errors } = await fixture("backups");
  const read = holdResponse();
  await page.route(origin + retentionPath, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    await read.pending;
    await route.fulfill({ status: 503, json: {} });
  });
  const result = page.locator("#retention-result");
  const summary = page.locator("#retention-summary");
  const savedWarnings = result.locator(".warning li");
  const planWarnings = summary.locator(".warning li");
  const generations = messages("retentionProtectedOverGenerations");
  const bytes = messages("retentionProtectedOverBytes");
  const age = messages("retentionProtectedOverAge");
  await saveBackupLimits(page);
  expect(await savedWarnings.allTextContents()).toEqual([
    generations,
    bytes,
    age,
  ]);
  read.release();
  await page.locator(".livebar.stale").waitFor({ state: "attached" });
  expect(await savedWarnings.allTextContents()).toEqual([
    generations,
    bytes,
    age,
  ]);
  expect(await result.locator("details time").getAttribute("datetime")).toBe(
    "2026-11-26T02:15:00.000Z",
  );
  await page.unroute(origin + retentionPath);
  await returnToBackups(page);
  await expect.poll(() => savedWarnings.count()).toBe(0);
  expect(await planWarnings.allTextContents()).toEqual([
    generations,
    bytes,
    age,
  ]);

  // The selected first reason cannot be patched until selection leaves it.
  await planWarnings
    .first()
    .evaluate((el) => document.getSelection()?.selectAllChildren(el));
  const unknown = "<i>RUN_ONLY</i>";
  retentionStatus.lastRun = {
    ...retentionStatus.lastRun,
    warnings: [unknown, "PROTECTED_OVER_BYTES"],
  };
  retentionStatus.plan = {
    ...retentionStatus.plan,
    warnings: ["PROTECTED_OVER_BYTES", "PLAN_ONLY"],
  };
  await returnToBackups(page);
  await expect
    .poll(() => savedWarnings.allTextContents())
    .toEqual([generations, bytes, age, unknown]);
  expect(await planWarnings.allTextContents()).toEqual([
    generations,
    "PLAN_ONLY",
  ]);
  expect(await result.locator("i").count()).toBe(0);
  await page.evaluate(() => document.getSelection()?.removeAllRanges());
  await returnToBackups(page);
  await expect
    .poll(() => savedWarnings.allTextContents())
    .toEqual([generations, age, unknown]);
  expect(await planWarnings.allTextContents()).toEqual([bytes, "PLAN_ONLY"]);
  expect(await summary.getByText(messages("deletedBackups")).count()).toBe(0);

  retentionStatus.plan = { ...retentionStatus.plan, warnings: [] };
  retentionStatus.lastRun.warnings = [];
  await returnToBackups(page);
  await expect
    .poll(() => savedWarnings.allTextContents())
    .toEqual([generations, bytes, age]);
  expect(await planWarnings.count()).toBe(0);
  expect(errors).toEqual([]);
});

it("keeps separate cleanup records when deletion evidence or timestamps differ or are missing", async () => {
  const { page, retentionStatus, errors } = await fixture("backups");
  await saveBackupLimits(page);
  const result = page.locator("#retention-result");
  const summary = page.locator("#retention-summary");
  await expect.poll(() => result.locator(".warning li").count()).toBe(0);
  const saved = retentionStatus.lastRun;
  for (const run of [
    {
      ...saved,
      deleted: [previouslyDeletedBackup],
      warnings: ["OTHER_ARCHIVE"],
    },
    { ...saved, at: "2026-11-29T09:00:00.000Z", warnings: ["OTHER_TIME"] },
    {
      status: saved.status,
      deleted: saved.deleted,
      warnings: ["MISSING_TIME"],
    },
  ]) {
    retentionStatus.lastRun = run;
    await returnToBackups(page);
    await summary.getByText(run.warnings.join(), { exact: true }).waitFor();
    expect(await summary.locator("details time").getAttribute("datetime")).toBe(
      run.deleted[0] === olderBackup
        ? "2026-11-26T02:15:00.000Z"
        : "2026-11-25T02:15:00.000Z",
    );
    expect(await result.locator("details time").getAttribute("datetime")).toBe(
      "2026-11-26T02:15:00.000Z",
    );
    expect(
      await page.getByText(messages("deletedBackups"), { exact: true }).count(),
    ).toBe(2);
  }
  expect(errors).toEqual([]);
});

it("does not merge two failed cleanups without timestamps", async () => {
  const { page, retention, retentionStatus, errors } = await fixture("backups");
  retention.failPrune = true;
  retentionStatus.lastRun = {
    status: "failed",
    deleted: [],
    warnings: ["EARLIER_FAILURE"],
  };
  await saveBackupLimits(page, true);
  const summary = page.locator("#retention-summary");
  await summary.getByText("EARLIER_FAILURE", { exact: true }).waitFor();
  expect(await summary.innerText()).toContain(
    messages("retentionNoDeletedArchives"),
  );
  expect(await page.locator("#retention-result").innerText()).toContain(
    messages("backupControlUnavailable"),
  );
  expect(errors).toEqual([]);
});

it.each([false, true])(
  "selects an owner beyond the first page without silently changing it after search: disabled=%s",
  async (disabled) => {
    const { page, errors, mutations, ownerState } = await fixture("accounts", {
      pagedOwners: true,
    });
    await page.locator("#account-create").click();
    const select = page.locator('[name="ownerUserId"]');
    expect(await select.inputValue()).toBe("");
    expect(await select.locator("option").count()).toBe(51);
    await page.locator("[data-owner-next]").click();
    await expect.poll(() => select.locator("option").count()).toBe(2);
    await select.selectOption("user_last");
    await page.locator("[data-owner-query]").fill("no matching user");
    await page.locator("[data-owner-search]").click();
    await expect
      .poll(() => page.locator("[data-owner-error]").textContent())
      .toContain("有効なユーザーはいません");
    expect(await select.inputValue()).toBe("user_last");
    await page.locator('dialog [name="name"]').fill("ページ外の所有者用");
    ownerState.disabled = disabled;
    await page.locator('dialog button[type="submit"]').click();
    if (disabled) {
      await expect
        .poll(() => page.locator(".dialog-error").textContent())
        .toContain("有効な所有者");
      expect(mutations).toEqual([]);
    } else {
      await page.waitForFunction(() => !document.querySelector("dialog form"));
      await page.waitForFunction(() =>
        Boolean(document.querySelector("#success")?.textContent),
      );
      expect(mutations[0]?.path).toBe("/admin/api/v1/service-accounts");
      expect(mutations[0]?.csrf).toBe("fixture-csrf");
      expect(JSON.parse(mutations[0]?.body ?? "{}")).toMatchObject({
        ownerUserId: "user_last",
      });
    }
    expect(errors).toEqual([]);
  },
);

async function expectPngValuesToFit(page: Page) {
  const values = page.getByText("16000000 px", { exact: true });
  expect(await values.count()).toBe(2);
  expect(
    await values.evaluateAll((nodes) =>
      nodes.every((node) => {
        const range = document.createRange();
        range.selectNodeContents(node);
        const rect = range.getBoundingClientRect();
        const cell = node.closest("td")?.getBoundingClientRect();
        return (
          range.getClientRects().length === 1 &&
          cell &&
          rect.left >= cell.left - 1 &&
          rect.right <= cell.right + 1
        );
      }),
    ),
  ).toBe(true);
}

const adminLinks = [
  "/admin/",
  "/admin/notifications/",
  "/admin/jobs/",
  "/admin/sources/",
  "/admin/users/",
  "/admin/service-accounts/",
  "/admin/api-keys/",
  "/admin/tex-environment/",
  "/admin/fonts/",
  "/admin/updates/",
  "/admin/system/",
  "/admin/settings/",
  "/admin/backups/",
  "/admin/audit-logs/",
  "/admin/docs/",
];
const adminMenus = [".side-nav", "nav.phone"];

it.each([
  "dashboard",
  "users",
  "accounts",
  "keys",
  "jobs",
  "sources",
  "fonts",
  "system",
  "settings",
  "backups",
  "audit",
  "docs",
])(
  "keeps %s controls usable on phones, tablets, desktop and 200 percent layout zoom",
  async (kind) => {
    const { page, errors } = await fixture(kind);
    if (kind === "docs") await page.locator(".top .menu > summary").waitFor();
    if (kind !== "docs")
      await page.waitForFunction(() =>
        Boolean(document.querySelector("#updated")?.textContent),
      );
    if (kind === "fonts")
      await page.locator("#font-shared .row-options > summary").waitFor();
    if (kind === "system") {
      expect(
        await page
          .getByText("待機中（アクセス時に起動）", { exact: true })
          .count(),
      ).toBe(1);
      expect(await page.getByText("利用不可", { exact: true }).count()).toBe(1);
      for (const href of ["/admin/settings/", "/admin/backups/"]) {
        expect(await page.locator(`#content a[href="${href}"]`).count()).toBe(
          0,
        );
        for (const menu of [".side-nav", ".phone"]) {
          expect(
            await page
              .locator(`nav${menu} a[href="${href}"]:not([hidden])`)
              .count(),
          ).toBe(1);
        }
      }
      expect(await page.locator("#backups-content").count()).toBe(0);
    }
    for (const width of [320, 390, 768, 960, 1200]) {
      await page.setViewportSize({ width, height: 900 });
      if (kind === "settings") {
        await expectPngValuesToFit(page);
      }
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      for (const menu of adminMenus) {
        const links = page.locator(menu + " a");
        expect(
          await links.evaluateAll((nodes) =>
            nodes.map((node) => node.getAttribute("href")),
          ),
        ).toEqual(adminLinks);
        expect(
          await page.locator(menu + " a[data-owner-only]").getAttribute("href"),
        ).toBe("/admin/backups/");
        if (kind !== "docs")
          expect(await page.locator(menu + " a[hidden]").count()).toBe(0);
      }
      expect(await page.locator('a[href^="/admin/render"]').count()).toBe(0);
      expect(await page.locator('.top a.not-phone[href="/app/"]').count()).toBe(
        1,
      );
      expect(
        await page.locator('.top .menu a.item[href="/app/"]').count(),
      ).toBe(1);
      expect(await page.locator(".side-nav").isVisible()).toBe(width > 1100);
      if (kind === "system" && width > 1100) {
        for (const href of ["/admin/settings/", "/admin/backups/"])
          expect(
            await page.locator(`.side-nav a[href="${href}"]`).isVisible(),
          ).toBe(true);
      }
      expect(await page.locator(".top summary > .only-phone").isVisible()).toBe(
        width <= 1100,
      );
    }
    if (kind === "settings") {
      const headings = await page
        .locator(".list.set th:nth-child(4)")
        .evaluateAll((cells) =>
          cells.map((cell) => {
            const range = document.createRange();
            range.selectNodeContents(cell);
            return {
              left: Math.round(cell.getBoundingClientRect().left),
              lines: new Set(
                Array.from(range.getClientRects(), (rect) => rect.top),
              ).size,
            };
          }),
        );
      expect(headings.length).toBeGreaterThan(1);
      expect(new Set(headings.map(({ left }) => left)).size).toBe(1);
      expect(headings.every(({ lines }) => lines === 1)).toBe(true);
    }
    if (kind === "backups") {
      const edges = await page
        .locator("#backups-content table:has(th.r)")
        .first()
        .evaluate((table) =>
          Array.from(table.querySelectorAll("th.r,td.r"), (cell) => {
            const range = document.createRange();
            range.selectNodeContents(cell);
            return Math.round(range.getBoundingClientRect().right);
          }),
        );
      expect(edges.length).toBeGreaterThan(1);
      expect(new Set(edges).size).toBe(1);
    }
    await page.evaluate(() => {
      document.documentElement.style.zoom = "2";
    });
    if (kind === "settings") {
      await expectPngValuesToFit(page);
      const outside = await page
        .locator(".list.set :is(td, [data-config])")
        .evaluateAll((elements) =>
          elements.flatMap((element) => {
            const row = element.closest("tr");
            const bounds = row?.getBoundingClientRect();
            const { left, right, width, height } =
              element.getBoundingClientRect();
            if (
              bounds &&
              width > 0 &&
              height > 0 &&
              left >= Math.max(0, bounds.left) - 1 &&
              right <= Math.min(innerWidth, bounds.right) + 1
            )
              return [];
            return [
              {
                key: row
                  ?.querySelector("[data-config]")
                  ?.getAttribute("data-config"),
                cell: element.getAttribute("class") ?? "",
                left,
                right,
                width,
                height,
                viewport: innerWidth,
              },
            ];
          }),
        );
      expect(outside).toEqual([]);
    }
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    if (kind === "settings") {
      const edit = page.locator(`[data-config="preview_max_pixels"]`);
      expect(await edit.isVisible()).toBe(true);
      await edit.click();
      expect(
        await page
          .getByRole("dialog")
          .locator(`input[name="value"]`)
          .inputValue(),
      ).toBe("16000000");
    }
    if (kind === "jobs") {
      const row = page.locator(`.list.jobs [data-row="${jobId}"]`);
      expect(await row.locator(".main a").isVisible()).toBe(true);
      const select = row.locator("[data-select]");
      expect(await select.isVisible()).toBe(true);
      await select.press("Space");
      expect(await select.isChecked()).toBe(true);
      const actions = row.locator(".row-options summary");
      expect(await actions.isVisible()).toBe(true);
      await actions.press("Enter");
      const openMenu = row.locator(".row-options[open]");
      await openMenu.waitFor();
      await page.keyboard.press("Escape");
      await openMenu.waitFor({ state: "hidden" });
      expect(
        await actions.evaluate((el) => document.activeElement === el),
      ).toBe(true);
    }
    expect(await page.locator(".eyebrow").count()).toBe(0);
    expect(errors).toEqual([]);
  },
);

it("loads backup controls serially and recovers on return", async () => {
  const { page, errors } = await fixture("backups");
  const calls: string[] = [];
  let release: (() => void) | undefined;
  await page.route("**/admin/api/v1/backups/**", async (route) => {
    calls.push(new URL(route.request().url()).pathname.split("/").at(-1) ?? "");
    await new Promise<void>((resolve) => (release = resolve));
    await route.fulfill({
      status: 503,
      json: { error: { code: "BACKUP_CONTROL_UNAVAILABLE", message: "x" } },
    });
  });
  expect(await page.locator("#refresh").isHidden()).toBe(true);
  const backups = page.locator("#backups-content");
  await page.reload();
  await expect.poll(() => calls).toEqual(["status"]);
  expect(await backups.textContent()).toBe(messages("loading"));
  expect(await page.locator("[data-config]").count()).toBe(0);
  release?.();
  await expect.poll(() => calls).toEqual(["status", "retention"]);
  release?.();
  await expect.poll(() => backups.locator(".warning").count()).toBe(2);

  await page.unroute("**/admin/api/v1/backups/**");
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await page.getByRole("button", { name: "バックアップを作成" }).waitFor();
  await page.locator("#retention-edit").waitFor();
  expect(errors.filter((error) => !error.includes("503"))).toEqual([]);
});

it.each(["system", "settings", "backups", "fonts"])(
  "limits %s to the signed-in administrator's permissions",
  async (kind) => {
    const { page, errors, identity, mutations } = await fixture(kind);
    identity.role = "admin";
    const reads: string[] = [];
    page.on("request", (req) => {
      if (
        /^\/admin\/api\/v1\/(?:backups\/|system\/ticket-keys)/.test(
          new URL(req.url()).pathname,
        )
      )
        reads.push(req.url());
    });
    await page.reload();
    await page.waitForFunction(() =>
      Boolean(document.querySelector("#updated")?.textContent),
    );
    expect(await page.locator("[data-owner-only]:not([hidden])").count()).toBe(
      0,
    );
    for (const menu of adminMenus) {
      expect(
        await page
          .locator(menu + " a:not([hidden])")
          .evaluateAll((nodes) =>
            nodes.map((node) => node.getAttribute("href")),
          ),
      ).toEqual(adminLinks.filter((path) => path !== "/admin/backups/"));
      if (kind === "fonts")
        expect(
          await page
            .locator(menu + ' a[aria-current="page"]')
            .getAttribute("href"),
        ).toBe("/admin/fonts/");
    }
    if (kind === "fonts")
      await page.locator("#font-shared .row-options > summary").waitFor();
    expect(await page.locator("#backups-content").count()).toBe(0);
    if (kind === "backups")
      expect(await page.locator("#content").textContent()).toContain(
        messages("ownerBackups"),
      );
    if (kind === "system")
      expect(await page.locator("[data-maint]").count()).toBeGreaterThan(0);
    if (kind === "settings")
      await page.locator("#content table").first().waitFor();
    expect(reads).toEqual([]);
    expect(mutations).toEqual([]);
    expect(errors).toEqual([]);
  },
);
for (const locale of ["ja", "en"] as const) {
  it.each(["keys", "system"])(
    `fits the %s expiry in the ${locale} dialog`,
    async (kind) => {
      const { page, mutations } = await fixture(kind, {
        locale,
        verificationKids: ["old"],
      });
      await page.setViewportSize({ width: 320, height: 844 });
      await page
        .locator(kind === "keys" ? "#key-create" : "#ticket-revoke")
        .click();
      const dialog = page.locator("dialog[open]");
      const expiry = dialog.locator('input[name="expiresAt"]');
      for (const width of [320, 390, 1280]) {
        await page.setViewportSize({ width, height: 844 });
        await expiry.fill("2030-12-31T23:59");
        await expiry.scrollIntoViewIfNeeded();
        expect(await expiry.inputValue()).toBe("2030-12-31T23:59");
        await checkTextReflow(dialog);
        expect(
          await expiry.evaluate((input) => {
            const label = input.closest("label")?.getBoundingClientRect();
            if (!label) return false;
            const box = input.getBoundingClientRect();
            return (
              box.left >= label.left &&
              box.right <= label.right &&
              input.scrollWidth <= input.clientWidth
            );
          }),
          String(width),
        ).toBe(true);
      }
      expect(mutations).toEqual([]);
    },
  );
}

it.each([
  { verificationKids: [], revokedTicketKids: [], shown: false, button: false },
  {
    verificationKids: ["fixture"],
    revokedTicketKids: [],
    shown: false,
    button: false,
  },
  {
    verificationKids: ["old"],
    revokedTicketKids: [],
    shown: true,
    button: true,
  },
  {
    verificationKids: [],
    revokedTicketKids: ["old"],
    shown: true,
    button: false,
  },
  {
    verificationKids: ["old"],
    revokedTicketKids: ["old"],
    shown: true,
    button: false,
  },
])("shows only relevant ticket controls %j", async (options) => {
  const { page, identity } = await fixture("system", options);
  const row = page
    .locator("#operate")
    .getByText(messages("signingKeyRevocation"), { exact: true });
  await page.locator("[data-maint]").first().waitFor();
  expect(await row.count()).toBe(Number(options.shown));
  expect(await page.locator("#ticket-revoke").count()).toBe(
    Number(options.button),
  );
  const active = page
    .locator("#operate dt")
    .filter({ hasText: messages("activeSigningKey") });
  if (options.shown) {
    expect(
      await active.evaluate((node) => node.nextElementSibling?.textContent),
    ).toBe("fixture");
    if (options.revokedTicketKids.length) {
      expect(
        await active.locator("..").locator("dd").allTextContents(),
      ).toEqual(["fixture", ...options.revokedTicketKids]);
    }
    expect(
      await page.locator("#operate p").allTextContents(),
    ).not.toContainEqual(expect.stringContaining("fixture"));
  }
  if (options.button) {
    expect(
      await page
        .locator('time[datetime="2026-11-28T00:00:00.000Z"]')
        .textContent(),
    ).toBe("2026/11/28 00:00");
    await page.locator("#ticket-revoke").click();
    expect(await page.locator("dialog[open] .tz").allInnerTexts()).toEqual([
      "日時はUTC",
    ]);
    expect(
      await page
        .locator('dialog[open] input[type="datetime-local"]')
        .inputValue(),
    ).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
    expect(await page.locator("dialog[open] dd").first().textContent()).toBe(
      "fixture",
    );
    expect(
      await page.locator('dialog[open] option[value="fixture"]').count(),
    ).toBe(0);
    await page.keyboard.press("Escape");
  }
  identity.role = "admin";
  await page.reload();
  await page.locator("[data-maint]").first().waitFor();
  expect(await row.count()).toBe(0);
  expect(await active.count()).toBe(0);
});
it("confirms worker changes without waiting on backups", async () => {
  const { page, errors } = await fixture("system");
  let reads = 0;
  await page.route("**/admin/api/v1/backups/**", async (route) => {
    reads++;
    await route.fallback();
  });
  await page.locator('[data-worker="pause"]').click();
  await page.locator('dialog button[type="submit"]').click();
  await expect
    .poll(() => page.locator("#success").textContent())
    .toBe("ワーカー状態を変更しました。");
  expect(reads).toBe(0);
  expect(errors).toEqual([]);
});

it.each([401, 403])(
  "keeps a settings draft when a return to the tab gets HTTP %i",
  async (status) => {
    const { page, mutations } = await fixture("settings");
    await page.locator('[data-config="max_queue_length"]').click();
    const dialog = page.locator("dialog[open]");
    const value = dialog.locator("[name=value]");
    await value.fill("10");
    await page.route(
      "**/admin/api/v1/system/config",
      (route) => route.fulfill({ status, json: {} }),
      { times: 1 },
    );
    await page.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange")),
    );
    await dialog.locator(".livebar.stale").waitFor();
    expect(await value.inputValue()).toBe("10");
    expect(
      await value.evaluate((node) => document.activeElement === node),
    ).toBe(true);
    const submit = dialog.locator("[type=submit]");
    expect(await submit.isDisabled()).toBe(true);
    if (status === 401) {
      expect(await dialog.locator(".livebar a").getAttribute("target")).toBe(
        "_blank",
      );
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expect.poll(() => submit.isEnabled()).toBe(true);
      expect(await value.inputValue()).toBe("10");
    } else {
      expect(await dialog.textContent()).toContain(
        messages("managementDenied"),
      );
    }
    expect(mutations).toEqual([]);
  },
);

it.each([
  ["allow_project_artifact_pinning", "allow", "deny", 0],
  ["project_output_mode", "final", "individual", 3],
] as const)(
  "explains %s on mobile and saves its numeric value",
  async (key, current, choice, value) => {
    const { page, errors, mutations } = await fixture("settings", {
      locale: "en",
    });
    await page.setViewportSize({ width: 320, height: 800 });
    await page
      .getByText("Allow users to keep conversion results without expiry", {
        exact: true,
      })
      .waitFor();
    await page.locator(`[data-config="${key}"]`).click();
    const dialog = page.getByRole("dialog");
    expect(await dialog.innerText()).toContain(
      "If server or user settings block indefinite storage, new projects start with timed results regardless of the default. Existing holds remain.",
    );
    const select = dialog.locator("select[name=value]");
    expect(await select.getAttribute("aria-describedby")).toBe(
      "project-pinning-help",
    );
    expect(await select.inputValue()).toBe(current);
    await select.selectOption(choice);
    expect(
      await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await dialog.locator("[name=reason]").fill("Policy");
    await dialog.locator("[type=submit]").click();
    await expect.poll(() => mutations.length).toBe(1);
    expect(JSON.parse(mutations[0]?.body ?? "{}")).toEqual({
      key,
      value,
      reason: "Policy",
    });
    expect(errors).toEqual([]);
  },
);

it.each(["settings", "users"])(
  "keeps German pinning words intact in the %s dialog at 320px",
  async (kind) => {
    const { page, errors } = await fixture(kind, { locale: "de" });
    await page.setViewportSize({ width: 320, height: 844 });
    const key = "allow_project_artifact_pinning";
    if (kind === "users") {
      await page.locator(`[data-row="${userId}"] summary`).click();
      await page.locator("[data-u-limits]").click();
      await page.locator(`[data-limit-edit="${key}"]`).click();
    } else {
      await page.locator(`[data-config="${key}"]`).click();
    }
    const heading = page.getByRole("dialog").locator(".dialog-heading h2");
    expect(await heading.textContent()).toBe(
      adminLabels("de")("pinningSetting"),
    );
    expect(
      await heading.evaluate(async (el) => {
        await document.fonts.ready;
        const text = el.firstChild;
        if (!(text instanceof Text)) throw new Error("Missing heading");
        return Array.from(text.data.matchAll(/\S+/gu), (word) => {
          const range = document.createRange();
          range.setStart(text, word.index);
          range.setEnd(text, word.index + word[0].length);
          return range.getClientRects().length === 1 ? "" : word[0];
        }).filter(Boolean);
      }),
    ).toEqual([]);
    expect(errors).toEqual([]);
  },
);

it.each(["settings", "users"])(
  "keeps the permission explanation on %s reset",
  async (kind) => {
    const { page, errors, mutations } = await fixture(kind);
    await page.setViewportSize({ width: 320, height: 800 });
    const key = "allow_project_artifact_pinning";
    if (kind === "users") {
      await page.locator(`[data-row="${userId}"] summary`).click();
      await page.locator("[data-u-limits]").click();
      await page.locator(`[data-limit-reset="${key}"]`).click();
    } else {
      await page.locator(`[data-config="${key}"]`).click();
      await page.locator("[data-config-reset]").click();
    }
    const dialog = page.getByRole("dialog");
    await dialog
      .getByText(messages("projectPinningHelp"), { exact: true })
      .waitFor();
    expect(await dialog.innerText()).toContain(
      "変換結果を期限なしで保存することを許可",
    );
    expect(
      await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    expect(mutations).toEqual([]);
    expect(errors).toEqual([]);
  },
);

it("keeps the input and blocks a stale settings edit after another change", async () => {
  const { page, mutations } = await fixture("settings");
  await page.locator('[data-config="max_queue_length"]').click();
  const dialog = page.locator("dialog[open]");
  const reason = dialog.locator("[name=reason]");
  await reason.fill("Adjust the queue");
  await page.route("**/admin/api/v1/system/config", (route) =>
    route.fulfill({
      json: {
        effective: [
          {
            key: "max_queue_length",
            value: 25,
            fallback: 32,
            minimum: 2,
            maximum: 345,
            unit: "jobs",
            source: "database",
          },
        ],
      },
    }),
  );
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await dialog.getByText(messages("managementChanged")).waitFor();
  expect(await reason.inputValue()).toBe("Adjust the queue");
  expect(await dialog.locator("[type=submit]").isDisabled()).toBe(true);
  await page.keyboard.press("Enter");
  expect(mutations).toEqual([]);
});

it("keeps the emergency stop separate from worker controls", async () => {
  const { page, mutations } = await fixture("system");
  const maintenance = page.locator('.ops li:has([data-maint="lockdown"])');
  await maintenance.waitFor();
  expect(await maintenance.locator("dt").allTextContents()).toEqual([
    messages("readOnly"),
    messages("emergencyLockdown"),
  ]);
  await maintenance.locator('[data-maint="lockdown"]').click();
  const dialog = page.locator("dialog[open]");
  await dialog.getByText(messages("stopAllUse")).waitFor();
  expect(await dialog.locator("h2").innerText()).toBe(
    messages("startEmergencyLockdown"),
  );
  expect(
    await dialog.locator("[name=reason]").getAttribute("required"),
  ).not.toBeNull();
  await dialog.locator("[name=reason]").fill("Pause intake");
  await dialog.locator("[type=submit]").click();
  await dialog.waitFor({ state: "hidden" });
  expect(mutations.map((m) => m.path)).toEqual([
    "/admin/api/v1/system/maintenance/enable",
  ]);
  expect(JSON.parse(mutations[0]?.body ?? "{}")).toEqual({
    mode: "lockdown",
    reason: "Pause intake",
  });
});

it("holds new audit rows while a filter is being edited and keeps the raw action", async () => {
  const { page } = await fixture("audit");
  await page.locator("#audit-prev").waitFor();
  const filter = page.locator("#audit-filter [name=action]");
  await filter.selectOption("render.failed");
  await filter.focus();
  await page.route("**/admin/api/v1/audit-logs?*", (route) =>
    route.fulfill({
      json: {
        items: [
          {
            id: "entry",
            actor_type: "user",
            actor_id: "test",
            target_type: "job",
            target_id: "job1",
            action: "render.failed",
            result: "failure",
            created_at: "2026-12-25T00:00:00Z",
          },
        ],
        page: 1,
        pageSize: 50,
        total: 1,
        totalPages: 1,
      },
    }),
  );
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  const show = page.locator("#audit-new button");
  await show.waitFor();
  expect(await filter.inputValue()).toBe("render.failed");
  expect(await page.locator("#audit-table tr").count()).toBe(0);
  await show.click();
  const row = page.locator("#audit-table tbody tr");
  expect(await row.textContent()).toContain(
    auditLabels("ja", []).actions["render.failed"] ?? "missing",
  );
  expect(await row.textContent()).not.toContain("render.failed");
  expect(await row.locator(".when").innerText()).toBe("2026/12/25 00:00:00");
  expect(await page.locator("main .tz").allInnerTexts()).toEqual(["日時はUTC"]);
  await row.locator("summary").click();
  await row.locator("[data-log]").click();
  await page.locator("dialog details summary").click();
  expect(await page.locator("dialog pre").textContent()).toContain("job1");
  expect(await page.locator("dialog pre").textContent()).toContain(
    "render.failed",
  );
});

it.each([320, 1200])(
  "shows named audit operations and both times at %i px",
  async (width) => {
    const { page, errors } = await fixture("audit");
    await page.setViewportSize({ width, height: 900 });
    const item = {
      id: "request",
      actor_type: "admin_key",
      actor_id: "key",
      actor_name: "Deploy",
      action: "application_update.apply_requested",
      target_type: "application_update",
      target_id: "updop_test",
      target_name: "updop_test",
      created_at: "2026-12-24T10:00:00Z",
      result: "requested",
      outcome: "succeeded",
      completion: {
        id: "final",
        result: "succeeded",
        created_at: "2026-12-24T10:10:00Z",
        metadata_json: JSON.stringify({
          fromVersion: "1.9.0",
          toVersion: "1.10.0",
        }),
      },
    };
    await page.route("**/admin/api/v1/audit-logs?*", (route) =>
      route.fulfill({
        json: { items: [item], page: 1, total: 1, totalPages: 1, pageSize: 50 },
      }),
    );
    await page.reload();
    const row = page.locator("#audit-table tbody tr");
    await row.waitFor();
    expect(await row.innerText()).toContain("Deploy");
    expect(await row.innerText()).toContain("v1.9.0 → v1.10.0");
    expect(await row.innerText()).toContain("成功");
    expect(await row.innerText()).not.toContain(item.action);
    expect(await page.locator("select[name=outcome] option").count()).toBe(5);
    expect(
      await page
        .locator('select[name=action] option[value="render.queued"]')
        .textContent(),
    ).toBe("変換を受け付けました");
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
    await row.locator("summary").click();
    await row.locator("[data-log]").click();
    await page.locator("dialog details summary").click();
    const json = await page.locator("dialog pre").textContent();
    expect(json).toContain(item.created_at);
    expect(json).toContain(item.completion.created_at);
    expect(await page.locator("dialog .tz").allInnerTexts()).toEqual([
      "日時はUTC",
    ]);
    expect(await page.locator("dialog time").allInnerTexts()).toEqual([
      "2026/12/24 10:00:00",
      "2026/12/24 10:10:00",
    ]);
    expect(errors).toEqual([]);
  },
);

it("translates audit types and escapes unknown ones", async () => {
  const { page, errors } = await fixture("audit");
  const types = [
    ["admin_key", "application_update"],
    ["local", "ticket_key"],
    ["<b>new</b>", "future_type"],
    ["local", "system_setting", "server_branding"],
    ["local", "system_setting", "max_queue_length"],
  ];
  await page.route("**/admin/api/v1/audit-logs?*", (route) =>
    route.fulfill({
      json: {
        items: types.map(([actor_type, target_type, target_id], index) => ({
          id: `audit_${index}`,
          created_at: "2026-11-28T09:00:00.000Z",
          actor_type,
          action: "system.changed",
          target_type,
          target_id: target_id ?? "fixture",
          result: "success",
        })),
        total: types.length,
        page: 1,
        pageSize: 50,
        totalPages: 1,
      },
    }),
  );
  await page.reload();
  const rows = page.locator("#audit-table tbody tr");
  await expect.poll(() => rows.count()).toBe(types.length);
  const cells = await rows.evaluateAll((items) =>
    items.map((row) =>
      [...row.querySelectorAll("td")]
        .filter((_, index) => [2, 0, 3].includes(index))
        .map((cell) => cell.textContent),
    ),
  );
  expect(cells).toEqual([
    ["system changed", "管理キー", "アプリケーション更新"],
    ["system changed", "ローカル操作", "署名鍵"],
    ["system changed", "<b>new</b>", "future_type"],
    ["system changed", "ローカル操作", messages("serverBrand")],
    ["system changed", "ローカル操作", messages("maximumQueueLength")],
  ]);
  expect(errors).toEqual([]);
});

it("shows effective system limits and resets an override after confirmation", async () => {
  const { page, errors } = await fixture("system");
  await page.getByText(messages("outputConfigured"), { exact: true }).waitFor();
  expect(
    await page.getByText(messages("monitoring-only"), { exact: true }).count(),
  ).toBe(1);
  expect(
    await page
      .getByText(messages("outputMonitoringWarning"), { exact: true })
      .count(),
  ).toBe(1);
  expect(errors).toEqual([]);
});
it("resets an override on Settings after confirmation", async () => {
  const { page, errors, mutations } = await fixture("settings");
  const queue = page.getByRole("row").filter({
    has: page.locator('[data-config="max_queue_length"]'),
  });
  const reset = page.locator("[data-config-reset]");
  expect(await queue.getByRole("cell").allTextContents()).toEqual([
    expect.any(String),
    "12",
    "管理者が設定",
    "32",
    messages("edit"),
  ]);
  expect(await page.getByText("524288001 B", { exact: true }).count()).toBe(2);
  expect(await page.getByText("サーバー設定", { exact: true }).count()).toBe(1);
  expect(
    await page.getByText("組み込みの既定値", { exact: true }).count(),
  ).toBe(3);
  expect(await reset.count()).toBe(0);

  await queue.locator("[data-config]").click();
  const dialog = page.getByRole("dialog");
  const value = dialog.locator('input[name="value"]');
  expect(await value.inputValue()).toBe("12");
  expect(await value.getAttribute("min")).toBe("2");
  expect(await value.getAttribute("max")).toBe("345");
  await reset.click();
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 320, height: 900 });
  await checkTextReflow(dialog);
  await checkSingleLine(
    dialog.getByRole("heading", { name: "既定値に戻しますか？", exact: true }),
  );
  if (viewport) await page.setViewportSize(viewport);
  expect(await dialog.locator("dd").allTextContents()).toEqual(["12", "32"]);
  const reason = dialog.locator('textarea[name="reason"]');
  expect(await reason.getAttribute("required")).not.toBeNull();
  expect(mutations).toEqual([]);
  await reason.fill("設定を見直したため");
  await dialog.getByRole("button", { name: "サーバーの既定値に戻す" }).click();
  await page
    .locator("#success")
    .filter({ hasText: "サーバーの既定値に戻しました。" })
    .waitFor();
  await queue.getByText("サーバー設定", { exact: true }).waitFor();
  expect(await queue.getByText("32", { exact: true }).count()).toBe(2);
  expect(await queue.getByText("サーバー設定", { exact: true }).count()).toBe(
    1,
  );
  expect(mutations).toEqual([
    {
      path: "/admin/api/v1/system/config/reset",
      csrf: "fixture-csrf",
      body: JSON.stringify({
        key: "max_queue_length",
        reason: "設定を見直したため",
      }),
    },
  ]);
  expect(errors).toEqual([]);
});

it("sends storage limits in bytes when the editor displays MiB", async () => {
  const { page, errors, mutations } = await fixture("settings", {
    storageQuota: 500 * 1024 ** 2,
  });
  expect(await page.getByText("500 MiB", { exact: true }).count()).toBe(2);
  const edit = page.locator('[data-config="max_user_storage_bytes"]');
  const dialog = page.getByRole("dialog");
  const value = dialog.locator('input[name="value"]');
  await edit.click();
  expect(await value.inputValue()).toBe("500");
  expect(await value.getAttribute("min")).toBe("100");
  expect(await value.getAttribute("max")).toBe("102400");
  await value.fill("501");
  await dialog.locator('input[name="reason"]').fill("Adjust quota");
  await dialog.locator('button[type="submit"]').click();
  await page.getByText("501 MiB", { exact: true }).waitFor();
  expect(mutations).toEqual([
    {
      path: "/admin/api/v1/system/config",
      csrf: "fixture-csrf",
      body: JSON.stringify({
        key: "max_user_storage_bytes",
        value: 501 * 1024 ** 2,
        reason: "Adjust quota",
      }),
    },
  ]);
  expect(errors).toEqual([]);
});

async function previewUserDeadlines(
  { page, errors, mutations }: Awaited<ReturnType<typeof fixture>>,
  locale: DisplayLocale,
) {
  const t = adminLabels(locale);
  await page.locator("[data-retention]").click();
  const selection = page
    .getByRole("dialog")
    .filter({ has: page.locator('[name="scope"]') });
  await selection.locator('[name="scope"]').selectOption("user");
  const owner = selection.locator('[name="userId"]');
  await owner.selectOption(userId);
  expect(await owner.inputValue()).toBe(userId);
  expect(await selection.locator("[data-selected]").count()).toBe(0);
  await checkTextReflow(selection);
  const preview = selection.getByRole("button", {
    name: t("reviewChanges"),
    exact: true,
  });
  // A successful preview closes the selection form and opens a new dialog.
  const dialog = page
    .getByRole("dialog")
    .filter({ has: page.locator(".retention-review") });
  await preview.scrollIntoViewIfNeeded();
  const response = page.waitForResponse(
    origin + "/admin/api/v1/system/retention",
  );
  await Promise.all([
    response.then(async (result) => {
      expect(result.request().method()).toBe("POST");
      expect(result.request().postDataJSON()).toEqual({
        kind: "outputs",
        userId,
      });
      expect(result.status()).toBe(200);
      expect(await result.json()).toMatchObject({
        applied: false,
        entries: [{ id: jobId, userId }],
      });
    }),
    dialog.locator(".retention-review summary").waitFor(),
    preview.click(),
  ]).catch(async (cause: unknown) => {
    const dialogs = await page.locator("dialog[open]").allInnerTexts();
    throw new Error(
      `Retention preview in ${locale}: ${JSON.stringify({ mutations, errors, dialogs })}`,
      { cause },
    );
  });
  return dialog;
}

it.each(displayLocales)(
  "fits the single-item retention review in %s",
  async (locale) => {
    const state = await fixture("settings", { locale });
    const { page, errors, mutations } = state;
    const dialog = await previewUserDeadlines(state, locale);
    const t = adminLabels(locale);
    expect(await dialog.locator(".retention-review li").count()).toBe(1);
    expect(await dialog.locator(".dialog-description").innerText()).toBe(
      `${t("cleanupOutputs")} — ${t("cleanupOneUser")}`,
    );
    expect(await dialog.innerText()).not.toContain(userId);
    expect(await dialog.innerText()).not.toContain(jobId);
    const details = dialog.locator(".retention-review details");
    expect(await details.locator("summary").innerText()).toBe(
      t("showTargetIds"),
    );
    await page.setViewportSize({ width: 320, height: 844 });
    await checkTextReflow(dialog);
    await details.locator("summary").click();
    await dialog.getByText(jobId, { exact: true }).waitFor();
    await details.getByText(userId, { exact: true }).waitFor();
    expect(await details.locator("code").allTextContents()).toEqual([
      jobId,
      userId,
    ]);
    expect(await details.innerText()).toContain(t("jobId2"));
    expect(await details.innerText()).toContain(t("ownerId"));
    const summary = t("cleanupImpact")
      .replace("{count}", "1")
      .replace("{now}", "1")
      .replace("{size}", "1 KiB");
    expect(await dialog.textContent()).toContain(summary);
    const dates = dialog.locator(".dialog-summary time");
    expect(await dates.count()).toBe(3);
    expect(
      await dialog.locator(".retention-target > *").allInnerTexts(),
    ).toEqual([`${t("result")} 1`, "1 KiB"]);
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await checkTextReflow(dialog);
      await checkSingleLine(dialog.locator(".dialog-summary > p .nowrap"));
      for (const date of await dates.all()) await checkSingleLine(date);
    }
    expect(mutations).toHaveLength(1);
    expect(errors).toEqual([]);
  },
);

it.each([
  ...displayLocales.map((locale) => ({ locale, kind: "sources" })),
  ...(["ja", "en"] as const).map((locale) => ({ locale, kind: "outputs" })),
])(
  "distinguishes similar $kind and owners in $locale",
  async ({ locale, kind }) => {
    const { page, errors } = await fixture("settings", { locale });
    const t = adminLabels(locale);
    const outputs = kind === "outputs";
    const other = userId.slice(0, -1) + "b";
    const entries = [userId, other, userId].map((owner, index) => ({
      id: (outputs ? jobId : sourceId).slice(0, -1) + String(index),
      userId: owner,
      bytes: 1024,
      currentExpiresAt: "2030-01-01T00:00:00Z",
      proposedExpiresAt:
        index === 2 ? "2029-01-01T00:00:00Z" : "2026-01-01T00:00:00Z",
      reasons: [],
    }));
    await page.route("**/admin/api/v1/system/retention", (route) =>
      route.fulfill({
        json: {
          planHash: "b".repeat(64),
          expiresAt: "2028-12-21T09:15:00Z",
          changed: 3,
          expiresNow: 2,
          estimatedReleaseBytes: 2048,
          applied: false,
          nextCursor: null,
          entries,
        },
      }),
    );
    const dialog = page.getByRole("dialog");
    await page.locator("[data-retention]").click();
    await dialog.locator('[name="kind"]').selectOption(kind);
    await dialog.locator('[name="scope"]').selectOption("server");
    await dialog.locator('[type="submit"]').click();
    const rows = dialog.locator(".retention-review li");
    await rows.first().waitFor();
    expect(await rows.count()).toBe(3);
    expect(await dialog.textContent()).toContain(
      t("cleanupImpact")
        .replace("{count}", "3")
        .replace("{now}", "2")
        .replace("{size}", "2 KiB"),
    );
    const dates = dialog.locator(".dialog-summary time");
    expect(await dates.count()).toBe(7);
    await page.setViewportSize({ width: 320, height: 844 });
    await checkTextReflow(dialog);
    const closed = await dialog.innerText();
    for (const [i, entry] of entries.entries()) {
      expect(closed).not.toContain(entry.id);
      expect(closed).not.toContain(entry.userId);
      const row = rows.nth(i);
      expect(
        await row.locator(".retention-target > *").allInnerTexts(),
      ).toEqual([
        `${t(outputs ? "result" : "file")} ${i + 1}`,
        `${t("user")} ${i === 1 ? 2 : 1}`,
        "1 KiB",
      ]);
      await row.locator("summary").click();
      expect(await row.locator("details code").allInnerTexts()).toEqual([
        entry.id,
        entry.userId,
      ]);
      expect(await row.locator("details").innerText()).toContain(
        t(outputs ? "jobId2" : "sourceId"),
      );
    }
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await checkTextReflow(dialog);
      for (const date of await dates.all()) await checkSingleLine(date);
    }
    expect(errors).toEqual([]);
  },
);

it("discards a pending preview when the selection is cleared and restored", async () => {
  const { page, errors, mutations } = await fixture("settings");
  await page.locator("[data-retention]").click();
  const dialog = page.getByRole("dialog");
  await dialog.locator("[name=scope]").selectOption("user");
  const picker = dialog.locator("[name=userId]");
  await picker.selectOption(userId);
  await page.route("**/admin/api/v1/system/retention", async (route) => {
    await picker.selectOption("");
    await picker.selectOption(userId);
    await route.fallback();
  });
  await dialog.locator("[type=submit]").click();
  await dialog.locator(".dialog-error").waitFor();
  expect(await dialog.locator(".retention-review").count()).toBe(0);
  expect(mutations).toHaveLength(1);
  expect(errors).toEqual([]);
});

it("searches names, clears the choice and rejects a preview for a different owner", async () => {
  const other = userId.slice(0, -1) + "b";
  const { page, mutations, errors } = await fixture("settings", {
    extraUsers: [{ ...user, id: other }],
  });
  await page.locator("[data-retention]").click();
  const dialog = page.getByRole("dialog");
  await dialog.locator("[name=scope]").selectOption("user");
  const picker = dialog.locator("[name=userId]");
  await picker.selectOption(userId);
  expect(await picker.locator("option:checked").textContent()).toContain(
    userId,
  );
  const query = dialog.locator("[data-owner-query]");
  await query.fill(user.display_name);
  expect(await picker.inputValue()).toBe("");
  await Promise.all([
    page.waitForRequest(
      (req) =>
        new URL(req.url()).searchParams.get("query") === user.display_name,
    ),
    query.press("Enter"),
  ]);
  await picker.selectOption(other);
  expect(await picker.locator("option:checked").textContent()).toContain(other);
  await dialog.locator("[type=submit]").click();
  await dialog.locator(".dialog-error").waitFor();
  expect(await dialog.locator(".retention-review").count()).toBe(0);
  expect(mutations).toHaveLength(1);
  expect(errors).toEqual([]);
});

it("reviews one user's existing deadlines before submitting the key and reason", async () => {
  const { page, errors, mutations } = await fixture("settings");
  const dialog = page.getByRole("dialog");
  await page.locator("[data-retention]").click();
  expect(
    await dialog
      .getByRole("combobox", { name: "変更するデータ", exact: true })
      .locator("option")
      .allTextContents(),
  ).toEqual(["変換結果", "入力ファイル"]);
  const scope = dialog.getByRole("combobox", { name: "適用範囲", exact: true });
  expect(await scope.locator("option").allTextContents()).toEqual([
    "",
    "1人の利用者",
    "全員",
  ]);
  await scope.selectOption("user");
  await dialog.locator('[name="userId"]').selectOption(userId);
  await dialog.locator('[type="submit"]').click();
  await dialog.locator(".retention-review summary").click();
  await dialog.getByText(jobId, { exact: true }).waitFor();
  await dialog.getByText(userId, { exact: true }).waitFor();
  expect(await dialog.locator(".dialog-description").innerText()).toBe(
    "変換結果 — 1人の利用者",
  );
  await dialog
    .getByText("この確認内容は2028/12/21 09:15まで適用できます。")
    .waitFor();
  expect(
    await dialog.locator(".retention-review dt").allTextContents(),
  ).toEqual([messages("cleanupBefore"), messages("cleanupAfter")]);
  expect(await dialog.innerText()).toContain("2030/01/01 00:00 (サーバー設定)");
  expect(await dialog.innerText()).toContain("2026/01/01 00:00 (利用者の設定)");
  expect(mutations).toHaveLength(1);
  await dialog.locator('[name="reason"]').fill("Space");
  await dialog.locator('[type="submit"]').click();
  await dialog.waitFor({ state: "hidden" });
  expect(mutations.map((m) => JSON.parse(m.body ?? "null") as unknown)).toEqual(
    [
      { kind: "outputs", userId },
      { kind: "outputs", userId, planHash: "a".repeat(64), reason: "Space" },
    ],
  );
  expect(errors).toEqual([]);
});

it.each([
  ["RETENTION_CHANGED", messages("dailyChanged")],
  ["IDEMPOTENCY_CONFLICT", "[IDEMPOTENCY_CONFLICT] Conflict"],
])(
  "keeps the Japanese retention review open after %s",
  async (code, expected) => {
    const { page, errors, mutations } = await fixture("settings", {
      locale: "ja",
      retentionCursor: "page-2",
      retentionConflict: code,
    });
    const dialog = page.getByRole("dialog");
    await page.locator("[data-retention]").click();
    await dialog.locator('[name="scope"]').selectOption("server");
    await dialog.locator('[type="submit"]').click();
    await dialog.locator('[name="reason"]').fill("容量制限のため");
    await dialog.locator('[type="submit"]').click();

    const stale = code === "RETENTION_CHANGED";
    const error = dialog.locator(
      stale ? ".notice[role=alert]" : ".dialog-error",
    );
    await expect.poll(() => error.textContent()).toBe(expected);
    expect(await error.isVisible()).toBe(true);
    expect(await dialog.locator("[type=submit]").isDisabled()).toBe(stale);
    expect(
      await dialog.getByRole("button", { name: "最新の内容を確認" }).count(),
    ).toBe(stale ? 1 : 0);
    expect(
      await dialog
        .getByRole("button", { name: "変更せず次のページへ" })
        .count(),
    ).toBe(stale ? 0 : 1);
    await dialog.locator(".retention-review summary").click();
    expect(await dialog.getByText(jobId, { exact: true }).isVisible()).toBe(
      true,
    );
    expect(await dialog.locator('[name="reason"]').inputValue()).toBe(
      "容量制限のため",
    );
    expect(await page.locator("#success").textContent()).toBe("");
    expect(
      mutations.map((m) => JSON.parse(m.body ?? "null") as unknown),
    ).toEqual([
      { kind: "outputs" },
      { kind: "outputs", planHash: "a".repeat(64), reason: "容量制限のため" },
    ]);
    expect(errors).toEqual([]);
  },
);

it("brings the new deadline review action and warning into view on a phone", async () => {
  const state = await fixture("settings", {
    locale: "ja",
    retentionCursor: "page-2",
    retentionConflict: "RETENTION_CHANGED",
  });
  const { page, errors, mutations } = state;
  await page.setViewportSize({ width: 320, height: 568 });
  const dialog = await previewUserDeadlines(state, "ja");
  await checkHeadingText(page, "既存データに");
  const reason = "容量制限のため";
  await dialog.locator('[name="reason"]').fill(reason);
  const [conflict] = await Promise.all([
    page.waitForResponse(origin + "/admin/api/v1/system/retention"),
    dialog.locator('[type="submit"]').click(),
  ]);
  expect(conflict.status()).toBe(409);
  expect(mutations.map((m) => JSON.parse(m.body ?? "null") as unknown)).toEqual(
    [
      { kind: "outputs", userId },
      { kind: "outputs", userId, planHash: "a".repeat(64), reason },
    ],
  );
  const refresh = dialog.getByRole("button", { name: "最新の内容を確認" });
  await expect
    .poll(() => refresh.evaluate((el) => el === document.activeElement))
    .toBe(true);
  for (const item of [refresh, dialog.locator(".notice[role=alert]")]) {
    expect(
      await item.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        const bounds = el.closest("dialog")?.getBoundingClientRect();
        if (!bounds) return false;
        return (
          rect.top >= Math.max(0, bounds.top) &&
          rect.bottom <= Math.min(innerHeight, bounds.bottom)
        );
      }),
    ).toBe(true);
  }
  expect(errors).toEqual([]);
});

it.each(["server", "user"])(
  "requires a fresh deadline review and confirmation after a %s conflict",
  async (scope) => {
    const { page, errors } = await fixture("settings");
    const individual = scope === "user";
    const target = individual
      ? { kind: "sources", userId }
      : { kind: "outputs" };
    const current = individual ? { ...target, cursor: "second" } : target;
    const oldHash = "b".repeat(64);
    const freshHash = "c".repeat(64);
    const reason = "容量を確保 <確認>";
    const entry = {
      id: individual ? "source_" + "1".repeat(32) : jobId,
      userId,
      bytes: 1024,
      currentExpiresAt: "2030-01-01T00:00:00Z",
      proposedExpiresAt: "2028-01-01T00:00:00Z",
      reasons: [],
    };
    const protectedEntry = {
      ...entry,
      id: entry.id.replace(/.$/, "2"),
      proposedExpiresAt: entry.currentExpiresAt,
      reasons: ["backup_protection"],
    };
    const old = {
      applied: false,
      planHash: oldHash,
      expiresAt: "2028-12-21T09:15:00Z",
      changed: 1,
      expiresNow: 0,
      estimatedReleaseBytes: 0,
      nextCursor: "obsolete",
      entries: [entry, protectedEntry],
    };
    const fresh = {
      ...old,
      planHash: freshHash,
      changed: 2,
      nextCursor: "continue",
      entries: [
        { ...entry, proposedExpiresAt: "2029-01-01T00:00:00Z" },
        protectedEntry,
        { ...entry, id: entry.id.replace(/.$/, "3") },
      ],
    };
    const responses = [
      ...(individual
        ? [{ json: { ...old, planHash: "a".repeat(64), nextCursor: "second" } }]
        : []),
      { json: old },
      {
        status: 409,
        json: { error: { code: "RETENTION_CHANGED", message: "Conflict" } },
      },
      { json: old },
      { json: { ...fresh, applied: true } },
      { json: fresh },
      { json: { ...fresh, applied: true, planHash: oldHash } },
      { json: { ...fresh, applied: true } },
      {
        json: {
          ...fresh,
          planHash: "d".repeat(64),
          changed: 0,
          entries: [protectedEntry],
          nextCursor: "last",
        },
      },
      {
        json: {
          ...fresh,
          planHash: "e".repeat(64),
          changed: 0,
          entries: [],
          nextCursor: null,
        },
      },
    ];
    const requests: unknown[] = [];
    await page.route("**/admin/api/v1/system/retention", async (route) => {
      const request = route.request();
      if (
        request.method() !== "POST" ||
        request.headers()["x-csrf-token"] !== "fixture-csrf"
      )
        errors.push("Invalid retention request");
      requests.push(request.postDataJSON());
      const response = responses.shift();
      if (!response) errors.push("Unexpected retention request");
      await route.fulfill(response ?? { status: 500 });
    });
    const dialog = page.getByRole("dialog");
    const button = (name: string) =>
      dialog.getByRole("button", { name, exact: true });
    const skip = button("変更せず次のページへ");
    const refresh = button("最新の内容を確認");
    const apply = (count: number) =>
      button(`このページの${count}件の期限を変更`);
    const preview = button(messages("reviewChanges"));
    const input = dialog.locator('[name="reason"]');
    const resubmit = () =>
      dialog
        .locator("form")
        .evaluate((form: HTMLFormElement) => form.requestSubmit());
    const success = page.locator("#success");
    const invalid = dialog.getByText(
      messages("theServerReturnedAnInvalidResponse"),
      { exact: true },
    );
    await page.locator("[data-retention]").click();
    await dialog.locator('[name="kind"]').selectOption(target.kind);
    await dialog.locator('[name="scope"]').selectOption(scope);
    if (individual) {
      const owner = dialog.locator('[name="userId"]');
      await owner.selectOption(userId);
      expect(await owner.inputValue()).toBe(userId);
    }
    const [firstPreview] = await Promise.all([
      page.waitForResponse(origin + "/admin/api/v1/system/retention"),
      preview.click(),
    ]);
    expect(firstPreview.status()).toBe(200);
    expect(requests).toEqual([target]);
    if (individual) {
      await apply(1).waitFor();
      await skip.click();
      await preview.click();
    }
    await input.fill(reason);
    await apply(1).click();
    await refresh.waitFor();
    const expected: unknown[] = [
      ...(individual ? [target] : []),
      current,
      { ...current, planHash: oldHash, reason },
    ];
    expect(requests).toEqual(expected);
    expect(await skip.count()).toBe(0);
    expect(await apply(1).isDisabled()).toBe(true);
    expect(await input.inputValue()).toBe(reason);
    await resubmit();
    if (individual) {
      await page.route("**/admin/api/v1/system/config", (route) =>
        route.fulfill({
          json: {
            items: [],
            effective: [
              {
                key: "source_retention_hours",
                value: 24,
                fallback: 168,
                minimum: 1,
                maximum: 876000,
                unit: "hours",
                source: "database",
                appliesToNewJobs: true,
              },
            ],
          },
        }),
      );
      await page.evaluate(() =>
        document.dispatchEvent(new Event("visibilitychange")),
      );
      await dialog
        .getByText(messages("managementChanged"), { exact: true })
        .waitFor();
      expect(await apply(1).isDisabled()).toBe(true);
    }
    for (let i = 0; i < 2; i++) {
      await refresh.click();
      await invalid.waitFor();
      expected.push(current);
      expect(requests).toEqual(expected);
      expect(await apply(1).isDisabled()).toBe(true);
      expect(await success.textContent()).toBe("");
      await resubmit();
    }
    await refresh.click();
    await apply(2).waitFor();
    expected.push(current);
    expect(requests).toEqual(expected);
    expect(await dialog.locator(".dialog-description").innerText()).toBe(
      individual ? "入力ファイル — 1人の利用者" : "変換結果 — 全員",
    );
    const first = dialog.locator(".retention-review li").first();
    await first.locator("summary").click();
    expect(await first.locator("code").allInnerTexts()).toEqual([
      entry.id,
      userId,
    ]);
    expect(await dialog.innerText()).toContain("2029/01/01 00:00");
    expect(await dialog.locator(".tz").allInnerTexts()).toEqual(["日時はUTC"]);
    expect(await dialog.innerText()).toContain("2件の期限を短縮");
    expect(await dialog.locator(".retention-review li").count()).toBe(3);
    expect(await dialog.getByText(messages("cleanupBackup")).isVisible()).toBe(
      true,
    );
    expect(await input.inputValue()).toBe(reason);
    expect(await input.evaluate((el) => el.matches(":required"))).toBe(true);
    expect(await success.textContent()).toBe("");
    const confirmation = { ...current, planHash: freshHash, reason };
    await apply(2).click();
    await invalid.waitFor();
    expect(await success.textContent()).toBe("");
    await apply(2).click();
    await preview.waitFor();
    expected.push(confirmation, confirmation);
    expect(requests).toEqual(expected);
    expect(await success.textContent()).toBe(messages("completedSuccessfully"));
    await preview.click();
    await apply(0).waitFor();
    expect(await apply(0).isDisabled()).toBe(true);
    await resubmit();
    await skip.click();
    await preview.click();
    await apply(0).waitFor();
    expect(await apply(0).isDisabled()).toBe(true);
    expect(await skip.count()).toBe(0);
    expect(requests).toEqual([
      ...expected,
      { ...target, cursor: "continue" },
      { ...target, cursor: "last" },
    ]);
    expect(responses).toEqual([]);
    expect(errors).toEqual([]);
  },
);

it("shows the full German retention selection on mobile and resumes only the same scope", async () => {
  const { page, errors, mutations } = await fixture("settings", {
    locale: "de",
    retentionCursor: "page-2",
  });
  await page.setViewportSize({ width: 320, height: 800 });
  await page.locator("[data-retention]").click();
  const dialog = page.getByRole("dialog");
  const data = dialog.getByRole("combobox", {
    name: "Zu ändernde Daten",
    exact: true,
  });
  const scope = dialog.getByRole("combobox", { name: "Gilt für", exact: true });
  const owner = dialog.locator('[name="userId"]');
  const submit = dialog.locator('[type="submit"]');
  const selections = dialog.locator("[data-selected]:visible");
  expect(await scope.inputValue()).toBe("");
  expect(await owner.isDisabled()).toBe(true);
  await submit.click();
  expect(mutations).toHaveLength(0);
  await scope.selectOption("user");
  expect(await owner.evaluate((el) => el.matches(":required:enabled"))).toBe(
    true,
  );
  await submit.click();
  expect(mutations).toHaveLength(0);
  expect(await selections.count()).toBe(0);
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
  await owner.selectOption(userId);
  await data.selectOption("sources");
  await scope.selectOption("server");
  expect(await owner.isDisabled()).toBe(true);
  expect(await selections.count()).toBe(0);
  await submit.click();
  const description = dialog.locator(".dialog-description");
  expect(await description.innerText()).toBe("Eingabedateien — Alle Benutzer");
  const next = dialog.getByRole("button", {
    name: "Ohne Änderungen zur nächsten Seite",
    exact: true,
  });
  await next.click();
  expect(await data.inputValue()).toBe("sources");
  expect(await scope.inputValue()).toBe("server");
  expect(await selections.count()).toBe(0);
  await submit.click();
  await next.click();
  await scope.selectOption("user");
  await owner.selectOption(userId);
  await submit.click();
  expect(await description.innerText()).toBe("Eingabedateien — Einen Benutzer");
  await dialog.locator(".retention-review summary").click();
  await dialog.getByText(userId, { exact: true }).waitFor();
  expect(mutations.map((m) => JSON.parse(m.body ?? "null") as unknown)).toEqual(
    [
      { kind: "sources" },
      { kind: "sources", cursor: "page-2" },
      { kind: "sources", userId },
    ],
  );
  expect(errors).toEqual([]);
});

it("keeps each protected input with its reasons on a narrow review page", async () => {
  const { page, errors } = await fixture("settings");
  await page.setViewportSize({ width: 320, height: 800 });
  const deadline = "2030-01-01T00:00:00Z";
  await page.route("**/admin/api/v1/system/retention", (route) =>
    route.fulfill({
      json: {
        planHash: "b".repeat(64),
        expiresAt: "2028-12-21T09:15:00Z",
        changed: 0,
        expiresNow: 0,
        estimatedReleaseBytes: 0,
        applied: false,
        entries: [
          ["revision_reference", "job_reference", "download_lease"],
          ["backup_check_pending", "missing_history"],
          ["backup_protection", "owner_required"],
        ].map((reasons, i) => ({
          id: "source_" + String(i).repeat(32),
          userId,
          bytes: 1024,
          currentExpiresAt: deadline,
          proposedExpiresAt: deadline,
          reasons,
        })),
      },
    }),
  );
  const dialog = page.getByRole("dialog");
  await page.locator("[data-retention]").click();
  await dialog.locator('[name="kind"]').selectOption("sources");
  await dialog.locator('[name="scope"]').selectOption("server");
  await dialog.locator('[type="submit"]').click();
  const entries = dialog.locator(".retention-review li");
  await entries.first().waitFor();
  expect(await entries.count()).toBe(3);
  for (const [index, reasons] of [
    [messages("cleanupRevision"), messages("cleanupJob"), "ダウンロード中"],
    [messages("cleanupBackupPending"), messages("cleanupMissingHistory")],
    [messages("cleanupBackup"), messages("cleanupOwner")],
  ].entries()) {
    const entry = entries.nth(index);
    expect(await entry.locator("dt").allTextContents()).toEqual([
      messages("cleanupBefore"),
      messages("cleanupUnchanged"),
    ]);
    expect(await entry.locator("dd").last().innerText()).toBe(
      reasons.join("\n"),
    );
    expect(await entry.innerText()).not.toContain("→");
  }
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
  expect(await dialog.locator('[type="submit"]').isDisabled()).toBe(true);
  expect(errors).toEqual([]);
});

it.each(["ja", "en"] as const)(
  "keeps %s retention in hours through input, review and submission",
  async (locale) => {
    const { page, errors, mutations } = await fixture("settings", { locale });
    const edit = page.locator('[data-config="source_retention_hours"]');
    await page.setViewportSize({ width: 1280, height: 900 });
    await edit.waitFor();
    const headers = page.locator(".list.set th:nth-child(2)");
    expect(await headers.count()).toBeGreaterThan(1);
    for (const header of await headers.all()) await checkSingleLine(header);
    const row = page.getByRole("row").filter({ has: edit });
    const hours = (n: number) =>
      locale === "ja" ? `${n}時間` : `${n} ${n === 1 ? "hour" : "hours"}`;
    expect(await row.getByText(hours(168), { exact: true }).count()).toBe(2);
    const dialog = page.getByRole("dialog");
    const input = dialog.locator("input[name=value]");
    for (const [width, n] of [
      [320, 1],
      [390, 876000],
      [1280, 337],
    ] as const) {
      await page.setViewportSize({ width, height: 900 });
      await edit.click();
      expect(await input.inputValue()).toBe("168");
      expect(await input.getAttribute("min")).toBe("1");
      expect(await input.getAttribute("max")).toBe("876000");
      if (locale === "ja") {
        expect(await dialog.innerText()).toContain("現在の値");
        expect(await dialog.innerText()).toContain("変更後（時間）");
        expect(await dialog.innerText()).toContain("1〜876000時間");
      }
      expect(await dialog.locator(".dialog-error").isVisible()).toBe(false);
      await checkTextReflow(dialog);
      if (locale === "ja" && width < 400) {
        await checkSingleLine(
          dialog.getByText("サーバーの既定値", { exact: true }),
        );
        await checkHeadingText(page, "入力ファイル", "word");
      }
      for (const invalid of ["0", "1.5", "876001"]) {
        await input.fill(invalid);
        expect(
          await input.evaluate((el: HTMLInputElement) => el.validity.valid),
        ).toBe(false);
      }
      await input.fill(String(n));
      await dialog
        .getByRole("button", {
          name: locale === "ja" ? "変更内容を確認" : "Review changes",
          exact: true,
        })
        .click();
      await dialog
        .getByText(hours(168) + " → " + hours(n), { exact: true })
        .waitFor();
      expect(mutations).toEqual([]);
      await checkTextReflow(dialog);
      if (n !== 337) {
        await dialog.locator("[data-dialog-cancel]").click();
        continue;
      }
      await dialog.locator("textarea[name=reason]").fill("Policy");
      await dialog.locator("[type=submit]").click();
      await row.getByText(hours(337), { exact: true }).waitFor();
      expect(mutations).toHaveLength(1);
      expect(JSON.parse(mutations[0]?.body ?? "{}")).toEqual({
        key: "source_retention_hours",
        value: 337,
        reason: "Policy",
      });
      await edit.click();
      expect(await input.inputValue()).toBe("337");
      await dialog.locator("[data-config-reset]").click();
      await dialog
        .getByText(hours(337) + " → " + hours(168), { exact: true })
        .waitFor();
      await page.setViewportSize({ width: 320, height: 900 });
      await checkTextReflow(dialog);
      if (locale === "ja")
        await checkSingleLine(
          dialog.getByRole("heading", { name: "既定値に戻しますか？" }),
        );
      expect(mutations).toHaveLength(1);
    }
    expect(errors).toEqual([]);
  },
);

it("previews a prospective retention update and reset in Japanese before saving", async () => {
  const { page, errors, mutations } = await fixture("settings");
  const dialog = page.getByRole("dialog");
  await page.locator('[data-config="source_retention_hours"]').click();
  await dialog.locator('input[name="value"]').fill("336");
  await dialog.locator('button[type="submit"]').click();
  await dialog.getByText(messages("newJobsOnly")).waitFor();
  await dialog
    .getByText(
      "同じ入力ファイルを再び変換すると、保存期限が延びることがあります。",
    )
    .waitFor();
  expect(mutations).toEqual([]);
  await dialog.locator('textarea[name="reason"]').fill("保持期間を変更");
  await dialog.locator('button[type="submit"]').click();
  const editSource = page.locator('[data-config="source_retention_hours"]');
  await page
    .getByRole("row")
    .filter({ has: editSource })
    .getByText("管理者が設定")
    .waitFor();
  await editSource.click();
  await page.locator('[data-config-reset="source_retention_hours"]').click();
  await dialog.getByText(messages("newJobsOnly")).waitFor();
  expect(mutations).toHaveLength(1);
  await dialog.locator('textarea[name="reason"]').fill("既定値に戻す");
  await dialog.locator('button[type="submit"]').click();
  await dialog.waitFor({ state: "hidden" });
  expect(
    mutations.map(({ body }) => JSON.parse(body ?? "{}") as unknown),
  ).toEqual([
    { key: "source_retention_hours", value: 336, reason: "保持期間を変更" },
    { key: "source_retention_hours", reason: "既定値に戻す" },
  ]);
  expect(errors).toEqual([]);
});

it.each(["ja", "en"] as const)(
  "reports a failed reset preview inside the open settings dialog in %s",
  async (locale) => {
    const { page, errors, mutations } = await fixture("settings", { locale });
    const labels = adminLabels(locale);
    const dialog = page.getByRole("dialog");
    const edit = page.locator('[data-config="source_retention_hours"]');
    await edit.click();
    await dialog.locator('input[name="value"]').fill("336");
    await dialog.locator('button[type="submit"]').click();
    await dialog.getByText(labels("newJobsOnly")).waitFor();
    await dialog.locator('textarea[name="reason"]').fill("保持期間を変更");
    await dialog.locator('button[type="submit"]').click();
    await page
      .getByRole("row")
      .filter({ has: edit })
      .getByText(locale === "ja" ? "管理者が設定" : "Set by an admin")
      .waitFor();
    let previews = 0;
    await page.route("**/admin/api/v1/system/config/preview?*", (route) => {
      previews++;
      return route.fulfill({
        status: 503,
        json: { error: { code: "FIXTURE", message: "Preview failed" } },
      });
    });
    await edit.click();
    await page.locator('[data-config-reset="source_retention_hours"]').click();
    await expect.poll(() => previews).toBe(1);
    const failure = dialog.locator(".dialog-error");
    await expect.poll(() => failure.textContent()).toContain("Preview failed");
    await checkResetErrorLayout(dialog);
    expect(await dialog.locator("[name=value]").inputValue()).toBe("336");
    // Everything outside an open modal dialog is inert and behind its backdrop.
    expect(await page.locator("#error").textContent()).toBe("");
    await page.unroute("**/admin/api/v1/system/config/preview?*");
    await page.locator('[data-config-reset="source_retention_hours"]').click();
    await dialog.getByText(labels("newJobsOnly")).waitFor();
    expect(await failure.textContent()).toBe("");
    expect(await failure.isVisible()).toBe(false);
    expect(mutations).toHaveLength(1);
    expect(errors).toEqual([]);
  },
);

it("shows both job types' capped durations and the configured log duration", async () => {
  const { page, errors, mutations } = await fixture("settings");
  const dialog = page.getByRole("dialog");
  await page.locator('[data-config="log_retention_hours"]').click();
  await dialog.locator('input[name="value"]').fill("48");
  await dialog.locator('button[type="submit"]').click();
  const impact = dialog
    .locator("dl.kv")
    .filter({ hasText: "プロジェクトなしの保存期間" });
  await impact.waitFor();
  expect(await impact.locator("dt").allTextContents()).toEqual([
    "設定値",
    "プロジェクトなしの保存期間",
    "プロジェクトの保存期間",
  ]);
  expect(await impact.locator("dd").allTextContents()).toEqual([
    "24時間 → 48時間",
    expect.stringMatching(/^12\s*時間 → 12\s*時間$/),
    "24時間 → 36時間",
  ]);
  expect(mutations).toEqual([]);
  expect(errors).toEqual([]);
});

it.each(["ja", "en"] as const)(
  "distinguishes admin keys from administrator roles in %s",
  async (locale) => {
    const { page, errors } = await fixture("keys", {
      locale,
      keyGrant: { kind: "admin", scopes_json: '["admin:users:read"]' },
    });
    const expiry = page.locator(
      `[data-row="key-fixture"] td[data-label="${adminLabels(locale)("expires")}"]`,
    );
    const t = adminLabels(locale);
    expect(await expiry.getAttribute("data-label")).toBe(t("expires"));
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      const content = await expiry.evaluate(
        (cell) => getComputedStyle(cell, "::before").content,
      );
      if (width === 1280) expect(content).toBe("none");
      else
        expect(
          content.includes(t("expires")) ||
            content.includes("attr(data-label)"),
        ).toBe(true);
    }
    expect(await expiry.innerText()).toBe(locale === "en" ? "Never" : "なし");
    await page.locator(".row-options summary").first().click();
    await page.locator("[data-k-detail]").first().click();
    const details = page.locator("dialog dl.details");
    await details.waitFor();
    expect(await details.locator("dd").allTextContents()).toContain(
      adminLabels(locale)("auditAdminKey"),
    );
    expect(await details.innerText()).toContain(
      adminLabels(locale)("viewUsers"),
    );
    expect(await page.locator("dialog pre").textContent()).toContain(
      "admin:users:read",
    );
    expect(errors).toEqual([]);
  },
);

it.each(["ja", "en"] as const)(
  "shows granted permissions and preserves the original key data in %s",
  async (locale) => {
    const scopes = [
      "render:read:own",
      "render:fonts:prepare",
      "render:fonts:read",
    ];
    const { page, errors } = await fixture("keys", {
      locale,
      keyGrant: { kind: "render", scopes_json: JSON.stringify(scopes) },
    });
    const t = adminLabels(locale);
    await page.locator(".row-options summary").first().click();
    await page.locator("[data-k-detail]").first().click();
    expect(
      await page.locator("dialog .detail-list li").allTextContents(),
    ).toEqual([
      t("renewAShortLivedTokenFor"),
      t("preparePrivateFonts"),
      t("readFonts"),
    ]);
    expect(
      JSON.parse((await page.locator("dialog pre").textContent()) ?? ""),
    ).toMatchObject({ scopes, scopes_json: JSON.stringify(scopes) });
    expect(errors).toEqual([]);
  },
);

it.each(["ja", "en"] as const)(
  "aligns key permissions with the first line in %s",
  async (locale) => {
    const { page, errors } = await fixture("keys", {
      locale,
      keyGrant: {
        kind: "render",
        scopes_json: '["render:create","render:read:own"]',
      },
    });
    await page.locator(".row-options summary").first().click();
    await page.locator("[data-k-detail]").first().click();
    const details = page.locator("dialog dl.details");
    expect(await details.innerText()).not.toContain("key-fixture");
    expect(await details.innerText()).not.toContain(accountId);
    expect(await details.innerText()).toContain(account.name);
    expect(await details.innerText()).toContain(
      adminLabels(locale)("createJob"),
    );
    expect(await details.innerText()).not.toContain("render:create");
    expect(await details.locator("dd").allTextContents()).toContain(
      adminLabels(locale)("renderingKey"),
    );
    expect(await details.innerText()).toContain(
      adminLabels(locale)("renewAShortLivedTokenFor"),
    );
    expect(await details.innerText()).not.toMatch(/token|トークン/i);
    const permissions = details.locator(".detail-list li");
    expect(await permissions.count()).toBe(2);
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await checkTextReflow(details);
      await checkScreenSpacing(page);
      expect(
        await permissions.last().evaluate((row) => {
          const width = parseFloat(getComputedStyle(row).gridTemplateColumns);
          return (
            Math.abs(width - row.clientWidth) <= 1 &&
            row.clientWidth >= (row.parentElement?.clientWidth ?? Infinity) - 1
          );
        }),
      ).toBe(true);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.locator("dialog pre").textContent()).toContain(
      "render:create",
    );
    expect(await page.locator("dialog pre").textContent()).toContain(
      "key-fixture",
    );
    await page.locator("dialog .dialog-close").click();
    await page.locator("#key-create").click();
    const fields = page.locator('[data-key-kind="render"]');
    expect(await fields.locator('[value="render:fonts:prepare"]').count()).toBe(
      1,
    );
    expect(await fields.innerText()).toContain(
      adminLabels(locale)("findMyFonts"),
    );
    expect(await fields.innerText()).not.toMatch(/render:|Local MCP/);
    expect(
      await fields
        .locator("input:checked")
        .evaluateAll((nodes) =>
          nodes.map((node) => node.getAttribute("value")),
        ),
    ).toEqual(["render:create", "render:read:own"]);
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await checkTextReflow(fields);
      await checkTextReflow(fields.locator("legend"));
      const offsets = await fields.locator("label").evaluateAll((labels) =>
        labels.map((label) => {
          const input = label.querySelector("input");
          const text = label.querySelector("span");
          if (!input || !text) throw new Error("Missing permission label");
          const box = input.getBoundingClientRect();
          return Math.abs(
            box.top +
              box.height / 2 -
              text.getBoundingClientRect().top -
              parseFloat(getComputedStyle(text).lineHeight) / 2,
          );
        }),
      );
      expect(Math.max(...offsets)).toBeLessThan(2);
    }
    await page.locator("#dialog-key-kind").selectOption("admin");
    const adminFields = page.locator('[data-key-kind="admin"]');
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await checkTextReflow(adminFields);
      await checkTextReflow(adminFields.locator("legend"));
    }
    expect(errors).toEqual([]);
  },
);

it.each(["ja", "en"] as const)(
  "separates cleanup time and deletion count in %s",
  async (locale) => {
    const { page, errors } = await fixture("backups", { locale });
    const record = page.locator("#retention-summary p.small").filter({
      has: page.locator('time[datetime="2026-11-27T02:22:00.000Z"]'),
    });
    await record.waitFor();
    expect(await record.locator("br").count()).toBe(1);
    expect(await record.innerText()).toContain(
      "\n" +
        adminLabels(locale)("retentionDeletedArchives").replace("{count}", "1"),
    );
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await checkTextReflow(record);
      await checkSingleLine(record.locator("time"));
    }
    expect(errors).toEqual([]);
  },
);

it.each([false, true])("issue key, fonts %s", async (selectFonts) => {
  const { page, errors, mutations, accountState } = await fixture("keys", {
    query: `?account=${requestedId}`,
    pagedAccounts: true,
  });
  expect(accountState.requests).toEqual([
    "/service-accounts",
    `/service-accounts/${requestedId}`,
  ]);
  await page.locator("#key-create").click();
  expect(await page.locator('[name="account"]').inputValue()).toBe(requestedId);
  expect(await page.locator('[name="scope"]:checked').count()).toBe(2);
  const prepare = page.locator('input[value="render:fonts:prepare"]');
  expect(await prepare.count()).toBe(1);
  expect(await prepare.isChecked()).toBe(false);
  expect(await page.getByText(messages("preparePrivateFonts")).count()).toBe(0);
  const share = page.locator('input[value="render:fonts:share"]');
  expect(await share.isChecked()).toBe(false);
  expect(await share.locator("..").innerText()).toBe(messages("shareFonts"));
  const optional = page.locator('input[value="render:fonts:write"]');
  expect(await optional.isChecked()).toBe(false);
  await optional.check();
  expect(await page.locator('[name="scope"]:checked').count()).toBe(3);
  await optional.uncheck();
  expect(await page.locator('[data-key-kind="admin"]').isVisible()).toBe(false);
  const readOwn = page.locator('input[value="render:read:own"]');
  const note = page.getByText(messages("renderReadOwnNote"));
  expect(await note.isVisible()).toBe(true);
  await readOwn.uncheck();
  expect(await note.isVisible()).toBe(false);
  expect(
    await page.getByText(messages("renewAShortLivedTokenFor")).isVisible(),
  ).toBe(true);
  await readOwn.check();
  expect(await note.isVisible()).toBe(true);
  await page.locator("#dialog-key-kind").selectOption("admin");
  expect(await prepare.isDisabled()).toBe(true);
  expect(await prepare.isVisible()).toBe(false);
  expect(await note.isVisible()).toBe(false);
  await page.locator("#dialog-key-kind").selectOption("render");
  expect(await prepare.isChecked()).toBe(false);
  if (selectFonts) {
    for (const scope of [
      "render:project:read",
      "render:fonts:read",
      "render:fonts:write",
    ]) {
      const box = page.locator(`input[value="${scope}"]`);
      expect(await box.isChecked()).toBe(false);
      await box.check();
    }
    expect(await prepare.isChecked()).toBe(false);
    await prepare.check();
  }
  const draftRead = page.locator(
    'input[name="scope"][value="render:draft:read"]',
  );
  expect(await draftRead.isChecked()).toBe(false);
  await draftRead.check();
  const aligned = await page
    .locator("label.check")
    .first()
    .evaluate((label) => {
      const input = label.querySelector("input"),
        text = label.querySelector("span");
      if (!input || !text) throw new Error("Missing scope layout");
      return (
        input.getBoundingClientRect().right < text.getBoundingClientRect().left
      );
    });
  expect(aligned).toBe(true);
  await page.locator('[name="name"]').fill("新規キー");
  await page.locator('dialog button[type="submit"]').click();
  await page.waitForFunction(() => !document.querySelector("dialog form"));
  expect(mutations[0]?.path).toBe(
    `/admin/api/v1/service-accounts/${requestedId}/api-keys`,
  );
  expect(mutations[0]?.csrf).toBe("fixture-csrf");
  expect(JSON.parse(mutations[0]?.body ?? "{}")).toMatchObject({
    scopes: [
      "render:create",
      "render:read:own",
      ...(selectFonts ? ["render:project:read"] : []),
      "render:draft:read",
      ...(selectFonts
        ? ["render:fonts:read", "render:fonts:write", "render:fonts:prepare"]
        : []),
    ],
  });
  const value = page.locator("[data-issued-credential]");
  await expect.poll(() => value.textContent()).toBe(fixtureCredential);
  const stored = await page.evaluate((credential) => {
    for (const storage of [sessionStorage, localStorage]) {
      for (let index = 0; index < storage.length; index++) {
        const key = storage.key(index);
        if (key !== null && storage.getItem(key)?.includes(credential))
          return true;
      }
    }
    return false;
  }, fixtureCredential);
  expect(stored).toBe(false);
  await page.keyboard.press("Escape");
  expect(await value.isVisible()).toBe(true);
  await page.locator("#dismiss-issued").click();
  await value.waitFor({ state: "detached" });
  expect(errors).toEqual([]);
});

it.each([
  ["render", '["render:create","render:read:own"]', true],
  [
    "render",
    '["render:create","render:read:own","render:fonts:prepare"]',
    true,
  ],
  ["render", '["render:create"]', false],
  ["admin", '["render:read:own"]', false],
  ["render", undefined, false],
  ["render", "invalid", false],
  ["render", '"render:read:own"', false],
] as const)(
  "shows the rotation note only for granted rendering access (%s, scopes %s)",
  async (kind, scopesJson, visible) => {
    const { page } = await fixture("keys", {
      keyGrant: { kind, scopes_json: scopesJson },
    });
    await page.locator(".row-options summary").first().click();
    await page.locator("[data-k-rotate]").click();
    const dialog = page.getByRole("dialog");
    expect(await dialog.isVisible()).toBe(true);
    expect(
      await dialog.getByText(messages("renderReadOwnNote")).isVisible(),
    ).toBe(visible);
  },
);

it.each(["create", "rotate"])(
  "guides recovery when %s commits and the credential response is lost",
  async (operation) => {
    const { page, errors, keyResponse, mutations } = await fixture("keys", {
      query: `?account=${requestedId}`,
    });
    keyResponse.lose = true;
    if (operation === "create") {
      await page.locator("#key-create").click();
      await page.locator('dialog [name="name"]').fill("Lost receipt fixture");
    } else {
      await page.locator(".row-options summary").first().click();
      await page.locator("[data-k-rotate]").click();
    }
    await page.locator('dialog button[type="submit"]').click();
    const alert = page.locator("#error");
    await expect
      .poll(() => alert.textContent())
      .toContain(
        operation === "create"
          ? "キーが発行されたか確認できません"
          : "受け取りを確認できませんでした",
      );
    expect(await alert.textContent()).toContain("失効させてから再発行");
    expect(await alert.textContent()).toContain(
      operation === "create"
        ? `サービスアカウントID ${requestedId}`
        : "replaces が key-fixture",
    );
    expect(await page.locator("[data-issued-credential]").count()).toBe(0);
    expect(await page.locator("#success").textContent()).toBe("");
    const blocked = page.locator("dialog[open][data-blocked]");
    expect(await blocked.locator("button[type=submit]").isDisabled()).toBe(
      true,
    );
    await blocked.locator("form").dispatchEvent("submit");
    await page
      .locator('[data-k-revoke="key-committed"]')
      .waitFor({ state: "attached" });
    if (operation === "rotate")
      expect(await page.locator('[data-k-rotate="key-fixture"]').count()).toBe(
        0,
      );
    expect(mutations).toHaveLength(1);
    expect(errors).toEqual([]);
  },
);

it.each([
  ["dismiss", "#dismiss-issued"],
  ["X", ".dialog-close"],
  ["copy", "#copy-issued"],
])(
  "clears a rotated credential with %s even when storage is denied",
  async (exit, selector) => {
    const { page, errors, mutations } = await fixture("keys", {
      denyStorage: true,
    });
    const copied: string[] = [];
    await page.exposeFunction("recordFixtureCopy", (value: string) => {
      copied.push(value);
    });
    await page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", {
        value: {
          writeText: Reflect.get(window, "recordFixtureCopy") as (
            value: string,
          ) => Promise<void>,
        },
      });
    });
    await page.locator(".row-options summary").first().click();
    await page.locator("[data-k-rotate]").click();
    await page.locator('dialog button[type="submit"]').click();
    const credentialDialog = page.getByRole("dialog", {
      name: "APIキーを発行しました",
      exact: true,
    });
    const credential = page.locator("[data-issued-credential]");
    await expect.poll(() => credential.textContent()).toBe(rotatedCredential);
    expect(await page.locator("dialog[open]").count()).toBe(1);
    const element = await credential.elementHandle();
    expect(
      await page
        .locator("#copy-issued")
        .evaluate((el) => document.activeElement === el),
    ).toBe(true);
    await page.keyboard.press("Escape");
    expect(await credential.textContent()).toBe(rotatedCredential);
    await credentialDialog.locator(selector).click();
    if (exit === "copy") {
      await credentialDialog
        .getByText(messages("apiKeyCopiedStoreItSecurely"))
        .waitFor();
      await page.locator("#dismiss-issued").click();
    }
    await credential.waitFor({ state: "detached" });
    expect(await element.evaluate((node) => node.textContent)).toBe("");
    expect(copied).toEqual(exit === "copy" ? [rotatedCredential] : []);
    expect(mutations).toEqual([
      {
        path: "/admin/api/v1/api-keys/key-fixture/rotate",
        csrf: "fixture-csrf",
        body: "{}",
      },
    ]);
    expect(page.url()).not.toContain(rotatedCredential);
    expect(await page.locator("body").textContent()).not.toContain(
      rotatedCredential,
    );
    expect(errors).toEqual([]);
  },
);

it.each(["reload", "back", "logout"])(
  "discards a displayed credential on %s",
  async (exit) => {
    const keysPage = `${origin}/admin/api-keys/?account=${requestedId}`;
    const { page, errors, mutations } = await fixture("keys", {
      query: `?account=${requestedId}`,
      denyStorage: exit === "reload",
    });
    const issueButton = page.locator("#key-create");
    const originalIssueButton = await issueButton.elementHandle();
    await issueButton.click();
    await page.locator('dialog [name="name"]').fill("Fixture");
    await page.locator('dialog button[type="submit"]').click();
    const credential = page.locator("[data-issued-credential]");
    await expect.poll(() => credential.textContent()).toBe(fixtureCredential);
    if (exit !== "logout") {
      // Finish the intercepted background refresh before unloading the page.
      await page.waitForFunction(
        (button) => !button.isConnected,
        originalIssueButton,
      );
    }
    switch (exit) {
      case "reload":
        await page.reload();
        break;
      case "back":
        await page.goto(`${origin}/admin/api-keys/`);
        await issueButton.waitFor();
        await page.goBack();
        expect(page.url()).toBe(keysPage);
        break;
      case "logout":
        // The modal makes the toolbar inert to pointer events.
        await page
          .locator("#logout")
          .evaluate((button: HTMLElement) => button.click());
        await page.waitForURL(`${origin}/login/`);
        expect(mutations.at(-1)).toMatchObject({
          path: "/auth/logout",
          csrf: "fixture-csrf",
        });
        break;
    }
    if (exit !== "logout") await issueButton.waitFor();
    expect(await credential.count()).toBe(0);
    expect(await page.locator("body").textContent()).not.toContain(
      fixtureCredential,
    );
    expect(page.url()).not.toContain(fixtureCredential);
    expect(errors).toEqual([]);
  },
);

it("keeps the new administrator's list when a post-issuance refresh arrives late", async () => {
  const { page, errors, identity } = await fixture("keys", {
    query: `?account=${requestedId}`,
  });
  let releasePreviousRefresh = () => {};
  const previousRefresh = new Promise<void>((resolve) => {
    releasePreviousRefresh = resolve;
  });
  const pendingPaths = new Set<string>();
  await page.route(
    /\/admin\/api\/v1\/(?:api-keys|service-accounts)$/,
    async (route) => {
      const path = new URL(route.request().url()).pathname;
      const previous = identity.userId === userId;
      if (previous) {
        pendingPaths.add(path);
        await previousRefresh;
      }
      const owner = previous ? "Previous administrator" : "New administrator";
      await route.fulfill({
        ...(previous ? { headers: { "x-fixture-previous-refresh": "1" } } : {}),
        json: {
          items: path.endsWith("/api-keys")
            ? [
                {
                  id: "key-fixture",
                  name: owner + " key",
                  prefix: "lrk_example",
                  service_account_id: requestedId,
                  last_used_at: null,
                  revoked_at: null,
                },
              ]
            : [{ ...account, id: requestedId, name: owner + " account" }],
          nextCursor: null,
        },
      });
    },
  );
  await page.evaluate(() => {
    const fetchResponse = window.fetch.bind(window);
    let previousBodiesRead = 0;
    window.fetch = async (input, init) => {
      const response = await fetchResponse(input, init);
      if (response.headers.has("x-fixture-previous-refresh")) {
        const read = response.text.bind(response);
        response.text = async () => {
          const body = await read();
          // Wait for the view's promise continuations before checking its DOM.
          requestAnimationFrame(() => {
            document.body.dataset.previousKeyRefreshReads = String(
              ++previousBodiesRead,
            );
          });
          return body;
        };
      }
      return response;
    };
  });
  try {
    await page.locator("#key-create").click();
    await page.locator('dialog [name="name"]').fill("Fixture");
    await page.locator('dialog button[type="submit"]').click();
    const credential = page.locator("[data-issued-credential]");
    await expect.poll(() => credential.textContent()).toBe(fixtureCredential);
    const issued = await credential.elementHandle();
    await expect
      .poll(() => [...pendingPaths].sort())
      .toEqual(["/admin/api/v1/api-keys", "/admin/api/v1/service-accounts"]);

    identity.userId = "other-fixture-user";
    identity.displayName = "Different fixture administrator";
    await page
      .locator("#refresh")
      .evaluate((button: HTMLElement) => button.click());
    await expect
      .poll(() => page.locator("#identity").textContent())
      .toContain(identity.displayName);
    const newKey = page.getByText("New administrator key", { exact: true });
    const newAccount = page.getByText("New administrator account", {
      exact: true,
    });
    await newKey.waitFor({ timeout: 5000 });
    await newAccount.waitFor({ timeout: 5000 });
    await credential.waitFor({ state: "detached", timeout: 5000 });

    releasePreviousRefresh();
    await expect
      .poll(
        () =>
          page.locator("body").getAttribute("data-previous-key-refresh-reads"),
        {
          timeout: 5000,
        },
      )
      .toBe("2");
    expect(await newKey.count()).toBe(1);
    expect(await newAccount.count()).toBe(1);
    expect(await page.locator("#content").textContent()).not.toContain(
      "Previous administrator",
    );
    expect(await credential.count()).toBe(0);
    expect(await issued.evaluate((node) => node.textContent)).toBe("");
    expect(await page.locator("body").textContent()).not.toContain(
      fixtureCredential,
    );
    expect(errors).toEqual([]);
  } finally {
    releasePreviousRefresh();
  }
});

it("discards an in-flight issuance response after the administrator changes", async () => {
  const { page, errors, identity, mutations, keyResponse } = await fixture(
    "keys",
    { query: `?account=${requestedId}` },
  );
  let releaseResponse = () => {};
  keyResponse.wait = new Promise<void>((resolve) => {
    releaseResponse = resolve;
  });
  await page.evaluate((issuancePath) => {
    const fetchResponse = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const response = await fetchResponse(input, init);
      if (new URL(response.url).pathname === issuancePath) {
        const text = response.text.bind(response);
        response.text = async () => {
          const body = await text();
          document.body.dataset.fixtureResponseRead = "true";
          return body;
        };
      }
      return response;
    };
  }, fixtureIssuancePath);
  try {
    await page.locator("#key-create").click();
    await page.locator('dialog [name="name"]').fill("Fixture");
    await page.locator('dialog button[type="submit"]').click();
    await expect.poll(() => mutations.length).toBe(1);
    identity.userId = "other-fixture-user";
    identity.displayName = "Different fixture administrator";
    await page
      .locator("#refresh")
      .evaluate((button: HTMLElement) => button.click());
    await expect
      .poll(() => page.locator("#identity").textContent())
      .toContain(identity.displayName);
    await page.locator("dialog").waitFor({ state: "detached" });
    const response = page.waitForResponse(
      (value) =>
        value.url().endsWith(fixtureIssuancePath) &&
        value.request().method() === "POST",
    );
    releaseResponse();
    expect(await (await response).finished()).toBeNull();
    await page.waitForFunction(
      () => document.body.dataset.fixtureResponseRead === "true",
    );
    expect(await page.locator("[data-issued-credential]").count()).toBe(0);
    expect(await page.locator("body").textContent()).not.toContain(
      fixtureCredential,
    );
    expect(errors).toEqual([]);
  } finally {
    releaseResponse();
  }
});

async function expectPermissionReview(
  page: Page,
  locale: "ja" | "tr",
  action: "grant" | "user" | "admin_key",
) {
  const t = adminLabels(locale);
  const summary = page.getByRole("dialog").locator(".dialog-summary");
  const rules = summary.getByText(t("contentReview"), { exact: true });
  const details = summary.locator("details");
  const paragraphs = summary.locator(":scope > p:not(:first-child)");
  if (action === "grant") {
    expect(await paragraphs.allTextContents()).toEqual([
      t("downloadNotGranted"),
      t("contentReview"),
    ]);
    expect(await details.count()).toBe(0);
    expect(await rules.isVisible()).toBe(true);
    return;
  }
  const effect =
    locale === "ja"
      ? action === "user"
        ? "この利用者は管理画面から他の利用者の入力ファイルを取得できなくなります。"
        : "このAPIキーでは他の利用者の入力ファイルを取得できなくなります。"
      : action === "user"
        ? "Bu kullanıcı artık yönetim panelinden diğer kullanıcıların girdi dosyalarını indiremez."
        : "Bu API anahtarıyla artık diğer kullanıcıların girdi dosyaları indirilemez.";
  expect(await paragraphs.allTextContents()).toEqual([
    t("downloadGranted"),
    effect,
    ...(action === "admin_key" ? [t("downloadKeyUnchanged")] : []),
  ]);
  expect(await summary.getByText(effect, { exact: true }).isVisible()).toBe(
    true,
  );
  expect(await details.locator("summary").innerText()).toBe(
    t("downloadPermissionRules"),
  );
  expect(await details.getAttribute("open")).toBeNull();
  expect(await rules.isVisible()).toBe(false);
  await details.locator("summary").click();
  expect(await rules.isVisible()).toBe(true);
  await details.locator("summary").click();
}

it("uses owner eligibility across key pages and refresh, keeping a revoked key's grant removable", async () => {
  const { page, errors, mutations, keyRequests, accountState, laterKeys } =
    await fixture("keys", {
      adminKey: true,
      pagedKeys: true,
      pagedAccounts: true,
    });
  expect(await page.locator("[data-content-access]").count()).toBe(0);
  for (const action of ["detail", "rotate", "revoke"])
    expect(await page.locator(`[data-k-${action}="key-fixture"]`).count()).toBe(
      1,
    );
  await page.locator(".pager a").click();
  const eligible = page.locator('[data-content-access="key-second"]');
  await eligible.waitFor({ state: "attached" });
  expect(await page.locator("[data-content-access]").count()).toBe(2);
  expect(keyRequests).toEqual(["", "?cursor=next-key"]);
  expect(accountState.requests).toEqual([
    "/service-accounts",
    "/service-accounts",
  ]);
  expect(mutations).toEqual([]);

  // Only the account owner's eligibility changes. The account isn't in the picker.
  const second = laterKeys.find((key) => key.id === "key-second");
  if (!second) throw new Error("Missing second key");
  second.canReviewContentAccess = false;
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await eligible.waitFor({ state: "detached" });
  expect(keyRequests.at(-1)).toBe("?cursor=next-key");
  expect(await page.locator('[data-k-rotate="key-second"]').count()).toBe(1);
  expect(await page.locator('[data-k-revoke="key-second"]').count()).toBe(1);
  second.canReviewContentAccess = true;
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await eligible.waitFor({ state: "attached" });
  expect(mutations).toEqual([]);
  const requests: unknown[] = [];
  const version = "d".repeat(64);
  await page.route(origin + "/admin/api/v1/content-access", (route) => {
    requests.push(route.request().postDataJSON() as unknown);
    if (requests.length === 2) {
      const revoked = laterKeys.find((key) => key.id === "key-revoked");
      if (revoked) revoked.canReviewContentAccess = false;
    }
    return route.fulfill({
      json: { enabled: requests.length === 1, canEnable: false, version },
    });
  });
  await page.locator('[data-row="key-revoked"] summary').click();
  await page.locator('[data-content-access="key-revoked"]').click();
  const submit = page.locator('dialog button[type="submit"]');
  expect(await submit.textContent()).toBe("取得許可を取り消す");
  const dialog = page.getByRole("dialog");
  expect(await dialog.locator("h2").textContent()).toBe(
    "他の利用者の入力ファイルの取得許可を取り消しますか？",
  );
  expect(await dialog.locator("strong").textContent()).toBe("失効したキー");
  expect(await dialog.locator("code").textContent()).toBe("key-revoked");
  await expectPermissionReview(page, "ja", "admin_key");
  await dialog
    .getByText("現在、取得を許可しています。", { exact: true })
    .waitFor();
  await dialog
    .getByText("取得許可を取り消しても、APIキー自体は失効しません。", {
      exact: true,
    })
    .waitFor();
  await submit.click();
  await page.locator("dialog").waitFor({ state: "hidden" });
  await page
    .locator('[data-content-access="key-revoked"]')
    .waitFor({ state: "detached" });
  const target = { type: "admin_key", id: "key-revoked" };
  expect(requests).toEqual([
    target,
    { ...target, enabled: false, expectedVersion: version },
  ]);
  expect(errors).toEqual([]);
});

it("hides access for disabled administrators and ordinary users", async () => {
  const { page } = await fixture("users", {
    extraUsers: [
      { ...user, id: "disabled", role: "admin", status: "disabled" },
      { ...user, id: "ordinary", role: "user" },
      { ...user, id: "active", role: "admin" },
    ],
  });
  expect(
    await page
      .locator("[data-content-access]")
      .evaluateAll((nodes) =>
        nodes.map((node) => node.getAttribute("data-content-access")),
      ),
  ).toEqual([userId, "active"]);
});

it.each(["keys", "users"])(
  "does not offer downloads when %s eligibility changes before review",
  async (kind) => {
    const { page, errors } = await fixture(kind, { adminKey: true });
    await page.route(origin + "/admin/api/v1/content-access", (route) =>
      route.fulfill({
        json: { enabled: false, canEnable: false, version: "a".repeat(64) },
      }),
    );
    await page.locator(".row-options summary").first().click();
    await page.locator("[data-content-access]").click();
    await expect
      .poll(() => page.locator("#error").textContent())
      .toBe(messages("dailyChanged"));
    expect(await page.locator("dialog[open]").count()).toBe(0);
    expect(errors).toEqual([]);
  },
);

it.each([
  ["users", "user", userId, false],
  ["keys", "admin_key", "key-fixture", false],
  ["users", "user", userId, true],
  ["keys", "admin_key", "key-fixture", true],
] as const)(
  "requires another review after a grant conflict on %s (%s %s, now granted: %s)",
  async (kind, type, id, nowGranted) => {
    const { page, errors } = await fixture(kind, { adminKey: true });
    const requests: unknown[] = [];
    const first = "a".repeat(64);
    const fresh = "b".repeat(64);
    await page.route(origin + "/admin/api/v1/content-access", (route) => {
      requests.push(route.request().postDataJSON() as unknown);
      if (requests.length === 2)
        return route.fulfill({
          status: 409,
          json: {
            error: { code: "CONTENT_ACCESS_CONFLICT", message: "Conflict" },
          },
        });
      return route.fulfill({
        json: {
          enabled:
            requests.length === 3
              ? nowGranted
              : requests.length === 4 && !nowGranted,
          canEnable: true,
          version:
            requests.length === 1
              ? first
              : requests.length === 3
                ? fresh
                : "c".repeat(64),
        },
      });
    });
    const dialog = page.getByRole("dialog");
    const submit = dialog.locator('button[type="submit"]');
    const review = async (withdraw: boolean) => {
      const action = page.locator("[data-content-access]");
      if (!(await action.isVisible()))
        await page.locator(".row-options summary").first().click();
      expect(await action.textContent()).toBe("入力ファイルの取得権限");
      await action.click();
      expect(await dialog.locator("h2").textContent()).toBe(
        withdraw
          ? "他の利用者の入力ファイルの取得許可を取り消しますか？"
          : "他の利用者の入力ファイルの取得を許可しますか？",
      );
      expect(await dialog.locator("strong").textContent()).toBe(
        type === "user" ? user.display_name : "検証キー",
      );
      expect(await dialog.locator("code").textContent()).toBe(id);
      await dialog
        .getByText(
          withdraw
            ? "現在、取得を許可しています。"
            : "現在、取得を許可していません。",
          { exact: true },
        )
        .waitFor();
      await expectPermissionReview(page, "ja", withdraw ? type : "grant");
      expect(await submit.textContent()).toBe(
        withdraw ? "取得許可を取り消す" : "取得を許可",
      );
      await submit.click();
    };
    await review(false);
    await dialog.getByText(messages("contentAccessChanged")).waitFor();
    expect(await submit.isDisabled()).toBe(true);
    expect(requests).toHaveLength(2);
    await dialog.locator("[data-dialog-cancel]").click();
    await review(nowGranted);
    await dialog.waitFor({ state: "hidden" });
    expect(requests).toEqual([
      { type, id },
      { type, id, enabled: true, expectedVersion: first },
      { type, id },
      { type, id, enabled: !nowGranted, expectedVersion: fresh },
    ]);
    expect(errors).toEqual([]);
  },
);

it.each([
  ["tr", "Vazgeç", "API anahtarını iptal et"],
  ["ja", "キャンセル", "APIキーを失効"],
] as const)(
  "distinguishes cancel from API key revocation in %s",
  async (locale, cancel, revoke) => {
    const { page, errors, mutations } = await fixture("keys", { locale });
    await page.locator(".row-options summary").first().click();
    const action = page.locator("[data-k-revoke]");
    expect(await action.innerText()).toBe(revoke);
    await action.click();
    const dialog = page.getByRole("dialog");
    expect(await dialog.locator('button[type="submit"]').innerText()).toBe(
      revoke,
    );
    await dialog.getByRole("button", { name: cancel, exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    expect(mutations).toEqual([]);
    expect(errors).toEqual([]);
  },
);

it.each([
  ["users", "user", userId, user.display_name],
  ["keys", "admin_key", "key-fixture", "検証キー"],
] as const)(
  "distinguishes Turkish cancel from withdrawal and refreshes a stale %s permission",
  async (kind, type, id, name) => {
    const { page, errors, mutations } = await fixture(kind, {
      adminKey: true,
      locale: "tr",
    });
    const requests: unknown[] = [];
    const version = "a".repeat(64);
    await page.route(origin + "/admin/api/v1/content-access", (route) => {
      requests.push(route.request().postDataJSON() as unknown);
      if (requests.length === 3)
        return route.fulfill({
          status: 409,
          json: {
            error: { code: "CONTENT_ACCESS_CONFLICT", message: "Conflict" },
          },
        });
      const enabled = requests.length < 3;
      return route.fulfill({
        json: {
          enabled,
          canEnable: true,
          version: enabled ? version : "b".repeat(64),
        },
      });
    });
    const dialog = page.getByRole("dialog");
    const cancel = dialog.locator("[data-dialog-cancel]");
    const submit = dialog.locator('button[type="submit"]');
    const open = async () => {
      const action = page.locator("[data-content-access]");
      if (!(await action.isVisible()))
        await page.locator(".row-options summary").first().click();
      expect(await action.textContent()).toBe("Girdi dosyalarını indirme izni");
      await action.click();
      await dialog.waitFor();
    };
    await open();
    expect(await dialog.locator("h2").textContent()).toBe(
      "Diğer kullanıcıların girdi dosyalarını indirme izni kaldırılsın mı?",
    );
    expect(await dialog.locator("strong").textContent()).toBe(name);
    expect(await dialog.locator("code").textContent()).toBe(id);
    await expectPermissionReview(page, "tr", type);
    await dialog
      .getByText("Şu anda indirme izni var.", { exact: true })
      .waitFor();
    expect(
      await dialog
        .getByText("İzni kaldırmak API anahtarını iptal etmez.", {
          exact: true,
        })
        .count(),
    ).toBe(type === "admin_key" ? 1 : 0);
    expect(await cancel.textContent()).toBe(adminLabels("tr")("cancel"));
    expect(await cancel.textContent()).toBe("Vazgeç");
    expect(await submit.textContent()).toBe("İndirme iznini kaldır");
    expect(
      await dialog
        .getByRole("button", { name: "API anahtarını iptal et", exact: true })
        .count(),
    ).toBe(0);
    expect(await cancel.textContent()).not.toBe(await submit.textContent());
    await cancel.click();
    await dialog.waitFor({ state: "hidden" });
    const target = { type, id };
    expect(requests).toEqual([target]);
    await open();
    await expectPermissionReview(page, "tr", type);
    await submit.click();
    await dialog.getByText(adminLabels("tr")("contentAccessChanged")).waitFor();
    expect(await submit.isDisabled()).toBe(true);
    await cancel.click();
    await dialog.waitFor({ state: "hidden" });
    await open();
    expect(await dialog.locator("h2").textContent()).toBe(
      "Diğer kullanıcıların girdi dosyalarını indirmeye izin verilsin mi?",
    );
    await dialog
      .getByText("Şu anda indirme izni yok.", { exact: true })
      .waitFor();
    expect(await dialog.locator("strong").textContent()).toBe(name);
    expect(await dialog.locator("code").textContent()).toBe(id);
    await expectPermissionReview(page, "tr", "grant");
    expect(await submit.textContent()).toBe("İndirmeye izin ver");
    expect(requests).toEqual([
      target,
      target,
      { ...target, enabled: false, expectedVersion: version },
      target,
    ]);
    expect(mutations).toEqual([]);
    expect(errors).toEqual([]);
  },
);

it.each([
  ["keys", "[data-k-revoke]", "/admin/api/v1/api-keys/key-fixture/revoke"],
  [
    "accounts",
    "[data-a-status]",
    `/admin/api/v1/service-accounts/${accountId}/disable`,
  ],
])(
  "uses the guarded management request on the %s page",
  async (kind, selector, path) => {
    const { page, errors, mutations } = await fixture(kind);
    await page.locator(".row-options summary").first().click();
    await page.locator(selector).click();
    const dialog = page.locator("dialog[open]");
    expect(await dialog.locator("h2").textContent()).toBe(
      messages(
        kind === "keys" ? "revokeKeyQuestion" : "disableServiceAccountQuestion",
      ),
    );
    expect(
      await dialog.locator('.notice.warning[data-icon="warning"]').count(),
    ).toBe(1);
    expect(await dialog.locator(".tz").count()).toBe(0);
    expect(mutations).toEqual([]);
    await page.locator('dialog button[type="submit"]').click();
    await expect
      .poll(() => page.locator("#success").textContent())
      .not.toBe("");
    expect(mutations).toEqual([{ path, csrf: "fixture-csrf", body: "{}" }]);
    expect(errors).toEqual([]);
  },
);

it("pages by cursor and searches API key accounts beyond the first 50 results", async () => {
  const { page, errors, accountState } = await fixture("keys", {
    pagedAccounts: true,
  });
  await page.locator("#key-create").click();
  const select = page.locator('[name="account"]');
  const next = page.locator("[data-account-next]");
  const search = page.locator("[data-account-search]");
  const later = select.locator(`option[value="${requestedId}"]`);
  expect(await select.locator("option").count()).toBe(50);
  expect(await later.count()).toBe(0);

  const query = page.locator("[data-account-query]");
  await query.fill("別ページ");
  await search.click();
  await later.waitFor({ state: "attached" });
  expect(await select.locator("option").count()).toBe(3);
  expect(await next.isDisabled()).toBe(true);
  await select.selectOption(requestedId);

  await query.clear();
  await search.click();
  await expect.poll(() => next.isEnabled()).toBe(true);
  expect(await select.inputValue()).toBe(requestedId);

  await next.click();
  await expect.poll(() => search.isEnabled()).toBe(true);
  expect(await next.isDisabled()).toBe(true);
  expect(await select.locator("option").count()).toBe(2);
  expect(
    await select.locator(`option[value="${disabledAccountId}"]`).count(),
  ).toBe(0);
  expect(await select.inputValue()).toBe(requestedId);

  expect(accountState.requests).toEqual([
    "/service-accounts",
    "/service-accounts?" +
      new URLSearchParams({ pageSize: "50", query: "別ページ" }).toString(),
    "/service-accounts?pageSize=50",
    "/service-accounts?pageSize=50&cursor=next-account",
  ]);
  expect(errors).toEqual([]);
});

it.each([
  [disabledAccountId, messages("theSpecifiedServiceAccountIsDisabled")],
  [
    missingAccountId,
    "[SERVICE_ACCOUNT_NOT_FOUND] Service account does not exist",
  ],
])(
  "rejects a disabled or missing URL preselection (%s)",
  async (id, message) => {
    const { page, errors, accountState, mutations } = await fixture("keys", {
      query: `?account=${id}`,
      pagedAccounts: true,
      initialError: message,
    });
    expect(await page.locator("#error").isVisible()).toBe(true);
    expect(await page.locator("#key-create").count()).toBe(0);
    expect(accountState.requests).toEqual([
      "/service-accounts",
      `/service-accounts/${id}`,
    ]);
    expect(mutations).toEqual([]);
    expect(errors).toEqual([]);
  },
);

it("reports a rejected key issuance for an account disabled after selection", async () => {
  const { page, errors, accountState, mutations } = await fixture("keys", {
    query: `?account=${requestedId}`,
    pagedAccounts: true,
  });
  await page.locator("#key-create").click();
  const dialog = page.getByRole("dialog");
  const select = dialog.locator('[name="account"]');
  const submit = dialog.locator('button[type="submit"]');
  expect(await select.inputValue()).toBe(requestedId);
  await dialog.locator('[name="name"]').fill("Disabled account");
  accountState.disabled = true;
  await submit.click();
  await dialog
    .getByRole("alert")
    .filter({ hasText: "[SERVICE_ACCOUNT_NOT_FOUND]" })
    .waitFor();
  expect(await submit.isEnabled()).toBe(true);
  expect(await page.locator("[data-issued-credential]").count()).toBe(0);
  expect(mutations.map(({ path }) => path)).toEqual([fixtureIssuancePath]);

  await dialog.locator("[data-account-query]").fill("別ページ");
  await dialog.locator("[data-account-search]").click();
  await dialog
    .locator("[data-account-error]")
    .filter({ hasText: messages("noData") })
    .waitFor();
  expect(await select.locator(`option[value="${requestedId}"]`).count()).toBe(
    0,
  );
  expect(await select.inputValue()).toBe("");
  expect(errors).toEqual([]);
});

it("submits a pending TeX operation once and restores the confirmation after a request failure", async () => {
  const { page, errors } = await fixture("tex");
  const response = holdResponse();
  const requests: Array<{
    method: string;
    csrf: string | undefined;
    reason: string;
  }> = [];
  await page.route(origin + texApplyPath, async (route) => {
    const request = route.request();
    const { reason } = request.postDataJSON() as { reason: string };
    requests.push({
      method: request.method(),
      csrf: request.headers()["x-csrf-token"],
      reason,
    });
    await response.pending;
    await route.fulfill({
      status: 503,
      json: {
        error: {
          code: "TEX_MANAGER_UNAVAILABLE",
          message: "TeX Manager unavailable",
        },
      },
    });
  });

  await page.locator("#tex-apply").click();
  const dialog = page.getByRole("dialog");
  await dialog.locator("textarea").fill("Verify a failed TeX request");
  const submit = dialog.locator('button[type="submit"]');
  try {
    await submit.dblclick();
    expect(await submit.isDisabled()).toBe(true);
    await dialog
      .locator("form")
      .evaluate((form: HTMLFormElement) => form.requestSubmit());
    expect(await dialog.locator("[data-dialog-cancel]").isDisabled()).toBe(
      true,
    );
    expect(await dialog.locator(".dialog-close").isDisabled()).toBe(true);
  } finally {
    response.release();
  }
  await dialog
    .getByRole("alert")
    .filter({ hasText: "[TEX_MANAGER_UNAVAILABLE] TeX Manager unavailable" })
    .waitFor();
  expect(await submit.isEnabled()).toBe(true);
  expect(await dialog.locator("[data-dialog-cancel]").isEnabled()).toBe(true);
  expect(await dialog.locator(".dialog-close").isEnabled()).toBe(true);
  expect(requests).toEqual([
    {
      method: "POST",
      csrf: "fixture-csrf",
      reason: "Verify a failed TeX request",
    },
  ]);
  await submit.click();
  await dialog
    .getByRole("alert")
    .filter({ hasText: "TeX Manager unavailable" })
    .waitFor();
  expect(requests).toHaveLength(2);
  expect(errors).toEqual([]);
});

it.each(["lost reply", "missing ID"])(
  "keeps a TeX request unconfirmed after a %s even when another operation succeeds",
  async (receipt) => {
    const { page, errors } = await fixture("tex");
    const id = "imgop_scheduled";
    let submissions = 0,
      finished = false;
    await page.route(origin + texApplyPath, (route) => {
      submissions++;
      return receipt === "lost reply"
        ? route.abort("connectionreset")
        : route.fulfill({ status: 202, json: { status: "running" } });
    });
    await page.route(origin + texApi + "/state", (route) =>
      route.fulfill({
        json: {
          activeOperationId: submissions && !finished ? id : null,
          lastOperationId: submissions ? id : null,
          previous: { snapshotDate: "2026-10-01" },
        },
      }),
    );
    await page.route(origin + texOperationsPath + id, (route) => {
      finished = true;
      return route.fulfill({ json: { id, status: "succeeded" } });
    });
    await page.locator("#tex-apply").click();
    await page.locator("dialog textarea").fill("Review TeX update");
    await page.locator('dialog button[type="submit"]').click();
    await page
      .locator(`#tex-operation [data-operation-id="${id}"]`)
      .getByText(messages("completedSuccessfully"), { exact: true })
      .waitFor();
    await page.locator("#tex-rollback:enabled").waitFor();
    expect(await page.locator("#tex-apply").isEnabled()).toBe(true);
    expect(await page.locator("#tex-receipt-warning").isVisible()).toBe(true);
    expect(await page.locator("#success").textContent()).toBe("");
    expect(submissions).toBe(1);
    expect(errors).toEqual([]);
  },
);

it.each(["operation failed", "monitor unavailable"])(
  "shows an error and restores TeX operation controls when %s",
  async (failure) => {
    const { page, errors } = await fixture("tex");
    const operation = { id: "texop_fixture", status: "running" };
    const firstPoll = holdResponse();
    let polls = 0;
    await page.route(origin + texApplyPath, (route) =>
      route.fulfill({ status: 202, json: operation }),
    );
    await page.route(
      origin + texOperationsPath + operation.id,
      async (route) => {
        polls++;
        await firstPoll.pending;
        await route.fulfill(
          failure === "operation failed"
            ? {
                json: {
                  ...operation,
                  status: "failed",
                  error: "TeX verification failed",
                },
              }
            : { status: 503, json: {} },
        );
      },
    );

    const apply = page.locator("#tex-apply");
    await apply.click();
    const dialog = page.getByRole("dialog");
    await dialog.locator("textarea").fill("Verify TeX monitoring");
    try {
      await dialog.locator('button[type="submit"]').click();
      await expect.poll(() => polls).toBe(1);
      expect(await apply.isDisabled()).toBe(true);
      expect(await page.locator("#tex-cleanup").isDisabled()).toBe(true);
    } finally {
      firstPoll.release();
    }
    if (failure === "monitor unavailable") {
      await page.locator("#content.outdated").waitFor();
      expect(await apply.isDisabled()).toBe(true);
      await page.evaluate(() =>
        document.dispatchEvent(new Event("visibilitychange")),
      );
      await page.locator(".livebar.stale").waitFor();
      expect(await page.locator("#tex-operation pre").count()).toBe(1);
      await page.route(origin + texOperationsPath + operation.id, (route) =>
        route.fulfill({
          json: {
            ...operation,
            status: "failed",
            error: "TeX verification failed",
          },
        }),
      );
      await page.evaluate(() =>
        document.dispatchEvent(new Event("visibilitychange")),
      );
    }
    const failureText = "TeX verification failed";
    const failureNotice = page.getByText(failureText, { exact: true });
    await failureNotice.waitFor();
    expect(await failureNotice.count()).toBe(1);
    expect(
      await page
        .locator("#tex-operation details[open] .operation-error")
        .innerText(),
    ).toBe(failureText);
    expect(await page.locator("#tex-operation ol").isVisible()).toBe(false);
    expect(await page.locator("#error").textContent()).toBe("");
    await expect.poll(() => apply.isEnabled()).toBe(true);
    expect(await page.locator("#tex-cleanup").isEnabled()).toBe(true);
    expect(await page.locator("#tex-rollback").isDisabled()).toBe(true);
    expect(polls).toBe(failure === "operation failed" ? 1 : 2);
    expect(errors).toEqual([]);
  },
);

it("edits Weekly and security TeX policy independently and confirms a fixed selection", async () => {
  const { page, errors } = await fixture("tex");
  const state = {
    desired: {
      selector: { mode: "latest", value: null as string | null },
      languages: [],
    },
    updatePolicy: {
      effectiveNormalAutoUpdateMode: "weekly",
      securityAutoUpdateEnabled: true,
      securityAutoUpdateStatus: "awaiting-trusted-evidence",
    },
  };
  const policies: unknown[] = [];
  await page.route(origin + texApi + "/state", (route) =>
    route.fulfill({ json: state }),
  );
  await page.route(origin + texApi + "/update-policy", (route) => {
    const input = route.request().postDataJSON() as {
      normalAutoUpdateMode?: string;
      securityAutoUpdateEnabled?: boolean;
    };
    policies.push(input);
    if (input.normalAutoUpdateMode !== undefined)
      state.updatePolicy.effectiveNormalAutoUpdateMode =
        input.normalAutoUpdateMode;
    if (input.securityAutoUpdateEnabled !== undefined) {
      state.updatePolicy.securityAutoUpdateEnabled =
        input.securityAutoUpdateEnabled;
      state.updatePolicy.securityAutoUpdateStatus =
        input.securityAutoUpdateEnabled
          ? "awaiting-trusted-evidence"
          : "disabled";
    }
    return route.fulfill({ json: state.updatePolicy });
  });
  await page.reload();
  const editPolicy = page.locator("#tex-policy-edit");
  await editPolicy.click();
  const policy = page.locator("#tex-update-policy-form");
  const normal = policy.locator('[name="normal"]');
  const security = policy.locator('[name="security"]');
  await expect.poll(() => normal.inputValue()).toBe("weekly");
  expect(await security.inputValue()).toBe("true");
  expect(await page.locator("#tex-policy").textContent()).toContain(
    messages("texSecurityAwaitingEvidence"),
  );
  await security.selectOption("false");
  await policy.locator('[name="reason"]').fill("Disable security updates");
  await policy.locator("[type=submit]").click();
  await expect.poll(() => policies.length).toBe(1);
  await page
    .locator("#tex-policy")
    .getByText(messages("disabled"), { exact: false })
    .first()
    .waitFor();
  await editPolicy.click();
  expect(await policy.locator('[name="reason"]').inputValue()).toBe("");
  expect(await normal.inputValue()).toBe("weekly");
  await normal.selectOption("monthly");
  await policy.locator('[name="reason"]').fill("Switch cadence");
  await policy.locator("[type=submit]").click();
  await expect.poll(() => policies.length).toBe(2);
  await page
    .locator("#tex-policy")
    .getByText(messages("texUpdateMonthly"), { exact: true })
    .waitFor();
  expect(policies).toEqual([
    { securityAutoUpdateEnabled: false, reason: "Disable security updates" },
    { normalAutoUpdateMode: "monthly", reason: "Switch cadence" },
  ]);

  const digest = `sha256:${"a".repeat(64)}`;
  const operation = { id: "imgop_fixed", status: "succeeded" };
  const applyRequests: unknown[] = [];
  await page.route(origin + texApplyPath, (route) => {
    applyRequests.push(route.request().postDataJSON() as unknown);
    state.desired.selector = { mode: "digest", value: digest };
    state.updatePolicy.effectiveNormalAutoUpdateMode = "manual";
    return route.fulfill({ status: 202, json: operation });
  });
  await page.locator("#tex-image-mode").selectOption("digest");
  await page.locator("#tex-image-value").fill(digest);
  await page.locator("#tex-apply").click();
  const dialog = page.locator("dialog");
  expect(await dialog.locator("dl").textContent()).toContain(
    messages("texUpdateManual"),
  );
  await dialog.locator("textarea").fill("Pin runtime");
  await dialog.locator('button[type="submit"]').click();
  await page
    .locator("#tex-policy")
    .getByText(messages("texUpdateManual"), { exact: true })
    .waitFor();
  await editPolicy.click();
  expect(await security.inputValue()).toBe("false");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  const refresh = page.getByRole("button", {
    name: messages("checkForScheduledTexUpdates"),
  });
  expect(await refresh.isDisabled()).toBe(true);
  expect(await refresh.getAttribute("aria-describedby")).toBe(
    "tex-normal-label tex-normal-mode tex-security-label tex-security-mode",
  );
  for (const [id, key] of [
    ["tex-normal-label", "normalTexUpdates"],
    ["tex-normal-mode", "texUpdateManual"],
    ["tex-security-label", "securityTexUpdates"],
    ["tex-security-mode", "disabled"],
  ] as const) {
    const setting = page.locator("#" + id);
    expect(await setting.isVisible()).toBe(true);
    expect(await setting.textContent()).toBe(messages(key));
  }
  expect(await page.locator("#tex-policy").innerText()).not.toContain(
    "更新は自動で確認しません。",
  );
  expect(applyRequests).toEqual([
    {
      selector: { mode: "digest", value: digest },
      languages: [],
      rebuildIfMissing: true,
      reason: "Pin runtime",
    },
  ]);
  expect(errors).toEqual([]);
});

it.each(["saved selector", "active digest"])(
  "keeps the Monthly Base selected when applying a language change (%s)",
  async (selection) => {
    const { page, errors } = await fixture("tex");
    const month = { mode: "monthly", value: "2026-12" };
    const language = "collection-langjapanese";
    const savedMonthly = selection === "saved selector";
    await page.route(origin + texApi + "/state", (route) =>
      route.fulfill({
        json: {
          desired: {
            selector: savedMonthly ? month : { mode: "latest", value: null },
            languages: [],
          },
          current: savedMonthly
            ? null
            : {
                selector: { mode: "digest", value: `sha256:${"a".repeat(64)}` },
                periodSelector: month,
              },
          updatePolicy: { effectiveNormalAutoUpdateMode: "monthly" },
        },
      }),
    );
    await page.route(origin + texApi + "/images", (route) =>
      route.fulfill({
        json: { monthly: ["2026-12", "2026-11"] },
      }),
    );
    await page.route(origin + texApi + "/languages", (route) =>
      route.fulfill({
        json: {
          items: [
            { id: language, name: "Japanese" },
            { id: "fr", description: "French" },
          ],
        },
      }),
    );
    await page.route(origin + texApplyPath, (route) =>
      route.fulfill({
        status: 202,
        json: { id: "imgop_monthly", status: "succeeded" },
      }),
    );
    await page.reload();
    await page.getByRole("checkbox", { name: "日本語" }).check();
    await page.getByRole("checkbox", { name: "フランス語" }).waitFor();
    await page
      .getByText(messages("languageDisplaySettings"), { exact: true })
      .waitFor();
    expect(await page.locator("#tex-image-mode").inputValue()).toBe(month.mode);
    expect(await page.locator("#tex-image-value").inputValue()).toBe(
      month.value,
    );
    expect(
      await page.locator('#tex-image-values option[value="2026-11"]').count(),
    ).toBe(1);

    await page.locator("#tex-apply").click();
    const dialog = page.getByRole("dialog");
    await dialog.locator("textarea").fill("Add Japanese support");
    const [response] = await Promise.all([
      page.waitForResponse(origin + texApplyPath),
      dialog.locator('button[type="submit"]').click(),
    ]);
    expect(response.request().postDataJSON()).toEqual({
      selector: month,
      languages: [language],
      rebuildIfMissing: true,
      reason: "Add Japanese support",
    });
    expect(errors).toEqual([]);
  },
);

it("selects a TeX revision in the date field", async () => {
  const { page, errors } = await fixture("tex");
  const revision = { mode: "revision", value: "2026-12-03-r2" };
  await page.route(origin + texApi + "/state", (route) =>
    route.fulfill({
      json: {
        desired: {
          selector: { mode: "digest", value: `sha256:${"a".repeat(64)}` },
          languages: [],
        },
        current: {
          selector: { mode: "digest", value: `sha256:${"a".repeat(64)}` },
          periodSelector: revision,
          snapshotDate: "2026-12-03",
        },
        previous: {
          selector: { mode: "date", value: "2026-12-03" },
          snapshotDate: "2026-12-03",
        },
      },
    }),
  );
  await page.route(origin + texApi + "/images", (route) =>
    route.fulfill({
      json: {
        daily: ["2026-12-03"],
        revisions: ["2026-12-03-r3", revision.value],
      },
    }),
  );
  await page.route(origin + texApplyPath, (route) =>
    route.fulfill({
      status: 202,
      json: { id: "imgop_revision", status: "succeeded" },
    }),
  );
  // The page reads the image catalogue on load. Live updates only read state.
  await page.reload();
  await expect
    .poll(() => page.locator("#tex-image-value").inputValue())
    .toBe(revision.value);
  const shownVersion = (title: Parameters<typeof messages>[0]) =>
    page
      .locator("#tex-environments > section")
      .filter({
        has: page.getByRole("heading", { name: messages(title), exact: true }),
      })
      .locator("dd")
      .first()
      .textContent();
  expect(await shownVersion("currentEnvironment")).toBe(revision.value);
  expect(await shownVersion("previousWorkingEnvironment")).toBe("2026-12-03");
  expect(await page.locator("#tex-image-mode").inputValue()).toBe("date");
  expect(
    await page
      .locator('#tex-image-values option[value="2026-12-03-r3"]')
      .count(),
  ).toBe(1);

  await page.locator("#tex-image-value").fill("2026-12-03-r3");
  await page.locator("#tex-apply").click();
  const dialog = page.getByRole("dialog");
  await dialog.locator("textarea").fill("Newer Debian packages");
  const [response] = await Promise.all([
    page.waitForResponse(origin + texApplyPath),
    dialog.locator('button[type="submit"]').click(),
  ]);
  expect(response.request().postDataJSON()).toMatchObject({
    selector: { mode: "revision", value: "2026-12-03-r3" },
  });
  expect(errors).toEqual([]);
});

it("labels an expired checkpoint's previous security check as history", async () => {
  const { page, errors } = await fixture("tex");
  await page.route(origin + texApi + "/state", (route) =>
    route.fulfill({
      json: {
        updatePolicy: {
          effectiveNormalAutoUpdateMode: "weekly",
          securityAutoUpdateEnabled: true,
          securityAutoUpdateStatus: "awaiting-trusted-evidence",
          lastSecurityCheckStatus: "no-applicable-advisory",
          securityCheckedAt: "2026-12-03T12:00:00.000Z",
        },
      },
    }),
  );
  await page.reload();
  const form = page.locator("#tex-policy");
  await expect
    .poll(() => form.textContent())
    .toContain(messages("texSecurityAwaitingEvidence"));
  expect(
    await form
      .locator("dl.kv")
      .filter({
        has: page.locator("dt", { hasText: messages("lastVerification") }),
      })
      .last()
      .textContent(),
  ).toContain(messages("texSecurityNoApplicableAdvisory"));
  expect(await form.locator("dd dl,dd p").count()).toBe(0);
  expect(
    await form
      .locator("time")
      .evaluate((el) => el.closest("dd")?.previousElementSibling?.textContent),
  ).toBe(messages("checkedAt"));
  expect(await form.locator("time").getAttribute("datetime")).toBe(
    "2026-12-03T12:00:00.000Z",
  );
  expect(errors).toEqual([]);
});

it("shows the signed fix and enables the security check in Manual mode", async () => {
  const { page, errors } = await fixture("tex");
  await page.route(origin + texApi + "/state", (route) =>
    route.fulfill({
      json: {
        current: {
          securityUpdate: { advisoryIds: ["LR-1"], cves: ["CVE-2026-12345"] },
        },
        updatePolicy: {
          effectiveNormalAutoUpdateMode: "manual",
          securityAutoUpdateEnabled: true,
          securityAutoUpdateStatus: "security-update-applied",
          securityCheckedAt: "2026-12-03T12:00:00.000Z",
        },
      },
    }),
  );
  await page.reload();
  await expect
    .poll(() => page.locator("#tex-policy").textContent())
    .toContain(messages("texSecurityUpdateApplied"));
  expect(await page.getByText("LR-1, CVE-2026-12345").isVisible()).toBe(true);
  expect(messages("overrideTexSecurityUpdate")).toBe(
    "セキュリティの問題がある環境や、修正前の環境を使うことを許可する",
  );
  expect(
    await page.locator("#tex-policy dd").first().locator("code").count(),
  ).toBe(0);
  const override = page.getByRole("checkbox", {
    name: messages("overrideTexSecurityUpdate"),
  });
  expect(await override.isChecked()).toBe(false);
  await override.check();
  await page.locator("#tex-apply").click();
  const dialog = page.getByRole("dialog");
  expect(await dialog.locator("dl").textContent()).toContain(
    messages("overrideTexSecurityUpdate"),
  );
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  expect(
    await page
      .getByRole("button", {
        name: messages("checkForSignedTexSecurityAdvisories"),
      })
      .isEnabled(),
  ).toBe(true);
  expect(errors).toEqual([]);
});

it.each([true, false])(
  "shows the advisory warning and retry time (confirmed affected: %s)",
  async (affected) => {
    const { page, errors } = await fixture("tex");
    const status = affected ? "affected" : "advisory-check-failed";
    await page.route(origin + texApi + "/state", (route) =>
      route.fulfill({
        json: {
          updatePolicy: {
            effectiveNormalAutoUpdateMode: "manual",
            securityAutoUpdateEnabled: true,
            securityAutoUpdateStatus: status,
            lastSecurityCheckStatus: status,
            securityCheckedAt: "2026-12-03T12:00:00.000Z",
          },
          [affected
            ? "runningAffectedImage"
            : "unresolvedAdvisoryApplicability"]: {
            message: affected
              ? "Running an affected image"
              : "Cannot verify advisory applicability for the configured Runtime",
            advisoryIds: ["LR-RENDER"],
            ...(affected
              ? {
                  advisories: [
                    {
                      id: "LR-RENDER",
                      cves: ["CVE-2026-12345"],
                      severity: "HIGH",
                      fixedDigest: null,
                    },
                  ],
                }
              : {}),
            cves: ["CVE-2026-12345"],
            retryAt: "2026-12-03T13:00:00.000Z",
          },
        },
      }),
    );
    await page.reload();
    const warning = page.getByRole("alert").filter({
      hasText: messages(
        affected ? "texRunningAffectedImage" : "texSecurityBaseUnidentified",
      ),
    });
    await expect
      .poll(() => warning.textContent())
      .toContain("LR-RENDER, CVE-2026-12345");
    if (affected) {
      expect(await warning.textContent()).toContain(messages("texHigh"));
      expect(await warning.textContent()).toContain(messages("texNoFix"));
      expect(
        await page
          .getByText(messages("texRunningAffectedImage"), { exact: true })
          .count(),
      ).toBe(1);
    }
    expect(
      await page.locator("#tex-policy time").getAttribute("datetime"),
    ).toBe("2026-12-03T12:00:00.000Z");
    expect(await warning.locator("p").count()).toBe(affected ? 1 : 2);
    expect(errors).toEqual([]);
  },
);

it.each([
  ["no-applicable-advisory", "texSecurityNoApplicableAdvisory"],
  ["awaiting-trusted-evidence", "texSecurityAwaitingEvidence"],
] as const)(
  "shows the %s recheck result after recovery to v1.7.2",
  async (status, label) => {
    const { page, errors } = await fixture("tex");
    const reason =
      "Signed-advisory protection and automatic TeX image refresh are paused while the recovery release is active.";
    await page.route(origin + texApi + "/state", (route) =>
      route.fulfill({
        json: {
          lastSecurityDowngradeCheck: {
            reason,
            releaseId: "v1.7.2",
            pausedAt: "2026-12-03T11:00:00.000Z",
            checkedAt: "2026-12-03T12:00:00.000Z",
            status,
          },
        },
      }),
    );
    await page.reload();
    const notice = page
      .locator("#tex-info .notice")
      .filter({ hasText: messages("texRecoveryPause") });
    await expect.poll(() => notice.textContent()).toContain(messages(label));
    expect(await notice.textContent()).toContain("v1.7.2");
    expect(errors).toEqual([]);
  },
);

it("keeps the Japanese local build option on one line at 390px", async () => {
  const { page, errors } = await fixture("tex");
  const option = page.locator("#tex-rebuild-missing + span");
  await page.setViewportSize({ width: 390, height: 844 });
  await checkTextReflow(option);
  expect(await option.textContent()).toBe(messages("buildOnThisServerIfNo"));
  await checkSingleLine(option);
  await page.setViewportSize({ width: 320, height: 800 });
  await checkTextReflow(option);
  expect(errors).toEqual([]);
});

it.each(["ja", "en"] as const)(
  "reads retained TeX history on demand and displays escaped errors and Debian pins in %s",
  async (locale) => {
    const messages = adminLabels(locale);
    const { page, errors } = await fixture("tex", { locale });
    const sha = "sha256:" + "a".repeat(64);
    await page.route(origin + texApi + "/state", (route) =>
      route.fulfill({
        json: {
          desired: { autoUpdate: true },
          updatePolicy: {
            effectiveNormalAutoUpdateMode: "weekly",
            securityAutoUpdateStatus: "awaiting-trusted-evidence",
            lastSecurityCheckStatus: "affected",
            securityCheckedAt: "2026-12-03T12:00:00.000Z",
          },
          current: {
            debianImageDigest: sha,
            debianSnapshot: "20261201T235959Z",
            languages: ["ja", "fr"],
          },
          previous: { baseDigest: sha, snapshotDate: "2026-12-01" },
          runningAffectedImage: {
            advisoryIds: ["LR-1", "LR-2"],
            cves: [],
            retryAt: null,
            advisories: [sha, "sha256:" + "b".repeat(64)].map(
              (fixedDigest, i) => ({
                id: "LR-" + String(i + 1),
                severity: "HIGH",
                cves: [],
                fixedDigest,
              }),
            ),
          },
        },
      }),
    );
    await page.route(origin + texApi + "/operations", (route) =>
      route.fulfill({
        json: {
          items: [
            {
              id: "operation",
              type: "apply",
              status: "failed",
              startedAt: "2026-12-03T00:00:00Z",
              error: "Verification failed",
            },
            {
              id: "imgop_history",
              type: "refresh",
              status: "failed",
              updateReason: "security",
              startedAt: "2026-12-02T00:00:00Z",
              error: "<b>validation failed</b>",
            },
          ],
        },
      }),
    );
    let logReads = 0;
    await page.route(origin + texApi + "/operations/operation", (route) => {
      logReads++;
      return route.fulfill({
        json: { id: "operation", status: "failed", log: "<b>verification</b>" },
      });
    });
    await page.reload();
    await page.locator("#tex-history summary").click();
    const history = page.locator("#tex-history");
    await expect
      .poll(() => history.textContent())
      .toContain("<b>validation failed</b>");
    expect(await history.textContent()).toContain(
      messages("securityTexUpdates"),
    );
    expect(await history.innerText()).toContain(messages("texApplyHistory"));
    expect(await page.locator("#tex-policy").innerText()).toContain(
      messages("couldNotVerifyStatus"),
    );
    expect(await page.locator("#tex-policy").innerText()).toContain(
      messages("texSecurityAwaitingEvidence"),
    );
    expect(
      await page
        .getByText(messages("texRunningAffectedImage"), { exact: true })
        .count(),
    ).toBe(1);
    expect(
      await page.locator("#tex-environments section").first().innerText(),
    ).toContain(messages("texLanguages"));
    if (locale === "en") {
      expect(await page.locator("#tex-refresh").innerText()).toBe(
        "Check for updates now",
      );
      expect(await page.locator(".langs-set legend").innerText()).toContain(
        "Languages",
      );
    }
    const failed = history.locator("li").first();
    expect(await failed.locator(":scope > .state").innerText()).toBe(
      messages("failed"),
    );
    expect(await failed.locator(":scope > time").getAttribute("datetime")).toBe(
      "2026-12-03T00:00:00Z",
    );
    expect(
      await page
        .getByText(messages("buildingTheEnvironmentCanTakeTens"), {
          exact: true,
        })
        .count(),
    ).toBe(1);
    expect(await page.locator("#tex-image-form").innerText()).toContain(
      messages("buildingTheEnvironmentCanTakeTens"),
    );
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await checkSingleLine(failed.locator("time"));
      await checkStatusAlignment(failed, ":scope > strong");
      if (width === 1280) await checkStatusAlignment(failed, ":scope > time");
      expect(
        await failed.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
      expect(
        await failed
          .locator(":scope > .warnline")
          .evaluate((el) => getComputedStyle(el).gridColumnEnd),
      ).toBe("-1");
    }
    const log = failed.locator("details");
    expect(await log.locator("summary").innerText()).toBe(
      messages("detailedLog"),
    );
    expect(await log.locator("code").isHidden()).toBe(true);
    expect(logReads).toBe(0);
    await log.locator("summary").press("Enter");
    await expect
      .poll(() => log.locator("pre").textContent())
      .toBe("<b>verification</b>");
    expect(logReads).toBe(1);
    expect(await log.locator("b").count()).toBe(0);
    expect(await log.locator("code").innerText()).toBe("operation");
    expect(await history.innerText()).toContain(
      messages("texVerificationFailed"),
    );
    const warning = page
      .locator("#tex-info .notice")
      .filter({ hasText: "LR-1" });
    expect(await warning.innerText()).toContain(
      messages("texSeverity") + " " + messages("texHigh"),
    );
    expect(await warning.innerText()).not.toContain("sha256:");
    for (const width of [1920, 2560]) {
      await page.setViewportSize({ width, height: 1080 });
      await checkValueColumn(history.locator("li > :first-child"));
      await checkValueColumn(history.locator("li > :nth-child(2)"));
      const gap = await warning.evaluate((node) => {
        const next = document.getElementById("tex-environments");
        if (!next) throw new Error("Missing TeX environments");
        return (
          next.getBoundingClientRect().top - node.getBoundingClientRect().bottom
        );
      });
      expect(gap).toBeGreaterThanOrEqual(12);
    }
    const fixes = warning.locator("details");
    const kind = page.locator("#tex-inventory-form select");
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await checkSingleLine(fixes.first().locator("summary time"));
      const indent = await fixes
        .first()
        .locator("summary")
        .evaluate((summary) => {
          const text = document.createRange();
          text.selectNodeContents(summary);
          const lines = [...text.getClientRects()];
          const first = lines[0];
          if (!first) throw new Error("Missing fix label");
          return lines
            .filter((rect) => rect.top >= first.bottom && rect.width > 0)
            .every((rect) => rect.left >= first.left - 1);
        });
      expect(indent).toBe(true);
      await checkTextReflow(warning);
      expect(
        await kind.evaluate((node) => {
          const select = node as HTMLSelectElement;
          const style = getComputedStyle(select);
          const available =
            select.clientWidth -
            parseFloat(style.paddingLeft) -
            parseFloat(style.paddingRight);
          const context = document.createElement("canvas").getContext("2d");
          if (!context) throw new Error("Missing text metrics");
          context.font =
            style.fontWeight + " " + style.fontSize + " " + style.fontFamily;
          return Array.from(select.options).every(
            (option) => context.measureText(option.text).width <= available,
          );
        }),
      ).toBe(true);
    }
    expect(await fixes.first().innerText()).toContain("2026-12-01");
    expect(await fixes.last().innerText()).not.toContain("2026-12-01");
    await fixes.first().locator("summary").press("Enter");
    expect(await fixes.first().locator("code").innerText()).toBe(sha);
    await page.setViewportSize({ width: 320, height: 800 });
    await checkTextReflow(warning);
    await checkTextReflow(history);
    expect(
      await page
        .locator("#tex-inventory-form input")
        .getAttribute("placeholder"),
    ).toBe(messages("texSearchExample"));
    const details = await page.locator("#tex-fingerprints").textContent();
    expect(details).toContain(sha);
    expect(details).toContain("20261201T235959Z");
    expect(errors).toEqual([]);
  },
);

it("asks separately before sending a TeX rollback security override", async () => {
  const { page, errors } = await fixture("tex");
  await page.route(origin + texApi + "/state", (route) =>
    route.fulfill({
      json: {
        current: {
          baseDigest: `sha256:${"a".repeat(64)}`,
          securityUpdate: { advisoryIds: ["LR-1"], cves: ["CVE-2026-12345"] },
        },
        previous: { baseDigest: `sha256:${"b".repeat(64)}` },
        rollbackAffectedImage: {
          advisoryIds: ["LR-PREVIOUS"],
          cves: ["CVE-2026-9999"],
        },
      },
    }),
  );
  const requests: unknown[] = [];
  await page.route(origin + texApi + "/rollback", (route) => {
    requests.push(route.request().postDataJSON() as unknown);
    return route.fulfill({
      status: 409,
      json: {
        error: { code: "ROLLBACK_BLOCKED", message: "Rollback blocked" },
      },
    });
  });
  await page.reload();
  await page.locator("#tex-override-security-update").check();
  await page.locator("#tex-rollback").click();
  const dialog = page.getByRole("dialog");
  expect(await dialog.textContent()).toContain("LR-PREVIOUS, CVE-2026-9999");
  const override = dialog.getByRole("checkbox", {
    name: messages("overrideTexSecurityUpdate"),
  });
  expect(await override.isChecked()).toBe(false);
  await dialog.locator("textarea").fill("Recover the prior runtime");
  await dialog.locator('button[type="submit"]').click();
  await expect.poll(() => requests.length).toBe(1);
  await override.check();
  await dialog.locator('button[type="submit"]').click();
  await expect.poll(() => requests.length).toBe(2);
  expect(requests).toEqual([
    { reason: "Recover the prior runtime" },
    { reason: "Recover the prior runtime", overrideSecurityUpdate: true },
  ]);
  expect(errors).toEqual([]);
});

it.each([
  ["daily", "retentionDaily"],
  ["weekly", "retentionWeekly"],
  ["monthly", "texUpdateMonthly"],
] as const)(
  "checks for scheduled TeX updates with the saved %s cadence",
  async (mode, label) => {
    const { page, errors } = await fixture("tex");
    await page.route(origin + texApi + "/state", (route) =>
      route.fulfill({
        json: { updatePolicy: { effectiveNormalAutoUpdateMode: mode } },
      }),
    );
    await page.reload();
    await page.locator("#tex-policy-edit").click();
    const normal = page.locator('#tex-update-policy-form [name="normal"]');
    await expect.poll(() => normal.inputValue()).toBe(mode);
    await normal.selectOption("manual");
    await page.keyboard.press("Escape");
    await page
      .locator('dialog[aria-labelledby^="discard-title-"] .danger')
      .click();
    await page
      .getByRole("button", { name: messages("checkForScheduledTexUpdates") })
      .click();
    const dialog = page.getByRole("dialog");
    expect(await dialog.textContent()).toContain(
      messages("checkUsingSavedTexCadence").replace(
        "{cadence}",
        messages(label),
      ),
    );
    expect(errors).toEqual([]);
  },
);

it("ignores stale TeX polling responses on refresh and aborts monitoring on navigation", async () => {
  const { page, errors } = await fixture("tex");
  const stale = { id: "texop_stale", status: "running" };
  const current = { id: "texop_current", status: "running" };
  let stalePolls = 0;
  let currentPolls = 0;
  await page.route(origin + texApplyPath, (route) =>
    route.fulfill({ status: 202, json: stale }),
  );
  await page.route(origin + texOperationsPath + stale.id, (route) => {
    stalePolls++;
    if (stalePolls > 1)
      return route.fulfill({ json: { ...stale, status: "succeeded" } });
    return route.fulfill({
      json: { ...stale, status: "failed", error: "Obsolete TeX failure" },
    });
  });
  await page.route(origin + texApi + "/state", (route) =>
    route.fulfill({ json: { activeOperationId: current.id } }),
  );
  await page.route(origin + texOperationsPath + current.id, (route) => {
    currentPolls++;
    return route.fulfill({ json: current });
  });
  await page.evaluate(
    ({ staleId, currentId, operationsPath }) => {
      const fetchResponse = window.fetch.bind(window);
      let currentRequests = 0;
      window.fetch = async (input, init) => {
        const response = await fetchResponse(input, init);
        const path = new URL(response.url).pathname;
        if (
          (path === operationsPath + staleId &&
            !sessionStorage.getItem(staleId)) ||
          (path === operationsPath + currentId && ++currentRequests === 2)
        ) {
          const read = response.text.bind(response);
          response.text = async () => {
            const body = await read();
            const id = path.slice(operationsPath.length);
            init?.signal?.addEventListener(
              "abort",
              () => {
                sessionStorage.setItem(id, "aborted");
              },
              { once: true },
            );
            // The network read has finished, so aborting fetch alone cannot discard this body.
            await new Promise<void>((resolve) => {
              document.addEventListener("release-" + id, () => resolve(), {
                once: true,
              });
              document.body.dataset.pendingOperation = id;
            });
            requestAnimationFrame(() => {
              document.body.dataset.settledOperation = id;
            });
            return body;
          };
        }
        return response;
      };
    },
    {
      staleId: stale.id,
      currentId: current.id,
      operationsPath: texOperationsPath,
    },
  );

  await page.locator("#tex-apply").click();
  await page.locator("dialog textarea").fill("Start the original monitor");
  await page.locator('dialog button[type="submit"]').click();
  await page.locator(`body[data-pending-operation="${stale.id}"]`).waitFor();

  // A return to the tab aborts the previous read, even if the body was received.
  await page.evaluate((id) => {
    document.dispatchEvent(new Event("visibilitychange"));
    document.dispatchEvent(new Event("release-" + id));
  }, stale.id);
  await expect
    .poll(() => page.locator("body").getAttribute("data-settled-operation"))
    .toBe(stale.id);
  expect(
    await page.evaluate((id) => sessionStorage.getItem(id), stale.id),
  ).toBe("aborted");
  expect(await page.locator("#error").textContent()).toBe("");
  await page.locator(`[data-operation-id="${current.id}"]`).waitFor();
  await page.locator(`body[data-pending-operation="${current.id}"]`).waitFor();
  expect(currentPolls).toBe(2);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.locator('.side-nav a[href="/admin/docs/"]').click();
  await page.waitForURL(origin + "/admin/docs/");
  expect(
    await page.evaluate((id) => sessionStorage.getItem(id), current.id),
  ).toBe("aborted");

  await page.locator('.side-nav a[href="/admin/tex-environment/"]').click();
  await page.locator(`[data-operation-id="${current.id}"]`).waitFor();
  await expect.poll(() => currentPolls, { timeout: 5_000 }).toBe(4);
  expect(stalePolls).toBe(2);
  expect(await page.locator("#error").textContent()).toBe("");
  expect(errors).toEqual([]);
});

it("keeps refreshed TeX inventory results when an old response finishes", async () => {
  const { page, errors } = await fixture("tex");
  await page.route(/\/tex-environment\/inventory\/packages\?q=/, (route) => {
    const query = new URL(route.request().url()).searchParams.get("q");
    return route.fulfill({
      json: {
        total: 1,
        items: [`${query ?? ""}-package`],
        state: "not_checked",
      },
    });
  });
  await page.evaluate(() => {
    const fetchResponse = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const response = await fetchResponse(input, init);
      if (response.url.endsWith("?q=old")) {
        const read = response.text.bind(response);
        response.text = async () => {
          const body = await read();
          // Deliver an already-read body after refresh, even if fetch was aborted.
          await new Promise<void>((resolve) => {
            document.addEventListener(
              "release-old-inventory",
              () => resolve(),
              {
                once: true,
              },
            );
            document.body.dataset.inventoryPending = "true";
          });
          requestAnimationFrame(() => {
            document.body.dataset.inventorySettled = String(
              init?.signal?.aborted ?? false,
            );
          });
          return body;
        };
      }
      return response;
    };
  });
  const form = page.locator("#tex-inventory-form");
  const result = page.locator("#tex-inventory-result pre");
  await form.evaluate((node) => node.setAttribute("data-fixture-old", ""));
  await form.locator('input[name="query"]').fill("old");
  await form.getByRole("button").click();
  await page.waitForFunction(() => document.body.dataset.inventoryPending);

  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  expect(await page.locator("[data-fixture-old]").count()).toBe(1);
  await form.locator('input[name="query"]').fill("fresh");
  await form.getByRole("button").click();
  await expect.poll(() => result.textContent()).toBe("fresh-package");
  expect(await page.locator("#tex-inventory-result p").textContent()).toContain(
    messages("healthUnverified"),
  );

  await page.evaluate(() => {
    document.dispatchEvent(new Event("release-old-inventory"));
  });
  await page.waitForFunction(() => document.body.dataset.inventorySettled);
  expect(await result.textContent()).toBe("fresh-package");
  expect(
    await page.locator("body").getAttribute("data-inventory-settled"),
  ).toBe("true");
  expect(await page.locator("#error").textContent()).toBe("");
  expect(errors).toEqual([]);
});

it("opens the newly created Job with its engine after an administrator retry", async () => {
  const { page, errors, mutations, jobState } = await fixture("jobs", {
    query: `?job=${jobId}`,
  });
  await page.locator("#job-technical").waitFor({ state: "attached" });
  jobState.current = { ...job, status: "failed" };
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await page.locator("[data-j-retry]").waitFor({ state: "attached" });
  await page.locator("#job-actions summary").click();
  await page.locator("[data-j-retry]").click();
  await page.locator('dialog button[type="submit"]').click();
  await page.waitForURL(`${origin}/admin/jobs/?job=${retryId}`);
  await page.locator("#job-technical summary").click();
  const technical = page.locator("#job-technical dd code");
  expect(await technical.allTextContents()).toEqual(
    expect.arrayContaining(["main.tex", "xelatex"]),
  );
  expect(mutations).toEqual([
    {
      path: `/admin/api/v1/jobs/${jobId}/retry`,
      csrf: "fixture-csrf",
      body: "{}",
    },
  ]);
  expect(errors).toEqual([]);
});

it.each([
  ["Job", "retry", "[data-j-retry]"],
  ["SVG", "retry-svg", "[data-j-svg-retry]"],
])(
  "repeats an unanswered %s retry as the same request",
  async (_, action, button) => {
    const { page, jobState } = await fixture("jobs", {
      query: `?job=${jobId}`,
    });
    await page.locator("#job-technical").waitFor({ state: "attached" });
    const stage = { completedAt: null, errorCode: null, errorMessage: null };
    jobState.current = {
      ...job,
      status: "failed",
      artifacts_available: true,
      stages: {
        pdf: { ...stage, status: "succeeded", sha256: "a".repeat(64) },
        svg: { ...stage, status: "failed", attempt: 1 },
      },
    } as JobFixture;
    const keys: (string | undefined)[] = [];
    await page.route(
      `**/admin/api/v1/jobs/${jobId}/${action}`,
      async (route) => {
        keys.push(route.request().headers()["idempotency-key"]);
        if (keys.length === 2) await route.fulfill({ json: { id: retryId } });
        else await route.abort("connectionreset");
      },
    );
    await page.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange")),
    );
    await page.locator(button).waitFor({ state: "attached" });
    await page.locator("#job-actions summary").click();
    await page.locator(button).click();
    const submit = page.locator('dialog button[type="submit"]');
    await submit.click();
    await expect
      .poll(() => page.locator("dialog .dialog-error").textContent())
      .not.toBe("");
    await submit.click();
    await expect.poll(() => keys.length).toBe(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
  },
);

it("labels the source file list in English", async () => {
  const { page } = await fixture("sources", {
    locale: "en",
    query: "?source=" + sourceId,
  });
  expect(await page.locator("h2:has(+ .source-tree)").innerText()).toMatch(
    /^Files\s+1$/,
  );
});

it("repeats an unanswered input conversion and uses a new request for other choices", async () => {
  const { page } = await fixture("sources");
  await page.route(`**/admin/api/v1/sources/${sourceId}`, (route) =>
    route.fulfill({
      json: {
        id: sourceId,
        owner_user_id: userId,
        status: "ready",
        size: 100,
        sha256: "e".repeat(64),
        entrypoints: ["main.tex", "other.tex"],
        jobs: [],
        deletable: false,
        paths: ["main.tex", "other.tex"],
      },
    }),
  );
  await page.route("**/admin/api/v1/jobs/render-targets", (route) =>
    route.fulfill({
      json: {
        items: [
          {
            apiKeyId: "key_owner",
            apiKeyName: "Key",
            serviceAccountName: "Service",
            userId,
            userLabel: "Owner",
          },
        ],
      },
    }),
  );
  const sent: { key: string | undefined; entrypoint: string }[] = [];
  await page.route(
    `**/admin/api/v1/sources/${sourceId}/render`,
    async (route) => {
      const { entrypoint } = route.request().postDataJSON() as {
        entrypoint: string;
      };
      sent.push({
        key: route.request().headers()["idempotency-key"],
        entrypoint,
      });
      await route.abort("connectionreset");
    },
  );
  await page.goto(`${origin}/admin/sources/?source=${sourceId}`);
  await page.locator("#source-render").click();
  const dialog = page.locator("dialog[open]");
  const submit = dialog.locator('button[type="submit"]');
  const send = async (count: number) => {
    await submit.click();
    await expect.poll(() => sent.length).toBe(count);
    await expect.poll(() => submit.isEnabled()).toBe(true);
  };
  await send(1);
  await send(2);
  await dialog.locator("[name=entrypoint]").selectOption("other.tex");
  await send(3);
  expect(sent.map(({ entrypoint }) => entrypoint)).toEqual([
    "main.tex",
    "main.tex",
    "other.tex",
  ]);
  expect(sent[0]?.key).toBeTruthy();
  expect(sent[1]?.key).toBe(sent[0]?.key);
  expect(sent[2]?.key).not.toBe(sent[0]?.key);
});

it("keeps a job's chosen disclosures across a status refresh", async () => {
  const { page, errors, jobState } = await fixture("jobs", {
    query: `?job=${jobId}`,
  });
  await page.locator("#job-technical").waitFor({ state: "attached" });
  await page.locator("#job-technical summary").click();
  await page.locator("#artifact-panel summary").click();
  jobState.current = {
    ...job,
    status: "failed",
    duration_ms: 2500,
    error_message: "fixture error",
  };
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await expect
    .poll(() => page.locator(".error-summary").textContent())
    .toBe(messages("conversionFailed"));
  expect(await page.locator("#job-code").textContent()).toBe("fixture error");
  expect(
    await page.locator('#job-info dt:text-is("処理時間") + dd').innerText(),
  ).toBe("2.5秒");
  expect(await page.locator("#job-reason").isHidden()).toBe(true);
  expect(
    await page.locator("#job-technical").getAttribute("open"),
  ).not.toBeNull();
  expect(
    await page.locator("#artifact-panel").getAttribute("open"),
  ).not.toBeNull();
  expect(await page.locator(".error-summary + p").textContent()).toBe(
    messages("renderFailureHelp"),
  );
  expect(errors).toEqual([]);
});

it("checks a followed job less often while it waits for resources", async () => {
  const { page, errors, jobState } = await fixture("jobs", {
    query: `?job=${jobId}`,
  });
  await page.locator("#job-technical").waitFor({ state: "attached" });
  const timers = await holdLongTimers(page);
  jobState.current = {
    ...job,
    status: "queued",
    error_code: "HOST_RESOURCE_WAIT",
    error_message: "Awaiting resources",
  };
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await expect
    .poll(async () => (await timers.delays()).filter((d) => d < 30_000).at(-1))
    .toBeGreaterThanOrEqual(3_000);
  expect(
    (await timers.delays()).filter((d) => d < 30_000).at(-1),
  ).toBeLessThanOrEqual(5_000);
  expect(await page.locator("#job-code").textContent()).toBe(
    "HOST_RESOURCE_WAIT",
  );
  expect(await page.locator("#job-reason").textContent()).toBe(
    "Awaiting resources",
  );
  jobState.current = { ...job, status: "running", error_code: null };
  await timers.setHidden(false);
  await expect
    .poll(async () => (await timers.delays()).filter((d) => d < 30_000).at(-1))
    .toBeLessThan(1_600);
  expect(errors).toEqual([]);
});

it("logs out from the static API documentation with session-specific CSRF", async () => {
  const { page, errors, mutations } = await fixture("docs");
  await page.locator(".top .menu > summary").click();
  await page.locator("[data-session-logout]").click();
  await page.waitForURL(`${origin}/login/`);
  expect(mutations).toEqual([
    { path: "/auth/logout", csrf: "fixture-csrf", body: null },
  ]);
  expect(errors).toEqual([]);
});

it("navigates ungenerated pages, retries a pending PNG and does not fetch untouched pages", async () => {
  const { page, errors, jobState } = await fixture("jobs", {
    query: `?job=${jobId}`,
  });
  const requested: number[] = [];
  await page.route("**/admin/api/v1/jobs/*/previews/*", async (route) => {
    const number = Number(/page-(\d+)\.png/.exec(route.request().url())?.[1]);
    requested.push(number);
    if (number === 2 && requested.filter((p) => p === 2).length === 1)
      await route.fulfill({
        status: 503,
        json: { error: { code: "PREVIEW_PENDING" } },
        headers: { "Retry-After": "2" },
      });
    else await route.fulfill({ contentType: "image/png", body: previewPng });
  });
  jobState.current = {
    ...job,
    status: "succeeded",
    preview_page_count: 3,
    previews: [
      {
        open_url: `/admin/api/v1/jobs/${jobId}/previews/page-1.png`,
        relative_path: "previews/page-1.png",
        type: "preview",
        size: previewPng.length,
        sha256: "a".repeat(64),
      },
    ],
  };
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await page.locator("#job-preview").waitFor({ state: "visible" });
  expect(await page.locator("#preview-count").textContent()).toBe("1 / 3");
  await page.locator("#preview-next").click();
  await page.waitForFunction(
    () =>
      document.querySelector("#preview-message")?.textContent ===
      "プレビュー生成を待っています…",
  );
  await page.waitForFunction(() => {
    const img = document.querySelector<HTMLImageElement>("#job-preview");
    return Boolean(
      img &&
      !img.hidden &&
      img.alt === "2ページ目のプレビュー" &&
      img.naturalWidth > 0,
    );
  });
  expect(requested.filter((p) => p === 2)).toHaveLength(2);
  expect(requested).not.toContain(3);
  expect(await page.locator("#preview-count").textContent()).toBe("2 / 3");
  expect(errors).toEqual([]);
});

it("shows an SVG result retried elsewhere without reading the preview again", async () => {
  const { page, errors, jobState } = await fixture("jobs", {
    query: `?job=${jobId}`,
  });
  let previews = 0;
  await page.route("**/admin/api/v1/jobs/*/previews/*", async (route) => {
    previews++;
    await route.fulfill({ contentType: "image/png", body: previewPng });
  });
  const refresh = () =>
    page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  const file = (type: string, path: string) => ({
    open_url: `/admin/api/v1/jobs/${jobId}/artifacts/${path}`,
    relative_path: path,
    type,
    size: 5,
    sha256: "a".repeat(64),
  });
  jobState.current = {
    ...job,
    status: "failed",
    stages: {
      pdf: { status: "succeeded" },
      svg: { status: "failed", attempt: 1 },
    },
    artifacts: [file("pdf", "result.pdf")],
    preview_page_count: 1,
    previews: [
      {
        ...file("preview", "previews/page-1.png"),
        open_url: `/admin/api/v1/jobs/${jobId}/previews/page-1.png`,
      },
    ],
  };
  await refresh();
  await page.locator("#job-preview").waitFor();
  const retry = page.locator("[data-j-svg-retry]");
  await expect.poll(() => retry.count()).toBe(1);
  const read = previews;

  jobState.current = {
    ...jobState.current,
    status: "succeeded",
    stages: {
      pdf: { status: "succeeded" },
      svg: { status: "succeeded", attempt: 2 },
    },
    artifacts: [
      file("pdf", "result.pdf"),
      file("svg", "svg/objects/math-000001.svg"),
    ],
  };
  await refresh();
  await expect
    .poll(() => page.locator("#artifact-list").textContent())
    .toContain("svg/objects/math-000001.svg");
  expect(await page.locator("#job-state").textContent()).toBe("成功");
  expect(await retry.count()).toBe(0);
  expect(previews).toBe(read);
  expect(errors).toEqual([]);
});

it("shows the expected PNG size of the displayed page before saving it", async () => {
  const { page, errors, jobState } = await fixture("jobs", {
    query: `?job=${jobId}`,
  });
  const width = previewPng.readUInt32BE(16),
    height = previewPng.readUInt32BE(20);
  const requested: string[] = [];
  await page.route("**/admin/api/v1/jobs/*/previews/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.search)
      requested.push(`${url.pathname.split("/").at(-1)}${url.search}`);
    await route.fulfill({
      contentType: "image/png",
      body: previewPng,
      headers: {
        "X-Artifact-SHA256": createHash("sha256")
          .update(previewPng)
          .digest("hex"),
      },
    });
  });
  jobState.current = {
    ...job,
    status: "succeeded",
    preview_page_count: 2,
    preview_page_sizes: [{ width: 0.24, height: 0.24 }, null],
    previews: [
      {
        open_url: `/admin/api/v1/jobs/${jobId}/previews/page-1.png`,
        relative_path: "previews/page-1.png",
        type: "preview",
        size: previewPng.length,
        sha256: "a".repeat(64),
      },
    ],
  };
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await page.locator("#job-preview").waitFor({ state: "visible" });
  const settings = page.locator(".png-size");
  await settings.locator("summary").click();
  await settings.getByRole("spinbutton").fill("300");
  await settings.getByText(`予定寸法 ${width} × ${height} px`).waitFor();
  // A refreshed Job keeps the entered setting.
  jobState.current = {
    ...jobState.current,
    preview_page_count: 3,
    preview_page_sizes: [
      { width: 0.24, height: 0.24 },
      { width: 720, height: 720 },
      null,
    ],
  };
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await expect
    .poll(() => page.locator("#preview-count").textContent())
    .toBe("1 / 3");
  expect(await settings.getByRole("spinbutton").inputValue()).toBe("300");
  const download = page.waitForEvent("download");
  await settings.getByRole("button", { name: "PNGを保存" }).click();
  expect((await download).suggestedFilename()).toBe("page-1-dpi-300.png");
  expect(requested).toEqual(["page-1.png?dpi=300"]);

  const save = settings.getByRole("button", { name: "PNGを保存" });
  const value = settings.getByRole("spinbutton");
  const lines = settings.locator("form p");
  await page.locator("#preview-next").click();
  // At 401 DPI both edges fit, but the image exceeds 16 million pixels.
  await value.fill("401");
  const overLimit = [
    "予定寸法 4010 × 4010 px",
    "このページには大きすぎるサイズです。400 DPI 以下を指定してください。",
  ];
  expect(await save.isDisabled()).toBe(true);
  expect(await lines.allTextContents()).toEqual(overLimit);
  expect(await settings.getByText("大きすぎる").count()).toBe(1);
  expect(await settings.getByRole("status").isVisible()).toBe(true);
  await settings
    .locator("form")
    .evaluate((form: HTMLFormElement) => form.requestSubmit());
  expect(await save.isDisabled()).toBe(true);
  expect(await lines.allTextContents()).toEqual(overLimit);
  expect(requested).toEqual(["page-1.png?dpi=300"]);
  await value.fill("400");
  expect(await lines.allTextContents()).toEqual([
    "予定寸法 4000 × 4000 px",
    "",
  ]);
  expect(await save.isEnabled()).toBe(true);
  await value.fill("401");
  expect(await save.isDisabled()).toBe(true);
  await page.locator("#preview-next").click();
  expect(await lines.allTextContents()).toEqual([
    "保存前にPNGの寸法を計算できません。指定したサイズで保存を試せます。",
    "",
  ]);
  expect(await save.isEnabled()).toBe(true);
  const unknownDownload = page.waitForEvent("download");
  await save.click();
  expect((await unknownDownload).suggestedFilename()).toBe(
    "page-3-dpi-401.png",
  );
  expect(requested).toEqual(["page-1.png?dpi=300", "page-3.png?dpi=401"]);
  expect(errors).toEqual([]);
});

it.each([
  ["missing", true, "1ページ目のプレビューがありません。"],
  ["failed", false, "1ページ目のプレビューを生成できませんでした。"],
  ["failed", true, "1ページ目のプレビューを生成できませんでした。"],
] as const)(
  "shows a %s first-page preview (retry available: %s) alongside the PDF",
  async (state, retryable, notice) => {
    const { page, errors, mutations, jobState } = await fixture("jobs", {
      query: `?job=${jobId}`,
    });
    const jobPath = `/admin/api/v1/jobs/${jobId}`;
    const pdfUrl = `${jobPath}/artifacts/result.pdf`;
    const previewUrl = `${jobPath}/previews/page-1.png`;
    const retryUrl = previewUrl + "?retry=fixture";
    const requested: string[] = [];
    await page.route(`**${jobPath}/previews/*`, async (route) => {
      const request = route.request();
      requested.push(request.url());
      expect(request.method()).toBe("GET");
      if (requested.length === 1) {
        await route.fulfill({
          status: 503,
          json: { error: { code: "PREVIEW_PENDING" } },
          headers: { "Retry-After": "2" },
        });
        return;
      }
      delete jobState.current.preview_recovery;
      jobState.current.previews = [
        {
          open_url: previewUrl,
          download_url: previewUrl,
          relative_path: "previews/page-1.png",
          type: "preview",
          size: previewPng.length,
          sha256: createHash("sha256").update(previewPng).digest("hex"),
        },
      ];
      await route.fulfill({ contentType: "image/png", body: previewPng });
    });
    jobState.current = {
      ...job,
      status: "succeeded",
      artifacts: [
        {
          type: "pdf",
          relative_path: "result.pdf",
          size: 100,
          sha256: "a".repeat(64),
          download_url: pdfUrl,
          open_url: pdfUrl + "?disposition=inline",
        },
      ],
      preview_page_count: 1,
      preview_recovery: {
        page: 1,
        state,
        retryable,
        errorCode: state === "failed" ? "PREVIEW_CONVERSION_FAILED" : null,
        retryUrl: retryable ? retryUrl : null,
      },
    };
    await page.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange")),
    );

    const message = page.locator("#preview-message");
    const img = page.locator("#job-preview");
    const retry = page.getByRole("button", { name: "プレビューを再試行" });
    const pdf = page.getByRole("link", { name: "PDFを開く" });
    const save = page.getByRole("button", { name: "PDFを保存" });
    await expect.poll(() => message.textContent()).toBe(notice);
    expect(await img.isHidden()).toBe(true);
    expect(await pdf.isVisible()).toBe(true);
    expect(await pdf.getAttribute("href")).toBe(pdfUrl + "?disposition=inline");
    expect(await save.isEnabled()).toBe(true);
    expect(requested).toEqual([]);
    expect(await page.locator("body").innerHTML()).not.toContain(retryUrl);

    if (retryable) {
      await retry.click();
      await expect
        .poll(() => message.textContent())
        .toBe("プレビュー生成を待っています…");
      expect(await retry.isDisabled()).toBe(true);
      expect(await pdf.isVisible()).toBe(true);

      await img.waitFor({ state: "visible", timeout: 5_000 });
      expect(
        await img.evaluate((node: HTMLImageElement) => node.naturalWidth),
      ).toBeGreaterThan(0);
      expect(await img.getAttribute("src")).toMatch(/^blob:/);
      expect(await message.textContent()).toBe("");
      expect(await retry.count()).toBe(0);
      expect(await pdf.isVisible()).toBe(true);
      expect(requested).toEqual([origin + retryUrl, origin + retryUrl]);
      expect(page.url()).toBe(`${origin}/admin/jobs/?job=${jobId}`);
    } else {
      expect(await retry.count()).toBe(0);
    }
    expect(mutations).toEqual([]);
    expect(errors).toEqual([]);
  },
);

const linkedUser = {
  ...user,
  id: `user_${"9".repeat(32)}`,
  display_name: "連携ユーザー",
  role: "user",
  credential: null,
  identities: [
    {
      id: "identity-access",
      provider: "cloudflare_access",
      issuer: "https://team.example.test",
      subject: "access-subject",
    },
    {
      id: "identity-oidc",
      provider: "oidc",
      issuer: "https://issuer.example.test",
      subject: "oidc-subject",
    },
  ],
};

it.each(["ja", "en"] as const)(
  "keeps the last sign-in and user actions inside the zoomed list in %s",
  async (locale) => {
    const { page, errors } = await fixture("users", {
      locale,
      extraUsers: [{ ...linkedUser, last_login_at: "2026-12-26T12:00:00Z" }],
    });
    await page.setViewportSize({ width: 1200, height: 900 });
    await page.evaluate(() => {
      document.documentElement.style.zoom = "2";
    });
    const row = page.locator(`[data-row="${linkedUser.id}"]`);
    const date = row.locator(".when");
    expect((await date.innerText()).replace(/\s/g, " ")).toBe(
      locale === "ja" ? "2026/12/26 12:00" : "12/26/2026, 12:00 PM",
    );
    await checkSingleLine(date);
    await checkTextReflow(date);
    await checkTextReflow(row.locator(".row-options summary"));
    const bounds = await row.evaluate((node) => {
      const content = node.closest("#content");
      if (!content) throw new Error("Missing user list container");
      return {
        row: node.getBoundingClientRect().right,
        content: content.getBoundingClientRect().right,
        page: document.documentElement.scrollWidth,
        viewport: innerWidth,
      };
    });
    expect(bounds.row, JSON.stringify(bounds)).toBeLessThanOrEqual(
      bounds.content,
    );
    expect(bounds.page, JSON.stringify(bounds)).toBeLessThanOrEqual(
      bounds.viewport,
    );
    expect(errors).toEqual([]);
  },
);

it("reserves the self-disable warning for the signed-in administrator", async () => {
  const { page, errors } = await fixture("users", { extraUsers: [linkedUser] });
  const ownRow = page.locator(`[data-row="${userId}"]`);
  await ownRow.locator(".row-options summary").click();
  await ownRow.locator("[data-u-status]").click();
  const dialog = page.locator("dialog");
  expect(await dialog.locator("h2").textContent()).toBe(
    messages("disableUserQuestion"),
  );
  expect(
    await dialog.locator('.notice.warning[data-icon="warning"]').textContent(),
  ).toContain(messages("youAreDisablingYourOwnAccount"));
  await dialog.locator("[data-dialog-cancel]").click();
  await dialog.waitFor({ state: "detached" });
  const other = page.locator(`[data-row="${linkedUser.id}"]`);
  await other.locator(".row-options summary").click();
  await other.locator("[data-u-status]").click();
  expect(
    await dialog.locator('.notice.warning[data-icon="warning"]').textContent(),
  ).toContain(messages("dailyDisable"));
  expect(await page.locator("dialog").textContent()).not.toContain(
    messages("youAreDisablingYourOwnAccount"),
  );
  expect(errors).toEqual([]);
});

it.each(["ja", "en"] as const)(
  "fits the last used time when confirming service account removal in %s",
  async (locale) => {
    const { page, laterKeys, errors } = await fixture("accounts", {
      locale,
      pagedKeys: true,
    });
    const active = laterKeys.find((key) => key.revoked_at === null);
    if (!active) throw new Error("Missing active key");
    active.last_used_at = "2026-12-26T12:00:00Z";
    await page.locator(".row-options summary").click();
    await page.locator("[data-a-delete]").click();
    const dialog = page.locator("dialog[open]");
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await checkTextReflow(dialog, { stackedValues: width < 480 });
      await checkSingleLine(dialog.locator("dd time"));
      expect(await dialog.locator(".tz").count()).toBe(1);
      await checkScreenSpacing(page);
    }
    expect(errors).toEqual([]);
  },
);

it.each(["ja", "en"] as const)(
  "keeps provider addresses readable in %s",
  async (locale) => {
    const { page, errors } = await fixture("users", {
      locale,
      extraUsers: [linkedUser],
    });
    await page.locator(`[data-row="${linkedUser.id}"] summary`).click();
    await page.locator(`[data-u-detail="${linkedUser.id}"]`).click();
    const details = page.locator("dialog dl.details");
    await details.waitFor();
    expect(await details.locator("dd").allTextContents()).toContain(
      adminLabels(locale)("emailNotSet"),
    );
    const urls = details.locator(".detail-list li > :nth-child(2)");
    expect(await urls.allTextContents()).toEqual(
      linkedUser.identities.map((identity) => identity.issuer),
    );
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await checkTextReflow(details);
      await checkScreenSpacing(page);
      for (const url of await urls.all()) await checkSingleLine(url);
    }
    expect(errors).toEqual([]);
  },
);

it.each(["ja", "en"] as const)(
  "avoids isolated account heading endings in %s",
  async (locale) => {
    const { page, errors } = await fixture("accounts", {
      locale,
      pagedKeys: true,
    });
    for (const action of ["detail", "edit", "status", "delete"]) {
      await page.locator(".row-options summary").click();
      await page.locator(`[data-a-${action}]`).click();
      const dialog = page.locator("dialog[open]");
      await dialog.locator("h2").waitFor();
      if (action === "delete" || action === "status") {
        expect(await dialog.locator("h2").textContent()).toBe(
          adminLabels(locale)(
            action === "delete"
              ? "disableAndRevokeQuestion"
              : "disableServiceAccountQuestion",
          ),
        );
        expect(
          await dialog.locator('.notice.warning[data-icon="warning"]').count(),
        ).toBe(1);
        expect(await dialog.locator(".tz,time").count()).toBe(0);
      }
      for (const width of [320, 390, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        await checkTextReflow(dialog);
        await checkScreenSpacing(page);
        if (locale === "ja") {
          await checkHeadingText(
            page,
            action === "delete" ? "無効化して全キーを" : "サービスアカウント",
          );
        }
        expect(
          await dialog.locator("h2").evaluate((node) => {
            const text = node.lastChild;
            if (!(text instanceof Text)) return false;
            const range = document.createRange();
            range.setStart(text, text.length - 2);
            range.setEnd(text, text.length);
            return range.getClientRects().length === 1;
          }),
        ).toBe(true);
      }
      await dialog.locator(".dialog-close").click();
      await dialog.waitFor({ state: "detached" });
    }
    expect(errors).toEqual([]);
  },
);

it("counts every active key of a service account across key pages before removal", async () => {
  const { page, errors, keyRequests } = await fixture("accounts", {
    pagedKeys: true,
  });
  await page.locator(".row-options summary").click();
  await page.locator("[data-a-delete]").click();
  const dialog = page.locator("dialog");
  await dialog.waitFor();
  expect(await dialog.locator(".notice.warning").textContent()).toBe(
    messages("revokeAllServiceAccountKeys").replace("{count}", "2"),
  );
  expect(keyRequests).toEqual([
    "?" +
      new URLSearchParams({
        serviceAccountId: accountId,
        pageSize: "100",
      }).toString(),
    "?" +
      new URLSearchParams({
        serviceAccountId: accountId,
        pageSize: "100",
        cursor: "next-key",
      }).toString(),
  ]);
  expect(errors).toEqual([]);
});

it("shows an owner outside the first user page and every key in the account details", async () => {
  const { page, errors } = await fixture("accounts", {
    farOwner: true,
    pagedKeys: true,
  });
  expect(await page.locator("tbody tr").first().textContent()).toContain(
    "次のページの所有者",
  );
  await page.locator(".row-options summary").click();
  await page.locator("[data-a-detail]").click();
  const summary = page.locator("dialog dl.details");
  await summary.waitFor();
  expect(await summary.textContent()).toContain(messages("apiKeys"));
  expect(await summary.locator("dt").first().innerText()).toBe(
    messages("name"),
  );
  expect(await summary.locator("dt").allTextContents()).not.toContain(
    messages("identifier"),
  );
  expect(await summary.innerText()).not.toContain(accountId);
  expect(await page.locator("dialog pre").textContent()).toContain(accountId);
  expect(await summary.locator("dt").allTextContents()).not.toContain(
    messages("ownerId"),
  );
  expect(await summary.innerText()).toContain("次のページの所有者");
  expect(
    await summary
      .locator(".detail-list li")
      .evaluateAll((rows) =>
        rows.map((row) => Array.from(row.children, (cell) => cell.textContent)),
      ),
  ).toEqual([
    ["検証キー", "lrk_example"],
    ["二つ目のキー", "lrk_second"],
    ["失効したキー", "lrk_revoked", messages("revokedState")],
  ]);
  await checkAttributeSpacing(page);
  expect(errors).toEqual([]);
});

async function checkHeadingText(
  page: Page,
  phrase: string,
  position: "prefix" | "word" = "prefix",
) {
  const heading = page.locator("dialog[open] .dialog-heading h2");
  const fits = await heading.evaluate(
    async (node, { phrase, position }) => {
      await document.fonts.ready;
      const start = node.textContent.indexOf(phrase);
      if (start < 0 || (position === "prefix" && start !== 0)) return false;
      // A wbr splits text nodes even when the browser keeps both on one line.
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      const rects: DOMRect[] = [];
      let offset = 0;
      for (let text = walker.nextNode(); text; text = walker.nextNode()) {
        const length = text.textContent?.length ?? 0;
        const from = Math.max(0, start - offset);
        const to = Math.min(length, start + phrase.length - offset);
        if (from < to) {
          range.setStart(text, from);
          range.setEnd(text, to);
          rects.push(...Array.from(range.getClientRects()));
        }
        offset += length;
      }
      return (
        rects.length > 0 &&
        Math.max(...rects.map((rect) => rect.top)) <
          Math.min(...rects.map((rect) => rect.bottom))
      );
    },
    { phrase, position },
  );
  expect(fits, phrase).toBe(true);
}

async function checkAttributeSpacing(
  page: Page,
  layout: "columns" | "login" | "jobs" = "columns",
) {
  const original = page.viewportSize();
  const rows = page.locator("dialog[open] .attributes > li");
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    const gaps = await rows.evaluateAll(
      (items, stacked) =>
        items.map((item) => {
          const [first, second] = Array.from(item.children, (cell) =>
            cell.getBoundingClientRect(),
          );
          if (stacked && first && second) {
            if (
              Math.abs(first.left - second.left) > 1 ||
              second.right > item.getBoundingClientRect().right + 1
            )
              return 0;
            return second.top - first.bottom;
          }
          if (
            !first ||
            !second ||
            second.left < first.right ||
            second.right > item.getBoundingClientRect().right + 1
          )
            return 0;
          return second.left - first.right;
        }),
      layout !== "columns" && width <= 390,
    );
    expect(gaps.length).toBeGreaterThan(0);
    if (layout === "login" && width <= 390) {
      // A provider, address and ID form one method. Separate methods by a full section gap.
      expect(gaps.map(cssPixels)).toEqual([4, 4]);
      const distances = await rows.evaluateAll((items) =>
        items.map((item) => {
          const [provider, address, id] = Array.from(item.children, (cell) =>
            cell.getBoundingClientRect(),
          );
          if (
            !provider ||
            !address ||
            !id ||
            id.left !== provider.left ||
            id.right > item.getBoundingClientRect().right + 1
          )
            return null;
          return [
            id.top - address.bottom,
            item.nextElementSibling
              ? item.nextElementSibling.getBoundingClientRect().top -
                item.getBoundingClientRect().bottom
              : null,
          ];
        }),
      );
      expect(
        distances.map((pair) =>
          pair?.map((value) => (value === null ? null : cssPixels(value))),
        ),
      ).toEqual([
        [4, 12],
        [4, null],
      ]);
    } else {
      expect(
        cssPixels(Math.min(...gaps)),
        String(width),
      ).toBeGreaterThanOrEqual(12);
    }
  }
  if (original) await page.setViewportSize(original);
}

async function measureLimitTable(grid: Element, desktop: boolean) {
  await document.fonts.ready;
  const broken: string[] = [];
  // Measure words separately so a space or hyphen can still end a line.
  const check = (cell: Element, pattern: RegExp) => {
    const text = cell.firstChild;
    if (!(text instanceof Text)) throw new Error("Missing cell text");
    const bounds = cell.getBoundingClientRect();
    for (const match of text.data.matchAll(pattern)) {
      const range = document.createRange();
      range.setStart(text, match.index);
      range.setEnd(text, match.index + match[0].length);
      const rect = range.getBoundingClientRect();
      // Fallback fonts on the same line can have different ascenders.
      const fragments = Array.from(range.getClientRects());
      if (
        !fragments.length ||
        Math.max(...fragments.map((r) => r.top)) >=
          Math.min(...fragments.map((r) => r.bottom)) ||
        rect.left < bounds.left - 1 ||
        rect.right > bounds.right + 1
      )
        broken.push(match[0]);
    }
  };
  if (desktop) {
    const headings = grid.querySelectorAll("th");
    if (headings.length !== 6) throw new Error("Missing limit headings");
    headings.forEach((cell, index) => {
      check(cell, /[^\s-]+/gu);
      const left = cell.getBoundingClientRect().left;
      grid.querySelectorAll("tbody tr").forEach((row) => {
        if (row.children[index]?.getBoundingClientRect().left !== left)
          broken.push("column " + String(index));
      });
    });
  }
  grid
    .querySelectorAll(
      "td:nth-child(2):not(:empty), td:nth-child(3), td:nth-child(5)",
    )
    .forEach((cell) => check(cell, /.+/gu));
  const dialog = grid.closest("dialog");
  const wrap = grid.parentElement;
  const row = grid.querySelector("tbody tr");
  if (!dialog || !wrap || !row) throw new Error("Missing limits table");
  return {
    broken,
    fits:
      dialog.getBoundingClientRect().width <= innerWidth &&
      [dialog, wrap, ...grid.querySelectorAll("tbody td, button")].every(
        (el) => el.scrollWidth <= el.clientWidth + 1,
      ),
    rows: getComputedStyle(row).display,
  };
}

it.each(["de", "ja", "en"] as const)(
  "keeps %s limit headings, quantities and actions readable as the dialog narrows",
  async (locale) => {
    const zeroUsage = locale === "en";
    const { page, errors } = await fixture("users", { locale, zeroUsage });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator(".row-options summary").click();
    await page.locator("[data-u-limits]").click();
    const table = page.getByRole("dialog").getByRole("table");
    await table.waitFor();
    const usage = table.locator("tbody td:nth-child(2)");
    expect(await usage.allTextContents()).toEqual([
      ...(zeroUsage ? ["0 B", "0"] : ["1 KiB", "4"]),
      "",
      "",
    ]);
    const hours =
      locale === "ja" ? "168時間" : "168 " + adminLabels(locale)("hourUnit");
    expect(await table.getByText(hours, { exact: true }).count()).toBe(2);
    const edit = table.locator('[data-limit-edit="max_user_active_jobs"]');
    const reset = table.locator('[data-limit-reset="max_user_active_jobs"]');
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      for (const width of [1440, 900, 320]) {
        await page.setViewportSize({ width, height: 900 });
        const desktop = width === 1440;
        const layout = await table.evaluate(measureLimitTable, desktop);
        expect(layout, colorScheme + " " + String(width)).toEqual({
          broken: [],
          fits: true,
          rows: desktop ? "table-row" : "flex",
        });
        expect(
          await table.locator("tbody td:nth-child(2):visible").count(),
        ).toBe(desktop ? 4 : 2);
        expect(await table.locator("[data-limit-edit]:visible").count()).toBe(
          4,
        );
        expect(await table.locator("[data-limit-reset]:visible").count()).toBe(
          2,
        );
        if (desktop) {
          const cell = table.locator("td.actions-cell").first();
          expect(await cell.evaluate((el) => el.clientWidth)).toBeLessThan(
            0.22 * (await table.evaluate((el) => el.clientWidth)),
          );
          expect(
            await reset.evaluate((el) => el.getBoundingClientRect().top),
          ).toBeGreaterThanOrEqual(
            await edit.evaluate((el) => el.getBoundingClientRect().bottom),
          );
        }
        await edit.focus();
        await page.keyboard.press("Tab");
        expect(
          await reset.evaluate((el) => el === document.activeElement),
        ).toBe(true);
      }
    }
    expect(errors).toEqual([]);
  },
);

it("keeps zero usage aligned on desktop and omits unused fields on German mobile", async () => {
  const { page, errors } = await fixture("users", {
    locale: "de",
    zeroUsage: true,
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.locator(`[data-row="${userId}"] summary`).click();
  await page.locator("[data-u-limits]").click();
  const table = page.getByRole("dialog").getByRole("table");
  await table.waitFor();
  const usage = table.locator('td[data-label="Belegt"]');
  expect(await usage.allTextContents()).toEqual(["0 B", "0", "", ""]);
  const positions = await table
    .locator("tr")
    .evaluateAll((rows) =>
      rows.map((row) =>
        Array.from(row.children, (cell) => cell.getBoundingClientRect().left),
      ),
    );
  expect(positions).toHaveLength(5);
  expect(positions[0]).toHaveLength(6);
  for (const row of positions.slice(1)) expect(row).toEqual(positions[0]);
  await page.setViewportSize({ width: 320, height: 800 });
  expect(
    await table.locator('td[data-label="Belegt"]:visible').allInnerTexts(),
  ).toEqual(["0 B", "0"]);
  expect(
    await usage.evaluateAll((cells) =>
      cells.map((cell) => getComputedStyle(cell).display),
    ),
  ).toEqual(["block", "block", "none", "none"]);
  expect(await table.locator("tbody td:nth-child(3):visible").count()).toBe(4);
  expect(await table.locator("[data-limit-edit]:visible").count()).toBe(4);
  expect(errors).toEqual([]);
});

it.each(["edit", "reset"])(
  "shows current account usage and scopes a limit %s to the selected user",
  async (action) => {
    const { page, errors, mutations } = await fixture("users", {
      locale: "en",
      storageQuota: 500 * 1024 ** 2,
    });
    await page.locator(`[data-row="${userId}"] summary`).click();
    await page.locator("[data-u-limits]").click();
    const dialog = page.getByRole("dialog");
    await dialog.getByText("1 KiB", { exact: true }).waitFor();
    await dialog.getByText("Host setting", { exact: true }).waitFor();
    await dialog
      .getByText("Per-user setting", { exact: true })
      .first()
      .waitFor();
    await dialog.getByText("4", { exact: true }).waitFor();
    const edit = action === "edit";
    const key = edit ? "max_user_storage_bytes" : "max_user_active_jobs";
    await dialog.locator(`[data-limit-${action}="${key}"]`).click();
    if (edit) await dialog.locator('[name="value"]').fill("300");
    await dialog.locator('[name="reason"]').fill("Review");
    await dialog.locator('button[type="submit"]').click();
    await expect.poll(() => mutations.length).toBe(1);
    expect(mutations[0]?.path).toBe(
      "/admin/api/v1/system/config" + (edit ? "" : "/reset"),
    );
    expect(JSON.parse(mutations[0]?.body ?? "{}")).toEqual({
      userId,
      key,
      reason: "Review",
      ...(edit ? { value: 300 * 1024 ** 2 } : {}),
    });
    expect(errors).toEqual([]);
  },
);

it.each(["source_retention_hours", "allow_project_artifact_pinning"])(
  "edits %s for one user",
  async (key) => {
    const { page, mutations, errors } = await fixture("users", {
      locale: "en",
    });
    await page.locator(`[data-row="${userId}"] summary`).click();
    await page.locator("[data-u-limits]").click();
    await page.locator(`[data-limit-edit="${key}"]`).click();
    const dialog = page.getByRole("dialog");
    const value = key === "source_retention_hours" ? 12 : 1;
    if (key === "allow_project_artifact_pinning") {
      await page.setViewportSize({ width: 320, height: 800 });
      expect(await dialog.innerText()).toContain(
        "Allow users to keep conversion results without expiry",
      );
      expect(await dialog.innerText()).toContain(
        adminLabels("en")("projectPinningHelp"),
      );
      expect(
        await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
      const select = dialog.locator('select[name="value"]');
      expect(await select.inputValue()).toBe("deny");
      await select.selectOption({ label: "Yes" });
    } else {
      const input = dialog.locator('[name="value"]');
      expect(await input.inputValue()).toBe("168");
      expect(await input.getAttribute("min")).toBe("1");
      expect(await input.getAttribute("max")).toBe("168");
      expect(await dialog.innerText()).toContain("New value (hours)");
      expect(await dialog.innerText()).toContain("1 – 168 hours");
      expect(await dialog.getByText("168 hours", { exact: true }).count()).toBe(
        2,
      );
      await input.fill(String(value));
    }
    await dialog.locator('[name="reason"]').fill("Review");
    await dialog.locator('button[type="submit"]').click();
    await expect.poll(() => mutations.length).toBe(1);
    expect(JSON.parse(mutations[0]?.body ?? "{}")).toEqual({
      userId,
      key,
      value,
      reason: "Review",
    });
    expect(errors).toEqual([]);
  },
);

it("lists a password and external sign-in methods together", async () => {
  const combined = { ...linkedUser, credential: { login_name: "member" } };
  const { page, errors } = await fixture("users", {
    locale: "en",
    extraUsers: [combined],
  });
  await page.locator(`[data-row="${combined.id}"] summary`).click();
  await page.locator(`[data-u-detail="${combined.id}"]`).click();
  const methods = page.locator("dialog dl.details dd").nth(4).locator("li");
  await methods.first().waitFor();
  expect(await methods.count()).toBe(3);
  expect(await page.locator("dialog dl.details").innerText()).toContain(
    "member",
  );
  expect(await methods.nth(0).textContent()).toBe(
    adminLabels("en")("password"),
  );
  expect(await methods.nth(1).textContent()).toContain("Cloudflare Access");
  expect(await methods.nth(2).textContent()).toContain("OpenID Connect");
  expect(errors).toEqual([]);
});

it("shows linked identities and English labels in the user details", async () => {
  const { page, errors } = await fixture("users", {
    locale: "en",
    extraUsers: [linkedUser],
  });
  const english = adminLabels("en");
  expect(await page.locator("#refresh").isHidden()).toBe(true);
  await page.locator(`[data-row="${linkedUser.id}"] summary`).click();
  await page.locator(`[data-u-detail="${linkedUser.id}"]`).click();
  const summary = page.locator("dialog dl.details");
  await summary.waitFor();
  expect(await summary.locator("dt").allTextContents()).toEqual([
    english("displayName"),
    english("email"),
    english("role"),
    english("status"),
    english("loginMethods"),
    english("lastSignIn"),
  ]);
  expect(await summary.innerText()).not.toContain(linkedUser.id);
  expect(await page.locator("dialog .dialog-json").textContent()).toContain(
    linkedUser.id,
  );
  expect(
    await summary
      .locator(".detail-list li")
      .evaluateAll((rows) =>
        rows.map((row) => Array.from(row.children, (cell) => cell.textContent)),
      ),
  ).toEqual([
    [
      "Cloudflare Access",
      "https://team.example.test",
      english("signInSourceId") + " access-subject",
    ],
    [
      "OpenID Connect",
      "https://issuer.example.test",
      english("signInSourceId") + " oidc-subject",
    ],
  ]);
  expect(await page.locator("dialog").textContent()).not.toContain("外部認証");
  await checkAttributeSpacing(page, "login");
  const desktop = page.viewportSize();
  await page.setViewportSize({ width: 320, height: 620 });
  await checkTextReflow(summary);
  expect(
    await summary.locator("dt").evaluateAll((terms) =>
      terms.every((term) => {
        const value = term.nextElementSibling;
        return (
          value &&
          value.getBoundingClientRect().top >=
            term.getBoundingClientRect().bottom - 1
        );
      }),
    ),
  ).toBe(true);
  if (desktop) await page.setViewportSize(desktop);
  expect(
    await page
      .locator("dialog")
      .getByRole("button", { name: english("close"), exact: true })
      .count(),
  ).toBe(1);
  await page.locator("dialog .dialog-close").press("Enter");
  await summary.waitFor({ state: "detached" });
  await page.locator(`[data-row="${userId}"] summary`).click();
  await page.locator(`[data-u-detail="${userId}"]`).click();
  expect(await page.locator("dialog dl.details dd").nth(4).textContent()).toBe(
    english("password"),
  );
  expect(errors).toEqual([]);
});

it("unlinks only the external identity the administrator selects", async () => {
  const { page, errors, mutations } = await fixture("users", {
    extraUsers: [linkedUser],
  });
  const row = page.locator(`[data-row="${linkedUser.id}"]`);
  await row.locator(".row-options summary").click();
  await row.locator("[data-u-unlink]").click();
  const dialog = page.locator("dialog");
  const select = dialog.locator('[name="identityId"]');
  expect(await select.inputValue()).toBe("");
  expect(await dialog.locator("[data-unlink-identity]").isHidden()).toBe(true);
  await select.selectOption("identity-oidc");
  expect(
    await dialog.locator("[data-unlink-identity] dd").allTextContents(),
  ).toEqual(["OpenID Connect", "https://issuer.example.test", "oidc-subject"]);
  expect(await dialog.innerText()).not.toMatch(/issuer）|subject）/);
  expect(await dialog.innerText()).not.toContain(linkedUser.id);
  await dialog.locator('[name="reason"]').fill("発行者の移行");
  await dialog.locator('[name="confirm"]').check();
  await dialog.locator('button[type="submit"]').click();
  await expect.poll(() => mutations.length).toBe(1);
  expect(mutations).toEqual([
    {
      path: `/admin/api/v1/users/${linkedUser.id}/identities/identity-oidc/unlink`,
      csrf: "fixture-csrf",
      body: JSON.stringify({ reason: "発行者の移行" }),
    },
  ]);
  expect(errors).toEqual([]);
});

it.each([
  ["users", "users"],
  ["sources", "source"],
  ["jobs", "job"],
])("shows Clear only for an applied search on %s", async (kind, id) => {
  const { page, errors } = await fixture(kind, { query: "?cursor=page-2" });
  const form = page.locator(`#${id}-filter`);
  const clear = form.locator("a.secondary");
  const query = form.locator('[name="query"]');
  await query.waitFor();
  expect(await clear.count()).toBe(0);
  await query.fill("example");
  expect(await clear.count()).toBe(0);
  await form.locator('button[type="submit"]').click();
  const list = `${origin}/admin/${kind}/`;
  await page.waitForURL(list + "?query=example");
  expect(await query.inputValue()).toBe("example");
  expect(await clear.textContent()).toBe(messages("clear2"));
  await clear.click();
  await page.waitForURL(list);
  expect(await query.inputValue()).toBe("");
  expect(await clear.count()).toBe(0);
  expect(errors).toEqual([]);
});

it("keeps the source filter when refining jobs and clears every filter explicitly", async () => {
  const { page, errors } = await fixture("jobs", {
    locale: "en",
    query: `?sourceId=${sourceId}&cursor=page-2`,
  });
  expect(await page.locator("[data-j-cancel]").textContent()).toBe(
    adminLabels("en")("cancelJob"),
  );
  const form = page.locator("#job-filter");
  expect(await form.locator("a.secondary").isVisible()).toBe(true);
  await form.locator('[name="status"]').selectOption("failed");
  await form.locator('button[type="submit"]').click();
  await page.waitForURL(
    `${origin}/admin/jobs/?sourceId=${sourceId}&status=failed`,
  );
  await page.locator("#job-filter").waitFor();
  await page.locator("#job-filter a.secondary").click();
  await page.waitForURL(`${origin}/admin/jobs/`);
  expect(errors).toEqual([]);
});

it.each(["jobs", "sources"] as const)(
  "only offers to clear applied filters on %s",
  async (path) => {
    const { page, errors } = await fixture(path, { locale: "en" });
    const form = page.locator("form.filter");
    await form.waitFor();
    expect(await form.locator("a.secondary").count()).toBe(0);
    await form.locator("input[name=query]").fill("main");
    await form.locator("button[type=submit]").click();
    await page.waitForURL(`${origin}/admin/${path}/?query=main`);
    await form.locator("a.secondary").click();
    await page.waitForURL(`${origin}/admin/${path}/`);
    await form.waitFor();
    expect(await form.locator("a.secondary").count()).toBe(0);
    expect(errors).toEqual([]);
  },
);

it.each(["ja", "en"] as const)(
  "identifies each selected job by the user shown in the list in %s",
  async (locale) => {
    const { page, errors } = await fixture("jobs", { locale });
    const users = ["Build <team>", "Owner"];
    const items = users.map((job_user_name, i) => ({
      ...job,
      id: i ? retryId : jobId,
      job_user_name,
    }));
    await page.route("**/admin/api/v1/jobs", (route) =>
      route.fulfill({ json: { items, nextCursor: null } }),
    );
    await page.reload();
    await page.locator(`[data-select="${retryId}"]`).check();
    const remove = page.locator("#delete-selected");
    expect(await remove.innerText()).toBe(
      locale === "en" ? "Delete 1 job" : "選択した1件を削除",
    );
    await page.locator("#select-all").click();
    expect(await remove.innerText()).toBe(
      locale === "en" ? "Delete 2 jobs" : "選択した2件を削除",
    );
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      const table = await page.locator(".list.jobs").boundingBox();
      const button = await remove.boundingBox();
      if (!table || !button) throw new Error("Missing selection controls");
      expect(
        cssPixels(table.y - button.y - button.height),
      ).toBeGreaterThanOrEqual(12);
      if (width <= 390) {
        const padding = await page
          .locator(".list.jobs tbody tr")
          .first()
          .evaluate((row) =>
            parseFloat(getComputedStyle(row).paddingBlockStart),
          );
        expect(padding).toBeGreaterThanOrEqual(4);
        expect(padding).toBeLessThanOrEqual(8);
      }
    }
    await remove.click();
    const rows = page.locator("dialog[open] .job-selection");
    await rows.waitFor();
    expect(await rows.locator(".job-owner").allTextContents()).toEqual(users);
    expect(await rows.locator("team").count()).toBe(0);
    expect(await page.locator(".result-number").count()).toBe(0);
    expect(await rows.innerText()).not.toContain("job_");
    expect(errors).toEqual([]);
  },
);

it.each(["ja", "en"] as const)(
  "matches duplicate markers and complete names to their list rows in %s",
  async (locale) => {
    const { page, errors } = await fixture("jobs", { locale });
    const longName = "Integration".repeat(12) + ".tex";
    const items = [
      job,
      { ...job, id: retryId, created_at: "2026-10-19T00:00:05Z" },
      { ...job, id: "job_" + "a".repeat(32), entrypoint: longName },
    ];
    await page.route("**/admin/api/v1/jobs", (route) =>
      route.fulfill({ json: { items, nextCursor: null } }),
    );
    await page.reload();
    await page.locator(`[data-select="${retryId}"]`).waitFor();
    await page.locator("#select-all").click();
    await page.locator("#delete-selected").click();
    const dialog = page.locator("dialog[open]");
    const rows = dialog.locator(".dialog-summary li");
    await rows.last().waitFor();
    expect(await rows.locator("bdi").allTextContents()).toEqual([
      job.entrypoint,
      job.entrypoint,
      longName,
    ]);
    const markers = await page
      .locator(".list.jobs tbody tr")
      .evaluateAll((items) =>
        items.map(
          (item) => item.querySelector(".result-number")?.textContent ?? "",
        ),
      );
    expect(markers).toEqual(["#1", "#2", ""]);
    expect(
      await rows.evaluateAll((items) =>
        items.map(
          (item) => item.querySelector(".result-number")?.textContent ?? "",
        ),
      ),
    ).toEqual(markers);
    expect(await rows.locator("time").allTextContents()).toEqual(
      await page.locator(".list.jobs tbody .when").allTextContents(),
    );
    await checkAttributeSpacing(page, "jobs");
    const stamps = dialog.locator(".job-selection li > span");
    expect(await stamps.count()).toBe(items.length);
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await checkTextReflow(dialog);
      await checkSingleLine(rows.first().locator("bdi"));
      for (const stamp of await stamps.all()) await checkSingleLine(stamp);
      expect(
        await rows
          .last()
          .locator("bdi")
          .evaluate(
            (node) =>
              node.scrollHeight <= node.clientHeight + 1 &&
              node.scrollWidth <= node.clientWidth + 1 &&
              getComputedStyle(node).textOverflow !== "ellipsis",
          ),
      ).toBe(true);
    }
    expect(errors).toEqual([]);
  },
);

async function checkCopyValues(page: Page, values: string[]) {
  const pairs = page.locator("dd.copy-value");
  await page.locator("details:has(dd.copy-value) > summary").click();
  expect(await pairs.count()).toBe(values.length);
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: (value: string) => {
          document.body.dataset.copiedValue = value;
          return Promise.resolve();
        },
      },
    });
  });
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    for (const pair of await pairs.all()) {
      await checkTextReflow(pair);
      const code = await pair.locator("code").boundingBox();
      const button = await pair.locator("button").boundingBox();
      if (!code || !button) throw new Error("Missing copy control");
      expect(
        Math.abs(code.y + code.height / 2 - button.y - button.height / 2),
      ).toBeLessThan(1);
      expect(button.x - code.x - code.width).toBeGreaterThanOrEqual(0);
      expect(button.x - code.x - code.width).toBeLessThanOrEqual(8);
      if (width <= 390) {
        expect(cssPixels(button.width)).toBeGreaterThanOrEqual(44);
        expect(cssPixels(button.height)).toBeGreaterThanOrEqual(44);
      }
    }
  }
  for (const [index, value] of values.entries()) {
    await pairs.nth(index).locator("button").click();
    await expect
      .poll(() => page.locator("body").getAttribute("data-copied-value"))
      .toBe(value);
  }
}

it.each(["ja", "en"] as const)(
  "keeps the source action beside the job menu in %s",
  async (locale) => {
    const { page, jobState, errors } = await fixture("jobs", {
      locale,
      query: "?job=" + jobId,
    });
    jobState.current = {
      ...job,
      status: "failed",
      duration_ms: 60000,
      artifacts: [
        {
          type: "svg",
          relative_path: "page.svg",
          size: 100,
          sha256: "a".repeat(64),
          open_url: origin + "/page.svg",
        },
      ],
    };
    await page.reload();
    const actions = page.locator("#job-actions");
    await actions.locator("#download-all").waitFor();
    expect(await actions.locator("summary").innerText()).toBe(
      locale === "ja" ? "その他" : "More",
    );
    await checkActionMenu(actions.locator("details.menu"));
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await checkTextReflow(actions);
      const source = await actions.locator("a.btn").boundingBox();
      const menu = await actions.locator("summary").boundingBox();
      expect(source).toBeTruthy();
      expect(menu).toBeTruthy();
      expect(source?.y).toBe(menu?.y);
      if (!source || !menu) throw new Error("Missing job actions");
      expect(menu.x - source.x - source.width).toBeGreaterThanOrEqual(6);
      await actions.locator("summary").press("Enter");
      await checkTextReflow(actions);
      const panel = await actions.locator(".menu > div").boundingBox();
      if (!panel) throw new Error("Missing job menu");
      expect(panel.x).toBeGreaterThanOrEqual(8);
      expect(panel.x + panel.width).toBeLessThanOrEqual(width - 8);
      await page.keyboard.press("Escape");
    }
    const duration = page.locator(
      `#job-info dt:text-is("${adminLabels(locale)("duration")}") + dd`,
    );
    expect(await duration.isVisible()).toBe(true);
    expect(await duration.textContent()).toBe(
      locale === "ja" ? "1分" : "1 min",
    );
    await checkCopyValues(page, [jobId]);
    expect(errors).toEqual([]);
  },
);

it.each(["ja", "en"] as const)(
  "keeps the input file menu inside the page beside Convert in %s",
  async (locale) => {
    const { page, errors } = await fixture("sources", {
      locale,
      query: "?source=" + sourceId,
    });
    const group = page.locator(".actions-group:has(> #source-render)");
    const toggle = group.locator("summary");
    await toggle.press("Enter");
    const panel = group.locator(".menu > div");
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await checkTextReflow(group);
      await checkTextReflow(panel);
      const convert = await group.locator("#source-render").boundingBox();
      const more = await toggle.boundingBox();
      if (!convert || !more) throw new Error("Missing input file actions");
      expect(more.y).toBe(convert.y);
      expect(more.x - convert.x - convert.width).toBeGreaterThanOrEqual(6);
    }
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "hidden" });
    expect(
      await toggle.evaluate((node) => node === document.activeElement),
    ).toBe(true);
    expect(await page.locator("section:has(.source-tree) h2").innerText()).toBe(
      locale === "ja" ? "ファイル 1" : "Files 1",
    );
    await checkCopyValues(page, [sourceId, "e".repeat(64)]);
    expect(errors).toEqual([]);
  },
);

it("matches the row menu deletion to the same user, time and duplicate number", async () => {
  const { page, errors } = await fixture("jobs", { locale: "en" });
  const items = [jobId, retryId].map((id) => ({
    ...job,
    id,
    status: "failed",
    job_user_name: "Owner",
  }));
  await page.route("**/admin/api/v1/jobs", (route) =>
    route.fulfill({ json: { items, nextCursor: null } }),
  );
  await page.reload();
  const row = page.locator(`tr[data-row="${retryId}"]`);
  await row.locator("summary").click();
  await row.locator("[data-j-delete]").click();
  const dialog = page.locator("dialog[open]");
  await dialog.waitFor();
  expect(await dialog.getAttribute("data-row")).toBe(retryId);
  expect(await dialog.locator(".result-number").innerText()).toBe("#2");
  expect(await dialog.locator(".job-owner").innerText()).toBe("Owner");
  expect(await dialog.locator("time").innerText()).toBe(
    await row.locator(".when").innerText(),
  );
  expect(await dialog.innerText()).not.toContain("job_");
  expect(errors).toEqual([]);
});

it("shows creation times for jobs with the same document name and submits their IDs", async () => {
  const { page, errors } = await fixture("jobs");
  const second = { ...job, id: retryId, created_at: "2026-10-19T00:00:05Z" };
  await page.route("**/admin/api/v1/jobs", (route) =>
    route.fulfill({ json: { items: [job, second], nextCursor: null } }),
  );
  const bodies: unknown[] = [];
  await page.route("**/admin/api/v1/jobs/bulk-delete", (route) => {
    bodies.push(route.request().postDataJSON());
    return route.fulfill({
      json: { accepted: [jobId, retryId], rejected: [] },
    });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.locator(`[data-select="${retryId}"]`).waitFor();
  await page.locator("#select-all").click();
  await page.locator("#delete-selected").click();
  const dialog = page.getByRole("dialog", {
    name: "2件のジョブを削除しますか？",
  });
  await dialog.waitFor();
  // Read the entire summary once to avoid repeated role queries in Firefox.
  const { rows, zones, text, descriptions } = await dialog.evaluate(
    (panel) => ({
      rows: Array.from(
        panel.querySelectorAll<HTMLLIElement>(".dialog-summary li"),
        (row) => {
          const time = row.querySelector("time");
          return {
            text: row.innerText,
            document: row.querySelector("bdi")?.innerText,
            created: time?.dateTime,
            shown: time?.innerText,
          };
        },
      ),
      zones: Array.from(
        panel.querySelectorAll<HTMLElement>(".tz"),
        (zone) => zone.innerText,
      ),
      text: (panel as HTMLElement).innerText,
      descriptions: panel.querySelectorAll(".dialog-description").length,
    }),
  );
  expect(rows.map((row) => row.document)).toEqual([
    job.entrypoint,
    second.entrypoint,
  ]);
  expect(rows.map((row) => row.created)).toEqual([
    job.created_at,
    second.created_at,
  ]);
  for (const row of rows) expect(row.shown).toContain("2026");
  expect(rows.map((row) => row.shown)).toEqual([
    "2026/10/19 00:00",
    "2026/10/19 00:00",
  ]);
  expect(rows.map((row) => row.text)).toEqual([
    expect.stringContaining("#1"),
    expect.stringContaining("#2"),
  ]);
  expect(zones).toEqual(["日時はUTC"]);
  expect(text).not.toContain("job_");
  expect(descriptions).toBe(0);
  await checkAttributeSpacing(page, "jobs");
  await checkTextReflow(dialog);
  expect(bodies).toEqual([]);
  await dialog.locator("button[type=submit]").click();
  await dialog.waitFor({ state: "detached" });
  expect(bodies).toEqual([{ ids: [jobId, retryId] }]);
  expect(errors).toEqual([]);
});

it("keeps the selected jobs and filter draft while new rows arrive", async () => {
  const { page, errors } = await fixture("jobs");
  const check = page.locator(`[data-select="${jobId}"]`);
  await check.check();
  const draft = page.locator('#job-filter input[name="query"]');
  await draft.fill("main.tex");
  await draft.selectText();
  await page.route("**/admin/api/v1/jobs", (route) =>
    route.fulfill({
      json: {
        items: [
          { ...job, id: retryId },
          { ...job, status: "failed" },
        ],
        nextCursor: null,
      },
    }),
  );
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  const pending = page.locator("[data-pending] button");
  await pending.waitFor();
  expect(
    await draft.evaluate((node: HTMLInputElement) => [
      document.activeElement === node,
      node.selectionStart,
      node.selectionEnd,
    ]),
  ).toEqual([true, 0, 8]);
  expect(await page.locator("[data-j-retry]").count()).toBe(1);
  await pending.click();
  expect(await check.isChecked()).toBe(true);
  expect(await page.locator(`[data-select="${retryId}"]`).isChecked()).toBe(
    false,
  );
  const bodies: unknown[] = [];
  await page.route("**/admin/api/v1/jobs/bulk-delete", (route) => {
    bodies.push(route.request().postDataJSON());
    return route.fulfill({ json: { accepted: [jobId], rejected: [] } });
  });
  await page.locator("#delete-selected").click();
  const dialog = page.getByRole("dialog");
  expect(await dialog.locator("h2").innerText()).toBe(
    "1件のジョブを削除しますか？",
  );
  expect(await dialog.locator(".notice").innerText()).toBe(
    "入力ファイルと変換結果も削除します。",
  );
  expect(await dialog.locator("li").innerText()).toContain(job.entrypoint);
  expect(
    await page.locator(`[data-row="${jobId}"] .result-number`).innerText(),
  ).toBe("#2");
  expect(await dialog.locator(".result-number").innerText()).toBe("#2");
  expect(await dialog.locator("time").getAttribute("datetime")).toBe(
    job.created_at,
  );
  expect(await dialog.locator("time").innerText()).toContain("2026");
  expect(await dialog.innerText()).not.toContain(jobId);
  expect(bodies).toEqual([]);
  await page.locator("dialog button[type=submit]").click();
  await expect.poll(() => check.isChecked()).toBe(false);
  expect(bodies).toEqual([{ ids: [jobId] }]);
  expect(errors).toEqual([]);
});

it("resumes an unfinished key dialog after the same administrator signs in again", async () => {
  const { page, mutations, errors } = await fixture("keys", {
    query: `?account=${requestedId}`,
  });
  await page.locator("#key-create").click();
  const name = page.locator('dialog input[name="name"]');
  await name.fill("Kept draft");
  await page.route(
    "**/admin/api/v1/me",
    (route) => route.fulfill({ status: 401, json: {} }),
    { times: 1 },
  );
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  const login = page.locator('dialog [data-connection="signed-out"] a');
  await login.waitFor();
  expect(await login.getAttribute("target")).toBe("_blank");
  const issue = page.locator("dialog button[type=submit]");
  expect(await issue.isDisabled()).toBe(true);
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { csrfToken: "new-csrf" } }),
  );
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(() => issue.isEnabled()).toBe(true);
  expect(await name.inputValue()).toBe("Kept draft");
  await issue.click();
  await page.locator("[data-issued-credential]").waitFor();
  expect(mutations.map((request) => request.csrf)).toEqual(["new-csrf"]);
  expect(errors).toEqual([]);
});

for (const locale of ["ja", "en"] as const) {
  it(`marks the last healthy ${locale} overview as stale and recovers in place`, async () => {
    const messages = adminLabels(locale);
    const { page, errors } = await fixture("dashboard", { locale });
    await page.route("**/admin/api/v1/system/status", (route) =>
      route.fulfill({
        json: { maintenance: "normal", worker: "running", writeEnabled: true },
      }),
    );
    await page.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange")),
    );
    await page.getByText(messages("dailyHealthy"), { exact: true }).waitFor();
    await page.route(
      "**/admin/api/v1/system/status",
      (route) => route.fulfill({ status: 503, json: {} }),
      { times: 2 },
    );
    for (const state of ["stale", "offline", "recovered"]) {
      await page.evaluate(() =>
        document.dispatchEvent(new Event("visibilitychange")),
      );
      const notice = page.locator(`[data-connection="${state}"]`);
      await notice.waitFor();
      for (const width of [320, 390, 1280]) {
        await page.setViewportSize({ width, height: 844 });
        await checkInlineNotice(notice, page.locator("#content"));
      }
      expect(
        (await page.locator("#dashboard-status").innerText()).includes(
          messages("dailyHealthy"),
        ),
      ).toBe(state === "recovered");
    }
    expect(errors).toEqual([]);
  });
}

for (const locale of displayLocales) {
  it(`keeps the system readings below the ${locale} connection notice`, async () => {
    const { page, errors, mutations } = await fixture("system", {
      locale,
      verificationKids: ["old"],
    });
    await page.locator("#operate").waitFor();
    const actions = page.locator(
      "#operate button:is([data-maint],[data-worker],#ticket-revoke)",
    );
    const appearance = () =>
      actions.evaluateAll((buttons) =>
        buttons.map((button) => {
          const style = getComputedStyle(button);
          return [style.borderTopStyle, style.cursor, style.color];
        }),
      );
    const connected = await appearance();
    expect(connected).toHaveLength(4);
    await page.route(
      "**/admin/api/v1/system/status",
      (route) => route.fulfill({ status: 503, json: {} }),
      { times: 2 },
    );
    const refresh = () =>
      page.evaluate(() =>
        document.dispatchEvent(new Event("visibilitychange")),
      );
    await refresh();
    await page.locator("#content.outdated").waitFor();
    await refresh();
    const notice = page.locator("main > .livebar");
    await notice.waitFor();
    for (const state of ["offline", "recovered"]) {
      if (state === "recovered") {
        await refresh();
        await expect
          .poll(() => notice.textContent())
          .toBe(adminLabels(locale)("managementRecovered"));
      }
      for (const width of [320, 390, 1280]) {
        await page.setViewportSize({ width, height: 844 });
        await checkInlineNotice(notice, page.locator("#content"));
        await checkTextReflow(page.locator("#operate"));
        if (state === "offline") {
          const blocked = await appearance();
          expect(blocked).toHaveLength(4);
          for (const [border, cursor] of blocked) {
            expect(border).toBe("dashed");
            expect(cursor).toBe("not-allowed");
          }
        } else expect(await appearance()).toEqual(connected);
      }
      if (state === "offline") {
        await page.locator("#operate [data-worker=pause]").click();
        expect(await page.locator("dialog[open]").count()).toBe(0);
      }
    }
    expect(mutations).toEqual([]);
    expect(errors).toEqual([]);
  });
}

it("issues a reference from a job only with one of the input owner's keys", async () => {
  const { page, errors } = await fixture("jobs", { query: `?job=${jobId}` });
  const key = {
    apiKeyId: "key_owner",
    apiKeyName: "Key",
    serviceAccountName: "Service",
    userId,
    userLabel: "Owner",
  };
  await page.route(`**/admin/api/v1/sources/${sourceId}`, (route) =>
    route.fulfill({
      json: {
        id: sourceId,
        owner_user_id: userId,
        status: "ready",
        entrypoints: ["main.tex"],
        jobs: [],
        paths: ["main.tex"],
      },
    }),
  );
  await page.route("**/admin/api/v1/jobs/render-targets", (route) =>
    route.fulfill({
      json: {
        items: [{ ...key, userId: "user_other", apiKeyId: "key_other" }, key],
      },
    }),
  );
  const bodies: unknown[] = [];
  const sourceRef = "source_ref_" + "a".repeat(32);
  await page.route(
    `**/admin/api/v1/sources/${sourceId}/source-ref`,
    (route) => {
      bodies.push(route.request().postDataJSON());
      return route.fulfill({
        json: { sourceRef, expiresAt: "2099-01-01T00:00:00Z" },
      });
    },
  );
  await page.locator("#job-actions summary").click();
  await page.locator("[data-job-reference]").click();
  const target = page.locator("dialog[open] [name=apiKeyId]");
  await target.waitFor();
  expect(await target.locator("option").count()).toBe(1);
  expect(bodies).toEqual([]);
  await page.locator("dialog[open] button[type=submit]").click();
  await page.locator("dialog[open] .key").waitFor();
  expect(bodies).toEqual([{ apiKeyId: key.apiKeyId }]);
  expect(await page.locator("dialog[open] .key").textContent()).toBe(sourceRef);
  expect(errors).toEqual([]);
});

it.each(["jobs", "sources"])(
  "confirms the reason before a reviewed %s download",
  async (resource) => {
    const isJob = resource === "jobs";
    const id = isJob ? jobId : sourceId;
    const { page, errors, jobState } = await fixture(resource, {
      query: isJob ? "?job=" + id : "?source=" + id,
      contentAccess: true,
    });
    // Exercise the normal browser download even on hosts with a native picker.
    await page.evaluate(() => {
      Object.defineProperty(window, "showSaveFilePicker", {
        value: undefined,
        configurable: true,
      });
    });
    const path = "/admin/api/v1/" + resource + "/" + id + "/download";
    const requests: unknown[] = [];
    await page.route("**" + path, async (route) => {
      requests.push({
        csrf: route.request().headers()["x-csrf-token"],
        body: route.request().postDataJSON() as unknown,
      });
      await route.fulfill({
        body: Buffer.from("test"),
        contentType: "application/octet-stream",
        headers: { "Content-Disposition": "attachment" },
      });
    });
    if (isJob) {
      await page.locator("#job-technical").waitFor({ state: "attached" });
      jobState.current = {
        ...job,
        status: "succeeded",
        user_id: "user_other",
        contentAccess: true,
        artifacts: [
          {
            type: "pdf",
            relative_path: "result.pdf",
            size: 4,
            sha256: "a".repeat(64),
            open_url: "/unused",
          },
        ],
      };
      await page.evaluate(() =>
        document.dispatchEvent(new Event("visibilitychange")),
      );
      await page.locator("#download-bundle").click();
      expect(await page.locator('a[href="/unused"]').count()).toBeGreaterThan(
        0,
      );
    } else await page.locator("[data-source-file]").click();
    const summary = page.locator("dialog[open] .dialog-summary");
    expect(await summary.textContent()).toContain(
      messages("reviewedDownloadLimit"),
    );
    expect(await summary.textContent()).toContain(
      isJob ? "> 104 B" : messages("unknown"),
    );
    expect(
      await page
        .locator("dialog .dialog-summary + label textarea[name=reason]")
        .inputValue(),
    ).toBe("");
    const submit = page.locator('dialog button[type="submit"]');
    await submit.click();
    expect(requests).toEqual([]);
    await page.locator("dialog textarea[name=reason]").fill("Case 42");
    const downloaded = page.waitForEvent("download");
    await submit.click();
    expect((await downloaded).suggestedFilename()).toBe(
      isJob ? id + "-bundle.zip" : "main.tex",
    );
    expect(requests).toEqual([
      {
        csrf: "fixture-csrf",
        body: {
          reason: "Case 42",
          ...(isJob
            ? { includeSource: true }
            : { file: "main.tex", sha256: "e".repeat(64) }),
        },
      },
    ]);
    expect(errors).toEqual([]);
  },
);

it.each([0, 1])(
  "checks the Source ZIP size before asking for a reason at 32 MiB plus %i bytes",
  async (extra) => {
    const { page, errors } = await fixture("sources", {
      query: "?source=" + sourceId,
      contentAccess: true,
      sourceSize: 32 * 1024 * 1024 + extra,
    });
    await page.evaluate(() => {
      Object.defineProperty(window, "showSaveFilePicker", {
        value: undefined,
        configurable: true,
      });
    });
    const requests: string[] = [];
    await page.route(
      "**/admin/api/v1/sources/" + sourceId + "/download",
      (route) => {
        requests.push(route.request().method());
        return route.abort();
      },
    );
    await page.locator("#source-zip").click();
    const dialog = page.locator("dialog[open]");
    expect(await dialog.textContent()).toContain(
      messages("reviewedDownloadLimit"),
    );
    expect(await dialog.textContent()).toContain(
      messages("size") + (extra ? " 33,554,433 B" : " 32 MiB"),
    );
    expect(await dialog.locator("textarea[name=reason]").count()).toBe(
      extra ? 0 : 1,
    );
    expect(await dialog.locator("button[type=submit]").count()).toBe(
      extra ? 0 : 1,
    );
    await dialog.locator(".dialog-close").click();
    if (extra) {
      // The size of an individual file is independent of its containing ZIP.
      await page.locator("[data-source-file]").click();
      await dialog.locator("textarea[name=reason]").waitFor();
      expect(await dialog.textContent()).toContain(messages("unknown"));
    }
    expect(requests).toEqual([]);
    expect(errors).toEqual([]);
  },
);

it.each(["number", "string"])(
  "accounts for the manifest when the listed bundle entries already fill 32 MiB with a %s size",
  async (kind) => {
    const { page, errors, jobState } = await fixture("jobs", {
      query: "?job=" + jobId,
      contentAccess: true,
    });
    await page.evaluate(() => {
      Object.defineProperty(window, "showSaveFilePicker", {
        value: undefined,
        configurable: true,
      });
    });
    await page.locator("#job-technical").waitFor({ state: "attached" });
    const size = 32 * 1024 * 1024 - job.source_size;
    jobState.current = {
      ...job,
      status: "succeeded",
      user_id: "user_other",
      contentAccess: true,
      artifacts: [
        {
          type: "pdf",
          relative_path: "result.pdf",
          size: kind === "string" ? String(size) : size,
          sha256: "a".repeat(64),
          open_url: "/unused",
        },
      ],
    };
    await page.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange")),
    );
    await page.locator("#download-bundle").click();
    const dialog = page.locator("dialog[open]");
    expect(await dialog.textContent()).toContain("> 32 MiB");
    expect(await dialog.textContent()).toContain(
      messages("reviewedDownloadLimit"),
    );
    expect(await dialog.locator("textarea, button[type=submit]").count()).toBe(
      0,
    );
    expect(errors).toEqual([]);
  },
);

it("picks the Source ZIP before posting and cancels without a request", async () => {
  const { page, errors } = await fixture("sources", {
    query: "?source=" + sourceId,
    contentAccess: true,
    sourceSize: 33 * 1024 * 1024,
  });
  const requests: unknown[] = [];
  await page.route(
    "**/admin/api/v1/sources/" + sourceId + "/download",
    (route) => {
      requests.push({
        method: route.request().method(),
        csrf: route.request().headers()["x-csrf-token"],
        body: route.request().postDataJSON() as unknown,
      });
      return route.fulfill({
        body: Buffer.from([0, 255, 2]),
        headers: { "Content-Disposition": "attachment" },
      });
    },
  );
  await page.evaluate(() => {
    const state = {
      names: [] as string[],
      bytes: [] as number[],
      closed: 0,
      aborted: 0,
    };
    Object.assign(window, {
      savedZip: state,
      showSaveFilePicker({ suggestedName }: { suggestedName: string }) {
        state.names.push(suggestedName);
        if (state.names.length === 1) throw new DOMException("", "AbortError");
        return Promise.resolve({
          createWritable: () =>
            Promise.resolve({
              write(bytes: Uint8Array) {
                state.bytes.push(...bytes);
                return Promise.resolve();
              },
              close() {
                state.closed++;
                return Promise.resolve();
              },
              abort() {
                state.aborted++;
                return Promise.resolve();
              },
            }),
        });
      },
    });
  });
  for (const attempt of [1, 2]) {
    await page.locator("#source-zip").click();
    const summary = page.locator("dialog[open] .dialog-summary");
    expect(await summary.textContent()).toContain("33 MiB");
    expect(await summary.textContent()).not.toContain(
      messages("reviewedDownloadLimit"),
    );
    await page.locator("dialog textarea[name=reason]").fill("Case 42");
    await page.locator('dialog button[type="submit"]').click();
    await page.locator("dialog[open]").waitFor({ state: "hidden" });
    if (attempt === 1) expect(requests).toEqual([]);
  }
  expect(requests).toEqual([
    {
      method: "POST",
      csrf: "fixture-csrf",
      body: { reason: "Case 42", sha256: "e".repeat(64) },
    },
  ]);
  expect(
    await page.evaluate(() => Reflect.get(window, "savedZip") as unknown),
  ).toEqual({
    names: [sourceId + ".zip", sourceId + ".zip"],
    bytes: [0, 255, 2],
    closed: 1,
    aborted: 0,
  });
  expect(errors).toEqual([]);
});

it.each([200, 206, 403])(
  "rejects an oversized or partial reviewed HTTP %s response before saving",
  async (status) => {
    const { page, errors } = await fixture("sources", {
      query: "?source=" + sourceId,
      contentAccess: true,
    });
    await page.evaluate(
      ({ status, path }) => {
        Object.defineProperty(window, "showSaveFilePicker", {
          value: undefined,
          configurable: true,
        });
        const original = window.fetch.bind(window);
        window.fetch = (input, init) => {
          if (input !== path) return original(input, init);
          const body = new ReadableStream<Uint8Array>({
            cancel() {
              document.body.dataset.cancelled = "yes";
            },
          });
          return Promise.resolve(
            new Response(body, {
              status,
              headers: {
                "Content-Disposition": "attachment",
                "Content-Length": String(32 * 1024 * 1024 + 1),
              },
            }),
          );
        };
      },
      { status, path: "/admin/api/v1/sources/" + sourceId + "/download" },
    );
    await page.locator("#source-zip").click();
    await page.locator("dialog textarea[name=reason]").fill("Case 42");
    await page.locator('dialog button[type="submit"]').click();
    await expect
      .poll(() => page.locator(".dialog-error").textContent())
      .toBe(
        messages(
          status === 200
            ? "reviewedDownloadLimit"
            : "theServerReturnedAnInvalidResponse",
        ),
      );
    expect(await page.locator("body").getAttribute("data-cancelled")).toBe(
      "yes",
    );
    expect(errors).toEqual([]);
  },
);
