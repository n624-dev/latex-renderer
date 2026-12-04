import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ingressDigest } from "../deploy/scripts/managed-ingress-state.mjs";

it.skipIf(process.platform === "win32")(
  "restores compact Gateway through activation before a later recovery acknowledgement",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "failure-recovery-"));
    try {
      const driver = await readFile(
        new URL(
          "../deploy/scripts/deploy-production-release.sh",
          import.meta.url,
        ),
        "utf8",
      );
      const start = driver.indexOf("restore_services_after_failure() {");
      const end = driver.indexOf("\ncleanup() {", start);
      expect(start).toBeGreaterThan(0);
      expect(end).toBeGreaterThan(start);
      const fixture = join(root, "control.mjs");
      await writeFile(
        fixture,
        `
      import { readFileSync, writeFileSync, existsSync } from "node:fs";
      import { controlService, httpServiceStatus } from ${JSON.stringify(new URL("../deploy/scripts/http-services.mjs", import.meta.url).href)};
      const path = process.env.fixture_state;
      const state = existsSync(path) ? JSON.parse(readFileSync(path)) : {};
      const run = (action, ...args) => {
        const unit = args.at(-1);
        if (action === "show") return ["LoadState=loaded", "Result=success", "UnitFileState=enabled", "MainPID=0", "ActiveState=" + (state[unit] ? "active" : "inactive"), "SubState=" + (state[unit] ? (unit.endsWith(".socket") ? "listening" : "running") : "dead")].join("\\n");
        if (action === "start") {
          if (unit.endsWith(".socket") && state[unit.replace(/\\.socket$/, ".service")]) throw Error("Legacy process owns the port");
          state[unit] = true;
        } else if (action === "stop") state[unit] = false;
        return "";
      };
      const [kind, action, ...units] = process.argv.slice(2);
      for (const unit of units) {
        if (kind === "systemctl") run(action, unit);
        else if (action === "prepare") continue;
        else if (action === "ready") {
          if (!httpServiceStatus(unit, { run }).operational) throw Error("Not ready");
        } else controlService(action, unit, { run, enabled: true });
      }
      writeFileSync(path, JSON.stringify(state));
    `,
      );
      const env = {
        ...process.env,
        node_binary: process.execPath,
        fixture,
        fixture_state: join(root, "state.json"),
      };
      execFileSync(
        "bash",
        [
          "-eu",
          "-c",
          `
      systemctl() { "$node_binary" "$fixture" systemctl "$@"; }
      http_control() { "$node_binary" "$fixture" http "$@"; }
      restore_lan_services() { return 0; }
      deployment_mode=standalone
      web_service=latex-renderer-web.service
      ${driver.slice(start, end)}
      restore_services_after_failure
      [ "$recovery_failed" = false ]
      http_control start latex-renderer-standalone-gateway.service
    `,
        ],
        { env, stdio: "pipe", timeout: 20000 },
      );
      const state: Record<string, boolean> = JSON.parse(
        await readFile(env.fixture_state, "utf8"),
      ) as Record<string, boolean>;
      expect(state["latex-renderer-standalone-gateway.socket"]).toBe(true);
      expect(state["latex-renderer-standalone-gateway.service"]).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

it.skipIf(process.platform === "win32").each([0, 1])(
  "recovers a killed migration child before recording update success (recovery exit %s)",
  async (recoveryExit) => {
    const driver = await readFile(new URL("../deploy/scripts/deploy-production-release.sh", import.meta.url), "utf8");
    const call = / {2}deployment_checkpoint managed-nginx-ingress\n([\s\S]*?)\nfi\n\ndeployment_finished=true/.exec(driver)?.[1];
    if (!call) throw new Error("Missing deployment migration and recovery sequence");
    const result = spawnSync("/bin/sh", ["-eu", "-c", `
      managed_ingress_update() {
        if [ "$#" = 0 ]; then
          /bin/sh -c 'kill -KILL "$$"'
        else
          [ "$1" = --recover ]
          echo restored-probe
          return ${recoveryExit}
        fi
      }
      ${call}
      echo completed
    `], { encoding: "utf8", timeout: 2000 });
    expect(result.status).toBe(recoveryExit);
    expect(result.stdout).toContain("restored-probe");
    expect(result.stdout.includes("completed")).toBe(recoveryExit === 0);
  },
);

it.skipIf(process.platform === "win32").each([
  { lan: true, restored: false },
  { lan: false, restored: false },
  { lan: true, restored: true },
  { lan: false, restored: true },
  { lan: false, restored: true, restartFails: true },
])(
  "checks the predecessor before cleanup restarts ingress ($lan, $restored, $restartFails)",
  async ({ lan, restored, restartFails = false }) => {
    const root = await mkdtemp(join(tmpdir(), "failed-ingress-recovery-"));
    try {
      const driver = await readFile(
        new URL(
          "../deploy/scripts/deploy-production-release.sh",
          import.meta.url,
        ),
        "utf8",
      );
      const migration =
        / {2}deployment_checkpoint managed-nginx-ingress\n([\s\S]*?)\nfi\n\ndeployment_finished=true/.exec(
          driver,
        )?.[1];
      if (!migration)
        throw new Error("Missing deployment migration and recovery sequence");
      const restoreAndCleanup = driver
        .slice(
          driver.indexOf("restore_lan_services() {"),
          driver.indexOf("\nenvironment_file="),
        )
        .replace(
          "[ -f /etc/latex-renderer/lan-https-client.json ]",
          lan ? "true" : "false",
        )
        .replace(
          "/usr/local/bin/node /opt/latex-renderer/current/deploy/lan-https/cli.mjs",
          "lan_check",
        );
      const path = join(root, "ingress.conf");
      const predecessor = "predecessor bytes";
      const candidate = "unverified candidate bytes";
      await writeFile(path, restored ? predecessor : candidate, {
        mode: 0o640,
      });
      await writeFile(
        path + ".update-pending",
        `${ingressDigest(predecessor)}\n${ingressDigest(candidate)}\n`,
        { mode: 0o600 },
      );
      const guard = new URL(
        "../deploy/scripts/managed-ingress-state.mjs",
        import.meta.url,
      );
      const result = spawnSync(
        "/bin/sh",
        [
          "-eu",
          "-c",
          `
        deployment_quiesced=true
        deployment_finished=false
        deployment_mode=standalone
        ingress_was_active=true
        lan_authority_active=false
        web_service=latex-renderer-web.service
        temporary_root=
        admin_local_root=
        client_smoke_root=
        mcpb_verify_root=
        gateway_runtime_config=
        rm() { :; }
        deployment_report_failure() { :; }
        lan_check() { :; }
        systemctl() {
          case "$*" in *latex-renderer-ingress.service*) printf '%s\n' "$*" >&2 ;; esac
          if [ "$1" = restart ] && [ "$2" = latex-renderer-ingress.service ]; then
            [ ${restartFails} = false ] || return 1
          fi
        }
        exec 3>&2
        http_control() { printf '%s\n' "$*" >&3; }
        node_binary=$1
        guard=$2
        fixture=$3
        ${restoreAndCleanup}
        assert_managed_ingress_restored() {
          "$node_binary" --input-type=module -e 'const { assertManagedIngressRestored } = await import(process.argv[1]); await assertManagedIngressRestored(process.argv[2]);' "$guard" "$fixture"
        }
        managed_ingress_update() {
          if [ "$#" -gt 0 ]; then
            echo "${restored ? "CERT_HAS_EXPIRED" : "ENOSPC"}" >&2
          fi
          return 1
        }
        ${migration}
      `,
          "fixture",
          process.execPath,
          guard.href,
          path,
        ],
        { encoding: "utf8", timeout: 5000 },
      );
      expect(result.status, result.stderr).toBe(1);
      expect(result.stderr).toContain("restart latex-renderer-worker.service");
      expect(result.stderr).toContain("restart latex-renderer-api.service");
      expect(result.stderr).toContain(
        "ready latex-renderer-standalone-gateway.service",
      );
      if (restored) {
        expect(result.stderr).toContain(
          lan
            ? "restart latex-renderer-ingress.service latex-renderer-lan-https.service"
            : "restart latex-renderer-ingress.service",
        );
        expect(result.stderr).not.toContain(
          "stop latex-renderer-lan-https.service",
        );
        expect(result.stderr.includes("\nstop latex-renderer-ingress.service\n"))
          .toBe(restartFails);
      } else {
        expect(result.stderr).toContain("ENOSPC");
        expect(result.stderr).toContain(
          "stop latex-renderer-lan-https.service latex-renderer-ingress.service",
        );
        expect(result.stderr).not.toMatch(
          /^(start|restart).*latex-renderer-ingress\.service/m,
        );
        expect(await readFile(path, "utf8")).toBe(candidate);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
