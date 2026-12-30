// The branch rehearsal only. The prepared pair is the starting state. Only
// the installed terminal may publish or consume a return generation.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, X509Certificate } from "node:crypto";
import { constants } from "node:fs";
import {
  appendFile,
  lstat,
  open,
  readFile,
  realpath,
  unlink,
  writeFile,
} from "node:fs/promises";
import { isIPv4 } from "node:net";
import { URL } from "node:url";
import { parseEnv } from "node:util";
import { generateManagedIngressFiles } from "../../../packages/server-setup-core/src/ingress-management.mjs";
import { importServerSetupReview } from "../../../packages/server-setup-core/src/runtime-review.mjs";
import {
  httpServiceStatus,
  httpSocketUnit,
} from "../../scripts/http-services.mjs";
import {
  acquireMutationLock,
  acquireMutationLockOnHandle,
  applicationRuntimeGroup,
} from "../../scripts/mutation-lock.mjs";
import {
  publicAddressReturnStore,
  selectInstallationHostname,
} from "../../scripts/public-address-return-store.mjs";
import { hostnameCandidate } from "../../scripts/public-address-return.mjs";
import {
  installationStore,
  readSetupMachineId,
} from "../../scripts/server-install-files.mjs";
import { readSetupRuntimeOverrides } from "../../scripts/server-setup-state.mjs";
import {
  setupRuntimeUnits,
  setupIngressUnit,
} from "../../scripts/server-setup-units.mjs";
import { UpdaterSlots } from "../../scripts/updater-slots.mjs";
import { managedIngressFixtureEnvironment } from "../retained-ingress-fixture.mjs";
import { prepareCiCertificate } from "../standalone-https.mjs";
import { isMainModule } from "../../scripts/is-main-module.mjs";

const oldName = "before.renderer.test";
const newName = "after.renderer.test";
const issuerName = "issuer.renderer.test";
const cert = "/usr/local/share/ca-certificates/renderer-hostname.crt";
const key = "/etc/latex-renderer/ci/hostname.key";
const marker = "/run/hostname-acceptance.json";
const current = "/opt/latex-renderer/current";
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function guest() {
  assert(process.getuid() === 0 && (await lstat("/.dockerenv")).isFile());
  const file = "/etc/latex-renderer-ci-host.json";
  const info = await lstat(file);
  assert(info.isFile() && info.uid === 0 && (info.mode & 0o777) === 0o600);
  const host = JSON.parse(await readFile(file, "utf8"));
  assert(/^\d+$/.test(host.runId) && host.runId === process.env.GITHUB_RUN_ID);
  assert(
    host.bootId ===
      (await readFile("/proc/sys/kernel/random/boot_id", "utf8")).trim(),
  );
  return host;
}

export async function preparePair(original, run) {
  await guest();
  assert(
    process.env.HOSTNAME_ACCEPTANCE === "true" &&
      process.env.INGRESS_REHEARSAL === "true" &&
      process.env.TRANSITION_PHASE === "apply" &&
      process.env.RUNNER_ENVIRONMENT === "github-hosted" &&
      process.env.GITHUB_ACTIONS === "true" &&
      process.env.GITHUB_WORKFLOW_REF?.includes(
        "/server-update-validation.yml@refs/heads/",
      ) &&
      process.argv[1] ===
        "/home/runner/work/transition/deploy/ci/update-e2e.mjs",
  );
  const pair = hostnamePair(original, process.env.HOSTNAME_BRIDGE);
  run("/usr/bin/systemctl", "stop", "nginx.service");
  prepareCiCertificate((cmd, args) => run(cmd, ...args), oldName, key, cert, [
    newName,
    issuerName,
  ]);
  run("/usr/sbin/update-ca-certificates");
  await appendFile(
    "/etc/hosts",
    "\n" + [pair.address, oldName, newName, issuerName].join(" ") + "\n",
  );
  return { key, cert, ...pair };
}

function lan(bridge, publicOrigin) {
  const [address, client, extra] = bridge.split(" ");
  assert(extra === undefined);
  assert(isIPv4(address) && isIPv4(client) && client !== address);
  return {
    format: 1,
    mode: "standalone",
    publicOrigin,
    accessScope: "lan",
    tlsProvider: "custom",
    listenAddress: address,
    allowedNetworks: [address + "/32", client + "/32"],
  };
}

export function hostnamePair(original, bridge) {
  assert(original && !/^\s*INGRESS_/m.test(original));
  const values = parseEnv(original);
  assert(
    values.ADMIN_API_ENABLED === "true" &&
      values.ADMIN_API_URL === values.PUBLIC_ORIGIN,
  );
  const review = lan(bridge, "https://" + oldName + ":8443");
  const environment = managedIngressFixtureEnvironment(original, "", review);
  const { deployment } = importServerSetupReview(environment);
  assert.deepEqual(deployment.ingress, review);
  const auth = deployment.authentication.authentication;
  assert(
    auth.backend === "native" && auth.passwordEnabled && !auth.oidcEnabled,
  );
  assert(
    deployment.authentication.deployment.adminApiUrl === review.publicOrigin,
  );
  return {
    address: review.listenAddress,
    environment,
    pair: generateManagedIngressFiles(review),
  };
}

function restartArguments() {
  // An upgraded guest can still own port 3101 through admin-web.socket,
  // even while its service is idle. Resolve it again for each policy.
  const units = setupRuntimeUnits.map((unit) =>
    unit === "latex-renderer-web.service"
      ? httpServiceStatus(unit).service
      : unit,
  );
  return ["restart", ...units, setupIngressUnit];
}

export async function startPair(ownerId, run, stage) {
  const host = await guest();
  assert(/^user_[0-9a-f]{32}$/.test(ownerId));
  await stage("hostname-web-selection");
  const args = restartArguments();
  await stage("hostname-restart");
  run("/usr/bin/systemctl", ...args);
  await stage("hostname-marker");
  await writeFile(
    marker,
    JSON.stringify({ ...host, ownerId, bridge: process.env.HOSTNAME_BRIDGE }),
    { flag: "wx", mode: 0o600 },
  );
}

async function inspect(bridge) {
  const setup = installationStore(applicationRuntimeGroup());
  const lock = await acquireMutationLock();
  try {
    await setup.checkSetupJournals();
    const environment = await setup.read(setup.slot("environment"));
    const review = importServerSetupReview(environment);
    const { ingress, authentication } = review.deployment;
    const { backend, passwordEnabled, oidcEnabled } =
      authentication.authentication;
    assert.deepEqual(ingress, lan(bridge, ingress.publicOrigin));
    assert(backend === "native" && passwordEnabled);
    const secret = await setup.read(setup.slot("oidcSecret"));
    assert(
      oidcEnabled
        ? /^[\w-]{43}$/.test(secret) &&
            authentication.authentication.oidc.issuer ===
              "https://" + issuerName + ":9443"
        : secret === null,
    );
    const values = parseEnv(environment);
    for (const name of [
      "PUBLIC_ORIGIN",
      "ADMIN_API_URL",
      "RENDERER_PUBLIC_URL",
    ])
      assert(values[name] === ingress.publicOrigin);
    assert(values.ADMIN_API_ENABLED === "true");
    const files = generateManagedIngressFiles(ingress);
    for (const [name, value] of Object.entries(files))
      assert((await setup.read(setup.slot(name))) === value);
    const leaf = new X509Certificate(
      await setup.read(setup.slot("certificate")),
    );
    assert(
      leaf.checkHost(oldName) === oldName &&
        leaf.checkHost(newName) === newName &&
        leaf.checkHost(issuerName) === issuerName,
    );
    const prior = await publicAddressReturnStore(setup).read(
      await readSetupMachineId(),
      environment,
    );
    const overrides = await readSetupRuntimeOverrides(review);
    const { commit, version, validationOnly } = JSON.parse(
      await readFile(current + "/.latex-renderer-release.json", "utf8"),
    );
    assert(validationOnly === true);
    const { current: slot } = await new UpdaterSlots(
      "/opt/latex-renderer/updater",
      0,
    ).state();
    const common = {
      bridge,
      leaf: hash(leaf.raw),
      overrides,
      release: await realpath(current),
    };
    const before = "https://" + oldName + ":8443";
    const policy =
      ingress.publicOrigin === before
        ? review
        : hostnameCandidate(environment, before);
    return {
      bridge,
      commit,
      oidcEnabled,
      version,
      slot,
      leaf: common.leaf,
      release: common.release,
      origin: ingress.publicOrigin,
      mode: values.RENDERER_RUNTIME_MODE,
      configuration: hash(JSON.stringify({ ...common, environment, files })),
      policy: hash(JSON.stringify({ ...common, policy })),
      prior: prior && JSON.parse(prior),
    };
  } finally {
    await lock.release();
  }
}

export function dualEnvironment(original) {
  const { deployment } = importServerSetupReview(original);
  assert(
    deployment.authentication.authentication.passwordEnabled &&
      !deployment.authentication.authentication.oidcEnabled,
  );
  const next =
    original
      .replace(
        /^(?:AUTH_MODE|AUTH_BACKEND|AUTH_PASSWORD_ENABLED|AUTH_OIDC_ENABLED)=.*\n?/gm,
        "",
      )
      .trimEnd() +
    "\nAUTH_BACKEND=native\nAUTH_PASSWORD_ENABLED=true\nAUTH_OIDC_ENABLED=true\n" +
    "OIDC_ISSUER=https://" +
    issuerName +
    ":9443\nOIDC_CLIENT_ID=hostname-review\nOIDC_ALLOWED_ALGORITHMS=ES256\n";
  const checked = importServerSetupReview(next).deployment;
  assert.deepEqual(checked.ingress, deployment.ingress);
  assert(
    checked.authentication.authentication.oidcEnabled &&
      checked.authentication.authentication.passwordEnabled,
  );
  return next;
}

// Only between completed round trips. Leave the hostname pair, return slot
// and setup journal untouched. The installed services read the new policy.
let provisioning;
async function provisionDual(bridge, ownerId) {
  provisioning = "dual-inspect";
  const initial = await inspect(bridge);
  assert(
    !initial.oidcEnabled &&
      initial.prior === null &&
      initial.origin === "https://" + oldName + ":8443",
  );
  provisioning = "dual-lock";
  const setup = installationStore(applicationRuntimeGroup());
  const lock = await acquireMutationLock();
  try {
    provisioning = "dual-environment";
    const env = setup.slot("environment"),
      secret = setup.slot("oidcSecret");
    const original = await setup.read(env);
    const next = dualEnvironment(original);
    async function check() {
      await setup.checkSetupJournals();
      assert((await setup.read(env)) === original);
      assert(
        (await publicAddressReturnStore(setup).read(
          await readSetupMachineId(),
          original,
        )) === null,
      );
    }
    provisioning = "dual-preflight";
    await check();
    assert((await setup.read(secret)) === null);
    provisioning = "dual-secret";
    await setup.write(
      secret,
      randomBytes(32).toString("base64url"),
      check,
      undefined,
      { exclusive: true },
    );
    provisioning = "dual-link";
    const result = await databaseAction("link", ownerId).catch((error) => {
      for (const step of [
        "identities",
        "invitation",
        "principal",
        "first-owner",
        "second-owner",
        "commit",
      ])
        if (error.stdout === step) provisioning = "dual-link-" + step;
      throw error;
    });
    provisioning = "dual-publish";
    await setup.write(env, next, check, undefined, { exclusive: true });
    provisioning = "dual-unlock";
    return result;
  } finally {
    await lock.release();
  }
}

// A failed terminal remains failed. Sample the same read-only checks under
// a new lock, without running setup, staging files or requesting approval.
async function diagnosePlan(bridge) {
  let stage = "lock";
  let lock, pin;
  try {
    lock = await acquireMutationLock();
    stage = "release";
    const {
      controlledServerSetupRelease,
      createInitialServerSetupHost,
      lockedInstallationHost,
      serverSetupEnvironmentFile,
    } = await import("../../scripts/server-setup-initial-host.mjs");
    const release = await controlledServerSetupRelease();
    stage = "pin";
    pin = await acquireMutationLockOnHandle(
      await open(
        "/opt/latex-renderer/generation-locks/" + hash(release) + ".lock",
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      ),
      { shared: true },
    );
    stage = "accounts";
    const read = (path, ...args) =>
      execFileSync(path, args, {
        encoding: "utf8",
        timeout: 5000,
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    const account = (name) => {
      const uid = Number(read("/usr/bin/id", "-u", name));
      assert(Number.isSafeInteger(uid) && uid > 0);
      return uid;
    };
    const gid = applicationRuntimeGroup();
    const identity = {
      release,
      gid,
      uid: account("latex-renderer"),
      databasePath: "/var/lib/latex-renderer/renderer.sqlite3",
    };
    const updater = account("latex-renderer-update");
    const worker = account("latex-render-worker");
    const setup = installationStore(gid);
    const host = lockedInstallationHost(
      { kind: "ingress" },
      setup,
      lock,
      identity,
    );
    stage = "selection";
    const environment = await setup.read(setup.slot("environment"));
    const review = importServerSetupReview(environment);
    const origin = review.deployment.ingress.publicOrigin;
    assert(
      [oldName, newName].some((name) => origin === "https://" + name + ":8443"),
    );
    assert.deepEqual(review.deployment.ingress, lan(bridge, origin));
    const { candidate } = await selectInstallationHostname(
      setup,
      host,
      origin === "https://" + oldName + ":8443"
        ? { operation: "publish", publicOrigin: "https://" + newName + ":8443" }
        : { operation: "consume" },
    );
    stage = "update-settings";
    await setup.read(setup.slot("updateEnv"));
    stage = "snapshot";
    const files = await setup.snapshot(candidate);
    assert(files.environment === environment && files.lanConfig === null);
    stage = "environment";
    const after = serverSetupEnvironmentFile(
      "ingress",
      environment,
      candidate,
      worker,
    );
    stage = "review";
    const ingress = await createInitialServerSetupHost("ingress");
    const plan = await ingress.inspect(candidate, {});
    assert(plan.pendingId === null && !plan.unchanged);
    stage = "database";
    const { databaseIdentity } =
      await import("../../scripts/oidc-confirmation.mjs");
    databaseIdentity(identity);
    const database = await lstat(identity.databasePath);
    assert(
      database.gid === gid && [0o640, 0o660].includes(database.mode & 0o7777),
    );
    stage = "runtime";
    const { installationUnitActive } =
      await import("../../scripts/server-install-transaction.mjs");
    const systemctl = (...args) => read("/usr/bin/systemctl", ...args);
    const show = (unit, key) =>
      systemctl("show", "--property=" + key, "--value", unit);
    const recovery = "latex-renderer-authentication-recovery.service";
    const units = [...setupRuntimeUnits, setupIngressUnit];
    for (const unit of units) {
      const load = show(unit, "LoadState");
      assert(load === "loaded");
      assert(
        httpSocketUnit(unit)
          ? httpServiceStatus(unit, { run: systemctl }).active
          : installationUnitActive(load, show(unit, "ActiveState")),
      );
    }
    stage = "recovery";
    const { requireServerSetupRecoveryOrdering } =
      await import("../../scripts/configure-authentication.mjs");
    requireServerSetupRecoveryOrdering(
      show(recovery, "Before"),
      show("latex-renderer-api.service", "Requires"),
      units,
    );
    assert(show(setupIngressUnit, "Requires").split(/\s+/).includes(recovery));
    assert(
      installationUnitActive(
        show(recovery, "LoadState"),
        show(recovery, "ActiveState"),
      ),
    );
    stage = "sockets";
    const {
      verifyIngressInterface,
      verifyProductionIngressTls,
      checkIngressHttpsHealth,
    } = await import("../../scripts/server-ingress.mjs");
    verifyIngressInterface(candidate.deployment.ingress);
    const { assertServerSetupSockets } =
      await import("../../scripts/server-setup-network.mjs");
    assertServerSetupSockets(
      read("/usr/bin/ss", "-H", "-ltn"),
      candidate.deployment.ingress,
      { fresh: false, requireInternal: true, checkIngressPort: false },
    );
    stage = "key-directories";
    const { ServerSetupSecrets } =
      await import("../../scripts/server-setup-secrets.mjs");
    for (const directory of ["secrets", "ticket-keys"])
      await new ServerSetupSecrets(
        "/etc/latex-renderer/" + directory,
        gid,
        0,
        0,
        true,
      ).directory();
    stage = "tls";
    for (const value of [review, candidate])
      verifyProductionIngressTls(value.deployment.ingress, gid);
    stage = "https";
    await checkIngressHttpsHealth(origin);
    stage = "reader-state";
    const { inspectReturnReaders } =
      await import("../../scripts/public-address-return-readers.mjs");
    const readers = await inspectReturnReaders(
      "/",
      release,
      updater,
      systemctl,
      (name) => {
        stage = name;
      },
    );
    stage = "owner";
    await host.returnOwnerEvidence(setup, environment, after);
    stage = "worker";
    const { baselineWorker } =
      await import("../../scripts/public-address-return-observer.mjs");
    await baselineWorker(
      setup,
      identity,
      files,
      globalThis.AbortSignal.timeout(10000),
    );
    stage = "reader-recheck";
    assert(
      (await inspectReturnReaders("/", release, updater, systemctl)) ===
        readers,
    );
    return { stage: "not-reproduced" };
  } catch {
    return { stage };
  } finally {
    try {
      await pin?.release();
    } finally {
      await lock?.release();
    }
  }
}

async function action() {
  const host = await guest();
  assert(
    process.argv[1] ===
      "/home/runner/work/transition/deploy/ci/test-hosts/hostname-fixture.mjs",
  );
  const info = await lstat(marker);
  assert(info.isFile() && info.uid === 0 && (info.mode & 0o777) === 0o600);
  const { ownerId, bridge, ...saved } = JSON.parse(
    await readFile(marker, "utf8"),
  );
  assert.deepEqual(saved, host);
  const command = process.argv[2];
  if (command === "diagnose-plan") return diagnosePlan(bridge);
  if (command === "inspect") return { ...(await inspect(bridge)), ownerId };
  if (command === "dual") return provisionDual(bridge, ownerId);
  if (command === "activate") {
    provisioning = "activate-inspect";
    assert((await inspect(bridge)).oidcEnabled);
    provisioning = "activate-selection";
    const args = restartArguments();
    provisioning = "activate-restart";
    execFileSync("/usr/bin/systemctl", args, {
      stdio: "ignore",
      timeout: 90000,
    });
    return { activated: true };
  }
  assert(command === "revoke" || command === "retire");
  const revoked = await databaseAction(command, ownerId);
  if (command === "retire") {
    await unlink("/etc/latex-renderer/ci/password");
    const store = installationStore(applicationRuntimeGroup());
    const secret = store.slot("oidcSecret");
    if ((await store.read(secret)) !== null)
      await store.write(secret, null, undefined, undefined, {
        exclusive: true,
      });
  }
  return revoked;
}

async function databaseAction(command, ownerId) {
  // Stay at application privilege for SQLite writes, including the WAL.
  const result = execFileSync(
    "/usr/sbin/runuser",
    [
      "-u",
      "latex-renderer",
      "--",
      "/usr/local/bin/node",
      "--input-type=module",
      "-",
      command,
      ownerId,
    ],
    {
      input: await readFile(new URL("./hostname-revoke.mjs", import.meta.url)),
      stdio: ["pipe", "pipe", "ignore"],
      cwd: current,
      timeout: 15000,
      encoding: "utf8",
    },
  );
  return JSON.parse(result);
}
if (isMainModule(import.meta.url)) {
  try {
    process.stdout.write(JSON.stringify(await action()));
  } catch {
    if (provisioning)
      process.stdout.write(JSON.stringify({ failed: provisioning }));
    process.exitCode = 1;
  }
}
