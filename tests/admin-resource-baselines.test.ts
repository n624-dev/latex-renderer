import { previewResolutionLimits } from "../packages/contracts/src/preview-resolution-limits.js";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { ApiKeyService } from "../packages/auth/src/index.js";
import { RendererDatabase } from "../packages/database/src/index.js";
import { createAdminApp } from "../apps/admin-api/src/app.js";
import { AdminSystemService } from "../apps/admin-api/src/services/system.js";
import { retentionSettingDefinitions } from "../packages/server-setup-core/src/runtime-settings.mjs";
import { createAdmissionPublisher } from "../apps/renderer-worker/src/admission.js";
import { createResourceMonitor } from "../deploy/scripts/host-resources.mjs";
import { hostResources } from "./helpers/host-resources.js";
import { responseContract } from "./helpers/openapi-response.js";
import type {
  AdminActor,
  AdminDependencies,
} from "../apps/admin-api/src/types.js";

describe("resource policy effective baselines", () => {
  it.each([
    { key: "max_queue_length", baseline: 12 },
    { key: "max_user_storage_bytes", baseline: 256 * 1024 ** 2 },
    { key: "max_user_active_jobs", baseline: 20 },
    { key: "max_service_account_active_jobs", baseline: 5 },
    { key: "source_orphan_retention_minutes", baseline: 60 },
    { key: "source_history_retention_days", baseline: 30 },
    { key: "audit_log_retention_days", baseline: 365 },
  ] as const)(
    "uses effective $key before the first override and audits only successful changes",
    ({ key, baseline }) => {
      const database = new RendererDatabase(":memory:");
      database.migrate();
      try {
        database.raw
          .prepare("DELETE FROM system_settings WHERE key=?")
          .run(key);
        const service = new AdminSystemService({
            database,
            maxQueueLength: 12,
            maxUserStorageBytes: 256 * 1024 ** 2,
          } as AdminDependencies),
          admin = {
            id: "admin",
            role: "admin",
            type: "admin_key",
          } as AdminActor,
          owner = {
            id: "owner",
            role: "owner",
            type: "admin_key",
          } as AdminActor;
        expect(() =>
          service.updateConfig(admin, {
            key,
            value: baseline + 1,
            reason: "review",
          }),
        ).toThrow("Only an owner");
        expect(database.settings.value(key, null)).toBeNull();
        expect(
          database.raw
            .prepare("SELECT COUNT(*) AS count FROM audit_logs")
            .get(),
        ).toMatchObject({ count: 0 });
        service.updateConfig(admin, {
          key,
          value: baseline,
          reason: "same limit",
        });
        service.updateConfig(owner, {
          key,
          value: baseline + 1,
          reason: "reviewed capacity",
        });
        expect(() =>
          service.updateConfig(admin, {
            key,
            value: baseline + 2,
            reason: "review",
          }),
        ).toThrow("Only an owner");
        service.updateConfig(admin, {
          key,
          value: baseline,
          reason: "tighten",
        });
        expect(database.settings.value(key, null)).toBe(baseline);
        expect(
          database.raw
            .prepare("SELECT COUNT(*) AS count FROM audit_logs")
            .get(),
        ).toMatchObject({ count: 3 });
      } finally {
        database.close();
      }
    },
  );
});

it.each([
  ["preview_max_dpi", "maxDpi", 150],
  ["preview_max_edge_pixels", "maxEdgePixels", 1],
  ["preview_max_pixels", "maxPixels", 1],
  ["preview_max_variants_per_page", "maxVariantsPerPage", 1],
  ["preview_max_variants_per_job", "maxVariantsPerJob", 1],
] as const)(
  "restricts %s to the measured ceiling and audits changes",
  async (key, field, minimum) => {
    const { database, app, createKey, reset } = resetFixture();
    const owner = createKey("owner"),
      admin = createKey("admin");
    const maximum = previewResolutionLimits[field];
    const set = (token: string, value: unknown) =>
      app.request("/admin/api/v1/system/config", {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ key, value, reason: "Capacity" }),
      });
    expect(database.settings.previewLimits()).toEqual(previewResolutionLimits);
    for (const value of [minimum - 1, maximum + 1, minimum + 0.5, "off"]) {
      const response = await set(owner.token, value);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        error: { message: expect.any(String) as unknown },
      });
    }
    expect(database.settings.get(key)).toBeUndefined();
    expect(database.auditLogs.list()).toHaveLength(0);
    expect((await set(admin.token, minimum)).status).toBe(200);
    expect(database.settings.previewLimits()[field]).toBe(minimum);
    expect((await set(admin.token, maximum)).status).toBe(403);
    const body = { key, reason: "Restore" };
    expect((await reset(admin.token, body)).status).toBe(403);
    expect((await reset(owner.token, body)).status).toBe(200);
    expect(database.settings.previewLimits()).toEqual(previewResolutionLimits);
    expect(database.auditLogs.list()).toHaveLength(2);
    expect(database.auditLogs.list()).toContainEqual(
      expect.objectContaining({
        action: "system.config_updated",
        target_id: key,
        actor_id: admin.id,
        metadata_json: JSON.stringify({
          oldValue: maximum,
          newValue: minimum,
          reason: "Capacity",
          restartRequired: false,
        }),
      }),
    );
  },
);

describe("POST /system/config/reset", () => {
  it("restores the configured unused Source lifetime and rejects a bad host value", () => {
    const { database } = resetFixture();
    const service = new AdminSystemService({
      database,
      maxQueueLength: 12,
      maxUserStorageBytes: 256 * 1024 ** 2,
    } as AdminDependencies);
    const key = "source_orphan_retention_minutes";
    const effective = () =>
      service.config().effective.find((entry) => entry.key === key);
    const owner = {
      id: "owner",
      role: "owner",
      type: "admin_key",
    } as AdminActor;
    try {
      vi.stubEnv("SOURCE_ORPHAN_RETENTION_MINUTES", "75");
      expect(effective()).toMatchObject({ value: 75, source: "host" });
      expect(service.config().items.some((row) => row.key === key)).toBe(false);
      service.updateConfig(owner, {
        key,
        value: 60,
        reason: "explicit default",
      });
      expect(effective()).toMatchObject({ value: 60, source: "database" });
      service.updateConfig(owner, {
        key,
        value: 120,
        reason: "allow larger uploads",
      });
      expect(
        service.resetConfig(owner, { key, reason: "return to host" }),
      ).toMatchObject({ value: 75, source: "host" });
      vi.stubEnv("SOURCE_ORPHAN_RETENTION_MINUTES", "4");
      expect(() =>
        service.updateConfig(owner, { key, value: 60, reason: "check host" }),
      ).toThrow("SOURCE_ORPHAN_RETENTION_MINUTES");
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it.each([
    {
      key: "max_queue_length",
      override: 100,
      value: 77,
      source: "host",
      unit: "jobs",
      minimum: 1,
      maximum: 10_000,
      environment: "MAX_QUEUE_LENGTH",
    },
    {
      key: "source_orphan_retention_minutes",
      override: 90,
      value: 60,
      source: "default",
      unit: "minutes",
      minimum: 5,
      maximum: 1_440,
      environment: "SOURCE_ORPHAN_RETENTION_MINUTES",
    },
  ])(
    "clears $key, returns its $source value, and audits the reset",
    async ({ override, ...entry }) => {
      const { database, app, reset, createKey, timestamp } = resetFixture();
      const key = createKey("admin");
      database.settings.upsert(entry.key, override, "test", timestamp);
      const reason = "Restore the baseline";
      const response = await reset(key.token, { key: entry.key, reason });
      const expected = { ...entry, fallback: entry.value };
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual(expected);
      expect(database.settings.get(entry.key)).toBeUndefined();
      expect(database.auditLogs.list()).toEqual([
        expect.objectContaining({
          actor_type: "admin_key",
          actor_id: key.id,
          action: "system.config.reset",
          target_type: "system_setting",
          target_id: entry.key,
          result: "success",
          metadata_json: JSON.stringify({
            oldValue: override,
            newValue: entry.value,
            reason,
            restartRequired: false,
          }),
        }),
      ]);

      database.migrate();
      expect(database.settings.get(entry.key)).toBeUndefined();
      const config = await app.request("/admin/api/v1/system/config", {
        headers: { Authorization: `Bearer ${key.token}` },
      });
      expect(config.status).toBe(200);
      const { effective } = (await config.json()) as { effective: unknown[] };
      expect(effective).toContainEqual(expected);
    },
  );

  it("requires an owner when reset raises the effective limit", async () => {
    const { database, reset, createKey, timestamp } = resetFixture();
    const key = "max_queue_length";
    database.settings.upsert(key, 31, "test", timestamp);
    const body = { key, reason: "Restore queue capacity" };

    const denied = await reset(createKey("admin").token, body);
    expect(denied.status).toBe(403);
    await expect(denied.json()).resolves.toMatchObject({
      error: { code: "OWNER_REQUIRED" },
    });
    expect(database.settings.value(key, null)).toBe(31);
    expect(database.auditLogs.list()).toEqual([]);

    const allowed = await reset(createKey("owner").token, body);
    expect(allowed.status).toBe(200);
    await expect(allowed.json()).resolves.toMatchObject({
      key,
      value: 77,
      source: "host",
    });
    expect(database.settings.get(key)).toBeUndefined();
  });

  it("returns the current effective value and audits a reset with no override", async () => {
    const { database, reset, createKey } = resetFixture();
    const key = "max_queue_length";
    const reason = "Confirm the baseline";
    expect(database.settings.get(key)).toBeUndefined();
    const response = await reset(createKey("admin").token, { key, reason });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      key,
      value: 77,
      source: "host",
    });
    expect(database.settings.get(key)).toBeUndefined();
    expect(database.auditLogs.list()).toEqual([
      expect.objectContaining({
        action: "system.config.reset",
        target_id: key,
        metadata_json: JSON.stringify({
          oldValue: 77,
          newValue: 77,
          reason,
          restartRequired: false,
        }),
      }),
    ]);
  });

  it("requires the system write scope even for owners", async () => {
    const { database, reset, createKey } = resetFixture();
    const response = await reset(
      createKey("owner", ["admin:system:read"]).token,
      {
        key: "max_queue_length",
        reason: "Restore the baseline",
      },
    );
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "INSUFFICIENT_SCOPE" },
    });
    expect(database.auditLogs.list()).toEqual([]);
  });

  it.each([
    ["a non-runtime key", { key: "maintenance_mode", reason: "test" }],
    ["a missing reason", { key: "max_queue_length" }],
    ["an empty reason", { key: "max_queue_length", reason: "" }],
    ["a long reason", { key: "max_queue_length", reason: "x".repeat(501) }],
    [
      "an extra property",
      { key: "max_queue_length", reason: "test", value: 77 },
    ],
  ])("rejects %s", async (_label, body) => {
    const { database, reset, createKey, timestamp } = resetFixture();
    database.settings.upsert("max_queue_length", 100, "test", timestamp);
    const response = await reset(createKey("admin").token, body);
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "INVALID_REQUEST" },
    });
    expect(database.settings.value("max_queue_length", null)).toBe(100);
    expect(database.settings.value("maintenance_mode", null)).toBe("normal");
    expect(database.auditLogs.list()).toEqual([]);
  });
});

it.each([
  ["artifact_retention_hours", "RENDER_ARTIFACT_RETENTION_HOURS", 876000],
  ["source_retention_hours", "SOURCE_RETENTION_HOURS", 876000],
  [
    "project_artifact_retention_hours",
    "PROJECT_ARTIFACT_RETENTION_HOURS",
    876000,
  ],
  ["draft_preview_keep_generations", "DRAFT_PREVIEW_KEEP_GENERATIONS", 1000],
  ["job_history_retention_days", "JOB_HISTORY_RETENTION_DAYS", 36500],
] as const)(
  "enforces the declared maximum for %s from the host environment",
  (key, environment, maximum) => {
    expect(
      retentionSettingDefinitions({ [environment]: String(maximum) })[key],
    ).toMatchObject({
      fallback: maximum,
      maximum,
    });
    expect(() =>
      retentionSettingDefinitions({ [environment]: String(maximum + 1) }),
    ).toThrow(`${environment} must be an integer`);
  },
);

it("reads, sets and resets account limits under role and host constraints", async () => {
  const { app, database, createKey, reset, timestamp } = resetFixture();
  const admin = createKey("admin", ["admin:system:write", "admin:users:read"]);
  const owner = createKey("owner");
  const userId = "user_subject";
  database.users.insertInvitation({
    id: userId,
    displayName: "Subject",
    role: "user",
    createdBy: "test",
    timestamp,
  });
  const read = async (id = userId) => {
    const response = await app.request("/admin/api/v1/users/" + id, {
      headers: { Authorization: `Bearer ${admin.token}` },
    });
    expect(response.status).toBe(200);
    return response.json() as Promise<unknown>;
  };
  const reason = "Capacity review";
  const set = (token: string, key: string, value: number, id = userId) =>
    app.request("/admin/api/v1/system/config", {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ key, userId: id, value, reason }),
    });
  const jobs = "max_user_active_jobs",
    storage = "max_user_storage_bytes",
    mib = 1024 ** 2;
  const initial = {
    key: jobs,
    value: 20,
    source: "host",
    override: null,
    used: 0,
  };
  await expect(read()).resolves.toMatchObject({
    retention: expect.arrayContaining([
      expect.objectContaining({
        key: "source_retention_hours",
        override: null,
      }),
      expect.objectContaining({
        key: "allow_project_artifact_pinning",
        value: 1,
      }),
    ]) as unknown,
    limits: [
      { key: storage, value: 256 * mib, used: 0, source: "host" },
      initial,
    ],
  });
  expect((await set(admin.token, jobs, 1, "user_owner")).status).toBe(403);
  expect((await set(owner.token, jobs, 1, "missing")).status).toBe(404);
  for (const [key, value] of [
    [storage, 100 * mib - 1],
    [storage, 100 * 1024 ** 3 + 1],
    [jobs, 1001],
    [jobs, 0],
    [jobs, 1.5],
  ] as const)
    expect((await set(owner.token, key, value)).status).toBe(400);
  expect(database.auditLogs.list()).toEqual([]);
  const lower = await set(admin.token, jobs, 3);
  expect(lower.status).toBe(200);
  await expect(lower.json()).resolves.toMatchObject({
    key: jobs,
    source: "user",
    value: 3,
    hostValue: 20,
    used: 0,
  });
  expect((await set(admin.token, jobs, 4)).status).toBe(403);
  expect((await reset(admin.token, { key: jobs, userId, reason })).status).toBe(
    403,
  );
  expect((await set(admin.token, storage, 300 * mib)).status).toBe(403);
  expect((await set(owner.token, storage, 300 * mib)).status).toBe(200);
  expect((await set(owner.token, jobs, 30)).status).toBe(200);
  await expect(read()).resolves.toMatchObject({
    limits: [
      { value: 300 * mib, source: "user" },
      { value: 30, source: "user" },
    ],
  });
  await expect(read("user_admin")).resolves.toMatchObject({
    limits: [{ value: 256 * mib, source: "host" }, initial],
  });
  expect((await set(admin.token, jobs, 25)).status).toBe(403);
  const restored = await reset(admin.token, { key: jobs, userId, reason });
  expect(restored.status).toBe(200);
  await expect(restored.json()).resolves.toMatchObject(initial);
  expect(database.auditLogs.list()).toHaveLength(4);
  const audit = database.raw
    .prepare(
      "SELECT metadata_json FROM audit_logs WHERE action='system.config.reset'",
    )
    .get();
  expect(JSON.parse(String(audit?.metadata_json))).toMatchObject({
    userId,
    oldValue: 30,
    newValue: 20,
    oldOverride: 30,
    newOverride: null,
    reason,
  });
  const used = 180 * mib;
  database.sources.insertReserved({
    id: "source_held",
    ownerUserId: userId,
    size: used,
    sha256: "e".repeat(64),
    storageKey: "sources/source_held/source.zip",
    timestamp,
    expiresAt: "2099-01-01T00:00:00.000Z",
  });
  const lowered = await set(admin.token, storage, 150 * mib);
  expect(lowered.status).toBe(200);
  await expect(lowered.json()).resolves.toMatchObject({
    used,
    value: 150 * mib,
    source: "user",
  });
  database.settings.upsert(storage, 120 * mib, "test", timestamp);
  await expect(read()).resolves.toMatchObject({
    limits: [
      { value: 120 * mib, source: "host", override: 150 * mib, used },
      initial,
    ],
  });
  expect(
    (await reset(owner.token, { userId, key: storage, reason })).status,
  ).toBe(200);
  database.settings.delete(storage);
  await expect(read()).resolves.toMatchObject({
    limits: [{ value: 256 * mib, source: "host", override: null }, initial],
  });
});

it.each([
  ["source_history_retention_days", "SOURCE_HISTORY_RETENTION_DAYS"],
  ["audit_log_retention_days", "AUDIT_LOG_RETENTION_DAYS"],
] as const)(
  "keeps installed %s on reset and limits new overrides",
  async (key, env) => {
    vi.stubEnv(env, "36501");
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const { database, reset, createKey, app } = resetFixture();
    const admin = createKey("admin"),
      owner = createKey("owner");
    const set = (value: number) =>
      app.request("/admin/api/v1/system/config", {
        method: "PATCH",
        headers: {
          Authorization: "Bearer " + admin.token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ key, value, reason: "Cleanup" }),
      });
    expect((await set(36501)).status).toBe(400);
    expect((await set(1)).status).toBe(200);
    expect((await reset(admin.token, { key, reason: "Restore" })).status).toBe(
      403,
    );
    expect(database.settings.value(key, 0)).toBe(1);
    expect(
      await (await reset(owner.token, { key, reason: "Restore" })).json(),
    ).toMatchObject({ source: "host", value: 36501, maximum: 36500 });
  },
);

it("preserves the host pinning ban through reset and suppresses automatic holds", async () => {
  vi.stubEnv("ALLOW_PROJECT_ARTIFACT_PINNING", "0");
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const { database, createKey, app, reset, timestamp } = resetFixture();
  const admin = createKey("admin"),
    owner = createKey("owner");
  const key = "allow_project_artifact_pinning",
    userId = "user_admin";
  const grant = (token: string) =>
    app.request("/admin/api/v1/system/config", {
      method: "PATCH",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ key, value: 1, reason: "Storage" }),
    });
  expect(database.settings.allowsProjectPinning(userId)).toBe(false);
  expect((await grant(admin.token)).status).toBe(403);
  expect((await grant(owner.token)).status).toBe(200);
  expect(database.settings.allowsProjectPinning(userId)).toBe(true);
  expect(
    (await reset(admin.token, { key, reason: "Restore host policy" })).status,
  ).toBe(200);
  expect(database.settings.allowsProjectPinning(userId)).toBe(false);
  database.jobs.insertReserved({
    id: "pending",
    userId,
    serviceAccountId: "sa_admin",
    apiKeyId: admin.id,
    timestamp,
    sourceSize: 1,
    sourceSha256: "a".repeat(64),
    rendererVersion: "test",
    reservedOutputBytes: 1,
  });
  database.raw.exec(
    "INSERT INTO job_output_policies(job_id,policy_id,mode,immediate) VALUES ('pending','test','latest',0)",
  );
  expect(
    database.raw
      .prepare("SELECT 1 FROM job_output_policies WHERE job_id='pending'")
      .get(),
  ).toBeUndefined();
});

it("restricts per-user retention to server limits and audits reset without changing existing Jobs", async () => {
  const { app, database, createKey, timestamp } = resetFixture();
  const admin = createKey("admin"),
    owner = createKey("owner");
  const userId = "user_admin",
    key = "source_retention_hours";
  const pin = "allow_project_artifact_pinning";
  const call = (method: string, body: object, credential = admin) =>
    app.request(
      "/admin/api/v1/system/config" + (method === "POST" ? "/reset" : ""),
      {
        method,
        headers: {
          Authorization: `Bearer ${credential.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ reason: "Storage policy", ...body }),
      },
    );
  database.settings.upsert(key, 80, admin.id, timestamp);
  for (const input of [
    { userId, key, value: 81 },
    { userId, key: "job_history_retention_days", value: 1 },
    { userId, key: "max_queue_length", value: 1 },
    { userId, key: pin, value: 2 },
  ])
    expect((await call("PATCH", input)).status).toBe(400);
  expect(
    (await call("PATCH", { key, userId: "missing", value: 12 })).status,
  ).toBe(404);
  expect((await call("PATCH", { key, userId, value: 37 })).status).toBe(200);
  const preview = await app.request(
    `/admin/api/v1/system/config/preview?key=${key}&userId=${userId}`,
    {
      headers: { Authorization: `Bearer ${admin.token}` },
    },
  );
  expect(await preview.json()).toMatchObject({
    userId,
    key,
    currentValue: 37,
    proposedValue: 80,
    override: 37,
    maximum: 80,
  });
  const admit = (id: string) => {
    database.jobs.insertReserved({
      id,
      userId,
      serviceAccountId: "sa_admin",
      apiKeyId: admin.id,
      timestamp,
      sourceSize: 1,
      sourceSha256: "a".repeat(64),
      rendererVersion: "test",
      reservedOutputBytes: 1,
    });
    return database.jobs.getVisible(id);
  };
  expect(admit("original")).toMatchObject({ source_retention_hours: 37 });
  database.settings.upsert(key, 24, admin.id, timestamp);
  expect(admit("limited")).toMatchObject({ source_retention_hours: 24 });
  expect((await call("POST", { userId, key })).status).toBe(200);
  database.settings.delete(key);
  expect(admit("inherited")).toMatchObject({ source_retention_hours: 168 });
  expect(database.jobs.getVisible("original")).toMatchObject({
    source_retention_hours: 37,
  });
  expect((await call("PATCH", { key: pin, value: 0 })).status).toBe(200);
  expect(
    (await call("PATCH", { key: pin, userId, value: 1 }, owner)).status,
  ).toBe(400);
  expect((await call("POST", { key: pin })).status).toBe(403);
  expect((await call("POST", { key: pin }, owner)).status).toBe(200);
  expect(database.auditLogs.list()).toHaveLength(4);
  expect(
    database.auditLogs.list().some((row) => row.metadata_json.includes(userId)),
  ).toBe(true);
});

it("previews and audits Admin retention changes and resets within host limits", async () => {
  vi.stubEnv("ARTIFACT_RETENTION_HOURS", "72");
  vi.stubEnv("SOURCE_RETENTION_HOURS", "120");
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const { app, database, createKey } = resetFixture();
  const reader = createKey("owner", ["admin:system:read"]);
  const actor = createKey("admin", ["admin:system:write"]);
  const key = "source_retention_hours";
  const call = (
    suffix: string,
    method = "GET",
    body?: object,
    credential = method === "GET" ? reader : actor,
  ) =>
    app.request("/admin/api/v1/system/config" + suffix, {
      method,
      headers: {
        Authorization: `Bearer ${credential.token}`,
        "Content-Type": "application/json",
      },
      ...(body && { body: JSON.stringify(body) }),
    });
  const preview = await call(`/preview?key=${key}&value=336`);
  expect(preview.status).toBe(200);
  await expect(preview.json()).resolves.toEqual({
    key,
    currentValue: 120,
    proposedValue: 336,
    existingItemsChanged: 0,
    unit: "hours",
    sharedSourceDeadlineMayExtend: true,
  });
  expect(
    (await call(`/preview?key=${key}&value=336`, "GET", undefined, actor))
      .status,
  ).toBe(403);
  expect(
    (await call("", "PATCH", { key, value: 336, reason: "Read only" }, reader))
      .status,
  ).toBe(403);
  expect(
    (await call("/reset", "POST", { key, reason: "Read only" }, reader)).status,
  ).toBe(403);
  expect(database.auditLogs.list()).toEqual([]);
  for (const value of ["-1", "1e2", "876001"])
    expect((await call(`/preview?key=${key}&value=${value}`)).status).toBe(400);
  expect(
    (await call("", "PATCH", { key, value: 336, reason: "  " })).status,
  ).toBe(400);
  expect(
    (
      await call("", "PATCH", {
        key: "draft_preview_retention_hours",
        value: 73,
        reason: "Too long",
      })
    ).status,
  ).toBe(400);
  expect(
    (await call("", "PATCH", { key, value: 336, reason: "More time" })).status,
  ).toBe(200);
  expect(
    (
      await call("", "PATCH", {
        key: "draft_preview_keep_generations",
        value: 0,
        reason: "Disable threshold",
      })
    ).status,
  ).toBe(200);
  const resetPreview = await call(`/preview?key=${key}`);
  await expect(resetPreview.json()).resolves.toMatchObject({
    currentValue: 336,
    proposedValue: 120,
    existingItemsChanged: 0,
    sharedSourceDeadlineMayExtend: true,
  });
  const reset = await call("/reset", "POST", {
    key,
    reason: "Restore host settings",
  });
  expect(reset.status).toBe(200);
  await expect(reset.json()).resolves.toMatchObject({
    value: 120,
    source: "host",
  });
  expect(database.settings.get(key)).toBeUndefined();
  expect(database.auditLogs.list()).toHaveLength(3);
  expect(database.auditLogs.list()).toContainEqual(
    expect.objectContaining({
      actor_id: actor.id,
      action: "system.config_updated",
      target_id: key,
      metadata_json: JSON.stringify({
        oldValue: 120,
        newValue: 336,
        reason: "More time",
        existingItemsChanged: 0,
        restartRequired: false,
      }),
    }),
  );
  expect(database.auditLogs.list()).toContainEqual(
    expect.objectContaining({
      actor_type: "admin_key",
      actor_id: actor.id,
      action: "system.config.reset",
      target_id: key,
      metadata_json: JSON.stringify({
        oldValue: 336,
        newValue: 120,
        reason: "Restore host settings",
        existingItemsChanged: 0,
        restartRequired: false,
      }),
    }),
  );
});

it("changes PSI limits with owner approval for relaxing and shows the applied measurement to administrators only", async () => {
  const { app, database, createKey } = resetFixture();
  const conform = responseContract("admin");
  const admin = createKey("admin"),
    owner = createKey("owner");
  const key = "renderer_memory_psi_limit_percent";
  const call = async (
    operation: string,
    status: number,
    token: string,
    body?: object,
  ) => {
    const [method = "", path = ""] = operation.split(" ");
    const response = await app.request("/admin/api/v1" + path, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      ...(body && { body: JSON.stringify(body) }),
    });
    await conform(operation, response.clone(), status);
    return (await response.json()) as Record<string, unknown>;
  };
  const set = (value: unknown, token: string, status: number) =>
    call("PATCH /system/config", status, token, {
      key,
      value,
      reason: "review",
    });

  expect(
    (await call("GET /system/config", 200, admin.token)).effective,
  ).toContainEqual({
    key,
    value: 10,
    source: "default",
    unit: "percent",
    minimum: 0.01,
    maximum: 100,
    fallback: 10,
    environment: "RENDERER_MEMORY_PSI_LIMIT_PERCENT",
    allowOff: true,
  });
  await set(5.5, admin.token, 200);
  for (const value of [10, "off"]) await set(value, admin.token, 403);
  for (const value of [0, 100.5, 1.234, "10", "none", null])
    await set(value, owner.token, 400);
  await set("off", owner.token, 200);
  // A percentage is stricter than off, so an admin can turn the check on again.
  await set(100, admin.token, 200);
  await set("off", owner.token, 200);
  expect(
    await call("POST /system/config/reset", 200, admin.token, {
      key,
      reason: "Default",
    }),
  ).toMatchObject({ value: 10, source: "default" });
  expect(database.auditLogs.list()).toHaveLength(5);

  expect(await call("GET /system/status", 200, admin.token)).toMatchObject({
    rendering: { admission: null },
  });
  const monitor = createResourceMonitor({
    read: () =>
      hostResources(1, {
        memoryPsi: { status: "failed" },
        ioPsi: { status: "unsupported" },
        storage: [
          {
            roles: ["data"],
            status: "ok",
            totalBytes: 10,
            availableBytes: 5,
            availableInodes: null,
            writable: null,
          },
        ],
      }),
    limits: () => ({ memory: 10, io: 50 }),
  });
  createAdmissionPublisher(
    database,
    {
      startMemoryBytes: 2,
      maximumMemoryBytes: 3,
      maximumSwapBytes: 1,
      minFreeStorageBytes: 20,
    },
    () => undefined,
  )(monitor.assess({ memoryBytes: 2 }), 3);
  expect(await call("GET /system/status", 200, admin.token)).toMatchObject({
    rendering: {
      admission: {
        state: "memory_low",
        reasons: ["memory_low", "metrics_unavailable"],
        fresh: true,
        memoryPsi: { result: "unknown", status: "failed", percent: null },
        ioPsi: { result: "unsupported" },
        findings: [
          { code: "start_memory_below_render_limit" },
          { code: "swap_missing" },
          { code: "free_storage_exceeds_capacity", severity: "blocking" },
        ],
      },
    },
  });
});

it("changes the automatic limit for new Jobs and shows its state to administrators", async () => {
  const { app, database, createKey } = resetFixture();
  const conform = responseContract("admin");
  const admin = createKey("admin"),
    owner = createKey("owner");
  const key = "resource_shortage_limit_minutes";
  const call = async (
    operation: string,
    status: number,
    token: string,
    body?: object,
  ) => {
    const [method = "", path = ""] = operation.split(" ");
    const response = await app.request("/admin/api/v1" + path, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      ...(body && { body: JSON.stringify(body) }),
    });
    await conform(operation, response.clone(), status);
    return (await response.json()) as Record<string, unknown>;
  };
  const set = (value: unknown, token: string, status: number) =>
    call("PATCH /system/config", status, token, {
      key,
      value,
      reason: "review",
    });
  const limit = async () =>
    (await call("GET /system/status", 200, admin.token)).rendering as {
      shortageLimit: object;
    };

  expect(
    (await call("GET /system/config", 200, admin.token)).effective,
  ).toContainEqual({
    key,
    value: 0,
    source: "default",
    unit: "minutes",
    minimum: 0,
    maximum: 1440,
    minimumEnabled: 5,
    fallback: 0,
    environment: "RESOURCE_SHORTAGE_LIMIT_MINUTES",
  });
  expect(await limit()).toMatchObject({
    shortageLimit: { minutes: 0, active: false, shortageSince: null },
  });
  for (const value of [-1, 1, 4, 1441, 7.5, "off", "30", null])
    await set(value, owner.token, 400);
  // Turning the limit on or shortening the time restricts more, the rest needs an owner.
  await set(60, admin.token, 200);
  await set(30, admin.token, 200);
  for (const value of [0, 31]) await set(value, admin.token, 403);
  expect(
    (
      await call("POST /system/config/reset", 403, admin.token, {
        key,
        reason: "Off",
      })
    ).error,
  ).toMatchObject({ code: "OWNER_REQUIRED" });
  await set(31, owner.token, 200);
  expect(database.auditLogs.list()).toHaveLength(3);

  let time = Date.now() - 40 * 60_000;
  const monitor = createResourceMonitor({
    now: () => time,
    read: () => hostResources(1),
    limits: () => ({ memory: 10, io: 50 }),
  });
  // A new publisher continues the stored shortage, as after a Worker restart.
  const publisher = () =>
    createAdmissionPublisher(
      database,
      {
        startMemoryBytes: 2,
        maximumMemoryBytes: 3,
        maximumSwapBytes: 0,
        minFreeStorageBytes: 0,
      },
      () => undefined,
    );
  const shortageSince = new Date(time).toISOString();
  for (; time <= Date.now(); time += 60_000) {
    monitor.sample(0);
    publisher()(monitor.assess({ memoryBytes: 2 }), 3);
  }
  expect(await limit()).toMatchObject({
    shortageLimit: { minutes: 31, active: true, shortageSince },
  });
  expect(database.settings.value("maintenance_mode", null)).toBe("normal");
  expect(
    await call("POST /system/config/reset", 200, owner.token, {
      key,
      reason: "Off",
    }),
  ).toMatchObject({ value: 0, source: "default" });
  expect(await limit()).toMatchObject({
    shortageLimit: { minutes: 0, active: false },
  });
});

it.each([undefined, "24"])(
  "caps Draft preview retention with ARTIFACT_RETENTION_HOURS=%s",
  async (cap) => {
    vi.stubEnv("ARTIFACT_RETENTION_HOURS", cap);
    vi.stubEnv("DRAFT_PREVIEW_RETENTION_HOURS", "48");
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const { app, database, createKey, timestamp } = resetFixture();
    const actor = createKey("admin");
    const headers = {
      Authorization: `Bearer ${actor.token}`,
      "Content-Type": "application/json",
    };
    const path = "/admin/api/v1/system/config";
    const key = "draft_preview_retention_hours";
    const config = await app.request(path, { headers });
    expect(config.status).toBe(200);
    const { effective } = (await config.json()) as { effective: unknown[] };
    expect(effective).toContainEqual(
      expect.objectContaining({ key, value: 24, maximum: 24 }),
    );
    expect(
      (await app.request(`${path}/preview?key=${key}&value=72`, { headers }))
        .status,
    ).toBe(400);
    expect(
      (
        await app.request(path, {
          method: "PATCH",
          headers,
          body: JSON.stringify({ key, value: 72, reason: "Longer retention" }),
        })
      ).status,
    ).toBe(400);

    // An override saved before the host cap was reduced is also bounded at admission.
    database.settings.upsert(key, 72, actor.id, timestamp);
    const principal = database.webPrincipals.ensure("user_admin");
    database.jobs.insertDraftRender({
      id: "draft",
      userId: "user_admin",
      serviceAccountId: principal.service_account_id,
      apiKeyId: principal.api_key_id,
      rendererVersion: "test",
      manifestSha256: "a".repeat(64),
      entrypoint: "main.tex",
      engine: "lualatex",
      timestamp,
      reservedOutputBytes: 0,
    });
    expect(database.jobs.get("draft")?.artifact_retention_hours).toBe(24);
  },
);

it.each(["log", "preview"])(
  "shows the configured and capped %s durations for set and reset",
  async (artifact) => {
    vi.stubEnv("RENDER_ARTIFACT_RETENTION_HOURS", "12");
    vi.stubEnv("PROJECT_ARTIFACT_RETENTION_HOURS", "72");
    vi.stubEnv(`${artifact.toUpperCase()}_RETENTION_HOURS`, "24");
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const { app, database, createKey, timestamp } = resetFixture();
    const { token, id } = createKey("admin", ["admin:system:read"]);
    database.settings.upsert(
      "project_artifact_retention_hours",
      36,
      id,
      timestamp,
    );
    const key = `${artifact}_retention_hours`;
    const preview = async (suffix: string) => {
      const response = await app.request(
        `/admin/api/v1/system/config/preview?key=${key}${suffix}`,
        {
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      expect(response.status).toBe(200);
      const result: unknown = await response.json();
      return result;
    };
    await expect(preview("&value=48")).resolves.toMatchObject({
      currentValue: 24,
      proposedValue: 48,
      existingItemsChanged: 0,
      effectiveHours: {
        oneOff: { current: 12, proposed: 12 },
        project: { current: 24, proposed: 36 },
      },
    });
    database.settings.upsert(key, 48, id, timestamp);
    await expect(preview("")).resolves.toMatchObject({
      currentValue: 48,
      proposedValue: 24,
      existingItemsChanged: 0,
      effectiveHours: {
        oneOff: { current: 12, proposed: 12 },
        project: { current: 36, proposed: 24 },
      },
    });
  },
);

function resetFixture() {
  const database = new RendererDatabase(":memory:");
  onTestFinished(() => database.close());
  database.migrate();
  const timestamp = new Date().toISOString();
  const apiKeys = new ApiKeyService(
    database,
    new Map([["v1", Buffer.alloc(32, 1)]]),
    "v1",
  );
  const app = createAdminApp({
    database,
    apiKeys,
    browserAuth: {} as never,
    deploymentMode: "standalone",
    publicOrigin: "https://latex.example.com",
    allowedOrigins: new Set(),
    writeEnabled: true,
    storageRoot: process.cwd(),
    rendererVersion: "test",
    maxOutputBytes: 1,
    maxQueueLength: 77,
    maxUserStorageBytes: 256 * 1024 ** 2,
    minFreeStorageBytes: 1,
    activeTicketKid: "v1",
    verificationTicketKids: [],
  });
  function createKey(
    role: AdminActor["role"],
    scopes = ["admin:system:read", "admin:system:write"],
  ) {
    const userId = `user_${role}`;
    const serviceAccountId = `sa_${role}`;
    database.users.insertInvitation({
      id: userId,
      displayName: role,
      role,
      createdBy: "test",
      timestamp,
    });
    database.serviceAccounts.insert({
      id: serviceAccountId,
      ownerUserId: userId,
      name: role,
      clientType: "generic",
      timestamp,
    });
    const key = apiKeys.create("admin");
    database.apiKeys.insert({
      ...key,
      serviceAccountId,
      name: role,
      scopes,
      createdAt: timestamp,
      createdBy: "test",
    });
    return key;
  }
  const reset = (token: string, body: unknown) =>
    app.request("/admin/api/v1/system/config/reset", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
  return { database, app, createKey, reset, timestamp };
}
