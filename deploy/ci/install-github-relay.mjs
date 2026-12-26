import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { lookup } from "node:dns/promises";
import { once } from "node:events";
import { connect, isIPv4 } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { copyFile, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { prepareCiCertificate } from "./standalone-https.mjs";
import {
  githubFailure,
  networkFailure,
  recordFailure,
} from "./release-failure.mjs";

const root = "/run/ci-github-relay";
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
    const response = await fetch(url, { ...options, redirect: "error" }).catch(
      (error) => {
        failure = networkFailure(error);
        throw error;
      },
    );
    failure = githubFailure(
      response.status,
      response.headers.get("x-ratelimit-remaining"),
    );
    return response;
  };
  try {
    const tag = "v" + [1, 3, 4].join(".");
    const release = await githubJson(
      `https://${host}/repos/n624-dev/latex-renderer/releases/tags/${tag}`,
      "latex-renderer-update-manager",
    );
    assert.equal(release.tag_name, tag);
    assert.equal(release.immutable, true);
  } catch (error) {
    if (failure === "allowance") {
      console.log(
        "Public GitHub lookup reached the exhausted anonymous allowance.",
      );
      return;
    }
    await recordFailure(failure ?? networkFailure(error));
    throw error;
  } finally {
    globalThis.fetch = fetch;
  }
}

// The relay reads its token before it listens. Later steps must not race it.
export async function waitForRelay(address, port = 443, attempts = 100) {
  for (let attempt = 1; ; attempt++) {
    const socket = connect(port, address);
    try {
      await once(socket, "connect");
      return;
    } catch (error) {
      if (error.code !== "ECONNREFUSED" || attempt >= attempts) throw error;
    } finally {
      socket.destroy();
    }
    await delay(100);
  }
}

// Earlier entries win, so replace any mapping the runner image already has.
export function mapHost(hosts, address, name) {
  const kept = hosts.split("\n").flatMap((line) => {
    const [mapped, ...names] = line.split("#", 1)[0].trim().split(/\s+/);
    if (!names.includes(name)) return [line];
    const others = names.filter((other) => other !== name);
    return others.length ? [[mapped, ...others].join(" ")] : [];
  });
  return kept.join("\n").trimEnd() + `\n${address} ${name}\n`;
}

// Both the bridge guest and the direct runner need the public leaf only.
export async function trustRelay(cert) {
  await copyFile(cert, "/usr/local/share/ca-certificates/ci-github.crt");
  execFileSync("/usr/sbin/update-ca-certificates");
  for (const name of ["image-manager", "update-manager"]) {
    const dir = `${system}/latex-renderer-${name}.service.d`;
    await mkdir(dir, { recursive: true });
    await writeFile(
      dir + "/90-ci-system-ca.conf",
      "[Service]\nEnvironment=NODE_USE_SYSTEM_CA=1\n",
      { flag: "wx" },
    );
  }
}

if (import.meta.main) {
  assert(
    import.meta.filename.startsWith("/home/runner/work/") &&
      /^\d+$/.test(process.env.GITHUB_RUN_ID) &&
      process.getuid() === 0 &&
      process.env.RUNNER_ENVIRONMENT === "github-hosted" &&
      process.env.GITHUB_ACTIONS === "true",
  );
  const transition = process.argv[2] === "transition";
  const listen = transition
    ? execFileSync(
        "/usr/bin/docker",
        [
          "network",
          "inspect",
          "bridge",
          "--format",
          "{{(index .IPAM.Config 0).Gateway}}",
        ],
        { encoding: "utf8", timeout: 15_000 },
      ).trim()
    : "127.0.0.4";
  assert(isIPv4(listen) && listen !== "0.0.0.0", "Invalid relay address");
  if (!transition) {
    const marker = JSON.parse(
      await readFile("/etc/latex-renderer-ci-host.json", "utf8"),
    );
    assert(
      marker.runId === process.env.GITHUB_RUN_ID &&
        marker.bootId ===
          (await readFile("/proc/sys/kernel/random/boot_id", "utf8")).trim(),
    );
  }
  const { address } = await lookup(host, { family: 4 }).catch(async (error) => {
    await recordFailure(networkFailure(error));
    throw error;
  });
  // Some hosted runners send GitHub traffic through their own loopback proxy.
  // The relay still verifies GitHub's certificate. Only reject our own address.
  assert.notEqual(address, listen);

  await mkdir(root, { mode: 0o700 });
  for (const file of ["github-relay.mjs", "release-failure.mjs"])
    await copyFile(
      new globalThis.URL(file, import.meta.url),
      root + "/" + file,
    );
  // The standalone key is copied to managed ingress. Keep this key separate.
  prepareCiCertificate(execFileSync, host, root + "/key", root + "/cert");
  // A one-use pipe keeps the token out of files, argv, systemd and the
  // service environment. Bound the writer in case the reader fails to start.
  const pipe = root + "/stdin";
  execFileSync("/usr/bin/mkfifo", ["-m", "600", pipe]);
  try {
    execFileSync("/usr/bin/systemd-run", [
      "--unit=ci-github",
      "--service-type=exec",
      "--property=LimitCORE=0",
      "--working-directory=" + root,
      process.execPath,
      root + "/github-relay.mjs",
      address,
      listen,
    ]);
    execFileSync("/usr/bin/timeout", ["30", "/usr/bin/tee", pipe], {
      stdio: [0, "ignore", "inherit"],
    });
  } finally {
    await unlink(pipe);
  }
  await waitForRelay(listen);
  if (transition) {
    await copyFile(root + "/cert", process.argv[3]);
  } else {
    await trustRelay(root + "/cert");
    await writeFile(
      "/etc/hosts",
      mapHost(await readFile("/etc/hosts", "utf8"), listen, host),
    );
    assert.equal((await lookup(host, { family: 4 })).address, listen);
  }
}
