import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
  lstat,
  open,
  readdir,
  readFile,
  readlink,
  realpath,
  stat,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import {
  stageHostMutationBoot,
  stageLegacyUnitPolicy,
} from "./host-mutation-policy.mjs";
import { optionalStat, policyReadyContents } from "./host-mutation-boot.mjs";
import { acquireMutationLockOnHandle, sameInode } from "./mutation-lock.mjs";
import { assertTrustedBuild } from "./release-assembly.mjs";
import { releaseBuildPolicy } from "./release-build-policy.mjs";
import { buildReceiptName } from "./release-build-digest.mjs";
import {
  assertRollbackPublication,
  verifyPublishedRelease,
} from "./release-publication.mjs";
import { validateLedger } from "./release-retention.mjs";
import { UpdaterSlots } from "./updater-slots.mjs";
import { expectedUpdater } from "./updater-status.mjs";
import { installationSnapshotDigest } from "./server-install-transaction.mjs";

// The format-1 reader, machine verifier and guarded completion must be
// reviewed together. Hash the ordered sha256sum lines for these paths.
const protocolFiles = [
  "n624-latex-server.mjs",
  "server-config-cli.mjs",
  "server-install-store.mjs",
  "server-install-transaction.mjs",
  "server-install-files.mjs",
  "public-address-return.mjs",
  "public-address-return-store.mjs",
  "public-address-return-health.mjs",
  "public-address-return-observer.mjs",
  "public-address-return-evidence.mjs",
  "public-address-return-host.mjs",
  "public-address-return-terminal.mjs",
  "authentication-return-terminal.mjs",
  "public-address-session.mjs",
  "oidc-recovery-server.mjs",
  "oidc-confirmation.mjs",
  "server-setup-state.mjs",
  "check-remote-mcp.mjs",
  "ingress-serving-routes.mjs",
  "ingress-route-evidence.mjs",
  "ingress-transport.mjs",
  "ingress-socket-evidence.mjs",
  "ingress-worker-evidence.mjs",
  "ingress-legacy-reload.mjs",
  "server-setup-units.mjs",
  "server-setup-initial-host.mjs",
  "host-mutation-boot.mjs",
  "server-setup-recovery.mjs",
  "setup-recovery-activation.mjs",
  "server-setup-operations.mjs",
  "server-setup.mjs",
  "server-setup-web.mjs",
  "authentication-owner-readiness.mjs",
];
const protocolDigest =
  "dc60860bc0810e0ac91ee3f49dd205075011d76a7483edf65775622b66b49f74";
// The independently installed helper, not controller state, enforces the
// schema veto and checks both journals after acquiring its own lock.
const switchFiles = [
  "update-manager-helper.mjs",
  "release-retention.mjs",
  "prepare-host.sh",
  "deploy-production-release.sh",
  "updater-slot-entry.mjs",
  "legacy-mutation-holder.mjs",
  "mutation-lock.mjs",
];
// The previous prepare-host.sh reset 180/300 second job timeouts to 420.
// Both generations have the same locks, journal checks and rollback guard.
const switchDigests = [
  "acf6ebda9fce4ecdbec104be811aba309eb0223f7c560da47e1672fab4350e90",
  "26ac30040367d5f79cd04ae56e0ca71ea3f5d0449b65dc8ae1fd3aa807f90c93",
];
const dispatchFiles = [
  "privileged-runtime.py",
  "server-setup-prepare.mjs",
  "mutation-lock.mjs",
  "validate-production-profile.mjs",
  "deploy-production-release.sh",
  "configure-authentication.mjs",
  "server-setup-network.mjs",
  "http-services.mjs",
];
// Files also required by the guarded boot selector and the setup root check.
const prerequisites = [
  "deploy/scripts/server-setup-owner.mjs",
  "deploy/scripts/server-setup-provision-owner.mjs",
  "deploy/scripts/is-main-module.mjs",
  "deploy/scripts/image-manager-recovery.mjs",
  "deploy/scripts/host-runtime-generation.mjs",
  "deploy/scripts/refresh-host-runtime.mjs",
  "packages/auth/src/password-kdf.mjs",
  "packages/database/dist/index.js",
  "packages/auth/dist/bootstrap-owner.js",
];
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const namePattern = /^v\d+\.\d+\.\d+(?:-rc\.[1-9]\d*)?-[a-f0-9]{12}$/;
const service = "latex-renderer-authentication-recovery";

function requireReader(ok) {
  if (!ok) throw new Error("Unverified installation recovery reader");
}

function stamp(info) {
  // A temporary file in a parent directory is not a selector change.
  return [
    info.dev,
    info.ino,
    ...(info.isDirectory() ? [] : [info.ctimeNs, info.size]),
    info.mode,
    info.uid,
    info.gid,
  ].join(":");
}

// The installed adapter fixes all locations. Tests supply an isolated host
// tree and a read-only service inspector, never a list of compatible versions.
export async function inspectReturnReaders(
  root,
  release,
  updaterUid,
  systemctl,
  stage = () => undefined,
) {
  const uid = process.getuid();
  const app = join(root, "opt/latex-renderer");
  const releases = join(app, "releases");
  const current = join(app, "current");
  const locks = join(app, "generation-locks");
  const updater = join(app, "updater");
  const policy = join(updater, "host-mutation-v1");
  const staging = join(app, "update-staging");
  const controller = join(root, "var/lib/latex-renderer/update-manager");
  const observations = new Map();

  async function observe(path, owner = uid) {
    const info = await lstat(path, { bigint: true });
    requireReader(
      info.uid === BigInt(owner) &&
        (info.isSymbolicLink() || !(info.mode & 0o022n)),
    );
    const version = stamp(info);
    if (observations.has(path))
      requireReader(observations.get(path) === version);
    observations.set(path, version);
    return info;
  }

  async function directory(path) {
    if (path !== root && !observations.has(dirname(path))) {
      requireReader(dirname(path) !== path);
      await directory(dirname(path));
    }
    requireReader((await observe(path)).isDirectory());
  }

  async function read(path, limit = 1024 * 1024, controller = false) {
    const owner = controller ? updaterUid : uid;
    if (controller) {
      // Controller-owned state can veto the root ledger's choice only.
      requireReader(
        (await realpath(path)) === path &&
          (await observe(dirname(path), owner)).isDirectory(),
      );
    } else if (!observations.has(dirname(path))) await directory(dirname(path));
    const info = await observe(path, owner);
    requireReader(
      info.isFile() &&
        info.nlink === 1n &&
        info.size > 0n &&
        info.size <= BigInt(limit),
    );
    const file = await open(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      requireReader(stamp(await file.stat({ bigint: true })) === stamp(info));
      const data = Buffer.alloc(Number(info.size) + 1);
      const { bytesRead } = await file.read(data);
      requireReader(
        bytesRead === Number(info.size) &&
          stamp(await file.stat({ bigint: true })) === stamp(info),
      );
      return data.subarray(0, bytesRead);
    } finally {
      await file.close();
    }
  }

  async function json(path, { controller = false, indent = 0 } = {}) {
    const bytes = await read(
      path,
      controller ? 1024 * 1024 : 64 * 1024,
      controller,
    );
    const value = JSON.parse(bytes.toString("utf8"));
    requireReader(
      bytes.equals(Buffer.from(JSON.stringify(value, null, indent) + "\n")),
    );
    return value;
  }

  await directory(releases);
  requireReader((await observe(current)).isSymbolicLink());
  const selected = basename(release);
  requireReader(
    namePattern.test(selected) && release === join(releases, selected),
  );
  requireReader(
    [release, "releases/" + selected].includes(await readlink(current)),
  );
  requireReader((await realpath(current)) === release);

  async function reviewed(scripts, names, ...digests) {
    const sum = createHash("sha256");
    for (const name of names)
      sum.update(
        hash(await read(join(scripts, name))) +
          "  deploy/scripts/" +
          name +
          "\n",
      );
    const digest = sum.digest("hex");
    requireReader(digests.includes(digest));
    return digest;
  }

  async function inspectRelease(id) {
    stage("reader-manifest");
    const path = join(releases, id);
    await directory(path);
    const manifest = await json(join(path, ".latex-renderer-release.json"), {
      indent: 2,
    });
    const envelope = await json(join(path, ".latex-renderer-updater.json"));
    const pkg = JSON.parse(
      (await read(join(path, "package.json"))).toString("utf8"),
    );
    releaseBuildPolicy(manifest);
    requireReader(
      manifest.schemaVersion === 1 &&
        manifest.repository === "n624-dev/latex-renderer" &&
        pkg.version === manifest.version &&
        envelope.version === manifest.version &&
        envelope.commit === manifest.commit &&
        typeof manifest.rollbackCompatible === "boolean",
    );
    stage("reader-receipts");
    for (const file of [buildReceiptName, ".host-prepare-source-complete"])
      await json(join(path, file));
    await assertRollbackPublication(path, id, uid);
    stage("reader-publication");
    await verifyPublishedRelease(path, id);
    stage("reader-build");
    const proof = await assertTrustedBuild(path, id);
    stage("reader-prerequisites");
    for (const file of prerequisites)
      await read(join(path, file), 4 * 1024 * 1024);
    const scripts = join(path, "deploy/scripts");
    stage("reader-protocol");
    await reviewed(scripts, protocolFiles, protocolDigest);
    stage("reader-dispatch");
    const bootUnit = hash(
      await read(join(path, "deploy/systemd", service + ".service")),
    );
    const dispatch = [];
    // The sealed Admin producer must agree on every reachable release.
    for (const file of [
      "apps/admin-api/dist/server.js",
      "apps/admin-api/dist/app.js",
      "apps/admin-api/dist/auth/actor.js",
      "apps/admin-api/dist/routes/auth.js",
      "apps/admin-api/dist/routes/index.js",
      "apps/admin-api/dist/services/oidc-recovery.js",
      "apps/admin-api/dist/services/hostname-evidence.js",
      "packages/auth/dist/oidc-recovery-ipc.js",
      "packages/auth/dist/browser.js",
      "packages/auth/dist/oidc.js",
    ])
      dispatch.push(hash(await read(join(path, file))));
    for (const name of dispatchFiles)
      dispatch.push(hash(await read(join(scripts, name))));
    for (const name of [
      "index",
      "profile-shape",
      "runtime-review",
      "authentication-review",
      "ingress-review",
      "ingress-management",
      "ingress-nginx",
      "ingress-tls",
      "public-routing",
      "public-routing-nginx",
      "public-static-nginx",
      "lan-https",
      "backup-schedule",
    ])
      dispatch.push(
        hash(
          await read(
            join(path, "packages/server-setup-core/src", name + ".mjs"),
          ),
        ),
      );
    dispatch.push(
      hash(await read(join(path, "packages/shared/src/standalone-probe.mjs"))),
    );
    return {
      proof,
      dispatch,
      bootUnit,
      rollback: manifest.rollbackCompatible,
      slot: expectedUpdater(envelope).slotId,
    };
  }

  await directory(staging);
  await directory(policy);
  const retention = join(staging, "release-retention.json");
  const publications = join(staging, "release-publications");
  await directory(publications);
  const pending = [
    ...["installer", "bootstrap", "pending"].map((name) =>
      join(updater, "host-policy-" + name + ".json"),
    ),
    join(policy, "intent.json"),
    join(policy, "completing"),
    join(updater, "bootstrap-recovery"),
    retention + ".next",
    join(root, "var/lib/latex-renderer-update-recovery/operation.json"),
    join(root, "etc/latex-renderer/authentication-transaction/journal.json"),
  ];
  const preflight = join(policy, "preflight.json");
  let legacy;
  if (await optionalStat(preflight)) {
    stage("reader-preflight");
    const record = JSON.parse(
      (await read(preflight, 4 * 1024 * 1024)).toString("utf8"),
    );
    requireReader(record.policyVersion === 1 && record.phase === "complete");
    requireReader(
      typeof record.tools === "string" &&
        /^\/opt\/latex-renderer\/legacy-tools\/[a-f0-9]{64}$/.test(
          record.tools,
        ),
    );
    legacy = record;
    stage("reader-state");
  } else pending.push(preflight);
  const direct = join(root, "run/latex-renderer-direct-deployment.json");
  if (await optionalStat(direct)) {
    const record = await json(direct);
    requireReader(record.phase === "finished" && record.exitCode === 0);
  } else pending.push(direct);

  const ledger = (await optionalStat(retention)) ? await json(retention) : null;
  if (ledger !== null) requireReader(Array.isArray(ledger.deleting));
  const retained = ledger === null ? null : validateLedger(ledger);
  const prior = retained?.previous ?? null;
  if (retained) {
    requireReader(
      retained.successful[0]?.id === selected &&
        retained.deleting.length === 0 &&
        (prior === null
          ? retained.successful.length === 1
          : namePattern.test(prior) && retained.successful[1]?.id === prior),
    );
  } else pending.push(retention);

  // Match generation_lock() in the installed launcher. A running wizard
  // can outlive current. Probe only existing locks, never create or chmod.
  await directory(locks);
  async function checkPins(names) {
    for (const name of names.sort()) {
      const path = join(locks, hash(join(releases, name)) + ".lock");
      const info = await observe(path);
      requireReader(
        info.isFile() && info.nlink === 1n && (info.mode & 0o7777n) === 0o600n,
      );
      if (name === selected) {
        let pinned = false;
        for (const fd of await readdir("/proc/self/fd")) {
          const file = "/proc/self/fd/" + fd;
          const target = await readlink(file).catch((error) => {
            if (error.code !== "ENOENT") throw error;
          });
          if (target !== path) continue;
          const status = await readFile("/proc/self/fdinfo/" + fd, "utf8");
          if (
            sameInode(info, await stat(file, { bigint: true })) &&
            /^lock:\s+\d+: FLOCK\s+ADVISORY\s+READ\s+-?\d+\s+[a-f\d]+:[a-f\d]+:\d+\s+0 EOF$/im.test(
              status,
            )
          )
            pinned = true;
        }
        requireReader(pinned);
      } else {
        const handle = await open(
          path,
          constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        );
        const lock = await acquireMutationLockOnHandle(handle);
        try {
          requireReader(sameInode(info, await handle.stat({ bigint: true })));
        } finally {
          await lock.release();
        }
      }
    }
  }

  // The packaged launcher can use its own guard even with current installed.
  // A retained boot/resume tree is removed only by settled bootstrap cleanup.
  const packaged = join(root, "usr/lib/n624-latex/server");
  if (await optionalStat(packaged)) {
    for (const name of [
      "privileged-runtime.py",
      "prepare-legacy-upgrade.py",
      "upgrade-updater.mjs",
      "updater-slot-entry.mjs",
      "mutation-lock.mjs",
      "host-mutation-boot.mjs",
    ]) {
      const script = join("deploy/scripts", name);
      requireReader(
        (await read(join(packaged, script))).equals(
          await read(join(release, script)),
        ),
      );
    }
  } else pending.push(packaged);

  async function settled() {
    for (const path of pending) requireReader(!(await optionalStat(path)));
    requireReader(
      (await readdir(publications)).every(
        (name) => name === "publication.lock",
      ),
    );
    // The initial publisher creates current without a retention ledger.
    // Absence alone is insufficient on a host with another generation.
    const names = await readdir(releases);
    requireReader(
      names.includes(selected) &&
        names.every((name) => namePattern.test(name)) &&
        (prior === null ? names.length === 1 : names.includes(prior)),
    );
    await checkPins(names);
    // A transient finish carries its own absolute release even after a
    // current switch. Never assume that an existing job uses this reader.
    stage("reader-jobs");
    const finish = service + "-finish.service";
    requireReader(
      !systemctl(
        "list-jobs",
        "--no-legend",
        "--no-pager",
        service + ".service",
        finish,
      ).trim() &&
        !systemctl(
          "list-units",
          "--all",
          "--plain",
          "--no-legend",
          "--no-pager",
          finish,
        ).trim(),
    );
  }
  await settled();

  stage("reader-controller");
  const options = { controller: true, indent: 2 };
  const state = await json(join(controller, "state.json"), options);
  requireReader(
    state.version === 1 &&
      state.previousReleaseId === prior &&
      state.lastError === null,
  );
  if (state.lastOperationId !== null) {
    stage("reader-operation");
    const id = state.lastOperationId;
    requireReader(
      typeof id === "string" && /^updop_[A-Za-z0-9_-]{1,128}$/.test(id),
    );
    const operation = await json(
      join(controller, "operations", id + ".json"),
      options,
    );
    requireReader(
      operation.id === id &&
        operation.status === "succeeded" &&
        !operation.interrupted &&
        operation.error === null,
    );
  }

  const active = await inspectRelease(selected);
  stage("reader-selection");
  const slots = new UpdaterSlots(updater, uid);
  const selection = await json(join(updater, "state.json"));
  requireReader(
    JSON.stringify(selection) === JSON.stringify(await slots.state()) &&
      selection.pending === null &&
      selection.candidate === null &&
      selection.current === active.slot,
  );
  stage("reader-slot");
  await directory(join(updater, "slots", selection.current));
  const slot = await slots.verify(selection.current);
  await read(join(slot.root, "envelope.json"));
  stage("reader-switch");
  for (const name of switchFiles)
    requireReader(Object.hasOwn(slot.envelope.files, "deploy/scripts/" + name));
  const switchDigest = await reviewed(
    join(slot.root, "deploy/scripts"),
    switchFiles,
    ...switchDigests,
  );
  await reviewed(join(release, "deploy/scripts"), switchFiles, switchDigest);
  // Compact boot loads bootstrap-v1 before entering the application.
  stage("reader-bootstrap");
  for (const name of [
    "updater-bootstrap",
    "updater-entry",
    "updater-slots",
    "published-release",
    "release-attestation",
    "release-version",
    "release-archive",
    "mutation-lock",
  ]) {
    const installed = await read(join(updater, "bootstrap-v1", name + ".mjs"));
    requireReader(
      installed.equals(
        await read(join(release, "deploy/scripts", name + ".mjs")),
      ),
    );
  }
  stage("reader-helper");
  for (const [target, source] of [
    ["latex-renderer-updater-slot-entry.mjs", "updater-slot-entry.mjs"],
    ["latex-renderer-update-helper", "update-manager-helper-launcher.sh"],
  ])
    requireReader(
      (await read(join(root, "usr/local/libexec", target))).equals(
        await read(join(release, "deploy/scripts", source)),
      ),
    );

  // A controller veto alone cannot remove a possible application reader.
  // A false, receipt-bound manifest is independently enforced by the helper.
  stage("reader-rollback");
  requireReader(state.previousRollbackCompatible === active.rollback);
  let fallback = null;
  if (active.rollback) {
    requireReader(prior !== null);
    fallback = await inspectRelease(prior);
    stage("reader-fallback");
    requireReader(
      active.dispatch.every((digest, i) => digest === fallback.dispatch[i]) &&
        active.bootUnit === fallback.bootUnit,
    );
  }

  // Boot executes the installed policy copy before entering the selected
  // application. The queued finish uses that same absolute release root.
  stage("reader-markers");
  for (const marker of [
    "ready",
    "host-tools-v1-ready",
    "layout-ready",
    "policy-version",
  ]) {
    const path = join(policy, marker);
    requireReader(
      (await read(path)).toString() === policyReadyContents &&
        ((await observe(path)).mode & 0o7777n) === 0o644n,
    );
  }
  stage("reader-policy");
  for (const name of [
    "host-mutation-boot.mjs",
    "mutation-lock.mjs",
    "privileged-runtime.py",
  ]) {
    const installed = name.endsWith(".py")
      ? join(root, "usr/local/libexec", name)
      : join(policy, name);
    requireReader(
      (await read(installed)).equals(
        await read(join(release, "deploy/scripts", name)),
      ),
    );
  }
  stage("reader-unit");
  const unit = join(root, "etc/systemd/system", service + ".service");
  requireReader(hash(await read(unit)) === active.bootUnit);
  // update-preflight installs the same boot entry plus a generation binding
  // for both recovery units. The guard verifies the mounted tree on launch.
  const render = legacy ? stageLegacyUnitPolicy : stageHostMutationBoot;
  const expected = new Map();
  stage("reader-dropins");
  if (legacy) await directory(join(root, legacy.tools));
  await render(async (name, template) => {
    if (!name.startsWith(service)) return;
    const path = join(root, "etc/systemd/system", name);
    const text = legacy
      ? template.replaceAll("@TOOLS@", legacy.tools)
      : template;
    const bytes = await read(path);
    requireReader(bytes.equals(Buffer.from(text)));
    if (legacy) {
      requireReader(
        ((await observe(path)).mode & 0o7777n) === 0o644n &&
          legacy.files?.["/etc/systemd/system/" + name] === hash(bytes),
      );
    }
    const dir = dirname(path);
    if (!expected.has(dir)) expected.set(dir, new Map());
    expected.get(dir).set(path, text);
  });
  for (const [dir, entries] of expected) {
    stage("reader-dropins");
    const paths = [...entries.keys()].sort();
    const overrides = (await readdir(dir)).filter((entry) =>
      entry.endsWith(".conf"),
    );
    requireReader(
      overrides.length === paths.length &&
        paths.every((path) => overrides.includes(basename(path))),
    );
    if (dir === unit + ".d") {
      stage("reader-boot");
      const show = (property) =>
        systemctl(
          "show",
          "--property=" + property,
          "--value",
          service + ".service",
        ).trim();
      const command = entries
        .get(join(dir, "30-host-mutation.conf"))
        .split("ExecStart=")
        .at(-1)
        .trim();
      const start = show("ExecStart");
      requireReader(
        show("ActiveState") === "active" &&
          show("SubState") === "exited" &&
          show("NeedDaemonReload") === "no" &&
          show("FragmentPath") === unit &&
          show("DropInPaths") === paths.join(" ") &&
          start.startsWith(
            "{ path=/usr/bin/python3 ; argv[]=" +
              command +
              " ; ignore_errors=no ;",
          ) &&
          start.split("argv[]=").length === 2,
      );
    }
  }
  stage("reader-settled");
  await settled();
  stage("reader-stability");
  for (const [path, version] of observations)
    requireReader(stamp(await lstat(path, { bigint: true })) === version);
  return installationSnapshotDigest({
    readers: [...observations],
    active,
    fallback,
  });
}

export function installedReturnReaders(release, updaterUid, systemctl) {
  requireReader(
    process.getuid() === 0 && release === dirname(dirname(import.meta.dirname)),
  );
  return inspectReturnReaders("/", release, updaterUid, systemctl);
}
