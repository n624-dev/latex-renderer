// Disposable transition guest only. No CLI, Apply, signals or journal cleanup.
// The existing fixture supplies the sole write (exclusive journal creation).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { lstat, readFile, realpath } from "node:fs/promises";
import { request } from "node:http";
import { connect } from "node:net";
import { networkInterfaces } from "node:os";
import { basename } from "node:path";
import { connect as tlsConnect } from "node:tls";
import { URL } from "node:url";
import {
  classifyIngressManagement,
  decodeIngressManagementRecord,
} from "../../../packages/server-setup-core/src/ingress-management.mjs";
import { validateServerIngressTls } from "../../../packages/server-setup-core/src/ingress-tls.mjs";
import { ingressIdentity } from "../../scripts/ingress-candidate-host.mjs";
import { ingressInstallationEvidence } from "../../scripts/ingress-installation.mjs";
import { ingressCommandRunner } from "../../scripts/ingress-reload-entry.mjs";
import { ingressReloadHost } from "../../scripts/ingress-reload-host.mjs";
import { ingressReloadStore } from "../../scripts/ingress-reload-store.mjs";
import { validateIngressReloadJournal } from "../../scripts/ingress-reload.mjs";
import { ingressRuntimeChecks } from "../../scripts/ingress-runtime-checks.mjs";
import { verifyServingRoutes } from "../../scripts/ingress-serving-routes.mjs";
import { serving } from "../../scripts/ingress-worker-evidence.mjs";
import {
  acquireMutationLock,
  applicationRuntimeGroup,
} from "../../scripts/mutation-lock.mjs";
import { readTrustedBuildReceipt } from "../../scripts/release-assembly.mjs";
import {
  installationJournalRoot,
  installationStore,
} from "../../scripts/server-install-files.mjs";
import { installationSnapshotDigest as digest } from "../../scripts/server-install-transaction.mjs";
import { UpdaterSlots } from "../../scripts/updater-slots.mjs";
import { phaseTimeLeft } from "../installed-update-apply.mjs";
import { ciCertificate, ciPrivateKey } from "../standalone-fixture.mjs";
import { installedRelease, requirePairGuest } from "./https-pair-guest.mjs";
import { reviewedPair, sha256 } from "./https-pair.mjs";
import {
  fixtureTransport,
  ingressFiles,
  query,
  show,
  verifyOldRoutes,
} from "./https-predecessor-guest.mjs";
import { stage, stageSync } from "./transition-stage.mjs";
import { checkMembers } from "./ingress-access.mjs";

const app = "/opt/latex-renderer";
const transport = {
  proc: fs,
  interfaces: networkInterfaces,
  connect,
  tlsConnect,
  request,
};
const text = (path) => readFile(path, "utf8");
const hash = /^(?!0{64}$)[a-f0-9]{64}$/;
const invocation = /^(?!0{32}$)[a-f0-9]{32}$/;

async function guest(ref, preparing) {
  assert(
    import.meta.url ===
      "file:///home/runner/work/transition/deploy/ci/test-hosts/https-config-recovery.mjs" &&
      process.getuid() === 0 &&
      process.env.HTTPS_PREDECESSOR_GUEST !== "true" &&
      (!preparing ||
        process.argv[1] ===
          "/home/runner/work/transition/deploy/ci/update-e2e.mjs"),
  );
  const arch = process.arch === "x64" ? "amd64" : process.arch;
  requirePairGuest(process.env, ref, arch);
  assert((await lstat("/.dockerenv")).isFile());
  assert.match(await text("/etc/os-release"), /^ID=debian$/m);
  assert.equal(await text("/proc/1/comm"), "systemd\n");
  assert.equal(
    execFileSync("/usr/bin/dpkg", ["--print-architecture"], {
      encoding: "utf8",
      timeout: 5000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim(),
    arch,
  );
  const marker = "/etc/latex-renderer-ci-host.json";
  const info = await lstat(marker);
  assert(
    info.isFile() &&
      !info.uid &&
      info.nlink === 1 &&
      (info.mode & 0o7777) === 0o600,
  );
  assert.deepEqual(JSON.parse(await text(marker)), {
    runId: process.env.GITHUB_RUN_ID,
    bootId: (await text("/proc/sys/kernel/random/boot_id")).trim(),
  });
  return arch;
}

async function locked(action) {
  const lock = await acquireMutationLock();
  try {
    const { checks } = ingressRuntimeChecks(lock);
    const held = async () => {
      await checks.heldMutationIdentity("self", lock.fd);
      await checks.authenticationChangeStatus();
      const info = fs.fstatSync(lock.fd, { bigint: true });
      return sha256([info.dev, info.ino, info.ctimeNs].join(":"));
    };
    const boot = show("stage0-record.service", "InvocationID");
    assert.match(boot, invocation);
    const gid = applicationRuntimeGroup();
    const setup = installationStore(gid);
    const stamp = await held();
    const result = await action({ setup, gid, boot, lock: stamp, held });
    assert.equal(await held(), stamp);
    return result;
  } finally {
    await lock.release();
  }
}

// Bind the same installed application, receipt, retention and updater across PID 1.
async function selection(setup, commit, archive, slot) {
  assert.match(commit, /^[a-f0-9]{40}$/);
  assert.match(archive, /^sha256:[a-f0-9]{64}$/);
  assert.match(slot, hash);
  const root = await realpath(app + "/current");
  assert(
    root === app + "/releases/" + basename(root) &&
      root.endsWith("-" + commit.slice(0, 12)),
  );
  const receipt = await readTrustedBuildReceipt(root, basename(root));
  assert.equal("sha256:" + receipt.archiveSha256, archive);
  const slots = new UpdaterSlots(app + "/updater", 0);
  const state = await slots.state();
  assert(
    state.current === slot &&
      state.pending === null &&
      state.candidate === null,
  );
  assert.equal((await slots.verify(slot)).envelope.commit, commit);
  const ledger = await setup.read({
    path: app + "/update-staging/release-retention.json",
    mode: 0o600,
    gid: 0,
    maximum: 65536,
  });
  assert(ledger);
  return digest([root, receipt, state, ledger]);
}

export function requireSampleInstallation(installation, gid, old) {
  assert.deepEqual(classifyIngressManagement(installation), {
    status: "managed",
    templateVersion: old ? "1.11.0-rc.2" : "1.13.0",
  });
  const { ingress } = installation;
  assert(
    installation.rendererGid === gid &&
      ingress.tlsProvider === "custom" &&
      ingress.publicOrigin === "https://latex-renderer-ci.test:8443" &&
      ingress.listenAddress === "127.0.0.1" &&
      ingress.accessScope === "local",
  );
}

export function serviceProbe(run, mark) {
  return (file, args) => {
    if (file === "/usr/bin/busctl") {
      switch (args.at(-1)) {
        case "NeedDaemonReload":
          mark("config-service-reload");
          break;
        case "MainPID":
        case "ControlPID":
        case "InvocationID":
          mark("config-service-pid");
          break;
        case "ExecStartPreEx":
          mark("config-service-pre");
          break;
        case "ExecStartEx":
          mark("config-service-start");
          break;
        case "ExecReloadEx":
          mark("config-service-hup");
          break;
        default:
          mark("config-service-state");
      }
    }
    return run(file, args);
  };
}

async function sample({ setup, gid }, old) {
  const policy = decodeIngressManagementRecord(
    await setup.read(setup.slot("ingressManagement")),
  );
  if (!old) await stage("config-environment");
  const environment = await setup.read(setup.slot("environment"));
  if (!old) await stage("config-installation");
  const { identity, installation } = await ingressInstallationEvidence(
    policy.disabledId !== undefined,
    {
      run: old ? query : serviceProbe(query, stageSync),
      async read(slot) {
        if (
          !old &&
          slot.path === "/etc/systemd/system/latex-renderer-ingress.service"
        )
          await stage("config-unit");
        if (!old && slot.path === setup.slot("nginx").path)
          await stage("config-nginx");
        const value = await setup.read(slot);
        if (slot.path === setup.slot("environment").path)
          assert(value === environment);
        if (slot.path === setup.slot("ingressManagement").path) {
          assert.deepEqual(decodeIngressManagementRecord(value), policy);
          if (!old) await stage("config-service");
        }
        return value;
      },
    },
    false,
  );
  if (!old) await stage("config-classify");
  requireSampleInstallation(installation, gid, old);
  const { ingress } = installation;
  if (!old) await stage("config-pair");
  const pair = reviewedPair(
    ingress,
    await text(
      new URL(
        "../../../tests/fixtures/ingress-v1.11.0-rc.2-custom.conf",
        import.meta.url,
      ),
    ),
  );
  const expected = old ? pair.before : pair.after;
  assert.equal(installation.config.contents, expected.nginx);
  assert.equal(installation.record.contents, expected.ingressManagement);
  if (!old) await stage("config-tls");
  const certificate = await setup.read({
    path: ciCertificate,
    mode: 0o644,
    gid: 0,
    maximum: 524288,
  });
  const key = await setup.read({
    path: ciPrivateKey,
    mode: 0o600,
    gid: 0,
    maximum: 16384,
  });
  const { fingerprint256: fingerprint } = validateServerIngressTls(
    ingress,
    Buffer.from(certificate),
    Buffer.from(key),
  );
  if (!old) await stage("config-worker");
  const account = ingressIdentity(query, gid);
  const workers = serving(
    fs,
    { identity, evidence: installation, account },
    false,
  );
  assert.equal(workers.length, 1);
  const [worker] = workers;
  checkMembers(fs, identity.pid, worker.worker);
  if (!old) await stage("config-files");
  const beforeStart = ingressFiles(fs, setup, identity.pid);
  const confirm = async () => {
    for (const [name, value] of Object.entries({
      ...expected,
      certificate,
      privateKey: key,
      environment,
      lanConfig: null,
    })) {
      const slot = setup.slot(name);
      assert((await setup.read(slot)) === value);
      assert(
        (await setup.read({
          ...slot,
          path: slot.path + ".server-setup-tmp",
        })) === null,
      );
    }
    assert.deepEqual(ingressFiles(fs, setup, identity.pid), beforeStart);
    assert.deepEqual(
      serving(fs, { identity, evidence: installation, account }, false),
      workers,
    );
  };
  await confirm();
  return {
    pair,
    worker,
    proof: {
      setup,
      identity,
      installation,
      account,
      certificate,
      fingerprint,
      confirm,
      beforeStart,
    },
    evidence: {
      master: digest([identity, worker.masterStart, worker.inode]),
      worker: digest(worker),
      files: digest(beforeStart),
      config: sha256(expected.nginx),
      record: sha256(expected.ingressManagement),
      peer: sha256(certificate),
    },
  };
}

// Negative control. A recorded pair without a replacement worker must fail
// the actual observer even though the current HTTPS routes are healthy.
export async function requireRejectedWorker(host, journal) {
  const { ingress, previousGeneration } = validateIngressReloadJournal(journal);
  assert.equal(journal.phase, "recording");
  assert.match(previousGeneration, hash);
  const inspect = async () => {
    const current = await host.inspect();
    assert(
      current.generationSha256 === previousGeneration &&
        current.config.contents === journal.after.nginx &&
        current.record.contents === journal.after.ingressManagement &&
        current.tlsSha256 === journal.tlsSha256,
    );
  };
  await inspect();
  assert.equal(await host.routeWorker(ingress, "1.13.0"), null);
  await assert.rejects(host.probe(ingress, randomUUID(), "1.13.0"), {
    message: "Cannot verify loaded ingress template",
  });
  await inspect();
}

// Require the driver's existing refusal and independent observer before
// creating any pending work. Evidence never selects a path or command.
export function requireHistoricalAccess(
  records,
  { boot, architecture, commit, archive, slot },
) {
  assert.deepEqual(
    records.map((item) => item.phase),
    ["paused", "ready", "applied", "ingress-helper", "ingress-observer"],
  );
  const [, , applied, helper, observer] = records;
  assert(
    applied.boot === boot &&
      applied.mode === "classic" &&
      applied.architecture === architecture &&
      applied.baseline.tag === "v1.7.4" &&
      applied.commit === commit &&
      applied.digest === archive &&
      applied.slot === slot &&
      applied.policy === "complete" &&
      applied.data === true &&
      applied.render === true,
  );
  assert(
    helper.boot === boot &&
      helper.image === "debian" &&
      helper.updateRefusal === "rollback-incompatible" &&
      helper.rollback === false &&
      helper.selected === true &&
      helper.candidate === true &&
      helper.controller === "strict" &&
      helper.runtime === "registered" &&
      helper.proc === true &&
      helper.cgroup === true,
  );
  assert(
    observer.boot === boot &&
      observer.profile === "completion-copy" &&
      observer.proc === true &&
      observer.cgroup === true,
  );
}

export function recoveryIntent(journal, pair, worker) {
  const template = validateIngressReloadJournal(journal);
  assert(
    template.phase === "committed" &&
      template.previousGeneration === "0".repeat(64),
  );
  assert.deepEqual({ before: template.before, after: template.after }, pair);
  assert.match(worker, hash);
  return validateIngressReloadJournal({
    ...template,
    phase: "recording",
    previousGeneration: worker,
  });
}

export async function stageConfigRecovery({
  target,
  slot,
  historical,
  journal,
  seed,
}) {
  try {
    const architecture = await guest(target.sourceRef, true);
    await stage("config-lock");
    return await locked(async (scope) => {
      const { setup, gid, boot, lock } = scope;
      await setup.checkSetupJournals();
      await stage("config-release");
      await installedRelease(setup, target, slot, historical);
      const { commit, digest: archive } = target;
      await stage("config-access");
      const records = await text("/var/lib/transition.jsonl");
      assert(Buffer.byteLength(records) <= 16384);
      requireHistoricalAccess(
        records
          .trimEnd()
          .split("\n")
          .map((line) => JSON.parse(line)),
        { boot, architecture, commit, archive, slot },
      );
      await stage("config-selection");
      const application = await selection(setup, commit, archive, slot);
      await stage("config-sample");
      const { pair, worker, proof, evidence } = await sample(scope, false);
      const { ingress } = proof.installation;
      assert.deepEqual(journal.ingress, ingress);
      assert.equal(journal.rendererGid, gid);
      await stage("config-intent");
      const intent = recoveryIntent(journal, pair, evidence.worker);
      await stage("config-routes");
      const routes = await verifyServingRoutes(ingress, "1.13.0", {
        ...fixtureTransport(transport, proof.certificate, proof.fingerprint),
        async routeWorker() {
          await proof.confirm();
          return {
            uid: worker.uid,
            worker: worker.worker,
            generationSha256: evidence.worker,
          };
        },
      });
      assert.deepEqual(routes, {
        generationSha256: evidence.worker,
        routesVerified: true,
        templateVerified: true,
      });
      const source = {
        ...transport,
        run: ingressCommandRunner(),
        read: setup.read.bind(setup),
        identity: (run) => ingressIdentity(run, gid),
        manualOverride: () => proof.installation.manualOverride,
        journal: ingressReloadStore(gid, setup, { fresh: true }).journal,
      };
      await stage("config-inspect");
      const current = await ingressReloadHost(source).inspect();
      assert(
        current.tlsSha256 === intent.tlsSha256 &&
          current.generationSha256 === intent.previousGeneration,
      );
      await scope.held();
      await proof.confirm();
      await stage("config-seed");
      await seed(intent);
      // A fresh reader must observe the durable intent, independent of the writer.
      await stage("config-journal");
      const store = ingressReloadStore(gid, setup, { fresh: true });
      assert.deepEqual(await store.journal(), intent);
      await stage("config-rejection");
      await requireRejectedWorker(
        ingressReloadHost({ ...source, journal: store.journal }),
        intent,
      );
      await stage("config-recheck");
      await proof.confirm();
      assert.deepEqual(await store.journal(), intent);
      assert.equal(await selection(setup, commit, archive, slot), application);
      return {
        phase: "recording",
        failure: "unchanged-worker",
        recoveryOnly: true,
        published: false,
        qualified: false,
        architecture,
        commit,
        archive,
        slot,
        application,
        boot,
        lock,
        ...evidence,
        journal: digest(intent),
        oldConfig: sha256(pair.before.nginx),
        oldRecord: sha256(pair.before.ingressManagement),
      };
    });
  } catch {
    throw new Error("Disposable HTTPS recovery preparation failed");
  }
}

// Read only. The installed online owner alone verifies the continuity proof.
// Never manufacture a binding or open the retained record as a fresh intent.
export function requireRetainedDecision(bytes, pending) {
  const { journal, sha256: checksum, continuity } = JSON.parse(bytes);
  const saved = validateIngressReloadJournal(journal);
  assert.equal(saved.phase, "restoring");
  assert.equal(saved.previousGeneration, pending.worker);
  assert.equal(digest({ ...saved, phase: "recording" }), pending.journal);
  assert.equal(checksum, digest(saved));
  assert.match(continuity.proof, hash);
  assert(
    bytes ===
      JSON.stringify({
        journal: saved,
        sha256: checksum,
        continuity: {
          version: 1,
          decision: "restored",
          proof: continuity.proof,
        },
      }) +
        "\n",
  );
  return sha256(bytes);
}

async function retained(scope, pending) {
  const { setup, boot, lock } = scope;
  assert.notEqual(boot, pending.boot);
  assert.notEqual(lock, pending.lock);
  const slot = {
    ...setup.journalSlot(),
    path: installationJournalRoot + "/ingress-reload.json",
    maximum: 192 * 1024,
  };
  const capture = async () => {
    assert.equal(await setup.pendingTransaction(), "reload-pending");
    return requireRetainedDecision(await setup.read(slot), pending);
  };
  const journal = await capture();
  const { proof, evidence } = await sample(scope, true);
  assert.equal(await capture(), journal);
  await proof.confirm();
  completionCheck("unstarted");
  return { boot, lock, journal, ...evidence };
}

function completionCheck(phase) {
  const unstarted = phase === "unstarted";
  assert(unstarted || phase === "scheduled");
  execFileSync(
    "/usr/bin/python3",
    [
      "-I",
      "-B",
      "-S",
      "-c",
      "import runpy; m=runpy.run_path('/usr/local/lib/ingress_evidence.py'); " +
        (unstarted
          ? "m['require_unstarted'](m['run'])"
          : "m['scheduled_result'](m['runtime'](),expired=False)"),
    ],
    {
      stdio: "ignore",
      timeout: unstarted ? Math.min(120000, phaseTimeLeft()) : 180000,
    },
  );
}

export function recoveryEvidence(pending, started, finished) {
  assert(
    pending.phase === "recording" &&
      pending.failure === "unchanged-worker" &&
      pending.recoveryOnly === true &&
      pending.published === false &&
      pending.qualified === false,
  );
  assert(["amd64", "arm64"].includes(pending.architecture));
  assert.match(pending.commit, /^[a-f0-9]{40}$/);
  assert.match(pending.archive, /^sha256:[a-f0-9]{64}$/);
  for (const item of [pending, started, finished]) {
    assert.match(item.boot, invocation);
    for (const key of [
      "lock",
      "master",
      "worker",
      "config",
      "record",
      "files",
      "peer",
    ])
      assert.match(item[key], hash);
  }
  for (const value of [
    pending.journal,
    started.journal,
    pending.slot,
    pending.application,
  ])
    assert.match(value, hash);
  for (const key of ["boot", "lock", "master", "files", "config", "record"]) {
    assert.notEqual(started[key], pending[key]);
    assert.equal(finished[key], started[key]);
  }
  assert.equal(
    new Set([pending.worker, started.worker, finished.worker]).size,
    3,
  );
  assert.equal(pending.oldConfig, finished.config);
  assert.equal(pending.oldRecord, finished.record);
  assert.equal(pending.peer, started.peer);
  assert.equal(pending.peer, finished.peer);
  assert.notEqual(pending.journal, started.journal);
  assert.equal(finished.journal, null);
  assert.equal(finished.application, pending.application);
  assert(finished.routes === true && finished.scheduled === true);
  // Never spread caller data into exported evidence.
  return {
    phase: "https-config-recovered",
    recoveryOnly: true,
    published: false,
    qualified: false,
    applicationRollbackProven: false,
    architecture: pending.architecture,
    commit: pending.commit,
    archive: pending.archive,
    slot: pending.slot,
    application: finished.application,
    boot: finished.boot,
    lock: finished.lock,
    retained: started.journal,
    initialWorker: started.worker,
    worker: finished.worker,
    oldConfig: finished.config,
    oldRecord: finished.record,
    peer: finished.peer,
    routes: true,
    cleared: true,
  };
}

export async function observeConfigRecovery(sourceRef, pending, sampled) {
  try {
    assert.equal(await guest(sourceRef, false), pending.architecture);
    const started = await locked((scope) => retained(scope, pending));
    // Notify the independent deadline watcher only after releasing mutation.
    sampled?.();
    completionCheck("scheduled");
    const finished = await locked(async (scope) => {
      const { boot, lock, setup, gid } = scope;
      const idle = async () => {
        await scope.held();
        await setup.checkSetupJournals();
        assert.equal(
          await ingressReloadStore(gid, setup, { fresh: true }).journal(),
          null,
        );
      };
      await idle();
      const application = await selection(
        setup,
        pending.commit,
        pending.archive,
        pending.slot,
      );
      const { proof, evidence } = await sample(scope, true);
      const verified = await verifyOldRoutes(proof, transport);
      assert.equal(verified.generationSha256, evidence.worker);
      await idle();
      await proof.confirm();
      verified.check();
      assert.deepEqual((await sample(scope, true)).evidence, evidence);
      return {
        boot,
        lock,
        application,
        ...evidence,
        journal: null,
        routes: true,
        scheduled: true,
      };
    });
    return recoveryEvidence(pending, started, finished);
  } catch {
    throw new Error("Disposable HTTPS recovery evidence incomplete");
  }
}
