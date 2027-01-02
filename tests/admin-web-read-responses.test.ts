import { previewResolutionLimits } from "../packages/contracts/src/preview-resolution-limits.js";
import { expect, it } from "vitest";
import { displayLocales } from "../packages/shared/src/locale.js";
import { adminCatalog } from "../apps/admin-web/src/admin-messages.js";
import {
  isTexState,
  isTexImages,
  isTexLanguages,
} from "../apps/admin-web/src/browser/admin/tex.js";
import {
  isBackupStatus,
  isRetentionStatus,
} from "../apps/admin-web/src/browser/admin/backups.js";
import { isSystemStatus } from "../apps/admin-web/src/browser/admin/system-responses.js";
import {
  isSettings,
  isTicketKeys,
  isAuditPage,
} from "../apps/admin-web/src/browser/admin/system.js";
import { isPendingRequest } from "../apps/admin-web/src/browser/admin/list-responses.js";
import {
  isJobDetail,
  isSourceDetail,
  isRenderTarget,
} from "../apps/admin-web/src/browser/admin/jobs.js";

it("accepts sparse manager data and checks nested TeX lists", () => {
  expect(
    isTexState({
      current: null,
      previous: null,
      desired: {},
      activeOperationId: null,
      updatePolicy: { effectiveNormalAutoUpdateMode: "monthly" },
      extra: 1,
    }),
  ).toBe(true);
  expect(isTexImages({})).toBe(true);
  expect(isTexImages({ repository: null, registryUnavailable: true })).toBe(
    true,
  );
  expect(
    isTexLanguages({ items: [{ id: "ja" }], effectiveCountry: null }),
  ).toBe(true);
  for (const input of [
    null,
    [],
    { desired: { languages: [1] } },
    { previous: { selector: {} } },
    { current: { securityUpdate: { cves: [] } } },
    { updatePolicy: { effectiveNormalAutoUpdateMode: "invalid" } },
    { runningAffectedImage: { advisoryIds: [], cves: [], advisories: [null] } },
  ])
    expect(isTexState(input)).toBe(false);
  expect(isTexImages({ weekly: [false] })).toBe(false);
  for (const items of [null, [null], [{}], [{ id: "ja", recommended: 1 }]])
    expect(isTexLanguages({ items })).toBe(false);
});

it("accepts a minimal retention answer and rejects broken plans and receipts", () => {
  const plan = { delete: [], protected: [], warnings: [] };
  const data = { schedule: "custom", freeBytes: 0, plan, candidates: null };
  const unit = { active: "inactive", result: "success" };
  const status = { backup: unit, verification: unit, latestVerification: null };
  expect(isBackupStatus(status)).toBe(true);
  expect(isBackupStatus({ ...status, backup: { active: "inactive" } })).toBe(
    false,
  );
  expect(
    isBackupStatus({ ...status, latestVerification: { archive: 3 } }),
  ).toBe(false);
  expect(isRetentionStatus(data)).toBe(true);
  for (const fields of [
    { plan: {} },
    { plan: { ...plan, warnings: [null] } },
    { archives: [null] },
    { archives: [{ name: 12, bytes: 1 }] },
    { proposedPlan: { ...plan, delete: "all" } },
    { lastRun: { status: "failed" } },
  ])
    expect(isRetentionStatus({ ...data, ...fields })).toBe(false);
});

it("checks services, controls, audit entries and sign-in requests before display", () => {
  const status = {
    maintenance: "normal",
    worker: "running",
    writeEnabled: true,
  };
  expect(
    isSystemStatus({
      ...status,
      health: null,
      rendering: { admission: null },
      extra: {},
    }),
  ).toBe(true);
  for (const fields of [
    { fontsourcePaused: "true" },
    { jobs: [{ status: "queued", count: "1" }] },
    { health: {} },
    { managementWork: [null] },
    { httpsManagement: { policy: "managed" } },
    {
      httpsManagement: {
        policy: "managed",
        eligibility: "eligible",
        recovery: "none",
      },
    },
    {
      httpsManagement: {
        policy: "managed",
        eligibility: "disabled",
        recovery: "none",
      },
    },
    {
      httpsManagement: {
        policy: "managed",
        eligibility: "host-unproven",
        recovery: "reload-pending",
      },
    },
    {
      httpsManagement: {
        policy: "disabled",
        eligibility: "unavailable",
        recovery: "unavailable",
      },
    },
    {
      httpsManagement: {
        policy: "unavailable",
        eligibility: "unavailable",
        recovery: "unavailable",
        error: "/private/record",
      },
    },
    { httpServices: { managed: true } },
    { rendering: { output: {} } },
    { rendering: { admission: { reasons: [] } } },
    { writeEnabled: 1 },
  ])
    expect(isSystemStatus({ ...status, ...fields })).toBe(false);
  expect(isTicketKeys({ verificationKids: [] })).toBe(false);
  expect(isTicketKeys({ activeKid: "x", verificationKids: [null] })).toBe(
    false,
  );
  const setting = {
    key: "worker_memory_psi_limit",
    unit: "percent",
    minimum: 0,
    maximum: 100,
    value: "off",
    fallback: 10,
    allowOff: true,
    source: "host",
  };
  expect(isSettings({ effective: [setting] })).toBe(true);
  expect(isSettings({ effective: [{ ...setting, minimum: "0" }] })).toBe(false);
  expect(
    isAuditPage({
      page: 1,
      pageSize: 50,
      total: 1,
      totalPages: 1,
      items: [null],
    }),
  ).toBe(false);
  const request = {
    id: "1",
    displayName: "Person",
    email: null,
    provider: "oidc",
    requestedAt: "today",
    emailConflict: false,
  };
  expect(isPendingRequest(request)).toBe(true);
  expect(isPendingRequest({ ...request, emailConflict: "false" })).toBe(false);
});

it("checks related jobs, file paths, artifacts and render targets", () => {
  const job = {
    id: "job",
    status: "queued",
    created_at: "today",
    artifacts_available: false,
    preview_limits: previewResolutionLimits,
    source_size: 10,
    artifacts: [],
    previews: [],
    retries: [],
  };
  const source = {
    id: "source",
    status: "ready",
    entrypoints: ["main.tex"],
    paths: [],
    size: 10,
    sha256: "hash",
    jobs: [job],
    deletable: false,
    jobsNextCursor: null,
  };
  expect(isJobDetail(job)).toBe(true);
  for (const fields of [
    { stages: { pdf: { status: "failed" } } },
    { retries: [{}] },
    { artifacts: [null] },
    { previews: [{}] },
    { preview_limits: { ...previewResolutionLimits, maxEdgePixels: 1.5 } },
    { preview_limits: { ...previewResolutionLimits, maxDpi: 149 } },
    { preview_page_sizes: [{ width: 0, height: 1 }] },
    {
      preview_recovery: {
        page: 1,
        state: "missing",
        retryUrl: null,
        retryable: "yes",
        errorCode: null,
      },
    },
    { retention: { state: "timed", origin: "user", deadline: 1, reasons: [] } },
    { preview_variants: [{ resolution: null }] },
    { preview_page_sizes: [null, 3] },
    { contentAccess: "yes" },
  ])
    expect(isJobDetail({ ...job, ...fields })).toBe(false);
  expect(isSourceDetail(source)).toBe(true);
  for (const fields of [
    { jobs: [{}] },
    { paths: [3] },
    { entrypoints: [null] },
    { deletable: 1 },
  ])
    expect(isSourceDetail({ ...source, ...fields })).toBe(false);
  const target = {
    apiKeyId: "key",
    apiKeyName: "CI",
    serviceAccountName: "Service",
    userId: "owner",
    userLabel: "Owner",
  };
  expect(isRenderTarget(target)).toBe(true);
  expect(isRenderTarget({ ...target, userId: null })).toBe(false);
});

it.each(displayLocales)(
  "names the affected read and the available recovery action in %s",
  (locale) => {
    const catalog = adminCatalog(locale);
    const feedback = [
      catalog.backupStatusInvalid,
      catalog.retentionInvalid,
      catalog.systemStatusInvalid,
      catalog.ticketKeysInvalid,
    ];
    expect(
      new Set([
        ...feedback,
        catalog.backupStatusUnavailable,
        catalog.retentionUnavailable,
        catalog.theServerReturnedAnInvalidResponse,
      ]).size,
    ).toBe(7);
    for (const message of feedback) expect(message).toMatch(/\S/);
    expect(catalog.systemStatusInvalid).toContain(catalog.refresh);
    expect(catalog.ticketKeysInvalid).toContain(catalog.refresh);
  },
);
