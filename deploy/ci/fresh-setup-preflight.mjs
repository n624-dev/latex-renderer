import { serverDirectory } from "../scripts/release-build-policy.mjs";
import { provisionCiRuntime } from "./host-runtime.mjs";
// Installs prerequisites only on an empty GitHub-hosted runner. Never invoke
// this CI fixture as a production setup or recovery tool.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import {
  access,
  lstat,
  mkdir,
  mkdtemp,
  realpath,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  configureDockerRepository,
  installCiPackages,
} from "./docker-repository.mjs";
import { verifySetupBootRecovery } from "./setup-boot-recovery.mjs";
import {
  sealHostToolDirectories,
  withoutUserEnvironmentDefaults,
  userEnvironmentKeys,
} from "./host-user-environment.mjs";
import {
  verifyCiReleaseArtifact,
  verifyCiValidationArtifact,
} from "../scripts/ci-release-artifact.mjs";
import {
  assembleBuildArtifacts,
  assertSealedControlTree,
} from "../scripts/release-assembly.mjs";
import { acquireDirectMutationLocks } from "../scripts/direct-mutation-lock.mjs";

const script = fileURLToPath(import.meta.url),
  source = resolve(dirname(script), "../..");
if (
  process.getuid() !== 0 ||
  process.env.GITHUB_ACTIONS !== "true" ||
  process.env.RUNNER_ENVIRONMENT !== "github-hosted" ||
  !/^\d+$/.test(process.env.GITHUB_RUN_ID ?? "") ||
  !script.startsWith("/home/runner/work/") ||
  (process.argv.length !== 7 && process.argv.length !== 8)
)
  throw new Error(
    "Fresh setup fixture requires an empty disposable GitHub-hosted runner",
  );
for (const path of [
  "/etc/latex-renderer",
  "/opt/latex-renderer",
  "/var/lib/latex-renderer",
  "/etc/latex-renderer-ci-host.json",
]) {
  try {
    await access(path);
    throw new Error("Refusing fresh setup on a nonempty application host");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}
const [artifact, tag, commit, digest, attestationBundle, sourceRef] =
  process.argv.slice(2);
const run = (command, args, options = {}) =>
  execFileSync(command, args, {
    stdio: "inherit",
    timeout: 600000,
    ...options,
    shell: false,
  });
assert.equal(
  run("/usr/bin/git", ["-c", `safe.directory=${source}`, "rev-parse", "HEAD"], {
    cwd: source,
    encoding: "utf8",
    stdio: "pipe",
  }).trim(),
  commit,
);
// Avoid leaving the token in the long-lived driver's initial environment.
process.env.GH_TOKEN = readFileSync(0, "utf8");
await (sourceRef ? verifyCiValidationArtifact : verifyCiReleaseArtifact)({
  artifact,
  tag,
  commit,
  digest,
  attestationBundle,
  sourceRef,
});
delete process.env.GH_TOKEN;

// Clear only fixture-host PAM defaults; service accounts must not inherit the
// hosted runner's HOME/XDG paths when rootless systemd starts.
await writeFile(
  "/etc/environment",
  withoutUserEnvironmentDefaults(await readFile("/etc/environment", "utf8")),
);
for (const key of userEnvironmentKeys) delete process.env[key];
await sealHostToolDirectories();
const sealed = await provisionCiRuntime(source, "26.13.0");
run(
  "/bin/bash",
  [resolve(source, "deploy/ci/prepare-apt.sh"), "host", sealed],
  {
    timeout: 1_800_000,
  },
);
run("/bin/sh", [resolve(sealed, "deploy/scripts/install-host.sh")]);
for (const directory of ["/run/latex-renderer", "/run/latex-renderer-mutation"])
  await assert.rejects(lstat(directory), { code: "ENOENT" });
const rendererEnvironment = "/etc/latex-renderer/renderer.env";
await writeFile(
  rendererEnvironment,
  "AUTH_MODE=password\nDEPLOYMENT_MODE=invalid\n",
  {
    flag: "wx",
    mode: 0o640,
  },
);
try {
  run("/usr/bin/chown", ["root:latex-renderer", rendererEnvironment]);
  run("/usr/bin/chmod", ["0640", rendererEnvironment]);
  const env = { ...process.env };
  delete env.LATEX_RENDERER_PARENT_MUTATION_LOCK;
  delete env.UPDATE_MANAGER_STATE_ROOT;
  delete env.UPDATE_MANAGER_SOCKET;
  const deploy = () =>
    spawnSync(
      "/bin/sh",
      [
        join(sealed, "deploy/scripts/deploy-production-release.sh"),
        "ci-preflight",
      ],
      { env, encoding: "utf8", timeout: 10_000 },
    );
  const invalid = deploy();
  assert.equal(invalid.status, 65, invalid.stderr || invalid.error?.message);
  assert.match(
    invalid.stderr,
    /Production profile validation failed: DEPLOYMENT_MODE must be cloudflare or standalone/,
  );
  assert((await lstat("/run/latex-renderer-mutation/mutation.lock")).isFile());
  await assert.rejects(lstat("/run/latex-renderer/mutation.lock"), {
    code: "ENOENT",
  });

  const held = await acquireDirectMutationLocks();
  try {
    const busy = deploy();
    assert.equal(busy.status, 75, busy.stderr || busy.error?.message);
    assert.match(
      busy.stderr,
      /Another application or TeX environment mutation is already running/,
    );
  } finally {
    await held.release();
  }
} finally {
  await rm(rendererEnvironment);
}
await configureDockerRepository(run);
installCiPackages(run, ["nginx", "docker-ce-rootless-extras"]);
run("/usr/bin/systemctl", ["stop", "nginx"]);
execFileSync(
  "/bin/sh",
  [join(sealed, "deploy/scripts/configure-rootless-docker.sh")],
  {
    stdio: "inherit",
    timeout: 600000,
    shell: false,
  },
);
// Hosted images can permit the runner to create entries below /opt. Fresh
// setup deliberately rejects such ancestors. Seal only these directory inodes
// on this already-guarded empty disposable host; keep the production check and
// existing hosted tool-cache contents unchanged.
for (const path of [
  "/opt",
  "/opt/latex-renderer",
  "/opt/latex-renderer/releases",
]) {
  const info = await lstat(path);
  assert(info.isDirectory() && (await realpath(path)) === path);
  console.log(
    JSON.stringify({
      event: "ci.fresh_setup_parent",
      path,
      uid: info.uid,
      mode: info.mode & 0o7777,
    }),
  );
  run("/usr/bin/chown", ["root:root", path]);
  run("/usr/bin/chmod", ["0755", path]);
}
const work = await mkdtemp("/opt/latex-renderer/update-staging/ci-fresh-");
const release = join(
  "/opt/latex-renderer/releases",
  `v${tag.slice(1)}-${commit.slice(0, 12)}`,
);
let dummy = false;
try {
  // Verification includes archive bounds/traversal checks before extraction.
  run("/usr/bin/tar", [
    "-xzf",
    artifact,
    "--no-same-owner",
    "--no-same-permissions",
    "-C",
    work,
  ]);
  await mkdir(release);
  await assembleBuildArtifacts({
    verifiedSource: join(work, serverDirectory(tag.slice(1))),
    buildSource: source,
    assembly: release,
    runCommand: run,
  });
  run("/usr/bin/chown", ["-R", "root:latex-renderer", release]);
  run("/usr/bin/chmod", ["-R", "u=rwX,g=rX,o=", release]);
  await assertSealedControlTree(release);
  await symlink(release, "/opt/latex-renderer/current");
  const { prepareServerApplication } = await import(
    pathToFileURL(join(release, "deploy/scripts/server-setup-prepare.mjs"))
  );
  await prepareServerApplication();
  await prepareServerApplication(); // Additive retry before any prompt/owner.
  const { prepareHttpActivation } = await import(
    pathToFileURL(join(release, "deploy/scripts/http-services.mjs"))
  );
  prepareHttpActivation(release, { values: {} });
  // The recovery edge must remain while the socket is inactive/unloaded.
  run("/usr/bin/systemctl", ["stop", "latex-renderer-status.socket"]);
  const before = run(
    "/usr/bin/systemctl",
    [
      "show",
      "--property=Before",
      "--value",
      "latex-renderer-authentication-recovery.service",
    ],
    { encoding: "utf8", stdio: "pipe" },
  );
  assert(before.split(/\s+/).includes("latex-renderer-status.socket"));
  assert.equal(
    run(
      "/usr/bin/systemctl",
      [
        "show",
        "--property=LoadState",
        "--value",
        "latex-renderer-admin-web.service",
      ],
      { encoding: "utf8", stdio: "pipe" },
    ).trim(),
    "not-found",
  );
  assert.equal(
    (await lstat("/etc/systemd/journald@latex-renderer-lan.conf")).mode & 0o777,
    0o644,
  );
  for (const name of [
    "lan-https.service",
    "lan-renew.service",
    "lan-renew.timer",
  ])
    assert.equal(
      run(
        "/usr/bin/systemctl",
        ["show", "--property=LoadState", "--value", `latex-renderer-${name}`],
        { encoding: "utf8", stdio: "pipe" },
      ).trim(),
      "loaded",
    );

  const { workerEngineCommand, withScopedContainerEngine } = await import(
    pathToFileURL(join(release, "deploy/scripts/on-demand-engine.mjs"))
  );
  // An immutable scratch image is enough for configuration preflight. This
  // fixture does not pull TeX Live or claim to exercise document rendering.
  const emptyTar = run(
    "/usr/bin/tar",
    ["-cf", "-", "--files-from", "/dev/null"],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  const image = workerEngineCommand("/usr/bin/docker", ["import", "-"], {
    run: (program, args, options) =>
      execFileSync(program, args, { ...options, input: emptyTar }),
  }).trim();
  assert.match(image, /^sha256:[a-f0-9]{64}$/);
  const { createInitialServerSetupHost } = await import(
    pathToFileURL(join(release, "deploy/scripts/server-setup-initial-host.mjs"))
  );
  const host = await createInitialServerSetupHost("initial"),
    review = globalThis.structuredClone(await host.current());
  review.runtime.rendererImage = image;
  await host.preview(review);
  // Own a dummy private address on this disposable runner only. No public DNS,
  // provider, credentials, certificate issuance or listening TLS is involved.
  run("/usr/sbin/ip", ["link", "add", "lr-ci-lan", "type", "dummy"]);
  dummy = true;
  run("/usr/sbin/ip", ["addr", "add", "192.168.253.1/24", "dev", "lr-ci-lan"]);
  run("/usr/sbin/ip", ["link", "set", "lr-ci-lan", "up"]);
  const origin = "https://192-168-253-1.lan.example.test";
  review.deployment.authentication.deployment.publicOrigin = origin;
  review.deployment.authentication.deployment.rendererPublicUrl = origin;
  review.deployment.ingress = {
    format: 1,
    mode: "standalone",
    publicOrigin: origin,
    accessScope: "lan",
    listenAddress: "192.168.253.1",
    allowedNetworks: ["192.168.253.0/24"],
    tlsProvider: "automatic",
    lanHttps: {
      format: 1,
      issuerId: "zerossl",
      termsAccepted: true,
      provider: {
        format: 1,
        provider: "akebi-local-acme",
        serverOrigin: "https://akebi.example.test",
        lanDomain: "lan.example.test",
        address: "192.168.253.1",
        keylessFallback: false,
      },
    },
  };
  await host.preview(review);
  // A normal compact idle shutdown must not make the next scoped inspection
  // depend on the old docker.sock inode, nor pin Docker for a Web session.
  const workerUid = Number(
    run("/usr/bin/id", ["-u", "latex-render-worker"], {
      encoding: "utf8",
      stdio: "pipe",
    }).trim(),
  );
  workerEngineCommand("/usr/bin/systemctl", [
    "--user",
    "stop",
    "docker.service",
  ]);
  await assert.rejects(lstat(`/run/user/${workerUid}/docker.sock`), {
    code: "ENOENT",
  });
  await withScopedContainerEngine(
    async () => {
      assert((await lstat(`/run/user/${workerUid}/docker.sock`)).isSocket());
      assert.equal(
        workerEngineCommand("/usr/bin/docker", [
          "image",
          "inspect",
          "--format",
          "{{.Id}}",
          image,
        ]).trim(),
        image,
      );
    },
    { RENDERER_RUNTIME_MODE: "compact", WORKER_IDLE_ENABLED: "true" },
  );
  const { acquireEngineLock } = await import(
    pathToFileURL(join(release, "deploy/scripts/on-demand-engine.mjs"))
  );
  const idleLock = await acquireEngineLock({ exclusive: true });
  await idleLock.release();
  for (const path of [
    "/etc/latex-renderer/renderer.env",
    "/var/lib/latex-renderer/renderer.sqlite3",
  ])
    await assert.rejects(lstat(path), { code: "ENOENT" });
  console.log(
    JSON.stringify({
      event: "ci.fresh_setup_preflight",
      tag,
      commit,
      digest,
      custom: true,
      automaticLan: true,
      scopedEngine: true,
      configurationCommitted: false,
    }),
  );
  await verifySetupBootRecovery(release, work, image);
} finally {
  if (dummy) run("/usr/sbin/ip", ["link", "delete", "lr-ci-lan"]);
  await rm(work, { recursive: true, force: true });
}
