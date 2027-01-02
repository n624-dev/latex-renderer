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
import { stageServer } from "../deploy/apt/build-package.mjs";
import {
  sha256,
  sourceRef,
  workflowRef,
  proof,
} from "../deploy/ci/https-builds-policy.mjs";
import { pinnedReleaseFixture } from "../deploy/ci/installed-update-apply.mjs";
import { installA } from "../deploy/ci/test-hosts/https-bootstrap-guest.mjs";
import { rehearsalSmoke } from "../deploy/ci/test-hosts/transition.mjs";
import { standaloneSmokeArgs } from "../deploy/ci/standalone-fixture.mjs";
import {
  checkImageManagerNode,
  checkPackagePolicy,
  checkServingPackage,
  servingPackage,
  checkTransfer,
  freshPoint,
  requireBootstrapInputs,
  requireExactUpdater,
  verifyTrial,
} from "../deploy/ci/test-hosts/https-bootstrap.mjs";
import { verifyRuntime } from "../deploy/ci/test-hosts/https-pair-guest.mjs";
import { packageUpdaterTools } from "../deploy/package-updater.mjs";
import {
  replaceHostRuntimeLink,
  stageHostRuntime,
} from "../deploy/scripts/host-runtime-generation.mjs";
import {
  serverDirectory,
  serverArchive,
} from "../deploy/scripts/release-build-policy.mjs";
import {
  buildFileDigest,
  buildTreeDigest,
} from "../deploy/scripts/release-build-digest.mjs";
import { serverToolchainStatus } from "../deploy/scripts/server-toolchain-status.mjs";
import {
  updaterEnvelope,
  UpdaterSlots,
} from "../deploy/scripts/updater-slots.mjs";
import { updaterStatus } from "../deploy/scripts/updater-status.mjs";

async function directory() {
  const root = await mkdtemp(join(tmpdir(), "https-bootstrap-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return root;
}

it("binds the Image Manager executable to the private tool inode across mount names", async () => {
  const proc = await directory();
  const tools = join(proc, "root/usr/local/bin");
  await mkdir(tools, { recursive: true });
  const node = join(tools, "node");
  await writeFile(node, "verified");
  const exe = join(proc, "exe");
  await symlink(node, exe);
  const mounted = () => Promise.resolve("/usr/local/bin/node");
  await checkImageManagerNode(proc, tools);
  await checkImageManagerNode(proc, tools, mounted);
  const other = await directory();
  await copyFile(node, join(other, "node"));
  await expect(checkImageManagerNode(proc, other, mounted)).rejects.toThrow();
  await rm(exe);
  await symlink(join(other, "node"), exe);
  await expect(checkImageManagerNode(proc, tools, mounted)).rejects.toThrow();
  await expect(checkImageManagerNode(proc, tools)).rejects.toThrow();
});

const series = [1, 13, 0].join(".");
const previous = {
  version: series + "-rc.1",
  tag: "v" + series + "-rc.1",
  commit: "a".repeat(40),
  sourceRef,
};
const current = {
  version: series + "-rc.2",
  tag: "v" + series + "-rc.2",
  commit: "b".repeat(40),
  sourceRef,
};
function inputs(root: string, arch: string) {
  const directory = join(root, "https-predecessor");
  const a = Object.freeze({
    ...previous,
    digest: sha256("archive"),
    provenanceDigest: sha256("{}\n"),
    packageDigest: sha256("package A"),
    artifact: join(directory, serverArchive(previous.version)),
    attestationBundle: join(directory, proof),
  });
  const b = {
    ...current,
    digest: sha256("B"),
    artifact: join(root, serverArchive(current.version)),
    attestationBundle: join(root, "candidate-attestation.jsonl"),
  };
  const httpsBuilds = Object.freeze({
    previous: a,
    current: Object.freeze({
      ...b,
      packageDigest: sha256("package B"),
      provenanceDigest: sha256("B proof"),
    }),
    prerequisitesOnly: true,
    published: false,
    qualified: false,
  });
  const env = {
    GITHUB_ACTIONS: "true",
    RUNNER_ENVIRONMENT: "github-hosted",
    GITHUB_RUN_ID: "3",
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_WORKFLOW_REF: workflowRef,
    GITHUB_SHA: b.commit,
    HTTPS_PREDECESSOR_ID: "2",
    HTTPS_BUILDS_DIGEST: sha256("builds"),
    HOST_LABEL: "debian",
    CI_ARCHITECTURE: arch,
    CI_UPDATE_BASELINE: "transition",
    TRANSITION_BASELINE: "earliest",
    TRANSITION_MODE: "classic",
    TRANSITION_PHASE: "apply",
    INGRESS_REHEARSAL: "true",
    HOSTNAME_ACCEPTANCE: "false",
    HTTPS_PREDECESSOR_GUEST: "true",
  };
  return {
    env,
    context: {
      root,
      httpsBuilds,
      target: { ...b, source: join(root, serverDirectory(b.version)) },
    },
    a: Object.freeze({
      ...a,
      source: join(root, "serving-a-ABC123", serverDirectory(a.version)),
    }),
  };
}

it("refuses the callback outside the sealed guest driver before any host command", async () => {
  const { context, a } = inputs("/private", "amd64");
  const commands: string[] = [];
  await expect(
    installA({ ...context, run: (file: string) => commands.push(file) }, a),
  ).rejects.toThrow();
  expect(commands).toEqual([]);
});

it("binds the private native copy to B and rejects unsafe metadata", async () => {
  for (const arch of ["amd64", "arm64"])
    expect(servingPackage("1.13.0-rc.906", arch)).toBe(
      "/ci-native/n624-latex_1.13.0~rc.906_" + arch + ".deb",
    );
  const info = { isFile: () => true, uid: 0, gid: 0, nlink: 1, mode: 0o100644 };
  const stages: string[] = [];
  const stage = (name: string) => {
    stages.push(name);
  };
  await checkServingPackage(info, stage);
  expect(stages).toEqual(["https-deb-owner", "https-deb-mode"]);
  for (const change of [
    { isFile: () => false },
    { nlink: 2 },
    { uid: 1000 },
    { gid: 1000 },
    { mode: 0o100664 },
    { mode: 0o104644 },
  ])
    await expect(
      checkServingPackage({ ...info, ...change }, stage),
    ).rejects.toThrow();
});

it("confirms the checked generation and releases admission before submitting the smoke Job", async () => {
  const source = await readFile(
    "deploy/ci/test-hosts/https-bootstrap-guest.mjs",
    "utf8",
  );
  const migration = source.slice(
    source.indexOf("async function migrate("),
    source.indexOf("export async function installA"),
  );
  let last = -1;
  for (const operation of [
    'run(node, [services, "restart", ...units])',
    'run(node, [services, "ready", ...units])',
    "const started = await check()",
    "await locked(target, a, slot,",
    "await admit()",
    "assert.deepEqual(current, started)",
    "await idle()",
    "await verifyTrial(",
    'await replaceHostRuntimeLink(runtime + "/confirmed", generation)',
    "await verifyRuntime(",
    "assert.deepEqual(confirmed, started)",
    "\n  });",
    'await rehearsalSmoke(run, context.stage, "https-trial-smoke")',
    "await verifyRuntime(",
    "assert.deepEqual(afterSmoke, started)",
  ]) {
    const next = migration.indexOf(operation, last + 1);
    expect(next, operation).toBeGreaterThan(last);
    last = next;
  }
  expect(migration.match(/rehearsalSmoke\(/g)).toHaveLength(1);
  expect(migration).not.toContain("standaloneSmokeArgs");
});

it.each(["config-smoke", "https-trial-smoke"])(
  "keeps the installed smoke and exports only fixed failure steps for %s",
  async (phase) => {
    const marks: string[] = [];
    const mark = (name: string) => {
      marks.push(name);
    };
    const calls: unknown[][] = [];
    await rehearsalSmoke((...args: unknown[]) => calls.push(args), mark, phase);
    expect(calls).toEqual([
      [
        "/usr/bin/env",
        standaloneSmokeArgs,
        { stdio: ["ignore", "ignore", "pipe"], encoding: "utf8" },
      ],
    ]);
    expect(marks).toEqual([phase]);
    const script = await readFile(
      "deploy/scripts/smoke-test-production.sh",
      "utf8",
    );
    for (const [line, suffix] of [
      [
        "Production smoke check: local-credentials-cleanup",
        "credentials-cleanup",
      ],
      [
        "Production smoke check: local-credentials-create",
        "credentials-create",
      ],
      ["Production smoke check: client-login", "login"],
      ["Production smoke check: render-and-preview", "render"],
      ["Production smoke check: artifact-verification", "artifacts"],
      ["Production smoke check: job-cleanup", "job-cleanup"],
      ["Production smoke credential revocation failed", "revocation"],
    ] as const) {
      expect(script).toContain(line);
      marks.length = 0;
      await expect(
        rehearsalSmoke(
          () => {
            throw Object.assign(new Error("private"), {
              stderr:
                "Production smoke check: client-login\n" +
                line +
                "\nprivate\nProduction smoke check: job-cleanup private\n",
            });
          },
          mark,
          phase,
        ),
      ).rejects.toThrow(/^Installed rehearsal smoke failed$/);
      expect(marks).toEqual([phase, phase + "-" + suffix]);
    }
  },
);

it("keeps the signed hop, trial and fresh recovery point in separate diagnostic stages", async () => {
  const source = await readFile(
    "deploy/ci/test-hosts/https-bootstrap-guest.mjs",
    "utf8",
  );
  const runner = await readFile(
    "deploy/ci/test-hosts/container-restart.sh",
    "utf8",
  );
  let position = source.indexOf("export async function installA");
  for (const [stage, action] of [
    ["https-preflight", "await settled(target)"],
    ["https-historical", "await slots.state()"],
    ["https-deb", "await packageInputs("],
    ["https-transfer", "await checkTransfer(root, a)"],
    ["https-dispatch", "await applyWithInstalledController("],
    ["https-updater", "await requireExactUpdater("],
    ["https-apply", 'await stage("https-deployed")'],
    ["https-publication", "await verifyInstalledEnvelope("],
    ["https-runtime", "await completeDeferredRuntimeRebuild()"],
    ["https-trial", "await migrate("],
    ["https-inventory", "await recovery.points()"],
    ["https-notify", 'await call("/v1/policy", notify)'],
    ["https-point-create", 'runtimeGuard, "recovery-point", "create"'],
    ["https-point-check", "freshPoint(before,"],
  ] as const) {
    const marker = source.indexOf(`await stage("${stage}")`, position);
    expect(marker, stage).toBeGreaterThan(position);
    position = source.indexOf(action, marker);
    expect(position, action).toBeGreaterThan(marker);
    expect(runner).toContain(stage + "|");
  }
});

it.each(["amd64", "arm64"])(
  "requires a distinct Debian %s classic Apply guest and frozen A/B handoff",
  (arch) => {
    const { env, context, a } = inputs("/private", arch);
    requireBootstrapInputs(context, a, env, arch);
    for (const change of [
      { HTTPS_PREDECESSOR_GUEST: "" },
      { HOSTNAME_ACCEPTANCE: "true" },
      { HOST_LABEL: "ubuntu" },
      { TRANSITION_MODE: "compact" },
      { TRANSITION_PHASE: "pause" },
      { TRANSITION_BASELINE: "latest" },
      { INGRESS_REHEARSAL: "false" },
      { CI_ARCHITECTURE: "unknown" },
      { GITHUB_SHA: a.commit },
    ])
      expect(() =>
        requireBootstrapInputs(context, a, { ...env, ...change }, arch),
      ).toThrow();
    for (const changed of [
      { ...a },
      Object.freeze({ ...a, commit: current.commit }),
      Object.freeze({ ...a, source: context.target.source }),
    ])
      expect(() =>
        requireBootstrapInputs(context, changed, env, arch),
      ).toThrow();
    expect(() =>
      requireBootstrapInputs({ ...context, target: a }, a, env, arch),
    ).toThrow();
  },
);

it("passes only A's release-shaped invocation through B's packaged dispatch and stops before verification", async () => {
  const root = await directory();
  const { a } = inputs(root, "amd64");
  await mkdir(join(root, "https-predecessor"));
  await writeFile(a.artifact, "archive");
  await writeFile(a.attestationBundle, "{}\n");
  await checkTransfer(root, a);
  const fixture = await pinnedReleaseFixture(a);
  const server = join(root, "server");
  await stageServer(server, current.version);
  // Dispatch changes process-wide builtins. Isolate it and intercept every
  // command. The FD is an ordinary test file with a fixture path, never gh.
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      String.raw`
 import assert from "node:assert/strict";
 import fs from "node:fs";
 import commands from "node:child_process";
 import {syncBuiltinESMExports} from "node:module";
 import {validationVerifierArgs} from "./deploy/ci/update-fixture-transport.mjs";
 import {validationAttestationArgs} from "./deploy/scripts/ci-release-artifact.mjs";
 const [dir,raw,pin]=process.argv.slice(1);
 const fixture=JSON.parse(raw), a=JSON.parse(pin);
 const {installDispatch}=await import(dir+"/updater-slot-entry.mjs");
 const {releaseAttestationArgs}=await import(dir+"/release-attestation.mjs");
 const {runBootstrap}=await import(dir+"/upgrade-updater.mjs");
 // Stop at the start of staging, before disk checks, download or activation.
 const attempt=version=>runBootstrap({
   state:()=>({current:"selected",candidate:null,pending:null}),
   verify:()=>({envelope:{version}}),
   collect:()=>{throw Error("reached staging")}
 },["upgrade",a.version],{prepare:()=>null,systemctl:()=>{},check:()=>true});
 await assert.rejects(attempt("1.7.4"),/reached staging/);
 await assert.rejects(attempt(JSON.parse(fs.readFileSync(dir+"/preflight.json")).version),/current or newer/);

 const fd=fs.openSync(a.artifact,"r"), readlink=fs.readlinkSync;
 fs.readlinkSync=(path,...rest)=>path==="/proc/self/fd/"+fd?"/usr/local/bin/gh":readlink(path,...rest);
 const stage="/opt/latex-renderer/updater/stage-11111111-1111-4111-8111-111111111111";
 const identity={...a,artifact:stage+"/"+fixture.name,bundle:stage+"/attestation.jsonl"};
 const args=releaseAttestationArgs(identity), branch=validationAttestationArgs(identity);
 let observed;
 commands.execFileSync=(file,argv)=>{
   if(file==="/usr/bin/systemctl" && argv[0]==="show") return "inactive";
   observed=validationVerifierArgs(file,argv,fixture);
   throw Error("verification boundary");
 };
 syncBuiltinESMExports();
 await installDispatch("bootstrap","/opt/latex-renderer","/usr/local/libexec",new Map());
 const invoke=argv=>commands.execFileSync("/proc/self/fd/3",argv,{stdio:["ignore","inherit","inherit",fd]});
 const denied=/Expected a supported host command/;
 assert.throws(()=>invoke(args),denied);
 const release=globalThis[Symbol.for("latex-renderer.githubCli")](fd);
 assert.throws(()=>invoke(branch),denied);
 assert.throws(()=>invoke(args.slice(0,-1)),denied);
 assert.equal(observed,undefined);
 assert.throws(()=>invoke(args),/verification boundary/);
 assert.deepEqual(observed,branch);
 for(const change of [{commit:"b".repeat(40)},{tag:a.tag.slice(0,-1)+"2"},{bundle:stage+"/other.jsonl"}]){
   const other=releaseAttestationArgs({...identity,...change});
   assert.throws(()=>invoke(other),/verification boundary/);
   assert.deepEqual(observed,other);
 }
 release();
 assert.throws(()=>invoke(args),denied);
 fs.closeSync(fd);
 `,
      join(server, "deploy/scripts"),
      JSON.stringify(fixture),
      JSON.stringify(a),
    ],
    { stdio: ["ignore", "pipe", "pipe"], timeout: 10000 },
  );
  await writeFile(a.attestationBundle, '{"changed":true}\n');
  await expect(checkTransfer(root, a)).rejects.toThrow();
  await writeFile(a.attestationBundle, "{}\n");
  await writeFile(a.artifact, "changed");
  await expect(checkTransfer(root, a)).rejects.toThrow();
});

async function sourceFixture() {
  const root = await directory();
  const source = join(root, "a");
  await cp("deploy/scripts", join(source, "deploy/scripts"), {
    recursive: true,
  });
  await mkdir(join(source, "deploy/apt"));
  for (const name of [
    "deploy/updater-files.json",
    "deploy/apt/node-runtime.json",
  ])
    await copyFile(name, join(source, name));
  await writeFile(
    join(source, "package.json"),
    JSON.stringify({ version: previous.version }),
  );
  await writeFile(
    join(source, ".latex-renderer-release.json"),
    JSON.stringify({ supportedNodeMajors: [24, 26] }),
  );
  await packageUpdaterTools(source);
  const a = { ...previous, source };
  const envelope = await updaterEnvelope(source, a);
  await writeFile(
    join(source, ".latex-renderer-updater.json"),
    JSON.stringify(envelope) + "\n",
  );
  return { root, a, envelope };
}

it("binds both policies and A's packed host tools to the B server payload", async () => {
  const { root, a } = await sourceFixture();
  const server = join(root, "server");
  await stageServer(server, current.version);
  const target = { ...current, source: join(root, "b") };
  await cp(a.source, target.source, { recursive: true });
  const inspect = () => checkPackagePolicy(server, target, a);
  expect(await inspect()).toHaveProperty(
    "policy.version",
    expect.stringMatching(/^26\./),
  );
  await expect(checkPackagePolicy(server, a, a)).rejects.toThrow();
  for (const path of [
    join(a.source, "deploy/scripts/host-tools.mjs"),
    join(server, "deploy/scripts/privileged-runtime.py"),
    join(target.source, "deploy/scripts/updater-slot-entry.mjs"),
    join(a.source, "deploy/apt/node-runtime.json"),
  ]) {
    const saved = await readFile(path);
    await writeFile(path, "changed");
    await expect(inspect()).rejects.toThrow();
    await writeFile(path, saved);
  }
});

it("requires A's exact running slot with no candidate, pending activation or stale payload", async () => {
  const { root, a, envelope } = await sourceFixture();
  const slots = new UpdaterSlots(join(root, "updater"));
  const id = await slots.stage(a.source, envelope);
  const b = await slots.stage(a.source, {
    ...envelope,
    version: current.version,
    commit: current.commit,
  });
  const state = {
    schemaVersion: 1 as const,
    current: id,
    previous: null,
    pending: null,
    candidate: null,
  };
  const from = { version: "1.7.4", tag: "v1.7.4", commit: "c".repeat(40) };
  const check = async (running = id) =>
    requireExactUpdater(from, a, running, {
      installed: {
        version: from.version,
        releaseId: from.tag + "-" + from.commit.slice(0, 12),
      },
      updater: await updaterStatus({
        slots,
        runningRoot: join(slots.root, "slots", running),
      }),
      policy: { mode: "notify" },
      activeOperationId: null,
      persistenceError: null,
    });
  await slots.save(state);
  await check();
  await expect(check(b)).rejects.toThrow();
  for (const change of [
    { candidate: b },
    { pending: { from: b, previous: null } },
    { current: b },
  ]) {
    await slots.save({ ...state, ...change });
    await expect(check()).rejects.toThrow();
  }
  await slots.save(state);
  await writeFile(
    join(a.source, "package.json"),
    JSON.stringify({ version: a.version, changed: true }),
  );
  const stale = await slots.stage(a.source, await updaterEnvelope(a.source, a));
  await slots.save({ ...state, current: stale });
  await expect(check(stale)).rejects.toThrow();
});

it("checks the exact managed trial and refuses premature confirmation, alias drift and changed bytes", async () => {
  const dir = await directory();
  const root = join(dir, "host-runtime"),
    bin = join(dir, "bin"),
    library = join(dir, "library");
  const deb = join(dir, "package"),
    manifest = join(dir, "node-runtime.json");
  const policy = JSON.parse(
    await readFile("deploy/apt/node-runtime.json", "utf8"),
  ) as { version: string; corepack: { version: string } };
  const owner = process.getuid?.() ?? -1;
  await writeFile(manifest, JSON.stringify(policy));
  await writeFile(deb, "test package");
  await mkdir(root);
  await mkdir(bin);
  await mkdir(join(library, "bin"), { recursive: true });
  await mkdir(join(library, "corepack/dist"), { recursive: true });
  await writeFile(join(library, "bin/node"), "node fixture", { mode: 0o755 });
  await writeFile(
    join(library, "corepack/package.json"),
    JSON.stringify({
      name: "corepack",
      version: policy.corepack.version,
      bin: { corepack: "./dist/corepack.js" },
    }),
  );
  await writeFile(
    join(library, "corepack/dist/corepack.js"),
    "corepack fixture",
  );
  const inputs = {
    policy,
    deb,
    digest: await buildFileDigest(deb),
    node: await buildFileDigest(join(library, "bin/node")),
    corepack: await buildTreeDigest(join(library, "corepack")),
  };
  const generation = await stageHostRuntime({
    root,
    library,
    nodeVersion: policy.version,
    corepackVersion: policy.corepack.version,
    owner,
    // Test only file identity and selector semantics. The guest uses the real executable probes.
    verify: async ({ node }) => {
      expect(await buildFileDigest(node)).toBe(inputs.node);
    },
  });
  const node = join(bin, "node"),
    shim = join(bin, "corepack");
  const active = join(root, "active"),
    confirmed = join(root, "confirmed");
  await symlink(generation, active);
  await symlink(".", confirmed);
  await symlink(join(active, "bin/node"), node);
  await symlink(join(active, "corepack/dist/corepack.js"), shim);
  const check = () => verifyTrial(root, bin, generation, inputs);
  await check();
  const status = (nodeVersion: string) =>
    serverToolchainStatus({
      nodeVersion,
      nodePath: node,
      corepackPath: shim,
      managedRoot: root + "/",
      owner,
      aptManifestPath: manifest,
    });
  expect((await status("24.15.0")).apt?.status).toBe("incompatible");
  expect((await status(policy.version)).apt?.status).toBe("current");
  await replaceHostRuntimeLink(confirmed, generation);
  await verifyRuntime(root, { ...inputs, generation });
  // Use the existing ownership fixture with real directories and descriptors.
  // This checks the guard's path resolution only. No fixture tool is executed.
  execFileSync(
    "/usr/bin/python3",
    [
      "-I",
      "-B",
      "-S",
      "-c",
      String.raw`
import runpy, sys
fixtures=runpy.run_path("tests/privileged-runtime-fixtures.py")
app, generation = sys.argv[1:]
guard = fixtures["runtime"]
guard.os = fixtures["HostFixture"](app)
guard.APP, guard.LOCAL_BIN = app, app + "/bin"
assert not guard.independent_runtime()
with guard.GenerationPins() as pins:
    alias, selected, links, digest = guard.build_tools(pins)
    with guard.open_sealed(alias, links=links, executable=True) as (node, _):
        assert node == app + "/host-runtime/" + generation + "/bin/node"
        assert guard.active_node(pins, confirmed=True) == (node, None)
    selected.tree.revalidate()
    assert selected.entry == app + "/host-runtime/" + generation + "/corepack/dist/corepack.js"
`,
      dir,
      generation,
    ],
    { timeout: 10000, stdio: ["ignore", "pipe", "pipe"] },
  );
  await expect(check()).rejects.toThrow();
  await replaceHostRuntimeLink(confirmed, ".");
  await replaceHostRuntimeLink(node, join(root, generation, "bin/node"));
  await expect(check()).rejects.toThrow();
  await replaceHostRuntimeLink(node, join(active, "bin/node"));
  await writeFile(deb, "substituted");
  await expect(check()).rejects.toThrow();
  await writeFile(deb, "test package");
  await writeFile(join(active, "corepack/dist/corepack.js"), "changed");
  await expect(check()).rejects.toThrow();
});

it("requires one new verified full A point and preserves the historical ciphertext", () => {
  const point = {
    id: "rp-1700000000000-aaaaaaaaaaaa",
    release: previous,
    archive: { bytes: 123, sha256: "a".repeat(64) },
    storageIncluded: true,
  };
  const old = {
    ...point,
    id: "rp-1600000000000-bbbbbbbbbbbb",
    release: { version: "1.7.4" },
    archive: { bytes: 125, sha256: "b".repeat(64) },
  };
  const event = JSON.stringify({
    event: "update.recovery_verified",
    id: point.id,
    bytes: point.archive.bytes,
  });
  const check = (first: unknown, log = event, rest: unknown[] = [old]) =>
    freshPoint([old], [first, ...rest], log, previous);
  expect(check(point)).toEqual({ id: point.id, sha256: point.archive.sha256 });
  for (const change of [
    { release: current },
    { storageIncluded: false },
    { archive: old.archive },
    { id: old.id },
  ])
    expect(() => check({ ...point, ...change })).toThrow();
  expect(() => check(point, event + "\n" + event)).toThrow();
  expect(() => check(point, "")).toThrow();
  expect(() => check(point, event, [])).toThrow();
});
