import { fixtureCommandTimeout } from "./helpers/fixture-timeout.js";
import { spawnSync } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { runServerConfigCommand } from "../deploy/scripts/server-config-cli.mjs";
import { parseEnv } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RendererDatabase } from "@latex-renderer/database";
import { loadResourceLimits } from "@latex-renderer/shared";
import { loadWorkerConfig } from "../apps/renderer-worker/src/config.js";
import { RemoteRenderService } from "../packages/remote-mcp-core/src/index.js";
import {
  importServerSetupReview,
  patchServerSetupReview,
  importServerRuntimeReview,
  validateServerSetupReview,
  serverSetupReviewEnvironment,
  reviewServerSetupReadiness,
  checkServerSetupOidc,
  SERVER_RUNTIME_LIMITS,
} from "../packages/server-setup-core/src/index.mjs";
import {
  AuthenticationChangeStore,
  applyServerSetupChange,
  applyAuthenticationChange,
  recoverAuthenticationChange,
  serverSetupChangeReview,
  serverSetupChangeUnits,
  serverSetupUnits,
  serverSetupConsumerUnits,
  type AuthenticationChangeHost,
} from "../deploy/scripts/authentication-change.mjs";
import {
  existingSettingsActivation,
  checkAuthenticationHealth,
  requireServerSetupRecoveryOrdering,
} from "../deploy/scripts/configure-authentication.mjs";
import {
  httpServiceStatus,
  refreshTimerGuard,
} from "../deploy/scripts/http-services.mjs";
import { prepareBackupSchedule } from "../deploy/scripts/backup-schedule.mjs";
import { prepareRendererOutputIfChanged } from "../deploy/scripts/prepare-renderer-output.mjs";
import * as outputSettings from "../deploy/scripts/renderer-output-settings.mjs";
import { ServerInstallStore } from "../deploy/scripts/server-install-store.mjs";

const before = [
  "# operator annotation",
  "DEPLOYMENT_MODE=standalone",
  "AUTH_MODE=password",
  "PUBLIC_ORIGIN=https://renderer.example.test",
  "RENDERER_PUBLIC_URL=https://renderer.example.test",
  "DATABASE_PATH=/var/lib/latex-renderer/renderer.sqlite3",
  "STORAGE_ROOT=/var/lib/latex-renderer/storage",
  `RENDERER_IMAGE=sha256:${"a".repeat(64)}`,
  "RENDERER_SECCOMP_PROFILE=/etc/latex-renderer/seccomp.json",
  "PRIVATE_MARKER=never-export-this-fixture-marker",
  "API_KEY_PEPPER_FILE=/private/fixture-secret-path",
  "JOB_HISTORY_RETENTION_DAYS=73",
  "",
].join("\n");
const directories: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true });
});
function candidate() {
  const model = structuredClone(importServerSetupReview(before));
  return {
    ...model,
    runtime: {
      ...model.runtime,
      limits: {
        ...model.runtime.limits,
        maxUploadBytes: 31 * 1024 ** 2,
        maxOutputBytes: 270 * 1024 ** 2,
        maxQueueLength: 42,
      },
    },
  };
}
function portOf(url: Parameters<typeof fetch>[0]) {
  return new URL(
    typeof url === "string" ? url : url instanceof URL ? url.href : url.url,
  ).port;
}
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "server-runtime-setup-"));
  directories.push(directory);
  await chmod(directory, 0o700);
  const environmentPath = join(directory, "renderer.env"),
    root = join(directory, "state");
  await writeFile(environmentPath, before, { mode: 0o640 });
  await chmod(environmentPath, 0o640);
  const store = new AuthenticationChangeStore(
    environmentPath,
    root,
    process.getuid?.() ?? 0,
    process.getgid?.() ?? 0,
  );
  const active = new Set<string>(serverSetupUnits),
    events: string[] = [];
  const host: AuthenticationChangeHost = {
    active: (unit) => active.has(unit),
    queueRecoveryActivation: vi.fn(),
    run: (action, unit) => {
      events.push(`${action}:${unit}`);
      if (action === "stop") active.delete(unit);
      else active.add(unit);
    },
    requireOwner: vi.fn(),
    preflight: (contents) => {
      importServerSetupReview(contents);
      events.push("preflight");
    },
    health: async (contents) => {
      expect(await store.environment()).toBe(contents);
      events.push("health");
    },
  };
  return {
    directory,
    environmentPath,
    root,
    store,
    active,
    events,
    host,
    ...serverSetupChangeReview(before, candidate()),
  };
}

describe("existing settings with compact socket activation", () => {
  const unit = (role: string, kind = "service") =>
    `latex-renderer-${role}.${kind}`;
  const socket = (role: string) => unit(role, "socket");
  const compact =
    before + "RENDERER_RUNTIME_MODE=compact\nWORKER_IDLE_ENABLED=true\n";
  const affected = [
    "image-manager",
    "remote-mcp",
    "standalone-gateway",
    "internal-api",
    "worker",
  ];
  async function setup(alias = "admin-web") {
    const f = await fixture();
    await writeFile(f.environmentPath, compact);
    const other = alias === "web" ? "admin-web" : "web";
    const roles = [
      ...affected,
      "api",
      alias,
      "admin-api",
      "update-manager",
      "status",
      "backup-control",
      "output-quota",
    ];
    const initial = roles.map(socket);
    const live = new Set([
      ...initial,
      unit("api"),
      unit(alias),
      unit("worker"),
      unit("update-refresh"),
      unit("update-refresh", "timer"),
    ]);
    const enabled = new Set(
      initial.filter((s) => s !== socket("output-quota")),
    );
    const mutations: string[] = [];
    const broken = new Set<string>();
    const run = (...args: string[]) => {
      const name = args.at(-1) ?? "";
      const action = args[0] ?? "";
      if (action === "show") {
        if (name === unit(other) || name === unit("image-refresh", "timer"))
          return "LoadState=not-found\nActiveState=inactive";
        const active = live.has(name);
        const backend = name.replace(/\.socket$/, ".service");
        const sub = !active
          ? "dead"
          : broken.has(name)
            ? "failed"
            : name.endsWith(".socket") && !live.has(backend)
              ? "listening"
              : "running";
        return `LoadState=loaded\nActiveState=${active ? "active" : "inactive"}\nSubState=${sub}\nUnitFileState=${enabled.has(name) ? "enabled" : "disabled"}\nResult=success`;
      }
      mutations.push(`${action}:${name}`);
      if (action === "stop") {
        live.delete(name);
        if (name === unit("worker")) live.delete(socket("output-quota"));
      } else if (action === "start") live.add(name);
      else throw new Error("Unexpected unit reconfiguration");
      return "";
    };
    const output = vi.fn();
    const host: AuthenticationChangeHost = {
      ...f.host,
      refreshTimers: refreshTimerGuard(run, f.directory),
      existingActivation: (units, contents) =>
        existingSettingsActivation(
          units,
          contents,
          { source: process.cwd(), run },
          output,
        ),
      active: (name) => httpServiceStatus(name, { run }).active,
      operational: (name) => httpServiceStatus(name, { run }).operational,
      prepareServices: () => {
        throw new Error("Unexpected global activation");
      },
      activateEngine: () => {
        throw new Error("Unexpected engine configuration");
      },
      finishServices: () => {
        throw new Error("Unexpected global activation");
      },
    };
    const change = (
      contents: string,
      keep: boolean,
      extra: Record<string, boolean | number> = {},
    ) =>
      serverSetupChangeReview(
        contents,
        patchServerSetupReview(
          importServerSetupReview(contents),
          { "operator.keepPreviewRuntimes": keep, ...extra },
          "existing",
        ),
      );
    function check(expected = affected) {
      expect([...live].filter((s) => s.endsWith(".socket")).sort()).toEqual(
        [...initial].sort(),
      );
      const allowed = new Set([
        ...expected.flatMap((role) => [unit(role), socket(role)]),
        unit("image-refresh"),
        socket("output-quota"),
      ]);
      expect(
        mutations.filter((m) => !allowed.has(m.slice(m.indexOf(":") + 1))),
      ).toEqual([]);
      expect(mutations).not.toContain("stop:" + socket("output-quota"));
      expect(live.has(unit("update-refresh"))).toBe(true);
    }
    return {
      ...f,
      host,
      initial,
      live,
      mutations,
      broken,
      output,
      change,
      check,
    };
  }

  it.each(["web", "admin-web"])(
    "keeps %s and every unrelated listener open through both changes",
    async (alias) => {
      const f = await setup(alias);
      for (const keep of [false, true]) {
        const contents = await f.store.environment();
        const review = f.change(contents, keep);
        const targets = serverSetupChangeUnits(contents, review.after);
        expect(targets).toEqual(affected.map((role) => unit(role)));
        await applyServerSetupChange(f.store, f.host, review.envelope);
        expect(await f.store.environment()).toBe(review.after);
        f.check();
        expect(
          f.mutations
            .filter(
              (m) =>
                m.startsWith("stop:") &&
                m.endsWith(".service") &&
                !m.includes("refresh"),
            )
            .map((m) => m.slice(5))
            .sort(),
        ).toEqual([...targets].sort());
        expect(f.live.has(unit(alias))).toBe(true);
        f.mutations.length = 0;
      }
    },
  );
  it("reports the same service targets in CLI preview and apply for combined operator changes", async () => {
    const f = await setup();
    const current = importServerSetupReview(compact);
    const output = vi.fn();
    const status = await runServerConfigCommand(
      [
        "config",
        "preview",
        "--scope",
        "existing",
        "--set",
        "operator.keepPreviewRuntimes=false",
        "--set",
        "operator.adminApiWriteEnabled=false",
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
          inspectSetupOperation: (_scope: string, candidate: unknown) => {
            const review = serverSetupChangeReview(compact, candidate);
            return {
              current,
              binding: {},
              unchanged: review.unchanged,
              units: serverSetupChangeUnits(compact, review.after),
            };
          },
        }),
      },
      { input: Readable.from([]), output },
    );
    expect(status).toBe(0);
    const review = f.change(compact, false, {
      "operator.adminApiWriteEnabled": false,
    });
    await applyServerSetupChange(f.store, f.host, review.envelope);
    const services = serverSetupChangeUnits(compact, review.after);
    expect(output.mock.lastCall?.[0]).toMatchObject({ impact: { services } });
    expect(services).toContain(unit("admin-api"));
    for (const name of services) expect(f.mutations).toContain("stop:" + name);
    f.check([...affected, "admin-api"]);
  });

  it("uses the combined impact list and resolves the installed Web alias", async () => {
    const f = await setup();
    const review = f.change(compact, false, { "runtime.maxQueueLength": 42 });
    const targets = serverSetupChangeUnits(compact, review.after);
    expect(targets).toEqual([unit("image-manager"), ...serverSetupUnits]);
    await applyServerSetupChange(f.store, f.host, review.envelope);
    f.check([...affected, "admin-web", "admin-api", "api"]);
    expect(f.mutations).toContain("stop:" + socket("admin-web"));
    expect(f.mutations).not.toContain("stop:" + socket("web"));
  });
  it("leaves the standalone gateway alone on a Cloudflare host", async () => {
    const f = await setup();
    const contents = compact.replace(
      "DEPLOYMENT_MODE=standalone",
      "DEPLOYMENT_MODE=cloudflare",
    );
    await f.store.replaceEnvironment(contents);
    const review = f.change(contents, false);
    await applyServerSetupChange(f.store, f.host, review.envelope);
    f.check(affected.filter((role) => role !== "standalone-gateway"));
  });

  it("only cycles the Worker when switching off the manager builder", async () => {
    const f = await setup();
    const contents = compact + "RENDERER_MANAGER_BUILDER=true\n";
    await f.store.replaceEnvironment(contents);
    const review = serverSetupChangeReview(
      contents,
      patchServerSetupReview(
        importServerSetupReview(contents),
        { "operator.managerBuilder": false },
        "existing",
      ),
    );
    expect(serverSetupChangeUnits(contents, review.after)).toEqual([
      unit("worker"),
    ]);
    await applyServerSetupChange(f.store, f.host, review.envelope);
    f.check(["worker"]);
    expect(f.mutations).not.toContain("stop:" + unit("image-refresh"));
  });

  it("restores every listener on failure after publication", async () => {
    const f = await setup();
    f.output.mockImplementationOnce(() => {
      throw new Error("Output preparation failed");
    });
    await expect(
      applyServerSetupChange(
        f.store,
        f.host,
        f.change(compact, false).envelope,
      ),
    ).rejects.toThrow("recovery completed");
    expect(await f.store.environment()).toBe(compact);
    expect(await f.store.journal()).toBeNull();
    f.check();
  });
  it.each([
    ["api", "inactive"],
    ["api", "failed"],
    ["admin-web", "inactive"],
    ["admin-api", "inactive"],
    ["update-manager", "inactive"],
    ["status", "inactive"],
    ["backup-control", "inactive"],
  ])(
    "refuses success when the %s listener becomes %s",
    async (role, failure) => {
      const listener = socket(role);
      const f = await setup();
      f.host.health = (contents) => {
        if (contents !== compact) {
          if (failure === "inactive") f.live.delete(listener);
          else f.broken.add(listener);
        }
      };
      await expect(
        applyServerSetupChange(
          f.store,
          f.host,
          f.change(compact, false).envelope,
        ),
      ).rejects.toThrow("recovery incomplete");
      expect(await f.store.environment()).toBe(compact);
      const journal = await f.store.journal();
      if (journal?.format !== 2) throw new Error("Expected setup journal");
      expect(journal.openSockets).toContain(listener);
      f.live.add(listener);
      f.broken.clear();
      await recoverAuthenticationChange(f.store, f.host);
      expect(await f.store.journal()).toBeNull();
      f.check();
    },
  );
  it("recovers a previous journal without enabling an unused quota socket", async () => {
    const f = await setup();
    const { after } = f.change(compact, false);
    await f.store.initialize();
    await f.store.saveJournal({
      format: 2,
      phase: "pending",
      before: compact,
      after,
    });
    await f.store.replaceEnvironment(after);
    f.live.delete(unit("worker"));
    f.live.delete(socket("output-quota"));
    await recoverAuthenticationChange(f.store, f.host);
    expect(f.live.has(socket("output-quota"))).toBe(false);
    expect(f.mutations).not.toContain("start:" + socket("output-quota"));
    expect(await f.store.journal()).toBeNull();
  });

  it("protects listeners through boot preparation, activation failure and retry", async () => {
    const f = await setup();
    const { after } = f.change(compact, false);
    await f.store.initialize();
    await f.store.saveJournal({
      format: 2,
      phase: "pending",
      before: compact,
      after,
      openSockets: f.initial,
    });
    await f.store.replaceEnvironment(after);
    for (const role of affected) {
      f.live.delete(unit(role));
      f.live.delete(socket(role));
    }
    f.live.delete(socket("output-quota"));
    // Boot-ordered sockets may still be waiting for the guard.
    f.live.delete(socket("admin-api"));
    await recoverAuthenticationChange(f.store, f.host, true);
    expect(f.mutations).toEqual(["stop:" + unit("image-refresh")]);
    expect(f.output).not.toHaveBeenCalled();
    expect(await f.store.environment()).toBe(compact);
    expect(await f.store.journal()).toMatchObject({
      phase: "restoring-activation",
    });
    await expect(
      recoverAuthenticationChange(f.store, f.host, false, true),
    ).rejects.toThrow(/socket/);
    expect(await f.store.journal()).not.toBeNull();
    f.live.add(socket("admin-api"));
    await recoverAuthenticationChange(f.store, f.host, false, true);
    expect(await f.store.journal()).toBeNull();
    f.check();
  });
});

describe("server setup runtime review", () => {
  it("restores the previous configuration when the explicit output backend is unavailable", async () => {
    const f = await fixture();
    const current = importServerSetupReview(before);
    const prepared = serverSetupChangeReview(before, {
      ...current,
      runtime: { ...current.runtime, outputMode: "project-quota" },
    });
    const attempts: string[] = [];
    f.host.prepareServices = async (units, contents) => {
      expect(units).toContain("latex-renderer-worker.service");
      expect(f.active.has("latex-renderer-worker.service")).toBe(false);
      expect(await f.store.environment()).toBe(contents);
      const environment = parseEnv(contents);
      const { configuredMode } =
        outputSettings.rendererOutputSettings(environment);
      attempts.push(configuredMode);
      vi.spyOn(outputSettings, "readRendererOutputState").mockReturnValue({
        backend:
          configuredMode === "project-quota" ? "unavailable" : "monitored",
        configuredMode,
        profile: outputSettings.rendererOutputProfile(environment),
      });
      prepareRendererOutputIfChanged(environment);
    };
    await expect(
      applyServerSetupChange(f.store, f.host, prepared.envelope),
    ).rejects.toThrow("recovery completed");
    expect(attempts).toEqual(["project-quota", "auto"]);
    expect(await f.store.environment()).toBe(before);
    expect(await f.store.journal()).toBeNull();
    expect(f.active).toEqual(new Set(serverSetupUnits));
  });

  it("applies a settings change on a host with managed ingress settings (mocked services)", async () => {
    const f = await fixture();
    const { managedIngressFixtureEnvironment } =
      await import("../deploy/ci/retained-ingress-fixture.mjs");
    const managed = managedIngressFixtureEnvironment(before);
    await writeFile(f.environmentPath, managed);
    const current = importServerSetupReview(managed);
    expect(current.deployment.ingress).not.toBeNull();
    const prepared = serverSetupChangeReview(managed, {
      ...current,
      runtime: {
        ...current.runtime,
        limits: {
          ...current.runtime.limits,
          maxQueueLength: current.runtime.limits.maxQueueLength + 1,
        },
      },
    });
    await applyServerSetupChange(f.store, f.host, prepared.envelope);
    expect(
      importServerSetupReview(await f.store.environment()).runtime.limits
        .maxQueueLength,
    ).toBe(current.runtime.limits.maxQueueLength + 1);
  });

  it("publishes an output mode change before rechecking and starting the worker (mocked services)", async () => {
    const f = await fixture();
    const current = importServerSetupReview(before);
    const prepared = serverSetupChangeReview(before, {
      ...current,
      runtime: { ...current.runtime, outputMode: "monitoring" },
    });
    const prepareServices = vi.fn(
      async (units: readonly string[], contents: string) => {
        expect(units).toContain("latex-renderer-worker.service");
        expect(f.active.has("latex-renderer-worker.service")).toBe(false);
        expect(await f.store.environment()).toBe(contents);
        expect(importServerSetupReview(contents).runtime.outputMode).toBe(
          "monitoring",
        );
      },
    );
    await applyServerSetupChange(
      f.store,
      { ...f.host, prepareServices },
      prepared.envelope,
    );
    expect(prepareServices).toHaveBeenCalledOnce();
    expect(f.active.has("latex-renderer-worker.service")).toBe(true);
  });

  it("imports host pinning, default mode and existing cleanup settings", () => {
    const current = importServerSetupReview(
      before +
        "ALLOW_PROJECT_ARTIFACT_PINNING=0\nPROJECT_OUTPUT_MODE=3\nSOURCE_HISTORY_RETENTION_DAYS=47\nAUDIT_LOG_RETENTION_DAYS=500\n",
    );
    expect(current.operator).toMatchObject({
      allowProjectArtifactPinning: 0,
      projectOutputMode: 3,
      sourceHistoryRetentionDays: 47,
      auditLogRetentionDays: 500,
    });
  });

  it("applies and re-imports a Source retention reset and admits a Job with legacy retention", async () => {
    const f = await fixture();
    const installed =
      before + "ARTIFACT_RETENTION_HOURS=72\nSOURCE_RETENTION_HOURS=336\n";
    await writeFile(f.environmentPath, installed);
    const current = importServerSetupReview(installed);
    expect(current.operator?.sourceRetentionHours).toBe(336);
    const reset = patchServerSetupReview(
      current,
      { "operator.sourceRetentionHours": null },
      "existing",
    );
    const prepared = serverSetupChangeReview(installed, reset);
    expect(prepared.after).not.toContain("SOURCE_RETENTION_HOURS=");
    expect(await f.store.environment()).toBe(installed);
    await applyServerSetupChange(f.store, f.host, prepared.envelope);
    const applied = await f.store.environment();
    expect(applied).toBe(prepared.after);
    const reimported = importServerSetupReview(applied);
    expect(reimported.operator).toMatchObject({ artifactRetentionHours: 72 });
    expect(reimported.operator).not.toHaveProperty("sourceRetentionHours");

    const environment = parseEnv(applied);
    for (const key of [
      "ARTIFACT_RETENTION_HOURS",
      "RENDER_ARTIFACT_RETENTION_HOURS",
      "PROJECT_ARTIFACT_RETENTION_HOURS",
      "SOURCE_RETENTION_HOURS",
    ])
      vi.stubEnv(key, environment[key]);
    const database = new RendererDatabase(":memory:");
    try {
      database.migrate();
      const userId = "user_test";
      database.users.insertInvitation({
        id: userId,
        displayName: "Fixture",
        role: "user",
        createdBy: "test",
        timestamp: new Date().toISOString(),
      });
      const renders = new RemoteRenderService(
        database,
        f.directory,
        "fixture",
        "https://renderer.example.test",
      );
      const job = await renders.createRender(
        { userId, scopes: ["mcp:render"] },
        {
          inlineSource:
            "\\documentclass{article}\\begin{document}test\\end{document}",
        },
      );
      const policy = database.raw
        .prepare(
          `SELECT artifact_retention_hours, auxiliary_retention_hours,
           source_retention_hours FROM jobs WHERE id=?`,
        )
        .get(job.id);
      expect(policy).toEqual({
        artifact_retention_hours: 72,
        auxiliary_retention_hours: 72,
        source_retention_hours: 72,
      });
    } finally {
      database.close();
    }
  });

  it("applies backup reserves without restarting consumers and restores them from a pending journal", async () => {
    const f = await fixture();
    const current = importServerSetupReview(before);
    const settings = {
      temporaryReserveBytes: 1000,
      destinationReserveBytes: 2000,
    };
    const prepared = serverSetupChangeReview(before, {
      ...current,
      backupPreflight: settings,
    });
    expect(await f.store.environment()).toBe(before);
    expect(prepared.after).toContain("BACKUP_TEMPORARY_RESERVE_BYTES=1000\n");
    expect(prepared.after).toContain("BACKUP_DESTINATION_RESERVE_BYTES=2000\n");
    expect(prepared.after).toContain("# operator annotation\n");
    expect(importServerSetupReview(prepared.after).backupPreflight).toEqual(
      settings,
    );
    await applyServerSetupChange(f.store, f.host, prepared.envelope);
    expect(await f.store.environment()).toBe(prepared.after);
    expect(f.events).toEqual(["preflight", "health", "health"]);
    expect(serverSetupChangeReview(prepared.after, current).unchanged).toBe(
      true,
    );

    const next = serverSetupChangeReview(prepared.after, {
      ...current,
      backupPreflight: { temporaryReserveBytes: 0 },
    });
    expect(importServerSetupReview(next.after).backupPreflight).toEqual({
      ...settings,
      temporaryReserveBytes: 0,
    });
    await f.store.saveJournal({
      format: 2,
      phase: "pending",
      before: prepared.after,
      after: next.after,
    });
    await f.store.replaceEnvironment(next.after);
    await expect(recoverAuthenticationChange(f.store, f.host)).resolves.toBe(
      true,
    );
    expect(await f.store.environment()).toBe(prepared.after);
    expect(f.events).toEqual(["preflight", "health", "health", "health"]);
  });

  it.each([
    {
      preset: "every-12-hours",
      calendar: "*-*-* 02,14:15:00",
      failReload: false,
    },
    { preset: "weekly", calendar: "Sun *-*-* 02:15:00", failReload: false },
    { preset: "weekly", calendar: "Sun *-*-* 02:15:00", failReload: true },
  ])(
    "applies $preset with the fixed calendar and handles reload failure ($failReload)",
    async ({ preset, calendar, failReload }) => {
      const f = await fixture();
      const run = vi.fn();
      if (failReload)
        run.mockImplementationOnce(() => {
          throw new Error("systemd reload failed");
        });
      vi.spyOn(ServerInstallStore.prototype, "parents").mockResolvedValue(
        undefined,
      );
      vi.spyOn(ServerInstallStore.prototype, "sync").mockResolvedValue(
        undefined,
      );
      const write = vi
        .spyOn(ServerInstallStore.prototype, "write")
        .mockResolvedValue(undefined);
      f.host.prepareBackupSchedule = (contents) =>
        prepareBackupSchedule(contents, run);
      const prepared = serverSetupChangeReview(before, {
        ...importServerSetupReview(before),
        backupSchedule: preset,
      });
      expect(write).not.toHaveBeenCalled();

      const applied = applyServerSetupChange(
        f.store,
        f.host,
        prepared.envelope,
      );
      if (failReload) {
        await expect(applied).rejects.toThrow("recovery completed");
        expect(await f.store.environment()).toBe(before);
        expect(write).toHaveBeenLastCalledWith(expect.anything(), null);
      } else {
        await expect(applied).resolves.toMatchObject({
          backupSchedule: preset,
        });
        expect(
          serverSetupChangeReview(
            prepared.after,
            importServerSetupReview(before),
          ).unchanged,
        ).toBe(true);
        expect(write).toHaveBeenCalledOnce();
      }
      expect(write).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          path: "/etc/systemd/system/latex-renderer-backup.timer.d/50-latex-renderer-schedule.conf",
        }),
        `[Timer]\nOnCalendar=\nOnCalendar=${calendar}\n`,
      );
      expect(run).toHaveBeenCalledTimes(failReload ? 2 : 1);
      expect(run).toHaveBeenLastCalledWith("daemon-reload");
      expect(f.events).toEqual(["preflight", "health", "health"]);
      expect(await f.store.journal()).toBeNull();
    },
  );

  it("restores the backup schedule before timer activation after reboot", async () => {
    const f = await fixture();
    const after = serverSetupChangeReview(before, {
      ...importServerSetupReview(before),
      backupSchedule: "every-12-hours",
    }).after;
    await f.store.initialize();
    await f.store.saveJournal({ format: 2, phase: "pending", before, after });
    await f.store.replaceEnvironment(after);
    vi.spyOn(ServerInstallStore.prototype, "parents").mockResolvedValue(
      undefined,
    );
    const write = vi
      .spyOn(ServerInstallStore.prototype, "write")
      .mockResolvedValue(undefined);
    const run = vi.fn();
    f.host.prepareBackupSchedule = (contents) =>
      prepareBackupSchedule(contents, run);

    await expect(
      recoverAuthenticationChange(f.store, f.host, true),
    ).resolves.toBe(true);
    expect(await f.store.environment()).toBe(before);
    expect(write).toHaveBeenCalledWith(expect.anything(), null);
    expect(run.mock.calls).toEqual([["daemon-reload"]]);
    expect(f.host.queueRecoveryActivation).toHaveBeenCalledOnce();
  });

  it("restores the gateway stopped by the internal API Requires dependency", async () => {
    const f = await fixture();
    const gateway = "latex-renderer-standalone-gateway.service";
    f.active.add(gateway);
    const run = f.host.run;
    f.host.run = async (action, unit) => {
      await run(action, unit);
      if (action === "stop" && unit === "latex-renderer-internal-api.service")
        f.active.delete(gateway);
    };
    await applyServerSetupChange(f.store, f.host, f.envelope);
    expect(f.active.has(gateway)).toBe(true);
    expect(f.events).toContain(`start:${gateway}`);
    expect(f.events.indexOf(`stop:${gateway}`)).toBeLessThan(
      f.events.indexOf("stop:latex-renderer-internal-api.service"),
    );
    expect(await f.store.journal()).toBeNull();
  });
  it.each([false, true])(
    "leaves an unrelated Cloudflare gateway untouched (active=%s)",
    async (active) => {
      const f = await fixture();
      const contents = before.replace(
        "DEPLOYMENT_MODE=standalone",
        "DEPLOYMENT_MODE=cloudflare",
      );
      const gateway = "latex-renderer-standalone-gateway.service";
      if (!active) f.active.delete(gateway);
      await f.store.replaceEnvironment(contents);
      const model = importServerSetupReview(contents);
      const prepared = serverSetupChangeReview(contents, {
        ...model,
        runtime: {
          ...model.runtime,
          limits: { ...model.runtime.limits, maxQueueLength: 42 },
        },
      });
      const units = serverSetupConsumerUnits(contents);
      expect(Object.isFrozen(units)).toBe(true);
      expect(units).not.toContain(gateway);
      expect(() =>
        requireServerSetupRecoveryOrdering(
          units.join(" "),
          "latex-renderer-authentication-recovery.service",
          units,
        ),
      ).not.toThrow();
      expect(() =>
        requireServerSetupRecoveryOrdering(
          units.join(" "),
          "latex-renderer-authentication-recovery.service",
          serverSetupConsumerUnits(before),
        ),
      ).toThrow(/Compatible recovery ordering/);
      await applyServerSetupChange(f.store, f.host, prepared.envelope);
      expect(
        f.events.some((event) => event.includes("standalone-gateway")),
      ).toBe(false);
      expect(f.active.has(gateway)).toBe(active);
    },
  );
  it("rejects an invalid deployment profile rather than omitting the gateway", () => {
    expect(() =>
      serverSetupConsumerUnits(
        before.replace("DEPLOYMENT_MODE=standalone", "DEPLOYMENT_MODE=unknown"),
      ),
    ).toThrow(/DEPLOYMENT_MODE/);
  });
  it("reports unchanged settings without waking or certifying a stopped gateway", async () => {
    const f = await fixture();
    f.active.delete("latex-renderer-standalone-gateway.service");
    const identical = serverSetupChangeReview(
      before,
      importServerSetupReview(before),
    );
    await expect(
      applyServerSetupChange(f.store, f.host, identical.envelope),
    ).resolves.toEqual(importServerSetupReview(before));
    expect(f.events).toEqual([]);
    expect(f.active.has("latex-renderer-standalone-gateway.service")).toBe(
      false,
    );
    expect(await f.store.journal()).toBeNull();
  });
  it.each([false, true])(
    "recovers the original standalone profile after gateway start failure (persistent=%s)",
    async (persistent) => {
      const f = await fixture();
      const gateway = "latex-renderer-standalone-gateway.service";
      const run = f.host.run;
      let fail = true;
      f.host.run = async (action, unit) => {
        if (action === "start" && unit === gateway && fail) {
          if (!persistent) fail = false;
          throw new Error("private start failure");
        }
        await run(action, unit);
      };
      await expect(
        applyServerSetupChange(f.store, f.host, f.envelope),
      ).rejects.toThrow(
        persistent ? /recovery incomplete/ : /recovery completed/,
      );
      expect(await f.store.environment()).toBe(before);
      if (persistent) {
        expect((await f.store.journal())?.phase).toBe("pending");
        expect(f.active.has(gateway)).toBe(false);
        fail = false;
        await recoverAuthenticationChange(f.store, f.host);
      }
      expect(f.active.has(gateway)).toBe(true);
      expect(await f.store.journal()).toBeNull();
    },
  );
  it.each(["standalone", "cloudflare"])(
    "recovers only consumers selected by the durable %s before profile",
    async (mode) => {
      const f = await fixture();
      const contents = before.replace(
        "DEPLOYMENT_MODE=standalone",
        `DEPLOYMENT_MODE=${mode}`,
      );
      const model = importServerSetupReview(contents);
      const prepared = serverSetupChangeReview(contents, {
        ...model,
        runtime: {
          ...model.runtime,
          limits: { ...model.runtime.limits, maxQueueLength: 42 },
        },
      });
      await f.store.initialize();
      await f.store.saveJournal({
        format: 2,
        phase: "pending",
        before: contents,
        after: prepared.after,
      });
      await f.store.replaceEnvironment(prepared.after);
      const reopened = new AuthenticationChangeStore(
        f.environmentPath,
        f.root,
        f.store.uid,
        f.store.gid,
      );
      await recoverAuthenticationChange(reopened, f.host);
      expect(await reopened.environment()).toBe(contents);
      expect(
        f.events.includes("start:latex-renderer-standalone-gateway.service"),
      ).toBe(mode === "standalone");
      expect(await reopened.journal()).toBeNull();
    },
  );
  it("retains the boot journal when only the standalone gateway is still active", async () => {
    const f = await fixture();
    await f.store.initialize();
    await f.store.saveJournal({
      format: 2,
      phase: "pending",
      before,
      after: f.after,
    });
    f.active.clear();
    f.active.add("latex-renderer-standalone-gateway.service");
    await expect(
      recoverAuthenticationChange(f.store, f.host, true),
    ).rejects.toThrow(/stopped consumers/);
    expect(await f.store.journal()).not.toBeNull();
    expect(f.events).toEqual([]);
  });
  it("does not report readiness when only the standalone gateway is unreachable", async () => {
    const fetchImpl = vi.fn<typeof fetch>((url) => {
      const port = portOf(url);
      if (port === "3105") throw new Error("private transport detail");
      return Promise.resolve(
        ["3100", "3103"].includes(port)
          ? Response.json({ status: "ok" })
          : Response.json({
              backend: "native",
              publicOrigin: "https://renderer.example.test",
              methods: [{ id: "password" }],
            }),
      );
    });
    const wait = vi.fn(() => Promise.resolve());
    await expect(
      checkAuthenticationHealth(before, true, fetchImpl, wait),
    ).rejects.toThrow("Authentication policy readiness failed");
    expect(wait).toHaveBeenCalledTimes(9);
  });
  it.each(["unhealthy", "http-error", "oversize", "invalid-json"])(
    "bounds gateway-only %s readiness failure without revealing response data",
    async (kind) => {
      const fetchImpl = vi.fn<typeof fetch>((url, options) => {
        expect(options?.redirect).toBe("error");
        expect(options?.signal).toBeInstanceOf(AbortSignal);
        const port = portOf(url);
        if (port === "3105") {
          if (kind === "oversize")
            return Promise.resolve(new Response("private-marker".repeat(1000)));
          if (kind === "invalid-json")
            return Promise.resolve(new Response("private-marker"));
          return Promise.resolve(
            Response.json(
              { status: "unhealthy", secret: "private-marker" },
              { status: kind === "http-error" ? 503 : 200 },
            ),
          );
        }
        return Promise.resolve(
          ["3100", "3103"].includes(port)
            ? Response.json({ status: "ok" })
            : Response.json({
                backend: "native",
                publicOrigin: "https://renderer.example.test",
                methods: [{ id: "password" }],
              }),
        );
      });
      const wait = vi.fn(() => Promise.resolve());
      await expect(
        checkAuthenticationHealth(before, true, fetchImpl, wait),
      ).rejects.toThrow("Authentication policy readiness failed");
      expect(wait).toHaveBeenCalledTimes(9);
      expect(fetchImpl).toHaveBeenCalledTimes(50);
    },
  );
  it("checks Cloudflare runtime health without probing a standalone gateway", async () => {
    const contents = before.replace(
      "DEPLOYMENT_MODE=standalone",
      "DEPLOYMENT_MODE=cloudflare",
    );
    const fetchImpl = vi.fn<typeof fetch>((url) => {
      const port = portOf(url);
      expect(port).not.toBe("3105");
      return Promise.resolve(
        ["3100", "3103"].includes(port)
          ? Response.json({ status: "ok" })
          : Response.json({
              backend: "native",
              publicOrigin: "https://renderer.example.test",
              methods: [{ id: "password" }],
            }),
      );
    });
    await checkAuthenticationHealth(contents, true, fetchImpl);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });
  it("imports actual runtime defaults, exports all reviewed limits and retains immutable identity", () => {
    const model = importServerSetupReview(before);
    expect(model.format).toBe(4);
    expect(model.runtime.limits).toMatchObject({
      maxUploadBytes: 20971520,
      maxQueueLength: 100,
      minFreeStorageBytes: 5368709120,
      jobTimeoutSeconds: 420,
      minimumAvailableMemoryBytes: 1152 * 1024 ** 2,
      admissionWaitSeconds: 900,
    });
    expect(model.deployment.ingress).toBeNull();
    expect(Object.isFrozen(model.runtime.limits)).toBe(true);
    expect(JSON.stringify(model)).not.toMatch(
      /PRIVATE_MARKER|never-export|fixture-secret-path|JOB_HISTORY/,
    );
    const values = serverSetupReviewEnvironment(model);
    expect(values.get("RENDERER_IMAGE")).toBe(`sha256:${"a".repeat(64)}`);
    expect(
      importServerSetupReview(
        [...values].map(([key, value]) => `${key}=${value}`).join("\n"),
      ),
    ).toEqual(model);
  });
  it("round-trips memory admission, RAM and extra swap independently through the worker loader", () => {
    const contents =
      before +
      "RENDERER_MIN_AVAILABLE_MEMORY_BYTES=524288000\nRENDERER_MEMORY_MAX_BYTES=2147483648\nRENDERER_SWAP_MAX_BYTES=1073741824\n";
    const review = importServerSetupReview(contents);
    expect(review.runtime.limits).toMatchObject({
      minimumAvailableMemoryBytes: 500 * 1024 ** 2,
      maximumMemoryBytes: 2 * 1024 ** 3,
      maximumSwapBytes: 1024 ** 3,
    });
    const values = serverSetupReviewEnvironment(review);
    for (const [key, value] of values) vi.stubEnv(key, value);
    vi.stubEnv("RENDERER_SECCOMP_PROFILE", "/fixture/seccomp.json");
    const worker = loadWorkerConfig();
    expect(worker.maximumMemoryBytes).toBe(
      review.runtime.limits.maximumMemoryBytes,
    );
    expect(worker.maximumSwapBytes).toBe(
      review.runtime.limits.maximumSwapBytes,
    );
    const invalid = {
      ...review,
      runtime: {
        ...review.runtime,
        limits: { ...review.runtime.limits, maximumSwapBytes: -1 },
      },
    };
    expect(() => validateServerSetupReview(invalid)).toThrow();
    expect(() =>
      importServerSetupReview(before + "RENDERER_SWAP_MAX_BYTES=1\n"),
    ).toThrow();
  });
  it.each([before, serverSetupChangeReview(before, candidate()).after])(
    "agrees with the actual shared and worker loaders",
    (contents) => {
      const model = importServerSetupReview(contents);
      const values = Object.fromEntries(serverSetupReviewEnvironment(model));
      for (const [key, value] of Object.entries(values)) vi.stubEnv(key, value);
      vi.stubEnv(
        "RENDERER_SECCOMP_PROFILE",
        "/etc/latex-renderer/seccomp.json",
      );
      const worker = loadWorkerConfig();
      expect(loadResourceLimits(values)).toEqual({
        maxUploadBytes: model.runtime.limits.maxUploadBytes,
        maxExtractedBytes: model.runtime.limits.maxExtractedBytes,
        maxFileCount: model.runtime.limits.maxFileCount,
        maxZipEntries: model.runtime.limits.maxZipEntries,
      });
      for (const name of [
        "maxOutputBytes",
        "maxOutputFileCount",
        "maxOutputDirectoryCount",
        "maxLogBytes",
        "maxSvgObjects",
        "maxSvgBytes",
        "maxSvgTotalBytes",
        "svgConversionTimeoutSeconds",
      ] as const)
        expect(worker[name]).toBe(model.runtime.limits[name]);
      expect(worker.jobTimeoutMs).toBe(
        model.runtime.limits.jobTimeoutSeconds * 1000,
      );
      expect(worker.minimumAvailableMemoryBytes).toBe(
        model.runtime.limits.minimumAvailableMemoryBytes,
      );
      expect(worker.admissionWaitTimeoutMs).toBe(
        model.runtime.limits.admissionWaitSeconds * 1000,
      );
      expect(worker.image).toBe(model.runtime.rendererImage);
      expect(worker.storageRoot).toBe(model.runtime.storageRoot);
    },
  );
  it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, "42", null])(
    "rejects invalid numeric limit %s without reflecting input secrets",
    (invalid) => {
      const model = candidate();
      expect(() =>
        validateServerSetupReview({
          ...model,
          runtime: {
            ...model.runtime,
            limits: { ...model.runtime.limits, maxUploadBytes: invalid },
          },
        }),
      ).toThrow(/positive bounded integer/);
    },
  );
  it.each(["01", "", "1e3", "+12", " 42", "42 ", "9007199254740992"])(
    "rejects ambiguous env limit %s",
    (raw) => {
      expect(() =>
        importServerRuntimeReview(before + `MAX_UPLOAD_BYTES=${raw}\n`),
      ).toThrow();
    },
  );
  it("checks all fields, cross-limit ordering and runtime timeout caps", () => {
    const model = candidate();
    for (const name of Object.keys(SERVER_RUNTIME_LIMITS)) {
      if (
        [
          "minimumAvailableMemoryBytes",
          "admissionWaitSeconds",
          "maximumMemoryBytes",
          "maximumSwapBytes",
        ].includes(name)
      )
        continue;
      const limits = Object.fromEntries(
        Object.entries(model.runtime.limits).filter(([key]) => key !== name),
      );
      expect(() =>
        validateServerSetupReview({
          ...model,
          runtime: { ...model.runtime, limits },
        }),
      ).toThrow();
    }
    for (const override of [
      { maxExtractedBytes: 1 },
      { maxZipEntries: 1 },
      { jobTimeoutSeconds: 86401 },
      { svgConversionTimeoutSeconds: 86401 },
      { admissionWaitSeconds: 86401 },
    ])
      expect(() =>
        validateServerSetupReview({
          ...model,
          runtime: {
            ...model.runtime,
            limits: { ...model.runtime.limits, ...override },
          },
        }),
      ).toThrow();
    expect(() =>
      importServerRuntimeReview(
        before + "MAX_UPLOAD_BYTES=1\nMAX_UPLOAD_BYTES=2\n",
      ),
    ).toThrow(/duplicate/);
  });
  it("imports older format-4 reviews with bounded admission defaults and preserves explicit host overrides", () => {
    const model = candidate();
    const limits = Object.fromEntries(
      Object.entries(model.runtime.limits).filter(
        ([name]) =>
          ![
            "minimumAvailableMemoryBytes",
            "admissionWaitSeconds",
            "maximumMemoryBytes",
            "maximumSwapBytes",
          ].includes(name),
      ),
    );
    const compatible = validateServerSetupReview({
      ...model,
      runtime: { ...model.runtime, limits },
    });
    expect(compatible.runtime.limits.minimumAvailableMemoryBytes).toBe(
      1152 * 1024 ** 2,
    );
    expect(compatible.runtime.limits.admissionWaitSeconds).toBe(900);
    expect(compatible.runtime.limits.maximumMemoryBytes).toBe(1024 ** 3);
    expect(compatible.runtime.limits.maximumSwapBytes).toBe(0);
    const configured = importServerSetupReview(
      before +
        "RENDERER_MIN_AVAILABLE_MEMORY_BYTES=939524096\nRENDERER_ADMISSION_WAIT_SECONDS=600\n",
    );
    const env = serverSetupReviewEnvironment(configured);
    expect(env.get("RENDERER_MIN_AVAILABLE_MEMORY_BYTES")).toBe("939524096");
    expect(env.get("RENDERER_ADMISSION_WAIT_SECONDS")).toBe("600");
    expect(
      importServerSetupReview(
        [...env].map(([key, value]) => `${key}=${value}`).join("\n"),
      ),
    ).toEqual(configured);
    expect(() =>
      importServerSetupReview(
        before + "RENDERER_ADMISSION_WAIT_SECONDS=86401\n",
      ),
    ).toThrow();
    expect(() =>
      importServerSetupReview(
        before + "RENDERER_MIN_AVAILABLE_MEMORY_BYTES=0\n",
      ),
    ).toThrow();
  });
  it.each([
    "/",
    "relative",
    "/a/../b",
    "/a//b",
    "/a/",
    "/a/./b",
    "/path\nINJECT=yes",
    "/path with space",
  ])("rejects noncanonical path %s", (storageRoot) => {
    const model = candidate();
    expect(() =>
      validateServerSetupReview({
        ...model,
        runtime: { ...model.runtime, storageRoot },
      }),
    ).toThrow(/canonical absolute/);
  });
  it.each([
    "latest",
    "ghcr.io/fixture/renderer:stable",
    `sha256:${"A".repeat(64)}`,
    `image@sha256:${"a".repeat(63)}`,
  ])("rejects mutable or malformed renderer %s", (rendererImage) => {
    const model = candidate();
    expect(() =>
      validateServerSetupReview({
        ...model,
        runtime: { ...model.runtime, rendererImage },
      }),
    ).toThrow(/immutable/);
  });
  it("rejects hidden/accessor/unknown credential fields before reading them", () => {
    const model = candidate(),
      getter = vi.fn();
    for (const invalid of [
      { ...model, oidcClientSecret: "fixture-secret" },
      {
        ...model,
        runtime: {
          ...model.runtime,
          limits: { ...model.runtime.limits, extra: 1 },
        },
      },
      Object.create(model) as unknown,
      Object.defineProperty({ ...model }, "runtime", { get: getter }),
      {
        ...model,
        runtime: {
          ...model.runtime,
          limits: Object.defineProperty(
            { ...model.runtime.limits },
            "maxFileCount",
            { get: getter },
          ),
        },
      },
    ])
      expect(() => validateServerSetupReview(invalid)).toThrow();
    expect(getter).not.toHaveBeenCalled();
  });
  it("diagnoses format 4 offline with the same initial-owner policy, but never claims apply readiness", async () => {
    const model = candidate();
    expect(reviewServerSetupReadiness(model)).toMatchObject({
      review: model,
      readyForApply: false,
      initialOwner: { bootstrapMethod: "password" },
      ingressStatus: "unreviewed",
    });
    const fetchImpl = vi.fn<typeof fetch>();
    expect(await checkServerSetupOidc(model, { fetchImpl })).toEqual({
      status: "not-required",
      metadata: null,
    });
    expect(fetchImpl).not.toHaveBeenCalled();
    const run = spawnSync(
      process.execPath,
      ["deploy/scripts/server-setup-review.mjs"],
      {
        cwd: new URL("..", import.meta.url),
        input: JSON.stringify(model),
        encoding: "utf8",
        timeout: fixtureCommandTimeout,
      },
    );
    expect(run.status).toBe(0);
    expect(JSON.parse(run.stdout)).toMatchObject({
      review: model,
      readyForApply: false,
    });
  });

  it("rejects excessive retention in offline readiness input and accepts an exact installed value", () => {
    const model = {
      ...candidate(),
      operator: { jobHistoryRetentionDays: 200_000_000 },
    };
    expect(() => reviewServerSetupReadiness(model)).toThrow(
      /JOB_HISTORY_RETENTION_DAYS/,
    );
    const installed = importServerSetupReview(
      before.replace(
        "JOB_HISTORY_RETENTION_DAYS=73",
        "JOB_HISTORY_RETENTION_DAYS=200000000",
      ),
    );
    expect(
      reviewServerSetupReadiness(model, { previous: installed }).review,
    ).toEqual(model);
    expect(() =>
      reviewServerSetupReadiness(
        { ...model, operator: { jobHistoryRetentionDays: 200_000_001 } },
        { previous: installed },
      ),
    ).toThrow(/JOB_HISTORY_RETENTION_DAYS/);
    const run = spawnSync(
      process.execPath,
      ["deploy/scripts/server-setup-review.mjs"],
      {
        cwd: new URL("..", import.meta.url),
        input: JSON.stringify(model),
        encoding: "utf8",
        timeout: fixtureCommandTimeout,
      },
    );
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("JOB_HISTORY_RETENTION_DAYS");
  });
});

describe("coordinated authentication and runtime settings transaction", () => {
  it.each(["reset", "reordered fields"] as const)(
    "publishes and recovers the committed operator change for %s through the journal validator",
    async (scenario) => {
      const f = await fixture();
      const installed = before + "DRAFT_PREVIEW_RETENTION_HOURS=12\n";
      await writeFile(f.environmentPath, installed);
      const current = importServerSetupReview(installed);
      const operator =
        scenario === "reset"
          ? { draftPreviewRetentionHours: null }
          : { adminApiWriteEnabled: false, artifactRetentionHours: 48 };
      const prepared = serverSetupChangeReview(installed, {
        ...current,
        operator,
      });
      if (scenario === "reset")
        expect(prepared.after).not.toContain("DRAFT_PREVIEW_RETENTION_HOURS=");
      else
        expect(prepared.after).toMatch(
          /ARTIFACT_RETENTION_HOURS=48\nADMIN_API_WRITE_ENABLED=false\n/,
        );

      // Leave the real committed journal on disk, then validate it again as
      // recovery would after a crash between commit and cleanup.
      vi.spyOn(f.store, "clear").mockRejectedValueOnce(
        new Error("fixture interrupted cleanup"),
      );
      await expect(
        applyServerSetupChange(f.store, f.host, prepared.envelope),
      ).rejects.toThrow("fixture interrupted cleanup");
      expect(await f.store.environment()).toBe(prepared.after);
      expect(await f.store.journal()).toMatchObject({
        phase: "committed",
        after: prepared.after,
      });
      await recoverAuthenticationChange(f.store, f.host);
      expect(await f.store.environment()).toBe(prepared.after);
      expect(await f.store.journal()).toBeNull();
    },
  );

  it("bounds new full and patch reviews and preserves an exact installed legacy value", async () => {
    const f = await fixture();
    const current = importServerSetupReview(before);
    const invalid = {
      ...current,
      operator: { jobHistoryRetentionDays: 200_000_000 },
    };
    expect(() => validateServerSetupReview(invalid)).toThrow(
      /JOB_HISTORY_RETENTION_DAYS/,
    );
    expect(() => serverSetupChangeReview(before, invalid)).toThrow(
      /JOB_HISTORY_RETENTION_DAYS/,
    );
    expect(() =>
      patchServerSetupReview(
        current,
        {
          "operator.jobHistoryRetentionDays": 200_000_000,
        },
        "existing",
      ),
    ).toThrow(/JOB_HISTORY_RETENTION_DAYS/);

    const installed = before.replace(
      "JOB_HISTORY_RETENTION_DAYS=73",
      "JOB_HISTORY_RETENTION_DAYS=36501",
    );
    const legacy = importServerSetupReview(installed);
    expect(() => validateServerSetupReview(legacy)).toThrow(
      /JOB_HISTORY_RETENTION_DAYS/,
    );
    expect(() =>
      serverSetupChangeReview(installed, {
        ...legacy,
        operator: { jobHistoryRetentionDays: 36502 },
      }),
    ).toThrow(/JOB_HISTORY_RETENTION_DAYS/);
    const prepared = serverSetupChangeReview(
      installed,
      patchServerSetupReview(
        legacy,
        {
          "operator.jobHistoryRetentionDays": 36501,
          "operator.adminApiWriteEnabled": false,
        },
        "existing",
      ),
    );
    await writeFile(f.environmentPath, installed);
    const applied = await applyServerSetupChange(
      f.store,
      f.host,
      prepared.envelope,
    );
    expect(applied.operator).toMatchObject({
      jobHistoryRetentionDays: 36501,
      adminApiWriteEnabled: false,
    });
    expect(await f.store.journal()).toBeNull();
  });

  it("preserves full private env, sandbox and retention settings and exposes only a hash-bound review", () => {
    const prepared = serverSetupChangeReview(before, candidate());
    expect(prepared.after).toContain("# operator annotation");
    for (const value of [
      "PRIVATE_MARKER=never-export-this-fixture-marker",
      "API_KEY_PEPPER_FILE=/private/fixture-secret-path",
      "JOB_HISTORY_RETENTION_DAYS=73",
      "RENDERER_SECCOMP_PROFILE=/etc/latex-renderer/seccomp.json",
    ])
      expect(prepared.after).toContain(value);
    expect(JSON.stringify(prepared.envelope)).not.toMatch(
      /PRIVATE_MARKER|never-export|fixture-secret-path|JOB_HISTORY/,
    );
    expect(prepared.envelope.format).toBe(2);
  });
  it.each(["databasePath", "storageRoot", "rendererImage"] as const)(
    "refuses %s migrations outside their existing workflows",
    (key) => {
      const model = candidate();
      const value =
        key === "rendererImage"
          ? `sha256:${"b".repeat(64)}`
          : "/different/path";
      expect(() =>
        serverSetupChangeReview(before, {
          ...model,
          runtime: { ...model.runtime, [key]: value },
        }),
      ).toThrow(/cannot move/);
    },
  );
  it("refuses origin/ingress changes and job timeouts beyond the current systemd stop budget", () => {
    const model = candidate();
    expect(() =>
      serverSetupChangeReview(before, {
        ...model,
        deployment: {
          ...model.deployment,
          authentication: {
            ...model.deployment.authentication,
            deployment: {
              ...model.deployment.authentication.deployment,
              publicOrigin: "https://other.example.test",
              rendererPublicUrl: "https://other.example.test",
            },
          },
        },
      }),
    ).toThrow(/deployment or origin/);
    expect(() =>
      serverSetupChangeReview(before, {
        ...model,
        deployment: {
          ...model.deployment,
          ingress: {
            format: 1,
            mode: "standalone",
            publicOrigin: "https://renderer.example.test",
            accessScope: "internet",
            tlsProvider: "custom",
            listenAddress: "0.0.0.0",
          },
        },
      }),
    ).toThrow(/unchanged ingress/);
    expect(() =>
      serverSetupChangeReview(before, {
        ...model,
        runtime: {
          ...model.runtime,
          limits: { ...model.runtime.limits, jobTimeoutSeconds: 841 },
        },
      }),
    ).toThrow(/stop budget/);
  });
  it("journals before stopping, drains worker last, publishes once and checks every consumer before commit", async () => {
    const f = await fixture(),
      run = f.host.run;
    f.host.run = async (action, unit) => {
      expect((await f.store.journal())?.phase).toBe("pending");
      if (action === "stop") expect(await f.store.environment()).toBe(before);
      else {
        expect(
          f.events.filter((event) => event.startsWith("stop:")),
        ).toHaveLength(serverSetupUnits.length);
        expect(await f.store.environment()).toBe(f.after);
      }
      await run(action, unit);
    };
    expect(await applyServerSetupChange(f.store, f.host, f.envelope)).toEqual(
      candidate(),
    );
    expect(f.events.filter((event) => event.startsWith("stop:")).at(-1)).toBe(
      "stop:latex-renderer-worker.service",
    );
    expect(await f.store.journal()).toBeNull();
    expect(f.active.size).toBe(serverSetupUnits.length);
  });
  it.each(["base", "candidate", "env", "inactive", "preflight"])(
    "does not stop consumers for %s review/preflight failure",
    async (kind) => {
      const f = await fixture();
      const envelope = { ...f.envelope };
      if (kind === "base") envelope.baseSha256 = "f".repeat(64);
      if (kind === "candidate") envelope.candidateSha256 = "f".repeat(64);
      if (kind === "env")
        await writeFile(f.environmentPath, before + "OPERATOR_EDIT=yes\n");
      if (kind === "inactive") f.active.delete("latex-renderer-worker.service");
      if (kind === "preflight")
        f.host.preflight = () => {
          throw new Error("fixture missing owner/secret");
        };
      await expect(
        applyServerSetupChange(f.store, f.host, envelope),
      ).rejects.toThrow();
      expect(f.events.some((event) => event.startsWith("stop:"))).toBe(false);
      expect(await f.store.journal()).toBeNull();
    },
  );
  it("does not accept a setup envelope through the old auth-only entry point", async () => {
    const f = await fixture();
    await expect(
      applyAuthenticationChange(f.store, f.host, f.envelope),
    ).rejects.toThrow(/Invalid reviewed/);
    expect(f.events).toEqual([]);
  });
  it("re-reviewed identical settings skip live checks, restarts and journaling", async () => {
    const f = await fixture();
    await applyServerSetupChange(f.store, f.host, f.envelope);
    f.events.length = 0;
    const contents = await f.store.environment();
    const next = serverSetupChangeReview(
      contents,
      importServerSetupReview(contents),
    );
    expect(next.after).toBe(contents);
    await applyServerSetupChange(f.store, f.host, next.envelope);
    expect(f.events).toEqual([]);
    expect(await f.store.journal()).toBeNull();
  });
  it.each(["health", "ENOSPC", "stop", "start"])(
    "restores old settings and all consumers after %s failure",
    async (kind) => {
      const f = await fixture();
      if (kind === "health")
        f.host.health = (text) => {
          if (text !== before) throw new Error("fixture bad health");
        };
      if (kind === "ENOSPC")
        vi.spyOn(f.store, "replaceEnvironment").mockRejectedValueOnce(
          Object.assign(new Error("fixture"), { code: "ENOSPC" }),
        );
      if (kind === "stop" || kind === "start") {
        const run = f.host.run;
        let injected = false;
        f.host.run = async (action, unit) => {
          if (
            action === kind &&
            unit === "latex-renderer-worker.service" &&
            !injected
          ) {
            injected = true;
            throw new Error("fixture failed worker");
          }
          await run(action, unit);
        };
      }
      await expect(
        applyServerSetupChange(f.store, f.host, f.envelope),
      ).rejects.toThrow(/recovery completed/);
      expect(await f.store.environment()).toBe(before);
      expect(await f.store.journal()).toBeNull();
      expect(f.active.size).toBe(serverSetupUnits.length);
    },
  );
  it.each(["before", "after"])(
    "recovers interrupted %s publication at boot without starting units",
    async (phase) => {
      const f = await fixture();
      await f.store.initialize();
      await f.store.saveJournal({
        format: 2,
        phase: "pending",
        before,
        after: f.after,
      });
      if (phase === "after") await f.store.replaceEnvironment(f.after);
      f.active.clear();
      const reopened = new AuthenticationChangeStore(
        f.environmentPath,
        f.root,
        f.store.uid,
        f.store.gid,
      );
      expect(await recoverAuthenticationChange(reopened, f.host, true)).toBe(
        true,
      );
      expect(await reopened.environment()).toBe(before);
      expect(f.events).toEqual([]);
      expect(f.host.queueRecoveryActivation).toHaveBeenCalledOnce();
      expect(await reopened.journal()).toMatchObject({
        phase: "restoring-activation",
      });
      await recoverAuthenticationChange(reopened, f.host, false, true);
      expect(await reopened.journal()).toBeNull();
    },
  );
  it("refuses boot rollback while even the non-auth worker remains active", async () => {
    const f = await fixture();
    await f.store.initialize();
    await f.store.saveJournal({
      format: 2,
      phase: "pending",
      before,
      after: f.after,
    });
    f.active.clear();
    f.active.add("latex-renderer-worker.service");
    await expect(
      recoverAuthenticationChange(f.store, f.host, true),
    ).rejects.toThrow(/stopped consumers/);
    expect(await f.store.journal()).not.toBeNull();
  });
  it("retains durable committed new settings when cleanup is interrupted", async () => {
    const f = await fixture();
    vi.spyOn(f.store, "clear").mockRejectedValueOnce(
      new Error("fixture cleanup interrupted"),
    );
    await expect(
      applyServerSetupChange(f.store, f.host, f.envelope),
    ).rejects.toThrow();
    expect((await f.store.journal())?.phase).toBe("committed");
    f.events.length = 0;
    await recoverAuthenticationChange(f.store, f.host, true);
    expect(await f.store.environment()).toBe(f.after);
    expect(f.events).toEqual([]);
  });
  it("retains recovery state instead of overwriting external edits or a malformed setup journal", async () => {
    const f = await fixture();
    await f.store.initialize();
    await f.store.saveJournal({
      format: 2,
      phase: "pending",
      before,
      after: f.after,
    });
    await writeFile(f.environmentPath, before + "EXTERNAL_EDIT=yes\n");
    await expect(recoverAuthenticationChange(f.store, f.host)).rejects.toThrow(
      /outside the transaction/,
    );
    expect(await f.store.environment()).toContain("EXTERNAL_EDIT");
    await writeFile(
      join(f.root, "journal.json"),
      JSON.stringify({
        format: 2,
        phase: "pending",
        before,
        after: f.after + "EXTERNAL_EDIT=yes\n",
      }),
      { mode: 0o600 },
    );
    await expect(recoverAuthenticationChange(f.store, f.host)).rejects.toThrow(
      /Invalid server setup/,
    );
    expect(f.events).toEqual([]);
  });
  it("recovers an actual SIGKILL after candidate publication using the same boot recovery", async () => {
    const f = await fixture();
    const module = new URL(
      "../deploy/scripts/authentication-change.mjs",
      import.meta.url,
    ).href;
    const child = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
      import { AuthenticationChangeStore, applyServerSetupChange, serverSetupUnits } from ${JSON.stringify(module)};
      const store = new AuthenticationChangeStore(${JSON.stringify(f.environmentPath)}, ${JSON.stringify(f.root)}, process.getuid(), process.getgid());
      const active = new Set(serverSetupUnits);
      await applyServerSetupChange(store, { active: u => active.has(u), preflight: () => {}, requireOwner: () => {}, run: (a,u) => a === 'stop' ? active.delete(u) : active.add(u), health: t => { if(t !== ${JSON.stringify(before)}) process.kill(process.pid, 'SIGKILL'); } }, ${JSON.stringify(f.envelope)});
    `,
      ],
      { encoding: "utf8", timeout: 10000 },
    );
    expect(child.signal).toBe("SIGKILL");
    expect(await f.store.environment()).toBe(f.after);
    f.active.clear();
    await recoverAuthenticationChange(f.store, f.host, true);
    expect(await f.store.environment()).toBe(before);
    expect(await f.store.journal()).toMatchObject({
      phase: "restoring-activation",
    });
    await recoverAuthenticationChange(f.store, f.host, false, true);
    expect(await f.store.journal()).toBeNull();
  });
  it("rejects a FIFO immediately instead of blocking on a substituted configuration file", async () => {
    const f = await fixture(),
      fifo = join(f.directory, "fifo.env");
    const created = spawnSync("mkfifo", ["-m", "640", fifo], {
      encoding: "utf8",
      timeout: fixtureCommandTimeout,
    });
    expect(created.status).toBe(0);
    const module = new URL(
      "../deploy/scripts/authentication-change.mjs",
      import.meta.url,
    ).href;
    const child = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
      import { AuthenticationChangeStore } from ${JSON.stringify(module)};
      const store = new AuthenticationChangeStore(${JSON.stringify(fifo)}, ${JSON.stringify(f.root)}, process.getuid(), process.getgid());
      try { await store.environment(); process.exit(2); } catch { process.exit(0); }
    `,
      ],
      { encoding: "utf8", timeout: fixtureCommandTimeout },
    );
    expect(child.error).toBeUndefined();
    expect(child.status).toBe(0);
  });
  it("rejects unexpected special permission bits rather than checking only rwx bits", async () => {
    const f = await fixture();
    await chmod(f.environmentPath, 0o4640);
    await expect(f.store.environment()).rejects.toThrow(
      /Unsafe authentication/,
    );
    expect(f.events).toEqual([]);
  });
  it("orders boot recovery before all selected consumers without exposing new sudo operations", async () => {
    const recovery = await readFile(
      new URL(
        "../deploy/systemd/latex-renderer-authentication-recovery.service",
        import.meta.url,
      ),
      "utf8",
    );
    for (const unit of serverSetupUnits) expect(recovery).toContain(unit);
    const api = await readFile(
      new URL("../deploy/systemd/latex-renderer-api.service", import.meta.url),
      "utf8",
    );
    expect(api).toContain(
      "Requires=latex-renderer-authentication-recovery.service",
    );
  });
  it("checks the real API/internal health shapes and never contacts the web port as an API", async () => {
    const fetchImpl = vi.fn<typeof fetch>((url) => {
      const endpoint = new URL(
        typeof url === "string" ? url : url instanceof URL ? url.href : url.url,
      );
      if (["3100", "3103", "3105"].includes(endpoint.port))
        return Promise.resolve(Response.json({ status: "ok" }));
      return Promise.resolve(
        Response.json({
          backend: "native",
          publicOrigin: "https://renderer.example.test",
          methods: [{ id: "password" }],
        }),
      );
    });
    await checkAuthenticationHealth(before, true, fetchImpl);
    expect(
      fetchImpl.mock.calls.map(([url]) =>
        typeof url === "string" ? url : url instanceof URL ? url.href : url.url,
      ),
    ).toEqual([
      "http://127.0.0.1:3102/auth/config",
      "http://127.0.0.1:3104/auth/config",
      "http://127.0.0.1:3100/health",
      "http://127.0.0.1:3103/health",
      "http://127.0.0.1:3105/health",
    ]);
    fetchImpl.mockClear();
    await checkAuthenticationHealth(before, false, fetchImpl);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
  it.each(["oversize", "invalid-json", "wrong-origin", "unhealthy-runtime"])(
    "bounds readiness retries and fails closed for %s without exposing response content",
    async (kind) => {
      const fetchImpl = vi.fn<typeof fetch>((url) => {
        const endpoint = new URL(
          typeof url === "string"
            ? url
            : url instanceof URL
              ? url.href
              : url.url,
        );
        if (kind === "oversize")
          return Promise.resolve(new Response("private-marker".repeat(1000)));
        if (kind === "invalid-json")
          return Promise.resolve(new Response("private-marker"));
        if (["3100", "3103", "3105"].includes(endpoint.port))
          return Promise.resolve(
            Response.json({ status: "unhealthy", secret: "private-marker" }),
          );
        return Promise.resolve(
          Response.json({
            backend: "native",
            publicOrigin:
              kind === "wrong-origin"
                ? "https://other.example.test"
                : "https://renderer.example.test",
            methods: [{ id: "password" }],
          }),
        );
      });
      const wait = vi.fn(() => Promise.resolve());
      await expect(
        checkAuthenticationHealth(before, true, fetchImpl, wait),
      ).rejects.toThrow("Authentication policy readiness failed");
      expect(wait).toHaveBeenCalledTimes(9);
      expect(wait).toHaveBeenCalledWith(500);
      expect(fetchImpl.mock.calls.length).toBeLessThanOrEqual(40);
    },
  );
});
