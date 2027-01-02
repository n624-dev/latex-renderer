import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import {
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import {
  acquireInheritedMutationLockForPath,
  inheritedMutationStdio,
} from "../../deploy/scripts/inherited-mutation-lock.mjs";
import { runRestore } from "../../deploy/scripts/server-restore.mjs";
import {
  terminalSetupText,
  terminalSetupLocale,
} from "../../deploy/scripts/setup-messages.mjs";
import {
  restoreCommand,
  restoreMenu,
} from "../../deploy/scripts/restore-command.mjs";
import {
  requireRestoreJournalsIdle,
  requireUpdateIdle,
  restoreAuthentication,
  restoreCondition,
  restoreServices,
} from "../../deploy/scripts/restore-host.mjs";

const [root, scenario, name, approval, version] = process.argv.slice(2);
const recovering = scenario === "recover" || scenario.startsWith("recover:");
const data = join(root, "data");
const release = JSON.parse(
  readFileSync(join(root, ".latex-renderer-release.json"), "utf8"),
);
const marker = join(root, "stopped");
// Redirect the production admission checks into this child's private tree.
// Retain real modes, identities, symlinks and the exact failed lstat path.
const config = "/etc/latex-renderer";
const transaction = config + "/installation-transaction";
const local = (path) => join(root, "host", path);
const { lstat, realpath } = fs;
const reads = [];
let uncertain;
await fs.mkdir(local(config), { recursive: true, mode: 0o700 });
fs.lstat = async (path, ...args) => {
  if (
    typeof path !== "string" ||
    !(
      path === "/etc" ||
      path.startsWith(config) ||
      path.startsWith("/opt/latex-renderer/updater/") ||
      path === "/var/lib/latex-renderer-update-recovery/operation.json"
    )
  )
    return lstat(path, ...args);
  assert.equal(inheritedMutationStdio([]).length, 1);
  if (uncertain && path === transaction + "/ingress-reload.json")
    throw Object.assign(new Error("private evidence"), {
      code: uncertain,
      syscall: "lstat",
      path: path + ".other",
    });
  try {
    const info = await lstat(local(path), ...args);
    return Object.assign(info, { uid: 0, gid: 0 });
  } catch (error) {
    error.path = path;
    throw error;
  }
};
fs.realpath = async (path, ...args) => {
  if (path === "/etc" || String(path).startsWith(config)) {
    const resolved = await realpath(local(path));
    return resolved === local(path) ? path : resolved;
  }
  return realpath(path, ...args);
};
for (const method of ["open", "readFile"]) {
  const original = fs[method];
  fs[method] = async (path, ...args) => {
    if (String(path).startsWith(transaction + "/")) {
      reads.push(path);
      assert.fail("Unexpected transaction read");
    }
    return original(path, ...args);
  };
}
syncBuiltinESMExports();
const settings = [
  "PUBLIC_ORIGIN=https://renderer.example.test",
  "RENDERER_PUBLIC_URL=https://renderer.example.test",
  "DEPLOYMENT_MODE=standalone",
  "AUTH_BACKEND=native",
  "AUTH_PASSWORD_ENABLED=true",
  "AUTH_OIDC_ENABLED=true",
  "OIDC_ISSUER=https://issuer.example.test",
  "OIDC_CLIENT_ID=fixture",
].join("\n");
const pepperPath = "/etc/latex-renderer/secrets/auth-password-pepper";
const oidcPath = "/etc/latex-renderer/secrets/oidc-client-secret";
const credentials = new Map([
  [pepperPath, Buffer.alloc(32, 0xff)],
  [oidcPath, Buffer.from("fixture-oidc-secret\n")],
]);
let environment = settings;
const host = {
  data,
  identity: join(root, "identity"),
  state: join(root, "state"),
  backups: join(root, "backups"),
  version: Number(version),
  release,
  reserve: 0,
  lock: () => acquireInheritedMutationLockForPath(join(root, "lock")),
  preflight: requireUpdateIdle,
  checkJournals: requireRestoreJournalsIdle,
  readAuthentication: () =>
    restoreAuthentication(environment, (path) => credentials.get(path)),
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
    if (recovering) {
      if (scenario === "recover:" + step) process.kill(process.pid, "SIGKILL");
      return;
    }
    if (scenario === "commitFull" && step === "verified") {
      // The volume stays full through the attempt to journal the rollback.
      const open = fs.open;
      fs.open = async (path, ...args) => {
        if (path.startsWith(join(host.state, "pending.json.part-")))
          throw Object.assign(new Error("Journal full"), { code: "ENOSPC" });
        return open(path, ...args);
      };
      syncBuiltinESMExports();
    }
    if (scenario === "ownerLost") {
      assert.notEqual(step, "switching");
      if (step === "staged") {
        const db = new DatabaseSync(
          join(host.state + ".stage", "renderer.sqlite3"),
        );
        db.exec("DELETE FROM local_credentials");
        db.close();
      }
    }
    if (step === "previewed" && scenario === "authBeforeStop")
      credentials.set(pepperPath, Buffer.alloc(32, 0xfe));
    if (step === "staged" && scenario === "authAfterStage")
      credentials.set(oidcPath, Buffer.from("changed-oidc-secret"));
    if (step === "staged" && scenario === "authMissingAfterStage")
      credentials.delete(pepperPath);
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
switch (recovering ? "recover" : scenario) {
  case "admission": {
    const acquire = host.lock;
    const directory = local(transaction);
    await fs.mkdir(directory, { mode: 0o700 });
    const step = host.step;
    host.step = () => assert.fail("Created scratch before admission");
    for (const file of [
      "journal.json",
      "journal.json.server-setup-tmp",
      "ingress-reload.json",
      "ingress-reload.json.server-setup-tmp",
    ]) {
      const path = join(directory, file);
      let inode;
      host.lock = async () => {
        const lock = await acquire();
        writeFileSync(path, "private transaction", { mode: 0o600 });
        inode = statSync(path).ino;
        return lock;
      };
      const lines = [];
      assert.equal(
        await restoreCommand(
          ["preview", name],
          (line) => lines.push(line),
          host,
        ),
        1,
      );
      assert.deepEqual(JSON.parse(lines[0]), {
        code: "RESTORE_BUSY",
        message: terminalSetupText("restoreBusy"),
      });
      assert.equal(statSync(path).ino, inode);
      assert.equal(readFileSync(path, "utf8"), "private transaction");
      assert.ok(!existsSync(host.state + ".stage"));
      await fs.unlink(path);
    }
    host.lock = acquire;
    for (uncertain of ["EACCES", "ENOENT"])
      await assert.rejects(runRestore(host, preview), {
        code: "RESTORE_BUSY",
        message: "RESTORE_BUSY",
      });
    uncertain = undefined;
    await fs.chmod(directory, 0o750);
    await assert.rejects(runRestore(host, preview), { code: "RESTORE_BUSY" });
    assert.equal(statSync(directory).mode & 0o777, 0o750);
    await fs.chmod(directory, 0o700);
    const link = join(directory, "ingress-reload.json.server-setup-tmp");
    await fs.symlink("missing", link);
    await assert.rejects(runRestore(host, preview), { code: "RESTORE_BUSY" });
    assert.equal(await fs.readlink(link), "missing");
    await fs.unlink(link);
    for (const path of [
      config + "/authentication-transaction/journal.json",
      "/var/lib/latex-renderer-update-recovery/operation.json",
      "/opt/latex-renderer/updater/host-policy-pending.json",
    ]) {
      await fs.mkdir(join(local(path), ".."), { recursive: true });
      writeFileSync(local(path), "pending");
      await assert.rejects(runRestore(host, preview), { code: "RESTORE_BUSY" });
      assert.equal(readFileSync(local(path), "utf8"), "pending");
      await fs.unlink(local(path));
    }
    // Evidence can change while preflight is checking the archive settings.
    const staged = join(directory, "journal.json.server-setup-tmp");
    host.preflight = async () => {
      await requireUpdateIdle();
      writeFileSync(staged, "pending", { mode: 0o600 });
    };
    await assert.rejects(runRestore(host, preview), { code: "RESTORE_BUSY" });
    assert.equal(readFileSync(staged, "utf8"), "pending");
    await fs.unlink(staged);
    host.preflight = requireUpdateIdle;
    host.step = step;
    assert.ok(!existsSync(marker) && !existsSync(host.state));
    print(await runRestore(host, preview));
    break;
  }
  case "late": {
    const directory = local(transaction);
    await fs.mkdir(directory, { mode: 0o700 });
    const path = join(directory, "ingress-reload.json");
    const active = host.active;
    host.active = () => {
      writeFileSync(path, "private transaction", { mode: 0o600 });
      return active();
    };
    const answers = [name, name];
    const lines = [];
    const result = await restoreMenu(
      {
        ask: () => answers.shift(),
        print: (line) => lines.push(line),
      },
      host,
    );
    assert.equal(result.applied, false);
    assert.equal(lines.at(-1), terminalSetupText("restoreBusy"));
    assert.equal(readFileSync(path, "utf8"), "private transaction");
    assert.ok(!existsSync(marker) && !existsSync(host.state));
    assert.ok(!existsSync(host.state + ".stage"));
    await (await host.lock()).release();
    break;
  }
  case "conflict":
    await assert.rejects(runRestore(host, { action: "recover" }), {
      code: "RESTORE_BUSY",
    });
    await (await host.lock()).release();
    break;
  case "ownerDisabledMethod":
  case "ownerMissing":
    if (scenario === "ownerDisabledMethod")
      environment = settings.replace(
        "PASSWORD_ENABLED=true",
        "PASSWORD_ENABLED=false",
      );
    await assert.rejects(runRestore(host, preview), {
      code: "OWNER_NOT_READY",
    });
    await assert.rejects(
      runRestore(host, { ...apply, approval: "a".repeat(64) }),
      { code: "OWNER_NOT_READY" },
    );
    break;
  case "ownerLost":
    await assert.rejects(runRestore(host, apply), { code: "OWNER_NOT_READY" });
    assert.equal(readFileSync(marker, "utf8"), "resumed");
    break;
  case "authSettings":
    environment = settings.replace("CLIENT_ID=fixture", "CLIENT_ID=changed");
    await assert.rejects(runRestore(host, apply), { code: "RESTORE_CHANGED" });
    break;
  case "authSecret":
    credentials.set(oidcPath, Buffer.from("changed-oidc-secret"));
    await assert.rejects(runRestore(host, apply), { code: "RESTORE_CHANGED" });
    break;
  case "authBeforeStop":
  case "authAfterStage":
  case "authMissingAfterStage":
    await assert.rejects(runRestore(host, apply), { code: "RESTORE_CHANGED" });
    if (scenario !== "authBeforeStop")
      assert.equal(readFileSync(marker, "utf8"), "resumed");
    break;
  case "authMissing":
    credentials.delete(oidcPath);
    await assert.rejects(runRestore(host, preview), {
      code: "RESTORE_INVALID",
    });
    break;
  case "authNoEvidence":
    host.readAuthentication = () => undefined;
    await assert.rejects(runRestore(host, preview), {
      code: "RESTORE_INVALID",
    });
    break;
  case "authOverride":
    environment += "\nAUTH_PASSWORD_PEPPER_FILE=/other/pepper";
    await assert.rejects(runRestore(host, preview), {
      code: "RESTORE_INVALID",
    });
    break;
  case "authUnchanged":
    credentials.set(oidcPath, Buffer.from(" fixture-oidc-secret "));
    assert.equal((await runRestore(host, apply)).phase, "committed");
    break;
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
  case "recoverNotice":
    assert.equal(
      await restoreCommand(
        ["recover"],
        (line) => print(JSON.parse(line)),
        host,
      ),
      0,
    );
    break;
  case "recover":
    host.preflight =
      host.stop =
      host.prepare =
        () => assert.fail("Recovery must not restart installation");
    host.readAuthentication = () =>
      assert.fail("Recovery must not read authentication");
    print(await runRestore(host, { action: "recover" }));
    break;
  case "commitFull":
    await assert.rejects(runRestore(host, apply), { code: "ENOSPC" });
    assert.equal(readFileSync(marker, "utf8"), "stopped");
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
  case "menuRecovery": {
    const resume = host.resume;
    let attempts = 0;
    host.resume = () => {
      attempts++;
      throw new Error("resume failed");
    };
    const answers = [name, "y", "RECOVER"];
    const lines = [];
    const io = {
      recoveringRestore: false,
      ask(prompt) {
        if (answers.length < 3)
          assert.equal(prompt, terminalSetupText("confirmRecovery") + " ");
        return answers.shift();
      },
      print: (line) => lines.push(line),
      picker: { write: (line) => lines.push(line), ask: async () => "1" },
    };
    assert.deepEqual(await restoreMenu(io, host), { applied: false });
    assert.deepEqual(answers, ["RECOVER"]);
    assert.equal(attempts, 1);
    assert.ok(lines.every((line) => !line.includes(approval)));
    host.resume = resume;
    assert.ok(lines.includes(terminalSetupText("restoreRequired")));
    assert.ok(lines.some((line) => line.includes("1. RECOVER")));
    await assert.rejects(runRestore(host, preview), {
      code: "RESTORE_RECOVER",
    });
    lines.length = 0;
    assert.deepEqual(await restoreMenu(io, host), { applied: true });
    assert.ok(lines.some((line) => line.includes("1. RECOVER")));
    assert.deepEqual(answers, []);
    assert.equal(readFileSync(marker, "utf8"), "resumed");
    assert.ok(lines.every((line) => !line.includes(approval)));
    break;
  }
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
  case "pick":
  case "interactive":
  case "menu": {
    const lines = [];
    const write = (line) => lines.push(line);
    if (scenario === "pick") {
      const screen = [];
      const io = { write: (line) => screen.push(line), ask: async () => "" };
      assert.equal(
        await restoreCommand(
          ["preview"],
          write,
          host,
          async () => assert.fail(),
          io,
        ),
        0,
      );
      assert.ok(lines[0].includes(name));
      assert.ok(lines.every((line) => !line.includes(approval)));
      assert.ok(screen.some((line) => line.includes(name)));
      assert.ok(
        screen
          .join(" ")
          .includes(String(statSync(join(root, "backups", name)).size) + " B"),
      );
      const modified = statSync(join(root, "backups", name)).mtime;
      const locale = terminalSetupLocale();
      assert.ok(
        screen.join(" ").includes(
          modified.toLocaleDateString(locale, {
            day: "numeric",
            month: "short",
          }) +
            " " +
            modified.toLocaleTimeString(locale, {
              hour: "2-digit",
              minute: "2-digit",
              hourCycle: "h23",
            }),
        ),
      );
      for (const answer of ["y", name + " ", undefined, name]) {
        const result = await restoreCommand(
          ["apply"],
          write,
          host,
          async (target) => {
            assert.equal(target, name);
            assert.ok(lines.at(-1).includes(name));
            assert.ok(!lines.at(-1).includes(approval));
            return answer;
          },
          io,
        );
        assert.equal(result, answer === name ? 0 : 1);
        if (answer !== name) assert.ok(!existsSync(marker));
      }
      assert.ok(lines.every((line) => !line.includes(approval)));
    } else if (scenario === "interactive") {
      for (const answer of ["y", name + " ", undefined, name]) {
        const before = lines.length;
        const code = await restoreCommand(
          ["apply", name],
          write,
          host,
          async (target) => {
            assert.equal(target, name);
            assert.ok(lines[before].includes(name));
            assert.ok(!lines[before].includes(approval));
            return answer;
          },
        );
        assert.equal(code, answer === name ? 0 : 1);
        if (answer !== name) assert.ok(!existsSync(marker));
      }
      assert.ok(lines.every((line) => !line.includes(approval)));
    } else if (scenario === "cli") {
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
      for (const confirm of ["", "y", name + " ", approval, name]) {
        const answers = [name, confirm];
        const result = await restoreMenu(
          { ask: () => answers.shift(), print: write },
          host,
        );
        assert.equal(result.applied, confirm === name);
        if (confirm !== name) assert.ok(!existsSync(marker));
      }
      assert.ok(lines[0].includes(name));
      assert.ok(lines.every((line) => !line.includes(approval)));
    }
    break;
  }
  default:
    print(await runRestore(host, apply));
}
assert.deepEqual(reads, []);
