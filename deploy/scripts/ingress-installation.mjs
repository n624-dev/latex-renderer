import { readFile } from "node:fs/promises";
import { URL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { validateInstallationLanFiles } from "./ingress-lan-configuration.mjs";
import { installationStore } from "./server-install-files.mjs";
import { setupIngressUnit } from "./server-setup-units.mjs";

const unitPath = `/etc/systemd/system/${setupIngressUnit}`;
const shipped = new URL(`../systemd/${setupIngressUnit}`, import.meta.url);

export function ingressGroup(run) {
  const group = run("/usr/bin/getent", ["group", "latex-renderer"]);
  const gid = Number(
    /^latex-renderer:[^:\n]*:([1-9]\d*):[^:\n]*\n$/.exec(group)?.[1],
  );
  if (!Number.isSafeInteger(gid) || gid >= 0xffffffff)
    throw new Error("Invalid ingress group");
  return gid;
}

// Keep argument boundaries and execution flags. systemctl show flattens argv.
export function ingressPropertyArgs(iface, name) {
  return [
    "--system",
    "--json=short",
    "get-property",
    "org.freedesktop.systemd1",
    "/org/freedesktop/systemd1/unit/latex_2drenderer_2dingress_2eservice",
    "org.freedesktop.systemd1." + iface,
    name,
  ];
}

function property(run, iface, name) {
  const result = JSON.parse(
    run("/usr/bin/busctl", ingressPropertyArgs(iface, name)),
  );
  return result.data;
}

export function ingressService(run, path, beforeStart) {
  const unit = (name) => property(run, "Unit", name);
  const service = (name) => property(run, "Service", name);
  const expected = {
    Id: setupIngressUnit,
    LoadState: "loaded",
    ActiveState: beforeStart ? "inactive" : "active",
    SubState: beforeStart ? "dead" : "running",
    FragmentPath: unitPath,
    DropInPaths: [],
    Transient: false,
    NeedDaemonReload: false,
  };
  for (const [key, value] of Object.entries(expected))
    if (!isDeepStrictEqual(unit(key), value)) return false;
  if (
    service("User") !== "latex-renderer" ||
    service("Group") !== "latex-renderer"
  )
    return false;
  const pid = service("MainPID");
  if (!Number.isSafeInteger(pid) || (beforeStart ? pid !== 0 : pid <= 0))
    return false;
  // Policy inspection keeps its existing contract. Reload inspection also
  // binds the systemd invocation and excludes pending control processes.
  let invocation;
  if (beforeStart !== undefined) {
    if (service("ControlPID") !== 0) return false;
    if (!beforeStart) {
      const id = unit("InvocationID");
      if (
        !Array.isArray(id) ||
        id.length !== 16 ||
        !id.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) ||
        !id.some(Boolean)
      )
        return false;
      invocation = Buffer.from(id).toString("hex");
    }
  }
  const nginx = "/usr/sbin/nginx";
  for (const [name, argv] of Object.entries({
    ExecStartPreEx: [nginx, "-t", "-c", path],
    ExecStartEx: [nginx, "-c", path, "-g", "daemon off;"],
    ExecReloadEx: ["/bin/kill", "-HUP", "$MAINPID"],
  })) {
    const commands = service(name);
    // The remaining fields are execution timestamps, PID and exit status.
    if (
      !Array.isArray(commands) ||
      commands.length !== 1 ||
      !Array.isArray(commands[0]) ||
      commands[0].length !== 10 ||
      (name === "ExecStartEx" && !beforeStart && commands[0][7] !== pid) ||
      !isDeepStrictEqual(commands[0].slice(0, 3), [argv[0], argv, []])
    )
      return false;
  }
  if (service("MainPID") !== pid || unit("NeedDaemonReload") !== false)
    return false;
  return { pid, invocation };
}

// During reload the two file generations may differ. Supply trusted raw
// evidence to the journal check without weakening the policy classifier.
export async function ingressInstallationEvidence(
  manualOverride,
  { run, read },
  beforeStart,
  shippedUnit,
) {
  try {
    if (manualOverride !== false) throw new Error("Ingress policy override");
    const gid = ingressGroup(run);
    const store = installationStore(gid);
    const trustedRead = read ?? store.read.bind(store);
    const environment = await trustedRead(store.slot("environment"));
    const lanConfig = await trustedRead(store.slot("lanConfig"));
    const ingress = validateInstallationLanFiles({ environment, lanConfig });
    if (ingress?.mode !== "standalone")
      throw new Error("Standalone ingress required");
    const installed = await trustedRead({
      path: unitPath,
      mode: 0o644,
      gid: 0,
      maximum: 65536,
    });
    if (
      !installed ||
      installed !== (shippedUnit ?? (await readFile(shipped, "utf8")))
    )
      throw new Error("Changed ingress unit");

    // A successful ServerInstallStore.read proves these invariants. Only
    // ENOENT returns null, while unsafe and unstable reads throw.
    async function evidence(name) {
      const slot = store.slot(name);
      const contents = await trustedRead(slot);
      return contents === null
        ? null
        : {
            ...slot,
            contents,
            uid: 0,
            type: "regular",
            nlink: 1,
            parentsVerified: true,
          };
    }
    const config = await evidence("nginx");
    const record = await evidence("ingressManagement");
    const identity = config && ingressService(run, config.path, beforeStart);
    if (!identity) throw new Error("Unverified ingress service");
    const installation = {
      ingress,
      config,
      record,
      rendererGid: gid,
      manualOverride,
      service: {
        unit: setupIngressUnit,
        configPath: config.path,
        verified: true,
        active: !beforeStart,
      },
    };
    return { installation, identity, store, lanConfig };
  } catch {
    throw new Error("Unverified ingress installation");
  }
}
