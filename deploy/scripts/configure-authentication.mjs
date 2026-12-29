#!/usr/bin/env node
import {
  controlService,
  httpServiceStatus,
  HTTP_SERVICE_PORTS,
  httpUnitProperties,
  verifyIdleActivation,
  httpSocketUnit,
  prepareHttpActivation,
  refreshTimerGuard,
  prepareIdleActivation,
  activateIdleEngine,
  finishIdleActivation,
} from "./http-services.mjs";
import { prepareBackupSchedule } from "./backup-schedule.mjs";
import { isMainModule } from "./is-main-module.mjs";
import { prepareRendererOutputIfChanged } from "./prepare-renderer-output.mjs";
import { execFileSync } from "node:child_process";
import { parseEnv } from "node:util";
import { readSetupDatabase, setupDatabasePath } from "./server-setup-state.mjs";
import { resolve } from "node:path";
import { lstat, realpath } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  parseEnvironmentFile,
  parseBrowserAuthenticationSelection,
  productionAuthenticationPlan,
  serverIngressFromEnvironment,
  importServerSetupReview,
  checkServerSetupOidc,
} from "../../packages/server-setup-core/src/index.mjs";
import { verifyProductionAuthSecrets } from "./validate-production-profile.mjs";
import {
  verifyProductionIngressTls,
  verifyIngressInterface,
} from "./server-ingress.mjs";
import { runtimeEnvironment } from "./runtime-mode.mjs";
import { queueSetupRecoveryActivation } from "./setup-recovery-activation.mjs";
import { acquireMutationLock } from "./mutation-lock.mjs";
import {
  AuthenticationChangeStore,
  authenticationChangeReview,
  applyAuthenticationChange,
  recoverAuthenticationChange,
  serverSetupChangeReview,
  applyServerSetupChange,
  serverSetupUnits,
  serverSetupConsumerUnits,
  serverSetupManagerUnits,
  setupSockets,
} from "./authentication-change.mjs";

const diagnosticPhases = Object.freeze([
  "arguments",
  "boot-journal",
  "mutation-lock",
  "service-group",
  "transaction-state",
  "environment-read",
  "review-path",
  "review-read",
  "review-prepare",
  "apply",
  "recovery",
  "service-active",
  "service-stop",
  "service-start",
  "readiness",
  "recovery-order",
  "deployment-profile",
  "ingress-tls",
  "ingress-interface",
  "auth-secrets",
  "owner-readiness",
  "oidc-discovery",
]);
const installationJournal =
  "/etc/latex-renderer/installation-transaction/journal.json";
// TimeoutStartSec for the Admin API and Remote MCP notify services.
const ownerStartupBudgetMs = 30_000;
let failurePhase = "arguments";

// Only trusted operation stages may enter stderr. Never format an exception,
// caller value, response body, path, EnvironmentFile or credentials here.
export function authenticationFailureDiagnostic(phase) {
  const code =
    typeof phase === "string" && diagnosticPhases.includes(phase)
      ? phase
      : "unknown";
  return `Authentication operation failed; configuration was not certified. Recover any pending transaction and review private host state. [phase=${code}]\n`;
}

export function requireServerSetupRecoveryOrdering(
  before,
  apiRequires,
  consumers = serverSetupUnits,
) {
  const words = (value) =>
    typeof value === "string" && value.length <= 16 * 1024
      ? value.trim().split(/\s+/)
      : [];
  const ordering = words(before),
    requirements = words(apiRequires);
  if (
    !consumers.every((unit) => ordering.includes(unit)) ||
    !requirements.includes("latex-renderer-authentication-recovery.service")
  )
    throw new Error(
      "Compatible recovery ordering is required before applying server settings",
    );
}

// Read-only check: no owner creation/reset, credential repair or email linking.
export function requireAuthenticationOwner(database, plan) {
  const row = database
    .prepare(
      `SELECT count(*) AS count FROM users u
    WHERE u.role='owner' AND u.status='active' AND (
      (? = 1 AND EXISTS(SELECT 1 FROM local_credentials c WHERE c.user_id=u.id)) OR
      (? <> '' AND EXISTS(SELECT 1 FROM user_identities i
        WHERE i.user_id=u.id AND i.provider=? AND i.issuer=?))
    )`,
    )
    .get(
      Number(plan.passwordEnabled),
      plan.externalIssuer,
      plan.authMode === "cloudflare-access" ? "cloudflare-access" : "oidc",
      plan.externalIssuer,
    );
  if (row.count < 1)
    throw Object.assign(
      new Error(
        "An active owner must have an explicitly provisioned enabled login method before cutover",
      ),
      { code: "OWNER_NOT_READY" },
    );
}

const systemctl = (...args) =>
  execFileSync("/usr/bin/systemctl", args, {
    encoding: "utf8",
    // Worker SIGTERM drains its active render; do not time out systemctl while
    // its existing 15-minute stop job is still in progress.
    timeout:
      args[0] === "stop" && args[1] === "latex-renderer-worker.service"
        ? 16 * 60_000
        : 60_000,
    stdio: ["ignore", "pipe", "ignore"],
  });
async function healthJson(response) {
  if (!response.ok || !response.body) throw new Error("Health response failed");
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > 8192) throw new Error("Health response exceeds limit");
      chunks.push(Buffer.from(value));
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function checkAuthenticationHealth(
  contents,
  runtime = false,
  fetchImpl = globalThis.fetch,
  wait = delay,
  authPorts = [3102, 3104],
) {
  const values = parseEnvironmentFile(contents);
  const selection = parseBrowserAuthenticationSelection(values);
  const methods =
    selection.backend === "cloudflare-access"
      ? []
      : [
          ...(selection.passwordEnabled ? [{ id: "password" }] : []),
          ...(selection.oidcEnabled
            ? [{ id: "oidc", displayName: selection.oidcDisplayName ?? "OIDC" }]
            : []),
        ];
  // Bounded startup allowance; local requests only, no fallback/provider call.
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      for (const port of authPorts) {
        const response = await fetchImpl(
          `http://127.0.0.1:${port}/auth/config`,
          {
            redirect: "error",
            signal: globalThis.AbortSignal.timeout(2000),
          },
        );
        const value = await healthJson(response);
        if (
          value.backend !== selection.backend ||
          value.publicOrigin !==
            productionAuthenticationPlan(values).publicOrigin ||
          JSON.stringify(value.methods) !== JSON.stringify(methods)
        )
          throw new Error();
      }
      if (runtime)
        for (const port of [
          3100,
          3103,
          ...(values.get("DEPLOYMENT_MODE") === "standalone" ? [3105] : []),
        ]) {
          const response = await fetchImpl(`http://127.0.0.1:${port}/health`, {
            redirect: "error",
            signal: globalThis.AbortSignal.timeout(2000),
          });
          if ((await healthJson(response)).status !== "ok") throw new Error();
        }
      return;
    } catch {
      /* No response/error body may enter privileged logs. */
    }
    if (attempt < 9) await wait(500);
  }
  throw new Error("Authentication policy readiness failed");
}

function authenticationStore(gid = 0) {
  return new AuthenticationChangeStore(
    "/etc/latex-renderer/renderer.env",
    "/etc/latex-renderer/authentication-transaction",
    0,
    gid,
  );
}

export async function authenticationChangeStatus() {
  const journal = await authenticationStore().journal();
  return journal ? { format: journal.format, phase: journal.phase } : null;
}

// Existing settings with unchanged activation need no unit publication,
// daemon reload, engine reconfiguration or changes to persistent enablement.
export function existingSettingsActivation(
  units,
  contents,
  { source, run },
  prepareOutput = prepareRendererOutputIfChanged,
) {
  const values = runtimeEnvironment(contents);
  const worker = units.includes("latex-renderer-worker.service");
  const quota = "latex-renderer-output-quota.socket";
  const web = "latex-renderer-web.service";
  // Resolve once while the live listener still identifies the installed alias.
  const selectedWeb = units.includes(web)
    ? httpServiceStatus(web, { run }).service
    : web;
  function listening(socket) {
    const state = httpUnitProperties(socket, run);
    if (state.LoadState === "not-found") return false;
    if (!state.LoadState || !state.ActiveState)
      throw new Error("Missing socket state");
    if (
      state.LoadState !== "loaded" ||
      state.ActiveState !== "active" ||
      !["listening", "running"].includes(state.SubState) ||
      (state.Result && state.Result !== "success")
    )
      return false;
    // Accept=yes sockets use per-connection services. For the other sockets,
    // skip compatibility aliases that have no installed backend.
    if (
      socket === quota ||
      socket === "latex-renderer-status.socket" ||
      socket === "latex-renderer-backup-control.socket"
    )
      return true;
    const backend = httpUnitProperties(
      socket.replace(/\.socket$/, ".service"),
      run,
    );
    return (
      backend.LoadState === "loaded" &&
      ["active", "activating", "inactive", "reloading"].includes(
        backend.ActiveState,
      ) &&
      (!backend.Result || backend.Result === "success") &&
      (state.SubState === "listening" ||
        ["active", "activating", "reloading"].includes(backend.ActiveState))
    );
  }
  return {
    openSockets: () => setupSockets.filter(listening),
    prepareServices(_units, environment, beforeStart) {
      if (worker && !beforeStart) prepareOutput(parseEnv(environment));
    },
    run(action, unit) {
      failurePhase = action === "stop" ? "service-stop" : "service-start";
      controlService(action, unit === web ? selectedWeb : unit, {
        source,
        run,
        values,
        selectedOnly: true,
      });
    },
    restoreWorkerSocket(previous) {
      // PartOf=worker.service stops this static socket too. Starting only
      // worker.socket does not pull in the worker service's Wants= dependency.
      if (worker && previous.includes(quota) && !listening(quota))
        run("start", quota);
    },
  };
}

export function createAuthenticationChangeHost(setupOperation = true) {
  failurePhase = "service-group";
  const gid = Number(
    execFileSync("/usr/bin/getent", ["group", "latex-renderer"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).split(":")[2],
  );
  if (!Number.isSafeInteger(gid) || gid < 0)
    throw new Error("Renderer group is unavailable");
  const store = authenticationStore(gid);
  // Boot invokes this module by its selected release path.
  const release = resolve(import.meta.dirname, "../..");
  const source = release.startsWith("/opt/latex-renderer/releases/")
    ? release
    : "/opt/latex-renderer/current";
  const services = { source, run: systemctl };
  const host = {
    existingActivation: (units, contents) =>
      existingSettingsActivation(units, contents, services),
    refreshTimers: refreshTimerGuard(systemctl),
    prepareBackupSchedule: (contents) =>
      prepareBackupSchedule(contents, systemctl),
    prepareServices: (units, contents, beforeStart) => {
      if (!beforeStart && units.includes("latex-renderer-worker.service"))
        prepareRendererOutputIfChanged(parseEnv(contents));
      if (units.some((unit) => serverSetupManagerUnits.includes(unit)))
        prepareIdleActivation(source, {
          run: systemctl,
          values: runtimeEnvironment(contents),
          units,
          beforeStart,
        });
      else if (units.includes("latex-renderer-web.service"))
        prepareHttpActivation(source);
    },
    activateEngine: (units, contents) => {
      if (units.some((unit) => serverSetupManagerUnits.includes(unit)))
        activateIdleEngine(runtimeEnvironment(contents));
    },
    finishServices: (units, contents) => {
      if (units.some((unit) => serverSetupManagerUnits.includes(unit)))
        finishIdleActivation(units, {
          source,
          run: systemctl,
          values: runtimeEnvironment(contents),
        });
    },
    queueRecoveryActivation: () =>
      queueSetupRecoveryActivation("authentication", execFileSync, source),
    operational: (unit) =>
      httpServiceStatus(unit, { run: systemctl }).operational,
    verifyActivation: (units, contents) => {
      if (units.some((unit) => serverSetupManagerUnits.includes(unit)))
        verifyIdleActivation({
          ...services,
          values: runtimeEnvironment(contents),
        });
    },
    ownerUnitStatus: async (unit) => {
      let state = httpUnitProperties(unit, systemctl);
      // An incoming request can be completing ExecStartPre after its socket
      // reopens. Wait for a definite backend state before checking readiness.
      const deadline = globalThis.performance.now() + ownerStartupBudgetMs;
      while (state.ActiveState === "activating") {
        const remaining = deadline - globalThis.performance.now();
        if (remaining <= 0) break;
        await delay(Math.min(250, remaining));
        state = httpUnitProperties(unit, systemctl);
      }
      const { LoadState, ActiveState, UnitFileState, SubState } = state;
      if (LoadState === "not-found" && unit.endsWith(".socket")) return null;
      if (
        !["loaded", "masked"].includes(LoadState) ||
        !["active", "inactive", "failed"].includes(ActiveState) ||
        (unit.endsWith(".socket") &&
          ActiveState === "active" &&
          !["listening", "running"].includes(SubState))
      )
        throw new Error("Owner consumer state is indeterminate");
      return {
        active: ActiveState === "active",
        enabled: UnitFileState,
        failed: ActiveState === "failed",
        stopped:
          LoadState === "loaded" &&
          state.MainPID === "0" &&
          ((ActiveState === "inactive" && SubState === "dead") ||
            (ActiveState === "failed" && SubState === "failed")),
      };
    },
    reloadUnits: () => systemctl("daemon-reload"),
    runOwnerUnit: (action, unit) => systemctl(action, unit),
    ownerHealth: (contents, services) =>
      checkAuthenticationHealth(
        contents,
        false,
        undefined,
        undefined,
        services.map((unit) => HTTP_SERVICE_PORTS[unit]),
      ),
    active: (unit) => {
      failurePhase = "service-active";
      if (httpSocketUnit(unit))
        return httpServiceStatus(unit, { run: systemctl }).active;
      const state = systemctl(
        "show",
        "--property=ActiveState",
        "--value",
        unit,
      ).trim();
      if (!["active", "inactive", "failed"].includes(state))
        throw new Error("Authentication unit state is indeterminate");
      return state === "active";
    },
    run: (action, unit) => {
      failurePhase = action === "stop" ? "service-stop" : "service-start";
      if (action === "start" && httpSocketUnit(unit))
        controlService("enable", unit, services);
      controlService(action, unit, services);
    },
    health: (contents) => {
      failurePhase = "readiness";
      return checkAuthenticationHealth(contents, setupOperation);
    },
    requireOwner(contents) {
      failurePhase = "owner-readiness";
      const plan = productionAuthenticationPlan(parseEnvironmentFile(contents));
      readSetupDatabase(setupDatabasePath, (database) =>
        requireAuthenticationOwner(database, plan),
      );
    },
    preflight: async (contents, units, { relayOnly = false } = {}) => {
      if (
        setupOperation &&
        !host.active("latex-renderer-authentication-recovery.service")
      )
        throw new Error(
          "Install and start the compatible recovery unit before server setup cutover",
        );
      failurePhase = "recovery-order";
      if (setupOperation)
        requireServerSetupRecoveryOrdering(
          systemctl(
            "show",
            "--property=Before",
            "--value",
            "latex-renderer-authentication-recovery.service",
          ),
          systemctl(
            "show",
            "--property=Requires",
            "--value",
            "latex-renderer-api.service",
          ),
          units ?? serverSetupConsumerUnits(contents),
        );
      failurePhase = "deployment-profile";
      const values = parseEnvironmentFile(contents);
      const plan = productionAuthenticationPlan(values);
      if (
        setupOperation &&
        importServerSetupReview(contents).runtime.databasePath !==
          "/var/lib/latex-renderer/renderer.sqlite3"
      )
        throw new Error(
          "Server setup requires the existing managed database path",
        );
      // A relay change neither replaces ingress nor changes sign-in settings.
      // In particular, disabling it must work without a reachable provider.
      if (relayOnly) return host.requireOwner(contents);
      const ingress = serverIngressFromEnvironment(values);
      failurePhase = "ingress-tls";
      verifyProductionIngressTls(ingress, gid);
      failurePhase = "ingress-interface";
      verifyIngressInterface(ingress);
      failurePhase = "auth-secrets";
      try {
        verifyProductionAuthSecrets(plan, gid);
      } catch {
        throw Object.assign(
          new Error("Prepare the required authentication secrets first"),
          { code: "AUTH_CREDENTIALS_NOT_READY" },
        );
      }
      host.requireOwner(contents);
      failurePhase = "oidc-discovery";
      if (setupOperation) {
        const review = importServerSetupReview(contents);
        await checkServerSetupOidc(review, { previous: review });
      }
    },
  };
  return { store, host, gid };
}

async function main() {
  if (process.geteuid?.() !== 0)
    throw new Error("configure-authentication.mjs must run as root");
  const [action, input, ...extra] = process.argv.slice(2);
  if (
    extra.length ||
    ![
      "--review",
      "--apply",
      "--setup-review",
      "--setup-apply",
      "--setup-export",
      "--recover",
      "--recover-before-start",
      "--recover-activation",
    ].includes(action) ||
    ["--review", "--apply", "--setup-review", "--setup-apply"].includes(
      action,
    ) !== Boolean(input)
  )
    throw new Error(
      "usage: configure-authentication.mjs --review FORMAT_2_JSON | --apply REVIEW_JSON | --setup-export | --setup-review FORMAT_4_JSON | --setup-apply REVIEW_JSON | --recover | --recover-before-start",
    );
  // A normal service start with no journal is read-only. In particular, a
  // release deployment may already own the shared mutation lock while it
  // starts these services; do not recursively acquire that lock in this case.
  if (action === "--recover-before-start") {
    failurePhase = "boot-journal";
    const probe = new AuthenticationChangeStore(
      "/etc/latex-renderer/renderer.env",
      "/etc/latex-renderer/authentication-transaction",
    );
    if (!(await probe.journal())) return;
  }
  failurePhase = "mutation-lock";
  const lock = await acquireMutationLock();
  try {
    failurePhase = "service-group";
    const { store, host } = createAuthenticationChangeHost(
      action.startsWith("--setup-") ||
        (await authenticationChangeStatus())?.format === 2,
    );
    const setupOperation =
      action.startsWith("--setup-") || (await store.journal())?.format === 2;
    if (action === "--setup-export") {
      if (await store.journal())
        throw new Error("Recover the previous transaction first");
      failurePhase = "environment-read";
      process.stdout.write(
        `${JSON.stringify(importServerSetupReview(await store.environment()), null, 2)}\n`,
      );
      return;
    }
    if (action.startsWith("--recover")) {
      failurePhase = "recovery";
      await recoverAuthenticationChange(
        store,
        host,
        action === "--recover-before-start",
        action === "--recover-activation",
      );
      if (action === "--recover-before-start" && (await store.journal()))
        process.stdout.write(
          "Authentication activation queued for verification\n",
        );
      else process.stdout.write("Authentication recovery complete\n");
      return;
    }
    failurePhase = "review-path";
    if (!input.startsWith("/") || resolve(input) !== input)
      throw new Error(
        "Review must be an absolute canonical root-owned private file",
      );
    for (let parent = dirname(input); ; parent = dirname(parent)) {
      const info = await lstat(parent);
      if (
        !info.isDirectory() ||
        info.uid !== 0 ||
        info.mode & 0o022 ||
        (await realpath(parent)) !== parent
      )
        throw new Error(
          "Authentication review directory must be root controlled",
        );
      if (parent === "/") break;
    }
    failurePhase = "review-read";
    const model = JSON.parse(await store.read(input, 0o600, 0, 128 * 1024));
    if (action === "--review" || action === "--setup-review") {
      failurePhase = "review-prepare";
      if (await store.journal())
        throw new Error(
          "Recover the previous authentication transaction first",
        );
      const review = (
        setupOperation ? serverSetupChangeReview : authenticationChangeReview
      )(await store.environment(), model);
      // Only non-secret profile metadata and hashes; never the complete env.
      process.stdout.write(`${JSON.stringify(review.envelope, null, 2)}\n`);
    } else {
      const pending = await lstat(installationJournal).catch((error) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      if (pending)
        throw new Error("Recover the installation transaction first");
      failurePhase = "apply";
      await (
        setupOperation ? applyServerSetupChange : applyAuthenticationChange
      )(store, host, model);
      process.stdout.write(
        setupOperation
          ? "Server settings change completed; verify owner login and a representative render\n"
          : "Authentication change completed; verify owner login before removing old credentials\n",
      );
    }
  } finally {
    await lock.release();
  }
}
if (isMainModule(import.meta.url)) {
  main().catch((error) => {
    // Provider/DB/filesystem errors can contain secrets or raw EnvironmentFile
    // fragments. Use a fixed diagnostic; inspect only private host state.
    const guidance = {
      ACTIVE_OIDC_PROVIDER:
        "Disable the active OIDC provider before switching issuer or client.\n",
      OIDC_SECRET_REQUIRED:
        "Stage a client secret for the selected OIDC issuer and client ID before applying.\n",
      OIDC_SECRET_PATH_MIGRATION_REQUIRED:
        "Migrate OIDC_CLIENT_SECRET_FILE to the managed secret slot before applying.\n",
    };
    process.stderr.write(
      (Object.hasOwn(guidance, error.code) ? guidance[error.code] : "") +
        authenticationFailureDiagnostic(failurePhase),
    );
    process.exitCode = 1;
  });
}
