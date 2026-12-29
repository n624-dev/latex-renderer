import { isDeepStrictEqual } from "node:util";

// Keep the host's allowlist independent of the release that requests commands.
// This module neither installs a filter nor executes commands.
function property(iface, name) {
  return [
    "/usr/bin/busctl",
    "--system",
    "--json=short",
    "get-property",
    "org.freedesktop.systemd1",
    "/org/freedesktop/systemd1/unit/latex_2drenderer_2dingress_2eservice",
    "org.freedesktop.systemd1." + iface,
    name,
  ];
}

const flock = [
  "/usr/bin/flock",
  "--exclusive",
  "--nonblock",
  "--conflict-exit-code",
  "75",
  "3",
];
const group = ["/usr/bin/getent", "group", "latex-renderer"];
const user = ["/usr/bin/id", "-u", "latex-renderer"];
const stopped = [
  flock,
  group,
  ...[
    "Id",
    "LoadState",
    "ActiveState",
    "SubState",
    "FragmentPath",
    "DropInPaths",
    "Transient",
    "NeedDaemonReload",
  ].map((name) => property("Unit", name)),
  ...[
    "User",
    "Group",
    "MainPID",
    "ControlPID",
    "ExecStartPreEx",
    "ExecStartEx",
    "ExecReloadEx",
  ].map((name) => property("Service", name)),
];

const online = [
  ...stopped,
  user,
  property("Unit", "InvocationID"),
  ["/usr/bin/systemctl", "reload", "latex-renderer-ingress.service"],
];
const lan = [
  "/usr/bin/systemctl",
  "show",
  "--all",
  "latex-renderer-lan-https.service",
  "--property=Id,FragmentPath,LoadState,ActiveState,SubState,NeedDaemonReload,Transient,DropInPaths,ControlPID,User,Group,MainPID,InvocationID",
];
const setpriv = "/usr/bin/setpriv";

function deny() {
  throw new Error("Denied ingress runtime command");
}

// Capture trusted values once, before either launch. Never learn a directory
// or service identity from a requested command.
function candidate(port, uid, gid) {
  if (
    !Number.isInteger(port) ||
    port < 49152 ||
    port > 65535 ||
    ![uid, gid].every(
      (id) => Number.isSafeInteger(id) && id > 0 && id < 0xffffffff,
    )
  )
    deny();
  const cwd = `/run/latex-renderer-ingress-candidate-${port}`;
  const forms = [true, false].map((syntax) => [
    setpriv,
    "--no-new-privs",
    "--pdeathsig",
    "KILL",
    "--",
    "/usr/sbin/nginx",
    ...(syntax ? ["-t"] : []),
    "-p",
    cwd + "/",
    "-e",
    "stderr",
    "-c",
    cwd + "/nginx.conf",
    "-g",
    "daemon off; master_process off;",
  ]);
  return {
    forms,
    options: {
      uid,
      gid,
      cwd,
      env: { PATH: "/usr/bin:/bin", LANG: "C" },
      stdio: "ignore",
    },
  };
}

function checker(forms, launch) {
  return (file, args, options = {}) => {
    if (
      !Array.isArray(args) ||
      !options ||
      typeof options !== "object" ||
      (options.shell !== undefined && options.shell !== false) ||
      options.argv0 !== undefined
    )
      deny();
    const isCandidate = file === setpriv;
    if (isCandidate && (!launch || !isDeepStrictEqual(options, launch.options)))
      deny();
    for (const [executable, ...fixed] of isCandidate ? launch.forms : forms)
      if (file === executable && isDeepStrictEqual(args, fixed)) return fixed;
    deny();
  };
}

// Fresh admission needs the same single flock shape before the installation
// can select the online command set.
export const checkIngressFlock = checker([flock]);
export const checkIngressAccount = checker([group, user]);

/**
 * Bind once per trusted operation. Check original execFile/spawn arguments
 * before Node normalizes options. Return a fresh copy of the matched argv.
 * @param {string} operation
 * @param {{automatic: boolean, port?: number, uid?: number, gid?: number}} [binding]
 * @returns {(file: string, args: string[], options?: object) => string[]}
 */
export function ingressRuntimeCommands(operation, binding) {
  if (operation === "recover-stopped") {
    if (arguments.length !== 1) deny();
    return checker(stopped);
  }

  if (arguments.length !== 2 || !binding) deny();
  const { automatic, port, uid, gid } = binding;
  if (typeof automatic !== "boolean") deny();
  const forms = automatic ? [...online, lan] : online;
  if (
    operation === "recover-online" &&
    isDeepStrictEqual(binding, { automatic })
  )
    return checker(forms);
  if (
    operation === "apply" &&
    isDeepStrictEqual(binding, { automatic, port, uid, gid })
  )
    return checker(forms, candidate(port, uid, gid));
  deny();
}
