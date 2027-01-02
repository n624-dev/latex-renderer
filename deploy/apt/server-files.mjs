import { lstat, readFile, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { URL } from "node:url";

// Only the host side of the two snapshots. The release supplies its own
// entry, observer, unit templates, LAN manifest and executable.
export const statusScripts = [
  "ingress-status-entry.mjs",
  "ingress-status-host.mjs",
  "ingress-status.mjs",
];
export const statusModules = [
  ...statusScripts.map((name) => "deploy/scripts/" + name),
  ...["https-management", "ingress-generation"].map(
    (name) => "packages/server-setup-core/src/" + name + ".mjs",
  ),
];

export const ingressScripts = [
  "ingress-preload.mjs",
  "ingress-runtime.mjs",
  "ingress-runtime-commands.mjs",
  "ingress-runtime-checks.mjs",
  "ingress-runtime-host.mjs",
  "ingress-runtime-online.mjs",
  "ingress-runtime-apply.mjs",
  "ingress-candidate-host.mjs",
  "ingress-candidate-probe.mjs",
  "ingress-installation.mjs",
  "ingress-reload-store.mjs",
  "ingress-reload.mjs",
  "ingress-serving-routes.mjs",
  "ingress-socket-evidence.mjs",
  "ingress-route-evidence.mjs",
  "ingress-transport.mjs",
  "ingress-lan-bridge.mjs",
  "ingress-lan-configuration.mjs",
];

export const ingressSupport = [
  "deploy/lan-https/binary.mjs",
  "deploy/lan-https/configuration.mjs",
  "packages/shared/src/standalone-probe.mjs",
];

// Already staged for setup. Ingress vetoes a pending setup journal before
// parsing it. The hostname return verifier belongs only to the release.
const sharedScripts = [
  "mutation-lock.mjs",
  "server-install-files.mjs",
  "server-install-store.mjs",
  "server-install-transaction.mjs",
  "server-setup-units.mjs",
];

// These already ship with the setup CLI. Check their bytes independently
// of the corresponding modules in the selected release.
const ingressCore = [
  "attachment-origins",
  "attachment-settings",
  "authentication-review",
  "backup-preflight",
  "backup-schedule",
  "browser-auth-selection",
  "deployment-review",
  "idle-review",
  "ingress-management",
  "ingress-nginx",
  "ingress-review",
  "lan-https",
  "operator-settings",
  "output-mode",
  "production-profile",
  "profile-model",
  "profile-shape",
  "psi-limit",
  "public-routing",
  "public-routing-nginx",
  "public-static-nginx",
  "runtime-review",
];

export const ingressModules = [
  ...[...sharedScripts, ...ingressScripts].map(
    (name) => "deploy/scripts/" + name,
  ),
  ...ingressSupport,
  ...ingressCore.map((name) => `packages/server-setup-core/src/${name}.mjs`),
];

export async function checkServerFiles(server, contents, tools) {
  const files = [
    ...tools.map((name) => "deploy/scripts/" + name),
    ...ingressModules,
    ...statusModules,
  ];
  function metadata(relative, mode) {
    const path = " ./usr/lib/n624-latex/server/" + relative;
    const entries = contents.filter((line) => line.endsWith(path));
    if (entries.length !== 1 || !entries[0]?.startsWith(mode + " root/root "))
      throw new Error(`Unexpected package metadata for server/${relative}`);
  }
  const directories = new Set(["."]);
  for (const file of files) {
    for (let dir = dirname(file); dir !== "."; dir = dirname(dir))
      directories.add(dir);
  }
  for (const dir of [...directories].sort()) {
    metadata(dir === "." ? "" : dir + "/", "drwxr-xr-x");
    if (!(await lstat(join(server, dir))).isDirectory())
      throw new Error(`Expected package directory server/${dir}`);
  }
  for (const file of files) {
    metadata(file, file.endsWith(".py") ? "-rwxr-xr-x" : "-rw-r--r--");
    const path = join(server, file);
    const stat = await lstat(path);
    const source = new URL("../../" + file, import.meta.url);
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      !(await readFile(path)).equals(await readFile(source))
    )
      throw new Error(`Unexpected package contents for ${file}`);
  }
  for (const name of await readdir(join(server, "deploy/scripts")))
    if (
      (name.startsWith("ingress-") &&
        !ingressScripts.includes(name) &&
        !statusScripts.includes(name)) ||
      name.startsWith("public-address-return")
    )
      throw new Error(`Unexpected packaged ingress script ${name}`);
  for (const name of await readdir(join(server, "deploy/lan-https")))
    if (!ingressSupport.includes("deploy/lan-https/" + name))
      throw new Error(`Unexpected packaged LAN asset ${name}`);
  if ((await readdir(join(server, "deploy"))).includes("systemd"))
    throw new Error("Unexpected packaged service templates");
}
