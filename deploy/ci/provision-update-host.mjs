import { provisionCiRuntime } from "./host-runtime.mjs";
import { execFileSync } from "node:child_process";
import { access, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { configureDockerRepository } from "./docker-repository.mjs";
import { nativeBaseDigest } from "../scripts/ghcr-base-publication.mjs";
import { prepareUpdateHostDisk } from "./update-host-disk.mjs";
import {
  sealHostToolDirectories,
  userEnvironmentKeys,
  withoutUserEnvironmentDefaults,
} from "./host-user-environment.mjs";
import {
  ciHostname,
  ciCertificate,
  ciPrivateKey,
  ciProxyPath,
  readStandaloneProxy,
  standaloneEnvironment,
  standaloneNginxIdentity,
} from "./standalone-fixture.mjs";

if (
  process.getuid() !== 0 ||
  process.env.RUNNER_ENVIRONMENT !== "github-hosted" ||
  process.env.GITHUB_ACTIONS !== "true" ||
  !/^\d+$/.test(process.env.GITHUB_RUN_ID ?? "") ||
  !resolve(process.argv[1]).startsWith("/home/runner/work/")
)
  throw new Error(
    "Provisioning is restricted to a disposable GitHub-hosted release runner",
  );
for (const path of [
  "/etc/latex-renderer",
  "/opt/latex-renderer",
  "/var/lib/latex-renderer",
  "/etc/latex-renderer-ci-host.json",
]) {
  try {
    await access(path);
    throw new Error("Refusing to provision a nonempty application host");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}
// Reclaim only optional SDKs on an empty disposable runner, before installing
// the baseline or creating any application state. Measure the actual target FS.
prepareUpdateHostDisk();
const source = resolve(process.argv[1], "../../..");
// Validate the generated fixture before installing packages or building releases.
const environment = standaloneEnvironment(
  await readFile(resolve(source, ".env.example"), "utf8"),
);
// Fail before provisioning, not after installing an unsupported ARM host.
// Pin one public index/image for the entire baseline -> candidate sequence.
const baseDigest = await nativeBaseDigest(
  process.arch === "arm64" ? "arm64" : "amd64",
);
const run = (program, args) =>
  execFileSync(program, args, { stdio: "inherit", timeout: 600_000 });
await writeFile(
  "/etc/latex-renderer-ci-host.json",
  JSON.stringify({
    runId: process.env.GITHUB_RUN_ID,
    bootId: (await readFile("/proc/sys/kernel/random/boot_id", "utf8")).trim(),
  }),
  { mode: 0o600, flag: "wx" },
);
// Disposable-host only, after all guards: prevent PAM from assigning runner
// directories to service accounts, including the unchanged historical RC.5.
const machineEnvironmentPath = "/etc/environment";
const machineEnvironment = await readFile(machineEnvironmentPath, "utf8");
await writeFile(
  machineEnvironmentPath,
  withoutUserEnvironmentDefaults(machineEnvironment),
);
for (const key of userEnvironmentKeys) delete process.env[key];
// The runner's Microsoft feed supplies none of the host-test dependencies.
// Keep its availability out of the test while keeping APT signature checks.
for (const format of ["list", "sources"]) {
  const path = `/etc/apt/sources.list.d/microsoft-prod.${format}`;
  try {
    await rename(path, `${path}.disabled`);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}
await sealHostToolDirectories();
const sealed = await provisionCiRuntime(source, "24.15.0");
run("/bin/sh", [resolve(sealed, "deploy/scripts/install-host.sh")]);
run("/usr/local/bin/node", [
  resolve(source, "deploy/ci/check-database-access.mjs"),
]);
await configureDockerRepository(run);
run("/usr/bin/apt-get", [
  "install",
  "--no-install-recommends",
  "-y",
  "nginx",
  ...(process.env.container === "docker" ? ["docker-ce", "docker-ce-cli", "docker-buildx-plugin"] : []),
  "docker-ce-rootless-extras",
]);
// Keep this fixed command separate from the argument-array runner so paths
// passed to other programs never share a command-string execution boundary.
execFileSync(
  "/bin/sh",
  ["-c", "command -v dockerd-rootless-setuptool.sh >/dev/null"],
  { stdio: "inherit", timeout: 600_000 },
);
// Prepare Docker using the current account-isolated setup. The immutable RC.5
// baseline then reuses the existing service without executing its old installer.
run("/bin/sh", [
  resolve(sealed, "deploy/scripts/configure-rootless-docker.sh"),
]);
// Do not expose a local HTTPS peer while acquiring the external baseline.
// E2E activates the fixture only after immutable download verification finishes.
run("/usr/bin/systemctl", ["stop", "nginx"]);
await writeFile(
  "/etc/nginx/nginx.conf",
  standaloneNginxIdentity(await readFile("/etc/nginx/nginx.conf", "utf8")),
);
// This is the disposable proxy's own temporary-body area, not application
// storage. No production user/group, ACL or co-hosted Nginx is changed.
run("/bin/chown", ["-R", "latex-renderer:latex-renderer", "/var/lib/nginx"]);
await mkdir("/etc/latex-renderer/ci", { mode: 0o700 });
const cert = ciCertificate;
run("/usr/bin/openssl", [
  "req",
  "-x509",
  "-newkey",
  "rsa:2048",
  "-nodes",
  "-days",
  "2",
  "-subj",
  `/CN=${ciHostname}`,
  "-addext",
  `subjectAltName=DNS:${ciHostname}`,
  // A server leaf, not a CA: managed custom TLS rejects CA certificates, and
  // the trust store still accepts this self-signed leaf as its own anchor.
  "-addext",
  "basicConstraints=critical,CA:FALSE",
  "-addext",
  "keyUsage=critical,digitalSignature,keyEncipherment",
  "-addext",
  "extendedKeyUsage=serverAuth",
  "-keyout",
  ciPrivateKey,
  "-out",
  cert,
]);
await writeFile(ciProxyPath, await readStandaloneProxy(source));
run("/usr/sbin/nginx", ["-t"]);
await writeFile("/etc/latex-renderer/renderer.env", environment, {
  mode: 0o640,
});
run("/usr/bin/chown", [
  "root:latex-renderer",
  "/etc/latex-renderer/renderer.env",
]);
await writeFile(
  "/var/lib/latex-renderer-image-manager/state.json",
  JSON.stringify({
    version: 1,
    desired: {
      selector: { mode: "digest", value: baseDigest },
      languages: ["collection-langenglish", "collection-langjapanese"],
      autoUpdate: false,
    },
    current: null,
    previous: null,
  }),
  { mode: 0o640 },
);
console.log(
  "Disposable standalone/password host provisioned; HTTPS activation awaits verified baseline acquisition.",
);
