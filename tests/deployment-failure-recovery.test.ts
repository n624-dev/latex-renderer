import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  acquireMutationLockForPath,
  prepareRuntimeMutationLockForPath,
} from "../deploy/scripts/mutation-lock.mjs";

it.skipIf(process.platform !== "linux").each([false, true])(
  "locks direct deployment through failure recovery (separate legacy inode: %s)",
  async (legacy) => {
    const root = await mkdtemp(join(tmpdir(), "deployment-mutation-lock-"));
    const directory = join(root, "protected");
    const owner = await stat(root);
    const paths = {
      directory,
      socketDirectory: join(root, "compat"),
      rootUid: owner.uid,
      gid: owner.gid,
    };
    const lockPath = join(directory, "mutation.lock");
    const legacyPath = legacy ? join(paths.socketDirectory, "mutation.lock") : "";
    if (legacy) {
      await mkdir(paths.socketDirectory, { mode: 0o770 });
      await writeFile(legacyPath, "", { mode: 0o660 });
    }
    await prepareRuntimeMutationLockForPath(directory, paths);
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
      expect(functionBody("acquire_direct_mutation_lock")).toContain("direct-mutation-lock.mjs");
      const lockModule = new URL("../deploy/scripts/direct-mutation-lock.mjs", import.meta.url);
      const run = () => spawnSync(process.execPath, ["--input-type=module", "-e", `
        import { runWithDirectMutationLocks } from ${JSON.stringify(lockModule.href)};
        process.exitCode = await runWithDirectMutationLocks('/bin/sh', ['-eu', '-c', process.argv[2]], ${JSON.stringify(paths)});
      `, process.execPath, `
        deployment_report_failure() { :; }
        restore_services_after_failure() {
          for path in "$lock_path" "$legacy_path"; do
            [ -n "$path" ] || continue
            probe_status=0
            /usr/bin/flock --exclusive --nonblock --conflict-exit-code 75 "$path" true 8<&- 9<&- || probe_status=$?
            [ "$probe_status" -eq 75 ]
          done
          echo "recovered with lock held"
        }
        direct_mutation_lock=true
        deployment_quiesced=false
        deployment_finished=false
        gateway_runtime_config= admin_local_root= client_smoke_root= mcpb_verify_root= temporary_root=
        ${functionBody("cleanup")}
        trap cleanup EXIT
        guard_fixture() {
          /bin/sh -ec 'test ! -e /proc/self/fd/8 && test ! -e /proc/self/fd/9'
        }
        sync_user= tool_guard= build_root= source_root=
        ${functionBody("run_deployment_pnpm").replace("/usr/bin/python3", "guard_fixture")}
        run_deployment_pnpm install --frozen-lockfile
        echo "quiesced and switched current"
        deployment_quiesced=true
        exit 78
      `], { env: { ...process.env, lock_path: lockPath, legacy_path: legacyPath }, encoding: "utf8", timeout: 5000 });
      const busy = run();
      expect(busy.status, busy.stderr).toBe(75);
      expect(busy.stdout).toBe("");
      await held.release();
      const failed = run();
      expect(failed.status, failed.stderr).toBe(78);
      expect(failed.stdout).toBe("quiesced and switched current\nrecovered with lock held\n");
      for (const path of [lockPath, legacyPath].filter(Boolean)) {
        const released = await acquireMutationLockForPath(path);
        await released.release();
      }
    } finally {
      await held.release();
      await rm(root, { recursive: true, force: true });
    }
  },
);

it.skipIf(process.platform === "win32").each([false, true])(
  "restores the compact Gateway and reopens the Worker only with its quota units loaded (installation failure: %s)",
  async (failInstall) => {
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
      const outputPreparation =
        /^prepare_output_for_release\(\) \{[\s\S]*?^\}/m.exec(driver)?.[0];
      if (!outputPreparation)
        throw new Error("Missing deployment output preparation");
      const outputScript = join(
        root,
        "deploy/scripts/prepare-renderer-output.mjs",
      );
      const unitDirectory = join(root, "deploy/systemd");
      const outputUnits = [
        "latex-renderer-output.service",
        "latex-renderer-output-quota.socket",
        "latex-renderer-output-quota@.service",
      ];
      await mkdir(join(root, "deploy/scripts"), { recursive: true });
      await mkdir(unitDirectory);
      await writeFile(outputScript, "");
      await Promise.all(
        outputUnits.map((unit) => writeFile(join(unitDirectory, unit), "")),
      );
      const fixture = join(root, "control.mjs");
      await writeFile(
        fixture,
        `
      import { readFileSync, writeFileSync, existsSync } from "node:fs";
      import { basename } from "node:path";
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
      if (kind === "output") {
        if (action !== process.env.output_script || units.length || state["latex-renderer-worker.service"] !== false || state["latex-renderer-worker.socket"] !== false) throw Error("Worker and its listener must be stopped before restoring active output settings");
        state.outputPrepared = true;
      }
      if (kind === "install") {
        if (!state.outputPrepared || units.at(-1) !== "/etc/systemd/system/") throw Error("Unexpected output unit installation");
        for (const path of [action, ...units.slice(0, -1)]) {
          const unit = basename(path);
          if (!existsSync(path) || (process.env.fail_install === "true" && unit.endsWith(".socket"))) throw Error("Cannot install output unit");
          state[unit] = true;
        }
      }
      if (kind === "systemctl" && action === "daemon-reload") {
        if (!${JSON.stringify(outputUnits)}.every((unit) => state[unit])) throw Error("Output units must be installed before reload");
        state.outputUnitsLoaded = true;
      }
      for (const unit of units) {
        if (kind === "systemctl") run(action, unit);
        else if (kind !== "http") continue;
        else if (action === "prepare") continue;
        else if (action === "ready") {
          if (!httpServiceStatus(unit, { run }).operational) throw Error("Not ready");
        } else {
          if (action === "restart" && unit === "latex-renderer-worker.service")
            state.outputUnitsReadyOnRestart = Boolean(state.outputUnitsLoaded);
          controlService(action, unit, { run, enabled: true });
        }
      }
      writeFileSync(path, JSON.stringify(state));
    `,
      );
      const env = {
        ...process.env,
        node_binary: process.execPath,
        active_release: root,
        output_script: outputScript,
        fail_install: String(failInstall),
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
      prepare_output() { "$node_binary" "$fixture" output "$@"; }
      install() {
        [ "$1 $2 $3 $4 $5 $6" = '-o root -g root -m 0644' ] || return 1
        shift 6
        "$node_binary" "$fixture" install "$@"
      }
      restore_lan_services() { return 0; }
      deployment_mode=standalone
      web_service=latex-renderer-web.service
      ${outputPreparation.replace("\"$LATEX_RENDERER_DEPLOY_NODE\"", "prepare_output")}
      ${driver
        .slice(start, end)
        .replace(
          "prepare_output_for_release /opt/latex-renderer/current",
          'prepare_output_for_release "$active_release"',
        )}
      restore_services_after_failure
      [ "$recovery_failed" = "$fail_install" ]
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
      expect(state.outputPrepared).toBe(true);
      expect(state.outputUnitsLoaded ?? false).toBe(!failInstall);
      expect(state.outputUnitsReadyOnRestart).toBe(failInstall ? undefined : true);
      expect(state["latex-renderer-worker.socket"]).toBe(!failInstall);
      expect(state["latex-renderer-worker.service"]).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
