import { readFileSync } from "node:fs";
import type { InstallationSlot } from "../../deploy/scripts/server-install-store.mjs";
import { serverIngressReviewEnvironment } from "../../packages/server-setup-core/src/index.mjs";
import { encodeIngressManagementRecord as encode } from "../../packages/server-setup-core/src/ingress-management.mjs";
import {
  renderLanHttpsBackendNginx,
  renderServerIngressNginx,
  wrapManagedIngressNginx,
} from "../../packages/server-setup-core/src/ingress-nginx.mjs";

export const custom = {
  format: 1,
  mode: "standalone",
  publicOrigin: "https://localhost:8443",
  accessScope: "local",
  tlsProvider: "custom",
  listenAddress: "127.0.0.1",
};
export const lan = {
  format: 1,
  mode: "standalone",
  publicOrigin: "https://10-0-0-2.lan.example",
  accessScope: "lan",
  tlsProvider: "automatic",
  listenAddress: "10.0.0.2",
  allowedNetworks: ["10.0.0.0/24"],
  lanHttps: {
    format: 1,
    issuerId: "local",
    termsAccepted: true,
    provider: {
      format: 1,
      provider: "akebi-local-acme",
      serverOrigin: "https://ca.example",
      lanDomain: "lan.example",
      address: "10.0.0.2",
      port: 443,
      keylessFallback: false,
    },
  },
};

export function snapshot(ingress: typeof custom | typeof lan) {
  const contents = wrapManagedIngressNginx(
    "lanHttps" in ingress
      ? renderLanHttpsBackendNginx(ingress, ingress.lanHttps.provider)
      : renderServerIngressNginx(ingress),
  );
  const path = "/etc/latex-renderer/ingress-nginx.conf";
  const file = { uid: 0, type: "regular", nlink: 1, parentsVerified: true };
  return {
    ingress,
    rendererGid: 901,
    manualOverride: false,
    service: {
      unit: "latex-renderer-ingress.service",
      verified: true,
      active: true,
      configPath: path,
    },
    config: { ...file, path, contents, mode: 0o640, gid: 901 },
    record: {
      ...file,
      path: "/etc/latex-renderer/ingress-management.json",
      contents: encode(ingress),
      mode: 0o600,
      gid: 0,
    },
  };
}

export const unit = "latex-renderer-ingress.service";
export const fragment = "/etc/systemd/system/" + unit;
export const environment = "/etc/latex-renderer/renderer.env";
export const client = "/etc/latex-renderer/lan-https-client.json";
export const nginx = "/usr/sbin/nginx";
export function execution(...argv: string[]) {
  return [[argv[0], argv, [], 0, 0, 0, 0, 123, 0, 0]];
}

export function online(ingress: typeof custom | typeof lan = custom) {
  const { config, record } = snapshot(ingress);
  const env = [
    "DEPLOYMENT_MODE=standalone",
    "AUTH_MODE=password",
    "PUBLIC_ORIGIN=" + ingress.publicOrigin,
    "RENDERER_PUBLIC_URL=" + ingress.publicOrigin,
    "DATABASE_PATH=/var/lib/latex-renderer/renderer.sqlite3",
    "STORAGE_ROOT=/var/lib/latex-renderer/storage",
    "RENDERER_IMAGE=sha256:" + "a".repeat(64),
    ...Array.from(
      serverIngressReviewEnvironment(ingress),
      ([key, value]) => key + "=" + value,
    ),
    "",
  ].join("\n");
  const files = new Map<string, string | null>([
    [environment, env],
    [config.path, config.contents],
    [record.path, record.contents],
    [
      client,
      "lanHttps" in ingress
        ? JSON.stringify({
            ...ingress.lanHttps,
            role: "client",
            allowedNetworks: ingress.allowedNetworks,
            stateDirectory: "/var/lib/latex-renderer-lan",
            invitationFile: "/var/lib/latex-renderer-lan/invitation.json",
          })
        : null,
    ],
    [
      fragment,
      readFileSync(
        new URL(
          "../../deploy/systemd/latex-renderer-ingress.service",
          import.meta.url,
        ),
        "utf8",
      ),
    ],
  ]);
  const properties: Record<string, unknown> = {
    Id: unit,
    LoadState: "loaded",
    ActiveState: "active",
    SubState: "running",
    FragmentPath: fragment,
    DropInPaths: [],
    Transient: false,
    NeedDaemonReload: false,
    User: "latex-renderer",
    Group: "latex-renderer",
    MainPID: 123,
    ExecStartEx: execution(nginx, "-c", config.path, "-g", "daemon off;"),
    ExecStartPreEx: execution(nginx, "-t", "-c", config.path),
    ExecReloadEx: execution("/bin/kill", "-HUP", "$MAINPID"),
  };
  const slots: InstallationSlot[] = [];
  const io = {
    run(path: string, args: string[]) {
      if (
        path === "/usr/bin/getent" &&
        args.join(" ") === "group latex-renderer"
      )
        return "latex-renderer:x:901:\n";
      if (
        path !== "/usr/bin/busctl" ||
        args[4] !==
          "/org/freedesktop/systemd1/unit/latex_2drenderer_2dingress_2eservice"
      )
        throw new Error("unexpected command");
      return JSON.stringify({ data: properties[args.at(-1) ?? ""] });
    },
    read(slot: InstallationSlot) {
      slots.push(slot);
      const contents = files.get(slot.path);
      if (contents === undefined) throw new Error("unsafe read");
      return Promise.resolve(contents);
    },
  };
  return { io, slots, properties, files, env };
}
