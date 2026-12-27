import assert from "node:assert/strict";
import {
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { acquireInheritedMutationLockForPath } from "../../deploy/scripts/inherited-mutation-lock.mjs";
import { runRestore } from "../../deploy/scripts/server-restore.mjs";
import { terminalSetupText } from "../../deploy/scripts/setup-messages.mjs";
import {
  restoreCommand,
  restoreMenu,
} from "../../deploy/scripts/restore-command.mjs";
import {
  restoreCondition,
  restoreServices,
} from "../../deploy/scripts/restore-host.mjs";

const [root, scenario, name, approval, version] = process.argv.slice(2);
const data = join(root, "data");
const release = JSON.parse(
  readFileSync(join(root, ".latex-renderer-release.json"), "utf8"),
);
const marker = join(root, "stopped");
const host = {
  data,
  identity: join(root, "identity"),
  state: join(root, "state"),
  backups: join(root, "backups"),
  version: Number(version),
  release,
  reserve: 0,
  lock: () => acquireInheritedMutationLockForPath(join(root, "lock")),
  preflight() {},
  units: ["writer"],
  active: () => ["writer"],
  stop() {
    writeFileSync(marker, "stopped");
  },
  assertStopped() {
    assert.ok(existsSync(marker));
  },
  resume(units) {
    assert.deepEqual(units, ["writer"]);
    writeFileSync(marker, "resumed");
  },
  prepare(_database, storage) {
    const manifest = JSON.parse(
      readFileSync(join(storage, "..", "manifest.json"), "utf8"),
    );
    assert.equal(existsSync(join(storage, "fonts")), !!manifest.fonts?.length);
  },
  step(step) {
    if (scenario === step) process.kill(process.pid, "SIGKILL");
    if (step === "install:storage/fonts" && scenario === "corruptFont") {
      const fonts = join(data, "storage/fonts");
      writeFileSync(join(fonts, readdirSync(fonts)[0]), "damaged");
    }
    if (
      step === "install:storage/jobs" &&
      (scenario.startsWith("undo:") ||
        scenario.startsWith("reject:") ||
        scenario === "rolledBack" ||
        scenario === "corruptInstalled")
    ) {
      writeFileSync(join(data, "renderer.sqlite3"), "damaged");
    }
  },
};
const preview = { action: "preview", name },
  apply = { action: "apply", name, approval };
const print = (value) => process.stdout.write(JSON.stringify(value));
switch (scenario) {
  case "bounded": {
    const limits = new DatabaseSync(":memory:");
    limits.exec("PRAGMA hard_heap_limit=16777216");
    print(await runRestore(host, preview));
    limits.close();
    break;
  }
  case "preview":
    print(await runRestore(host, preview));
    break;
  case "recover":
    print(await runRestore(host, { action: "recover" }));
    break;
  case "fontSpace": {
    host.free = () => {
      const manifest = join(host.state + ".stage", "manifest.json");
      if (!existsSync(manifest)) return 2n ** 50n;
      const { database, projectSources, projectFinalArtifacts } = JSON.parse(
        readFileSync(manifest, "utf8"),
      );
      // Enough for the DB, WAL and all non-font entries.
      const live =
        statSync(join(data, "renderer.sqlite3")).size +
        statSync(join(data, "renderer.sqlite3-wal")).size;
      return BigInt(
        2 * live +
          database.size +
          [...projectSources.sources, ...projectFinalArtifacts].reduce(
            (n, file) => n + file.size + 24576,
            0,
          ),
      );
    };
    await assert.rejects(runRestore(host, preview), { code: "RESTORE_SPACE" });
    break;
  }
  case "space":
    host.free = () => 0n;
    await assert.rejects(runRestore(host, preview), { code: "RESTORE_SPACE" });
    break;
  case "version":
    host.release.version = "0.0.0";
    await assert.rejects(runRestore(host, preview), {
      code: "RESTORE_VERSION",
    });
    break;
  case "schema":
    host.version--;
    await assert.rejects(runRestore(host, preview), {
      code: "RESTORE_VERSION",
    });
    break;
  case "invalid":
    await assert.rejects(runRestore(host, preview));
    break;
  case "stale":
    await assert.rejects(runRestore(host, apply), { code: "RESTORE_CHANGED" });
    break;
  case "corruptFont":
  case "corruptInstalled":
    await assert.rejects(runRestore(host, apply));
    break;
  case "concurrent":
    host.stop = async () => {
      await assert.rejects(runRestore(host, apply), {
        code: "MUTATION_LOCK_BUSY",
      });
      writeFileSync(marker, "stopped");
    };
    print(await runRestore(host, apply));
    break;
  case "changedDuringStop":
    host.stop = () => {
      writeFileSync(marker, "stopped");
      writeFileSync(join(data, "storage/sources/current"), "late change");
    };
    await assert.rejects(runRestore(host, apply), { code: "RESTORE_CHANGED" });
    assert.equal(readFileSync(marker, "utf8"), "resumed");
    break;
  case "resumeFailure":
    host.resume = () => {
      throw new Error("resume failed");
    };
    await assert.rejects(runRestore(host, apply), /resume failed/);
    await assert.rejects(runRestore(host, apply), { code: "RESTORE_RECOVER" });
    break;
  case "serviceFailure":
  case "services": {
    let fail = scenario === "serviceFailure";
    let backupRunning = false;
    const restarting = join(host.state, "resume.json");
    const receipt = join(host.state, "last.json");
    let gated = false;
    const original = [
      "latex-renderer-worker.socket",
      "latex-renderer-api.service",
      "latex-renderer-backup.timer",
    ];
    const active = new Set(original);
    const services = restoreServices(
      (verb, ...args) => {
        const unit = args.at(-1);
        if (verb === "show") {
          if (backupRunning && unit === "latex-renderer-backup.service")
            return "ActiveState=active";
          if (
            fail &&
            unit === "latex-renderer-api.service" &&
            existsSync(restarting)
          )
            return "ActiveState=inactive\nJob=9";
          return "ActiveState=" + (active.has(unit) ? "active" : "inactive");
        }
        if (verb === "stop") {
          assert.ok(gated);
          active.delete(unit);
        }
        if (verb === "start") {
          assert.ok(gated);
          assert.match(restoreCondition(unit), /pending\.json/);
          assert.doesNotMatch(restoreCondition(unit), /resume\.json/);
          if (scenario === "serviceFailure") assert.ok(existsSync(restarting));
          // A queued job does not prove that the service started.
          if (!fail || unit !== "latex-renderer-api.service") active.add(unit);
        }
        return "";
      },
      (enabled) => {
        if (!enabled && scenario === "serviceFailure") {
          assert.ok(existsSync(receipt));
          assert.ok(!existsSync(restarting));
        }
        gated = enabled;
      },
    );
    for (const task of [
      "backup",
      "backup-verify",
      "cleanup",
      "audit-export",
      "worker-reconcile",
      "update-refresh",
      "backup-control@",
    ]) {
      const condition = restoreCondition("latex-renderer-" + task + ".service");
      for (const journal of ["pending", "resume"])
        assert.ok(
          condition.includes(
            "ConditionPathExists=!/var/lib/latex-renderer-restore/" +
              journal +
              ".json\n",
          ),
        );
    }
    if (fail) {
      Object.assign(host, services);
      const output = [];
      const write = (line) => output.push(JSON.parse(line));
      assert.equal(
        await restoreCommand(
          ["apply", name, "--approval", approval],
          write,
          host,
        ),
        1,
      );
      assert.equal(output[0].code, "RESTORE_RECOVER");
      assert.match(output[0].message, /sudo n624-latex server restore recover/);
      assert.ok(existsSync(restarting) && gated && !existsSync(receipt));
      assert.ok(active.has("latex-renderer-backup.timer"));
      assert.ok(!active.has("latex-renderer-api.service"));
      await assert.rejects(runRestore(host, preview), {
        code: "RESTORE_RECOVER",
      });
      host.preflight = () =>
        assert.fail("Recovery must not depend on archive availability");
      fail = false;
      backupRunning = true;
      assert.equal(await restoreCommand(["recover"], write, host), 1);
      assert.match(
        output.at(-1).message,
        /sudo n624-latex server restore recover/,
      );
      assert.ok(
        existsSync(restarting) &&
          gated &&
          !active.has("latex-renderer-api.service"),
      );
      backupRunning = false;
      assert.equal(await restoreCommand(["recover"], write, host), 0);
      assert.equal(output.at(-1).phase, "committed");
      assert.equal(
        (await runRestore(host, { action: "recover" })).phase,
        "idle",
      );
    } else {
      const prior = services.active();
      await services.stop();
      assert.equal(active.size, 0);
      await services.resume(prior);
      assert.ok(gated);
      await services.complete();
    }
    assert.ok(!gated);
    assert.deepEqual(active, new Set(original));
    break;
  }
  case "busy": {
    const active = new Set([
      "latex-renderer-worker.socket",
      "latex-renderer-backup.timer",
    ]);
    const run = (verb, ...args) => {
      const unit = args.at(-1);
      if (verb === "show")
        return (
          "ActiveState=" +
          (active.has(unit) ? "active" : "inactive") +
          "\nJob=" +
          (unit === "latex-renderer-backup.service" ? "9" : "0")
        );
      throw new Error("Unexpected " + verb);
    };
    const services = restoreServices(run, () => {
      throw new Error("Unexpected guard");
    });
    assert.throws(() => services.available(), { code: "RESTORE_BUSY" });
    active.add("latex-renderer-backup.service");
    assert.throws(() => services.available(), { code: "RESTORE_BUSY" });
    break;
  }
  case "cli":
  case "menu": {
    const lines = [];
    const write = (line) => lines.push(line);
    if (scenario === "cli") {
      assert.equal(await restoreCommand(["preview", name], write, host), 0);
      const plan = JSON.parse(lines[0]);
      assert.equal(plan.approval, approval);
      assert.ok(
        plan.warning.includes(
          terminalSetupText(plan.restoreFonts ? "replaceFonts" : "keepFonts"),
        ),
      );
      assert.equal(await restoreCommand(["apply", name], write, host), 1);
      assert.ok(!existsSync(marker));
      assert.equal(
        await restoreCommand(
          ["apply", name, "--approval", approval],
          write,
          host,
        ),
        0,
      );
    } else {
      for (const confirm of ["", approval]) {
        const answers = [name, confirm];
        const result = await restoreMenu(
          { ask: () => answers.shift(), print: write },
          host,
        );
        assert.equal(result.applied, Boolean(confirm));
        if (!confirm) assert.ok(!existsSync(marker));
      }
      assert.equal(JSON.parse(lines[0]).approval, approval);
    }
    break;
  }
  default:
    print(await runRestore(host, apply));
}
