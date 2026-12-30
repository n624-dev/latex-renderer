// Copied into /usr/local/lib only in the disposable rehearsal guest.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import { networkInterfaces } from "node:os";

const load = (name) =>
  import("/usr/lib/n624-latex/server/deploy/scripts/" + name + ".mjs");
const release = (name) =>
  import("/opt/latex-renderer/current/deploy/scripts/" + name + ".mjs");

export function checkMembers(io, pid, worker) {
  const group = "/system.slice/latex-renderer-ingress.service";
  const directory = "/sys/fs/cgroup" + group;
  const info = io.lstatSync(directory, { bigint: true });
  assert(
    info.isDirectory() &&
      info.uid === 0n &&
      !(info.mode & 0o022n) &&
      info.ino > 0n,
  );
  const members = io.readFileSync(directory + "/cgroup.procs", "utf8");
  assert(
    pid !== worker &&
      (members === pid + "\n" + worker + "\n" ||
        members === worker + "\n" + pid + "\n"),
  );
  for (const id of [pid, worker])
    assert(
      io.readFileSync("/proc/" + id + "/cgroup", "utf8") ===
        "0::" + group + "\n",
    );
  return [info.dev, info.ino];
}

async function inspect(runtime, setup, gid, ingress, stage) {
  stage("modules");
  const { ingressCommandRunner } = await release("ingress-reload-entry");
  const { ingressGroup, ingressService } = await load("ingress-installation");
  const { ingressIdentity } = await load("ingress-candidate-host");
  const { verifyIngressInterface } = await load("ingress-transport");
  const { serving } = await release("ingress-worker-evidence");
  const { legacyFileIdentity, checkMasterSignals } = await release(
    "ingress-legacy-reload",
  );
  const config = setup.slot("nginx");
  const execute = ingressCommandRunner(runtime.execFileSync);
  const run = (file, args) => execute(file, args, { timeout: 5000 });
  stage("account");
  assert(ingressGroup(run) === gid);
  const account = ingressIdentity(run, gid);
  const service = (check) =>
    ingressService(
      (file, args) => {
        // Keep the installed reader as the sole judge of the command PID.
        if (args.at(-1) === "ExecStartEx") stage("exec-start");
        else stage(check);
        return run(file, args);
      },
      config.path,
      false,
    );
  const identity = service("service");
  assert(identity);
  stage("interface");
  verifyIngressInterface(ingress, networkInterfaces());
  const sample = () => {
    const { pid } = identity;
    stage("workers");
    const workers = serving(
      fs,
      {
        identity,
        account,
        evidence: { ingress, config, rendererGid: account.gid },
      },
      false,
    );
    assert(workers.length === 1);
    stage("cgroup");
    const cgroup = checkMembers(fs, pid, workers[0].worker);
    stage("signals");
    checkMasterSignals(fs, pid, false);
    stage("io");
    assert(
      /^rchar: +\d+$/m.test(fs.readFileSync("/proc/" + pid + "/io", "utf8")),
    );
    stage("tcp");
    const table = fs.openSync(
      "/proc/net/tcp6",
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW,
    );
    try {
      const header = Buffer.alloc(128);
      assert(
        fs.readSync(table, header) > 0 && header.includes("local_address"),
      );
    } finally {
      fs.closeSync(table);
    }
    stage("file");
    return { workers, cgroup, file: legacyFileIdentity(fs, pid, config.path) };
  };
  const first = sample();
  assert.deepEqual(service("compare-service"), identity);
  const second = sample();
  stage("compare-sample");
  assert.deepEqual(second, first);
  const { installationSnapshotDigest } = await release(
    "server-install-transaction",
  );
  return installationSnapshotDigest(first.workers[0]);
}

async function probe(applying, stage = () => {}, routes = false) {
  stage("guest");
  assert(
    import.meta.url === "file:///usr/local/lib/ingress-access.mjs" &&
      process.getuid() === 0,
  );
  assert(fs.lstatSync("/.dockerenv").isFile());
  assert(fs.lstatSync("/etc/latex-renderer-ci-host.json").uid === 0);
  stage("imports");
  const { acquireMutationLock, readMutationIdentity } =
    await load("mutation-lock");
  const { ingressRuntimeChecks } = await load("ingress-runtime-checks");
  const { runIngressRuntime } = await load("ingress-runtime");
  const { installationStore } = await load("server-install-files");
  const { ingressReloadStore } = await load("ingress-reload-store");
  const { validateInstallationLanFiles } = await load(
    "ingress-lan-configuration",
  );
  stage("lock");
  const handle = await acquireMutationLock();
  let completed = false;
  try {
    stage("idle");
    const { checks, ready } = ingressRuntimeChecks(handle);
    const gid = fs.fstatSync(handle.fd).gid;
    const setup = installationStore(gid);
    const store = ingressReloadStore(gid, setup, { fresh: true });
    async function idle() {
      await checks.heldMutationIdentity("self", handle.fd);
      assert(fs.fstatSync(handle.fd).gid === gid);
      await checks.authenticationChangeStatus();
      await setup.checkSetupJournals();
      assert((await store.journal()) === null);
    }
    await idle();
    stage("configuration");
    const files = {
      environment: await setup.read(setup.slot("environment")),
      lanConfig: await setup.read(setup.slot("lanConfig")),
    };
    const ingress = validateInstallationLanFiles(files);
    assert(
      ingress.tlsProvider === "custom" && ingress.listenAddress === "127.0.0.1",
    );
    if (routes) {
      assert(
        ingress.accessScope === "local" &&
          ingress.publicOrigin === "https://latex-renderer-ci.test:8443",
      );
    }
    const host = {
      handle,
      inherited: true,
      fstatSync: fs.fstatSync,
      lstatSync: fs.lstatSync,
      heldMutationIdentity: readMutationIdentity,
      execFileSync,
      spawn,
    };
    let generation;
    if (applying) {
      let directory;
      await runIngressRuntime(
        "apply",
        undefined,
        {
          ...host,
          verifyLoan() {
            assert(ready());
          },
          async acquireOnline(_, lookup) {
            const { selectApply } = await load("ingress-runtime-apply");
            const { binding } = await selectApply(setup, ingress, gid, lookup);
            // Keep the installed probe intact for the route rehearsal.
            if (routes) {
              const { probeIngressCandidate } = await load(
                "ingress-candidate-probe",
              );
              assert(binding.candidate.probe === probeIngressCandidate);
              return binding;
            }
            binding.candidate.probe = async (_, target) => {
              target.assertOwned();
              assert(
                Number.isInteger(target.port) &&
                  target.port >= 49152 &&
                  target.port <= 65535,
              );
              directory =
                "/run/latex-renderer-ingress-candidate-" + target.port;
              assert(fs.lstatSync(directory).isDirectory());
            };
            return binding;
          },
        },
        async (runtime) => ({
          async apply() {
            generation = await inspect(runtime, setup, gid, ingress, stage);
            if (routes) {
              const port = runtime.port();
              assert(Number.isInteger(port) && port >= 49152 && port <= 65535);
              directory = "/run/latex-renderer-ingress-candidate-" + port;
            }
            await runtime.checkIngressCandidate(ingress);
            assert(directory);
            assert.throws(() => fs.lstatSync(directory), { code: "ENOENT" });
            if (routes) {
              assert(
                (await setup.read(setup.slot("environment"))) ===
                  files.environment,
              );
              assert(
                (await setup.read(setup.slot("lanConfig"))) === files.lanConfig,
              );
              assert(
                (await inspect(runtime, setup, gid, ingress, stage)) ===
                  generation,
              );
            }
            return "unchanged";
          },
        }),
      );
    } else {
      stage("runtime");
      await runIngressRuntime(
        "recover-online",
        { automatic: false },
        host,
        async (runtime) => ({
          async recover() {
            await inspect(runtime, setup, gid, ingress, stage);
            stage("runtime");
            return "idle";
          },
        }),
      );
    }
    stage("final-idle");
    await idle();
    completed = true;
    return generation;
  } finally {
    if (completed) stage("release");
    await handle.release();
  }
}

export const helperAccess = () => probe(true);
export const candidateRoutes = () => probe(true, undefined, true);
export async function onlineAccess() {
  // The runtime deliberately discards exception details. Keep only the
  // current check so the parent can decode a fixed nonzero exit status.
  let stage;
  try {
    await probe(false, (step) => {
      stage = step;
    });
  } catch {
    throw Object.assign(new Error("Restricted ingress access failed"), {
      stage,
    });
  }
}

// The parent holds the exclusive mutation lock and the checked generations.
// Read the actual retained record independently of the nested child's exit.
export async function verifySeal() {
  const { ingressReloadStore } = await load("ingress-reload-store");
  const { binding, gid, expired } = JSON.parse(fs.readFileSync(0, "utf8"));
  let refused = false;
  const store = ingressReloadStore(gid, undefined, {
    fresh: true,
    health: {
      binding,
      stopped: false,
      verify() {},
      refusedContinuity() {
        refused = true;
      },
    },
  });
  if (expired) {
    await assert.rejects(store.journal(), {
      message: "Invalid ingress reload journal encoding",
    });
    assert(refused);
  } else assert((await store.journal()).phase === "committed");
}
