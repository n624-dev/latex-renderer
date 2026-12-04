import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { acquireMutationLockForPath } from "../deploy/scripts/mutation-lock.mjs";

it.skipIf(process.platform !== "linux")(
  "locks direct deployment before touching the host and retains the lock during failure recovery",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "deployment-mutation-lock-"));
    const lockPath = join(root, "mutation.lock");
    const held = await acquireMutationLockForPath(lockPath);
    try {
      const driver = await readFile(new URL("../deploy/scripts/deploy-production-release.sh", import.meta.url), "utf8");
      const acquire = driver.indexOf("\n  acquire_direct_mutation_lock\n");
      const secret = driver.indexOf("of=/etc/latex-renderer/secrets/auth-password-pepper");
      const quiesce = driver.indexOf('sh "$source_root/deploy/scripts/quiesce-image-manager.sh"');
      const restore = driver.indexOf("LATEX_RENDERER_RESTORE_LOCK_HELD=1 sh");
      const manager = driver.indexOf("http_control restart latex-renderer-image-manager.service");
      expect(acquire).toBeGreaterThan(0);
      expect(acquire).toBeLessThan(secret);
      expect(acquire).toBeLessThan(quiesce);
      expect(restore).toBeGreaterThan(quiesce);
      expect(manager).toBeGreaterThan(restore);
      const functionBody = (name: string) => {
        const start = driver.indexOf(`${name}() {`);
        expect(start).toBeGreaterThan(0);
        return driver.slice(start, driver.indexOf("\n}\n", start) + 2);
      };
      const acquireLock = functionBody("acquire_direct_mutation_lock")
        .replace("/usr/local/bin/node", "prepare_lock")
        .replace("/run/latex-renderer/mutation.lock", '"$lock_path"');
      const run = () => spawnSync("sh", ["-eu", "-c", `
        prepare_lock() { :; }
        deployment_report_failure() { :; }
        restore_services_after_failure() {
          probe_status=0
          /usr/bin/flock --exclusive --nonblock --conflict-exit-code 75 "$lock_path" true 9<&- || probe_status=$?
          [ "$probe_status" -eq 75 ]
          echo "recovered with lock held"
        }
        direct_mutation_lock=false
        deployment_quiesced=false
        deployment_finished=false
        gateway_runtime_config= admin_local_root= client_smoke_root= mcpb_verify_root= temporary_root=
        ${acquireLock}
        ${functionBody("cleanup")}
        trap cleanup EXIT
        acquire_direct_mutation_lock
        echo "quiesced and switched current"
        deployment_quiesced=true
        exit 78
      `], { env: { ...process.env, lock_path: lockPath }, encoding: "utf8", timeout: 5000 });
      const busy = run();
      expect(busy.status, busy.stderr).toBe(75);
      expect(busy.stdout).toBe("");
      await held.release();
      const failed = run();
      expect(failed.status, failed.stderr).toBe(78);
      expect(failed.stdout).toBe("quiesced and switched current\nrecovered with lock held\n");
      const released = await acquireMutationLockForPath(lockPath);
      await released.release();
    } finally {
      await held.release();
      await rm(root, { recursive: true, force: true });
    }
  },
);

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
