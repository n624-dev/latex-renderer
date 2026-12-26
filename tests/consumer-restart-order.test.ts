import { fixtureCommandTimeout } from "./helpers/fixture-timeout.js";
import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { httpSocketUnit } from "../deploy/scripts/http-services.mjs";

it.skipIf(process.platform === "win32")(
  "accepts a slow fixture command without restarting it",
  () => {
    const result = spawnSync(
      "/bin/sh",
      [
        "-c",
        `exec "$1" -e "setTimeout(() => process.stdout.write('ready'), 5100)"`,
        "sh",
        process.execPath,
      ],
      { encoding: "utf8", timeout: fixtureCommandTimeout },
    );
    expect(result.error).toBeUndefined();
    expect(result.stdout).toBe("ready");
  },
);

describe("consumer dependency restart boundaries (no systemd mutation)", () => {
  it.each([false, true])(
    "watchdog restores the complete consumer set and rejects a stopped gateway: %s",
    async (stuck) => {
      const source = await readFile(
          "deploy/scripts/watch-image-manager-operation.mjs",
          "utf8",
        ),
        list = /const rendererConsumers = (\[[\s\S]*?\]);/.exec(source)?.[1],
        body = /function restoreRendererConsumers\(units\) \{[\s\S]*?\n\}/.exec(
          source,
        )?.[0];
      if (!list || !body)
        throw new Error("Missing watchdog recovery implementation");
      const units = runInNewContext(list) as string[],
        calls: string[][] = [];
      expect(units).toContain("latex-renderer-admin-api.service");
      expect(units.at(-1)).toBe("latex-renderer-standalone-gateway.service");
      const execute = runInNewContext(`(${body})`, {
        httpSocketUnit,
        controlService: (action: string, unit: string) => {
          calls.push([action, httpSocketUnit(unit) ?? unit]);
        },
        httpServiceStatus: (unit: string) => ({
          operational: !(
            stuck && unit === "latex-renderer-standalone-gateway.service"
          ),
        }),
        systemctl: (args: string[]) => {
          calls.push(args);
          return {
            status:
              stuck &&
              args[0] === "is-active" &&
              args.at(-1) === "latex-renderer-standalone-gateway.service"
                ? 3
                : 0,
          };
        },
      }) as (units: string[]) => void;
      if (stuck) expect(() => execute(units)).toThrow("unavailable");
      else execute(units);
      expect(
        calls.filter((args) => args[0] === "start").map((args) => args[1]),
      ).toEqual(units.map((unit) => httpSocketUnit(unit) ?? unit));
      expect(
        calls
          .filter((args) => args[0] === "is-active")
          .map((args) => args.at(-1)),
      ).toEqual(units.filter((unit) => !httpSocketUnit(unit)));
    },
  );
  it.each([true, false])(
    "restores the configured standalone gateway after Internal API: %s",
    async (enabled) => {
      const source = await readFile("deploy/scripts/image-manager.mjs", "utf8"),
        units = /^const runtimeHttpConsumers = [\s\S]*?;$/m.exec(source)?.[0],
        body =
          /async function restartRendererConsumers\([^)]*\) \{[\s\S]*?\n\}/.exec(
            source,
          )?.[0];
      if (!units || !body)
        throw new Error("Missing consumer restart implementation");
      let gateway = enabled,
        internal = true;
      const calls: string[][] = [];
      const runCapture = (_command: string, args: string[]) => {
        calls.push([...args]);
        if (args[0] === "is-enabled" && !enabled)
          return Promise.reject(new Error("disabled"));
        if (
          args[0] === "try-restart" &&
          args.includes("latex-renderer-internal-api.service")
        ) {
          internal = true;
          gateway = false;
        }
        if (
          args[0] === "start" &&
          args.includes("latex-renderer-standalone-gateway.service")
        ) {
          expect(internal).toBe(true);
          gateway = true;
        }
        if (args[0] === "is-active" && !gateway)
          return Promise.reject(new Error("inactive"));
        return Promise.resolve("");
      };
      const execute = runInNewContext(`${units}\n(${body})`, {
        runCapture,
        controlService: (action: string, unit: string) => {
          void runCapture("systemctl", [action, unit]);
        },
      }) as () => Promise<void>;
      await execute();
      expect(gateway).toBe(enabled);
      expect(calls.some((args) => args[0] === "start")).toBe(enabled);
      if (enabled)
        expect(calls.at(-1)).toEqual([
          "is-active",
          "--quiet",
          "latex-renderer-standalone-gateway.service",
        ]);
    },
  );
  it.skipIf(process.platform === "win32").each(["standalone", "cloudflare"])(
    "deployment failure does not falsely certify stopped %s consumers",
    async (mode) => {
      const source = await readFile(
          "deploy/scripts/deploy-production-release.sh",
          "utf8",
        ),
        body = /^restore_services_after_failure\(\) \{[\s\S]*?^\}/m.exec(
          source,
        )?.[0];
      if (!body) throw new Error("Missing deployment restore function");
      const result = spawnSync(
        "/bin/sh",
        [
          "-c",
          `
      gateway=active; deployment_mode=${mode}; web_service=fixture-web
      restore_lan_services() { return 0; } # LAN lifecycle has separate cases below.
      prepare_output_for_release() { [ "$1" = /opt/latex-renderer/current ]; }
      http_control() {
        case "$1" in
          restart) case " $* " in
            *" latex-renderer-standalone-gateway.service "*) gateway=active ;;
            *) gateway=inactive ;;
          esac ;;
          ready) case " $* " in
            *" latex-renderer-standalone-gateway.service "*) [ "$gateway" = active ] || return 1 ;;
          esac ;;
        esac
        return 0
      }
      systemctl() {
        case "$1" in
          restart) gateway=inactive ;;
          start) case " $* " in *" latex-renderer-standalone-gateway.service "*) gateway=active ;; esac ;;
          is-active) [ "$gateway" = active ] || return 1 ;;
        esac
      }
      ${body}
      restore_services_after_failure
      echo "gateway=$gateway"
    `,
        ],
        { encoding: "utf8", timeout: fixtureCommandTimeout },
      );
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain(
        `gateway=${mode === "standalone" ? "active" : "inactive"}`,
      );
      expect(result.stderr).toContain("Local services restored");
    },
  );
  it("gives existing-host recovery the same bounded drain budget as apply", async () => {
    const source = await readFile("deploy/scripts/server-setup.mjs", "utf8"),
      expression = /timeout:\s*([\s\S]*?),\s*maxBuffer:/.exec(source)?.[1];
    if (!expression) throw new Error("Missing prepared host timeout");
    for (const action of ["--recover", "--setup-apply"])
      expect(runInNewContext(expression, { action })).toBe(25 * 60_000);
    expect(runInNewContext(expression, { action: "--inspect" })).toBe(30_000);
  });
});

it.skipIf(process.platform === "win32").each([false, true])(
  "LAN restoration propagates a failed listener even when the caller handles errors: %s",
  async (stuck) => {
    const source = await readFile(
      "deploy/scripts/deploy-production-release.sh",
      "utf8",
    );
    const original = /^restore_lan_services\(\) \{[\s\S]*?^\}/m.exec(
      source,
    )?.[0];
    if (!original) throw new Error("Missing LAN restore function");
    // Substitute only external boundaries: no production path is read/executed.
    const body = original
      .replace(
        "[ -f /etc/latex-renderer/lan-https-client.json ]",
        "[ true = true ]",
      )
      .replace(
        '"$LATEX_RENDERER_DEPLOY_NODE" /opt/latex-renderer/current/deploy/lan-https/cli.mjs',
        "node_fixture",
      );
    const result = spawnSync(
      "/bin/sh",
      [
        "-c",
        `set -eu
 lan_authority_active=false
 node_fixture(){ return 0; }
 systemctl(){ if [ "$1" = is-active ] && [ "$3" = latex-renderer-lan-https.service ] && [ ${stuck} = true ]; then return 1; fi; return 0; }
 ${body}
 if restore_lan_services; then echo restored; else echo failed; fi
 `,
      ],
      { encoding: "utf8", timeout: fixtureCommandTimeout },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe(stuck ? "failed" : "restored");
  },
);

it.skipIf(process.platform === "win32")(
  "restores only a previously active custom-TLS ingress before public checks",
  async () => {
    const source = await readFile(
      "deploy/scripts/deploy-production-release.sh",
      "utf8",
    );
    const body = /^restore_lan_services\(\) \{[\s\S]*?^\}/m.exec(source)?.[0];
    if (!body) throw new Error("Missing ingress restore function");
    expect(source.indexOf("\nrestore_lan_services\n")).toBeLessThan(
      source.indexOf("deployment_checkpoint client-archive-verification"),
    );
    for (const prior of ["true", "false"]) {
      const result = spawnSync(
        "/bin/sh",
        [
          "-eu",
          "-c",
          `
      ingress_was_active=${prior}
      lan_authority_active=false
      systemctl() { printf '%s\n' "$*"; }
      ${body.replace("[ -f /etc/latex-renderer/lan-https-client.json ]", "false")}
      restore_lan_services
    `,
        ],
        { encoding: "utf8", timeout: fixtureCommandTimeout },
      );
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout.trim()).toBe(
        prior === "true"
          ? "restart latex-renderer-ingress.service\nis-active --quiet latex-renderer-ingress.service"
          : "",
      );
    }
  },
);
