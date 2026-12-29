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

async function inspect(runtime, setup, gid, ingress) {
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
  assert(ingressGroup(run) === gid);
  const account = ingressIdentity(run, gid);
  const service = () => ingressService(run, config.path, false);
  const identity = service();
  assert(identity);
  verifyIngressInterface(ingress, networkInterfaces());
  const sample = () => {
    const { pid } = identity;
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
    const cgroup = checkMembers(fs, pid, workers[0].worker);
    checkMasterSignals(fs, pid, false);
    assert(
      /^rchar: +\d+$/m.test(fs.readFileSync("/proc/" + pid + "/io", "utf8")),
    );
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
    return { workers, cgroup, file: legacyFileIdentity(fs, pid, config.path) };
  };
  const first = sample();
  assert.deepEqual(service(), identity);
  assert.deepEqual(sample(), first);
}

async function probe(applying) {
  assert(
    import.meta.url === "file:///usr/local/lib/ingress-access.mjs" &&
      process.getuid() === 0,
  );
  assert(fs.lstatSync("/.dockerenv").isFile());
  assert(fs.lstatSync("/etc/latex-renderer-ci-host.json").uid === 0);
  const { acquireMutationLock, readMutationIdentity } =
    await load("mutation-lock");
  const { ingressRuntimeChecks } = await load("ingress-runtime-checks");
  const { runIngressRuntime } = await load("ingress-runtime");
  const { installationStore } = await load("server-install-files");
  const { ingressReloadStore } = await load("ingress-reload-store");
  const { validateInstallationLanFiles } = await load(
    "ingress-lan-configuration",
  );
  const handle = await acquireMutationLock();
  try {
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
    const ingress = validateInstallationLanFiles({
      environment: await setup.read(setup.slot("environment")),
      lanConfig: await setup.read(setup.slot("lanConfig")),
    });
    assert(
      ingress.tlsProvider === "custom" && ingress.listenAddress === "127.0.0.1",
    );
    const host = {
      handle,
      inherited: true,
      fstatSync: fs.fstatSync,
      lstatSync: fs.lstatSync,
      heldMutationIdentity: readMutationIdentity,
      execFileSync,
      spawn,
    };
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
            await inspect(runtime, setup, gid, ingress);
            await runtime.checkIngressCandidate(ingress);
            assert(directory);
            assert.throws(() => fs.lstatSync(directory), { code: "ENOENT" });
            return "unchanged";
          },
        }),
      );
    } else {
      await runIngressRuntime(
        "recover-online",
        { automatic: false },
        host,
        async (runtime) => ({
          async recover() {
            await inspect(runtime, setup, gid, ingress);
            return "idle";
          },
        }),
      );
    }
    await idle();
  } finally {
    await handle.release();
  }
}

export const helperAccess = () => probe(true);
export const onlineAccess = () => probe(false);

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
