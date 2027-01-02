import { createHash } from "node:crypto";
import {
  chmod,
  cp,
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import {
  stageHostMutationBoot,
  stageLegacyUnitPolicy,
} from "../deploy/scripts/host-mutation-policy.mjs";
import { installUpdaterBootstrap } from "../deploy/scripts/install-updater-bootstrap.mjs";
import { acquireMutationLockOnHandle } from "../deploy/scripts/mutation-lock.mjs";
import { inspectReturnReaders } from "../deploy/scripts/public-address-return-readers.mjs";
import { recordTrustedBuild } from "../deploy/scripts/release-assembly.mjs";
import { publishRelease } from "../deploy/scripts/release-publication.mjs";
import {
  captureReleaseRetention,
  collectReleases,
} from "../deploy/scripts/release-retention.mjs";
import {
  UpdaterSlots,
  updaterEnvelope,
} from "../deploy/scripts/updater-slots.mjs";

const uid = process.getuid?.() ?? 0;
const currentId = "v7.8.9-aaaaaaaaaaaa";
const priorId = "v7.8.8-bbbbbbbbbbbb";
const entry = "deploy/scripts/server-install-transaction.mjs";
const boot = "host-mutation-boot.mjs";
const service = "latex-renderer-authentication-recovery";
const updaterFiles = [
  "deploy/scripts/update-manager.mjs",
  "deploy/scripts/update-manager-helper.mjs",
  "deploy/scripts/release-retention.mjs",
  "deploy/scripts/prepare-host.sh",
  "deploy/scripts/deploy-production-release.sh",
  "deploy/scripts/updater-slot-entry.mjs",
  "deploy/scripts/legacy-mutation-holder.mjs",
  "deploy/scripts/mutation-lock.mjs",
];
const operationId = "updop_1700000000000_abcdefgh";
const paths = [
  ...updaterFiles,
  "deploy/scripts/update-manager-helper-launcher.sh",
  ...[
    "server-install-store",
    "updater-bootstrap",
    "updater-entry",
    "updater-slots",
    "published-release",
    "release-attestation",
    "release-version",
    "release-archive",
    "server-install-transaction",
    "server-install-files",
    "public-address-return",
    "public-address-return-store",
    "public-address-return-health",
    "public-address-return-observer",
    "public-address-return-evidence",
    "public-address-return-host",
    "public-address-return-terminal",
    "authentication-return-terminal",
    "public-address-session",
    "oidc-recovery-server",
    "oidc-confirmation",
    "server-setup-state",
    "check-remote-mcp",
    "ingress-serving-routes",
    "ingress-route-evidence",
    "ingress-transport",
    "ingress-socket-evidence",
    "ingress-worker-evidence",
    "ingress-legacy-reload",
    "server-setup-units",
    "server-setup-initial-host",
    "host-mutation-boot",
    "server-setup-recovery",
    "setup-recovery-activation",
    "n624-latex-server",
    "server-setup",
    "server-setup-web",
    "server-setup-operations",
    "server-setup-prepare",
    "validate-production-profile",
    "configure-authentication",
    "authentication-owner-readiness",
    "server-config-cli",
    "server-setup-network",
    "http-services",
    "server-setup-owner",
    "server-setup-provision-owner",
    "is-main-module",
    "image-manager-recovery",
    "host-runtime-generation",
    "refresh-host-runtime",
  ].map((name) => "deploy/scripts/" + name + ".mjs"),
  ...[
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
  ].map((name) => "packages/server-setup-core/src/" + name + ".mjs"),
  "deploy/scripts/privileged-runtime.py",
  "deploy/scripts/prepare-legacy-upgrade.py",
  "deploy/scripts/upgrade-updater.mjs",
  "deploy/systemd/" + service + ".service",
  "packages/auth/src/password-kdf.mjs",
  "packages/shared/src/standalone-probe.mjs",
];

async function put(path: string, bytes: string | Buffer) {
  await mkdir(dirname(path), { recursive: true, mode: 0o750 });
  await writeFile(path, bytes, { mode: 0o640 });
}

async function installed(fault = "") {
  const root = await mkdtemp(join(await realpath(tmpdir()), "return-readers-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const app = join(root, "opt/latex-renderer");
  const releasesRoot = join(app, "releases");
  const currentLink = join(app, "current");
  const release = join(releasesRoot, currentId);
  const prior = join(releasesRoot, priorId);
  const statePath = join(app, "update-staging/release-retention.json");
  const controller = join(
    root,
    "var/lib/latex-renderer/update-manager/state.json",
  );
  const policy = join(app, "updater/host-mutation-v1");
  const slots = new UpdaterSlots(join(app, "updater"), uid);
  const first = fault === "fresh" || fault === "sole release";
  const disabled =
    first ||
    [
      "disabled",
      "disabled old fallback",
      "schema veto",
      "queued",
      "finishing",
      "unguarded helper",
    ].includes(fault);
  const operation = join(
    dirname(controller),
    "operations",
    operationId + ".json",
  );
  const journalRoot = join(app, "update-staging/release-publications");
  await mkdir(releasesRoot, { recursive: true, mode: 0o750 });
  await mkdir(journalRoot, { recursive: true, mode: 0o700 });
  for (const id of first ? [currentId] : [currentId, priorId]) {
    const source = join(root, "source-" + id);
    for (const path of paths)
      await put(
        join(source, path),
        await readFile(new URL("../" + path, import.meta.url)),
      );
    for (const path of [
      "packages/auth/dist/bootstrap-owner.js",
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
      "packages/database/dist/index.js",
    ])
      await put(join(source, path), "// fixture\n");
    // A perfectly valid publication receipt and protocol-2 boot entry are
    // insufficient when the transaction reader lacks commit completion.
    if (
      ((fault === "old fallback" || fault === "disabled old fallback") &&
        id === priorId) ||
      (fault === "old active" && id === currentId)
    )
      await put(join(source, entry), "export const recoveryProtocol = 2;\n");
    if (fault === "old gate" && id === priorId)
      await put(
        join(source, "deploy/scripts/public-address-return-health.mjs"),
        "// generic health only\n",
      );
    if (fault === "substituted socket verifier" && id === priorId)
      await put(
        join(source, "deploy/scripts/ingress-socket-evidence.mjs"),
        "export function ownedSocket() { return null; }\n",
      );
    if (fault === "substituted installation observer" && id === priorId)
      await put(
        join(source, "deploy/scripts/public-address-return-observer.mjs"),
        "// missing worker verification\n",
      );
    if (fault === "mixed owner producer" && id === priorId)
      await put(
        join(source, "apps/admin-api/dist/services/hostname-evidence.js"),
        "// stale owner events\n",
      );
    if (fault === "old evidence reader" && id === priorId)
      await put(
        join(source, "deploy/scripts/public-address-return-evidence.mjs"),
        "// missing session checks\n",
      );
    if (fault === "old hostname terminal" || fault === "old hostname adapter")
      await put(
        join(
          source,
          "deploy/scripts/public-address-return-" +
            (fault === "old hostname terminal" ? "terminal" : "host") +
            ".mjs",
        ),
        "// stale confirmation\n",
      );
    if (fault === "mixed dispatch" && id === priorId)
      await put(
        join(source, "deploy/scripts/server-config-cli.mjs"),
        "throw new Error('old');\n",
      );
    if (fault === "old Web recovery" && id === priorId)
      await put(
        join(source, "deploy/scripts/server-setup-web.mjs"),
        "// generic session recovery only\n",
      );
    if (fault === "old foreground")
      await put(
        join(source, "deploy/scripts/server-setup-operations.mjs"),
        "throw new Error('old');\n",
      );
    const version = id === currentId ? "7.8.9" : "7.8.8";
    const commit = (id === currentId ? "a" : "b").repeat(40);
    if (fault === "unguarded helper")
      await put(
        join(source, "deploy/scripts/update-manager-helper.mjs"),
        "// old helper\n",
      );
    const mixed = fault === "mixed host preparation" && id === currentId;
    if (mixed || (fault === "previous host preparation" && id === currentId)) {
      // Restore only the former timeout block before sealing both copies.
      const path = join(source, "deploy/scripts/prepare-host.sh");
      const previous = (await readFile(path, "utf8")).replace(
        "if ! grep -q '^RENDERER_JOB_TIMEOUT_SECONDS=",
        () => `if grep -Eq '^RENDERER_JOB_TIMEOUT_SECONDS=(180|300)$' /etc/latex-renderer/renderer.env; then
  sed -Ei 's/^RENDERER_JOB_TIMEOUT_SECONDS=(180|300)$/RENDERER_JOB_TIMEOUT_SECONDS=420/' /etc/latex-renderer/renderer.env
elif ! grep -q '^RENDERER_JOB_TIMEOUT_SECONDS=`,
      );
      expect(createHash("sha256").update(previous).digest("hex")).toBe(
        "20b6327d45d22c830c6b1ebbca8731d057a8b8a674c9b81d2a9a2384170f1eec",
      );
      await put(path, previous);
    }
    if (fault === "changed host preparation" && id === currentId) {
      const path = join(source, "deploy/scripts/prepare-host.sh");
      await put(path, (await readFile(path, "utf8")) + "# unreviewed\n");
    }
    if (fault === "changed slot dispatch" && id === currentId) {
      const path = join(source, "deploy/scripts/updater-slot-entry.mjs");
      await put(path, (await readFile(path, "utf8")) + "// unreviewed\n");
    }
    const metadata = { schemaVersion: 1, version, commit };
    await put(join(source, "package.json"), JSON.stringify({ version }));
    await put(
      join(source, ".latex-renderer-release.json"),
      JSON.stringify(
        {
          ...metadata,
          tag: "v" + version,
          repository: "n624-dev/latex-renderer",
          rollbackCompatible: !disabled,
          buildReceiptTransitionVersion: "1.7.3",
          minimumApplicationVersion: "1.7.3",
          requiredNodeMajor: 24,
          supportedNodeMajors: [24, 26],
          provenance: "github-artifact-attestation",
        },
        null,
        2,
      ) + "\n",
    );
    await put(
      join(source, "deploy/updater-files.json"),
      JSON.stringify(updaterFiles) + "\n",
    );
    const envelope = await updaterEnvelope(source, metadata);
    if (mixed) {
      // A valid old slot and a valid new release must not be combined.
      await slots.nominate(await slots.stage(source, envelope));
      const path = "deploy/scripts/prepare-host.sh";
      await put(
        join(source, path),
        await readFile(new URL("../" + path, import.meta.url)),
      );
    }
    await put(
      join(source, ".latex-renderer-updater.json"),
      JSON.stringify(envelope) + "\n",
    );
    await recordTrustedBuild(source, {
      archiveSha256: "a".repeat(64),
      buildOutputTreeSha256: "b".repeat(64),
      signerSha256: null,
    });
    await publishRelease({
      source,
      releaseId: id,
      releasesRoot,
      journalRoot,
      copy: (from, to) => cp(from, to, { recursive: true }),
    });
    if (id === currentId && !mixed)
      await slots.nominate(await slots.stage(release, envelope));
  }
  const retention = { releasesRoot, currentLink, statePath };
  await installUpdaterBootstrap(release, slots, () => Promise.resolve());
  if (fault !== "fresh") {
    if (!first) await symlink(prior, currentLink);
    await captureReleaseRetention({ ...retention, now: 1 });
    if (!first) await unlink(currentLink);
  }
  await symlink(first ? release : "releases/" + currentId, currentLink);
  if (fault !== "fresh")
    await collectReleases({
      ...retention,
      releaseId: currentId,
      now: 2,
      mountPaths: [],
    });
  const pinPath = (path: string) =>
    join(
      app,
      "generation-locks",
      createHash("sha256").update(path).digest("hex") + ".lock",
    );
  for (const path of first ? [release] : [release, prior]) {
    await put(pinPath(path), "");
    await chmod(pinPath(path), 0o600);
  }
  async function pin(path: string) {
    const lock = await acquireMutationLockOnHandle(
      await open(pinPath(path), "r"),
      { shared: true },
    );
    onTestFinished(() => lock.release());
    return lock;
  }
  const selectedPin = await pin(release);
  const previous = first ? null : priorId;
  if (!first)
    await put(
      operation,
      JSON.stringify(
        {
          id: operationId,
          type: "apply",
          status: "succeeded",
          error: null,
          finishedAt: "2026-01-02T00:00:00.000Z",
        },
        null,
        2,
      ) + "\n",
    );
  await put(
    controller,
    JSON.stringify(
      {
        version: 1,
        policy: { channel: "stable", mode: "notify" },
        previousReleaseId: previous,
        previousRollbackCompatible:
          fault === "schema veto" || (!disabled && fault !== "controller veto"),
        lastOperationId: first ? null : operationId,
        lastError: null,
        updatedAt: "2026-01-02T00:00:00.000Z",
      },
      null,
      2,
    ) + "\n",
  );
  for (const marker of [
    "ready",
    "layout-ready",
    "host-tools-v1-ready",
    "policy-version",
  ]) {
    await put(join(policy, marker), "1\n");
    await chmod(join(policy, marker), 0o644);
  }
  for (const name of [boot, "mutation-lock.mjs"])
    await put(
      join(policy, name),
      await readFile(join(release, "deploy/scripts", name)),
    );
  const guard = join(root, "usr/local/libexec/privileged-runtime.py");
  await put(
    guard,
    await readFile(join(release, "deploy/scripts/privileged-runtime.py")),
  );
  await chmod(guard, 0o755);
  for (const [name, source] of [
    ["latex-renderer-updater-slot-entry.mjs", "updater-slot-entry.mjs"],
    ["latex-renderer-update-helper", "update-manager-helper-launcher.sh"],
  ] as const)
    await put(
      join(dirname(guard), name),
      await readFile(join(release, "deploy/scripts", source)),
    );
  const unit = join(root, "etc/systemd/system", service + ".service");
  await put(
    unit,
    await readFile(join(release, "deploy/systemd", service + ".service")),
  );
  await stageHostMutationBoot(async (name: string, text: string) => {
    if (name.startsWith(service))
      await put(join(root, "etc/systemd/system", name), text);
  });
  const show = (verb: string, property: string): string => {
    if (verb === "list-jobs")
      return fault === "queued"
        ? "42 " + service + "-finish.service start waiting"
        : "";
    if (verb === "list-units")
      return fault === "finishing"
        ? service + "-finish.service loaded activating start"
        : "";
    switch (property) {
      case "--property=ActiveState":
        return "active";
      case "--property=SubState":
        return "exited";
      case "--property=NeedDaemonReload":
        return "no";
      case "--property=FragmentPath":
        return unit;
      case "--property=DropInPaths":
        return unit + ".d/30-host-mutation.conf";
      case "--property=ExecStart":
        return "{ path=/usr/bin/python3 ; argv[]=/usr/bin/python3 -I -B -S /usr/local/libexec/privileged-runtime.py host-boot auth ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }";
      default:
        throw new Error("Unexpected inspection");
    }
  };
  const stages: string[] = [];
  const inspect = (serviceInspector = show) => {
    stages.length = 0;
    return inspectReturnReaders(root, release, uid, serviceInspector, (name) =>
      stages.push(name),
    );
  };
  return {
    show,
    stages,
    root,
    app,
    release,
    prior,
    releasesRoot,
    currentLink,
    statePath,
    controller,
    operation,
    slots,
    pin,
    selectedPin,
    journalRoot,
    policy,
    guard,
    inspect,
  };
}

it("binds both preflight recovery drop-ins to the recorded generation and loaded unit", async () => {
  const f = await installed("disabled old fallback");
  const tools = "/opt/latex-renderer/legacy-tools/" + "a".repeat(64);
  await mkdir(join(f.root, tools), { recursive: true });
  const files: Record<string, string> = {};
  const unit = join(f.root, "etc/systemd/system", service + ".service");
  const policy = ".d/zz-host-policy.conf";
  await stageLegacyUnitPolicy(async (name: string, template: string) => {
    if (!name.startsWith(service)) return;
    const path = "/etc/systemd/system/" + name;
    const text = template.replaceAll("@TOOLS@", tools);
    files[path] = createHash("sha256").update(text).digest("hex");
    await put(join(f.root, path), text);
    await chmod(join(f.root, path), 0o644);
  });
  const loaded = (verb: string, property: string) =>
    f.show(verb, property) +
    (property === "--property=DropInPaths" ? " " + unit + policy : "");
  const record = join(f.policy, "preflight.json");
  const save = () =>
    put(
      record,
      JSON.stringify({ policyVersion: 1, phase: "complete", tools, files }) +
        "\n",
    );
  await expect(f.inspect(loaded)).rejects.toThrow();
  expect(f.stages.at(-1)).toBe("reader-dropins");
  await save();
  await expect(f.inspect(loaded)).resolves.toMatch(/^[a-f0-9]{64}$/);
  await expect(f.inspect()).rejects.toThrow();
  expect(f.stages.at(-1)).toBe("reader-boot");
  const finish = "/etc/systemd/system/" + service + "-finish.service" + policy;
  const path = join(f.root, finish);
  const original = await readFile(path, "utf8");
  await unlink(path);
  await expect(f.inspect(loaded)).rejects.toThrow();
  await put(path, original);
  await chmod(path, 0o644);
  files[finish] = "b".repeat(64);
  await save();
  await expect(f.inspect(loaded)).rejects.toThrow();
  const changed = original.replaceAll(tools, tools.slice(0, -1) + "b");
  files[finish] = createHash("sha256").update(changed).digest("hex");
  await save();
  await writeFile(path, changed);
  await expect(f.inspect(loaded)).rejects.toThrow();
  expect(f.stages.at(-1)).toBe("reader-dropins");
});

it("pins the actual current and fallback readers and detects a byte-identical replacement", async () => {
  const f = await installed();
  const evidence = await f.inspect();
  expect(evidence).toMatch(/^[a-f0-9]{64}$/);
  expect(await f.inspect()).toBe(evidence);
  const path = join(f.prior, entry);
  await put(join(f.root, "replacement"), await readFile(path));
  await rename(join(f.root, "replacement"), path);
  expect(await f.inspect()).not.toBe(evidence);
  await writeFile(path, "changed");
  await expect(f.inspect()).rejects.toThrow();
});

it("accepts the previously reviewed host preparation in the selected slot and release", async () => {
  const f = await installed("previous host preparation");
  await expect(f.inspect()).resolves.toMatch(/^[a-f0-9]{64}$/);
});

it("rejects the interval between retention capture and a verified cutover", async () => {
  const f = await installed("disabled");
  await expect(f.inspect()).resolves.toMatch(/^[a-f0-9]{64}$/);
  await captureReleaseRetention(f);
  const interrupted = await readFile(f.statePath);
  await expect(f.inspect()).rejects.toThrow();
  expect(await readFile(f.statePath)).toEqual(interrupted);
});

it.each(["fresh", "sole release", "disabled", "disabled old fallback"])(
  "admits verified current-only recovery with %s and tolerates unrelated staging",
  async (fault) => {
    const f = await installed(fault);
    const before = await f.inspect();
    expect(before).toMatch(/^[a-f0-9]{64}$/);
    await put(join(f.app, "update-staging", "other-stage", "log"), "unrelated");
    await put(join(dirname(f.controller), "progress.json"), "{}");
    await put(
      join(
        f.root,
        "etc/latex-renderer/installation-transaction/journal.json.next",
      ),
      "staged",
    );
    expect(await f.inspect()).toBe(before);
    await symlink(f.release, f.currentLink + ".next");
    await rename(f.currentLink + ".next", f.currentLink);
    expect(await f.inspect()).not.toBe(before);
  },
);

it.each([
  "queued",
  "finishing",
  "unguarded helper",
  "candidate",
  "switch",
  "slot drift",
  "publication",
  "retention",
  "recovery",
  "preflight",
  "direct",
  "running",
  "interrupted",
  "no ledger",
  "false controller",
  "old pinned",
  "lost pin",
])(
  "blocks a conflicting selection or interrupted switch with %s",
  async (fault) => {
    const f = await installed(
      ["queued", "finishing", "unguarded helper"].includes(fault)
        ? fault
        : "disabled",
    );
    const slot = await f.slots.state();
    if (fault === "old pinned") await f.pin(f.prior);
    if (fault === "lost pin") await f.selectedPin.release();
    if (fault === "candidate")
      await f.slots.save({ ...slot, candidate: "c".repeat(64) });
    if (fault === "switch")
      await f.slots.save({
        ...slot,
        pending: { from: "c".repeat(64), previous: null },
      });
    if (fault === "slot drift")
      await writeFile(
        join(
          f.slots.root,
          "slots",
          slot.current,
          "deploy/scripts/update-manager-helper.mjs",
        ),
        "changed",
      );
    if (fault === "publication")
      await put(join(f.journalRoot, priorId + ".json"), "{}");
    if (fault === "retention") await put(f.statePath + ".next", "{}");
    if (fault === "recovery")
      await put(
        join(f.root, "var/lib/latex-renderer-update-recovery/operation.json"),
        "{}",
      );
    if (fault === "preflight") await put(join(f.policy, "intent.json"), "{}");
    if (fault === "direct")
      await put(
        join(f.root, "run/latex-renderer-direct-deployment.json"),
        JSON.stringify({ phase: "switching", exitCode: null }) + "\n",
      );
    if (fault === "running" || fault === "interrupted")
      await put(
        f.operation,
        JSON.stringify(
          {
            id: operationId,
            type: "apply",
            status: fault === "running" ? "running" : "failed",
            interrupted: fault === "interrupted",
            error: null,
          },
          null,
          2,
        ) + "\n",
      );
    if (fault === "no ledger") await unlink(f.statePath);
    if (fault === "false controller")
      await put(
        f.controller,
        (await readFile(f.controller, "utf8")).replace(priorId, currentId),
      );
    await expect(f.inspect()).rejects.toThrow();
    if (fault === "false controller")
      expect(f.stages.at(-1)).toBe("reader-controller");
    if (fault === "running") expect(f.stages.at(-1)).toBe("reader-operation");
    if (fault === "slot drift") expect(f.stages.at(-1)).toBe("reader-slot");
  },
);

it.each([
  "old fallback",
  "old active",
  "old foreground",
  "old Web recovery",
  "old gate",
  "substituted socket verifier",
  "substituted installation observer",
  "changed host preparation",
  "mixed host preparation",
  "changed slot dispatch",
  "mixed dispatch",
  "old hostname terminal",
  "old hostname adapter",
  "old evidence reader",
  "mixed owner producer",
  "schema veto",
  "controller veto",
])("rejects %s even in sealed published trees", async (fault) => {
  const f = await installed(fault);
  await expect(f.inspect()).rejects.toThrow(
    "Unverified installation recovery reader",
  );
  if (
    [
      "changed host preparation",
      "mixed host preparation",
      "changed slot dispatch",
    ].includes(fault)
  )
    expect(f.stages.at(-1)).toBe("reader-switch");
});

it("checks the independent packaged guard and refuses retained bootstrap work", async () => {
  const f = await installed();
  const packaged = join(f.root, "usr/lib/n624-latex/server/deploy/scripts");
  const guard = join(packaged, "privileged-runtime.py");
  for (const name of [
    "privileged-runtime.py",
    "prepare-legacy-upgrade.py",
    "upgrade-updater.mjs",
    "updater-slot-entry.mjs",
    "mutation-lock.mjs",
    "host-mutation-boot.mjs",
  ])
    await put(
      join(packaged, name),
      await readFile(join(f.release, "deploy/scripts", name)),
    );
  const previous = await f.inspect();
  await writeFile(guard, "old entry");
  await expect(f.inspect()).rejects.toThrow();
  const replacement = join(f.root, "replacement");
  await put(replacement, await readFile(f.guard));
  await rename(replacement, guard);
  expect(await f.inspect()).not.toBe(previous);
  await put(
    join(f.app, "updater/bootstrap-recovery/privileged-runtime.py"),
    "retained",
  );
  await expect(f.inspect()).rejects.toThrow();
});

it.each([
  "no fallback",
  "wrong controller",
  "wrong current",
  "missing receipt",
  "policy",
  "pending policy",
  "bootstrap mismatch",
  "guard",
  "override",
  "unloaded",
  "ambiguous ledger",
])("refuses uncertain recovery selection with %s", async (fault) => {
  const f = await installed();
  if (fault === "no fallback") await rm(f.prior, { recursive: true });
  if (fault === "wrong controller")
    await put(
      f.controller,
      (await readFile(f.controller, "utf8")).replace(priorId, currentId),
    );
  if (fault === "wrong current") {
    await unlink(f.currentLink);
    await symlink(f.prior, f.currentLink);
  }
  if (fault === "missing receipt")
    await unlink(join(f.release, ".host-prepare-source-complete"));
  if (fault === "policy")
    await writeFile(join(f.policy, boot), "export const recoveryProtocol = 2;");
  if (fault === "pending policy")
    await put(join(f.app, "updater/host-policy-installer.json"), "{}");
  if (fault === "bootstrap mismatch")
    await writeFile(
      join(f.slots.root, "bootstrap-v1/updater-slots.mjs"),
      "changed",
    );
  if (fault === "guard") await writeFile(f.guard, "old guard");
  if (fault === "override")
    await put(
      join(
        f.root,
        "etc/systemd/system",
        service + "-finish.service.d/99-other.conf",
      ),
      "ExecStart=",
    );
  if (fault === "ambiguous ledger")
    await writeFile(
      f.statePath,
      (await readFile(f.statePath, "utf8")).replace("{", '{"previous":null,'),
    );
  if (fault === "unloaded")
    await expect(
      inspectReturnReaders(f.root, f.release, uid, () => ""),
    ).rejects.toThrow();
  else await expect(f.inspect()).rejects.toThrow();
});

it("refuses release capture across interrupted recovery and preserves the journal verbatim", async () => {
  const f = await installed();
  const installationJournal = join(
    f.root,
    "etc/latex-renderer/installation-transaction/journal.json",
  );
  const ledger = await readFile(f.statePath);
  for (const phase of [
    "pending",
    "restoring-activation",
    "committed",
    "conflict",
  ]) {
    const bytes =
      phase === "conflict"
        ? "{"
        : JSON.stringify({ phase, publicAddressReturn: { contents: null } });
    await put(installationJournal, bytes);
    await expect(
      captureReleaseRetention({ ...f, installationJournal }),
    ).rejects.toThrow("Recover installation");
    expect(await readFile(installationJournal, "utf8")).toBe(bytes);
    expect(await readFile(f.statePath)).toEqual(ledger);
  }
});
