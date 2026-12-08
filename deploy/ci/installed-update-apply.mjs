import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  chmod,
  copyFile,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { request } from "node:http";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout } from "node:timers/promises";
import { URL } from "node:url";
import { validationAttestationArgs } from "../scripts/ci-release-artifact.mjs";
import { releaseAttestationArgs } from "../scripts/release-attestation.mjs";
import { isReleaseCandidate } from "../scripts/release-version.mjs";

const repository = "n624-dev/latex-renderer";
const controller = "latex-renderer-update-manager.service";
const staging = "/opt/latex-renderer/update-staging";
const operations = "/var/lib/latex-renderer/update-manager/operations";

/**
 * @param {{ artifact: string, attestationBundle: string, tag: string,
 *   version: string, commit: string, digest?: string, sourceRef?: string }} pin
 */
export async function pinnedReleaseFixture({
  artifact,
  attestationBundle,
  tag,
  version,
  commit,
  digest,
  sourceRef,
}) {
  const info = await lstat(artifact);
  assert(
    info.isFile() && info.size > 0 && info.size <= 1024 ** 3,
    "Invalid sealed fixture artifact",
  );
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(artifact)) hash.update(chunk);
  const actualDigest = `sha256:${hash.digest("hex")}`;
  if (digest !== undefined)
    assert.equal(actualDigest, digest, "Fixture artifact differs from CI pin");

  const proof = await lstat(attestationBundle);
  assert(
    proof.isFile() && proof.size > 0 && proof.size <= 8 * 1024 ** 2,
    "Invalid sealed fixture attestation",
  );
  const attestations = (await readFile(attestationBundle, "utf8"))
    .trim()
    .split("\n")
    .map((line) => ({ bundle: JSON.parse(line) }));
  assert(
    attestations.length <= 30 &&
      attestations.every(
        ({ bundle }) =>
          bundle && typeof bundle === "object" && !Array.isArray(bundle),
      ),
    "Invalid sealed fixture attestation bundles",
  );

  assert.equal(tag, `v${version}`);
  const pin = {
    artifact: "/artifact",
    bundle: "/attestation",
    tag,
    commit,
    sourceRef,
  };
  const releaseArgs = releaseAttestationArgs(pin);
  const name = `latex-renderer-server-${version}.tar.gz`;
  const assetUrl = `https://github.com/${repository}/releases/download/${tag}/${name}`;
  const api = `https://api.github.com/repos/${repository}`;
  return {
    name,
    assetUrl,
    digest: actualDigest,
    releaseArgs,
    validationArgs: sourceRef ? validationAttestationArgs(pin) : null,
    responses: {
      [`${api}/releases/tags/${tag}`]: {
        draft: false,
        immutable: true,
        tag_name: tag,
        prerelease: isReleaseCandidate(version),
        assets: [
          {
            name,
            browser_download_url: assetUrl,
            digest: actualDigest,
            size: info.size,
          },
        ],
      },
      [`${api}/git/ref/tags/${tag}`]: {
        object: { type: "commit", sha: commit },
      },
      [`${api}/attestations/${encodeURIComponent(actualDigest)}`]: {
        attestations,
      },
    },
  };
}

async function withReleaseFixture(release, run, historicalHop, apply) {
  const root = await mkdtemp(join(staging, "ci-release-fixture-"));
  // systemd-run gives the fixed helper's transient service a run- prefix.
  // Its prefix drop-in passes the same sealed transport as the controller.
  const dropIns = [controller, "run-.service"].map(
    (unit) => `/run/systemd/system/${unit}.d`,
  );
  const created = [];
  const systemctl = (...args) => run("/usr/bin/systemctl", args);
  try {
    await chmod(release.artifact, 0o444);
    await link(release.artifact, join(root, "artifact.tar.gz"));
    const fixture = await pinnedReleaseFixture({
      ...release,
      artifact: join(root, "artifact.tar.gz"),
    });
    const preload = join(root, "transport.mjs");
    await copyFile(
      new URL("./update-fixture-transport.mjs", import.meta.url),
      preload,
    );
    await chmod(preload, 0o444);
    await writeFile(join(root, "release.json"), JSON.stringify(fixture), {
      mode: 0o444,
      flag: "wx",
    });
    await chmod(root, 0o755);
    for (const dir of dropIns) {
      await mkdir(dir, { recursive: true });
      const path = join(dir, "91-ci-release-fixture.conf");
      // Historical and predecessor-seed hops run releases that do not enable
      // the host CA themselves.
      await writeFile(
        path,
        `[Service]\nEnvironment=NODE_OPTIONS=--import=${preload}\n` +
          (historicalHop ? "Environment=NODE_USE_SYSTEM_CA=1\n" : ""),
        { mode: 0o644, flag: "wx" },
      );
      created.push(path);
    }
    systemctl("daemon-reload");
    systemctl("restart", controller);
    return await apply(fixture);
  } finally {
    for (const path of created) await rm(path);
    if (created.length) systemctl("daemon-reload");
    await rm(root, { recursive: true, force: true });
  }
}

export async function installedController({
  socketPath = "/run/latex-renderer/update-manager.sock",
  tokenPath = "/etc/latex-renderer/secrets/update-manager-token",
} = {}) {
  const token = (await readFile(tokenPath, "utf8")).trim();
  return (path, payload, status = 200) =>
    new Promise((resolve, reject) => {
      const body = payload === undefined ? null : JSON.stringify(payload);
      const req = request(
        {
          socketPath,
          path,
          method: body === null ? "GET" : "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            ...(body === null
              ? {}
              : {
                  "Content-Type": "application/json",
                  "Content-Length": Buffer.byteLength(body),
                }),
          },
        },
        (response) => {
          const chunks = [];
          let size = 0;
          response.on("data", (chunk) => {
            size += chunk.length;
            if (size > 1024 * 1024)
              req.destroy(new Error("Unbounded controller response"));
            else chunks.push(chunk);
          });
          response.once("error", reject);
          response.once("end", () => {
            try {
              const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
              if (response.statusCode !== status)
                throw new Error(
                  `Controller ${path} returned HTTP ${response.statusCode}: ${value.error?.message ?? "unexpected response"}`,
                );
              resolve(value);
            } catch (error) {
              reject(error);
            }
          });
        },
      );
      const timeout = globalThis.setTimeout(
        () => req.destroy(new Error("Controller request timed out")),
        30_000,
      );
      req.once("close", () => globalThis.clearTimeout(timeout));
      req.once("error", reject);
      req.end(body);
    });
}

export async function waitForInstalledController(call) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await call("/v1/state");
    } catch (error) {
      if (
        attempt >= 119 ||
        !["ENOENT", "ECONNREFUSED", "ECONNRESET"].includes(error.code)
      )
        throw error;
      await setTimeout(1000);
    }
  }
}

export async function requireAppliedOperation({
  call,
  release,
  operationsRoot = operations,
  wait = () => setTimeout(1000),
  timeoutMs = 75 * 60_000,
  receiptTransitionFrom = "",
}) {
  const { id } = await call("/v1/apply", { version: release.version }, 202);
  assert(
    /^updop_[A-Za-z0-9_-]+$/.test(id),
    "Controller returned an invalid apply operation ID",
  );
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    const operation = JSON.parse(
      await readFile(join(operationsRoot, `${id}.json`), "utf8"),
    );
    assert.equal(operation.id, id);
    assert.equal(operation.type, "apply");
    assert.equal(operation.requestedVersion, release.version);
    if (operation.status !== "running") {
      const manifestContext = receiptTransitionFrom
        ? ` The second hop requires the v${receiptTransitionFrom} transition Updater ` +
          "controller and privileged helper to accept the receipt-format manifest (minimumApplicationVersion)."
        : "";
      assert.equal(
        operation.status,
        "succeeded",
        `Installed Updater apply ${id} failed for ${release.tag}: ${operation.error ?? operation.status}.${manifestContext}`,
      );
      assert.equal(operation.error, null);
      assert(
        Number.isFinite(Date.parse(operation.finishedAt)),
        "Apply operation has no durable completion time",
      );
      const state = await call("/v1/state");
      assert.equal(state.lastError, null);
      if (state.activeOperationId === null) return { operation, state };
      assert.equal(state.activeOperationId, id);
    }
    await wait();
  }
  throw new Error(
    `Timed out waiting for persisted apply ${id} for ${release.tag}`,
  );
}

export async function verifySelectedUpdater(slots, release) {
  const state = await slots.state();
  assert.equal(state.pending, null);
  const updater = await slots.verify(state.current);
  assert.equal(updater.envelope.version, release.version);
  assert.equal(updater.envelope.commit, release.commit);
  return { state, updater };
}

export function verifyControllerIdentity(
  state,
  release,
  slotId,
  { legacy = false } = {},
) {
  assert.equal(state.installed?.version, release.version);
  assert.equal(
    state.installed?.releaseId,
    `${release.tag}-${release.commit.slice(0, 12)}`,
  );
  // The v1.3.4 controller predates Updater status in /v1/state.
  if (legacy) return;
  assert.equal(state.updater?.status, "ready");
  assert.equal(state.updater.selectedSlotId, slotId);
  assert.equal(state.updater.running?.slotId, slotId);
  assert.equal(state.updater.running?.version, release.version);
  assert.equal(state.updater.running?.commit, release.commit);
}

export async function applyWithInstalledController({
  run,
  slots,
  from,
  release,
  receiptTransition = false,
  historicalHop = false,
  legacy = false,
}) {
  const { state: before } = await verifySelectedUpdater(slots, from);
  await withReleaseFixture(release, run, historicalHop, async (fixture) => {
    const call = await installedController();
    verifyControllerIdentity(
      await waitForInstalledController(call),
      from,
      before.current,
      { legacy },
    );
    const { operation, state: committed } = await requireAppliedOperation({
      call,
      release,
      receiptTransitionFrom: receiptTransition ? from.version : "",
    });
    assert.equal(committed.lastOperationId, operation.id);
    assert.equal(
      committed.available?.digest,
      fixture.digest,
      "Controller did not commit the pinned artifact",
    );
    const after = await slots.state();
    assert.equal(
      after.current,
      before.current,
      "Updater activated before the CI barrier",
    );
    assert.equal(after.pending, null);
    assert(after.candidate, "Apply did not nominate an Updater");
    const { envelope } = await slots.verify(after.candidate);
    assert.equal(envelope.version, release.version);
    assert.equal(envelope.commit, release.commit);
    if (!legacy) {
      assert.equal(operation.expectedUpdater?.slotId, after.candidate);
      assert.equal(operation.expectedUpdater?.version, release.version);
      assert.equal(operation.expectedUpdater?.commit, release.commit);
    }
    const current = await realpath("/opt/latex-renderer/current");
    assert.equal(
      current,
      `/opt/latex-renderer/releases/${release.tag}-${release.commit.slice(0, 12)}`,
    );
    const installed = JSON.parse(
      await readFile(join(current, ".latex-renderer-release.json"), "utf8"),
    );
    for (const key of ["tag", "version", "commit"])
      assert.equal(installed[key], release[key]);
  });
}
