// Called only after the installed transition's sealed guest and candidate checks.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, realpath, symlink } from "node:fs/promises";
import { httpServiceStatus } from "../../scripts/http-services.mjs";
import { setupRuntimeUnits } from "../../scripts/server-setup-units.mjs";
import { validateLedger } from "../../scripts/release-retention.mjs";
import { stageHostRuntime } from "../../scripts/host-runtime-generation.mjs";
import { managedIngressFixtureEnvironment } from "../retained-ingress-fixture.mjs";
import { ciCertificate, ciPrivateKey } from "../standalone-fixture.mjs";
import {
  generateManagedIngressFiles,
  matchingIngressRecord,
} from "../../../packages/server-setup-core/src/ingress-management.mjs";
import { renderLegacyIngressNginx } from "../../../packages/server-setup-core/src/ingress-nginx.mjs";
import { validateInstallationLanFiles } from "../../scripts/ingress-lan-configuration.mjs";
import { validateIngressReloadJournal } from "../../scripts/ingress-reload.mjs";
import { ingressReloadStore } from "../../scripts/ingress-reload-store.mjs";
import { ingressRuntimeChecks } from "../../scripts/ingress-runtime-checks.mjs";
import {
  applicationRuntimeGroup,
  acquireMutationLock,
} from "../../scripts/mutation-lock.mjs";
import {
  installationJournalRoot,
  installationStore,
} from "../../scripts/server-install-files.mjs";
import { installationSnapshotDigest } from "../../scripts/server-install-transaction.mjs";
import { stage as mark } from "./transition-stage.mjs";

const unit = "latex-renderer-ingress.service";
const python = "/usr/local/lib/ingress_evidence.py";
const run = (command, ...args) =>
  execFileSync(command, args, {
    timeout: 180000,
    stdio: "ignore",
  });

export function fixtureRuntimeUnits() {
  // An upgraded guest can still own port 3101 through admin-web.socket,
  // even while its service is idle. Resolve it again for each policy.
  return setupRuntimeUnits.map((unit) =>
    unit === "latex-renderer-web.service"
      ? httpServiceStatus(unit).service
      : unit,
  );
}

export function rehearsalJournal(
  original,
  rendererGid,
  certificate,
  privateKey,
) {
  assert(original && !/^\s*INGRESS_/m.test(original));
  const environment = managedIngressFixtureEnvironment(original, ":8443");
  return {
    environment,
    journal: committed(environment, rendererGid, certificate, privateKey),
  };
}

function committed(environment, rendererGid, certificate, privateKey) {
  const ingress = validateInstallationLanFiles({ environment });
  assert(
    ingress.tlsProvider === "custom" &&
      ingress.publicOrigin === "https://latex-renderer-ci.test:8443" &&
      ingress.listenAddress === "127.0.0.1",
  );
  const nginx = renderLegacyIngressNginx(ingress);
  const journal = validateIngressReloadJournal({
    format: 1,
    kind: "ingress-reload",
    phase: "committed",
    rendererGid,
    ingress,
    tlsSha256: createHash("sha256")
      .update(certificate)
      .update("\0")
      .update(privateKey)
      .digest("hex"),
    previousGeneration: "0".repeat(64),
    before: { nginx, ingressManagement: matchingIngressRecord(ingress, nginx) },
    after: generateManagedIngressFiles(ingress),
  });
  return journal;
}

export async function withFixtureLock(stage, action) {
  await stage("ingress-lock");
  // Stopping the GC timer leaves an already running collection in flight.
  const lock = await acquireMutationLock({ waitSeconds: 5 });
  try {
    await stage("ingress-preflight");
    await action(lock);
  } finally {
    await lock.release();
  }
}

function fixtureStore(stage) {
  const rendererGid = applicationRuntimeGroup();
  const setup = installationStore(rendererGid);
  const locked = (action) =>
    withFixtureLock(stage, async (lock) => {
      const { checks } = ingressRuntimeChecks(lock);
      await checks.heldMutationIdentity("self", lock.fd);
      await checks.authenticationChangeStatus();
      await setup.checkSetupJournals();
      await mkdir(installationJournalRoot, { recursive: true, mode: 0o700 });
      const reload = ingressReloadStore(rendererGid, setup, { fresh: true });
      assert((await reload.journal()) === null);
      await action();
    });
  async function seed(journal) {
    // The recording control owns its own stage marker.
    if (journal.phase === "committed") await stage("ingress-seed");
    await setup.checkSetupJournals();
    const path = installationJournalRoot + "/ingress-reload.json";
    const slot = { ...setup.journalSlot(), path, maximum: 192 * 1024 };
    const bytes =
      JSON.stringify({
        journal,
        sha256: installationSnapshotDigest(journal),
      }) + "\n";
    // Create only a new intent or commit. Never replace a pending transaction.
    assert((await setup.read(slot)) === null);
    for (const [name, value] of Object.entries(journal.after))
      assert((await setup.read(setup.slot(name))) === value);
    await setup.write(
      slot,
      bytes,
      async () => {
        assert((await setup.read(slot)) === null);
        await assert.rejects(lstat(installationJournalRoot + "/journal.json"), {
          code: "ENOENT",
        });
        await assert.rejects(
          lstat(installationJournalRoot + "/journal.json.server-setup-tmp"),
          { code: "ENOENT" },
        );
      },
      undefined,
      { exclusive: true },
    );

    const reload = ingressReloadStore(rendererGid, setup, { fresh: true });
    assert.deepEqual(await reload.journal(), journal);
  }
  return { rendererGid, setup, locked, seed };
}

function retain() {
  run(
    "/usr/bin/systemctl",
    "restart",
    "latex-renderer-authentication-recovery.service",
  );

  run("/usr/bin/python3", "-I", "-B", "-S", python, "retained");
}

// Only the first custom PEM cell resumes here. Require successful real
// completion before touching the listener or creating the expiry fixture.
export async function afterOnlineBoot() {
  let detail = "ingress-fixture";
  const stage = (name) => {
    detail = name;
    return mark(name);
  };
  try {
    assert(
      process.getuid() === 0 &&
        process.env.GITHUB_ACTIONS === "true" &&
        process.env.RUNNER_ENVIRONMENT === "github-hosted" &&
        process.env.GITHUB_WORKFLOW_REF?.includes(
          "/server-update-validation.yml@refs/heads/",
        ) &&
        process.env.INGRESS_REHEARSAL === "true" &&
        process.env.HOSTNAME_ACCEPTANCE === "false" &&
        import.meta.url ===
          "file:///home/runner/work/transition/deploy/ci/test-hosts/ingress-fixture.mjs",
    );
    assert((await lstat("/.dockerenv")).isFile());
    detail = "ingress-online";
    run("/usr/bin/python3", "-I", "-B", "-S", python, "online");
    await stage("ingress-listener");
    run("/usr/bin/systemctl", "stop", unit);
    await stage("ingress-stopped");
    const { rendererGid, setup, locked, seed } = fixtureStore(stage);
    await locked(async () => {
      await stage("ingress-stopped");
      const read = (name) => setup.read(setup.slot(name));
      assert((await read("lanConfig")) === null);
      await seed(
        committed(
          await read("environment"),
          rendererGid,
          await read("certificate"),
          await read("privateKey"),
        ),
      );
    });
    await stage("ingress-retained");
    retain();
  } catch {
    throw new Error(`Restricted online rehearsal failed at ${detail}`);
  }
}

export async function checkFixtureLedger(
  setup,
  rollback,
  stage,
  resolve = realpath,
) {
  await stage("ingress-ledger-read");
  const bytes = await setup.read({
    path: "/opt/latex-renderer/update-staging/release-retention.json",
    mode: 0o600,
    gid: 0,
    maximum: 65536,
  });
  assert(bytes !== null);
  await stage("ingress-ledger-format");
  const ledger = validateLedger(JSON.parse(bytes));
  const releases = "/opt/latex-renderer/releases/";
  await stage("ingress-ledger-deleting");
  assert(ledger.deleting.length === 0);
  await stage("ingress-ledger-previous");
  assert(ledger.previous !== null && releases + ledger.previous === rollback);
  await stage("ingress-ledger-rank");
  assert(ledger.successful[1]?.id === ledger.previous);
  await stage("ingress-ledger-link");
  const current = await resolve("/opt/latex-renderer/current");
  await stage("ingress-ledger-current");
  assert(releases + ledger.successful[0].id === current);
}

export async function rehearseIngress(rollback, stage, ownerId, recovery) {
  try {
    assert(
      process.getuid() === 0 &&
        process.env.RUNNER_ENVIRONMENT === "github-hosted" &&
        process.env.GITHUB_ACTIONS === "true" &&
        process.env.TRANSITION_PHASE === "apply" &&
        process.env.INGRESS_REHEARSAL === "true" &&
        process.argv[1] ===
          "/home/runner/work/transition/deploy/ci/update-e2e.mjs",
    );
    assert((await lstat("/.dockerenv")).isFile());
    const { rendererGid, setup, locked, seed } = fixtureStore(stage);
    let journal, hostname;
    await locked(async () => {
      await checkFixtureLedger(setup, rollback, stage);
      await stage("ingress-preflight");
      const original = await setup.read(setup.slot("environment"));
      if (process.env.HOSTNAME_ACCEPTANCE === "true") {
        await stage("hostname-setup");
        hostname = await import("./hostname-fixture.mjs");
      }
      const initial = hostname && (await hostname.preparePair(original, run));
      await stage("ingress-seed");
      const certificate = await readFile(
        initial?.cert ?? ciCertificate,
        "utf8",
      );
      const privateKey = await setup.read({
        path: initial?.key ?? ciPrivateKey,
        mode: 0o600,
        gid: 0,
        maximum: 16384,
      });
      assert(privateKey);
      const fixture =
        initial ??
        rehearsalJournal(original, rendererGid, certificate, privateKey);
      journal = fixture.journal;
      const files = {
        certificate,
        privateKey,
        ...(initial?.pair ?? journal.after),
        environment: fixture.environment,
      };
      async function check(name) {
        const expected = name === "environment" ? original : null;
        assert((await setup.read(setup.slot(name))) === expected);
      }
      for (const name of [...Object.keys(files), "lanConfig"])
        await check(name);
      // The service owns this leaf. The application data parent is group writable.
      run(
        "/usr/sbin/runuser",
        "-u",
        "latex-renderer",
        "--",
        "/usr/bin/mkdir",
        "-m",
        "0750",
        "/var/lib/latex-renderer/ingress",
      );
      for (const [name, value] of Object.entries(files))
        await setup.write(
          setup.slot(name),
          value,
          async () => {
            await setup.checkSetupJournals();
            await check(name);
          },
          undefined,
          { exclusive: true },
        );
    });
    if (hostname) {
      await stage("hostname-listener");
      return await hostname.startPair(ownerId, run, stage);
    }
    if (recovery) {
      // The running application still has the smoke proxy origin on port 443.
      // Load the fixture environment before starting the observed master.
      await stage("config-services");
      run("/usr/bin/systemctl", "restart", ...fixtureRuntimeUnits());
    }
    await stage("ingress-listener");
    run("/usr/bin/python3", "-I", "-B", "-S", python, "prepare-observer");
    run("/usr/bin/systemctl", "start", unit);
    await stage("ingress-access");
    const worker = execFileSync(
      "/usr/bin/python3",
      ["-I", "-B", "-S", python, "access", rollback],
      {
        timeout: 180000,
        stdio: ["ignore", "pipe", "ignore"],
        encoding: "utf8",
        maxBuffer: 128,
      },
    ).trim();
    assert(!worker || /^[a-f0-9]{64}$/.test(worker));
    async function prepareRuntime() {
      await stage(recovery ? "config-runtime" : "ingress-stopped");
      // Enable only the guest listener while both journals are idle.
      // The installed timer and its dependencies stay untouched.
      // Preserve ExecStartEx on the running master until the negative control.
      if (recovery) run("/usr/bin/systemctl", "--no-reload", "enable", unit);
      else if (worker) run("/usr/bin/systemctl", "enable", unit);
      // The historical transition uses registered tools. Give just the boot
      // fixture confirmed selectors without replacing any installed launcher.
      const root = "/opt/latex-renderer/host-runtime";
      await mkdir(root, { mode: 0o755 });
      const policy = JSON.parse(
        await readFile("/usr/lib/n624-latex/server/node-runtime.json", "utf8"),
      );
      const generation = await stageHostRuntime({
        root,
        library: "/usr/lib/n624-latex/runtime",
        nodeVersion: policy.version,
        corepackVersion: policy.corepack.version,
        beforeChange: () => setup.checkSetupJournals(),
      });
      for (const name of ["confirmed", "active"])
        await symlink(generation, root + "/" + name);
    }
    if (recovery) {
      assert(!worker);
      await locked(prepareRuntime);
      await stage("config-recording");
      await recovery(journal, seed);
      await stage("config-stop");
      run("/usr/bin/systemctl", "stop", unit);
      return;
    }
    await stage("ingress-stopped");
    run("/usr/bin/systemctl", "stop", unit);
    await locked(async () => {
      await prepareRuntime();
      await seed(
        worker
          ? validateIngressReloadJournal({
              ...journal,
              previousGeneration: worker,
            })
          : journal,
      );
    });
    if (worker) {
      // Leave the journal unsealed for the two installed boot owners.
      run("/usr/bin/python3", "-I", "-B", "-S", python, "pending");
    } else retain();
  } catch {
    throw new Error("Restricted ingress rehearsal failed");
  }
}
