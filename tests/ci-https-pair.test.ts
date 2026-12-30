import { execFileSync } from "node:child_process";
import {
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { packageUpdaterTools } from "../deploy/package-updater.mjs";
import { buildTreeDigest } from "../deploy/scripts/release-build-digest.mjs";
import {
  updaterEnvelope,
  UpdaterSlots,
} from "../deploy/scripts/updater-slots.mjs";
import { disableIngressRecord } from "../packages/server-setup-core/src/ingress-management.mjs";
import {
  controlPins,
  provisionControls,
  verifyControls,
  reviewedPair,
  checkPair,
  sha256,
} from "../deploy/ci/test-hosts/https-pair.mjs";
import {
  checkReader,
  requirePairGuest,
  verifyRuntime,
} from "../deploy/ci/test-hosts/https-pair-guest.mjs";
import { packagedServer } from "./fixtures/apt-server.js";
import { custom, lan } from "./fixtures/online-ingress.js";
import { managedCandidate } from "./fixtures/managed-version.js";

const ref = "refs/heads/https-pair";
const branch = {
  GITHUB_ACTIONS: "true",
  RUNNER_ENVIRONMENT: "github-hosted",
  GITHUB_RUN_ID: "123",
  GITHUB_WORKFLOW_REF:
    "n624-dev/latex-renderer/.github/workflows/server-update-validation.yml@" +
    ref,
  CI_UPDATE_BASELINE: "transition",
  TRANSITION_BASELINE: "earliest",
  TRANSITION_PHASE: "apply",
  TRANSITION_MODE: "classic",
  INGRESS_REHEARSAL: "true",
  HOSTNAME_ACCEPTANCE: "false",
};
it.each(["amd64", "arm64"])(
  "restricts %s to the first classic branch ingress guest",
  (architecture) => {
    requirePairGuest(branch, ref, architecture);
    for (const change of [
      { GITHUB_WORKFLOW_REF: "other/server-update-validation.yml@" + ref },
      {
        GITHUB_WORKFLOW_REF: branch.GITHUB_WORKFLOW_REF.replace(
          "update-validation",
          "release",
        ),
      },
      { RUNNER_ENVIRONMENT: "self-hosted" },
      { GITHUB_ACTIONS: "false" },
      { GITHUB_RUN_ID: "" },
      { HOSTNAME_ACCEPTANCE: "true" },
      { INGRESS_REHEARSAL: "false" },
      { TRANSITION_PHASE: "recovered" },
      { TRANSITION_MODE: "compact" },
      { TRANSITION_BASELINE: "latest" },
      { CI_UPDATE_BASELINE: "installed" },
    ])
      expect(() =>
        requirePairGuest({ ...branch, ...change }, ref, architecture),
      ).toThrow();
    expect(() =>
      requirePairGuest(branch, "refs/tags/v1", architecture),
    ).toThrow();
    expect(() => requirePairGuest(branch, ref, "riscv64")).toThrow();
  },
);

async function directory() {
  const root = await mkdtemp(join(tmpdir(), "https-controls-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return root;
}

const version = managedCandidate;
const target = {
  version,
  tag: "v" + version,
  commit: "a".repeat(40),
  digest: "sha256:" + "b".repeat(64),
};
const release = {
  schemaVersion: 1,
  repository: "n624-dev/latex-renderer",
  provenance: "github-artifact-attestation",
  validationOnly: true,
  version,
  tag: target.tag,
  commit: target.commit,
};
const metadata = ".latex-renderer-release.json";
async function fixture() {
  const root = await directory();
  const source = join(root, "source");
  for (const name of [
    "deploy/scripts",
    "deploy/systemd",
    "packages/server-setup-core/src",
  ])
    await cp(name, join(source, name), { recursive: true });
  for (const name of [
    "deploy/lan-https/binary.mjs",
    "deploy/lan-https/configuration.mjs",
    "packages/shared/src/standalone-probe.mjs",
    "deploy/updater-files.json",
  ]) {
    const path = join(source, name);
    await mkdir(join(path, ".."), { recursive: true });
    await copyFile(name, path);
  }
  await writeFile(
    join(source, "package.json"),
    JSON.stringify({ version, type: "module" }),
  );
  await writeFile(join(source, metadata), JSON.stringify(release));
  await packageUpdaterTools(source);
  const envelope = await updaterEnvelope(source, target);
  await writeFile(
    join(source, ".latex-renderer-updater.json"),
    JSON.stringify(envelope) + "\n",
  );
  const pins = await controlPins({ ...target, source });
  return { root, source, pins };
}

it("rejects non-validation input, changed identity and a mismatched packaged inventory before staging", async () => {
  const { source } = await fixture();
  for (const change of [
    { validationOnly: false },
    { commit: "c".repeat(40) },
    { tag: "v1" },
    { repository: "other" },
  ]) {
    await writeFile(
      join(source, metadata),
      JSON.stringify({ ...release, ...change }),
    );
    await expect(controlPins({ ...target, source })).rejects.toThrow();
  }
  await writeFile(join(source, metadata), JSON.stringify(release));
  await writeFile(join(source, "deploy/scripts/host-tools.mjs"), "changed");
  await expect(controlPins({ ...target, source })).rejects.toThrow();
});

it("keeps bundle handling out of the guest reader launcher and limits its evidence", async () => {
  const guest = await readFile(
    "deploy/ci/test-hosts/https-pair-guest.mjs",
    "utf8",
  );
  expect(guest).not.toMatch(/readHostToolBundle|host-tools\.mjs/);
  expect(guest).toContain("prerequisitesOnly: true");
  expect(guest).toContain("published: false");
  expect(guest).toContain("qualified: false");
  const controls = await readFile(
    "deploy/ci/test-hosts/https-pair.mjs",
    "utf8",
  );
  expect(controls).not.toMatch(/readHostToolBundle|\bimport\s*\(/);
});

it("rejects noncanonical or changed embedded tools even in a checksum-valid slot", async () => {
  const { source } = await fixture();
  const path = join(source, "deploy/scripts/host-tools.mjs");
  const guard = await readFile(
    join(source, "deploy/scripts/privileged-runtime.py"),
    "utf8",
  );
  const installer = await readFile(
    join(source, "deploy/scripts/install-github-cli.py"),
    "utf8",
  );
  const first = '"privileged-runtime.py":' + JSON.stringify(guard);
  const second = '"install-github-cli.py":' + JSON.stringify(installer);
  const pack = (...entries: string[]) =>
    "export default {" + entries.join(",") + "};\n";
  const original = await readFile(path, "utf8");
  expect(original).toBe(pack(first, second));
  for (const [reason, changed] of Object.entries({
    changedGuard: pack('"privileged-runtime.py":"changed"', second),
    changedInstaller: pack(first, '"install-github-cli.py":"changed"'),
    missingGuard: pack(second),
    missingInstaller: pack(first),
    duplicateGuard: pack(first, first, second),
    duplicateInstaller: pack(first, second, second),
    extra: pack(first, second, '"other.py":"extra"'),
    reversed: pack(second, first),
    malformed: pack(first, '"install-github-cli.py":'),
    wrongType: pack(first, '"install-github-cli.py":null'),
    wrongWrapper: original.replace("export default ", "export default\t"),
    trailingCode: original + "throw new Error('unexpected execution');\n",
  })) {
    await writeFile(path, changed);
    const envelope = await updaterEnvelope(source, target);
    await writeFile(
      join(source, ".latex-renderer-updater.json"),
      JSON.stringify(envelope) + "\n",
    );
    const pins = await controlPins({ ...target, source });
    const root = await directory();
    await expect(
      provisionControls(root, pins, source, source),
      reason,
    ).rejects.toThrow("Invalid packed host tools");
    // Verify the refusal occurred after staging but before first nomination.
    const slots = new UpdaterSlots(join(root, "updater"));
    const id = sha256(JSON.stringify(envelope) + "\n");
    expect((await slots.verify(id)).envelope, reason).toEqual(envelope);
    await expect(slots.state()).rejects.toMatchObject({ code: "ENOENT" });
  }
});

const pem = { ...custom, publicOrigin: "https://latex-renderer-ci.test:8443" };
async function older(ingress: typeof custom) {
  const frozen = await readFile(
    "tests/fixtures/ingress-v1.11.0-rc.2-" + ingress.tlsProvider + ".conf",
    "utf8",
  );
  return { ingress, pair: reviewedPair(ingress, frozen) };
}

it.each([pem, lan])(
  "requires exact reviewed $tlsProvider bytes with a matching enabled record",
  async (ingress) => {
    const { pair } = await older(ingress);
    checkPair(pair, pair.before);
    expect(pair.before.nginx).not.toEqual(pair.after.nginx);
    expect(() => reviewedPair(ingress, pair.before.nginx + " ")).toThrow();
    for (const changed of [
      { nginx: pair.before.nginx + "# custom\n" },
      { ingressManagement: null },
      { ingressManagement: pair.after.ingressManagement },
      {
        ingressManagement: disableIngressRecord(
          pair.before.ingressManagement,
          "c".repeat(64),
        ),
      },
      { ingressManagement: pair.before.ingressManagement.trim() },
      pair.after,
    ])
      expect(() => checkPair(pair, { ...pair.before, ...changed })).toThrow();
  },
);

// Run the guest inspection with the packaged guard. Only the ownership
// model and host paths are supplied by the isolated filesystem fixture.
async function guardFixture(
  root: string,
  server: string,
  { retained, application }: Awaited<ReturnType<typeof provisionControls>>,
) {
  const libexec = join(root, "libexec");
  await mkdir(libexec);
  await copyFile(
    join(server, "deploy/scripts/privileged-runtime.py"),
    join(libexec, "privileged-runtime.py"),
  );
  const runtime = join(root, "host-runtime");
  const generation = "node-26.13.0-corepack-0.34.6";
  await mkdir(join(runtime, generation, "bin"), { recursive: true });
  await writeFile(join(runtime, generation, "bin/node"), "fixture", {
    mode: 0o755,
  });
  for (const selector of ["active", "confirmed"])
    await symlink(generation, join(runtime, selector));
  return (): unknown =>
    JSON.parse(
      execFileSync(
        "/usr/bin/python3",
        [
          "-I",
          "-B",
          "-S",
          "-c",
          String.raw`
import importlib.util, json, runpy, sys
from pathlib import Path
root, server, generation, previous, selected, running, nominated = sys.argv[1:]
fixtures = runpy.run_path("tests/privileged-runtime-fixtures.py")
fixture = fixtures["RuntimeFixture"]()
fixture.root = Path(root)
fixture.package(Path("host-runtime") / generation)
for suffix in ("service", "timer"):
    name = "latex-renderer-ingress-completion." + suffix
    fixture.write("systemd/" + name, (Path("deploy/systemd") / name).read_text())
spec = importlib.util.spec_from_file_location("runtime", root + "/libexec/privileged-runtime.py")
guard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(guard)
guard.os = fixtures["HostFixture"](root)
guard.SERVER, guard.LIBEXEC, guard._BOOT_UNITS = server, root + "/libexec", root + "/systemd"
inspect = runpy.run_path("deploy/ci/test-hosts/https_pair_guard.py")["inspect"]
try:
    result = inspect(guard, root, previous, selected, running, nominated)
except ValueError:
    result = None
rollback, current = [guard.check_recovery_release(root + "/releases/" + name)[0] for name in (previous, selected)]
host = guard.check_code_tree(server)
def refusal(slot):
    return guard._update_guard_refusal(current, rollback, slot, host)
slots = [guard.check_code_tree(root + "/updater/slots/" + name) for name in (running, nominated)]
print(json.dumps(dict(result=result, checked=[refusal(slot) for slot in slots],
                      digestOnly=[refusal(slot._replace(versions={})) for slot in slots])))
`,
          root,
          server,
          generation,
          retained.id,
          application.id,
          retained.slot,
          application.slot,
        ],
        { encoding: "utf8", timeout: 10000, stdio: ["ignore", "pipe", "pipe"] },
      ),
    );
}

it("requires both checked slots to pass the installed guard and preserves the rollback veto", async () => {
  const { root, source, pins } = await fixture();
  const proof = await provisionControls(root, pins, source, source);
  const { retained, application } = proof;
  expect(retained.tree).not.toEqual(application.tree);
  expect(retained.slot).not.toEqual(application.slot);
  expect(retained.id).toBe(target.tag + "-" + target.commit.slice(0, 12));
  const repeat = await directory();
  expect(await provisionControls(repeat, pins, source, source)).toEqual(proof);
  for (const build of [retained, application]) {
    const path = join(root, "releases", build.id);
    expect(
      JSON.parse(await readFile(join(path, metadata), "utf8")),
    ).toMatchObject({
      validationOnly: true,
      sourceDigest: target.digest,
      commit: target.commit,
      provenance: "disposable-https-controls",
    });
    for (const ingress of [pem, lan])
      checkReader(process.execPath, path, await older(ingress));
  }
  const server = await packagedServer(root);
  const inspect = await guardFixture(root, server, proof);
  const expected = {
    result: {
      node: sha256("fixture"),
      guardSha256: sha256(
        await readFile(join(source, "deploy/scripts/privileged-runtime.py")),
      ),
      slots: [retained.slot, application.slot],
      guard: "compatible",
    },
    checked: [null, null],
    digestOnly: ["updater-incompatible", "updater-incompatible"],
  };
  expect(inspect()).toEqual(expected);
  for (const build of [retained, application]) {
    const bundle = join(
      root,
      "updater/slots",
      build.slot,
      "deploy/scripts/host-tools.mjs",
    );
    const original = await readFile(bundle);
    await writeFile(bundle, "tampered");
    expect(inspect()).toMatchObject({
      result: null,
      checked:
        build === retained
          ? ["updater-incompatible", null]
          : [null, "updater-incompatible"],
    });
    await writeFile(bundle, original);
  }
  const packaged = join(server, "deploy/scripts/privileged-runtime.py");
  const original = await readFile(packaged);
  await writeFile(packaged, "# changed package\n");
  expect(inspect()).toMatchObject({
    result: null,
    checked: ["host-incompatible", "host-incompatible"],
  });
  await writeFile(packaged, original);
  expect(inspect()).toEqual(expected);
  const previous = join(
    root,
    "releases",
    retained.id,
    "deploy/scripts/ingress-reload.mjs",
  );
  await writeFile(previous, "changed");
  expect(inspect()).toMatchObject({
    result: null,
    checked: ["rollback-incompatible", "rollback-incompatible"],
  });
  await expect(verifyControls(root, pins)).rejects.toThrow();
});

it("rejects reordered retention, drift in either slot, extra tools and ambiguous selection", async () => {
  const { root, source, pins } = await fixture();
  const { retained, application } = await provisionControls(
    root,
    pins,
    source,
    source,
  );
  const ledger = join(root, "update-staging/release-retention.json");
  const original = await readFile(ledger);
  const successful = [retained, application].map(({ id }) => ({
    id,
    verifiedAt: 1,
  }));
  for (const change of [
    { successful },
    { previous: application.id },
    {
      deleting: [
        {
          id: retained.id,
          trash: ".trash-" + retained.id + "-" + "a".repeat(36),
        },
      ],
    },
  ]) {
    await writeFile(
      ledger,
      JSON.stringify({
        format: 1,
        previous: retained.id,
        successful: [...successful].reverse(),
        ...change,
      }),
    );
    await expect(verifyControls(root, pins)).rejects.toThrow();
  }
  await writeFile(ledger, original);
  const slots = new UpdaterSlots(join(root, "updater"));
  const state = await slots.state();
  for (const change of [
    { candidate: null },
    { current: application.slot },
    { pending: { from: retained.slot, previous: null } },
  ]) {
    await slots.save({ ...state, ...change });
    await expect(verifyControls(root, pins)).rejects.toThrow();
  }
  await slots.save(state);
  for (const build of [retained, application]) {
    const path = join(slots.root, "slots", build.slot, "deploy/scripts");
    const bundle = join(path, "host-tools.mjs");
    const bytes = await readFile(bundle);
    await writeFile(bundle, "tampered");
    await expect(verifyControls(root, pins)).rejects.toThrow();
    await writeFile(bundle, bytes);
    const extra = join(path, "privileged-runtime.py");
    await copyFile("deploy/scripts/privileged-runtime.py", extra);
    await expect(verifyControls(root, pins)).rejects.toThrow();
    await rm(extra);
  }
  await verifyControls(root, pins);
  await rm(join(root, "current"));
  await symlink("releases/" + retained.id, join(root, "current"));
  await expect(verifyControls(root, pins)).rejects.toThrow();
});

it("requires direct matching runtime selectors and the exact Node and Corepack bytes", async () => {
  const root = await directory();
  const generation = "node-26.13.0-corepack-0.34.6";
  const path = join(root, generation);
  await mkdir(join(path, "bin"), { recursive: true });
  await mkdir(join(path, "corepack"));
  const tool = join(path, "corepack/package.json");
  await writeFile(tool, "fixture");
  await writeFile(join(path, "bin/node"), "node");
  const identity = {
    generation,
    node: sha256("node"),
    corepack: await buildTreeDigest(join(path, "corepack")),
  };
  await symlink(generation, join(root, "active"));
  await expect(verifyRuntime(root, identity)).rejects.toThrow();
  await symlink("active", join(root, "confirmed"));
  await expect(verifyRuntime(root, identity)).rejects.toThrow();
  await rm(join(root, "confirmed"));
  await symlink(generation, join(root, "confirmed"));
  await verifyRuntime(root, identity);
  await expect(
    verifyRuntime(root, { ...identity, node: sha256("wrong") }),
  ).rejects.toThrow();
  await writeFile(tool, "different");
  await expect(verifyRuntime(root, identity)).rejects.toThrow();
});
