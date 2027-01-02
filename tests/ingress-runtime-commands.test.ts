import { expect, it } from "vitest";
import {
  ingressPropertyArgs,
  ingressService,
} from "../deploy/scripts/ingress-management-host.mjs";
import { ingressCommandRunner } from "../deploy/scripts/ingress-reload-production.mjs";
import { ingressRuntimeCommands } from "../deploy/scripts/ingress-runtime-commands.mjs";
import { planIngressCandidate } from "../packages/server-setup-core/src/ingress-nginx.mjs";
import { custom, online, snapshot, unit } from "./fixtures/online-ingress.js";

const bus = "/usr/bin/busctl";
const system = "/usr/bin/systemctl";
const setpriv = "/usr/bin/setpriv";
const bridge = "latex-renderer-lan-https.service";
const properties =
  "--property=Id,FragmentPath,LoadState,ActiveState,SubState,NeedDaemonReload,Transient,DropInPaths,ControlPID,User,Group,MainPID,InvocationID";
const show = ["show", "--all", bridge, properties];
const account = { uid: 901, gid: 902 };
const apply = { automatic: true, ...account, port: 50000 };
const flock = ["--exclusive", "--nonblock", "--conflict-exit-code", "75", "3"];
const property: (iface: string, name: string) => string[] = ingressPropertyArgs;

function candidate(port: number, syntax: boolean) {
  const { directory: cwd } = planIngressCandidate(custom, port);
  const args = [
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
  ];
  const options = {
    ...account,
    cwd,
    env: { PATH: "/usr/bin:/bin", LANG: "C" },
    stdio: "ignore",
  };
  return { args, options };
}

type Check = ReturnType<typeof ingressRuntimeCommands>;

function exact(check: Check, file: string, args: string[], options = {}) {
  const matched = check(file, args, options);
  expect(matched).toEqual(args);
  expect(matched).not.toBe(args);
  matched.push("--all");
  for (const changed of [
    matched,
    args.slice(0, -1),
    [...args.slice(1), ...args.slice(0, 1)],
    [args.join(" ")],
  ])
    expect(() => check(file, changed, options)).toThrow();
  for (const path of [
    file.replace("/usr/", "/usr/./"),
    file.slice(4),
    file + "x",
    "/bin/sh",
  ])
    expect(() => check(path, args, options)).toThrow();
  for (const override of [
    { shell: true },
    { shell: "/bin/sh" },
    { argv0: file },
  ])
    expect(() => check(file, args, { ...options, ...override })).toThrow();
}

it.each(["recover-stopped", "recover-online", "apply"])(
  "limits %s to its exact ingress commands",
  (operation) => {
    const stopped = operation === "recover-stopped";
    const check = stopped
      ? ingressRuntimeCommands(operation)
      : ingressRuntimeCommands(
          operation,
          operation === "apply" ? apply : { automatic: true },
        );
    exact(check, "/usr/bin/flock", flock);
    exact(check, "/usr/bin/getent", ["group", "latex-renderer"]);
    const id = property("Unit", "Id");
    exact(check, bus, id);
    exact(check, bus, property("Service", "ExecReloadEx"));

    // Run the actual property reader through both checks, with fixture replies only.
    const { io, properties: values } = online();
    values.ControlPID = 0;
    values.InvocationID = Array<number>(16).fill(1);
    if (stopped)
      Object.assign(values, {
        ActiveState: "inactive",
        SubState: "dead",
        MainPID: 0,
      });
    const run = ingressCommandRunner((file, args, options) =>
      io.run(file, check(file, args, options)),
    );
    const inspect = () =>
      ingressService(
        (file: string, args: string[]) => run(file, args, { timeout: 5000 }),
        snapshot(custom).config.path,
        stopped,
      );
    expect(inspect()).toMatchObject({ pid: stopped ? 0 : 123 });
    if (!stopped) {
      // An active listener and unchanged argv cannot replace the command PID.
      const [start] = values.ExecStartEx as [unknown[]];
      start[7] = 0;
      expect(inspect()).toBe(false);
    }

    for (const args of [
      id.map((arg) => arg.replace("2dingress", "2dapi")),
      id.map((arg) => arg.replace("/unit/", "/unit/./")),
      property("Service", "Id"),
      property("Unit", "MainPID"),
      property("Service", "ExecStart"),
      property("Service", "Environment"),
      [...id, "LoadState"],
    ])
      expect(() => check(bus, args)).toThrow();
    for (const args of [
      ["reload", bridge],
      ["reload", "nginx.service"],
      ["reload", unit, bridge],
      ["start", unit],
      ["stop", unit],
      ["restart", unit],
      ["daemon-reload"],
      ["show", "--all", unit, properties],
      ["show", bridge, properties],
      ["show", bridge, "--all", properties],
      [...show.slice(0, 3), properties + ",Environment"],
      [
        ...show.slice(0, 3),
        properties.replace("Id,FragmentPath", "FragmentPath,Id"),
      ],
      [...show, "--property=User"],
    ])
      expect(() => check(system, args)).toThrow();
    expect(() => check("/usr/bin/id", ["-u", "root"])).toThrow();
    expect(() =>
      check("/usr/bin/flock", [...flock.slice(0, -1), "4"]),
    ).toThrow();
    expect(() =>
      check("/usr/bin/flock", ["--shared", ...flock.slice(1)]),
    ).toThrow();
    expect(() =>
      check("/bin/sh", ["-c", system + " reload " + unit]),
    ).toThrow();
    expect(() =>
      check("/usr/bin/cp", ["backup", snapshot(custom).config.path]),
    ).toThrow();

    const onlineCommands: [string, string[]][] = [
      ["/usr/bin/id", ["-u", "latex-renderer"]],
      [bus, property("Unit", "InvocationID")],
      [system, ["reload", unit]],
      [system, show],
    ];
    for (const [file, args] of onlineCommands) {
      if (stopped) expect(() => check(file, args)).toThrow();
      else exact(check, file, args);
    }
    for (const syntax of [true, false]) {
      const { args, options } = candidate(apply.port, syntax);
      if (operation === "apply") exact(check, setpriv, args, options);
      else expect(() => check(setpriv, args, options)).toThrow();
    }
  },
);

it("rejects other operations, recovery bindings and LAN queries for custom TLS", () => {
  for (const operation of ["helper", "recover", "host-boot", "apply ", ""])
    expect(() => ingressRuntimeCommands(operation, apply)).toThrow();
  for (const operation of ["recover-stopped", "recover-online"])
    expect(() => ingressRuntimeCommands(operation, apply)).toThrow();
  for (const check of [
    ingressRuntimeCommands("recover-online", { automatic: false }),
    ingressRuntimeCommands("apply", { ...apply, automatic: false }),
  ])
    expect(() => check(system, show)).toThrow();
});

it("requires a single integer high port and a non-root account", () => {
  expect(() => ingressRuntimeCommands("apply")).toThrow();
  for (const port of [49151, 65536, 50000.5, NaN, "50000", [50000, 50001]])
    expect(() =>
      ingressRuntimeCommands("apply", { ...apply, port: port as number }),
    ).toThrow();
  for (const change of [
    { secondPort: 50001 },
    { directory: "/run/other" },
    { uid: 0 },
    { gid: 0 },
    { uid: 0xffffffff },
  ])
    expect(() =>
      ingressRuntimeCommands("apply", { ...apply, ...change }),
    ).toThrow();
});

it.each([49152, 65535])(
  "pins both candidate forms to port %i for the whole apply",
  (port) => {
    const binding = { ...apply, port };
    const check = ingressRuntimeCommands("apply", binding);
    binding.port = 50001;
    for (const syntax of [true, false]) {
      const { args, options } = candidate(port, syntax);
      const other = candidate(binding.port, syntax);
      expect(check(setpriv, args, options)).toEqual(args);
      expect(() => check(setpriv, other.args, other.options)).toThrow();
      expect(() => check(setpriv, other.args, options)).toThrow();
      expect(() => check(setpriv, args)).toThrow();
      for (const change of [
        { uid: 0 },
        { uid: 903 },
        { gid: 0 },
        { gid: 903 },
        { cwd: other.options.cwd },
        { stdio: "pipe" },
        { detached: true },
        { env: { LANG: "C" } },
      ])
        expect(() => check(setpriv, args, { ...options, ...change })).toThrow();
      for (const changed of [
        args.slice(1),
        args.map((arg) => arg.replace("KILL", "TERM")),
        args.map((arg) => arg.replace("/usr/sbin/nginx", "/usr/sbin/./nginx")),
        args.map((arg) => arg.replace("/nginx.conf", "/../nginx.conf")),
        args.map((arg) =>
          arg === options.cwd + "/" ? other.options.cwd + "/" : arg,
        ),
        args.map((arg) =>
          arg === options.cwd + "/nginx.conf"
            ? other.options.cwd + "/nginx.conf"
            : arg,
        ),
        [...args, "-g", "daemon on;"],
      ])
        expect(() => check(setpriv, changed, options)).toThrow();
    }
  },
);
