import { supplementalInventory } from "../deploy/scripts/server-settings-inventory.mjs";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  assertSetupApproval,
  parseServerConfigArgs,
  publishedInitialResult,
  runPublishedInitial,
  runServerConfigCommand,
  setupApprovalId,
} from "../deploy/scripts/server-config-cli.mjs";
import {
  readSetupDatabase,
  readSetupRuntimeOverrides,
} from "../deploy/scripts/server-setup-state.mjs";
import * as setupState from "../deploy/scripts/server-setup-state.mjs";
import * as workerHealth from "../deploy/scripts/worker-health.mjs";
import * as outputPreparation from "../deploy/scripts/prepare-renderer-output.mjs";
import { rendererOutputProfile } from "../deploy/scripts/renderer-output-settings.mjs";
import {
  applySetupOperation,
  provisionSetupOwner,
  recoverSetupOperation,
} from "../deploy/scripts/server-setup-operations.mjs";
import * as initialHost from "../deploy/scripts/server-setup-initial-host.mjs";
import * as setupPrepare from "../deploy/scripts/server-setup-prepare.mjs";
import * as authenticationHost from "../deploy/scripts/configure-authentication.mjs";
import { acquireMutationLockForPath } from "../deploy/scripts/mutation-lock.mjs";
import { writeSetupOwnerCredential } from "../deploy/scripts/server-setup-provision-owner.mjs";
import {
  assertFreshInstallationBinding,
  freshInstallationBinding,
} from "../deploy/scripts/server-install-files.mjs";
import { ServerInstallStore } from "../deploy/scripts/server-install-store.mjs";
import { installationSnapshotDigest } from "../deploy/scripts/server-install-transaction.mjs";
import {
  RendererDatabase,
  resolveRuntimeSetting,
} from "../packages/database/src/index.js";
import { httpIdleConfiguration } from "../deploy/scripts/http-idle-server.mjs";
import { managerIdleConfiguration } from "../deploy/scripts/runtime-mode.mjs";
import { workerIdleConfiguration } from "../deploy/scripts/worker-demand.mjs";
import {
  setupOutputStatus,
  wizardSettings,
} from "../deploy/scripts/server-setup-wizard.mjs";
import {
  SERVER_SETUP_SETTINGS,
  initialServerSetupDefaults,
  patchServerSetupReview,
  serverIdleReviewEnvironment,
  serverRuntimeReviewEnvironment,
  setupSettingsDiff,
  setupSettingsView,
  type ServerSetupReview,
  type ServerSetupSettingSchema,
  validateServerIdleReview,
} from "../packages/server-setup-core/src/index.mjs";

const dirs: string[] = [];
async function directory() {
  const dir = await mkdtemp(join(tmpdir(), "server-config-"));
  dirs.push(dir);
  return dir;
}
afterEach(async () => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0))
    await rm(dir, { recursive: true, force: true });
});

describe("shared typed setup settings", () => {
  it.each([
    ["fresh", 0, false, "full", "verified"],
    ["expired", 31_000, false, "monitoring-only", "pending"],
    ["stopping", 0, true, "monitoring-only", "pending"],
    ["future", -2_000, false, "monitoring-only", "pending"],
  ] as const)(
    "reports output protection with a %s database heartbeat",
    (_name, age, stopping, protection, result) => {
      const runtime = {
        ...initialServerSetupDefaults().runtime,
        databasePath: setupState.setupDatabasePath,
      };
      const environment = Object.fromEntries(
        serverRuntimeReviewEnvironment(runtime),
      );
      const preparedAt = new Date(Date.now() - 60_000).toISOString();
      const prepared = {
        backend: "ext4-loop" as const,
        configuredMode: "auto" as const,
        profile: rendererOutputProfile(environment),
        byteLimitEffective: true,
        fileCountLimitEffective: true,
        lastVerification: {
          result: "pending" as const,
          at: preparedAt,
          source: "host" as const,
        },
      };
      vi.spyOn(outputPreparation, "reviewRendererOutput").mockReturnValue(
        prepared,
      );
      vi.spyOn(workerHealth, "readWorkerOutputState").mockReturnValue(
        undefined,
      );
      const database = new RendererDatabase(":memory:");
      vi.spyOn(setupState, "readSetupDatabase").mockImplementation(
        (_path, read) => read(database.raw),
      );
      try {
        database.migrate();
        const at = new Date(Date.now() - age).toISOString();
        database.settings.upsert(
          "worker_heartbeat",
          {
            at,
            stopping,
            output: {
              ...prepared,
              preparedAt,
              lastVerification: { result: "verified", at, source: "worker" },
            },
          },
          "test",
          at,
        );
        expect(setupOutputStatus(runtime)).toMatchObject({
          backend: "ext4-loop",
          protection,
          lastVerification: { result },
        });
      } finally {
        database.close();
      }
    },
  );

  it("displays a stored Draft override capped by the default artifact lifetime", () => {
    const review = initialServerSetupDefaults();
    expect(
      setupSettingsView(review, { DRAFT_PREVIEW_RETENTION_HOURS: 72 }, []),
    ).toContainEqual(
      expect.objectContaining({
        name: "operator.draftPreviewRetentionHours",
        override: 72,
        effective: 24,
      }),
    );
  });

  it("declares every setting type", () => {
    const types: ServerSetupSettingSchema["type"][] = [
      "string",
      "integer",
      "boolean",
      "string[]",
      "percent",
    ];
    for (const { type } of Object.values(SERVER_SETUP_SETTINGS))
      expect(types).toContain(type);
  });

  it("validates idle inputs with the runtime defaults and Compact constraints", () => {
    expect(validateServerIdleReview({})).toEqual({
      httpEnabled: true,
      httpTimeoutSeconds: 900,
      workerEnabled: false,
      workerTimeoutSeconds: 900,
      managerTimeoutSeconds: 900,
      runtimeMode: "classic",
    });
    expect(() => validateServerIdleReview({ httpEnabled: "false" })).toThrow();
    expect(() =>
      validateServerIdleReview({ workerTimeoutSeconds: 29 }),
    ).toThrow();
    expect(() =>
      validateServerIdleReview({ runtimeMode: "compact" }),
    ).toThrow();
    const compact = { runtimeMode: "compact", workerEnabled: true };
    expect(validateServerIdleReview(compact).runtimeMode).toBe("compact");
    expect(() =>
      validateServerIdleReview(compact, { ALLOW_ROOTFUL_DOCKER: "true" }),
    ).toThrow();
    const environment = Object.fromEntries(
      serverIdleReviewEnvironment(compact),
    );
    expect(httpIdleConfiguration(environment)).toEqual({
      enabled: true,
      timeoutMs: 900_000,
    });
    expect(workerIdleConfiguration(environment)).toEqual({
      enabled: true,
      timeoutMs: 900_000,
    });
    expect(managerIdleConfiguration(environment)).toEqual({
      enabled: true,
      timeoutMs: 900_000,
    });
  });

  it("retains Standalone auth during Ingress edits and exposes shadowed DB overrides", () => {
    const before = initialServerSetupDefaults();
    const next = patchServerSetupReview(
      before,
      {
        "runtime.maxQueueLength": 50,
        "idle.httpTimeoutSeconds": 600,
        publicOrigin: "https://renderer2.example.test",
      },
      "ingress",
    );
    const overrides = { MAX_QUEUE_LENGTH: 25 };
    expect(next.deployment.authentication.authentication).toEqual(
      before.deployment.authentication.authentication,
    );
    expect(next.deployment.authentication.deployment.publicOrigin).toBe(
      "https://renderer2.example.test",
    );
    expect(
      setupSettingsView(next, overrides, ["MAX_QUEUE_LENGTH"]),
    ).toContainEqual(
      expect.objectContaining({
        name: "runtime.maxQueueLength",
        default: 100,
        host: 50,
        hostConfigured: true,
        override: 25,
        effective: 25,
      }),
    );
    expect(setupSettingsDiff(before, next, overrides)).toContainEqual({
      name: "runtime.maxQueueLength",
      before: 100,
      after: 50,
      effective: 25,
      shadowed: true,
    });
    expect(() =>
      patchServerSetupReview(
        before,
        { deploymentMode: "cloudflare" },
        "existing",
      ),
    ).toThrow(/migration/);
  });

  it("compiles Cloudflare Access and automatic Akebi LAN inputs using the existing reviews", () => {
    const before = initialServerSetupDefaults();
    expect(() => patchServerSetupReview(before, {}, "initial")).toThrow(
      /explicit public HTTPS origin/,
    );
    expect(
      patchServerSetupReview(
        before,
        {
          publicOrigin:
            before.deployment.authentication.deployment.publicOrigin,
        },
        "initial",
      ),
    ).toEqual(expect.objectContaining({ deployment: before.deployment }));
    const cloudflare = patchServerSetupReview(
      before,
      {
        deploymentMode: "cloudflare",
        publicOrigin: "https://renderer.example.org",
        "authentication.backend": "cloudflare-access",
        "authentication.issuer": "https://team.cloudflareaccess.com",
        "authentication.adminAudience": "a".repeat(64),
        "authentication.remoteMcpAudience": "b".repeat(64),
      },
      "initial",
    );
    expect(cloudflare.deployment.ingress).toEqual({
      format: 1,
      mode: "cloudflare",
      accessScope: "internet",
      tlsProvider: "cloudflare",
      publicOrigin: "https://renderer.example.org",
    });
    const automatic = patchServerSetupReview(
      before,
      {
        "ingress.accessScope": "lan",
        "ingress.tlsProvider": "automatic",
        "ingress.listenAddress": "192.168.5.4",
        "ingress.allowedNetworks": ["192.168.5.0/24"],
        "ingress.lanHttps.provider.provider": "akebi-keyless",
      },
      "initial",
    );
    expect(automatic.deployment.ingress).toMatchObject({
      publicOrigin: "https://192-168-5-4.lan.n624.net",
      lanHttps: { provider: { provider: "akebi-keyless" } },
    });
  });

  it.each([
    ["ingress.lanHttps.provider.serverOrigin", "https://ca.example.org"],
    ["ingress.lanHttps.issuerId", "replacement-ca"],
  ])(
    "requires fresh ACME terms acceptance after changing %s",
    (field, value) => {
      const provider = "ingress.lanHttps.provider.provider";
      const terms = "ingress.lanHttps.termsAccepted";
      const original = patchServerSetupReview(
        initialServerSetupDefaults(),
        {
          "ingress.accessScope": "lan",
          "ingress.tlsProvider": "automatic",
          "ingress.listenAddress": "192.168.5.4",
          "ingress.allowedNetworks": ["192.168.5.0/24"],
          [provider]: "akebi-local-acme",
          [terms]: true,
        },
        "initial",
      );
      expect(
        patchServerSetupReview(original, {}, "ingress").deployment.ingress,
      ).toMatchObject({ lanHttps: { termsAccepted: true } });
      expect(() =>
        patchServerSetupReview(original, { [field]: value }, "ingress"),
      ).toThrow(/explicit CA terms/);
      const keyless = patchServerSetupReview(
        original,
        {
          [field]: value,
          [provider]: "akebi-keyless",
        },
        "ingress",
      );
      expect(keyless.deployment.ingress).toMatchObject({
        lanHttps: { termsAccepted: false },
      });
      expect(() =>
        patchServerSetupReview(
          keyless,
          { [provider]: "akebi-local-acme" },
          "ingress",
        ),
      ).toThrow(/explicit CA terms/);
      expect(
        patchServerSetupReview(
          keyless,
          {
            [provider]: "akebi-local-acme",
            [terms]: true,
          },
          "ingress",
        ).deployment.ingress,
      ).toMatchObject({ lanHttps: { termsAccepted: true } });
    },
  );

  it("excludes only the original orphan seed from Setup overrides", async () => {
    const path = join(await directory(), "renderer.sqlite3");
    const database = new RendererDatabase(path);
    try {
      database.migrate();
      const review = initialServerSetupDefaults();
      const read = async () =>
        (await readSetupRuntimeOverrides(review, path))
          .SOURCE_ORPHAN_RETENTION_MINUTES;
      expect(await read()).toBeUndefined();
      const key = "source_orphan_retention_minutes";
      database.settings.upsert(key, 60, "owner", "saved");
      expect(await read()).toBe(60);
      database.settings.delete(key);
      expect(await read()).toBeUndefined();
    } finally {
      database.close();
    }
  });

  it("reads effective DB overrides from verified source with the same resolver as the app", async () => {
    const path = join(await directory(), "renderer.sqlite3");
    const database = new DatabaseSync(path);
    database.exec(`CREATE TABLE system_settings(key TEXT, value_json TEXT);
      INSERT INTO system_settings VALUES ('max_queue_length', '25'), ('max_user_storage_bytes', '512'), ('draft_preview_keep_generations', '0');`);
    database.close();
    const review = initialServerSetupDefaults();
    const { limits } = review.runtime;
    await expect(readSetupRuntimeOverrides(review, path)).resolves.toEqual({
      DRAFT_PREVIEW_KEEP_GENERATIONS: 0,
      MAX_QUEUE_LENGTH: resolveRuntimeSetting("max_queue_length", limits, {
        value_json: "25",
      }).value,
      MAX_USER_STORAGE_BYTES: resolveRuntimeSetting(
        "max_user_storage_bytes",
        limits,
        {
          value_json: "512",
        },
      ).value,
    });
    const source = await readFile(
      new URL("../deploy/scripts/server-setup-state.mjs", import.meta.url),
      "utf8",
    );
    expect(source).toContain(
      "packages/server-setup-core/src/runtime-settings.mjs",
    );
    expect(source).not.toContain("/dist/");
  });

  it.each([
    [72, 72],
    [48, 48],
    [null, 24],
  ])(
    "resolves stored Draft retention with a host cap of %s hours",
    async (artifactRetentionHours, expected) => {
      const path = join(await directory(), "renderer.sqlite3");
      const database = new DatabaseSync(path);
      database.exec(`CREATE TABLE system_settings(key TEXT, value_json TEXT);
        INSERT INTO system_settings VALUES ('draft_preview_retention_hours', '72');`);
      database.close();

      const review = {
        ...initialServerSetupDefaults(),
        operator: { artifactRetentionHours },
      };
      const overrides = await readSetupRuntimeOverrides(review, path);
      expect(overrides).toEqual({ DRAFT_PREVIEW_RETENTION_HOURS: expected });
      expect(setupSettingsView(review, overrides)).toContainEqual(
        expect.objectContaining({
          name: "operator.draftPreviewRetentionHours",
          effective: expected,
        }),
      );
    },
  );

  it.each([
    ["password", "success", 32],
    ["password", "success", 64],
    ["password", "short pepper", 31],
    ["password", "different password", 32],
    ["oidc", "success", 32],
    ["oidc", "different subject", 32],
    ["oidc", "unrevoked session", 32],
    ["oidc", "stdout only", 32],
    ["oidc", "child fails after commit", 32],
  ])(
    "verifies the actual Owner %s and revocation after provisioning (%s, pepper: %s bytes)",
    async (method, result, pepperLength) => {
      const dir = await directory();
      const databasePath = join(dir, "owner.sqlite3");
      const pepperPath = join(dir, "pepper");
      await writeFile(pepperPath, Buffer.alloc(pepperLength, 7), {
        mode: 0o600,
      });
      const ownerId = "user_" + "1".repeat(32);
      const request =
        method === "password"
          ? ({
              ownerId,
              method,
              loginName: "Alice",
              password: "a fixture passphrase",
            } as const)
          : ({
              ownerId,
              method: "oidc",
              subject: "a fixture subject",
            } as const);
      const issuer = "https://issuer.example.org";
      const timestamp = new Date().toISOString();
      const db = new RendererDatabase(databasePath);
      db.migrate();
      db.users.insertInvitation({
        id: ownerId,
        displayName: "Alice",
        role: "owner",
        createdBy: "fixture",
        email: null,
        timestamp,
      });
      const retired = "1".repeat(64);
      db.browserAuth.insertSession({
        token_hash: retired,
        user_id: ownerId,
        auth_mode: "password",
        identity_id: null,
        user_security_version: 1,
        csrf_hash: "a".repeat(64),
        created_at: timestamp,
        last_seen_at: timestamp,
        idle_expires_at: timestamp,
        absolute_expires_at: timestamp,
        revoked_at: null,
      });
      db.close();
      const runChild = vi.fn(
        async (command: string, args: string[], input: string) => {
          expect(command).toBe("/usr/sbin/runuser");
          expect(args).toEqual([
            "-u",
            "latex-renderer",
            "--",
            "/usr/local/bin/node",
            "/verified/deploy/scripts/server-setup-provision-owner.mjs",
          ]);
          const credential = JSON.parse(input) as Parameters<
            typeof writeSetupOwnerCredential
          >[0];
          expect(credential).toEqual(
            request.method === "password"
              ? { ...request, loginName: "alice" }
              : { ...request, issuer },
          );
          if (result !== "stdout only") {
            if (
              credential.method === "password" &&
              result === "different password"
            )
              credential.password = "different fixture passphrase";
            if (credential.method === "oidc" && result === "different subject")
              credential.subject = "different fixture subject";
            await writeSetupOwnerCredential(
              credential,
              databasePath,
              pepperPath,
            );
            if (result === "child fails after commit")
              throw new Error("Child interrupted after SQLite commit");
            if (result === "unrevoked session") {
              const db = new DatabaseSync(databasePath);
              try {
                db.prepare(
                  "UPDATE web_sessions SET revoked_at=NULL WHERE token_hash=?",
                ).run(retired);
              } finally {
                db.close();
              }
            }
          }
          return result === "stdout only"
            ? `${method} authentication provisioned for ${ownerId}; existing browser sessions were revoked.\n`
            : "";
        },
      );
      const provisioned = provisionSetupOwner("/verified", request, issuer, {
        runChild,
        databasePath,
        pepperPath,
      });
      if (result === "success")
        await expect(provisioned).resolves.toBe("committed");
      else {
        const indeterminate = [
          "short pepper",
          "stdout only",
          "different subject",
        ].includes(result);
        await expect(provisioned).rejects.toMatchObject({
          code: indeterminate
            ? "OWNER_PREPARATION_INDETERMINATE"
            : "OWNER_PREPARATION_COMMITTED",
        });
        if (result === "child fails after commit")
          expect(
            typeof readSetupDatabase(
              databasePath,
              (db) =>
                db
                  .prepare(
                    "SELECT revoked_at FROM web_sessions WHERE token_hash=?",
                  )
                  .get(retired)?.revoked_at,
            ),
          ).toBe("string");
      }
      expect(runChild).toHaveBeenCalledOnce();
    },
  );

  it("reads committed WAL overrides when the shared-memory file is missing", async () => {
    const dir = await directory();
    const path = join(dir, "view.sqlite3");
    const writer = new DatabaseSync(path);
    try {
      writer.exec(
        "CREATE TABLE settings(value); PRAGMA journal_mode=WAL; INSERT INTO settings VALUES(25)",
      );
      const shm = path + "-shm";
      await rm(shm);
      expect(
        readSetupDatabase(
          path,
          (db) => db.prepare("SELECT value FROM settings").get()?.value,
        ),
      ).toBe(25);
    } finally {
      writer.close();
    }
  });
});

describe("non-interactive approval and secret channels", () => {
  it("reports the unavailable explicit mode in preview JSON (mocked host)", async () => {
    const current = initialServerSetupDefaults();
    const records: unknown[] = [];
    const context = {
      authorized: true,
      invokingUid: 0,
      machineIdentity: () => "1".repeat(32),
      state: () => ({
        configured: true,
        release: "fixture",
        preparation: null,
      }),
      installed: () => ({
        requireSetupIdle: vi.fn(),
        readSetupHost: () => ({ current }),
        setupApprovalKey: () => Buffer.alloc(32, 11),
        inspectSetupOperation: () => ({
          current,
          binding: {},
          unchanged: false,
          units: [],
        }),
      }),
    };
    const code = await runServerConfigCommand(
      ["config", "preview", "--set", "runtime.outputMode=external-storage"],
      context,
      {
        input: Readable.from([]),
        output: (record) => records.push(record),
      },
    );
    expect(code).toBe(0);
    expect(records[0]).toMatchObject({
      ok: true,
      output: {
        configuredMode: "external-storage",
        effectiveMode: null,
        reasonCode: "preparation-required",
      },
    });
    expect(JSON.stringify(records[0])).toContain(
      "/var/lib/latex-renderer/output-storage",
    );
  });
  it("previews byte reserves through the shared schema with zero as an explicit reset", async () => {
    const current = patchServerSetupReview(
      initialServerSetupDefaults(),
      {
        "backupPreflight.temporaryReserveBytes": 4096,
      },
      "existing",
    );
    const inspect = vi.fn(() => ({
      current,
      binding: {},
      unchanged: false,
      units: [],
    }));
    const context = {
      authorized: true,
      invokingUid: 0,
      machineIdentity: () => "1".repeat(32),
      state: () => ({
        configured: true,
        release: "fixture",
        preparation: null,
      }),
      installed: () => ({
        requireSetupIdle: vi.fn(),
        readSetupHost: () => ({ current, inventory: supplementalInventory() }),
        setupApprovalKey: () => Buffer.alloc(32, 11),
        inspectSetupOperation: inspect,
      }),
    };
    for (const scope of ["initial", "existing", "ingress"]) {
      expect(
        wizardSettings({ scope: `${scope}-prepared-host`, review: current }),
      ).toContainEqual(
        expect.objectContaining({
          name: "backupPreflight.temporaryReserveBytes",
          category: "runtime",
          editable: true,
          default: 0,
          host: 4096,
          minimum: 0,
          unit: "bytes",
        }),
      );
    }
    const output = vi.fn();
    const run = (...args: string[]) =>
      runServerConfigCommand(["config", "preview", ...args], context, {
        input: Readable.from([]),
        output,
      });
    expect(
      await run(
        "--reset",
        "backupPreflight.temporaryReserveBytes",
        "--set",
        "backupPreflight.destinationReserveBytes=65536",
      ),
    ).toBe(0);
    expect(output.mock.lastCall?.[0]).toMatchObject({
      diff: [
        {
          name: "backupPreflight.temporaryReserveBytes",
          before: 4096,
          after: 0,
        },
        {
          name: "backupPreflight.destinationReserveBytes",
          before: 0,
          after: 65536,
        },
      ],
      impact: { services: [] },
    });
    expect(
      await run("--set", "backupPreflight.destinationReserveBytes=-1"),
    ).toBe(2);
    expect(
      await run(
        "--set",
        "backupPreflight.destinationReserveBytes=9007199254740992",
      ),
    ).toBe(2);
    expect(inspect).toHaveBeenCalledOnce();
    expect(
      wizardSettings({ scope: "existing-prepared-host", review: current }),
    ).toContainEqual(
      expect.objectContaining({
        name: "operator.keepPreviewRuntimes",
        label: "keepPreviewRuntimes",
        description: "keepPreviewRuntimesHelp",
        editable: true,
        type: "boolean",
        effective: true,
      }),
    );
    expect(await run("--set", "operator.keepPreviewRuntimes=false")).toBe(0);
    expect(output.mock.lastCall?.[0]).toMatchObject({
      diff: [
        { name: "operator.keepPreviewRuntimes", before: true, after: false },
      ],
    });
    expect(await run("--set", "operator.keepPreviewRuntimes=unknown")).toBe(2);
    for (const [name, hours] of [
      ["operator.sourceRetentionHours", 336],
      ["operator.renderArtifactRetentionHours", 48],
      ["operator.projectArtifactRetentionHours", 960],
    ] as const) {
      expect(
        wizardSettings({ scope: "existing-prepared-host", review: current }),
      ).toContainEqual(
        expect.objectContaining({
          name,
          editable: true,
          unit: "hours",
          minimum: 1,
        }),
      );
      expect(await run("--set", `${name}=${hours}`)).toBe(0);
      expect(output.mock.lastCall?.[0]).toMatchObject({
        diff: [{ name, after: hours }],
      });
      expect(await run("--set", `${name}=0`)).toBe(2);
    }
    expect(await run("--set", "operator.sourceOrphanRetentionMinutes=75")).toBe(
      0,
    );
    expect(await run("--set", "operator.sourceOrphanRetentionMinutes=4")).toBe(
      2,
    );
    expect(await run("--set", "operator.artifactRetentionHours=12")).toBe(0);
    expect(output.mock.lastCall?.[0]).toMatchObject({
      diff: [
        {
          name: "operator.artifactRetentionHours",
          after: 12,
          retentionReduced: true,
        },
        {
          name: "operator.draftPreviewRetentionHours",
          effective: 12,
          retentionReduced: true,
        },
      ],
    });
    const read = (...args: string[]) =>
      runServerConfigCommand(["config", ...args], context, {
        input: Readable.from([]),
        output,
      });
    expect(await read("list")).toBe(0);
    expect(output.mock.lastCall?.[0]).toHaveProperty(
      "inventory",
      expect.arrayContaining([
        expect.objectContaining({
          environment: "UPDATE_LOG_RETENTION_DAYS",
          effective: 7,
        }),
      ]),
    );
    expect(await read("get", "backup.env:DATABASE_PATH")).toBe(0);
    expect(output.mock.lastCall?.[0]).toMatchObject({
      setting: { environment: "DATABASE_PATH", file: "backup.env" },
    });
  });

  it.each([{ args: ["list"] }, { args: ["get", "ADMIN_API_WRITE_ENABLED"] }])(
    "reports an inventory version mismatch with the previous release adapter for $args",
    async ({ args }) => {
      const current = initialServerSetupDefaults();
      const output = vi.fn();
      const readSetupHost = vi.fn(() => ({
        current,
        overrides: {},
        configuredEnvironment: ["ADMIN_API_WRITE_ENABLED"],
      }));
      const context = {
        authorized: true,
        invokingUid: 0,
        machineIdentity: () => "1".repeat(32),
        state: () => ({
          configured: true,
          release: "previous-release",
          preparation: null,
        }),
        installed: () => ({ readSetupHost }),
      };
      expect(
        await runServerConfigCommand(["config", ...args], context, {
          input: Readable.from([]),
          output,
        }),
      ).toBe(4);
      expect(readSetupHost).toHaveBeenCalledWith({ includeInventory: true });
      expect(output).toHaveBeenCalledOnce();
      expect(output.mock.lastCall?.[0]).toHaveProperty(
        "error.code",
        "HOST_INVENTORY_UNAVAILABLE",
      );
      expect(output.mock.lastCall?.[0]).not.toHaveProperty("setting");
      expect(output.mock.lastCall?.[0]).not.toHaveProperty("settings");
    },
  );

  it("previews the same bounded backup schedule exposed to both wizards", async () => {
    const current = initialServerSetupDefaults();
    const inspect = vi.fn(() => ({
      current,
      binding: {},
      unchanged: false,
      units: ["latex-renderer-backup.timer"],
    }));
    const context = {
      authorized: true,
      invokingUid: 0,
      machineIdentity: () => "1".repeat(32),
      state: () => ({
        configured: true,
        release: "fixture",
        preparation: null,
      }),
      installed: () => ({
        requireSetupIdle: vi.fn(),
        readSetupHost: () => ({ current }),
        setupApprovalKey: () => Buffer.alloc(32, 11),
        inspectSetupOperation: inspect,
      }),
    };
    for (const scope of ["initial", "existing"]) {
      expect(
        wizardSettings({
          scope: scope + "-prepared-host",
          review: current,
        }).find(({ name }) => name === "backupSchedule"),
      ).toMatchObject({
        host: "daily",
        values: ["daily", "every-12-hours", "weekly"],
        editable: true,
      });
    }
    const output = vi.fn<(result: Record<string, unknown>) => void>();
    const preview = (preset: string) =>
      runServerConfigCommand(
        ["config", "preview", "--set", `backupSchedule=${preset}`],
        context,
        { input: Readable.from([]), output },
      );
    expect(await preview("weekly")).toBe(0);
    expect(output.mock.lastCall?.[0]).toMatchObject({
      diff: [{ name: "backupSchedule", before: "daily", after: "weekly" }],
      impact: { services: ["latex-renderer-backup.timer"] },
    });
    expect(await preview("*-*-* 04:00:00")).toBe(2);
    expect(await preview("disabled")).toBe(2);
    expect(inspect).toHaveBeenCalledOnce();
  });

  it.each(["apply", "recover"])(
    "recreates the mutation lock directory before initial %s after reboot",
    async (action) => {
      const root = await directory();
      const runtime = join(root, "runtime");
      const lockPath = join(runtime, "mutation.lock");
      const { uid, gid } = await import("node:fs/promises").then((fs) =>
        fs.stat(root),
      );
      const prepare = vi
        .spyOn(setupPrepare, "prepareServerSetupMutationLock")
        .mockImplementation(() =>
          setupPrepare.prepareRuntimeMutationLockForPath(runtime, {
            rootUid: uid,
            gid,
          }),
        );
      vi.spyOn(ServerInstallStore.prototype, "journal").mockResolvedValue({
        format: 1,
        id: "a".repeat(48),
        kind: "initial",
        phase: "pending",
        before: {},
        after: {},
        units: [],
      });
      vi.spyOn(
        authenticationHost,
        "authenticationChangeStatus",
      ).mockResolvedValue(null);
      const claimLock = async () => {
        const lock = await acquireMutationLockForPath(lockPath);
        await lock.release();
      };
      const candidate = initialServerSetupDefaults();
      vi.spyOn(initialHost, "createInitialServerSetupHost").mockResolvedValue({
        current: () => Promise.resolve(candidate),
        preview: vi.fn(),
        apply: vi.fn(),
        applyConfirmed: async () => {
          await claimLock();
          return { installed: true };
        },
        recover: async () => {
          await claimLock();
          return { recovered: true, awaitingCredentials: false };
        },
      });
      await expect(readFile(lockPath)).rejects.toMatchObject({
        code: "ENOENT",
      });
      if (action === "apply")
        await expect(
          applySetupOperation(
            "initial",
            candidate,
            {},
            vi.fn(),
            "fixture-release",
          ),
        ).resolves.toEqual({ installed: true });
      else
        await expect(recoverSetupOperation()).resolves.toMatchObject({
          recovered: true,
        });
      expect(prepare).toHaveBeenCalledOnce();
    },
  );

  it.each([false, true])(
    "preserves backup schedule and idle settings when resuming (wizard=%s)",
    async (wizard) => {
      const { idle, ...review } = patchServerSetupReview(
        initialServerSetupDefaults(),
        {
          deploymentMode: "cloudflare",
          publicOrigin: "https://renderer.example.test",
          rendererImage: `sha256:${"a".repeat(64)}`,
          backupSchedule: "every-12-hours",
        },
        "initial",
      );
      const pending: ServerSetupReview =
        wizard || !idle ? review : { ...review, idle };
      const state = {
        release: "staged-release",
        configured: false,
        hasDb: true,
        installationPending: true,
        preparation: null,
      };
      const inspect = vi.fn((_scope: string, candidate: typeof pending) => {
        expect(candidate.runtime.rendererImage).toBe(
          pending.runtime.rendererImage,
        );
        expect(candidate.idle).toEqual(pending.idle);
        expect(candidate.backupSchedule).toBe("every-12-hours");
        expect(
          initialHost.serverSetupEnvironmentFile(
            "initial",
            "",
            candidate,
            1000,
          ),
        ).toBe(
          initialHost.serverSetupEnvironmentFile("initial", "", pending, 1000),
        );
        return {
          binding: {
            envelope: { candidate, baseSha256: "original" },
            pendingId: "pending",
          },
          unchanged: false,
          units: [],
        };
      });
      const api = {
        requireSetupIdle: vi.fn(),
        setupInstallationResumeCandidate: vi.fn(() => pending),
        inspectSetupOperation: inspect,
        applySetupOperation: vi.fn(
          async (
            scope: string,
            candidate: typeof pending,
            _credentials: unknown,
            confirm: (review: ReturnType<typeof inspect>) => Promise<void>,
          ) => {
            await confirm(inspect(scope, candidate));
            return { installed: true };
          },
        ),
      };
      const context = {
        authorized: true,
        invokingUid: 0,
        state: () => state,
        installed: () => api,
        initialState: () => state,
        machineIdentity: () => "1".repeat(32),
        prepare: vi.fn(),
        finish: vi.fn(),
      };
      async function run(action: string, flags: readonly string[]) {
        const output = vi.fn<(result: Record<string, unknown>) => void>();
        const code = await runServerConfigCommand(
          [
            "config",
            action,
            "--scope",
            "initial",
            "--set",
            "deploymentMode=cloudflare",
            "--set",
            "publicOrigin=https://renderer.example.test",
            "--deployment-user",
            "deploy",
            "--owner-name",
            "Server Owner",
            "--owner-login",
            "owner",
            "--secrets-stdin",
            ...flags,
          ],
          context,
          {
            output,
            input: Readable.from([
              JSON.stringify({
                approvalKey: "c".repeat(64),
                owner: { password: "private passphrase" },
              }),
            ]),
          },
        );
        expect(output).toHaveBeenCalledOnce();
        return { code, result: output.mock.calls[0]?.[0] };
      }
      const managed = ["--set", "rendererImage=managed"];
      const preview = await run("preview", managed);
      expect(preview.code).toBe(0);
      expect(await run("preview", ["--reset", "rendererImage"])).toEqual(
        preview,
      );
      expect(
        await run("preview", [
          "--set",
          `rendererImage=${pending.runtime.rendererImage}`,
        ]),
      ).toEqual(preview);
      const approval = ["--approval", String(preview.result?.approval)];
      const different = ["--set", `rendererImage=sha256:${"b".repeat(64)}`];
      for (const [action, args] of [
        ["preview", different],
        ["apply", [...different, ...approval]],
      ] as const) {
        expect(await run(action, args)).toMatchObject({
          code: 5,
          result: { error: { code: "RECOVERY_REQUIRED" } },
        });
      }
      expect(api.applySetupOperation).not.toHaveBeenCalled();
      expect(await run("apply", [...managed, ...approval])).toMatchObject({
        code: 0,
        result: { status: "applied" },
      });
      expect(api.applySetupOperation).toHaveBeenCalledOnce();
      expect(context.prepare).not.toHaveBeenCalled();
      expect(context.finish).toHaveBeenCalledWith(state.release);
    },
  );

  it("returns the failure class of a first apply through its own process", async () => {
    const binding = { envelope: { baseSha256: "a" }, pendingId: null };
    const request = {
      candidate: {},
      credentials: {},
      machineId: "m",
      reviewed: { binding },
      resumed: true,
    };
    const attempt = async (error: Error, pending = false) => {
      const result = await runPublishedInitial(
        { machineIdentity: () => "m", finish: vi.fn() },
        {
          applySetupOperation: () => Promise.reject(error),
          setupOperationStatus: () => ({ installation: pending }),
        },
        "release",
        request,
      );
      expect(JSON.stringify(result)).not.toContain(error.message);
      try {
        publishedInitialResult(
          JSON.parse(JSON.stringify(result)) as Record<string, unknown>,
        );
      } catch (failure) {
        return failure;
      }
      return undefined;
    };
    expect(await attempt(new Error("health"), true)).toMatchObject({
      setupCode: "RECOVERY_REQUIRED",
    });
    expect(await attempt(new Error("health"))).toMatchObject({
      setupCode: "OPERATION_FAILED",
      message: "The first configuration could not be applied",
    });
    expect(
      await attempt(
        Object.assign(new Error("busy"), { code: "MUTATION_LOCK_BUSY" }),
      ),
    ).toMatchObject({ setupCode: "MUTATION_LOCK_BUSY" });
    expect(
      await attempt(
        Object.assign(new Error("changed"), {
          setupCode: "STALE_APPROVAL",
          publicMessage: "Again",
        }),
      ),
    ).toMatchObject({ setupCode: "STALE_APPROVAL", publicMessage: "Again" });
    expect(publishedInitialResult({ status: "applied" })).toEqual({
      status: "applied",
    });
  });

  it("rejects a staged initial approval if preparation changes the reviewed file snapshot", async () => {
    const state = {
      release: "staged-release",
      configured: false,
      preparation: null,
    };
    let baseSha256 = "original";
    let hostId = "1".repeat(32);
    const api = {
      requireSetupIdle: vi.fn(),
      setupInstallationResumeCandidate: () => null,
      inspectSetupOperation: (_scope: string, candidate: unknown) => ({
        binding: { envelope: { candidate, baseSha256 }, pendingId: null },
        unchanged: false,
        units: [],
      }),
      applySetupOperation: vi.fn(),
    };
    const prepare = vi.fn(
      (_state: unknown, _initialState: unknown, candidate: unknown) => {
        baseSha256 = "edited";
        return { release: state.release, candidate };
      },
    );
    const context = {
      authorized: true,
      invokingUid: process.getuid?.() ?? 0,
      state: () => state,
      installed: () => api,
      initialState: () => state,
      machineIdentity: () => hostId,
      prepare,
    };
    const args = [
      "--scope",
      "initial",
      "--set",
      "deploymentMode=cloudflare",
      "--set",
      "publicOrigin=https://renderer.example.test",
      "--deployment-user",
      "deploy",
      "--owner-name",
      "Server Owner",
      "--owner-login",
      "owner",
      "--secrets-stdin",
    ];
    async function run(action: string, flags: string[] = []) {
      const output = vi.fn<(result: Record<string, unknown>) => void>();
      const code = await runServerConfigCommand(
        ["config", action, ...args, ...flags],
        context,
        {
          output,
          input: Readable.from([
            JSON.stringify({
              approvalKey: "a".repeat(64),
              owner: { password: "private passphrase" },
            }),
          ]),
        },
      );
      expect(output).toHaveBeenCalledOnce();
      return { code, result: output.mock.calls[0]?.[0] };
    }
    const preview = await run("preview");
    expect(preview.code).toBe(0);
    expect(prepare).not.toHaveBeenCalled();
    const approval = ["--approval", String(preview.result?.approval)];
    hostId = "2".repeat(32);
    expect(await run("apply", approval)).toMatchObject({
      code: 2,
      result: { error: { code: "STALE_APPROVAL" } },
    });
    expect(prepare).not.toHaveBeenCalled();
    hostId = "1".repeat(32);
    expect(await run("apply", approval)).toMatchObject({
      code: 2,
      result: { error: { code: "STALE_APPROVAL" } },
    });
    expect(prepare).toHaveBeenCalledOnce();
    expect(api.applySetupOperation).not.toHaveBeenCalled();
  });

  it.each([
    "different fresh host",
    "host change under the preparation lock",
    "host change under the apply lock",
    "before preparation",
    "during preparation",
    "under the apply lock",
    "never",
  ])("checks the fresh host and file baseline for %s", async (when) => {
    const dir = await directory();
    const slots = Object.fromEntries(
      ["environment", "oidcSecret", "updateEnv"].map((name) => [
        name,
        {
          path: join(dir, name),
          gid: process.getgid?.() ?? 0,
          mode: 0o600,
          maximum: 4096,
        },
      ]),
    );
    const store = new ServerInstallStore(dir, slots, process.getuid?.() ?? 0);
    vi.spyOn(store, "parents").mockResolvedValue(undefined);
    const firstHost = "1".repeat(32);
    const secondHost = "2".repeat(32);
    let hostId = firstHost;
    const stageCredential = () =>
      store.write(store.slot("oidcSecret"), "out-of-band credential");
    const inspect = async (
      _scope: string,
      candidate: ReturnType<typeof initialServerSetupDefaults>,
    ) => ({
      binding: {
        envelope: {
          candidate,
          baseSha256: installationSnapshotDigest(
            await store.snapshot(candidate),
          ),
        },
        pendingId: null,
      },
      unchanged: false,
      units: [],
    });
    const mutate = vi.fn();
    const api = {
      inspectSetupOperation: inspect,
      setupInstallationResumeCandidate: () => null,
      applySetupOperation: async (
        scope: string,
        candidate: ReturnType<typeof initialServerSetupDefaults>,
        _credentials: unknown,
        confirm: (review: unknown) => Promise<void>,
      ) => {
        if (when === "under the apply lock") await stageCredential();
        if (when === "host change under the apply lock") hostId = secondHost;
        await confirm(await inspect(scope, candidate));
        mutate();
        return {};
      },
    };
    const state = { configured: false, preparation: null };
    const prepare = vi.fn(
      async (
        _state: unknown,
        _initial: unknown,
        candidate: unknown,
        reviewed: unknown,
      ) => {
        if (when === "host change under the preparation lock")
          hostId = secondHost;
        assertFreshInstallationBinding(
          reviewed as Awaited<ReturnType<typeof freshInstallationBinding>>,
          await freshInstallationBinding(
            store,
            candidate as ReturnType<typeof initialServerSetupDefaults>,
            "deploy",
            hostId,
          ),
        );
        await store.write(
          store.slot("updateEnv"),
          "UPDATE_DEPLOY_USER=deploy\n",
        );
        if (when === "during preparation") await stageCredential();
        return { release: "staged", candidate };
      },
    );
    const context = {
      authorized: true,
      invokingUid: 0,
      state: () => state,
      installed: () => api,
      initialState: () => state,
      prepare,
      finish: vi.fn(),
      machineIdentity: () => hostId,
      freshInstallationBinding: (
        candidate: ReturnType<typeof initialServerSetupDefaults>,
      ) => freshInstallationBinding(store, candidate, "deploy", hostId),
    };
    const run = async (action: string, approval?: string) => {
      const result = vi.fn<(result: Record<string, unknown>) => void>();
      const code = await runServerConfigCommand(
        [
          "config",
          action,
          "--scope",
          "initial",
          "--set",
          "deploymentMode=cloudflare",
          "--set",
          "publicOrigin=https://renderer.example.test",
          "--deployment-user",
          "deploy",
          "--owner-name",
          "Owner",
          "--owner-login",
          "owner",
          "--secrets-stdin",
          ...(approval ? ["--approval", approval] : []),
        ],
        context,
        {
          output: result,
          input: Readable.from([
            JSON.stringify({
              approvalKey: "a".repeat(64),
              owner: { password: "private passphrase" },
            }),
          ]),
        },
      );
      return { code, body: result.mock.calls[0]?.[0] };
    };
    const preview = await run("preview");
    expect(preview.code).toBe(0);
    expect(preview.body).toMatchObject({
      impact: {
        imageUpdatePolicy: {
          normalAutoUpdateMode: "weekly",
          securityAutoUpdateEnabled: true,
        },
      },
    });
    expect(preview.body?.impact).toHaveProperty(
      "services",
      expect.arrayContaining(["latex-renderer-image-refresh.timer"]),
    );
    if (when === "before preparation") await stageCredential();
    const approval = preview.body?.approval;
    if (typeof approval !== "string")
      throw new Error("Missing fixture approval");
    if (when === "different fresh host") {
      hostId = secondHost;
      const otherPreview = await run("preview");
      expect(otherPreview.code).toBe(0);
      expect(otherPreview.body?.approval).not.toBe(approval);
    }
    const applied = await run("apply", approval);
    if (when === "never") {
      expect(applied).toMatchObject({ code: 0, body: { status: "applied" } });
      expect(mutate).toHaveBeenCalledOnce();
    } else {
      expect(applied).toMatchObject({
        code: 2,
        body: { error: { code: "STALE_APPROVAL" } },
      });
      expect(mutate).not.toHaveBeenCalled();
      const acrossHosts =
        when === "different fresh host" ||
        when === "host change under the preparation lock" ||
        when === "host change under the apply lock";
      expect(await store.read(store.slot("oidcSecret"))).toBe(
        acrossHosts ? null : "out-of-band credential",
      );
      if (when === "before preparation" || when === "different fresh host")
        expect(prepare).not.toHaveBeenCalled();
      if (acrossHosts && when !== "host change under the apply lock")
        expect(await store.read(store.slot("updateEnv"))).toBeNull();
    }
  });

  it("shows generated Ingress file drift even when the reviewed settings match", async () => {
    const current = initialServerSetupDefaults();
    const origin = current.deployment.authentication.deployment.publicOrigin;
    const output = vi.fn<(result: Record<string, unknown>) => void>();
    const code = await runServerConfigCommand(
      [
        "config",
        "preview",
        "--scope",
        "ingress",
        "--set",
        `publicOrigin=${origin}`,
      ],
      {
        authorized: true,
        invokingUid: 0,
        machineIdentity: () => "1".repeat(32),
        state: () => ({
          configured: true,
          release: "fixture",
          preparation: null,
        }),
        installed: () => ({
          requireSetupIdle: vi.fn(),
          readSetupHost: () => ({ current }),
          setupApprovalKey: () => Buffer.alloc(32, 11),
          inspectSetupOperation: () => ({
            current,
            binding: "fixture ingress state",
            unchanged: false,
            generatedConfigChanges: ["nginx", "lanConfig"],
            units: ["latex-renderer-ingress.service"],
          }),
        }),
      },
      { input: Readable.from([]), output },
    );
    expect(code).toBe(0);
    const preview = output.mock.calls[0]?.[0];
    expect(preview).toMatchObject({
      diff: [],
      generatedConfigChanges: ["nginx", "lanConfig"],
      impact: { changes: true, trustLoopbackProxy: false },
    });
  });

  it.each(["existing", "ingress", "owner"])(
    "rejects reused and under-lock machine ID changes for the %s scope with a caller key",
    async (scope) => {
      const first = "1".repeat(32);
      const second = "2".repeat(32);
      const current = initialServerSetupDefaults();
      const reviewed = {
        binding: { env: "same bytes" },
        unchanged: false,
        units: [],
      };
      const applied = vi.fn();
      const defaultKey = vi.fn();
      const args =
        scope === "owner"
          ? [
              "auth",
              "prepare-owner",
              "--owner-id",
              "user_" + "3".repeat(32),
              "--method",
              "password",
              "--owner-login",
              "owner",
            ]
          : ["config"];
      const credentials = {
        approvalKey: "a".repeat(64),
        ...(scope === "owner"
          ? { owner: { password: "fixture owner password" } }
          : {}),
      };
      async function run(
        machineId: string,
        approval?: string,
        changeAtLock = false,
      ) {
        let underLock = false;
        const confirmOperation = async (
          confirm?: (input: unknown) => Promise<void>,
        ) => {
          if (confirm) {
            underLock = true;
            await confirm(reviewed);
            applied();
          }
          return reviewed;
        };
        const output = vi.fn<(result: Record<string, unknown>) => void>();
        const code = await runServerConfigCommand(
          [
            ...args,
            ...(scope === "owner"
              ? []
              : [approval ? "apply" : "preview", "--scope", scope]),
            "--secrets-stdin",
            ...(approval ? ["--approval", approval] : []),
          ],
          {
            authorized: true,
            invokingUid: 0,
            machineIdentity: () =>
              underLock && changeAtLock ? second : machineId,
            state: () => ({
              configured: true,
              release: "same release",
              preparation: null,
            }),
            installed: () => ({
              requireSetupIdle: vi.fn(),
              readSetupHost: () => ({ current }),
              setupApprovalKey: defaultKey,
              inspectSetupOperation: () => reviewed,
              applySetupOperation: (
                _scope: unknown,
                _candidate: unknown,
                _credentials: unknown,
                confirm: (input: unknown) => Promise<void>,
              ) => confirmOperation(confirm),
              prepareSetupOwner: (
                _candidate: unknown,
                _credentials: unknown,
                confirm?: (input: unknown) => Promise<void>,
              ) => confirmOperation(confirm),
            }),
          },
          { input: Readable.from([JSON.stringify(credentials)]), output },
        );
        return { code, result: output.mock.calls[0]?.[0] };
      }
      const preview = await run(first);
      expect(preview).toMatchObject({
        code: 0,
        result: { status: "previewed" },
      });
      expect(JSON.stringify(preview)).not.toContain(first);
      const approval = String(preview.result?.approval);
      for (const attempt of [
        await run(second, approval),
        await run(first, approval, true),
      ])
        expect(attempt).toMatchObject({
          code: 2,
          result: { error: { code: "STALE_APPROVAL" } },
        });
      expect(applied).not.toHaveBeenCalled();
      expect(await run(first, approval)).toMatchObject({
        code: 0,
        result: { status: "applied" },
      });
      expect(applied).toHaveBeenCalledOnce();
      expect(defaultKey).not.toHaveBeenCalled();
    },
  );

  it("binds both base state and candidate, including private candidate data", () => {
    const key = randomBytes(32);
    const source = { base: "a", candidate: { limit: 9, password: "private" } };
    const id = setupApprovalId(key, source);
    expect(id).toMatch(/^v1\.[a-f0-9]{64}$/);
    expect(
      setupApprovalId(key, {
        candidate: { password: "private", limit: 9 },
        base: "a",
      }),
    ).toBe(id);
    for (const changed of [
      { ...source, base: "b" },
      { ...source, candidate: { ...source.candidate, limit: 10 } },
      { ...source, candidate: { ...source.candidate, password: "other" } },
    ])
      expect(() =>
        assertSetupApproval(setupApprovalId(key, changed), id),
      ).toThrow(/changed/);
  });

  it("rejects raw secret argv, duplicate options, and conflicting channels", () => {
    expect(() =>
      parseServerConfigArgs(["auth", "prepare-owner", "--password", "secret"]),
    ).toThrow();
    expect(() =>
      parseServerConfigArgs([
        "config",
        "preview",
        "--file",
        "a",
        "--file",
        "b",
      ]),
    ).toThrow();
    expect(() =>
      parseServerConfigArgs([
        "config",
        "preview",
        "--secrets-stdin",
        "--tls-key-file",
        "key",
      ]),
    ).toThrow();
    expect(() =>
      parseServerConfigArgs([
        "config",
        "apply",
        "--set",
        "runtime.maxQueueLength=95",
      ]),
    ).toThrow();
  });

  it("keeps secrets out of argv/results and rejects edited base state or private input before apply", async () => {
    const dir = await directory();
    const path = join(dir, "owner-password");
    const password = "sample-owner-password-must-never-be-exported";
    await writeFile(path, password, { mode: 0o600 });
    let env = "host base a";
    const current = initialServerSetupDefaults();
    const provisioned = vi.fn();
    const api = {
      requireSetupIdle: vi.fn(),
      readSetupHost: () => ({ current }),
      setupApprovalKey: () => Buffer.alloc(32, 11),
      prepareSetupOwner: async (
        _review: unknown,
        request: { password: string },
        confirm?: (inspect: unknown) => Promise<void>,
      ) => {
        const inspected = {
          binding: env,
          unchanged: false,
          secretChanged: false,
          units: [],
        };
        if (confirm) {
          await confirm(inspected);
          provisioned(request.password);
        }
        return inspected;
      },
    };
    const context = {
      authorized: true,
      invokingUid: process.getuid?.() ?? 0,
      machineIdentity: () => "1".repeat(32),
      state: () => ({
        release: "fixture",
        configured: true,
        preparation: null,
      }),
      installed: () => api,
    };
    const args = [
      "auth",
      "prepare-owner",
      "--owner-id",
      "user_" + "1".repeat(32),
      "--method",
      "password",
      "--owner-login",
      "owner",
    ];
    async function run(flags: string[], payload = "") {
      const output: Record<string, unknown>[] = [];
      const code = await runServerConfigCommand([...args, ...flags], context, {
        input: Readable.from([payload]),
        output: (value) => {
          output.push(value);
        },
      });
      expect(output).toHaveLength(1);
      expect(JSON.stringify(output)).not.toContain(password);
      expect([...args, ...flags].join(" ")).not.toContain(password);
      return { code, result: output[0] };
    }
    const preview = await run(["--owner-password-file", path]);
    expect(preview.code).toBe(0);
    const approval = String(preview.result?.approval);
    env = "host base b";
    expect(
      await run(["--owner-password-file", path, "--approval", approval]),
    ).toMatchObject({ code: 2, result: { error: { code: "STALE_APPROVAL" } } });
    env = "host base a";
    expect(
      await run(
        ["--secrets-stdin", "--approval", approval],
        JSON.stringify({ owner: { password: "a different password" } }),
      ),
    ).toMatchObject({ code: 2, result: { error: { code: "STALE_APPROVAL" } } });
    expect(provisioned).not.toHaveBeenCalled();
    expect(
      await run(
        ["--secrets-stdin", "--approval", approval],
        JSON.stringify({ owner: { password } }),
      ),
    ).toMatchObject({ code: 0, result: { status: "applied" } });
    expect(provisioned).toHaveBeenCalledWith(password);
    const link = join(dir, "link");
    await symlink(path, link);
    expect(await run(["--owner-password-file", link])).toMatchObject({
      code: 3,
      result: { error: { code: "PERMISSION_DENIED" } },
    });
    const exposed = join(dir, "exposed");
    await writeFile(exposed, password, { mode: 0o644 });
    expect(await run(["--owner-password-file", exposed])).toMatchObject({
      code: 3,
      result: { error: { code: "PERMISSION_DENIED" } },
    });
  });
});
