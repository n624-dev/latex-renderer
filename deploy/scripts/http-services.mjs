import { execFile, execFileSync } from "node:child_process";
import {
  existsSync,
  readFileSync,
  lstatSync,
  writeFileSync,
  renameSync,
  unlinkSync,
} from "node:fs";
import { join, isAbsolute } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { httpIdleConfiguration } from "./http-idle-server.mjs";
import { isMainModule } from "./is-main-module.mjs";
import { acquireMutationLock } from "./mutation-lock.mjs";
import { workerIdleConfiguration } from "./environment.mjs";
import { runtimeEnvironment, runtimeMode } from "./runtime-mode.mjs";
import { workerEngineCommand } from "./on-demand-engine.mjs";

export const HTTP_SERVICE_PORTS = Object.freeze({
  "latex-renderer-api.service": 3100,
  "latex-renderer-web.service": 3101,
  "latex-renderer-admin-web.service": 3101,
  "latex-renderer-admin-api.service": 3102,
  "latex-renderer-internal-api.service": 3103,
  "latex-renderer-remote-mcp.service": 3104,
  "latex-renderer-standalone-gateway.service": 3105,
});
export const HTTP_SERVICE_UNITS = Object.freeze(
  Object.keys(HTTP_SERVICE_PORTS),
);
const root = "/opt/latex-renderer/current";
const managerUnits = [
  "latex-renderer-image-manager.service",
  "latex-renderer-update-manager.service",
];
const timedSystemctl = (args, timeout) =>
  execFileSync("/usr/bin/systemctl", args, {
    encoding: "utf8",
    timeout,
    stdio: ["ignore", "pipe", "pipe"],
  });
const systemctl = (...args) =>
  timedSystemctl(args, args[0] === "show" ? 5000 : 15 * 60_000);
export function httpSocketUnit(unit) {
  return Object.hasOwn(HTTP_SERVICE_PORTS, unit) ||
    unit === "latex-renderer-worker.service" ||
    managerUnits.includes(unit)
    ? unit.replace(/\.service$/, ".socket")
    : undefined;
}
function properties(unit, run = systemctl, extra = "") {
  const text = run(
    "show",
    "--no-pager",
    "--property=LoadState,ActiveState,SubState,Result,UnitFileState,MainPID" +
      extra,
    unit,
  );
  return Object.fromEntries(
    text
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const at = line.indexOf("=");
        return [line.slice(0, at), line.slice(at + 1)];
      }),
  );
}
export { properties as httpUnitProperties };

function selectedUnit(unit, run) {
  if (unit !== "latex-renderer-web.service") return unit;
  const preferred = [unit, httpSocketUnit(unit)].map((name) =>
    properties(name, run),
  );
  if (
    preferred.some(
      (value) =>
        value.UnitFileState === "enabled" || value.ActiveState === "active",
    )
  )
    return unit;
  const legacy = [
    "latex-renderer-admin-web.service",
    "latex-renderer-admin-web.socket",
  ].map((name) => properties(name, run));
  return legacy.some(
    (value) =>
      value.UnitFileState === "enabled" || value.ActiveState === "active",
  )
    ? "latex-renderer-admin-web.service"
    : unit;
}
export function httpServiceStatus(
  unit,
  { run = systemctl, aliases = true } = {},
) {
  if (aliases) unit = selectedUnit(unit, run);
  const socket = httpSocketUnit(unit);
  if (!socket) throw new Error("Unknown HTTP service");
  const service = properties(unit, run),
    listener = properties(socket, run);
  const bad =
    service.LoadState !== "loaded" ||
    service.ActiveState === "failed" ||
    listener.ActiveState === "failed" ||
    (listener.UnitFileState === "enabled" &&
      listener.ActiveState !== "active") ||
    (service.Result !== undefined &&
      service.Result !== "success" &&
      service.Result !== "");
  let state = "unavailable";
  if (!bad && service.ActiveState === "active") state = "running";
  else if (!bad && service.ActiveState === "activating") state = "starting";
  else if (
    !bad &&
    service.ActiveState === "inactive" &&
    listener.ActiveState === "active" &&
    listener.SubState === "listening"
  )
    state = "idle";
  return {
    service: unit,
    state,
    operational: state === "running" || state === "idle",
    managed: service.LoadState === "loaded",
    active: [service, listener].some((value) =>
      ["active", "activating", "deactivating"].includes(value.ActiveState),
    ),
  };
}
const snapshotUnits = [
  "api",
  "internal-api",
  "admin-api",
  "remote-mcp",
  "web",
].map((name) => `latex-renderer-${name}.service`);
// One read-only systemctl invocation per snapshot, rather than spawning
// children for each backend and alias on every status-page request.
const snapshotQuery = [
  "show",
  "--no-pager",
  "--property=Id,LoadState,ActiveState,SubState,Result,UnitFileState",
  ...HTTP_SERVICE_UNITS,
  ...HTTP_SERVICE_UNITS.map(httpSocketUnit),
];
const supervised = () =>
  process.platform === "linux" && existsSync("/run/systemd/system");
function snapshotFrom(read) {
  try {
    const records = new Map(
      read()
        .trim()
        .split(/\n\s*\n/)
        .map((block) => {
          const id = /^Id=(.+)$/m.exec(block)?.[1];
          return [id, block];
        }),
    );
    const run = (...args) => {
      const value = records.get(args.at(-1));
      if (!value) throw new Error("Incomplete HTTP service status");
      return value;
    };
    const services = snapshotUnits.map((unit) =>
      httpServiceStatus(unit, { run }),
    );
    return { managed: services.some((value) => value.managed), services };
  } catch {
    return {
      managed: true,
      services: snapshotUnits.map((service) => ({
        service,
        state: "unavailable",
        operational: false,
        managed: true,
        active: false,
      })),
    };
  }
}
export function httpServicesSnapshot() {
  if (!supervised()) return { managed: false, services: [] };
  return snapshotFrom(() => systemctl(...snapshotQuery));
}
// The same snapshot for long-running servers: the event loop keeps serving
// other requests while systemctl runs.
export async function readHttpServicesSnapshot() {
  if (!supervised()) return { managed: false, services: [] };
  const read = await new Promise((resolve) => {
    execFile(
      "/usr/bin/systemctl",
      snapshotQuery,
      { encoding: "utf8", timeout: 5000 },
      (error, stdout) =>
        resolve(() => {
          if (error) throw error;
          return stdout;
        }),
    );
  });
  return snapshotFrom(read);
}
function environment(path) {
  try {
    return runtimeEnvironment(readFileSync(path, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw error;
  }
}
export function supportsHttpActivation(source = root) {
  return existsSync(join(source, "deploy/scripts/http-idle-server.mjs"));
}
export function supportsWorkerActivation(source = root) {
  return existsSync(join(source, "deploy/scripts/worker-demand.mjs"));
}
export function workerActivationEnabled({ source = root, values } = {}) {
  return (
    supportsWorkerActivation(source) &&
    workerIdleConfiguration(
      values ?? environment("/etc/latex-renderer/renderer.env"),
    ).enabled
  );
}
export function httpActivationEnabled({ source = root, values } = {}) {
  return (
    supportsHttpActivation(source) &&
    httpIdleConfiguration(
      values ?? environment("/etc/latex-renderer/renderer.env"),
    ).enabled
  );
}
function activationEnabledFor(unit, options = {}) {
  if (unit === "latex-renderer-worker.service")
    return workerActivationEnabled(options);
  const source = options.source ?? root;
  if (managerUnits.includes(unit))
    return (
      existsSync(join(source, "deploy/systemd", httpSocketUnit(unit))) &&
      runtimeMode(
        options.values ?? environment("/etc/latex-renderer/renderer.env"),
      ) === "compact"
    );
  if (
    unit === "latex-renderer-standalone-gateway.service" &&
    !existsSync(
      join(source, "deploy/systemd/latex-renderer-standalone-gateway.socket"),
    )
  )
    return false;
  return httpActivationEnabled(options);
}

// Logical service operations include the listener. In particular a stopped
// writer cannot be restarted by a new request during configuration/DB cutover.
export function controlService(
  action,
  unit,
  {
    run = systemctl,
    source,
    values,
    enabled = activationEnabledFor(unit, { source, values }),
    selectedOnly = false,
  } = {},
) {
  if (
    !selectedOnly &&
    action === "stop" &&
    unit === "latex-renderer-web.service"
  ) {
    for (const name of [unit, "latex-renderer-admin-web.service"]) {
      const listener = httpSocketUnit(name);
      if (properties(listener, run).LoadState === "loaded")
        run("stop", listener);
    }
    for (const name of [unit, "latex-renderer-admin-web.service"])
      if (properties(name, run).LoadState === "loaded") run("stop", name);
    return "";
  }
  if (!selectedOnly && action !== "stop") unit = selectedUnit(unit, run);
  const socket = httpSocketUnit(unit);
  if (!socket) return run(action, unit);
  const loaded = properties(socket, run).LoadState === "loaded";
  if (action === "stop") {
    if (loaded) run("stop", socket);
    if (
      unit === "latex-renderer-worker.service" &&
      properties(unit, run).LoadState === "not-found"
    )
      return "";
    return run("stop", unit);
  }
  if (action === "enable") {
    if (enabled) {
      if (!loaded) throw new Error("HTTP activation socket is not installed");
      run("disable", unit);
      return run("enable", socket);
    }
    if (loaded) run("disable", socket);
    return run("enable", unit);
  }
  if (action === "try-restart") {
    if (!["active", "activating"].includes(properties(unit, run).ActiveState))
      return "";
    action = "restart";
  }
  // A native restart propagates PartOf= to dependent services. Splitting it
  // into stop/start leaves a classic Worker stopped after its manager returns.
  if (action === "restart" && !enabled) {
    if (loaded) run("stop", socket);
    return run("restart", unit);
  }
  if (action === "restart") controlService("stop", unit, { run, enabled });
  if (action === "start" || action === "restart") {
    if (enabled) {
      if (!loaded) throw new Error("HTTP activation socket is not installed");
      return run("start", socket);
    }
    if (loaded) run("stop", socket);
    return run("start", unit);
  }
  throw new Error("Unsupported logical HTTP service operation");
}

export function controlServices(
  action,
  units,
  { run = systemctl, enabledFor = activationEnabledFor } = {},
) {
  if (
    !["start", "restart", "stop", "enable", "try-restart"].includes(action) ||
    !units.length ||
    units.some((unit) => !httpSocketUnit(unit))
  )
    throw new Error("Invalid HTTP service operation");
  let selected = [
    ...new Set(
      action === "stop" ? units : units.map((unit) => selectedUnit(unit, run)),
    ),
  ];
  if (action === "try-restart") {
    // Capture activity before any dependency is restarted.
    selected = selected.filter((unit) =>
      ["active", "activating"].includes(properties(unit, run).ActiveState),
    );
    action = "restart";
  }
  if (action === "restart") {
    const priority = (unit) =>
      unit === managerUnits[0]
        ? 0
        : unit === managerUnits[1]
          ? 1
          : unit === "latex-renderer-worker.service"
            ? 3
            : 2;
    selected.sort((a, b) => priority(a) - priority(b));
  }
  if (action === "stop")
    for (const unit of selected) {
      const socket = httpSocketUnit(unit);
      if (properties(socket, run).LoadState === "loaded") run("stop", socket);
    }
  for (const unit of selected)
    controlService(action, unit, { run, enabled: enabledFor(unit) });
}

const refreshTimers = [
  "latex-renderer-image-refresh.timer",
  "latex-renderer-update-refresh.timer",
];

// The host mutation lock serializes these markers. An enabled timer may have
// been stopped deliberately, so enablement cannot recover an interrupted pause.
export function refreshTimerGuard(run, settingsRoot = "/etc/latex-renderer") {
  const pending = new Map();
  function stop(unit) {
    try {
      run("stop", unit);
    } catch (error) {
      if (error.code !== "ETIMEDOUT") throw error;
      const state = properties(unit, run);
      throw new Error(
        `Timed out stopping ${unit} (${state.ActiveState}/${state.SubState})`,
        { cause: error },
      );
    }
  }
  return {
    pause(units = managerUnits, selectedOnly = false) {
      const timers = selectedOnly
        ? refreshTimers.filter((timer) =>
            units.includes(timer.replace("-refresh.timer", "-manager.service")),
          )
        : refreshTimers;
      if (!units.some((unit) => managerUnits.includes(unit))) return;
      const boot = readFileSync(
        "/proc/sys/kernel/random/boot_id",
        "utf8",
      ).trim();
      if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(boot))
        throw new Error("Invalid boot identity");
      for (const timer of timers) {
        const marker = join(settingsRoot, ".resume-" + timer);
        const { ActiveState } = properties(timer, run);
        const running = ["active", "activating", "reloading"].includes(
          ActiveState,
        );
        if (existsSync(marker)) {
          if (readFileSync(marker, "utf8") === boot + "\n")
            pending.set(timer, marker);
          else unlinkSync(marker);
        }
        if (!running) continue;
        if (!pending.has(timer)) {
          writeFileSync(marker, boot + "\n", { flag: "wx", mode: 0o600 });
          pending.set(timer, marker);
        }
        stop(timer);
      }
      // These oneshots are clients. The managers own the actual operations
      // under the same lock. Synchronous stop also cancels queued starts.
      for (const timer of timers) {
        const service = timer.replace(/\.timer$/, ".service");
        if (properties(service, run).LoadState === "loaded") stop(service);
      }
    },
    resume() {
      let failure;
      for (const [timer, marker] of pending) {
        pending.delete(timer);
        try {
          run("start", timer);
          unlinkSync(marker);
        } catch (error) {
          failure ??= error;
        }
      }
      if (failure) throw failure;
    },
    [Symbol.dispose]() {
      this.resume();
    },
  };
}

function checkCompactTransport(source) {
  const args = [join(source, "deploy/scripts/updater-transport.mjs"), "check"];
  const options = { timeout: 30000, stdio: ["ignore", "pipe", "pipe"] };
  const guarded = globalThis[Symbol.for("latex-renderer.runRecovery")];
  if (guarded) return guarded(args, options);
  return execFileSync(
    "/usr/bin/python3",
    [
      "-I",
      "-B",
      "-S",
      "/usr/local/libexec/privileged-runtime.py",
      "updater-check",
    ],
    options,
  );
}

// Called only inside the existing privileged, quiesced host preparation. An
// older release needs ordinary service boot links and must not inherit a socket
// dependency or a port held by this release's activation units.
export function prepareHttpActivation(
  source,
  {
    run = systemctl,
    unitRoot = "/etc/systemd/system",
    values,
    units = [],
    preserveUpdater = process.env.LATEX_RENDERER_APPLICATION_ROLLBACK === "1",
    validateCompact = () => checkCompactTransport(source),
  } = {},
) {
  if (!isAbsolute(source))
    throw new Error("HTTP activation source must be absolute");
  const enabled = httpActivationEnabled({ source, values });
  const workerEnabled = workerActivationEnabled({ source, values });
  const compact =
    existsSync(join(source, "deploy/scripts/updater-socket-v1.mjs")) &&
    runtimeMode(values ?? environment("/etc/latex-renderer/renderer.env")) ===
      "compact";
  if (compact) validateCompact();
  const passive = existsSync(join(source, "deploy/scripts/passive-health.py"));
  if (properties("latex-renderer-status.socket", run).LoadState === "loaded") {
    // The passive responder reads current state per request. Settings cutover
    // does not restart it, so retain its listener whenever the target supports it.
    if (!passive) run("stop", "latex-renderer-status.socket");
    run(passive ? "enable" : "disable", "latex-renderer-status.socket");
  }
  if (
    !compact &&
    properties("latex-renderer-engine-idle.timer", run).LoadState === "loaded"
  )
    run("disable", "--now", "latex-renderer-engine-idle.timer");
  if (
    !workerEnabled &&
    properties("latex-renderer-worker-reconcile.timer", run).LoadState ===
      "loaded"
  )
    run("disable", "--now", "latex-renderer-worker-reconcile.timer");
  for (const unit of [
    ...HTTP_SERVICE_UNITS,
    "latex-renderer-worker.service",
    ...managerUnits,
  ]) {
    if (preserveUpdater && unit === "latex-renderer-update-manager.service")
      continue;
    const socket = httpSocketUnit(unit);
    if (properties(socket, run).LoadState !== "loaded") continue;
    if (
      unit === "latex-renderer-admin-web.service" &&
      properties(unit, run).LoadState !== "loaded"
    ) {
      // Fresh hosts install the current Web service, not the legacy alias.
      // Its compatibility socket must not activate a nonexistent backend.
      run("stop", socket);
      run("disable", socket);
      continue;
    }
    let wasEnabled = false;
    try {
      wasEnabled = run("is-enabled", socket).trim() === "enabled";
    } catch {
      /* disabled */
    }
    // Compact backends depend on these listeners. Closing one while its Manager
    // is serving the inherited FD makes systemd refuse to reopen it, so even an
    // unrelated settings cutover cannot restart dependent backends. Preserve
    // compatible Manager supervision until an explicit restart/cutover owns it.
    const preserveManager =
      compact &&
      managerUnits.includes(unit) &&
      activationEnabledFor(unit, { source, values }) &&
      properties(socket, run).ActiveState === "active" &&
      ["listening", "running"].includes(properties(socket, run).SubState);
    if (!preserveManager) run("stop", socket);
    if (activationEnabledFor(unit, { source, values })) run("disable", unit);
    else {
      run("disable", socket);
      if (wasEnabled) run("enable", unit);
    }
  }
  for (const filename of new Set([
    ...HTTP_SERVICE_UNITS,
    "latex-renderer-worker.service",
    ...managerUnits,
    "latex-renderer-updater-activate.service",
    "latex-renderer-image-refresh.service",
    "latex-renderer-update-refresh.service",
    "latex-renderer-standalone-gateway.service",
  ])) {
    if (
      preserveUpdater &&
      [
        "latex-renderer-update-manager.service",
        "latex-renderer-updater-activate.service",
        "latex-renderer-update-refresh.service",
      ].includes(filename)
    )
      continue;
    const sourceUnit = join(source, "deploy/systemd", filename);
    if (!existsSync(sourceUnit)) continue;
    const path = join(unitRoot, filename);
    let info;
    try {
      info = lstatSync(path);
    } catch (error) {
      // A first installation of a pre-activation baseline has no managed
      // service definitions yet. Its own host preparation installs them.
      if (error.code === "ENOENT") continue;
      throw error;
    }
    if (
      !info.isFile() ||
      info.isSymbolicLink() ||
      info.nlink !== 1 ||
      info.uid !== process.getuid()
    )
      throw new Error("Unsafe managed gateway unit");
    let text = readFileSync(sourceUnit, "utf8");
    if (enabled && filename === "latex-renderer-standalone-gateway.service")
      text = text.replaceAll(
        "latex-renderer-internal-api.service",
        "latex-renderer-internal-api.socket",
      );
    // A compact consumer reaches each manager through its listener. Naming
    // the manager service instead starts it outside that socket, so a later
    // socket start is refused (for example when a request wakes the admin API
    // during a settings change, before the update listener is back). A legacy
    // controller kept by an application rollback has no listener to pull in.
    if (compact && !managerUnits.includes(filename))
      for (const manager of managerUnits)
        if (
          !preserveUpdater ||
          manager !== "latex-renderer-update-manager.service"
        )
          text = text.replaceAll(manager, httpSocketUnit(manager));
    if (compact && filename === "latex-renderer-worker.service")
      text = text.replace(/^PartOf=.*\n/gm, "");
    if (compact && filename === "latex-renderer-image-manager.service")
      text = text.replace(/^ExecStartPre=.*\n/gm, "");
    const temporary = `${path}.http-${process.pid}`;
    writeFileSync(temporary, text, { mode: 0o644, flag: "wx" });
    renameSync(temporary, path);
  }
  run("daemon-reload");
  // A job queued against the old dependencies may have restarted a backend
  // after the initial stop. Only quiesce roles owned by this cutover.
  for (const service of units) {
    if (
      !activationEnabledFor(service, { source, values }) ||
      (preserveUpdater && service === managerUnits[1])
    )
      continue;
    const socket = properties(httpSocketUnit(service), run);
    if (socket.ActiveState === "active") continue;
    if (
      ["active", "activating", "reloading", "deactivating"].includes(
        properties(service, run).ActiveState,
      )
    )
      run("stop", service);
  }
  return { enabled };
}

// Published compact helpers can close the systemd listener before invoking
// this release. Its inherited FD and pathname remain served by the controller.
// Reopening the systemd socket is impossible until that controller stops. Keep
// its PID alive until it commits the operation; independent activation restores
// socket supervision and health-checks the selected slot after that boundary.
export function deploymentUpdater(
  action,
  expectedPid = "",
  {
    run = systemctl,
    source = root,
    values,
    parentMutationLock = process.env.LATEX_RENDERER_PARENT_MUTATION_LOCK,
  } = {},
) {
  const unit = "latex-renderer-update-manager.service";
  if (
    !["start", "ready"].includes(action) ||
    (expectedPid !== "" && !/^[1-9]\d*$/.test(expectedPid))
  )
    throw new Error("Invalid deployment Updater handoff");
  const compact = activationEnabledFor(unit, { source, values });
  const service = properties(unit, run);
  const listener = properties(httpSocketUnit(unit), run);
  const live =
    service.LoadState === "loaded" &&
    service.ActiveState === "active" &&
    service.Result === "success" &&
    /^[1-9]\d*$/.test(service.MainPID ?? "");
  if (expectedPid !== "") {
    if (
      action !== "ready" ||
      parentMutationLock !== "application-update" ||
      !compact ||
      !live ||
      !["active", "inactive"].includes(listener.ActiveState) ||
      service.MainPID !== expectedPid
    )
      throw new Error("Live legacy Updater changed before operation commit");
    return expectedPid;
  }
  if (action === "start") {
    if (
      parentMutationLock === "application-update" &&
      compact &&
      live &&
      listener.LoadState === "loaded" &&
      listener.ActiveState === "inactive"
    )
      return service.MainPID;
    controlService("start", unit, { run, enabled: compact });
  } else if (!httpServiceStatus(unit, { run }).operational)
    throw new Error("Deployment Updater is not ready");
  return "";
}

function configureIdleEngine(compact, startUserManager = false) {
  workerEngineCommand(
    "/usr/bin/systemctl",
    ["--user", compact ? "disable" : "enable", "docker.service"],
    { startUserManager },
  );
  workerEngineCommand("/usr/bin/systemctl", [
    "--user",
    "start",
    "docker.service",
  ]);
}

export function activateIdleEngine(values) {
  // At boot the worker's login manager may still be starting when the setup
  // recovery guard releases its dependents.
  configureIdleEngine(runtimeMode(values) === "compact", true);
}

// The caller owns the mutation lock and quiesces its transaction's consumers.
export function finishIdleActivation(
  units,
  { source = root, run = systemctl, values, beforeStart = false } = {},
) {
  for (const unit of units)
    controlService("enable", unit, {
      run,
      enabled: activationEnabledFor(unit, { source, values }),
    });
  for (const unit of idleActivationAuxiliaries({ source, values })) {
    if (unit.endsWith(".timer"))
      run("enable", ...(beforeStart ? [] : ["--now"]), unit);
    else if (!beforeStart) run("start", unit);
  }
}

function idleActivationAuxiliaries({ source = root, values } = {}) {
  return [
    ...(workerActivationEnabled({ source, values })
      ? ["latex-renderer-worker-reconcile.timer"]
      : []),
    ...(existsSync(join(source, "deploy/scripts/updater-socket-v1.mjs")) &&
    runtimeMode(values ?? environment("/etc/latex-renderer/renderer.env")) ===
      "compact"
      ? ["latex-renderer-engine-idle.timer"]
      : []),
    ...(existsSync(join(source, "deploy/scripts/passive-health.py"))
      ? ["latex-renderer-status.socket"]
      : []),
  ];
}

export function verifyIdleActivation({ run = systemctl, ...options } = {}) {
  for (const unit of idleActivationAuxiliaries(options)) {
    const { ActiveState, SubState } = properties(unit, run);
    if (
      ActiveState !== "active" ||
      (unit.endsWith(".socket") && !["listening", "running"].includes(SubState))
    )
      throw new Error("Restored idle activation unit is not operational");
  }
}

export function prepareIdleActivation(source, options = {}) {
  prepareHttpActivation(source, options);
  if (options.beforeStart)
    finishIdleActivation(options.units ?? [], { ...options, source });
}

// A short, single-line reason for a unit that could not be resumed. systemctl
// reports the failed job on stderr; the full unit log stays in the journal.
// Long opaque values are withheld so a reason never carries a credential.
export function resumeFailureReason(error) {
  const stderr = error?.stderr;
  const detail = (
    typeof stderr === "string"
      ? stderr
      : stderr instanceof Uint8Array
        ? Buffer.from(stderr).toString("utf8")
        : ""
  ).trim();
  const code =
    typeof error?.code === "string" && /^[A-Z][A-Z0-9_]{1,40}$/.test(error.code)
      ? `${error.code}: `
      : "";
  const text = (
    code +
    (detail || (error instanceof Error ? error.message : "unknown failure"))
  )
    .replace(/\p{Cc}+/gu, " ")
    .replace(/[A-Za-z0-9+/=_]{32,}/g, "[withheld]")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > 240 ? `${text.slice(0, 239)}…` : text;
}

// The unit states after a failed resume tell an occupied listener, a backend
// started outside its socket and a failed start limit apart.
function resumeFailureStates(service, run, collect) {
  const read = (unit, timeout, extra) =>
    properties(
      unit,
      run === systemctl ? (...args) => timedSystemctl(args, timeout) : run,
      extra,
    );
  let started;
  const units = [service, httpSocketUnit(service)]
    .filter(Boolean)
    .map((unit) =>
      collect((timeout) => {
        const value = read(
          unit,
          timeout,
          unit === service ? ",ExecMainStartTimestamp" : "",
        );
        if (unit === service) started = value.ExecMainStartTimestamp;
        return `${unit}=${value.ActiveState ?? "unknown"}/${value.SubState ?? "unknown"}/${value.Result || "none"}`;
      }, unit),
    )
    .join(" ");
  const timers = refreshTimers.map((timer) =>
    collect((timeout) => {
      const value = read(timer, timeout, ",LastTriggerUSec");
      return `${timer} LastTriggerUSec=${value.LastTriggerUSec || "unknown"}`;
    }, timer),
  );
  return {
    units,
    timing: `ExecMainStartTimestamp=${started || "unknown"} ${timers.join(" ")}`,
  };
}

const readJournal = (args, timeout) =>
  execFileSync("/usr/bin/journalctl", args, {
    encoding: "utf8",
    timeout,
    stdio: ["ignore", "pipe", "ignore"],
  });

// systemd's own latest message about a unit during this reconciliation, for
// example a listener address that is still in use or a backend that is
// already running. Only messages from the service manager (PID 1) are read,
// never backend output.
function systemdUnitMessage(unit, since, journal, timeout) {
  const text = journal(
    [
      "--no-pager",
      "--quiet",
      "--output=cat",
      "--lines=1",
      `--since=@${since}`,
      "_PID=1",
      `UNIT=${unit}`,
    ],
    timeout,
  );
  return resumeFailureReason(new Error(String(text).trim() || "none"));
}

// Diagnostics run under the mutation lock while consumers are down, so all
// of them together share one bounded budget.
export const RESUME_DIAGNOSTIC_BUDGET_MS = 15_000;

// The minimal recovery snapshot also imports the HTTP activation helpers.
// Only standalone reconciliation needs the installation store.
async function requireReconcileIdle(settingsRoot) {
  const { ServerInstallStore, installationJournalSlots } =
    await import("./server-install-store.mjs");
  const store = new ServerInstallStore(
    join(settingsRoot, "installation-transaction"),
    installationJournalSlots,
  );
  const auth = join(settingsRoot, "authentication-transaction/journal.json");
  try {
    await store.checkSetupJournals();
    lstatSync(auth);
  } catch (error) {
    if (
      error.code === "ENOENT" &&
      error.syscall === "lstat" &&
      error.path === auth
    )
      return;
  }
  throw Object.assign(
    new Error("RECOVERY_REQUIRED: recover the pending setup transaction first"),
    { code: "RECOVERY_REQUIRED" },
  );
}

// The standalone reconciliation command owns its own lock. Setup transactions
// reuse the preparation, engine and activation steps under their existing lock.
export async function reconcileHttpServices({
  source = root,
  run = systemctl,
  unitRoot = "/etc/systemd/system",
  settingsRoot = "/etc/latex-renderer",
  values,
  acquire = acquireMutationLock,
  configureEngine = configureIdleEngine,
  journal = readJournal,
  now = Date.now,
} = {}) {
  const lock = await acquire();
  try {
    await requireReconcileIdle(settingsRoot);
    const enabled = httpActivationEnabled({ source, values });
    const compactCapable = existsSync(
      join(source, "deploy/scripts/updater-socket-v1.mjs"),
    );
    const compact =
      compactCapable &&
      runtimeMode(values ?? environment("/etc/latex-renderer/renderer.env")) ===
        "compact";
    if (compact) checkCompactTransport(source);
    const names = ["api", "web", "admin-api", "internal-api", "remote-mcp"];
    if (
      supportsWorkerActivation(source) &&
      properties("latex-renderer-worker.service", run).LoadState === "loaded"
    )
      names.push("worker");
    for (const unit of managerUnits)
      if (
        existsSync(join(source, "deploy/systemd", httpSocketUnit(unit))) &&
        properties(unit, run).LoadState === "loaded"
      )
        names.push(unit.slice("latex-renderer-".length, -".service".length));
    const units = names.map((name) => {
      const entry = httpServiceStatus(`latex-renderer-${name}.service`, {
        run,
      });
      return {
        ...entry,
        enabled: activationEnabledFor(entry.service, { source, values }),
        listener: properties(httpSocketUnit(entry.service), run),
      };
    });
    if (units.some((entry) => !entry.managed))
      throw new Error("Managed HTTP service definitions required");
    if (
      units.some(
        (entry) => entry.enabled && entry.listener.LoadState !== "loaded",
      )
    )
      throw new Error(
        "HTTP activation sockets must be installed before reconciliation",
      );
    const gateway = "latex-renderer-standalone-gateway.service";
    const gatewayActive = httpServiceStatus(gateway, { run }).active;
    const gatewayEnabled = activationEnabledFor(gateway, { source, values });
    const gatewayListener = properties(httpSocketUnit(gateway), run);
    const gatewayConfigured =
      gatewayActive ||
      properties(gateway, run).UnitFileState === "enabled" ||
      gatewayListener.UnitFileState === "enabled";
    let stopping = false,
      prepared = false;
    const attemptedStarts = new Set();
    // Only systemd messages from this reconciliation explain its failures.
    const startedAt = Math.floor(now() / 1000);
    await requireReconcileIdle(settingsRoot);
    using refresh = refreshTimerGuard(run, settingsRoot);
    try {
      refresh.pause();
      // Stop listeners first, so quiescing one backend cannot wake another.
      stopping = true;
      // Gateway requests can activate Internal API using the old dependencies.
      // Close this entrance and its process before stopping any backend socket.
      if (gatewayConfigured)
        controlService("stop", gateway, { run, enabled: gatewayEnabled });
      for (const { service } of units) {
        const socket = httpSocketUnit(service);
        if (properties(socket, run).LoadState === "loaded") run("stop", socket);
      }
      for (const { service, enabled } of units)
        controlService("stop", service, { run, enabled });
      // Install the new boot link before preparation removes the previous
      // mode's link. A crash can leave both enabled temporarily, but never
      // deliberately leaves a previously managed role without a boot path.
      // Current entrypoints support both inherited and ordinary listeners.
      for (const { service, enabled } of units)
        run("enable", enabled ? httpSocketUnit(service) : service);
      if (gatewayConfigured)
        run("enable", gatewayEnabled ? httpSocketUnit(gateway) : gateway);
      prepareHttpActivation(source, {
        run: (...args) => {
          const output = run(...args);
          // From here on systemd holds the new dependencies, even if a later check fails.
          if (args[0] === "daemon-reload") prepared = true;
          return output;
        },
        unitRoot,
        values,
        units: [
          ...units.map(({ service }) => service),
          ...(gatewayConfigured ? [gateway] : []),
        ],
      });
      prepared = true;
      if (compactCapable) configureEngine(compact);
      const failures = [];
      let diagnosticDeadline;
      // Each diagnostic read is skipped once the shared budget is spent.
      const collect = (read, unit) => {
        const remaining = diagnosticDeadline - now();
        if (remaining <= 0)
          return unit ? `${unit}=not collected` : "not collected";
        try {
          return read(Math.min(5000, remaining));
        } catch {
          return unit ? `${unit}=unreadable` : "unreadable";
        }
      };
      const resume = (service, enabled) => {
        let step = "enable";
        try {
          controlService("enable", service, { run, enabled });
          step = "start";
          controlService("start", service, {
            run: (...args) => {
              if (args[0] === "start") attemptedStarts.add(service);
              return run(...args);
            },
            enabled,
          });
        } catch (error) {
          diagnosticDeadline ??= now() + RESUME_DIAGNOSTIC_BUDGET_MS;
          const failure = {
            service,
            step,
            activation: enabled ? "socket" : "service",
            reason: resumeFailureReason(error),
            ...resumeFailureStates(service, run, collect),
            systemd: collect((timeout) =>
              systemdUnitMessage(
                enabled ? httpSocketUnit(service) : service,
                startedAt,
                journal,
                timeout,
              ),
            ),
          };
          failures.push(failure);
          console.error(
            JSON.stringify({
              event: "http_service.reconcile_resume_failed",
              ...failure,
            }),
          );
        }
      };
      for (const { service, enabled } of units) resume(service, enabled);
      let auxiliaryError;
      try {
        finishIdleActivation([], { source, run, values });
      } catch (error) {
        if (!failures.length) throw error;
        auxiliaryError = error;
      }
      if (gatewayConfigured) resume(gateway, gatewayEnabled);
      if (failures.length)
        throw Object.assign(
          new Error(
            `HTTP settings reconciliation could not resume every consumer: ${failures
              .map(
                ({ service, step, reason, units, timing, systemd }) =>
                  `${service} (${step}: ${reason}; ${units}; ${timing}; systemd: ${systemd})`,
              )
              .join("; ")}`,
          ),
          { code: "HTTP_RESUME_FAILED", failures, auxiliaryError },
        );
      return { enabled };
    } catch (error) {
      // Recover roles that were stopped before preparation failed. Do not
      // repeat a failed start or disturb consumers that already resumed.
      if (stopping) {
        for (const { service, active, listener, enabled } of units)
          if (active && !attemptedStarts.has(service)) {
            try {
              // Until daemon-reload completes, the gateway's live dependency
              // still expects the original listener mode. Current entrypoints
              // support either mode even when the env has already changed.
              controlService("start", service, {
                run,
                enabled: prepared ? enabled : listener.ActiveState === "active",
              });
            } catch {
              /* retain primary failure */
            }
          }
        if (gatewayConfigured && !attemptedStarts.has(gateway))
          try {
            controlService("start", gateway, {
              run,
              enabled: prepared
                ? gatewayEnabled
                : gatewayListener.ActiveState === "active" ||
                  gatewayListener.UnitFileState === "enabled",
            });
          } catch {
            /* retain primary failure */
          }
      }
      try {
        refresh.resume();
      } catch (cause) {
        error.cleanupError = cause;
      }
      throw error;
    }
  } finally {
    await lock.release();
  }
}

async function main() {
  const [action, ...args] = process.argv.slice(2);
  if (["status", "ready", "active"].includes(action)) {
    if (!args.length || args.some((unit) => !httpSocketUnit(unit)))
      throw new Error("HTTP service names required");
    let results = args.map((unit) => httpServiceStatus(unit));
    const deadline = Date.now() + 30_000;
    while (
      action === "ready" &&
      results.some((result) => result.state === "starting") &&
      Date.now() < deadline
    ) {
      await delay(100);
      results = args.map((unit) => httpServiceStatus(unit));
    }
    if (action === "status") console.log(JSON.stringify({ services: results }));
    if (
      results.some((result) =>
        action === "active" ? !result.active : !result.operational,
      )
    )
      process.exitCode = 1;
    return;
  }
  if (process.getuid() !== 0)
    throw new Error("Privileged HTTP service operation required");
  if (action === "reconcile" && args.length === 0) {
    console.log(JSON.stringify(await reconcileHttpServices()));
    return;
  }
  if (action === "prepare" && args.length === 1) {
    console.log(JSON.stringify(prepareHttpActivation(args[0])));
    return;
  }
  if (action === "deployment-updater" && args.length >= 1 && args.length <= 2) {
    console.log(deploymentUpdater(args[0], args[1] ?? ""));
    return;
  }
  if (
    !["start", "restart", "stop", "enable", "try-restart"].includes(action) ||
    !args.length ||
    args.some((unit) => !httpSocketUnit(unit))
  )
    throw new Error("Invalid HTTP service operation");
  // Bulk operations preserve listener boundaries and dependency restart order.
  controlServices(action, args);
}
if (isMainModule(import.meta.url)) await main();
