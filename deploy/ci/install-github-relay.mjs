import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { lookup } from "node:dns/promises";
import { readFileSync } from "node:fs";
import { copyFile, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { prepareCiCertificate } from "./standalone-https.mjs";
import { githubFailure, networkFailure, recordFailure } from "./release-failure.mjs";

const root = "/etc/ci-github-relay";
const system = "/etc/systemd/system";
const host = "api.github.com";

// One real product lookup before changing DNS or trust. Observe the response
// because githubJson intentionally omits the budget headers from its errors.
export async function publicLookup() {
  const { githubJson } = await import("../scripts/github-json.mjs");
  const fetch = globalThis.fetch;
  let failure;
  globalThis.fetch = async (url, options) => {
    failure = null;
    const response = await fetch(url, { ...options, redirect: "error" }).catch((error) => {
      failure = networkFailure(error);
      throw error;
    });
    failure = githubFailure(response.status, response.headers.get("x-ratelimit-remaining"));
    return response;
  };
  try {
    const tag = "v" + [1, 3, 4].join(".");
    const release = await githubJson(`https://${host}/repos/n624-dev/latex-renderer/releases/tags/${tag}`,
      "latex-renderer-update-manager");
    assert.equal(release.tag_name, tag);
    assert.equal(release.immutable, true);
  } catch (error) {
    if (failure === "allowance") {
      console.log("Public GitHub lookup reached the exhausted anonymous allowance.");
      return;
    }
    await recordFailure(failure ?? networkFailure(error));
    throw error;
  } finally {
    globalThis.fetch = fetch;
  }
}

if (import.meta.main) {
  const marker = JSON.parse(await readFile("/etc/latex-renderer-ci-host.json", "utf8"));
  assert(import.meta.filename.startsWith("/home/runner/work/") &&
    /^\d+$/.test(marker.runId) && process.getuid() === 0 && process.env.RUNNER_ENVIRONMENT === "github-hosted" &&
    process.env.GITHUB_ACTIONS === "true" && marker.runId === process.env.GITHUB_RUN_ID &&
    marker.bootId === (await readFile("/proc/sys/kernel/random/boot_id", "utf8")).trim());
  const { address } = await lookup(host, { family: 4 }).catch(async (error) => {
    await recordFailure(networkFailure(error));
    throw error;
  });
  assert(!address.startsWith("127."));

  await mkdir(root, { mode: 0o700 });
  for (const file of ["github-relay.mjs", "release-failure.mjs"])
    await copyFile(new globalThis.URL(file, import.meta.url), root + "/" + file);
  // The standalone key is copied to managed ingress. Keep this key separate.
  prepareCiCertificate(execFileSync, host, root + "/key", root + "/cert");
  await copyFile(root + "/cert", "/usr/local/share/ca-certificates/ci-github.crt");
  execFileSync("/usr/sbin/update-ca-certificates");
  for (const name of ["image-manager", "update-manager"]) {
    const dir = `${system}/latex-renderer-${name}.service.d`;
    await mkdir(dir, { recursive: true });
    await writeFile(dir + "/90-ci-system-ca.conf", "[Service]\nEnvironment=NODE_USE_SYSTEM_CA=1\n", { flag: "wx" });
  }
  await writeFile(system + "/ci-github.service", `[Unit]
Before=latex-renderer-image-manager.service latex-renderer-update-manager.service
[Service]
Type=notify
NotifyAccess=all
WorkingDirectory=${root}
ExecStart=/usr/local/bin/latex-renderer-ci-node24 ${root}/github-relay.mjs ${address}
LimitCORE=0
[Install]
WantedBy=multi-user.target
`, { flag: "wx" });
  // Only the rebooting guest needs a persistent copy. The unit never has
  // the token in its command line, environment, or journal.
  await writeFile(root + "/token", readFileSync(0), { mode: 0o600, flag: "wx" });
  const guest = process.argv[2] === "transition";
  try {
    if (guest) execFileSync("/usr/bin/systemctl", ["enable", "ci-github.service"]);
    else execFileSync("/usr/bin/systemctl", ["daemon-reload"]);
    execFileSync("/usr/bin/systemctl", ["start", "ci-github.service"]);
  } finally {
    if (!guest) await unlink(root + "/token");
  }
}
